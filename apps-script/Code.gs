/**
 * Google Apps Script web app for sending attendance notification emails.
 * Deploy as a Web App: Execute as Me, Who has access: Anyone.
 * Script Properties required:
 *   - FIREBASE_API_KEY: Web API key from Firebase project settings
 *   - FIREBASE_PROJECT_ID: Firebase project ID
 *   - EMAIL_DRY_RUN: 'true' to skip actual sending (for testing)
 *   - SENDER_NAME: Display name used as the email sender (default "School Attendance")
 *   - SCHOOL_NAME: Fallback display name of the school when settings/school has no schoolName
 *   - SCHOOL_PHONE: Optional school phone number shown in departure emails
 *   - REPLY_TO: Optional reply-to email address
 *   - FCM_SERVICE_ACCOUNT: Firebase service-account JSON (never commit or log)
 *   - ABSENT_DONE_LOGDAY: Managed automatically by the absent trigger
 *
 * Notification events (Task A):
 *   arrival, departure, late, absent, earlyDeparture
 *   Scan attendance maps to arrival/late (time_in) and departure/earlyDeparture
 *   (time_out). `absent` is reserved for Task C's scheduled trigger and is not
 *   derived from a scan.
 *
 * Notification doc ID is deterministic: {studentId}_{logDay}_{type}.
 * Legacy notifications used doc ID == attendanceId. The worker recognizes an
 * existing legacy doc so one event never creates two notification documents.
 */

var MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
var DAY_MS = 24 * 60 * 60 * 1000;
var STALE_SENDING_MS = 125000;
var MAX_EMAIL_ATTEMPTS = 3;
var MAX_PUSH_ATTEMPTS = 5;
var PUSH_RETRY_BASE_MS = 500;
var ABSENT_RUN_BUDGET_MS = 4 * 60 * 1000;
var ABSENT_BATCH_SIZE = 20;
var POST_RUN_BUDGET_MS = 4 * 60 * 1000;
var POST_STALE_SENDING_MS = 3 * 60 * 1000;
var POST_BATCH_SIZE = 20;
var POST_BODY_PREVIEW_LENGTH = 100;
var OAUTH_TOKEN_CACHE_SECONDS = 3000;
var DEFAULT_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
var FCM_OAUTH_SCOPES = 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore';

var NOTIFICATION_TYPES = ['arrival', 'departure', 'late', 'absent', 'earlyDeparture'];
var SCAN_EVENT_TYPES = ['arrival', 'departure', 'late', 'earlyDeparture'];
var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

var DEFAULT_SETTINGS = {
  schoolName: '',
  schoolYearStart: null,
  schoolYearEnd: null,
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: '08:00',
  absentAfter: '10:00',
  earlyDepartureBefore: '',
  holidays: []
};

var DEFAULT_PARENT_PREFS = {
  email: true,
  push: true,
  arrival: true,
  departure: true,
  late: true,
  absent: true,
  earlyDeparture: true
};

