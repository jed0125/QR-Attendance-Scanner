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

    // Respect parent notification preferences. Missing parent document or
    // missing prefs means all defaults (enabled).
    const parentPrefs = getParentPrefsByEmail(guardianEmail, idToken);
    if (!isEmailEnabledForEvent(parentPrefs, expectedEvent.type)) {
      const skipRes = commitNotificationUpdate(
        notificationId,
        'skipped',
        null,
        idToken,
        null,
        hadLastError,
        hasChannels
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

    // Check dry-run mode
    const dryRun = PropertiesService.getScriptProperties().getProperty('EMAIL_DRY_RUN') === 'true';
    if (dryRun) {
      const skipRes = commitNotificationUpdate(
        notificationId,
        'skipped',
        null,
        idToken,
        null,
        hadLastError,
        hasChannels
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

    // Check daily email quota
    const remainingQuota = MailApp.getRemainingDailyQuota();
    if (remainingQuota <= 0) {
      commitNotificationUpdate(notificationId, 'failed', 'daily limit reached', idToken, null, false, hasChannels);
      return jsonResponse({ ok: false, error: 'quota', remainingQuota: 0 });
    }

    // Send the email
    const schoolName = resolveSchoolName(settings);
    const emailResult = sendAttendanceEmail(
      studentName,
      guardianEmail,
      expectedEvent.type,
      createdAt,
      guardianName,
      schoolName
    );
    if (emailResult.ok) {
      let updateSuccess = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const updateRes = commitNotificationUpdate(
          notificationId,
          'sent',
          null,
          idToken,
          null,
          hadLastError,
          hasChannels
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

      return jsonResponse({ ok: true, status: 'sent', remainingQuota: MailApp.getRemainingDailyQuota() });
    } else {
      commitNotificationUpdate(notificationId, 'failed', emailResult.error, idToken, null, false, hasChannels);
      return jsonResponse({ ok: false, status: 'failed', reason: emailResult.error, remainingQuota: MailApp.getRemainingDailyQuota() });
    }

  } catch (error) {
    // Never leak stack traces or tokens in responses
    console.error('doPost error: ' + error.message);
    return jsonResponse({ ok: false, error: 'Internal error' }, 500);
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
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents/' + collection + '/' + encodeURIComponent(docId);

  const options = {
    method: 'get',
    headers: {
      'Authorization': 'Bearer ' + idToken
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
 * Look up a parent document by guardian email with a Firestore runQuery call.
 * Returns the parent's prefs map (with defaults filled in) or null.
 * @param {string} guardianEmail
 * @param {string} idToken
 * @return {Object|null}
 */
function getParentPrefsByEmail(guardianEmail, idToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId || !guardianEmail) {
    return null;
  }

  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId +
    '/databases/(default)/documents:runQuery';

  const body = {
    structuredQuery: {
      from: [{ collectionId: 'parents' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'email' },
          op: 'EQUAL',
          value: { stringValue: String(guardianEmail).toLowerCase() }
        }
      },
      limit: 1
    }
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'Authorization': 'Bearer ' + idToken
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    if (response.getResponseCode() !== 200) {
      return null;
    }
    const parsed = JSON.parse(response.getContentText());
    if (!Array.isArray(parsed)) {
      return null;
    }
    for (let i = 0; i < parsed.length; i++) {
      const entry = parsed[i];
      if (entry && entry.document && entry.document.fields) {
        return parseParentPrefsFromDoc(entry.document);
      }
    }
  } catch (e) {
    return null;
  }
  return null;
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
function commitNotificationUpdate(notificationId, status, lastError, idToken, attempts, clearLastError, hasChannels) {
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
    fields.channels = {
      mapValue: {
        fields: {
          email: { stringValue: mirror },
          push: { stringValue: 'pending' }
        }
      }
    };
    updateMask.push('channels');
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
  const hasChannels = !!(existing.fields && existing.fields.channels);

  // Already terminal
  if (status === 'sent' || status === 'skipped') {
    return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels };
  }

  // Currently sending and not stale (<= 125000 ms)
  if (status === 'sending' && updatedAt) {
    const ageMs = Date.now() - updatedAt.getTime();
    if (ageMs <= STALE_SENDING_MS) {
      return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels };
    }
  }

  // Retryable: failed with attempts < 3, or stale sending (> 125000 ms)
  const canRetry = (status === 'failed' && attempts < MAX_EMAIL_ATTEMPTS) ||
    (status === 'sending' && updatedAt && (Date.now() - updatedAt.getTime()) > STALE_SENDING_MS);

  if (canRetry) {
    const newAttempts = attempts + 1;
    const result = commitNotificationUpdate(docId, 'sending', null, idToken, newAttempts, hasLastError, hasChannels);
    if (result.ok) {
      return { ok: true, status: 'claimed', hadLastError: false, notificationId: docId, hasChannels: hasChannels };
    }
    return { ok: false, status: 'error', error: 'Failed to claim notification' };
  }

  // Not retryable
  return { ok: true, status: 'already', notificationId: docId, hasChannels: hasChannels };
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
      hasChannels: true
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
 * Derive event type for an attendance event (mirrors js/notification-events.js).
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
