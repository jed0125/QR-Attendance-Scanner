const fs = require('fs');
const vm = require('vm');

const code = fs.readFileSync('apps-script/Code.gs', 'utf8');

let pass = 0;
let fail = 0;
function check(cond, label, detail = '') {
  if (cond) {
    pass++;
    console.log('PASS: ' + label);
  } else {
    fail++;
    console.error('FAIL: ' + label + (detail ? ' - ' + detail : ''));
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const LOG_DAY = 20000; // 2024-10-04 Friday
const SATURDAY = 20001; // 2024-10-05 Saturday

function manilaDate(logDay, hour, minute) {
  return new Date(logDay * DAY_MS - MANILA_OFFSET_MS + hour * 3600000 + minute * 60000);
}

function fieldValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return { integerValue: String(v) };
    return { doubleValue: v };
  }
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fieldValue) } };
  if (typeof v === 'object') {
    if (v.__firestoreValue) return v.__firestoreValue;
    return { mapValue: { fields: fieldsFromJs(v) } };
  }
  return { stringValue: String(v) };
}

function fieldsFromJs(obj) {
  const fields = {};
  Object.keys(obj).forEach((key) => {
    fields[key] = fieldValue(obj[key]);
  });
  return fields;
}

function deepClone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function getFieldAt(fields, parts) {
  let cur = fields;
  for (let i = 0; i < parts.length; i++) {
    if (!cur || typeof cur !== 'object') return undefined;
    const f = cur[parts[i]];
    if (i === parts.length - 1) return f;
    if (!f || !f.mapValue || !f.mapValue.fields) return undefined;
    cur = f.mapValue.fields;
  }
  return undefined;
}

function setFieldAt(fields, parts, value) {
  if (parts.length === 1) {
    fields[parts[0]] = value;
    return;
  }
  const head = parts[0];
  if (!fields[head] || !fields[head].mapValue) {
    fields[head] = { mapValue: { fields: {} } };
  }
  if (!fields[head].mapValue.fields) fields[head].mapValue.fields = {};
  setFieldAt(fields[head].mapValue.fields, parts.slice(1), value);
}

function deleteFieldAt(fields, parts) {
  if (parts.length === 1) {
    delete fields[parts[0]];
    return;
  }
  const head = parts[0];
  if (fields[head] && fields[head].mapValue && fields[head].mapValue.fields) {
    deleteFieldAt(fields[head].mapValue.fields, parts.slice(1));
  }
}

const scriptProps = {
  FIREBASE_API_KEY: 'test-key',
  FIREBASE_PROJECT_ID: 'test-project',
  SENDER_NAME: 'Test Sender',
  SCHOOL_NAME: 'Property School'
};

const state = {
  docs: {
    staff: new Map(),
    settings: new Map(),
    students: new Map(),
    attendance: new Map(),
    notifications: new Map(),
    parents: new Map()
  },
  commits: [],
  mails: [],
  quota: 100,
  mailError: null,
  fetchCalls: []
};

function resetState() {
  Object.keys(state.docs).forEach((collection) => state.docs[collection].clear());
  state.commits = [];
  state.mails = [];
  state.quota = 100;
  state.mailError = null;
  state.fetchCalls = [];
  Object.keys(scriptProps).forEach((k) => {
    if (k !== 'FIREBASE_API_KEY' && k !== 'FIREBASE_PROJECT_ID' && k !== 'SENDER_NAME' && k !== 'SCHOOL_NAME') {
      delete scriptProps[k];
    }
  });
  scriptProps.EMAIL_DRY_RUN = undefined;
  delete scriptProps.EMAIL_DRY_RUN;

  seedDoc('staff', 'staff-1', { name: 'Teacher', role: 'admin' });
  seedDoc('settings', 'school', {
    schoolName: 'Settings High',
    schoolYearStart: '2024-01-01',
    schoolYearEnd: '2024-12-31',
    schoolDays: [1, 2, 3, 4, 5],
    lateAfter: '08:00',
    absentAfter: '10:00',
    earlyDepartureBefore: '',
    holidays: [],
    holidayNames: {},
    holidayLog: [],
    updatedAt: manilaDate(LOG_DAY, 0, 0),
    updatedBy: 'staff-1'
  });
  seedDoc('students', 'stu-1', {
    id: 'stu-1',
    studentName: 'Student One',
    guardianName: 'Parent One',
    guardianEmail: 'parent@example.com',
    guardianPhone: '639170000001',
    gradeSection: 'Grade 7',
    lrn: '123456789012',
    approved: true,
    approvedAt: manilaDate(19900, 8, 0),
    status: 'active',
    consent: true,
    createdAt: manilaDate(19900, 8, 0)
  });
  seedDoc('parents', 'parent-1', {
    email: 'parent@example.com',
    prefs: {
      email: true,
      push: true,
      arrival: true,
      departure: true,
      late: true,
      absent: true,
      earlyDeparture: true
    }
  });
}