var FALLBACK_SCHOOL_NAME = 'General Santos City National High School';

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Missing request body' }, 400);
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseError) {
      return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400);
    }

    // School announcement delivery action (Task D).
    if (payload.action === 'deliverPost' || payload.action === 'sendPost') {
      return handleDeliverPost(payload);
    }

    const idToken = payload.idToken;
    const attendanceId = payload.attendanceId;

    if (!idToken || !attendanceId) {
      return jsonResponse({ ok: false, error: 'Missing idToken or attendanceId' }, 400);
    }

    // Verify the ID token and get the UID
    const userInfo = verifyIdToken(idToken);
    if (!userInfo || !userInfo.users || userInfo.users.length === 0) {
      return jsonResponse({ ok: false, error: 'Invalid token' }, 401);
    }

    const uid = userInfo.users[0].localId;

    // Verify staff document exists using Firestore REST API
    const staffDoc = getFirestoreDoc(uid, 'staff', idToken);
    if (!staffDoc || !staffDoc.fields) {
      return jsonResponse({ ok: false, error: 'Not authorized' }, 403);
    }

    // Read the attendance document
    const attendanceDoc = getFirestoreDoc(attendanceId, 'attendance', idToken);
    if (!attendanceDoc || !attendanceDoc.fields) {
      return jsonResponse({ ok: false, error: 'Attendance record not found' }, 404);
    }

    // Extract data from attendance document
    const studentName = getStringField(attendanceDoc, 'studentName');
    const guardianEmail = getStringField(attendanceDoc, 'guardianEmail');
    const attendanceType = getStringField(attendanceDoc, 'type');
    const createdAt = getTimestampField(attendanceDoc, 'createdAt');
    const studentId = getStringField(attendanceDoc, 'studentId');
    const logDay = getNumberField(attendanceDoc, 'logDay');

    if (!studentName || !guardianEmail || !attendanceType || !createdAt || !studentId || !Number.isInteger(logDay)) {
      return jsonResponse({ ok: false, error: 'Invalid attendance data' }, 500);
    }

    // Validate incoming event metadata shape before deriving the expected event.
    const incomingEventType = payload.eventType;
    if (incomingEventType !== undefined && incomingEventType !== null && incomingEventType !== '') {
      if (typeof incomingEventType !== 'string' || NOTIFICATION_TYPES.indexOf(incomingEventType) === -1) {
        return jsonResponse({ ok: false, error: 'Invalid event type', code: 'invalid_event' }, 400);
      }
    }

    const incomingNotificationId = payload.notificationId;
    if (incomingNotificationId !== undefined && incomingNotificationId !== null && incomingNotificationId !== '') {
      if (typeof incomingNotificationId !== 'string') {
        return jsonResponse({ ok: false, error: 'Invalid notification id', code: 'invalid_event' }, 400);
      }
    }

    // Load school settings (fallback to defaults when settings/school is missing).
    const settingsDoc = getFirestoreDoc('school', 'settings', idToken);
    const settings = parseSettingsFromDoc(settingsDoc);

    // Derive the event type and deterministic notification ID from attendance
    // + current settings. This is the source of truth; client-provided metadata
    // is only verified against it.
    const expectedEvent = deriveNotificationEvent({
      studentId: studentId,
      attendanceType: attendanceType,
      logDay: logDay,
      createdAtMillis: createdAt.getTime(),
      settings: settings
    });

    if (!expectedEvent) {
      return jsonResponse({ ok: false, error: 'Could not derive notification event', code: 'invalid_event' }, 400);
    }

    if (incomingEventType && incomingEventType !== expectedEvent.type) {
      return jsonResponse({
        ok: false,
        error: 'Event type does not match attendance and settings',
        code: 'event_mismatch'
      }, 400);
    }

    if (incomingNotificationId && incomingNotificationId !== expectedEvent.notificationId) {
      return jsonResponse({
        ok: false,
        error: 'Notification id does not match attendance and settings',
        code: 'event_mismatch'
      }, 400);
    }

    if (payload.studentId !== undefined && payload.studentId !== null && payload.studentId !== '' &&
        String(payload.studentId) !== studentId) {
      return jsonResponse({
        ok: false,
        error: 'Student id does not match attendance',
        code: 'event_mismatch'
      }, 400);
    }

    if (payload.logDay !== undefined && payload.logDay !== null && payload.logDay !== '' &&
        Number(payload.logDay) !== logDay) {
      return jsonResponse({
        ok: false,
        error: 'Log day does not match attendance',
        code: 'event_mismatch'
      }, 400);
    }

    // Attempt to retrieve guardian name and student lifecycle timestamps.
    let guardianName = 'Parent or Guardian';
    let studentDoc = null;
    try {
      studentDoc = getFirestoreDoc(studentId, 'students', idToken);
      if (studentDoc && studentDoc.fields) {
        const gName = getStringField(studentDoc, 'guardianName');
        if (gName) {
          guardianName = gName;
        }
      }
    } catch (err) {
      // Safe fallback
    }

    // Non-school days never create a notification. Attendance is still saved by
    // the scanner; this guard covers legacy/queued requests defensively.
    const nowMillis = Date.now();
    if (isNoClassLogDayGS({
      logDay: logDay,
      settings: settings,
      studentDoc: studentDoc,
      nowMillis: nowMillis
    })) {
      return jsonResponse({
        ok: true,
        status: 'skipped',
        reason: 'no_class',
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }

    // Claim or check the notification document.
    const notificationResult = claimNotification({
      notificationId: expectedEvent.notificationId,
      attendanceId: attendanceId,
      idToken: idToken,
      studentId: studentId,
      logDay: logDay,
      type: expectedEvent.type,
      guardianEmail: guardianEmail
    });
    if (!notificationResult.ok) {
      return jsonResponse(notificationResult);
    }

    const notificationId = notificationResult.notificationId;
    const hasChannels = notificationResult.hasChannels !== false;

    if (notificationResult.status === 'already') {
      return jsonResponse({ ok: true, status: 'already', remainingQuota: MailApp.getRemainingDailyQuota() });
    }

    const hadLastError = !!notificationResult.hadLastError;
    const existingPushState = notificationResult.pushState ||
      { status: 'pending', attempts: null, lastError: null, clearLastError: false };

    // Respect parent notification preferences. Missing parent document or
    // missing prefs means all defaults (enabled).
    const parentRecord = findParentByEmail(guardianEmail, idToken);
    const parentPrefs = parentRecord ? parentRecord.prefs : null;
    const emailEnabled = isEmailEnabledForEvent(parentPrefs, expectedEvent.type);
    const pushEnabled = isPushEnabledForEvent(parentPrefs, expectedEvent.type);
    const dryRun = PropertiesService.getScriptProperties().getProperty('EMAIL_DRY_RUN') === 'true';

    if (!emailEnabled && !pushEnabled) {
      const pushSkip = hasChannels
        ? { status: 'skipped', attempts: 0, lastError: null, clearLastError: true }
        : null;
      const skipRes = commitNotificationUpdate(
        notificationId,
        'skipped',
        null,
        idToken,
        null,
        hadLastError,
        hasChannels,
        pushSkip
      );
      if (!skipRes.ok) {
        return jsonResponse({
          ok: false,
          status: 'status_update_failed',
          error: 'Notification skipped by preferences but status update failed',
          remainingQuota: MailApp.getRemainingDailyQuota()
        });
      }
      return jsonResponse({ ok: true, status: 'skipped', reason: 'preferences', remainingQuota: MailApp.getRemainingDailyQuota() });
    }

    if (dryRun) {
      const pushDry = hasChannels
        ? { status: 'skipped', attempts: 0, lastError: null, clearLastError: true }
        : null;
      const skipRes = commitNotificationUpdate(
        notificationId,
        'skipped',
        null,
        idToken,
        null,
        hadLastError,
        hasChannels,
        pushDry
      );
      if (!skipRes.ok) {
        return jsonResponse({
          ok: false,
          status: 'status_update_failed',
          error: 'Dry-run notification status update failed',
          remainingQuota: MailApp.getRemainingDailyQuota()
        });
      }
      return jsonResponse({ ok: true, status: 'skipped', remainingQuota: MailApp.getRemainingDailyQuota() });
    }

    // Deliver email independently; quota or SMTP failures never block push.
    let emailResult = { status: 'skipped', lastError: null, quotaError: false };
    if (emailEnabled) {
      const remainingQuota = MailApp.getRemainingDailyQuota();
      if (remainingQuota <= 0) {
        emailResult = { status: 'failed', lastError: 'daily limit reached', quotaError: true };
      } else {
        const schoolName = resolveSchoolName(settings);
        const sendRes = sendAttendanceEmail(
          studentName,
          guardianEmail,
          expectedEvent.type,
          createdAt,
          guardianName,
          schoolName
        );
        emailResult = sendRes.ok
          ? { status: 'sent', lastError: null, quotaError: false }
          : { status: 'failed', lastError: sendRes.error, quotaError: false };
      }
    }

    // Deliver push independently; failures never block email.
    let pushStateResult = existingPushState;
    if (hasChannels) {
      const pushRes = deliverPushChannel({
        notificationId: notificationId,
        studentId: studentId,
        logDay: logDay,
        type: expectedEvent.type,
        guardianEmail: guardianEmail,
        studentName: studentName,
        prefs: parentPrefs,
        existingPushState: existingPushState,
        hasChannels: hasChannels,
        parentRecord: parentRecord,
        firestoreAuthToken: idToken,
        dryRun: false
      });
      if (pushRes && !pushRes.preserve) {
        pushStateResult = {
          status: pushRes.status,
          attempts: typeof pushRes.attempts === 'number' ? pushRes.attempts : 0,
          lastError: pushRes.lastError || null,
          clearLastError: !!pushRes.clearLastError || !pushRes.lastError
        };
      }
    }

    if (emailResult.status === 'sent') {
      let updateSuccess = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const updateRes = commitNotificationUpdate(
          notificationId,
          'sent',
          null,
          idToken,
          null,
          hadLastError,
          hasChannels,
          pushStateResult
        );
        if (updateRes.ok) {
          updateSuccess = true;
          break;
        }
        if (attempt < 3) {
          Utilities.sleep(500 * attempt);
        }
      }

      if (!updateSuccess) {
        console.error('Failed to update notification status after sending');
        return jsonResponse({ ok: false, status: 'status_update_failed', error: 'Email sent but status update failed', remainingQuota: MailApp.getRemainingDailyQuota() });
      }

      return jsonResponse({
        ok: true,
        status: 'sent',
        pushStatus: hasChannels && pushStateResult ? pushStateResult.status : undefined,
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }

    if (emailResult.status === 'failed') {
      commitNotificationUpdate(
        notificationId,
        'failed',
        emailResult.lastError,
        idToken,
        null,
        false,
        hasChannels,
        pushStateResult
      );
      if (emailResult.quotaError) {
        return jsonResponse({
          ok: false,
          error: 'quota',
          pushStatus: hasChannels && pushStateResult ? pushStateResult.status : undefined,
          remainingQuota: 0
        });
      }
      return jsonResponse({
        ok: false,
        status: 'failed',
        reason: emailResult.lastError,
        pushStatus: hasChannels && pushStateResult ? pushStateResult.status : undefined,
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }

    // Email skipped by preferences, push may still have been delivered.
    const skipRes = commitNotificationUpdate(
      notificationId,
      'skipped',
      null,
      idToken,
      null,
      hadLastError,
      hasChannels,
      pushStateResult
    );
    if (!skipRes.ok) {
      return jsonResponse({
        ok: false,
        status: 'status_update_failed',
        error: 'Notification skipped by preferences but status update failed',
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }
    const pushSent = hasChannels && pushStateResult && pushStateResult.status === 'sent';
    return jsonResponse({
      ok: true,
      status: pushSent ? 'sent' : 'skipped',
      reason: pushSent ? undefined : 'preferences',
      pushStatus: hasChannels && pushStateResult ? pushStateResult.status : undefined,
      remainingQuota: MailApp.getRemainingDailyQuota()
    });

  } catch (error) {
    // Never leak stack traces or tokens in responses
    console.error('doPost error: ' + error.message);
    return jsonResponse({ ok: false, error: 'Internal error' }, 500);
  }
}

/**
 * School announcement (posts) delivery action. Admin staff only.
 * Idempotent: sent or recently-sending posts are never re-sent. Processes
 * recipients in batches within a ~4 minute budget and persists a cursor and
 * counts so the next call resumes where it stopped.
 * @param {Object} payload
 * @return {TextOutput}
 */
function handleDeliverPost(payload) {
  try {
    const idToken = payload.idToken;
    const postId = payload.postId ? String(payload.postId) : '';
    if (!idToken || !postId) {
      return jsonResponse({ ok: false, error: 'Missing idToken or postId' }, 400);
    }

    const userInfo = verifyIdToken(idToken);
    if (!userInfo || !userInfo.users || userInfo.users.length === 0) {
      return jsonResponse({ ok: false, error: 'Invalid token' }, 401);
    }

    const uid = userInfo.users[0].localId;
    const staffDoc = getFirestoreDoc(uid, 'staff', idToken);
    if (!staffDoc || !staffDoc.fields) {
      return jsonResponse({ ok: false, error: 'Not authorized' }, 403);
    }
    if (getStringField(staffDoc, 'role') !== 'admin') {
      return jsonResponse({ ok: false, error: 'Admin only' }, 403);
    }

    let accessToken;
    try {
      accessToken = getServiceAccountAccessToken();
    } catch (e) {
      return jsonResponse({ ok: false, error: 'Service account unavailable' }, 500);
    }

    const postDoc = getFirestoreDocWithToken(postId, 'posts', accessToken);
    if (!postDoc || !postDoc.fields) {
      return jsonResponse({ ok: false, error: 'Post not found' }, 404);
    }

    const status = getStringField(postDoc, 'status') || '';
    const updatedAt = getTimestampField(postDoc, 'updatedAt');
    if (status === 'sent') {
      return jsonResponse({
        ok: true,
        status: 'already',
        postId: postId,
        counts: parsePostCountsFromDoc(postDoc)
      });
    }
    if (status === 'sending' && updatedAt &&
        (Date.now() - updatedAt.getTime()) <= POST_STALE_SENDING_MS) {
      return jsonResponse({
        ok: true,
        status: 'already',
        postId: postId,
        counts: parsePostCountsFromDoc(postDoc)
      });
    }
    if (status !== 'sending' && status !== 'failed') {
      return jsonResponse({ ok: false, error: 'Invalid post status' }, 400);
    }

    const title = getStringField(postDoc, 'title') || '';
    const body = getStringField(postDoc, 'body') || '';
    const sendEmail = getBooleanField(postDoc, 'sendEmail') === true;
    const audience = parsePostAudienceFromDoc(postDoc);
    if (!audience || !audience.type) {
      return jsonResponse({ ok: false, error: 'Invalid post audience' }, 400);
    }

    let cursor = getNumberField(postDoc, 'deliveryCursor');
    if (!Number.isInteger(cursor) || cursor < 0) cursor = 0;
    let counts = parsePostCountsFromDoc(postDoc);
    if (status === 'failed') {
      // A retry of a failed post starts again; only sent/active-sending are
      // protected from re-sending.
      cursor = 0;
      counts = zeroPostCounts();
    }

    const claim = commitPostProgress(postId, accessToken, {
      status: 'sending',
      counts: counts,
      cursor: cursor,
      clearCompletedAt: true
    });
    if (!claim.ok) {
      return jsonResponse({ ok: false, error: 'Failed to claim post' }, 500);
    }

    let studentsDocs;
    try {
      studentsDocs = queryFirestoreCollection('students', {
        field: { fieldPath: 'approved' },
        op: 'EQUAL',
        value: { booleanValue: true }
      }, accessToken);
    } catch (e) {
      return jsonResponse({ ok: false, error: 'Recipient lookup failed' }, 500);
    }

    const recipientEmails = resolvePostRecipientEmails(studentsDocs, audience);
    counts.recipients = recipientEmails.length;
    if (cursor > recipientEmails.length) cursor = recipientEmails.length;

    const props = PropertiesService.getScriptProperties();
    const dryRun = props.getProperty('EMAIL_DRY_RUN') === 'true';
    const sa = getServiceAccountConfig();
    const projectId = (sa && sa.project_id) || props.getProperty('FIREBASE_PROJECT_ID');
    let schoolName = '';
    try {
      const settingsDoc = getFirestoreDocWithToken('school', 'settings', accessToken);
      schoolName = resolveSchoolName(parseSettingsFromDoc(settingsDoc));
    } catch (e) {
      schoolName = resolveSchoolName(null);
    }

    const startedAt = Date.now();
    let index = cursor;
    let timedOut = false;
    while (index < recipientEmails.length) {
      if (Date.now() - startedAt >= POST_RUN_BUDGET_MS) {
        timedOut = true;
        break;
      }
      const batchEnd = Math.min(index + POST_BATCH_SIZE, recipientEmails.length);
      for (let i = index; i < batchEnd; i++) {
        if (Date.now() - startedAt >= POST_RUN_BUDGET_MS) {
          timedOut = true;
          break;
        }
        const outcome = deliverPostToRecipient({
          postId: postId,
          title: title,
          body: body,
          sendEmail: sendEmail,
          guardianEmail: recipientEmails[i],
          accessToken: accessToken,
          projectId: projectId,
          schoolName: schoolName,
          dryRun: dryRun
        });
        if (outcome.pushSent) counts.pushSent++;
        else if (outcome.pushFailed) counts.pushFailed++;
        if (outcome.emailSent) counts.emailSent++;
        else if (outcome.emailFailed) counts.emailFailed++;
        index++;
      }
      const progress = commitPostProgress(postId, accessToken, {
        status: 'sending',
        counts: counts,
        cursor: index,
        clearCompletedAt: true
      });
      if (!progress.ok) {
        return jsonResponse({ ok: false, error: 'Failed to update post progress' }, 500);
      }
      if (timedOut) break;
    }

    const remaining = Math.max(0, recipientEmails.length - index);
    if (remaining > 0) {
      return jsonResponse({
        ok: true,
        status: 'sending',
        partial: true,
        postId: postId,
        counts: counts,
        remaining: remaining
      });
    }

    const allFailed = (counts.pushFailed + counts.emailFailed) > 0 &&
      (counts.pushSent + counts.emailSent) === 0;
    const finalStatus = allFailed ? 'failed' : 'sent';
    const finalCommit = commitPostProgress(postId, accessToken, {
      status: finalStatus,
      counts: counts,
      cursor: index,
      done: true
    });
    if (!finalCommit.ok) {
      return jsonResponse({ ok: false, error: 'Failed to finalize post' }, 500);
    }
    return jsonResponse({
      ok: true,
      status: finalStatus,
      postId: postId,
      counts: counts,
      remaining: 0
    });
  } catch (error) {
    console.error('deliverPost error: ' + error.message);
    return jsonResponse({ ok: false, error: 'Internal error' }, 500);
  }
}

/**
 * Parse a post audience map.
 * @param {Object|null} doc
 * @return {{type:string, grade:string, section:string}|null}
 */
function parsePostAudienceFromDoc(doc) {
  const af = doc && doc.fields && doc.fields.audience &&
    doc.fields.audience.mapValue && doc.fields.audience.mapValue.fields;
  if (!af) return null;
  return {
    type: af.type && typeof af.type.stringValue === 'string' ? af.type.stringValue : '',
    grade: af.grade && typeof af.grade.stringValue === 'string' ? af.grade.stringValue : '',
    section: af.section && typeof af.section.stringValue === 'string' ? af.section.stringValue : ''
  };
}

/**
 * Zeroed delivery counts for a post.
 * @return {Object}
 */
function zeroPostCounts() {
  return {
    pushSent: 0,
    pushFailed: 0,
    emailSent: 0,
    emailFailed: 0,
    recipients: 0
  };
}

/**
 * Parse post delivery counts from a Firestore document.
 * @param {Object|null} doc
 * @return {Object}
 */
function parsePostCountsFromDoc(doc) {
  const counts = zeroPostCounts();
  const cf = doc && doc.fields && doc.fields.counts &&
    doc.fields.counts.mapValue && doc.fields.counts.mapValue.fields;
  if (!cf) return counts;
  for (const key in counts) {
    if (!Object.prototype.hasOwnProperty.call(counts, key)) continue;
    const field = cf[key];
    if (!field) continue;
    const raw = field.integerValue !== undefined ? field.integerValue : field.doubleValue;
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed) && parsed >= 0) counts[key] = parsed;
  }
  return counts;
}

/**
 * Persist post delivery progress (status, counts, cursor, updatedAt and
 * optionally completedAt) using the service-account token.
 * @param {string} postId
 * @param {string} accessToken
 * @param {Object} options
 * @return {{ok:boolean, statusCode:number}}
 */
function commitPostProgress(postId, accessToken, options) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID not configured');
  const docName = 'projects/' + projectId + '/databases/(default)/documents/posts/' +
    encodeURIComponent(postId);
  const counts = options.counts || zeroPostCounts();
  const fields = {
    status: { stringValue: options.status },
    counts: {
      mapValue: {
        fields: {
          pushSent: { integerValue: String(counts.pushSent || 0) },
          pushFailed: { integerValue: String(counts.pushFailed || 0) },
          emailSent: { integerValue: String(counts.emailSent || 0) },
          emailFailed: { integerValue: String(counts.emailFailed || 0) },
          recipients: { integerValue: String(counts.recipients || 0) }
        }
      }
    },
    deliveryCursor: { integerValue: String(options.cursor || 0) }
  };
  const updateMask = ['status', 'counts', 'deliveryCursor', 'updatedAt'];
  const updateTransforms = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
  ];
  if (options.done) {
    updateMask.push('completedAt');
    updateTransforms.push({ fieldPath: 'completedAt', setToServerValue: 'REQUEST_TIME' });
  } else if (options.clearCompletedAt) {
    updateMask.push('completedAt');
  }
  const writeObj = {
    currentDocument: { exists: true },
    updateMask: { fieldPaths: updateMask },
    update: { name: docName, fields: fields },
    updateTransforms: updateTransforms
  };
  const res = executeCommit(projectId, accessToken, writeObj);
  return { ok: res.ok, statusCode: res.statusCode };
}

/**
 * Resolve unique guardian emails for approved, non-withdrawn students that
 * match the post audience. Parents with the same email are grouped once.
 * @param {Object[]} studentsDocs
 * @param {{type:string, grade:string, section:string}} audience
 * @return {string[]}
 */
function resolvePostRecipientEmails(studentsDocs, audience) {
  const seen = {};
  const emails = [];
  for (let i = 0; i < studentsDocs.length; i++) {
    const doc = studentsDocs[i];
    if (getBooleanField(doc, 'approved') !== true) continue;
    if (getStringField(doc, 'status') === 'withdrawn') continue;
    if (!studentMatchesPostAudience(doc, audience)) continue;
    const email = (getStringField(doc, 'guardianEmail') || '').trim().toLowerCase();
    if (!email || seen[email]) continue;
    seen[email] = true;
    emails.push(email);
  }
  emails.sort();
  return emails;
}

/**
 * Split a stored gradeSection like "Grade 7 - Sampaguita" into grade/section.
 * @param {string} gradeSection
 * @return {{grade:string, section:string}}
 */
function parseGradeSectionForPost(gradeSection) {
  const raw = String(gradeSection || '').trim();
  if (!raw) return { grade: '', section: '' };
  const parts = raw.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    return {
      grade: parts[0].trim(),
      section: parts.slice(1).join(' - ').trim()
    };
  }
  return { grade: raw, section: '' };
}

/**
 * Normalize audience/grade/section comparisons.
 * @param {string} value
 * @return {string}
 */
