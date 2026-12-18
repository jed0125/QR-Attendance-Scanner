/**
 * Google Apps Script web app for sending attendance notification emails.
 * Deploy as a Web App: Execute as Me, Who has access: Anyone.
 * Script Properties required:
 *   - FIREBASE_API_KEY: Web API key from Firebase project settings
 *   - FIREBASE_PROJECT_ID: Firebase project ID
 *   - EMAIL_DRY_RUN: 'true' to skip actual sending (for testing)
 *   - SENDER_NAME: Display name used as the email sender (default "School Attendance")
 *   - SCHOOL_NAME: Display name of the school (default "the school")
 *   - SCHOOL_PHONE: Optional school phone number shown in departure emails
 *   - REPLY_TO: Optional reply-to email address
 */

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
    const type = getStringField(attendanceDoc, 'type');
    const createdAt = getTimestampField(attendanceDoc, 'createdAt');
    const studentId = getStringField(attendanceDoc, 'studentId');

    if (!studentName || !guardianEmail || !type || !createdAt) {
      return jsonResponse({ ok: false, error: 'Invalid attendance data' }, 500);
    }

    // Attempt to retrieve guardian name from student doc (fallback safely to 'Parent or Guardian')
    let guardianName = 'Parent or Guardian';
    if (studentId) {
      try {
        const studentDoc = getFirestoreDoc(studentId, 'students', idToken);
        if (studentDoc && studentDoc.fields) {
          const gName = getStringField(studentDoc, 'guardianName');
          if (gName) {
            guardianName = gName;
          }
        }
      } catch (err) {
        // Safe fallback
      }
    }

    // Claim or check the notification document
    const notificationResult = claimNotification(attendanceId, idToken);
    if (!notificationResult.ok) {
      return jsonResponse(notificationResult);
    }

    if (notificationResult.status === 'already') {
      return jsonResponse({ ok: true, status: 'already', remainingQuota: MailApp.getRemainingDailyQuota() });
    }

    const hadLastError = !!notificationResult.hadLastError;

    // Check daily email quota
    const remainingQuota = MailApp.getRemainingDailyQuota();
    if (remainingQuota <= 0) {
      commitNotificationUpdate(attendanceId, 'failed', 'daily limit reached', idToken, null, false);
      return jsonResponse({ ok: false, error: 'quota', remainingQuota: 0 });
    }

    // Check dry-run mode
    const dryRun = PropertiesService.getScriptProperties().getProperty('EMAIL_DRY_RUN') === 'true';
    if (dryRun) {
      commitNotificationUpdate(attendanceId, 'skipped', null, idToken, null, hadLastError);
      return jsonResponse({ ok: true, status: 'skipped', remainingQuota: MailApp.getRemainingDailyQuota() });
    }

    // Send the email
    const emailResult = sendAttendanceEmail(studentName, guardianEmail, type, createdAt, guardianName);
    if (emailResult.ok) {
      let updateSuccess = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const updateRes = commitNotificationUpdate(attendanceId, 'sent', null, idToken, null, hadLastError);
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
      commitNotificationUpdate(attendanceId, 'failed', emailResult.error, idToken, null, false);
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
 * @param {string} attendanceId
 * @param {string} idToken
 * @return {Object} {ok, status, hadLastError}
 */
function commitNotificationCreate(attendanceId, idToken) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const docName = 'projects/' + projectId + '/databases/(default)/documents/notifications/' + attendanceId;

  const writeObj = {
    currentDocument: { exists: false },
    update: {
      name: docName,
      fields: {
        attendanceId: { stringValue: attendanceId },
        channel: { stringValue: 'email' },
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
 * @param {string} attendanceId
 * @param {string} status - 'sending' | 'sent' | 'failed' | 'skipped'
 * @param {string|null} lastError
 * @param {string} idToken
 * @param {number|null} [attempts]
 * @param {boolean} [clearLastError]
 * @return {Object} {ok, statusCode}
 */
function commitNotificationUpdate(attendanceId, status, lastError, idToken, attempts, clearLastError) {
  const projectId = PropertiesService.getScriptProperties().getProperty('FIREBASE_PROJECT_ID');
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID not configured');
  }

  const docName = 'projects/' + projectId + '/databases/(default)/documents/notifications/' + attendanceId;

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
 * Claim the notification document for processing.
 * Returns {ok: true, status: 'claimed', hadLastError} if we can proceed,
 * {ok: true, status: 'already'} if already sent/sending recently,
 * {ok: false, ...} on error.
 */
function claimNotification(attendanceId, idToken) {
  // First, try to read existing notification
  const existing = getFirestoreDoc(attendanceId, 'notifications', idToken);

  if (existing && existing.fields) {
    const status = getStringField(existing, 'status');
    const attempts = getNumberField(existing, 'attempts');
    const updatedAt = getTimestampField(existing, 'updatedAt');
    const hasLastError = !!existing.fields.lastError;

    // Already terminal
    if (status === 'sent' || status === 'skipped') {
      return { ok: true, status: 'already' };
    }

    // Currently sending and not stale (<= 125000 ms)
    if (status === 'sending' && updatedAt) {
      const ageMs = Date.now() - updatedAt.getTime();
      if (ageMs <= 125000) {
        return { ok: true, status: 'already' };
      }
    }

    // Retryable: failed with attempts < 3, or stale sending (> 125000 ms)
    const canRetry = (status === 'failed' && attempts < 3) ||
      (status === 'sending' && updatedAt && (Date.now() - updatedAt.getTime()) > 125000);

    if (canRetry) {
      const newAttempts = attempts + 1;
      const result = commitNotificationUpdate(attendanceId, 'sending', null, idToken, newAttempts, hasLastError);
      if (result.ok) {
        return { ok: true, status: 'claimed', hadLastError: false };
      }
      return { ok: false, status: 'error', error: 'Failed to claim notification' };
    }

    // Not retryable
    return { ok: true, status: 'already' };
  }

  // No existing notification — create new one
  const result = commitNotificationCreate(attendanceId, idToken);
  if (result.ok) {
    return { ok: true, status: 'claimed', hadLastError: false };
  }

  if (result.status === 'exists') {
    // Race condition: another request created it concurrently. Read and evaluate.
    return claimNotification(attendanceId, idToken);
  }

  return { ok: false, status: 'error', error: 'Failed to create notification' };
}

/**
 * Send attendance notification email.
 * @param {string} studentName
 * @param {string} guardianEmail
 * @param {string} type - 'time_in' or 'time_out'
 * @param {Date} createdAt
 * @param {string} [guardianName]
 * @return {Object} {ok, error}
 */
function sendAttendanceEmail(studentName, guardianEmail, type, createdAt, guardianName) {
  try {
    const isTimeIn = type === 'time_in';
    const actionPhrase = isTimeIn ? 'arrived at school' : 'left school';

    // Sender name from Script Property (default "School Attendance")
    const senderName = PropertiesService.getScriptProperties().getProperty('SENDER_NAME') || 'School Attendance';

    // School name from Script Property (default "the school")
    const schoolName = PropertiesService.getScriptProperties().getProperty('SCHOOL_NAME') || 'the school';

    // Optional reply-to from Script Property
    const replyTo = PropertiesService.getScriptProperties().getProperty('REPLY_TO') || null;

    // Optional school phone from Script Property (shown in departure emails)
    const schoolPhone = (PropertiesService.getScriptProperties().getProperty('SCHOOL_PHONE') || '').trim();

    // Format time and day in Asia/Manila
    const manilaTime = formatInTimeZone(createdAt, 'Asia/Manila', 'h:mm a');
    const manilaDay = formatInTimeZone(createdAt, 'Asia/Manila', 'EEE MMM d');

    // Subject: short and specific, no exclamation marks, no ALL CAPS, no promotional words
    // Format: "Attendance: {Student name} arrived at school, 7:45 AM"
    const subject = 'Attendance: ' + studentName + ' ' + actionPhrase + ', ' + manilaTime;

    const statusLabel = isTimeIn ? 'ARRIVED' : 'LEFT';
    const actionVerb = isTimeIn ? 'entered' : 'left';

    // Wording: identical in plain-text and HTML versions.
    const sentence = studentName + ' ' + actionVerb + ' ' + schoolName +
      ' at ' + manilaTime + ', ' + manilaDay + '.';
    const phoneSentence = (!isTimeIn && schoolPhone)
      ? ' Questions? Call ' + schoolPhone + '.'
      : '';
    const textBody = statusLabel + '  ' + sentence + phoneSentence;

    // HTML-escape all dynamic values
    const escapedStudent = escapeHtml(studentName);
    const escapedSchool = escapeHtml(schoolName);
    const escapedTime = escapeHtml(manilaTime);
    const escapedDay = escapeHtml(manilaDay);
    const escapedPhone = escapeHtml(schoolPhone);

    const chipBackground = isTimeIn ? '#DDF1E3' : '#FDEBC8';
    const chipColor = isTimeIn ? '#1B6B34' : '#8A4A0B';
    const footerWording = replyTo
      ? 'This is an automated message from ' + escapedSchool +
        '. You can reply to this email to contact the school office for anything else.'
      : 'This is an automated message from ' + escapedSchool +
        '. Please do not reply; contact your child\'s adviser or the school office for anything else.';
    const phoneHtml = (!isTimeIn && schoolPhone)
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
      '<p style="margin:16px 0 0;font-family:' + fontStack + ';font-size:18px;font-weight:600;line-height:1.5;color:#0B2A14;">' + escapedStudent + ' ' + actionVerb + ' ' + escapedSchool + ' at ' + escapedTime + ', ' + escapedDay + '.</p>' +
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
  const field = doc.fields[fieldName];
  if (!field) return null;
  return field.stringValue || null;
}

/**
 * Extract number value from Firestore document field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {number}
 */
function getNumberField(doc, fieldName) {
  const field = doc.fields[fieldName];
  if (!field) return 0;
  return parseInt(field.integerValue || field.doubleValue || '0', 10);
}

/**
 * Extract timestamp value from Firestore document field.
 * @param {Object} doc
 * @param {string} fieldName
 * @return {Date|null}
 */
function getTimestampField(doc, fieldName) {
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