function seedDoc(collection, id, jsData) {
  state.docs[collection].set(id, {
    name: 'projects/test-project/databases/(default)/documents/' + collection + '/' + id,
    fields: fieldsFromJs(jsData)
  });
}

function seedAttendance(id, overrides) {
  const base = {
    studentId: 'stu-1',
    type: 'time_in',
    logDay: LOG_DAY,
    studentName: 'Student One',
    guardianEmail: 'parent@example.com',
    scannedBy: 'staff-1',
    createdAt: manilaDate(LOG_DAY, 7, 45)
  };
  seedDoc('attendance', id, Object.assign({}, base, overrides || {}));
}

function seedNotification(id, jsData) {
  seedDoc('notifications', id, jsData);
}

function makeResponse(code, text) {
  return {
    getResponseCode: () => code,
    getContentText: () => (typeof text === 'string' ? text : JSON.stringify(text))
  };
}

function handleCommitWrite(write) {
  const name = write.update && write.update.name;
  if (!name) return { statusCode: 400, text: { error: 'missing name' } };
  const match = name.match(/\/documents\/([^/]+)\/(.+)$/);
  if (!match) return { statusCode: 400, text: { error: 'bad name' } };
  const collection = match[1];
  const docId = decodeURIComponent(match[2]);
  if (!state.docs[collection]) state.docs[collection] = new Map();
  const map = state.docs[collection];
  const exists = map.has(docId);
  if (write.currentDocument) {
    if (write.currentDocument.exists === false && exists) {
      return { statusCode: 409, text: { error: { code: 409, message: 'ALREADY_EXISTS' } } };
    }
    if (write.currentDocument.exists === true && !exists) {
      return { statusCode: 404, text: { error: { code: 404, message: 'NOT_FOUND' } } };
    }
  }
  let fields;
  if (write.updateMask && Array.isArray(write.updateMask.fieldPaths)) {
    fields = exists ? deepClone(map.get(docId).fields) : {};
    const updateFields = write.update.fields || {};
    write.updateMask.fieldPaths.forEach((path) => {
      const parts = path.split('.');
      const val = getFieldAt(updateFields, parts);
      if (val !== undefined) {
        setFieldAt(fields, parts, deepClone(val));
      } else {
        deleteFieldAt(fields, parts);
      }
    });
  } else {
    fields = deepClone(write.update.fields || {});
  }
  if (Array.isArray(write.updateTransforms)) {
    write.updateTransforms.forEach((transform) => {
      if (transform.setToServerValue === 'REQUEST_TIME') {
        setFieldAt(fields, transform.fieldPath.split('.'), { timestampValue: new Date().toISOString() });
      }
    });
  }
  map.set(docId, { name, fields });
  state.commits.push(write);
  return { statusCode: 200, text: { writeResults: [{ updateTime: new Date().toISOString() }] } };
}