function normalizePostAudienceValue(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Whether a student document matches a post audience.
 * @param {Object} studentDoc
 * @param {{type:string, grade:string, section:string}} audience
 * @return {boolean}
 */
function studentMatchesPostAudience(studentDoc, audience) {
  if (!audience || !audience.type) return false;
  if (audience.type === 'all') return true;
  const rawGradeSection = getStringField(studentDoc, 'gradeSection') || '';
  const parsed = parseGradeSectionForPost(rawGradeSection);
  const studentGrade = normalizePostAudienceValue(parsed.grade);
  const studentSection = normalizePostAudienceValue(parsed.section);
  const full = normalizePostAudienceValue(rawGradeSection);
  const wantGrade = normalizePostAudienceValue(audience.grade);
  const wantSection = normalizePostAudienceValue(audience.section);

  if (audience.type === 'grade') {
    return !!wantGrade && (studentGrade === wantGrade || full === wantGrade);
  }
  if (audience.type === 'section') {
    if (wantGrade && wantSection) {
      return studentGrade === wantGrade && studentSection === wantSection;
    }
    if (wantSection) {
      return studentSection === wantSection || full === wantSection;
    }
    return !!wantGrade && studentGrade === wantGrade;
  }
  return false;
}

/**
 * Deliver a post to one guardian email (one parent message). Push is
 * attempted before optional email so email/quota errors never block push.
 * @param {Object} options
 * @return {{pushSent:boolean, pushFailed:boolean, emailSent:boolean, emailFailed:boolean}}
 */
function deliverPostToRecipient(options) {
  const result = {
    pushSent: false,
    pushFailed: false,
    emailSent: false,
    emailFailed: false
  };
  if (options.dryRun) return result;

  const parentRecord = findParentByEmail(options.guardianEmail, options.accessToken);
  const prefs = parentRecord ? parentRecord.prefs : null;
  const pushEnabled = !prefs || prefs.push !== false;
  const emailEnabled = !prefs || prefs.email !== false;

  if (pushEnabled) {
    const pushRes = deliverPostPush({
      parentRecord: parentRecord,
      title: options.title,
      body: options.body,
      postId: options.postId,
      accessToken: options.accessToken,
      projectId: options.projectId
    });
    if (pushRes && pushRes.status === 'sent') result.pushSent = true;
    else if (pushRes && pushRes.status === 'failed') result.pushFailed = true;
  }

  if (options.sendEmail && emailEnabled) {
    try {
      const remaining = MailApp.getRemainingDailyQuota();
      if (remaining <= 0) {
        result.emailFailed = true;
      } else {
        const mailRes = sendPostEmail(options.title, options.body, options.guardianEmail, options.schoolName);
        if (mailRes.ok) result.emailSent = true;
        else result.emailFailed = true;
      }
    } catch (e) {
      // Email/quota errors are recorded per recipient and never undo push.
      result.emailFailed = true;
    }
  }
  return result;
}

/**
 * Send a post push to all devices of one parent using the FCM HTTP v1 API,
 * with the same retry/backoff and dead-token cleanup as attendance pushes.
 * Payload contains only the post title and the first ~100 body characters.
 * @param {Object} options
 * @return {{status:string, lastError?:string, reason?:string}}
 */
function deliverPostPush(options) {
  if (!options.parentRecord || !options.parentRecord.uid) {
    return { status: 'skipped', reason: 'no_parent' };
  }
  const message = {
    title: String(options.title || ''),
    body: String(options.body || '').slice(0, POST_BODY_PREVIEW_LENGTH),
    data: { kind: 'post' }
  };
  return sendPostPushToParent(
    options.parentRecord,
    options.accessToken,
    options.projectId,
    message
  );
}

/**
 * Send one FCM message to each device of a parent. Retries transient failures
 * up to MAX_PUSH_ATTEMPTS with exponential backoff and deletes dead tokens.
 * @param {{uid:string}} parentRecord
 * @param {string} accessToken
 * @param {string} projectId
 * @param {{title:string, body:string, data:Object}} message
 * @return {{status:string, lastError?:string}}
 */
function sendPostPushToParent(parentRecord, accessToken, projectId, message) {
  let devices;
  try {
    devices = listParentDevices(parentRecord.uid, accessToken);
  } catch (e) {
    return { status: 'failed', lastError: 'device list failed' };
  }
  if (!devices.length) {
    return { status: 'skipped', lastError: 'no devices' };
  }

  let sentCount = 0;
  let lastError = null;
  let sawTransient = false;
  for (let d = 0; d < devices.length; d++) {
    const device = devices[d];
    let tokenDone = false;
    let tokenAttempt = 0;
    while (tokenAttempt < MAX_PUSH_ATTEMPTS && !tokenDone) {
      tokenAttempt++;
      const sendRes = sendFcmMessage(accessToken, projectId, device.token, message);
      if (sendRes.ok) {
        sentCount++;
        tokenDone = true;
        break;
      }
      lastError = sendRes.errorCode || 'push failed';
      if (sendRes.permanent) {
        if (sendRes.errorCode === 'UNREGISTERED' || sendRes.errorCode === 'INVALID_ARGUMENT') {
          try {
            deleteParentDevice(parentRecord.uid, device.deviceId, accessToken);
          } catch (e) {
            // Device cleanup is best-effort; delivery outcome is still permanent.
          }
        }
        tokenDone = true;
        break;
      }
      if (sendRes.transient) {
        sawTransient = true;
        if (tokenAttempt < MAX_PUSH_ATTEMPTS) {
          const delay = PUSH_RETRY_BASE_MS * Math.pow(2, tokenAttempt - 1);
          try {
            Utilities.sleep(delay);
          } catch (e) {
            // Sleep is best-effort in tests/runtime.
          }
          continue;
        }
        tokenDone = true;
        break;
      }
      tokenDone = true;
      break;
    }
  }

  if (sentCount > 0) return { status: 'sent', lastError: null };
  if (sawTransient) return { status: 'failed', lastError: lastError || 'UNAVAILABLE' };
  return { status: 'failed', lastError: lastError || 'push failed' };
}

/**
 * Send a school announcement email.
 * @param {string} title
 * @param {string} body
 * @param {string} guardianEmail
 * @param {string} [schoolNameOverride]
 * @return {{ok:boolean, error?:string}}
 */
function sendPostEmail(title, body, guardianEmail, schoolNameOverride) {
  try {
    const senderName = PropertiesService.getScriptProperties().getProperty('SENDER_NAME') || 'School Attendance';
    const replyTo = PropertiesService.getScriptProperties().getProperty('REPLY_TO') || null;
    const schoolName = (typeof schoolNameOverride === 'string' && schoolNameOverride.trim())
      ? schoolNameOverride.trim()
      : resolveSchoolName(null);
    const subject = String(title || '').slice(0, 100);
    const textBody = String(body || '') + '\n\n— ' + schoolName;
    const escapedSchool = escapeHtml(schoolName);
    const escapedTitle = escapeHtml(subject);
    const escapedBody = escapeHtml(String(body || '')).replace(/\r?\n/g, '<br>');
    const fontStack = '-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif';
    const htmlBody = '<!DOCTYPE html>' +
      '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
      '<body style="margin:0;padding:24px 12px;background-color:#F6F3EC;font-family:' + fontStack + ';color:#0B2A14;">' +
      '<div style="width:100%;max-width:560px;margin:0 auto;box-sizing:border-box;">' +
      '<div style="background-color:#FFFFFF;border:1px solid #E4DFD0;border-radius:18px;overflow:hidden;">' +
      '<div style="background-color:#0F4A24;padding:20px 24px 16px;border-bottom:4px solid #F5B400;color:#FFFFFF;font-family:' + fontStack + ';font-size:18px;font-weight:700;line-height:1.3;">' + escapedSchool + '</div>' +
      '<div style="padding:24px;">' +
      '<h1 style="margin:0 0 12px;font-family:' + fontStack + ';font-size:20px;font-weight:700;line-height:1.4;color:#0B2A14;">' + escapedTitle + '</h1>' +
      '<p style="margin:0;font-family:' + fontStack + ';font-size:15px;line-height:1.6;color:#0B2A14;">' + escapedBody + '</p>' +
      '</div>' +
      '<div style="padding:16px 24px 20px;border-top:1px solid #E4DFD0;color:#5B6B5F;font-family:' + fontStack + ';font-size:12px;line-height:1.5;">This is an automated school announcement from ' + escapedSchool + '.</div>' +
      '</div></div></body></html>';

    const mailOptions = {
      to: guardianEmail,
      subject: subject,
      body: textBody,
      htmlBody: htmlBody,
      name: senderName
    };
    if (replyTo) mailOptions.replyTo = replyTo;
    MailApp.sendEmail(mailOptions);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error).substring(0, 200) };
  }
}

/**
 * Verify Firebase ID token using Identity Toolkit API.
 * @param {string} idToken
 * @return {Object|null}
 */
function verifyIdToken(idToken) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('FIREBASE_API_KEY');
  if (!apiKey) {
    throw new Error('FIREBASE_API_KEY not configured');
  }

  const url = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(apiKey);
  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ idToken: idToken }),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  const responseCode = response.getResponseCode();
  const responseText = response.getContentText();

  if (responseCode !== 200) {
    return null;
  }

  try {
    return JSON.parse(responseText);
  } catch (e) {
    return null;
  }
}

/**
 * Get a Firestore document using the REST API with Bearer token auth.
 * @param {string} docId
 * @param {string} collection
 * @param {string} idToken
 * @return {Object|null}
 */
function getFirestoreDoc(docId, collection, idToken) {
  return getFirestoreDocWithToken(docId, collection, idToken);
}

/**
 * Get a Firestore document with any bearer token (Firebase ID token or OAuth).
 * @param {string} docId
 * @param {string} collection
 * @param {string} authToken
 * @return {Object|null}
 */
function getFirestoreDocWithToken(docId, collection, authToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents/' + collection + '/' + encodeURIComponent(docId);

  const options = {
    method: 'get',
    headers: {
      'Authorization': 'Bearer ' + authToken
    },
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  const responseCode = response.getResponseCode();

  if (responseCode !== 200) {
    return null;
  }

  try {
    return JSON.parse(response.getContentText());
  } catch (e) {
    return null;
  }
}

/**
 * Run a simple Firestore query and return the matching document objects.
 * @param {string} collectionId
 * @param {Object|null} fieldFilter
 * @param {string} authToken
 * @param {number} [limit]
 * @return {Object[]}
 */
function queryFirestoreCollection(collectionId, fieldFilter, authToken, limit) {
  const structuredQuery = {
    from: [{ collectionId: collectionId }]
  };
  if (fieldFilter) {
    structuredQuery.where = { fieldFilter: fieldFilter };
  }
  if (typeof limit === 'number' && limit > 0) {
    structuredQuery.limit = limit;
  }
  return runFirestoreQuery(structuredQuery, authToken);
}

/**
 * Execute a structuredQuery with bearer auth and return document objects.
 * @param {Object} structuredQuery
 * @param {string} authToken
 * @return {Object[]}
 */
function runFirestoreQuery(structuredQuery, authToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents:runQuery';

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'Authorization': 'Bearer ' + authToken
    },
    payload: JSON.stringify({ structuredQuery: structuredQuery }),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  if (response.getResponseCode() !== 200) {
    throw new Error('Firestore query failed: ' + response.getResponseCode());
  }
  const parsed = JSON.parse(response.getContentText());
  const docs = [];
  if (!Array.isArray(parsed)) return docs;
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (entry && entry.document && entry.document.fields) {
      docs.push(entry.document);
    }
  }
  return docs;
}

/**
 * Look up a parent document by guardian email.
 * Returns { uid, prefs, doc } or null.
 * @param {string} guardianEmail
 * @param {string} authToken
 * @return {Object|null}
 */
function findParentByEmail(guardianEmail, authToken) {
  if (!guardianEmail) return null;
  try {
    const docs = queryFirestoreCollection('parents', {
      field: { fieldPath: 'email' },
      op: 'EQUAL',
      value: { stringValue: String(guardianEmail).toLowerCase() }
    }, authToken, 1);
    if (!docs.length) return null;
    const doc = docs[0];
    return {
      uid: getDocIdFromName(doc.name),
      prefs: parseParentPrefsFromDoc(doc),
      doc: doc
    };
  } catch (e) {
    return null;
  }
}

/**
 * Look up a parent document by guardian email with a Firestore runQuery call.
 * Returns the parent's prefs map (with defaults filled in) or null.
 * @param {string} guardianEmail
 * @param {string} idToken
 * @return {Object|null}
 */
function getParentPrefsByEmail(guardianEmail, idToken) {
  const parent = findParentByEmail(guardianEmail, idToken);
  return parent ? parent.prefs : null;
}

/**
 * Extract the document ID from a Firestore document name.
 * @param {string} name
 * @return {string}
 */
function getDocIdFromName(name) {
  const raw = String(name || '');
  const idx = raw.lastIndexOf('/');
  return idx >= 0 ? decodeURIComponent(raw.slice(idx + 1)) : raw;
}

/**
 * Parse parent prefs from a Firestore parent document, filling defaults.
 * @param {Object|null} doc
 * @return {Object}
 */