const sandbox = {
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => {
        if (Object.prototype.hasOwnProperty.call(scriptProps, key) && scriptProps[key] !== undefined) {
          return scriptProps[key];
        }
        return null;
      }
    })
  },
  MailApp: {
    getRemainingDailyQuota: () => state.quota,
    sendEmail: (options) => {
      if (state.mailError) throw new Error(state.mailError);
      state.mails.push(options);
    }
  },
  UrlFetchApp: {
    fetch: (url, options) => {
      state.fetchCalls.push({ url, options });
      if (url.indexOf('identitytoolkit.googleapis.com') !== -1) {
        return makeResponse(200, { users: [{ localId: 'staff-1' }] });
      }
      if (url.indexOf(':runQuery') !== -1) {
        let body = {};
        try { body = JSON.parse(options.payload); } catch (e) { body = {}; }
        const filter = body.structuredQuery && body.structuredQuery.where &&
          body.structuredQuery.where.fieldFilter;
        const wanted = filter && filter.value ? filter.value.stringValue : null;
        const results = [];
        state.docs.parents.forEach((doc) => {
          const email = doc.fields && doc.fields.email && doc.fields.email.stringValue;
          if (email === wanted) results.push({ document: doc });
        });
        return makeResponse(200, results);
      }
      if (url.indexOf(':commit') !== -1) {
        let body = {};
        try { body = JSON.parse(options.payload); } catch (e) { body = {}; }
        const write = body.writes && body.writes[0];
        const res = handleCommitWrite(write);
        return makeResponse(res.statusCode, res.text);
      }
      // GET document
      const marker = '/documents/';
      const idx = url.indexOf(marker);
      if (idx !== -1) {
        const rest = url.slice(idx + marker.length);
        const parts = rest.split('/');
        const collection = parts[0];
        const docId = decodeURIComponent(parts.slice(1).join('/'));
        const map = state.docs[collection];
        if (map && map.has(docId)) {
          return makeResponse(200, map.get(docId));
        }
        return makeResponse(404, { error: { code: 404, message: 'NOT_FOUND' } });
      }
      return makeResponse(404, { error: { code: 404, message: 'not found' } });
    }
  },
  ContentService: {
    createTextOutput: (s) => ({
      setMimeType: () => {},
      getContent: () => s
    }),
    MimeType: { JSON: 'application/json' }
  },
  Utilities: {
    formatDate: (d, tz, f) => {
      if (f === 'h:mm a') {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', hour12: true
        }).format(d).replace(/\u202f/g, ' ');
      }
      if (f === 'EEE MMM d') {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Manila', weekday: 'short', month: 'short', day: 'numeric'
        }).format(d);
      }
      return d.toISOString();
    },
    sleep: () => {}
  },
  console: console
};

vm.createContext(sandbox);
new vm.Script(code).runInContext(sandbox);
console.log('PASS: Code.gs compiled and evaluated in vm.Script');

function callWorker(payload) {
  const response = sandbox.doPost({ postData: { contents: JSON.stringify(payload) } });
  return JSON.parse(response.getContent());
}

function basePayload(attendanceId, extra) {
  return Object.assign({ idToken: 'test-id-token', attendanceId }, extra || {});
}

function notificationDoc(id) {
  return state.docs.notifications.get(id);
}

function getStatus(doc) {
  return doc && doc.fields && doc.fields.status && doc.fields.status.stringValue;
}

function getChannelsEmail(doc) {
  return doc && doc.fields && doc.fields.channels && doc.fields.channels.mapValue &&
    doc.fields.channels.mapValue.fields.email &&
    doc.fields.channels.mapValue.fields.email.stringValue;
}

function getString(doc, field) {
  return doc && doc.fields && doc.fields[field] && doc.fields[field].stringValue;
}

// --- 1. escapeHtml (existing behavior) ---
const testInput = '<b>"x"</b>\'&';
const escaped = sandbox.escapeHtml(testInput);
check(escaped === '&lt;b&gt;&quot;x&quot;&lt;/b&gt;&#39;&amp;', 'escapeHtml matches expected output');

// --- 2. New deterministic arrival notification + email ---
resetState();
seedAttendance('stu-1_time_in_20000');
let result = callWorker(basePayload('stu-1_time_in_20000', {
  notificationId: 'stu-1_20000_arrival',
  eventType: 'arrival',
  studentId: 'stu-1',
  logDay: 20000
}));
check(result.ok === true && result.status === 'sent', 'arrival scan sends email and returns sent', JSON.stringify(result));
check(state.mails.length === 1, 'arrival sends exactly one email');
check(state.mails[0].to === 'parent@example.com', 'email goes to guardianEmail');
check(state.mails[0].subject.includes('arrived at school'), 'arrival subject says arrived at school', state.mails[0].subject);
check(state.mails[0].body.includes('entered Settings High') && state.mails[0].body.includes('7:45 AM'), 'arrival body uses settings schoolName and time', state.mails[0].body);
check(state.mails[0].htmlBody.includes('Settings High'), 'arrival HTML uses settings schoolName');
check(state.commits.length === 2, 'arrival writes create + sent update', String(state.commits.length));
const createWrite = state.commits[0];
check(createWrite.currentDocument && createWrite.currentDocument.exists === false, 'first write is create precondition');
check(createWrite.update.name.endsWith('/notifications/stu-1_20000_arrival'), 'create uses deterministic notification doc ID', createWrite.update.name);
const cf = createWrite.update.fields;
check(cf.attendanceId.stringValue === 'stu-1_time_in_20000', 'create stores attendanceId');
check(cf.studentId.stringValue === 'stu-1', 'create stores studentId');
check(cf.logDay.integerValue === '20000', 'create stores logDay integer');
check(cf.type.stringValue === 'arrival', 'create stores type arrival');
check(cf.guardianEmail.stringValue === 'parent@example.com', 'create stores guardianEmail');
check(cf.channel.stringValue === 'email', 'create keeps legacy channel email');
check(cf.channels.mapValue.fields.email.stringValue === 'pending', 'create starts channels.email pending');
check(cf.channels.mapValue.fields.push.stringValue === 'pending', 'create starts channels.push pending');
check(cf.status.stringValue === 'sending', 'create starts status sending');
check(cf.attempts.integerValue === '1', 'create starts attempts 1');
check(createWrite.updateTransforms.some((t) => t.fieldPath === 'createdAt' && t.setToServerValue === 'REQUEST_TIME'), 'create sets createdAt REQUEST_TIME');
check(createWrite.updateTransforms.some((t) => t.fieldPath === 'updatedAt' && t.setToServerValue === 'REQUEST_TIME'), 'create sets updatedAt REQUEST_TIME');
const sentWrite = state.commits[1];
check(sentWrite.currentDocument && sentWrite.currentDocument.exists === true, 'second write is update precondition');
check(sentWrite.update.fields.status.stringValue === 'sent', 'send update sets status sent');
check(sentWrite.update.fields.channels.mapValue.fields.email.stringValue === 'sent', 'send update mirrors channels.email sent');
check(sentWrite.update.fields.channels.mapValue.fields.push.stringValue === 'pending', 'send update leaves channels.push pending');
check(sentWrite.updateMask.fieldPaths.includes('sentAt') && sentWrite.updateMask.fieldPaths.includes('updatedAt'), 'send update masks sentAt/updatedAt');
check(sentWrite.updateTransforms.some((t) => t.fieldPath === 'sentAt'), 'send update transforms sentAt');
check(getStatus(notificationDoc('stu-1_20000_arrival')) === 'sent', 'mock notification state is sent');

// Duplicate request is a no-op (already sent).
result = callWorker(basePayload('stu-1_time_in_20000', {
  notificationId: 'stu-1_20000_arrival',
  eventType: 'arrival',
  studentId: 'stu-1',
  logDay: 20000
}));
check(result.ok === true && result.status === 'already', 'duplicate request returns already', JSON.stringify(result));
check(state.mails.length === 1, 'duplicate request sends no second email');
check(state.commits.length === 2, 'duplicate request performs no writes');

// --- 3. Legacy payload (attendanceId only) derives event + deterministic ID ---
resetState();
seedAttendance('stu-1_time_out_20000', { type: 'time_out', createdAt: manilaDate(LOG_DAY, 16, 0) });
result = callWorker(basePayload('stu-1_time_out_20000'));
check(result.ok === true && result.status === 'sent', 'legacy payload with no event metadata derives departure and sends', JSON.stringify(result));
const departureDoc = notificationDoc('stu-1_20000_departure');
check(!!departureDoc, 'legacy payload creates new deterministic departure doc');
check(getString(departureDoc, 'type') === 'departure', 'legacy derived doc type is departure');
check(state.mails[0].subject.includes('left school'), 'departure subject says left school', state.mails[0].subject);
check(state.mails[0].body.includes('Student One left Settings High'), 'departure body wording', state.mails[0].body);