function parseParentPrefsFromDoc(doc) {
  const prefs = {};
  for (const key in DEFAULT_PARENT_PREFS) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_PARENT_PREFS, key)) {
      prefs[key] = DEFAULT_PARENT_PREFS[key];
    }
  }
  if (!doc || !doc.fields || !doc.fields.prefs || !doc.fields.prefs.mapValue ||
      !doc.fields.prefs.mapValue.fields) {
    return prefs;
  }
  const fields = doc.fields.prefs.mapValue.fields;
  for (const key in prefs) {
    if (!Object.prototype.hasOwnProperty.call(prefs, key)) continue;
    const value = fields[key];
    if (value && typeof value.booleanValue === 'boolean') {
      prefs[key] = value.booleanValue;
    }
  }
  return prefs;
}

/**
 * Whether email delivery is enabled for this event type given prefs.
 * @param {Object|null} prefs
 * @param {string} type
 * @return {boolean}
 */
function isEmailEnabledForEvent(prefs, type) {
  if (NOTIFICATION_TYPES.indexOf(type) === -1) return false;
  const resolved = prefs || DEFAULT_PARENT_PREFS;
  const emailEnabled = resolved.email !== false;
  const eventEnabled = resolved[type] !== false;
  return emailEnabled && eventEnabled;
}

/**
 * Whether push delivery is enabled for this event type given prefs.
 * @param {Object|null} prefs
 * @param {string} type
 * @return {boolean}
 */
function isPushEnabledForEvent(prefs, type) {
  if (NOTIFICATION_TYPES.indexOf(type) === -1) return false;
  const resolved = prefs || DEFAULT_PARENT_PREFS;
  const pushEnabled = resolved.push !== false;
  const eventEnabled = resolved[type] !== false;
  return pushEnabled && eventEnabled;
}

/**
 * Execute a commit write against Firestore documents:commit REST endpoint.
 * @param {string} projectId
 * @param {string} idToken
 * @param {Object} writeObj
 * @return {Object} {statusCode, ok, body}
 */
function executeCommit(projectId, idToken, writeObj) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents:commit';

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'Authorization': 'Bearer ' + idToken
    },
    payload: JSON.stringify({
      writes: [writeObj]
    }),
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch(url, options);
  const responseCode = response.getResponseCode();
  const contentText = response.getContentText();

  return {
    statusCode: responseCode,
    ok: responseCode === 200,
    body: contentText
  };
}

/**
 * Create a new notification document using documents:commit with REQUEST_TIME transform.
 * Precondition: currentDocument { exists: false }.
 * @param {string} notificationId
 * @param {Object} context - { attendanceId, studentId, logDay, type, guardianEmail }
 * @param {string} idToken
 * @return {Object} {ok, status, hadLastError}
 */
function commitNotificationCreate(notificationId, context, idToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const docName = 'projects/' + projectId + '/databases/(default)/documents/notifications/' + notificationId;

  const writeObj = {
    currentDocument: { exists: false },
    update: {
      name: docName,
      fields: {
        attendanceId: { stringValue: context.attendanceId },
        studentId: { stringValue: context.studentId },
        logDay: { integerValue: String(context.logDay) },
        type: { stringValue: context.type },
        guardianEmail: { stringValue: context.guardianEmail },
        channel: { stringValue: 'email' },
        channels: {
          mapValue: {
            fields: {
              email: { stringValue: 'pending' },
              push: { stringValue: 'pending' }
            }
          }
        },
        status: { stringValue: 'sending' },
        attempts: { integerValue: '1' }
      }
    },
    updateTransforms: [
      { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
    ]
  };

  const res = executeCommit(projectId, idToken, writeObj);
  if (res.ok) {
    return { ok: true, status: 'claimed', hadLastError: false };
  }

  if (res.statusCode === 400 || res.statusCode === 409) {
    return { ok: false, status: 'exists' };
  }

  return { ok: false, status: 'error', error: 'Firestore write failed: ' + res.statusCode };
}

/**
 * Update notification status using documents:commit with REQUEST_TIME transform and updateMask.
 * Precondition: currentDocument { exists: true }.
 * Legacy documents without a channels map are updated without channels so they
 * remain updatable under the existing rules.
 * @param {string} notificationId
 * @param {string} status - 'sending' | 'sent' | 'failed' | 'skipped'
 * @param {string|null} lastError
 * @param {string} idToken
 * @param {number|null} [attempts]
 * @param {boolean} [clearLastError]
 * @param {boolean} [hasChannels]
 * @return {Object} {ok, statusCode}
 */
function commitNotificationUpdate(notificationId, status, lastError, idToken, attempts, clearLastError, hasChannels, pushState) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const docName = 'projects/' + projectId + '/databases/(default)/documents/notifications/' + notificationId;

  const fields = {
    status: { stringValue: status }
  };
  const updateMask = ['status'];
  const updateTransforms = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
  ];

  if (status === 'sent') {
    updateTransforms.push({ fieldPath: 'sentAt', setToServerValue: 'REQUEST_TIME' });
    updateMask.push('sentAt');
    if (clearLastError) {
      updateMask.push('lastError');
    }
  } else if (status === 'failed') {
    const errorMsg = String(lastError || 'Unknown error').substring(0, 500);
    fields.lastError = { stringValue: errorMsg };
    updateMask.push('lastError');
  } else if (status === 'sending' && attempts !== undefined && attempts !== null) {
    fields.attempts = { integerValue: String(attempts) };
    updateMask.push('attempts');
    if (clearLastError) {
      updateMask.push('lastError');
    }
  }

  // Keep channels.email as a mirror of the legacy top-level status.
  if (hasChannels) {
    const mirror = status === 'sending' ? 'retrying' : status;
    const pushStatus = pushState && pushState.status ? pushState.status : 'pending';
    fields.channels = {
      mapValue: {
        fields: {
          email: { stringValue: mirror },
          push: { stringValue: pushStatus }
        }
      }
    };
    updateMask.push('channels');
    if (pushState) {
      if (typeof pushState.attempts === 'number' && isFinite(pushState.attempts)) {
        fields.pushAttempts = { integerValue: String(pushState.attempts) };
        updateMask.push('pushAttempts');
      }
      if (pushState.lastError) {
        fields.pushLastError = { stringValue: String(pushState.lastError).substring(0, 500) };
        updateMask.push('pushLastError');
      } else if (pushState.clearLastError) {
        updateMask.push('pushLastError');
      }
    }
  }

  updateMask.push('updatedAt');

  const writeObj = {
    currentDocument: { exists: true },
    updateMask: { fieldPaths: updateMask },
    update: {
      name: docName,
      fields: fields
    },
    updateTransforms: updateTransforms
  };

  const res = executeCommit(projectId, idToken, writeObj);
  return { ok: res.ok, statusCode: res.statusCode };
}

/**
 * Push-only update for retrying a failed push without changing legacy email fields.
 * @param {string} notificationId
 * @param {string} authToken
 * @param {Object} pushState
 * @param {string} channelsEmail
 * @return {Object} {ok, statusCode}
 */
function commitPushChannelUpdate(notificationId, authToken, pushState, channelsEmail) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }
  const docName = 'projects/' + projectId + '/databases/(default)/documents/notifications/' + notificationId;
  const fields = {
    channels: {
      mapValue: {
        fields: {
          email: { stringValue: channelsEmail || 'pending' },
          push: { stringValue: pushState && pushState.status ? pushState.status : 'pending' }
        }
      }
    }
  };
  const updateMask = ['channels'];
  if (pushState && typeof pushState.attempts === 'number' && isFinite(pushState.attempts)) {
    fields.pushAttempts = { integerValue: String(pushState.attempts) };
    updateMask.push('pushAttempts');
  }
  if (pushState && pushState.lastError) {
    fields.pushLastError = { stringValue: String(pushState.lastError).substring(0, 500) };
    updateMask.push('pushLastError');
  } else if (pushState && pushState.clearLastError) {
    updateMask.push('pushLastError');
  }
  updateMask.push('updatedAt');
  const writeObj = {
    currentDocument: { exists: true },
    updateMask: { fieldPaths: updateMask },
    update: { name: docName, fields: fields },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
  };
  const res = executeCommit(projectId, authToken, writeObj);
  return { ok: res.ok, statusCode: res.statusCode };
}

/**
 * Evaluate an existing notification doc and either claim it for retry or
 * report it as already handled.
 * @param {string} docId
 * @param {Object} existing
 * @param {string} idToken
 * @return {Object}
 */
function evaluateExistingNotification(docId, existing, idToken) {
  const status = getStringField(existing, 'status');
  const attempts = getNumberField(existing, 'attempts');
  const updatedAt = getTimestampField(existing, 'updatedAt');
  const hasLastError = !!(existing.fields && existing.fields.lastError);
  const channelState = parseNotificationChannelState(existing);
  const hasChannels = channelState.hasChannels;
  const pushState = channelState.pushState;

  // Already terminal
  if (status === 'sent' || status === 'skipped') {
    return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels, pushState: pushState };
  }

  // Currently sending and not stale (<= 125000 ms)
  if (status === 'sending' && updatedAt) {
    const ageMs = Date.now() - updatedAt.getTime();
    if (ageMs <= STALE_SENDING_MS) {
      return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels, pushState: pushState };
    }
  }

  // Retryable: failed with attempts < 3, or stale sending (> 125000 ms)
  const canRetry = (status === 'failed' && attempts < MAX_EMAIL_ATTEMPTS) ||
    (status === 'sending' && updatedAt && (Date.now() - updatedAt.getTime()) > STALE_SENDING_MS);

  if (canRetry) {
    const newAttempts = attempts + 1;
    const result = commitNotificationUpdate(docId, 'sending', null, idToken, newAttempts, hasLastError, hasChannels, pushState);
    if (result.ok) {
      return {
        ok: true,
        status: 'claimed',
        hadLastError: false,
        notificationId: docId,
        hasChannels: hasChannels,
        pushState: pushState
      };
    }
    return { ok: false, status: 'error', error: 'Failed to claim notification' };
  }

  // Not retryable
  return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels, pushState: pushState };
}

/**
 * Claim the notification document for processing.
 * Uses the deterministic notification ID, but recognizes an existing legacy
 * document whose ID equals the attendanceId so one event never creates two docs.
 * Returns {ok: true, status: 'claimed', hadLastError, notificationId, hasChannels} if
 * we can proceed, {ok: true, status: 'already'} if already sent/sending recently,
 * {ok: false, ...} on error.
 */
function claimNotification(options) {
  const notificationId = options.notificationId;
  const attendanceId = options.attendanceId;
  const idToken = options.idToken;

  const existingDeterministic = getFirestoreDoc(notificationId, 'notifications', idToken);
  if (existingDeterministic && existingDeterministic.fields) {
    return evaluateExistingNotification(notificationId, existingDeterministic, idToken);
  }

  // Legacy fallback: old notifications used doc ID == attendanceId.
  if (attendanceId && attendanceId !== notificationId) {
    const existingLegacy = getFirestoreDoc(attendanceId, 'notifications', idToken);
    if (existingLegacy && existingLegacy.fields) {
      return evaluateExistingNotification(attendanceId, existingLegacy, idToken);
    }
  }

  // No existing notification — create new one with deterministic data.
  const createContext = {
    attendanceId: attendanceId,
    studentId: options.studentId,
    logDay: options.logDay,
    type: options.type,
    guardianEmail: options.guardianEmail
  };
  const result = commitNotificationCreate(notificationId, createContext, idToken);
  if (result.ok) {
    return {
      ok: true,
      status: 'claimed',
      hadLastError: false,
      notificationId: notificationId,
      hasChannels: true,
      pushState: { status: 'pending', attempts: null, lastError: null, clearLastError: false }
    };
  }

  if (result.status === 'exists') {
    // Race condition: another request created it concurrently. Read and evaluate.
    const again = getFirestoreDoc(notificationId, 'notifications', idToken);
    if (again && again.fields) {
      return evaluateExistingNotification(notificationId, again, idToken);
    }
  }

  return { ok: false, status: 'error', error: 'Failed to create notification' };
}

/**
 * Parse settings/school document fields into a complete settings object.
 * @param {Object|null} doc
 * @return {Object}
 */
function parseSettingsFromDoc(doc) {
  const settings = {
    schoolName: DEFAULT_SETTINGS.schoolName,
    schoolYearStart: DEFAULT_SETTINGS.schoolYearStart,
    schoolYearEnd: DEFAULT_SETTINGS.schoolYearEnd,
    schoolDays: DEFAULT_SETTINGS.schoolDays.slice(),
    lateAfter: DEFAULT_SETTINGS.lateAfter,
    absentAfter: DEFAULT_SETTINGS.absentAfter,
    earlyDepartureBefore: DEFAULT_SETTINGS.earlyDepartureBefore,
    holidays: []
  };
  if (!doc || !doc.fields) {
    return settings;
  }

  const schoolName = getStringField(doc, 'schoolName');
  if (schoolName && schoolName.trim()) {
    settings.schoolName = schoolName.trim();
  }

  const start = getStringField(doc, 'schoolYearStart');
  if (start) settings.schoolYearStart = start;
  const end = getStringField(doc, 'schoolYearEnd');
  if (end) settings.schoolYearEnd = end;

  const schoolDays = getIntegerArrayField(doc, 'schoolDays');
  if (schoolDays && schoolDays.length > 0) {
    settings.schoolDays = schoolDays;
  }

  const lateAfter = getStringField(doc, 'lateAfter');
  if (lateAfter && TIME_RE.test(lateAfter)) settings.lateAfter = lateAfter;
  const absentAfter = getStringField(doc, 'absentAfter');
  if (absentAfter && TIME_RE.test(absentAfter)) settings.absentAfter = absentAfter;

  // Blank or missing disables early-departure notifications.
  const earlyDepartureBefore = getStringField(doc, 'earlyDepartureBefore');
  if (typeof earlyDepartureBefore === 'string') {
    settings.earlyDepartureBefore = earlyDepartureBefore.trim();
  }

  const holidays = getStringArrayField(doc, 'holidays');
  if (holidays) settings.holidays = holidays;

  return settings;
}