// --- 4. Event / notification ID verification rejects mismatches ---
resetState();
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'departure' }));
check(result.ok === false && result.code === 'event_mismatch', 'wrong event type returns code event_mismatch', JSON.stringify(result));
check(state.commits.length === 0 && state.mails.length === 0, 'event mismatch performs no writes or emails');

result = callWorker(basePayload('stu-1_time_in_20000', { notificationId: 'stu-1_20000_late' }));
check(result.ok === false && result.code === 'event_mismatch', 'wrong notification ID returns code event_mismatch', JSON.stringify(result));
result = callWorker(basePayload('stu-1_time_in_20000', { notificationId: 'stu-1_20000_arrival', eventType: 'arrival', studentId: 'other' }));
check(result.ok === false && result.code === 'event_mismatch', 'wrong studentId returns code event_mismatch', JSON.stringify(result));
result = callWorker(basePayload('stu-1_time_in_20000', { notificationId: 'stu-1_20000_arrival', eventType: 'arrival', logDay: 19999 }));
check(result.ok === false && result.code === 'event_mismatch', 'wrong logDay returns code event_mismatch', JSON.stringify(result));
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'bogus' }));
check(result.ok === false && result.code === 'invalid_event', 'unknown event type returns code invalid_event', JSON.stringify(result));
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'absent' }));
check(result.ok === false && result.code === 'event_mismatch', 'absent event does not match a scan attendance (mismatch)', JSON.stringify(result));
check(state.commits.length === 0 && state.mails.length === 0, 'all mismatches perform no writes or emails');

// --- 5. Late derivation uses lateAfter setting; late notification wording ---
resetState();
seedAttendance('stu-1_time_in_20000', { createdAt: manilaDate(LOG_DAY, 8, 15) });
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent', 'late time_in scan sends');
check(!!notificationDoc('stu-1_20000_late'), 'late scan creates deterministic late notification doc');
check(state.mails[0].subject.includes('arrived late at school'), 'late subject wording', state.mails[0].subject);
check(state.mails[0].body.includes('arrived late at Settings High'), 'late body wording', state.mails[0].body);

resetState();
seedDoc('settings', 'school', {
  schoolName: 'Settings High',
  schoolYearStart: '2024-01-01',
  schoolYearEnd: '2024-12-31',
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: '09:00',
  absentAfter: '10:00',
  earlyDepartureBefore: '',
  holidays: []
});
seedAttendance('stu-1_time_in_20000', { createdAt: manilaDate(LOG_DAY, 8, 30) });
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'arrival' }));
check(result.ok === true && result.status === 'sent', 'custom lateAfter 09:00 makes 08:30 arrival');
check(!!notificationDoc('stu-1_20000_arrival'), 'custom lateAfter creates arrival doc');
result = callWorker(basePayload('stu-1_time_in_19999', { eventType: 'late' }));
check(result.ok === false && result.error === 'Attendance record not found', 'missing attendance returns not found before event verification', JSON.stringify(result));
resetState();
seedDoc('settings', 'school', {
  schoolName: 'Settings High',
  schoolYearStart: '2024-01-01',
  schoolYearEnd: '2024-12-31',
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: '09:00',
  absentAfter: '10:00',
  earlyDepartureBefore: '',
  holidays: []
});
seedAttendance('stu-1_time_in_20000', { createdAt: manilaDate(LOG_DAY, 8, 30) });
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'late' }));
check(result.ok === false && result.code === 'event_mismatch', 'payload late rejected when settings lateAfter 09:00 derives arrival', JSON.stringify(result));

// --- 6. Early departure cutoff ---
resetState();
seedDoc('settings', 'school', {
  schoolName: 'Settings High',
  schoolYearStart: '2024-01-01',
  schoolYearEnd: '2024-12-31',
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: '08:00',
  absentAfter: '10:00',
  earlyDepartureBefore: '15:00',
  holidays: []
});
seedAttendance('stu-1_time_out_20000', { type: 'time_out', createdAt: manilaDate(LOG_DAY, 14, 0) });
result = callWorker(basePayload('stu-1_time_out_20000'));
check(result.ok === true && result.status === 'sent', 'early departure scan sends');
check(!!notificationDoc('stu-1_20000_earlyDeparture'), 'time_out before 15:00 creates earlyDeparture doc');
check(state.mails[0].subject.includes('left school early'), 'early departure subject wording', state.mails[0].subject);
check(state.mails[0].body.includes('left Settings High early at 2:00 PM'), 'early departure body wording', state.mails[0].body);

resetState();
seedDoc('settings', 'school', {
  schoolName: 'Settings High',
  schoolYearStart: '2024-01-01',
  schoolYearEnd: '2024-12-31',
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: '08:00',
  absentAfter: '10:00',
  earlyDepartureBefore: '',
  holidays: []
});
seedAttendance('stu-1_time_out_20000', { type: 'time_out', createdAt: manilaDate(LOG_DAY, 14, 0) });
result = callWorker(basePayload('stu-1_time_out_20000'));
check(result.ok === true && result.status === 'sent', 'blank earlyDepartureBefore still sends departure');
check(!!notificationDoc('stu-1_20000_departure'), 'blank earlyDepartureBefore creates departure (not earlyDeparture)');
check(!notificationDoc('stu-1_20000_earlyDeparture'), 'blank earlyDepartureBefore does not create earlyDeparture doc');

// --- 7. Parent preferences: email / event off -> skipped, no email ---
resetState();
seedDoc('parents', 'parent-1', {
  email: 'parent@example.com',
  prefs: { email: true, push: true, arrival: false, departure: true, late: true, absent: true, earlyDeparture: true }
});
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'arrival', notificationId: 'stu-1_20000_arrival' }));
check(result.ok === true && result.status === 'skipped' && result.reason === 'preferences', 'event pref off returns skipped preferences', JSON.stringify(result));
check(state.mails.length === 0, 'event pref off sends no email');
check(getStatus(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'event pref off marks notification skipped');
check(getChannelsEmail(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'event pref off mirrors channels.email skipped');
check(state.commits.length === 2, 'event pref off creates notification then skips (2 writes)');

resetState();
seedDoc('parents', 'parent-1', {
  email: 'parent@example.com',
  prefs: { email: false, push: true, arrival: true, departure: true, late: true, absent: true, earlyDeparture: true }
});
seedAttendance('stu-1_time_out_20000', { type: 'time_out', createdAt: manilaDate(LOG_DAY, 16, 0) });
result = callWorker(basePayload('stu-1_time_out_20000'));
check(result.ok === true && result.status === 'skipped' && result.reason === 'preferences', 'email channel pref off returns skipped preferences', JSON.stringify(result));
check(state.mails.length === 0, 'email channel pref off sends no email');
check(getStatus(notificationDoc('stu-1_20000_departure')) === 'skipped', 'email channel pref off marks notification skipped');

// Missing parent prefs doc defaults to enabled.
resetState();
state.docs.parents.clear();
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent' && state.mails.length === 1, 'missing parent prefs doc defaults to email enabled');

// --- 8. Dry-run mode ---
resetState();
scriptProps.EMAIL_DRY_RUN = 'true';
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'skipped', 'dry-run returns skipped', JSON.stringify(result));
check(state.mails.length === 0, 'dry-run sends no email');
check(getStatus(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'dry-run marks notification skipped');
check(getChannelsEmail(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'dry-run mirrors channels.email skipped');

// --- 9. Legacy existing notification doc recognized; no second doc created ---
resetState();
seedAttendance('stu-1_time_in_20000');
seedNotification('stu-1_time_in_20000', {
  attendanceId: 'stu-1_time_in_20000',
  channel: 'email',
  status: 'failed',
  attempts: 1,
  lastError: 'smtp error',
  createdAt: new Date('2024-10-04T00:00:00Z'),
  updatedAt: new Date('2024-10-04T00:00:00Z')
});
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent', 'legacy failed notification is retried and sent', JSON.stringify(result));
check(!notificationDoc('stu-1_20000_arrival'), 'legacy path does not create a second deterministic notification doc');
check(getStatus(notificationDoc('stu-1_time_in_20000')) === 'sent', 'legacy notification doc is updated to sent');
check(!notificationDoc('stu-1_time_in_20000').fields.channels, 'legacy doc without channels remains without channels');
check(state.commits.length === 2, 'legacy retry performs claim + sent updates (2 writes)', String(state.commits.length));
const legacyClaim = state.commits[0];
check(legacyClaim.update.name.endsWith('/notifications/stu-1_time_in_20000'), 'legacy claim updates legacy doc ID', legacyClaim.update.name);
check(legacyClaim.updateMask.fieldPaths.includes('attempts') && legacyClaim.update.fields.attempts.integerValue === '2', 'legacy retry increments attempts to 2');
check(legacyClaim.updateMask.fieldPaths.includes('lastError'), 'legacy retry clears lastError');
check(!legacyClaim.updateMask.fieldPaths.includes('channels'), 'legacy retry update does not add channels field (rules-compatible)');
const legacySent = state.commits[1];
check(!legacySent.updateMask.fieldPaths.includes('channels'), 'legacy sent update does not add channels field');
check(state.mails.length === 1, 'legacy retry sends email');

// Fresh sending notification returns already.
resetState();
seedAttendance('stu-1_time_in_20000');
seedNotification('stu-1_20000_arrival', {
  attendanceId: 'stu-1_time_in_20000',
  studentId: 'stu-1',
  logDay: LOG_DAY,
  type: 'arrival',
  guardianEmail: 'parent@example.com',
  channel: 'email',
  channels: { email: 'pending', push: 'pending' },
  status: 'sending',
  attempts: 1,
  createdAt: new Date(),
  updatedAt: new Date()
});
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'arrival', notificationId: 'stu-1_20000_arrival' }));
check(result.ok === true && result.status === 'already', 'fresh sending notification returns already', JSON.stringify(result));
check(state.mails.length === 0 && state.commits.length === 0, 'fresh sending notification sends no email and writes nothing');