/**
 * Resolve the school display name: settings/school first, then Script Property
 * SCHOOL_NAME, then the built-in fallback.
 * @param {Object} settings
 * @return {string}
 */
function resolveSchoolName(settings) {
  if (settings && typeof settings.schoolName === 'string' && settings.schoolName.trim()) {
    return settings.schoolName.trim();
  }
  let propertyName = '';
  try {
    propertyName = (PropertiesService.getScriptProperties().getProperty('SCHOOL_NAME') || '').trim();
  } catch (e) {
    propertyName = '';
  }
  return propertyName || FALLBACK_SCHOOL_NAME;
}

/**
 * Parse an earlyDepartureBefore setting. Blank/invalid disables it.
 * @param {Object} settings
 * @return {number|null} minutes since midnight or null when disabled
 */
function getEarlyDepartureMinutes(settings) {
  const raw = settings && typeof settings.earlyDepartureBefore === 'string'
    ? settings.earlyDepartureBefore.trim()
    : '';
  if (!raw || !TIME_RE.test(raw)) return null;
  return parseTimeToMinutes(raw);
}

/**
 * Parse HH:MM to minutes since midnight.
 * @param {string} timeStr
 * @return {number}
 */
function parseTimeToMinutes(timeStr) {
  const parts = String(timeStr).split(':');
  return Number(parts[0]) * 60 + Number(parts[1]);
}

/**
 * Minutes since midnight in Asia/Manila for a UTC millis timestamp.
 * @param {number} millis
 * @return {number}
 */
function manilaMinutes(millis) {
  return Math.floor(((millis + MANILA_OFFSET_MS) % DAY_MS) / 60000);
}

/**
 * Convert logDay to YYYY-MM-DD date string (matches js/school-calendar.js).
 * @param {number} logDay
 * @return {string}
 */