// Stale sending notification with channels retries with channel mirror retrying.
resetState();
seedAttendance('stu-1_time_in_20000');
seedNotification('stu-1_20000_arrival', {
  attendanceId: 'stu-1_time_in_20000',
  studentId: 'stu-1',
  logDay: LOG_DAY,
  type: 'arrival',
  guardianEmail: 'parent@example.com',
  channel: 'email',
  channels: { email: 'pending', push: 'pending' },
  status: 'sending',
  attempts: 1,
  createdAt: new Date('2024-10-04T00:00:00Z'),
  updatedAt: new Date('2024-10-04T00:00:00Z')
});
result = callWorker(basePayload('stu-1_time_in_20000', { eventType: 'arrival', notificationId: 'stu-1_20000_arrival' }));
check(result.ok === true && result.status === 'sent', 'stale sending notification retries and sends', JSON.stringify(result));
const staleClaim = state.commits[0];
check(staleClaim.update.fields.status.stringValue === 'sending', 'retry claim keeps status sending');
check(staleClaim.update.fields.attempts.integerValue === '2', 'retry claim increments attempts');
check(staleClaim.update.fields.channels.mapValue.fields.email.stringValue === 'retrying', 'retry claim mirrors channels.email retrying');
check(staleClaim.update.every === undefined && staleClaim.updateMask.fieldPaths.includes('channels'), 'retry claim includes channels in mask');

// --- 10. No-class days create no notification / send no email ---
resetState();
seedAttendance('stu-1_time_in_20001', { logDay: 20001, createdAt: manilaDate(SATURDAY, 7, 45) });
result = callWorker(basePayload('stu-1_time_in_20001'));
check(result.ok === true && result.status === 'skipped' && result.reason === 'no_class', 'Saturday scan returns skipped no_class', JSON.stringify(result));
check(state.commits.length === 0 && state.mails.length === 0, 'Saturday scan creates no notification and sends no email');
check(state.docs.notifications.size === 0, 'Saturday scan leaves notifications collection empty');

resetState();
state.docs.settings.get('school').fields.holidays = { arrayValue: { values: [{ stringValue: '2024-10-04' }] } };
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'skipped' && result.reason === 'no_class', 'holiday scan returns skipped no_class', JSON.stringify(result));
check(state.commits.length === 0 && state.mails.length === 0, 'holiday scan creates no notification and sends no email');

resetState();
seedDoc('students', 'stu-1', {
  id: 'stu-1',
  studentName: 'Student One',
  guardianName: 'Parent One',
  guardianEmail: 'parent@example.com',
  approved: true,
  approvedAt: manilaDate(19900, 8, 0),
  status: 'withdrawn',
  statusChangedAt: manilaDate(19999, 12, 0),
  createdAt: manilaDate(19900, 8, 0)
});
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'skipped' && result.reason === 'no_class', 'day after withdrawal returns skipped no_class', JSON.stringify(result));
check(state.commits.length === 0 && state.mails.length === 0, 'withdrawn day creates no notification');

// --- 11. Quota + failure/retry behavior ---
resetState();
state.quota = 0;
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === false && result.error === 'quota', 'zero quota returns quota error', JSON.stringify(result));
check(state.mails.length === 0, 'zero quota sends no email');
check(getStatus(notificationDoc('stu-1_20000_arrival')) === 'failed', 'zero quota marks notification failed');
check(getChannelsEmail(notificationDoc('stu-1_20000_arrival')) === 'failed', 'zero quota mirrors channels.email failed');
check(getString(notificationDoc('stu-1_20000_arrival'), 'lastError') === 'daily limit reached', 'zero quota records lastError');

resetState();
state.mailError = 'simulated smtp failure';
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === false && result.status === 'failed', 'mail failure returns failed status', JSON.stringify(result));
check(getStatus(notificationDoc('stu-1_20000_arrival')) === 'failed', 'mail failure marks notification failed');
check(getString(notificationDoc('stu-1_20000_arrival'), 'lastError').includes('simulated smtp failure'), 'mail failure records lastError');
const failureCommits = state.commits.length;
state.mailError = null;
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent', 'retry after mail failure sends', JSON.stringify(result));
check(state.commits.length === failureCommits + 2, 'retry after failure performs claim + sent writes');
const retryClaimAfterFailure = state.commits[failureCommits];
check(retryClaimAfterFailure.update.fields.attempts.integerValue === '2', 'retry after failure increments attempts');
check(retryClaimAfterFailure.update.fields.channels.mapValue.fields.email.stringValue === 'retrying', 'retry after failure mirrors retrying');

// --- 12. Helper behavior exposed for tests ---
check(sandbox.buildNotificationId('stu-9', 20000, 'departure') === 'stu-9_20000_departure', 'buildNotificationId helper matches shared format');
check(sandbox.deriveEventTypeForAttendance('time_in', manilaDate(LOG_DAY, 8, 1).getTime(), { lateAfter: '08:00' }) === 'late', 'worker derives late after lateAfter');
check(sandbox.deriveEventTypeForAttendance('time_out', manilaDate(LOG_DAY, 14, 0).getTime(), { earlyDepartureBefore: '' }) === 'departure', 'worker derives departure when early cutoff blank');
check(sandbox.getEarlyDepartureMinutes({ earlyDepartureBefore: '15:00' }) === 900, 'worker parses earlyDepartureBefore cutoff');
check(sandbox.isNoClassLogDayGS({ logDay: SATURDAY, settings: { schoolYearStart: '2024-01-01', schoolYearEnd: '2024-12-31', schoolDays: [1, 2, 3, 4, 5], holidays: [] }, studentDoc: null, nowMillis: manilaDate(LOG_DAY, 12, 0).getTime() }) === true, 'worker no-class helper weekend');

console.log('\nCode.gs test results: Total: ' + (pass + fail) + ' | PASS: ' + pass + ' | FAIL: ' + fail);
process.exit(fail > 0 ? 1 : 0);