function dayToDateStringGS(logDay) {
  return new Date(logDay * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Weekday for a logDay where 1=Monday ... 7=Sunday.
 * @param {number} logDay
 * @return {number}
 */
function weekdayMon1GS(logDay) {
  return ((logDay + 3) % 7) + 1;
}

/**
 * Convert a UTC millis timestamp to a Manila logDay.
 * @param {number} millis
 * @return {number}
 */
function logDayFromMillisGS(millis) {
  return Math.floor((millis + MANILA_OFFSET_MS) / DAY_MS);
}

/**
 * Whether a logDay falls within the school year (defaults to current year).
 * @param {number} logDay
 * @param {Object} settings
 * @param {number} nowMillis
 * @return {boolean}
 */
function isWithinSchoolYearGS(logDay, settings, nowMillis) {
  const dateStr = dayToDateStringGS(logDay);
  const currentYear = new Date(nowMillis + MANILA_OFFSET_MS).getUTCFullYear();
  const start = settings.schoolYearStart || (currentYear + '-01-01');
  const end = settings.schoolYearEnd || (currentYear + '-12-31');
  return dateStr >= start && dateStr <= end;
}

/**
 * Mirror of getDayStatus's no-class determination for the worker.
 * @param {Object} params
 * @return {boolean}
 */
function isNoClassLogDayGS(params) {
  const logDay = params.logDay;
  const settings = params.settings || DEFAULT_SETTINGS;
  const studentDoc = params.studentDoc || null;
  const nowMillis = typeof params.nowMillis === 'number' ? params.nowMillis : Date.now();

  if (!Number.isInteger(logDay)) return true;

  const dateStr = dayToDateStringGS(logDay);
  const schoolDays = Array.isArray(settings.schoolDays) ? settings.schoolDays : DEFAULT_SETTINGS.schoolDays;
  const holidays = Array.isArray(settings.holidays) ? settings.holidays : [];
  const isSchoolDay = schoolDays.indexOf(weekdayMon1GS(logDay)) !== -1;
  const isHolidayFlag = holidays.indexOf(dateStr) !== -1;
  const withinYear = isWithinSchoolYearGS(logDay, settings, nowMillis);
  const todayLogDay = logDayFromMillisGS(nowMillis);
  const isFuture = logDay > todayLogDay;

  let approvedLogDay = 0;
  let withdrawnLogDay = null;
  if (studentDoc && studentDoc.fields) {
    let approvedMillis = null;
    const approvedAt = getTimestampField(studentDoc, 'approvedAt');
    if (approvedAt) {
      approvedMillis = approvedAt.getTime();
    } else {
      const createdAt = getTimestampField(studentDoc, 'createdAt');
      if (createdAt) approvedMillis = createdAt.getTime();
    }
    if (approvedMillis !== null) {
      approvedLogDay = logDayFromMillisGS(approvedMillis);
    }
    const studentStatus = getStringField(studentDoc, 'status');
    if (studentStatus === 'withdrawn') {
      const statusChangedAt = getTimestampField(studentDoc, 'statusChangedAt');
      if (statusChangedAt) {
        withdrawnLogDay = logDayFromMillisGS(statusChangedAt.getTime());
      }
    }
  }
  const afterApproval = logDay >= approvedLogDay;
  const afterWithdrawal = withdrawnLogDay !== null && logDay > withdrawnLogDay;

  return !isSchoolDay || isHolidayFlag || !withinYear || !afterApproval || isFuture || afterWithdrawal;
}

/**
 * Derive event type for an attendance event (mirrors js/alert-events.js).
 * @param {string} attendanceType - 'time_in' | 'time_out'
 * @param {number} createdAtMillis
 * @param {Object} settings
 * @return {string|null}
 */
function deriveEventTypeForAttendance(attendanceType, createdAtMillis, settings) {
  if (typeof createdAtMillis !== 'number' || !isFinite(createdAtMillis)) return null;
  const effectiveSettings = settings || DEFAULT_SETTINGS;
  const minutes = manilaMinutes(createdAtMillis);

  if (attendanceType === 'time_in') {
    const lateAfterRaw = (typeof effectiveSettings.lateAfter === 'string' && TIME_RE.test(effectiveSettings.lateAfter))
      ? effectiveSettings.lateAfter
      : DEFAULT_SETTINGS.lateAfter;
    return minutes > parseTimeToMinutes(lateAfterRaw) ? 'late' : 'arrival';
  }

  if (attendanceType === 'time_out') {
    const earlyMinutes = getEarlyDepartureMinutes(effectiveSettings);
    if (earlyMinutes !== null && minutes < earlyMinutes) {
      return 'earlyDeparture';
    }
    return 'departure';
  }

  return null;
}

/**
 * Build the deterministic notification document ID: {studentId}_{logDay}_{type}.
 * @param {string} studentId
 * @param {number} logDay
 * @param {string} type
 * @return {string}
 */
function buildNotificationId(studentId, logDay, type) {
  return String(studentId) + '_' + String(logDay) + '_' + String(type);
}

/**
 * Derive event type + deterministic notification ID from attendance fields.
 * @param {Object} params
 * @return {{type:string, notificationId:string}|null}
 */
function deriveNotificationEvent(params) {
  const type = deriveEventTypeForAttendance(
    params.attendanceType,
    params.createdAtMillis,
    params.settings
  );
  if (!type) return null;
  if (!params.studentId || !Number.isInteger(params.logDay)) return null;
  return {
    type: type,
    notificationId: buildNotificationId(params.studentId, params.logDay, type)
  };
}

/**
 * Send attendance notification email for an event type.
 * @param {string} studentName
 * @param {string} guardianEmail
 * @param {string} eventType - arrival | departure | late | absent | earlyDeparture
 *                       (legacy 'time_in'/'time_out' also accepted)
 * @param {Date} createdAt
 * @param {string} [guardianName]
 * @param {string} [schoolNameOverride]
 * @return {Object} {ok, error}
 */
function sendAttendanceEmail(studentName, guardianEmail, eventType, createdAt, guardianName, schoolNameOverride) {
  try {
    // Backward compatibility if a legacy caller passes attendance type.
    let resolvedType = eventType;
    if (resolvedType === 'time_in') resolvedType = 'arrival';
    if (resolvedType === 'time_out') resolvedType = 'departure';
    if (NOTIFICATION_TYPES.indexOf(resolvedType) === -1) {
      resolvedType = 'arrival';
    }

    const isDepartureLike = resolvedType === 'departure' || resolvedType === 'earlyDeparture';
    let actionPhrase = 'arrived at school';
    let statusLabel = 'ARRIVED';
    let sentenceVerb = 'entered';
    if (resolvedType === 'departure') {
      actionPhrase = 'left school';
      statusLabel = 'LEFT';
      sentenceVerb = 'left';
    } else if (resolvedType === 'late') {
      actionPhrase = 'arrived late at school';
      statusLabel = 'LATE';
      sentenceVerb = 'arrived late at';
    } else if (resolvedType === 'earlyDeparture') {
      actionPhrase = 'left school early';
      statusLabel = 'LEFT EARLY';
      sentenceVerb = 'left';
    } else if (resolvedType === 'absent') {
      actionPhrase = 'was marked absent';
      statusLabel = 'ABSENT';
      sentenceVerb = 'was marked absent from';
    }

    // Sender name from Script Property (default "School Attendance")
    const senderName = PropertiesService.getScriptProperties().getProperty('SENDER_NAME') || 'School Attendance';

    // School name: settings/school.schoolName, then Script Property, then fallback
    const schoolName = (typeof schoolNameOverride === 'string' && schoolNameOverride.trim())
      ? schoolNameOverride.trim()
      : resolveSchoolName(null);

    // Optional reply-to from Script Property
    const replyTo = PropertiesService.getScriptProperties().getProperty('REPLY_TO') || null;

    // Optional school phone from Script Property (shown in departure emails)
    const schoolPhone = (PropertiesService.getScriptProperties().getProperty('SCHOOL_PHONE') || '').trim();

    // Format time and day in Asia/Manila
    const manilaTime = formatInTimeZone(createdAt, 'Asia/Manila', 'h:mm a');
    const manilaDay = formatInTimeZone(createdAt, 'Asia/Manila', 'EEE MMM d');

    // Subject: short and specific, no exclamation marks, no ALL CAPS, no promotional words
    const subject = 'Attendance: ' + studentName + ' ' + actionPhrase + ', ' + manilaTime;

    // Wording: identical in plain-text and HTML versions.
    let sentence;
    if (resolvedType === 'earlyDeparture') {
      sentence = studentName + ' left ' + schoolName + ' early at ' + manilaTime + ', ' + manilaDay + '.';
    } else if (resolvedType === 'absent') {
      sentence = studentName + ' was marked absent from ' + schoolName + ' on ' + manilaDay + '.';
    } else if (resolvedType === 'late') {
      sentence = studentName + ' arrived late at ' + schoolName + ' at ' + manilaTime + ', ' + manilaDay + '.';
    } else if (resolvedType === 'departure') {
      sentence = studentName + ' left ' + schoolName + ' at ' + manilaTime + ', ' + manilaDay + '.';
    } else {
      sentence = studentName + ' entered ' + schoolName + ' at ' + manilaTime + ', ' + manilaDay + '.';
    }
    const phoneSentence = (isDepartureLike && schoolPhone)
      ? ' Questions? Call ' + schoolPhone + '.'
      : '';
    const textBody = statusLabel + '  ' + sentence + phoneSentence;

    // HTML-escape all dynamic values
    const escapedStudent = escapeHtml(studentName);
    const escapedSchool = escapeHtml(schoolName);
    const escapedTime = escapeHtml(manilaTime);
    const escapedDay = escapeHtml(manilaDay);
    const escapedPhone = escapeHtml(schoolPhone);
    const escapedSentence = escapeHtml(sentence);

    let chipBackground = '#DDF1E3';
    let chipColor = '#1B6B34';
    if (resolvedType === 'late' || resolvedType === 'departure' || resolvedType === 'earlyDeparture') {
      chipBackground = '#FDEBC8';
      chipColor = '#8A4A0B';
    } else if (resolvedType === 'absent') {
      chipBackground = '#FDE2E1';
      chipColor = '#9B1C1C';
    }

    const footerWording = replyTo
      ? 'This is an automated message from ' + escapedSchool +
        '. You can reply to this email to contact the school office for anything else.'
      : 'This is an automated message from ' + escapedSchool +
        '. Please do not reply; contact your child\'s adviser or the school office for anything else.';
    const phoneHtml = (isDepartureLike && schoolPhone)
      ? '<p style="margin:12px 0 0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0B2A14;">Questions? Call ' + escapedPhone + '.</p>'
      : '';

    // Email-safe HTML card: inline CSS only, no images, no external fonts, no links, no tracking.
    const fontStack = '-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif';
    const htmlBody = '<!DOCTYPE html>' +
      '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
      '<body style="margin:0;padding:24px 12px;background-color:#F6F3EC;font-family:' + fontStack + ';color:#0B2A14;">' +
      '<div style="width:100%;max-width:560px;margin:0 auto;box-sizing:border-box;">' +
      '<div style="background-color:#FFFFFF;border:1px solid #E4DFD0;border-radius:18px;overflow:hidden;">' +
      '<div style="background-color:#0F4A24;padding:20px 24px 16px;border-bottom:4px solid #F5B400;color:#FFFFFF;font-family:' + fontStack + ';font-size:18px;font-weight:700;line-height:1.3;">' + escapedSchool + '</div>' +
      '<div style="padding:24px;">' +
      '<span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:' + chipBackground + ';color:' + chipColor + ';font-family:' + fontStack + ';font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;line-height:1.2;">' + statusLabel + '</span>' +
      '<p style="margin:16px 0 0;font-family:' + fontStack + ';font-size:18px;font-weight:600;line-height:1.5;color:#0B2A14;">' + escapedSentence + '</p>' +
      phoneHtml +
      '</div>' +
      '<div style="padding:16px 24px 20px;border-top:1px solid #E4DFD0;color:#5B6B5F;font-family:' + fontStack + ';font-size:12px;line-height:1.5;">' + footerWording + '</div>' +
      '</div></div></body></html>';

    const mailOptions = {
      to: guardianEmail,
      subject: subject,
      body: textBody,
      htmlBody: htmlBody,
      name: senderName
    };

    if (replyTo) {
      mailOptions.replyTo = replyTo;
    }

    MailApp.sendEmail(mailOptions);

    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message.substring(0, 200) };
  }
}

/**
 * Format a Date in a specific time zone.
 * @param {Date} date
 * @param {string} timeZone
 * @param {string} format - simplified format: 'MMMM d, yyyy' or 'h:mm a'
 * @return {string}
 */
function formatInTimeZone(date, timeZone, format) {
  try {
    return Utilities.formatDate(date, timeZone, format);
  } catch (e) {
    return Utilities.formatDate(date, 'GMT+8', format);
  }
}

/**
 * HTML-escape a string.
 * @param {string} str
 * @return {string}
 */
function escapeHtml(str) {
  var AMP = '&' + 'amp;';
  var LT = '&' + 'lt;';
  var GT = '&' + 'gt;';
  var QUOT = '&' + 'quot;';
  var APOS = '&' + '#39;';
  return String(str)
    .replace(/&/g, AMP)
    .replace(/</g, LT)
    .replace(/>/g, GT)
    .replace(/"/g, QUOT)
    .replace(/'/g, APOS);
}

/**
 * Extract string value from Firestore document field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {string|null}
 */
function getStringField(doc, fieldName) {
  if (!doc || !doc.fields) return null;
  const field = doc.fields[fieldName];
  if (!field) return null;
  return typeof field.stringValue === 'string' ? field.stringValue : null;
}

/**
 * Extract number value from Firestore document field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {number}
 */
function getNumberField(doc, fieldName) {
  if (!doc || !doc.fields) return 0;
  const field = doc.fields[fieldName];
  if (!field) return 0;
  const raw = field.integerValue !== undefined ? field.integerValue : field.doubleValue;
  if (raw === undefined || raw === null) return 0;
  return parseInt(raw, 10);
}

/**
 * Extract a boolean field value (defaults to null when absent/not boolean).
 * @param {Object} doc
 * @param {string} fieldName
 * @return {boolean|null}
 */
function getBooleanField(doc, fieldName) {
  if (!doc || !doc.fields) return null;
  const field = doc.fields[fieldName];
  if (!field || typeof field.booleanValue !== 'boolean') return null;
  return field.booleanValue;
}

/**
 * Extract string array field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {string[]|null}
 */
function getStringArrayField(doc, fieldName) {
  if (!doc || !doc.fields) return null;
  const field = doc.fields[fieldName];
  if (!field || !field.arrayValue || !Array.isArray(field.arrayValue.values)) return null;
  const result = [];
  for (let i = 0; i < field.arrayValue.values.length; i++) {
    const value = field.arrayValue.values[i];
    if (value && typeof value.stringValue === 'string') {
      result.push(value.stringValue);
    }
  }
  return result;
}

/**
 * Extract integer array field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {number[]|null}
 */
function getIntegerArrayField(doc, fieldName) {
  if (!doc || !doc.fields) return null;
  const field = doc.fields[fieldName];
  if (!field || !field.arrayValue || !Array.isArray(field.arrayValue.values)) return null;
  const result = [];
  for (let i = 0; i < field.arrayValue.values.length; i++) {
    const value = field.arrayValue.values[i];
    if (value && value.integerValue !== undefined) {
      const parsed = parseInt(value.integerValue, 10);
      if (!isNaN(parsed)) result.push(parsed);
    }
  }
  return result;
}

/**
 * Extract timestamp value from Firestore document field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {Date|null}
 */
function getTimestampField(doc, fieldName) {
  if (!doc || !doc.fields) return null;
  const field = doc.fields[fieldName];
  if (!field || !field.timestampValue) return null;
  try {
    return new Date(field.timestampValue);
  } catch (e) {
    return null;
  }
}

/**
 * Parse the FCM_SERVICE_ACCOUNT script property. Returns null when absent/invalid.
 * Never logs or returns the JSON in errors.
 * @return {Object|null}
 */
function getServiceAccountConfig() {
  const raw = PropertiesService.getScriptProperties().getProperty('FCM_SERVICE_ACCOUNT');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.client_email || !parsed.private_key) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

/**
 * Base64url encode a byte array.
 * @param {number[]|string[]} bytes
 * @return {string}
 */
function base64UrlEncodeBytes(bytes) {
  let encoded = Utilities.base64EncodeWebSafe(bytes);
  encoded = String(encoded || '');
  return encoded.replace(/=+$/g, '');
}

/**
 * Base64url encode a UTF-8 string.
 * @param {string} value
 * @return {string}
 */
function base64UrlEncodeString(value) {
  return base64UrlEncodeBytes(Utilities.newBlob(String(value)).getBytes());
}

/**
 * Get a cached OAuth access token for the FCM service account (datastore + messaging).
 * Never logs the key, assertion, or token.
 * @return {string}
 */
function getServiceAccountAccessToken() {
  const sa = getServiceAccountConfig();
  if (!sa) {
    throw new Error('FCM_SERVICE_ACCOUNT not configured');
  }

  const cacheKey = 'fcm_oauth_token_' + String(sa.client_email).replace(/[^a-zA-Z0-9_-]/g, '_');
  let cache = null;
  try {
    cache = CacheService.getScriptCache();
  } catch (e) {
    cache = null;
  }
  if (cache) {
    try {
      const cached = cache.get(cacheKey);
      if (cached) return cached;
    } catch (e) {
      // Ignore cache errors and fetch a fresh token.
    }
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const tokenUrl = sa.token_uri || DEFAULT_OAUTH_TOKEN_URL;
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope: FCM_OAUTH_SCOPES,
    aud: tokenUrl,
    iat: nowSeconds,
    exp: nowSeconds + 3600
  };
  const unsigned = base64UrlEncodeString(JSON.stringify(header)) + '.' +
    base64UrlEncodeString(JSON.stringify(claims));
  const privateKey = String(sa.private_key).replace(/\\n/g, '\n');
  const signatureBytes = Utilities.computeRsaSha256Signature(unsigned, privateKey);
  const assertion = unsigned + '.' + base64UrlEncodeBytes(signatureBytes);

  const response = UrlFetchApp.fetch(tokenUrl, {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') +
      '&assertion=' + encodeURIComponent(assertion),
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  if (code !== 200) {
    throw new Error('Service account auth failed: HTTP ' + code);
  }
  let parsed;
  try {
    parsed = JSON.parse(response.getContentText());
  } catch (e) {
    throw new Error('Service account auth response invalid');
  }
  if (!parsed || !parsed.access_token) {
    throw new Error('Service account auth failed: no access token');
  }
  const expiresIn = Number(parsed.expires_in) || 3600;
  const ttl = Math.min(OAUTH_TOKEN_CACHE_SECONDS, Math.max(60, expiresIn - 60));
  if (cache) {
    try {
      cache.put(cacheKey, parsed.access_token, ttl);
    } catch (e) {
      // Caching is best-effort.
    }
  }
  return parsed.access_token;
}

/**
 * Parse notification channel state from a notification document.
 * @param {Object|null} doc
 * @return {Object}
 */
function parseNotificationChannelState(doc) {
  const fields = doc && doc.fields ? doc.fields : {};
  const hasChannels = !!(fields.channels && fields.channels.mapValue && fields.channels.mapValue.fields);
  let emailStatus = null;
  let pushStatus = null;
  if (hasChannels) {
    const cf = fields.channels.mapValue.fields;
    emailStatus = cf.email && typeof cf.email.stringValue === 'string' ? cf.email.stringValue : null;
    pushStatus = cf.push && typeof cf.push.stringValue === 'string' ? cf.push.stringValue : null;
  }
  const hasPushAttempts = !!(fields.pushAttempts && fields.pushAttempts.integerValue !== undefined);
  const pushAttempts = hasPushAttempts ? parseInt(fields.pushAttempts.integerValue, 10) : 0;
  const pushLastError = fields.pushLastError && typeof fields.pushLastError.stringValue === 'string'
    ? fields.pushLastError.stringValue
    : null;
  return {
    hasChannels: hasChannels,
    legacyStatus: getStringField(doc, 'status'),
    emailStatus: emailStatus,
    emailAttempts: getNumberField(doc, 'attempts'),
    pushState: hasChannels ? {
      status: pushStatus || 'pending',
      attempts: hasPushAttempts ? pushAttempts : null,
      lastError: pushLastError,
      clearLastError: false
    } : null,
    pushStatus: pushStatus,
    pushAttempts: pushAttempts,
    pushLastError: pushLastError
  };
}

/**
 * List device documents for a parent using the service-account token.
 * @param {string} uid
 * @param {string} accessToken
 * @return {Object[]} [{deviceId, token}]
 */
function listParentDevices(uid, accessToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID not configured');
  const baseUrl = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents/parents/' + encodeURIComponent(uid) + '/devices';
  const devices = [];
  let pageToken = null;
  let guard = 0;
  do {
    guard++;
    if (guard > 20) break;
    let url = baseUrl + '?pageSize=100';
    if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);
    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { 'Authorization': 'Bearer ' + accessToken },
      muteHttpExceptions: true
    });
    const code = response.getResponseCode();
    if (code !== 200) {
      throw new Error('Device list failed: HTTP ' + code);
    }
    let parsed;
    try {
      parsed = JSON.parse(response.getContentText() || '{}');
    } catch (e) {
      throw new Error('Device list response invalid');
    }
    const docs = parsed && Array.isArray(parsed.documents) ? parsed.documents : [];
    for (let i = 0; i < docs.length; i++) {
      const token = getStringField(docs[i], 'token');
      if (!token) continue;
      devices.push({
        deviceId: getDocIdFromName(docs[i].name),
        token: token
      });
    }
    pageToken = parsed && parsed.nextPageToken ? parsed.nextPageToken : null;
  } while (pageToken);
  return devices;
}

/**
 * Delete a dead device document using the service-account token.
 * @param {string} uid
 * @param {string} deviceId
 * @param {string} accessToken
 * @return {boolean}
 */
function deleteParentDevice(uid, deviceId, accessToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID not configured');
  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents/parents/' + encodeURIComponent(uid) +
    '/devices/' + encodeURIComponent(deviceId);
  const response = UrlFetchApp.fetch(url, {
    method: 'delete',
    headers: { 'Authorization': 'Bearer ' + accessToken },
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  return code === 200 || code === 404;
}

/**
 * Plain text first name only (no LRN or other sensitive fields in push payloads).
 * @param {string} studentName
 * @return {string}
 */
function getPushFirstName(studentName) {
  const trimmed = String(studentName || '').trim();
  if (!trimmed) return 'Student';
  const parts = trimmed.split(/\s+/);
  return parts[0] || 'Student';
}

/**
 * Build a privacy-safe push payload containing only first name and event.
 * @param {string} studentName
 * @param {string} type
 * @param {string} studentId
 * @param {string} notificationId
 * @return {{title:string, body:string, data:Object}}
 */
function buildPushPayload(studentName, type, studentId, notificationId) {
  const firstName = getPushFirstName(studentName);
  let title = 'Attendance update';
  let phrase = 'attendance updated';
  if (type === 'arrival') {
    title = 'Arrived at school';
    phrase = 'arrived at school';
  } else if (type === 'departure') {
    title = 'Left school';
    phrase = 'left school';
  } else if (type === 'late') {
    title = 'Late arrival';
    phrase = 'arrived late';
  } else if (type === 'absent') {
    title = 'Marked absent';
    phrase = 'was marked absent';
  } else if (type === 'earlyDeparture') {
    title = 'Left school early';
    phrase = 'left school early';
  }
  return {
    title: title,
    body: firstName + ' ' + phrase,
    data: {
      type: String(type),
      studentId: String(studentId),
      notificationId: String(notificationId)
    }
  };
}

/**
 * Send one FCM HTTP v1 message.
 * @return {{ok:boolean, statusCode:number, errorCode:string, transient:boolean, permanent:boolean}}
 */
function sendFcmMessage(accessToken, projectId, deviceToken, message) {
  const url = 'https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(projectId) + '/messages:send';
  const payload = {
    message: {
      token: deviceToken,
      notification: {
        title: message.title,
        body: message.body
      },
      data: message.data
    }
  };
  const response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'Authorization': 'Bearer ' + accessToken },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  if (code === 200) {
    return { ok: true, statusCode: code, errorCode: '', transient: false, permanent: false };
  }
  let err = {};
  try {
    const parsed = JSON.parse(response.getContentText() || '{}');
    err = (parsed && parsed.error) || {};
  } catch (e) {
    err = {};
  }
  const status = err && typeof err.status === 'string' ? err.status : '';
  let errorCode = status;
  if (err && Array.isArray(err.details)) {
    for (let i = 0; i < err.details.length; i++) {
      const detail = err.details[i];
      if (detail && typeof detail.errorCode === 'string' && detail.errorCode) {
        errorCode = detail.errorCode;
        break;
      }
    }
  }
  const transient = code === 429 || code === 500 || code === 503 ||
    status === 'UNAVAILABLE' || errorCode === 'UNAVAILABLE';
  const permanent = errorCode === 'UNREGISTERED' || status === 'UNREGISTERED' ||
    errorCode === 'INVALID_ARGUMENT' || status === 'INVALID_ARGUMENT';
  return {
    ok: false,
    statusCode: code,
    errorCode: errorCode || ('HTTP ' + code),
    transient: transient,
    permanent: permanent
  };
}

/**
 * Deliver the push channel independently. Returns null when push is unconfigured
 * and should be left untouched for backwards compatibility.
 * @param {Object} params
 * @return {Object|null}
 */
function deliverPushChannel(params) {
  if (params.dryRun) {
    return { status: 'skipped', attempts: 0, lastError: null, clearLastError: true, reason: 'dry_run' };
  }
  if (!params.hasChannels) return null;
  const existing = params.existingPushState || { status: 'pending', attempts: null, lastError: null };
  if (existing.status === 'sent') {
    return {
      status: 'sent',
      attempts: typeof existing.attempts === 'number' ? existing.attempts : 0,
      lastError: null,
      clearLastError: true,
      preserved: true
    };
  }
  if (!isPushEnabledForEvent(params.prefs, params.type)) {
    return {
      status: 'skipped',
      attempts: typeof existing.attempts === 'number' ? existing.attempts : 0,
      lastError: null,
      clearLastError: true,
      reason: 'preferences'
    };
  }
  const serviceAccount = getServiceAccountConfig();
  if (!serviceAccount) {
    return { preserve: true };
  }
  if (existing.status === 'skipped') {
    return {
      status: 'skipped',
      attempts: typeof existing.attempts === 'number' ? existing.attempts : 0,
      lastError: null,
      clearLastError: true,
      preserved: true
    };
  }
  const existingAttempts = typeof existing.attempts === 'number' ? existing.attempts : 0;
  if ((existing.status === 'failed' || existing.status === 'retrying') &&
      existingAttempts >= MAX_PUSH_ATTEMPTS) {
    return {
      status: existing.status,
      attempts: existingAttempts,
      lastError: existing.lastError || 'push attempts exhausted',
      clearLastError: false,
      preserved: true
    };
  }

  let accessToken;
  try {
    accessToken = getServiceAccountAccessToken();
  } catch (e) {
    return {
      status: 'failed',
      attempts: Math.min(MAX_PUSH_ATTEMPTS, existingAttempts + 1),
      lastError: 'FCM auth failed',
      clearLastError: false
    };
  }

  let parentRecord = params.parentRecord || null;
  if (!parentRecord) {
    parentRecord = findParentByEmail(params.guardianEmail, accessToken);
  }
  if (!parentRecord || !parentRecord.uid) {
    return {
      status: 'skipped',
      attempts: 0,
      lastError: null,
      clearLastError: true,
      reason: 'no_parent'
    };
  }

  let devices;
  try {
    devices = listParentDevices(parentRecord.uid, accessToken);
  } catch (e) {
    return {
      status: 'failed',
      attempts: Math.min(MAX_PUSH_ATTEMPTS, existingAttempts + 1),
      lastError: 'device list failed',
      clearLastError: false
    };
  }
  if (!devices.length) {
    return {
      status: 'skipped',
      attempts: 0,
      lastError: null,
      clearLastError: true,
      reason: 'no_devices'
    };
  }

  const projectId = serviceAccount.project_id ||
    PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  const message = buildPushPayload(
    params.studentName,
    params.type,
    params.studentId,
    params.notificationId
  );
  const remainingAttempts = Math.max(0, MAX_PUSH_ATTEMPTS - existingAttempts);
  let sentCount = 0;
  let overallAttempts = existingAttempts;
  let lastError = null;
  let sawTransient = false;

  for (let d = 0; d < devices.length; d++) {
    const device = devices[d];
    let tokenDone = false;
    let tokenAttempt = 0;
    while (tokenAttempt < remainingAttempts && !tokenDone) {
      tokenAttempt++;
      const overall = existingAttempts + tokenAttempt;
      if (overall > overallAttempts) overallAttempts = overall;
      const sendRes = sendFcmMessage(accessToken, projectId, device.token, message);
      if (sendRes.ok) {
        sentCount++;
        tokenDone = true;
        break;
      }
      lastError = sendRes.errorCode || 'push failed';
      if (sendRes.permanent) {
        if (sendRes.errorCode === 'UNREGISTERED' || sendRes.errorCode === 'INVALID_ARGUMENT') {
          try {
            deleteParentDevice(parentRecord.uid, device.deviceId, accessToken);
          } catch (e) {
            // Device cleanup is best-effort; delivery outcome is still permanent.
          }
        }
        tokenDone = true;
        break;
      }
      if (sendRes.transient) {
        sawTransient = true;
        if (tokenAttempt < remainingAttempts) {
          const delay = PUSH_RETRY_BASE_MS * Math.pow(2, tokenAttempt - 1);
          try {
            Utilities.sleep(delay);
          } catch (e) {
            // Sleep is best-effort in tests/runtime.
          }
          continue;
        }
        tokenDone = true;
        break;
      }
      tokenDone = true;
      break;
    }
  }

  if (sentCount > 0) {
    return {
      status: 'sent',
      attempts: overallAttempts || 1,
      lastError: null,
      clearLastError: true
    };
  }
  if (sawTransient && overallAttempts < MAX_PUSH_ATTEMPTS) {
    return {
      status: 'retrying',
      attempts: overallAttempts,
      lastError: lastError || 'UNAVAILABLE',
      clearLastError: false
    };
  }
  return {
    status: 'failed',
    attempts: overallAttempts || Math.min(MAX_PUSH_ATTEMPTS, existingAttempts + 1),
    lastError: lastError || 'push failed',
    clearLastError: false
  };
}

/**
 * Attempt email delivery for trigger-driven notifications.
 * @return {{status:string, lastError:string|null, quotaError:boolean}}
 */
function attemptEmailDelivery(studentName, guardianEmail, type, createdAt, guardianName, schoolName, prefs, dryRun) {
  if (dryRun) return { status: 'skipped', lastError: null, quotaError: false };
  if (!isEmailEnabledForEvent(prefs, type)) {
    return { status: 'skipped', lastError: null, quotaError: false };
  }
  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining <= 0) {
    return { status: 'failed', lastError: 'daily limit reached', quotaError: true };
  }
  const res = sendAttendanceEmail(studentName, guardianEmail, type, createdAt, guardianName, schoolName);
  if (res.ok) return { status: 'sent', lastError: null, quotaError: false };
  return { status: 'failed', lastError: res.error, quotaError: false };
}

function getCachedParent(guardianEmail, accessToken, caches) {
  const key = String(guardianEmail || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(caches.parents, key)) return caches.parents[key];
  const rec = findParentByEmail(guardianEmail, accessToken);
  caches.parents[key] = rec;
  return rec;
}

function getCachedStudent(studentId, accessToken, caches) {
  if (Object.prototype.hasOwnProperty.call(caches.students, studentId)) return caches.students[studentId];
  const doc = getFirestoreDocWithToken(studentId, 'students', accessToken);
  caches.students[studentId] = doc;
  return doc;
}

function getCachedAttendance(attendanceId, accessToken, caches) {
  if (Object.prototype.hasOwnProperty.call(caches.attendance, attendanceId)) return caches.attendance[attendanceId];
  const doc = getFirestoreDocWithToken(attendanceId, 'attendance', accessToken);
  caches.attendance[attendanceId] = doc;
  return doc;
}

function notificationEmailNeedsRetry(doc, state) {
  const attempts = state.emailAttempts;
  if (state.hasChannels) {
    if ((state.emailStatus === 'failed' || state.emailStatus === 'retrying') &&
        attempts < MAX_EMAIL_ATTEMPTS) return true;
  } else if (state.legacyStatus === 'failed' && attempts < MAX_EMAIL_ATTEMPTS) {
    return true;
  }
  if (state.legacyStatus === 'sending' && attempts < MAX_EMAIL_ATTEMPTS) {
    const updatedAt = getTimestampField(doc, 'updatedAt');
    if (updatedAt && (Date.now() - updatedAt.getTime()) > STALE_SENDING_MS) return true;
  }
  return false;
}

function notificationPushNeedsRetry(state) {
  return state.hasChannels &&
    (state.pushStatus === 'failed' || state.pushStatus === 'retrying') &&
    state.pushAttempts < MAX_PUSH_ATTEMPTS;
}

function notificationStateHandled(state) {
  if (!state) return false;
  const emailDone = state.legacyStatus === 'sent' || state.legacyStatus === 'skipped' ||
    state.emailStatus === 'sent' || state.emailStatus === 'skipped' ||
    state.emailAttempts >= MAX_EMAIL_ATTEMPTS;
  const pushDone = !state.hasChannels || state.pushStatus === 'sent' || state.pushStatus === 'skipped' ||
    state.pushAttempts >= MAX_PUSH_ATTEMPTS;
  return emailDone && pushDone;
}

function getNotificationDeliveryContext(doc, accessToken, nowMillis, caches) {
  const studentId = getStringField(doc, 'studentId') || '';
  let guardianEmail = getStringField(doc, 'guardianEmail') || '';
  const type = getStringField(doc, 'type') || 'arrival';
  const logDay = getNumberField(doc, 'logDay');
  const attendanceId = getStringField(doc, 'attendanceId') || '';
  const studentDoc = studentId ? getCachedStudent(studentId, accessToken, caches) : null;
  const attendanceDoc = attendanceId ? getCachedAttendance(attendanceId, accessToken, caches) : null;
  if (!guardianEmail && studentDoc) guardianEmail = getStringField(studentDoc, 'guardianEmail') || '';
  const studentName = (attendanceDoc && getStringField(attendanceDoc, 'studentName')) ||
    (studentDoc && getStringField(studentDoc, 'studentName')) || 'Student';
  const guardianName = (studentDoc && getStringField(studentDoc, 'guardianName')) || 'Parent or Guardian';
  const createdAt = (attendanceDoc && getTimestampField(attendanceDoc, 'createdAt')) ||
    getTimestampField(doc, 'createdAt') || new Date(nowMillis);
  return {
    studentId: studentId,
    guardianEmail: guardianEmail,
    type: type,
    logDay: logDay,
    studentName: studentName,
    guardianName: guardianName,
    createdAt: createdAt
  };
}

function processRetryNotification(doc, notificationId, accessToken, settings, nowMillis, dryRun, caches) {
  const state = parseNotificationChannelState(doc);
  const emailNeeds = notificationEmailNeedsRetry(doc, state);
  const pushNeeds = notificationPushNeedsRetry(state);
  if (!emailNeeds && !pushNeeds) return { attempted: false, state: state };
  const ctx = getNotificationDeliveryContext(doc, accessToken, nowMillis, caches);
  if (!ctx.guardianEmail) return { attempted: false, state: state };
  const parentRecord = getCachedParent(ctx.guardianEmail, accessToken, caches);
  const prefs = parentRecord ? parentRecord.prefs : null;
  const schoolName = resolveSchoolName(settings);
  let emailClaimed = false;
  let emailAttempts = state.emailAttempts;
  let currentPushState = state.pushState;
  if (emailNeeds) {
    const claim = evaluateExistingNotification(notificationId, doc, accessToken);
    if (claim.ok && claim.status === 'claimed') {
      emailClaimed = true;
      emailAttempts = state.emailAttempts + 1;
      if (claim.pushState) currentPushState = claim.pushState;
    }
  }
  // Push is attempted before email for the absent/trigger pass.
  let pushStateResult = currentPushState;
  const shouldAttemptPush = state.hasChannels &&
    (pushNeeds || (emailClaimed && currentPushState &&
      currentPushState.status !== 'sent' && currentPushState.status !== 'skipped'));
  if (shouldAttemptPush) {
    const pushRes = deliverPushChannel({
      notificationId: notificationId,
      studentId: ctx.studentId,
      logDay: ctx.logDay,
      type: ctx.type,
      guardianEmail: ctx.guardianEmail,
      studentName: ctx.studentName,
      prefs: prefs,
      existingPushState: currentPushState,
      hasChannels: state.hasChannels,
      parentRecord: parentRecord,
      firestoreAuthToken: accessToken,
      dryRun: dryRun
    });
    if (pushRes && !pushRes.preserve) {
      pushStateResult = {
        status: pushRes.status,
        attempts: typeof pushRes.attempts === 'number' ? pushRes.attempts : 0,
        lastError: pushRes.lastError || null,
        clearLastError: !!pushRes.clearLastError || !pushRes.lastError
      };
    }
  }
  if (emailClaimed) {
    const emailRes = attemptEmailDelivery(
      ctx.studentName, ctx.guardianEmail, ctx.type, ctx.createdAt,
      ctx.guardianName, schoolName, prefs, dryRun
    );
    const finalStatus = emailRes.status;
    const lastErr = finalStatus === 'failed' ? emailRes.lastError : null;
    commitNotificationUpdate(notificationId, finalStatus, lastErr, accessToken, null, false, true, pushStateResult);
    return {
      attempted: true,
      state: {
        hasChannels: true,
        legacyStatus: finalStatus,
        emailStatus: finalStatus,
        emailAttempts: emailAttempts,
        pushStatus: pushStateResult ? pushStateResult.status : state.pushStatus,
        pushAttempts: pushStateResult && typeof pushStateResult.attempts === 'number'
          ? pushStateResult.attempts : state.pushAttempts,
        pushLastError: pushStateResult ? pushStateResult.lastError : null
      }
    };
  }
  if (shouldAttemptPush && pushStateResult && state.hasChannels) {
    commitPushChannelUpdate(
      notificationId,
      accessToken,
      pushStateResult,
      state.emailStatus || 'pending'
    );
    return {
      attempted: true,
      state: {
        hasChannels: true,
        legacyStatus: state.legacyStatus,
        emailStatus: state.emailStatus,
        emailAttempts: state.emailAttempts,
        pushStatus: pushStateResult.status,
        pushAttempts: typeof pushStateResult.attempts === 'number'
          ? pushStateResult.attempts : state.pushAttempts,
        pushLastError: pushStateResult.lastError || null
      }
    };
  }
  return { attempted: false, state: state };
}

function createAbsentNotificationForStudent(studentDoc, studentId, logDay, accessToken, settings, nowMillis, dryRun, caches) {
  const notificationId = buildNotificationId(studentId, logDay, 'absent');
  const guardianEmail = getStringField(studentDoc, 'guardianEmail') || '';
  const studentName = getStringField(studentDoc, 'studentName') || 'Student';
  const guardianName = getStringField(studentDoc, 'guardianName') || 'Parent or Guardian';
  const createRes = commitNotificationCreate(notificationId, {
    attendanceId: '',
    studentId: studentId,
    logDay: logDay,
    type: 'absent',
    guardianEmail: guardianEmail
  }, accessToken);
  if (!createRes.ok) {
    if (createRes.status === 'exists') {
      const existing = getFirestoreDocWithToken(notificationId, 'notifications', accessToken);
      if (existing) {
        return { attempted: false, state: parseNotificationChannelState(existing), exists: true };
      }
    }
    return { attempted: false, state: null, error: true };
  }

  const parentRecord = getCachedParent(guardianEmail, accessToken, caches);
  const prefs = parentRecord ? parentRecord.prefs : null;
  const schoolName = resolveSchoolName(settings);
  const existingPushState = { status: 'pending', attempts: null, lastError: null, clearLastError: false };
  const pushRes = deliverPushChannel({
    notificationId: notificationId,
    studentId: studentId,
    logDay: logDay,
    type: 'absent',
    guardianEmail: guardianEmail,
    studentName: studentName,
    prefs: prefs,
    existingPushState: existingPushState,
    hasChannels: true,
    parentRecord: parentRecord,
    firestoreAuthToken: accessToken,
    dryRun: dryRun
  });
  let pushState = existingPushState;
  if (pushRes && !pushRes.preserve) {
    pushState = {
      status: pushRes.status,
      attempts: typeof pushRes.attempts === 'number' ? pushRes.attempts : 0,
      lastError: pushRes.lastError || null,
      clearLastError: !!pushRes.clearLastError || !pushRes.lastError
    };
  }
  const emailRes = attemptEmailDelivery(
    studentName, guardianEmail, 'absent', new Date(nowMillis),
    guardianName, schoolName, prefs, dryRun
  );
  const finalStatus = emailRes.status;
  const lastErr = finalStatus === 'failed' ? emailRes.lastError : null;
  commitNotificationUpdate(notificationId, finalStatus, lastErr, accessToken, null, false, true, pushState);
  return {
    attempted: true,
    state: {
      hasChannels: true,
      legacyStatus: finalStatus,
      emailStatus: finalStatus,
      emailAttempts: 1,
      pushStatus: pushState.status,
      pushAttempts: typeof pushState.attempts === 'number' ? pushState.attempts : 0,
      pushLastError: pushState.lastError || null
    }
  };
}

/**
 * Time-driven trigger entry point. Runs after absentAfter on school days.
 * Safe to run repeatedly; processes in batches with a ~4 minute budget.
 * @return {Object}
 */
function sendAbsentNotifications() {
  return processAbsentNotifications(Date.now());
}

function processAbsentNotifications(nowMillis) {
  const startedAt = Date.now();
  const effectiveNow = typeof nowMillis === 'number' ? nowMillis : Date.now();
  const logDay = logDayFromMillisGS(effectiveNow);
  const props = PropertiesService.getScriptProperties();
  let accessToken;
  try {
    accessToken = getServiceAccountAccessToken();
  } catch (e) {
    return { ok: false, status: 'error', reason: 'service_account' };
  }
  const settingsDoc = getFirestoreDocWithToken('school', 'settings', accessToken);
  const settings = parseSettingsFromDoc(settingsDoc);
  const doneLogDay = props.getProperty('ABSENT_DONE_LOGDAY');
  if (doneLogDay === String(logDay)) {
    return { ok: true, status: 'skipped', reason: 'already_done', logDay: logDay };
  }
  const absentAfter = (settings.absentAfter && TIME_RE.test(settings.absentAfter))
    ? settings.absentAfter : DEFAULT_SETTINGS.absentAfter;
  if (manilaMinutes(effectiveNow) < parseTimeToMinutes(absentAfter)) {
    return { ok: true, status: 'skipped', reason: 'before_absent_after', logDay: logDay };
  }
  if (isNoClassLogDayGS({ logDay: logDay, settings: settings, studentDoc: null, nowMillis: effectiveNow })) {
    return { ok: true, status: 'skipped', reason: 'no_class', logDay: logDay };
  }

  let studentsDocs;
  let attendanceDocs;
  let notificationDocs;
  try {
    studentsDocs = queryFirestoreCollection('students', {
      field: { fieldPath: 'approved' },
      op: 'EQUAL',
      value: { booleanValue: true }
    }, accessToken);
    attendanceDocs = queryFirestoreCollection('attendance', {
      field: { fieldPath: 'logDay' },
      op: 'EQUAL',
      value: { integerValue: String(logDay) }
    }, accessToken);
    notificationDocs = queryFirestoreCollection('notifications', {
      field: { fieldPath: 'logDay' },
      op: 'EQUAL',
      value: { integerValue: String(logDay) }
    }, accessToken);
  } catch (e) {
    return { ok: false, status: 'error', reason: 'query_failed', logDay: logDay };
  }

  const dryRun = props.getProperty('EMAIL_DRY_RUN') === 'true';
  const caches = { students: {}, attendance: {}, parents: {} };
  const attendanceByStudent = {};
  for (let i = 0; i < attendanceDocs.length; i++) {
    const sid = getStringField(attendanceDocs[i], 'studentId');
    if (sid) attendanceByStudent[sid] = true;
  }
  const statesById = {};
  for (let i = 0; i < notificationDocs.length; i++) {
    const nid = getDocIdFromName(notificationDocs[i].name);
    if (nid) statesById[nid] = parseNotificationChannelState(notificationDocs[i]);
  }

  const stats = { ok: true, logDay: logDay, retried: 0, created: 0, handledExisting: 0, remaining: 0, timedOut: false };
  let timedOut = false;

  // Retry pass for today's notifications with failed/retrying channels.
  const retryDocs = [];
  for (let i = 0; i < notificationDocs.length; i++) {
    const doc = notificationDocs[i];
    const nid = getDocIdFromName(doc.name);
    const state = statesById[nid];
    if (state && (notificationEmailNeedsRetry(doc, state) || notificationPushNeedsRetry(state))) {
      retryDocs.push({ id: nid, doc: doc });
    }
  }
  for (let start = 0; start < retryDocs.length; start += ABSENT_BATCH_SIZE) {
    if (Date.now() - startedAt >= ABSENT_RUN_BUDGET_MS) { timedOut = true; break; }
    const end = Math.min(start + ABSENT_BATCH_SIZE, retryDocs.length);
    for (let j = start; j < end; j++) {
      if (Date.now() - startedAt >= ABSENT_RUN_BUDGET_MS) { timedOut = true; break; }
      const item = retryDocs[j];
      const result = processRetryNotification(
        item.doc, item.id, accessToken, settings, effectiveNow, dryRun, caches
      );
      if (result.state) statesById[item.id] = result.state;
      if (result.attempted) stats.retried++;
    }
    if (timedOut) break;
  }

  const eligible = [];
  if (!timedOut) {
    for (let i = 0; i < studentsDocs.length; i++) {
      const doc = studentsDocs[i];
      if (getBooleanField(doc, 'approved') !== true) continue;
      const status = getStringField(doc, 'status');
      if (status === 'withdrawn') continue;
      const studentId = getStringField(doc, 'id') || getDocIdFromName(doc.name);
      if (!studentId) continue;
      if (attendanceByStudent[studentId]) continue;
      if (isNoClassLogDayGS({
        logDay: logDay,
        settings: settings,
        studentDoc: doc,
        nowMillis: effectiveNow
      })) continue;
      eligible.push({ doc: doc, studentId: studentId });
    }

    for (let start = 0; start < eligible.length; start += ABSENT_BATCH_SIZE) {
      if (Date.now() - startedAt >= ABSENT_RUN_BUDGET_MS) { timedOut = true; break; }
      const end = Math.min(start + ABSENT_BATCH_SIZE, eligible.length);
      for (let j = start; j < end; j++) {
        if (Date.now() - startedAt >= ABSENT_RUN_BUDGET_MS) { timedOut = true; break; }
        const item = eligible[j];
        const notificationId = buildNotificationId(item.studentId, logDay, 'absent');
        if (Object.prototype.hasOwnProperty.call(statesById, notificationId)) {
          if (notificationStateHandled(statesById[notificationId])) {
            stats.handledExisting++;
          }
          continue;
        }
        const result = createAbsentNotificationForStudent(
          item.doc, item.studentId, logDay, accessToken,
          settings, effectiveNow, dryRun, caches
        );
        if (result.state) statesById[notificationId] = result.state;
        if (result.attempted) stats.created++;
      }
      if (timedOut) break;
    }

    // Count any eligible student whose notification is not fully handled/exhausted.
    for (let i = 0; i < eligible.length; i++) {
      const nid = buildNotificationId(eligible[i].studentId, logDay, 'absent');
      if (!statesById[nid] || !notificationStateHandled(statesById[nid])) {
        stats.remaining++;
      }
    }
  } else {
    stats.remaining = -1;
  }

  stats.timedOut = timedOut;
  if (!timedOut && stats.remaining === 0) {
    props.setProperty('ABSENT_DONE_LOGDAY', String(logDay));
    stats.done = true;
  } else {
    stats.done = false;
  }
  stats.status = timedOut ? 'partial' : 'done';
  return stats;
}

/**
 * Install a single 15-minute time-driven trigger for absent notifications.
 * Removes any existing sendAbsentNotifications triggers first.
 * @return {Object}
 */
function installAbsentTrigger() {
  removeAbsentTrigger();
  ScriptApp.newTrigger('sendAbsentNotifications')
    .timeBased()
    .everyMinutes(15)
    .create();
  return { ok: true, handler: 'sendAbsentNotifications', everyMinutes: 15 };
}

/**
 * Remove all time-driven sendAbsentNotifications triggers.
 * @return {Object}
 */
function removeAbsentTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  for (let i = 0; i < triggers.length; i++) {
    try {
      if (triggers[i].getHandlerFunction() === 'sendAbsentNotifications') {
        ScriptApp.deleteTrigger(triggers[i]);
        removed++;
      }
    } catch (e) {
      // Ignore triggers that cannot be inspected/removed.
    }
  }
  return { ok: true, removed: removed };
}

/**
 * Create JSON response with proper headers.
 * @param {Object} data
 * @param {number} statusCode
 * @return {TextOutput}
 */
function jsonResponse(data, statusCode) {
  const output = ContentService.createTextOutput(JSON.stringify(data));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}

function checkFcmSetup() {
  const sa = getServiceAccountConfig();
  console.log('service account parsed: ' + !!sa);
  if (sa) {
    console.log('client_email: ' + sa.client_email);
    console.log('project_id: ' + sa.project_id);
    try {
      getServiceAccountAccessToken();
      console.log('token request: OK');
    } catch (e) {
      console.log('token request failed: ' + e.message);
    }
  } else {
    const raw = PropertiesService.getScriptProperties().getProperty('FCM_SERVICE_ACCOUNT');
    console.log('property exists: ' + !!raw);
    console.log('property length: ' + (raw ? raw.length : 0));
    console.log('starts with {: ' + (raw ? raw.trim().charAt(0) === '{' : false));
  }
}