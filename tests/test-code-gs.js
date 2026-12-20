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

const TEST_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'test-project',
  private_key: '-----BEGIN PRIVATE KEY-----\nFAKE-TEST-KEY\n-----END PRIVATE KEY-----\n',
  client_email: 'push-worker@test-project.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token'
});
const OAUTH_TOKEN = 'ya29.test-access-token';
const cacheStore = new Map();

const state = {
  docs: {
    staff: new Map(),
    settings: new Map(),
    students: new Map(),
    attendance: new Map(),
    notifications: new Map(),
    parents: new Map(),
    devices: new Map(),
    posts: new Map()
  },
  commits: [],
  commitAuths: [],
  mails: [],
  quota: 100,
  quotaError: null,
  mailError: null,
  fetchCalls: [],
  oauthCalls: [],
  fcmCalls: [],
  fcmResponder: null,
  deviceListCalls: [],
  deviceDeleteCalls: [],
  queries: [],
  sleeps: [],
  rsaCalls: [],
  cachePuts: [],
  events: [],
  propWrites: [],
  triggers: []
};

function resetState() {
  Object.keys(state.docs).forEach((collection) => state.docs[collection].clear());
  state.commits = [];
  state.commitAuths = [];
  state.mails = [];
  state.quota = 100;
  state.quotaError = null;
  state.mailError = null;
  state.fetchCalls = [];
  state.oauthCalls = [];
  state.fcmCalls = [];
  state.fcmResponder = null;
  state.deviceListCalls = [];
  state.deviceDeleteCalls = [];
  state.queries = [];
  state.sleeps = [];
  state.rsaCalls = [];
  state.cachePuts = [];
  state.events = [];
  state.propWrites = [];
  state.triggers = [];
  cacheStore.clear();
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

function seedPost(id, overrides) {
  seedDoc('posts', id, Object.assign({
    title: 'School Announcement',
    body: 'Default announcement body.',
    audience: { type: 'all', grade: '', section: '' },
    sendEmail: false,
    createdBy: 'staff-1',
    createdAt: new Date(),
    status: 'sending',
    counts: { pushSent: 0, pushFailed: 0, emailSent: 0, emailFailed: 0, recipients: 0 },
    completedAt: null
  }, overrides || {}));
}

function getPost(id) {
  return state.docs.posts.get(id);
}

function getPostCounts(doc) {
  const fields = doc && doc.fields && doc.fields.counts && doc.fields.counts.mapValue &&
    doc.fields.counts.mapValue.fields;
  if (!fields) return {};
  const counts = {};
  Object.keys(fields).forEach((key) => {
    counts[key] = parseInt(fields[key].integerValue, 10);
  });
  return counts;
}

function callDeliverPost(postId, overrides) {
  return callWorker(Object.assign({
    action: 'deliverPost',
    idToken: 'test-id-token',
    postId
  }, overrides || {}));
}

function seedDevice(uid, deviceId, token) {
  state.docs.devices.set(uid + '/' + deviceId, {
    name: 'projects/test-project/databases/(default)/documents/parents/' + uid + '/devices/' + deviceId,
    fields: fieldsFromJs({ token: token, createdAt: new Date(), lastSeen: new Date() })
  });
}

function enablePush() {
  scriptProps.FCM_SERVICE_ACCOUNT = TEST_SERVICE_ACCOUNT;
}

function fcmError(httpCode, status, errorCode) {
  const error = { code: httpCode, status: status, message: status };
  if (errorCode) {
    error.details = [{ errorCode: errorCode }];
  }
  return { code: httpCode, body: { error: error } };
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
      },
      setProperty: (key, value) => {
        scriptProps[key] = value;
        state.propWrites.push({ key: key, value: value });
      },
      deleteProperty: (key) => {
        delete scriptProps[key];
      }
    })
  },
  MailApp: {
    getRemainingDailyQuota: () => {
      if (state.quotaError) throw new Error(state.quotaError);
      return state.quota;
    },
    sendEmail: (options) => {
      if (state.mailError) throw new Error(state.mailError);
      state.events.push('mail');
      state.mails.push(options);
    }
  },
  UrlFetchApp: {
    fetch: (url, options) => {
      state.fetchCalls.push({ url, options });
      if (url.indexOf('identitytoolkit.googleapis.com') !== -1) {
        let authBody = {};
        try { authBody = JSON.parse(options.payload || '{}'); } catch (e) { authBody = {}; }
        if (authBody.idToken === 'invalid-token') {
          return makeResponse(400, { error: { message: 'INVALID_ID_TOKEN' } });
        }
        const localId = authBody.idToken === 'teacher-token' ? 'staff-2' : 'staff-1';
        return makeResponse(200, { users: [{ localId: localId }] });
      }
      if (url.indexOf('oauth2.googleapis.com/token') !== -1) {
        state.oauthCalls.push({ url: url, options: options });
        if (state.oauthStatusCode && state.oauthStatusCode !== 200) {
          return makeResponse(state.oauthStatusCode, { error: 'oauth_failed' });
        }
        return makeResponse(200, {
          access_token: OAUTH_TOKEN,
          expires_in: 3600,
          token_type: 'Bearer'
        });
      }
      if (url.indexOf('fcm.googleapis.com/v1/projects/') !== -1) {
        let body = {};
        try { body = JSON.parse(options.payload); } catch (e) { body = {}; }
        const callIndex = state.fcmCalls.length;
        state.fcmCalls.push({ url: url, options: options, body: body });
        state.events.push('fcm');
        let response = state.fcmResponder
          ? state.fcmResponder(body, callIndex, state.fcmCalls)
          : null;
        if (!response) {
          response = { code: 200, body: { name: 'projects/test-project/messages/' + callIndex } };
        }
        return makeResponse(response.code, response.body);
      }
      if (url.indexOf(':runQuery') !== -1) {
        let body = {};
        try { body = JSON.parse(options.payload); } catch (e) { body = {}; }
        const structured = body.structuredQuery || {};
        const from = structured.from && structured.from[0] ? structured.from[0].collectionId : '';
        const filter = structured.where && structured.where.fieldFilter;
        state.queries.push({
          collectionId: from,
          filter: filter || null,
          auth: options.headers && options.headers.Authorization
        });
        const collectionMap = state.docs[from];
        const results = [];
        if (collectionMap) {
          collectionMap.forEach((doc) => {
            let matches = true;
            if (filter && filter.field && filter.value) {
              const field = doc.fields && doc.fields[filter.field.fieldPath];
              const value = filter.value;
              if (value.stringValue !== undefined) {
                matches = !!field && field.stringValue === value.stringValue;
              } else if (value.booleanValue !== undefined) {
                matches = !!field && field.booleanValue === value.booleanValue;
              } else if (value.integerValue !== undefined) {
                matches = !!field && String(field.integerValue) === String(value.integerValue);
              } else if (value.nullValue !== undefined) {
                matches = !field || field.nullValue !== undefined;
              } else {
                matches = false;
              }
            }
            if (matches) results.push({ document: doc });
          });
        }
        const limited = typeof structured.limit === 'number'
          ? results.slice(0, structured.limit)
          : results;
        return makeResponse(200, limited);
      }
      if (url.indexOf(':commit') !== -1) {
        let body = {};
        try { body = JSON.parse(options.payload); } catch (e) { body = {}; }
        const write = body.writes && body.writes[0];
        state.commitAuths.push(options.headers && options.headers.Authorization);
        const res = handleCommitWrite(write);
        return makeResponse(res.statusCode, res.text);
      }
      // Parent devices list/delete (nested collection under parents/{uid}/devices).
      const deviceMatch = url.match(/\/documents\/parents\/([^/]+)\/devices(?:\/([^/?]+))?(?:\?|$)/);
      if (deviceMatch) {
        const uid = decodeURIComponent(deviceMatch[1]);
        const deviceId = deviceMatch[2] ? decodeURIComponent(deviceMatch[2]) : null;
        const auth = options.headers && options.headers.Authorization;
        if (options.method === 'delete' && deviceId) {
          state.deviceDeleteCalls.push({ uid: uid, deviceId: deviceId, auth: auth });
          const key = uid + '/' + deviceId;
          if (state.docs.devices.has(key)) {
            state.docs.devices.delete(key);
            return makeResponse(200, {});
          }
          return makeResponse(404, { error: { code: 404, message: 'NOT_FOUND' } });
        }
        state.deviceListCalls.push({ uid: uid, auth: auth });
        const documents = [];
        state.docs.devices.forEach((doc, key) => {
          if (key.indexOf(uid + '/') === 0) documents.push(doc);
        });
        return makeResponse(200, { documents: documents });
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
  CacheService: {
    getScriptCache: () => ({
      get: (key) => (cacheStore.has(key) ? cacheStore.get(key) : null),
      put: (key, value, ttl) => {
        cacheStore.set(key, value);
        state.cachePuts.push({ key: key, value: value, ttl: ttl });
      }
    })
  },
  ScriptApp: {
    getProjectTriggers: () => state.triggers.slice(),
    deleteTrigger: (trigger) => {
      const idx = state.triggers.indexOf(trigger);
      if (idx !== -1) state.triggers.splice(idx, 1);
    },
    newTrigger: (handler) => {
      const builder = {
        minutes: null,
        timeBased: () => builder,
        everyMinutes: (minutes) => {
          builder.minutes = minutes;
          return builder;
        },
        create: () => {
          const trigger = {
            handler: handler,
            minutes: builder.minutes,
            getHandlerFunction: () => handler
          };
          state.triggers.push(trigger);
          return trigger;
        }
      };
      return builder;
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
    sleep: (ms) => {
      state.sleeps.push(ms);
    },
    newBlob: (value) => ({
      getBytes: () => Array.from(Buffer.from(String(value), 'utf8'))
    }),
    base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_'),
    computeRsaSha256Signature: (value, key) => {
      state.rsaCalls.push({ value: value, key: key });
      return [1, 2, 3, 4];
    }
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

function getChannelsPush(doc) {
  return doc && doc.fields && doc.fields.channels && doc.fields.channels.mapValue &&
    doc.fields.channels.mapValue.fields.push &&
    doc.fields.channels.mapValue.fields.push.stringValue;
}

function getString(doc, field) {
  return doc && doc.fields && doc.fields[field] && doc.fields[field].stringValue;
}

function getInteger(doc, field) {
  const raw = doc && doc.fields && doc.fields[field] && doc.fields[field].integerValue;
  return raw === undefined ? null : parseInt(raw, 10);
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

// --- 12. Push notifications (FCM HTTP v1) ---
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedDoc('students', 'stu-1', {
  id: 'stu-1',
  studentName: 'Ana Santos',
  guardianName: 'Parent One',
  guardianEmail: 'parent@example.com',
  guardianPhone: '639170000001',
  gradeSection: 'Grade 7',
  lrn: '987654321098',
  approved: true,
  approvedAt: manilaDate(19900, 8, 0),
  status: 'active',
  consent: true,
  createdAt: manilaDate(19900, 8, 0)
});
seedAttendance('stu-1_time_in_20000', { studentName: 'Ana Santos' });
result = callWorker(basePayload('stu-1_time_in_20000', {
  notificationId: 'stu-1_20000_arrival',
  eventType: 'arrival',
  studentId: 'stu-1',
  logDay: 20000
}));
check(result.ok === true && result.status === 'sent', 'push success: worker returns sent', JSON.stringify(result));
check(state.mails.length === 1, 'push success: email still sent');
check(state.fcmCalls.length === 1, 'push success: one FCM message sent');
const fcmMessage = state.fcmCalls[0].body.message;
check(fcmMessage.token === 'fcm-token-1', 'push success: sent to parent device token');
check(fcmMessage.notification.title === 'Arrived at school', 'push success: notification title matches event');
check(fcmMessage.notification.body === 'Ana arrived at school', 'push success: body uses first name and event');
check(!fcmMessage.notification.body.includes('Santos') && !fcmMessage.notification.body.includes('987654321098'), 'push success: payload has no surname or LRN');
check(Object.keys(fcmMessage.data).sort().join(',') === 'notificationId,studentId,type', 'push success: data has only type/studentId/notificationId');
check(fcmMessage.data.type === 'arrival' && fcmMessage.data.studentId === 'stu-1' && fcmMessage.data.notificationId === 'stu-1_20000_arrival', 'push success: data values match event');
check(state.fcmCalls[0].options.headers.Authorization === 'Bearer ' + OAUTH_TOKEN, 'push success: FCM uses OAuth bearer token');
check(state.deviceListCalls.length === 1 && state.deviceListCalls[0].uid === 'parent-1', 'push success: reads parent devices');
check(state.deviceListCalls[0].auth === 'Bearer ' + OAUTH_TOKEN, 'push success: device list uses service account token');
check(state.oauthCalls.length === 1, 'push success: OAuth token fetched once');
const oauthPayload = decodeURIComponent(state.oauthCalls[0].options.payload);
const oauthAssertion = oauthPayload.split('&assertion=')[1] || '';
const oauthClaims = JSON.parse(Buffer.from(oauthAssertion.split('.')[1], 'base64url').toString('utf8'));
const oauthHeader = JSON.parse(Buffer.from(oauthAssertion.split('.')[0], 'base64url').toString('utf8'));
check(oauthClaims.scope === 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore', 'push success: OAuth scopes include messaging and datastore');
check(oauthHeader.alg === 'RS256' && oauthClaims.iss === 'push-worker@test-project.iam.gserviceaccount.com', 'push success: OAuth assertion is RS256 for service account');
check(state.rsaCalls.length === 1, 'push success: RS256 assertion signed');
check(state.cachePuts.length === 1 && state.cachePuts[0].value === OAUTH_TOKEN && state.cachePuts[0].ttl === 3000, 'push success: OAuth token cached for ~50 minutes');
const pushSuccessDoc = notificationDoc('stu-1_20000_arrival');
check(getChannelsPush(pushSuccessDoc) === 'sent', 'push success: channels.push sent');
check(getInteger(pushSuccessDoc, 'pushAttempts') === 1, 'push success: pushAttempts 1');
check(!pushSuccessDoc.fields.pushLastError, 'push success: no pushLastError');
sandbox.getServiceAccountAccessToken();
check(state.oauthCalls.length === 1, 'push success: cached OAuth token reused');

// Dry-run sends no push and marks push skipped.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
scriptProps.EMAIL_DRY_RUN = 'true';
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'skipped', 'push dry-run: returns skipped');
check(state.mails.length === 0 && state.fcmCalls.length === 0 && state.oauthCalls.length === 0, 'push dry-run: sends no email or push');
check(getChannelsPush(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'push dry-run: channels.push skipped');
check(getChannelsEmail(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'push dry-run: channels.email skipped');
check(getInteger(notificationDoc('stu-1_20000_arrival'), 'pushAttempts') === 0, 'push dry-run: pushAttempts 0');

// Push pref off skips push but still sends email.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedDoc('parents', 'parent-1', {
  email: 'parent@example.com',
  prefs: { email: true, push: false, arrival: true, departure: true, late: true, absent: true, earlyDeparture: true }
});
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent' && state.mails.length === 1, 'push pref off: email still sent');
check(state.fcmCalls.length === 0, 'push pref off: sends no FCM message');
check(getChannelsPush(notificationDoc('stu-1_20000_arrival')) === 'skipped', 'push pref off: channels.push skipped');
check(getChannelsEmail(notificationDoc('stu-1_20000_arrival')) === 'sent', 'push pref off: channels.email sent');

// Email quota errors do not block or fail push.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
state.quota = 0;
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === false && result.error === 'quota', 'push with zero quota: legacy quota response kept');
check(state.mails.length === 0, 'push with zero quota: no email sent');
check(state.fcmCalls.length === 1, 'push with zero quota: push still attempted');
const quotaPushDoc = notificationDoc('stu-1_20000_arrival');
check(getStatus(quotaPushDoc) === 'failed' && getChannelsEmail(quotaPushDoc) === 'failed', 'push with zero quota: email failed');
check(getChannelsPush(quotaPushDoc) === 'sent', 'push with zero quota: push sent independently');

// Transient FCM errors retry with exponential backoff and can succeed.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedAttendance('stu-1_time_in_20000');
state.fcmResponder = (body, idx) => (idx < 2 ? fcmError(503, 'UNAVAILABLE', 'UNAVAILABLE') : null);
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent', 'push transient retry: worker returns sent', JSON.stringify(result));
check(state.fcmCalls.length === 3, 'push transient retry: succeeds on third attempt');
check(state.sleeps.join(',') === '500,1000', 'push transient retry: backoff delays 500ms then 1000ms', state.sleeps.join(','));
check(getChannelsPush(notificationDoc('stu-1_20000_arrival')) === 'sent', 'push transient retry: channels.push sent');
check(getInteger(notificationDoc('stu-1_20000_arrival'), 'pushAttempts') === 3, 'push transient retry: pushAttempts 3');

// Exhausted transient errors stop at 5 attempts and do not block email.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedAttendance('stu-1_time_in_20000');
state.fcmResponder = () => fcmError(503, 'UNAVAILABLE', 'UNAVAILABLE');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent' && state.mails.length === 1, 'push failure: email still sent');
check(state.fcmCalls.length === 5, 'push failure: retries up to 5 attempts');
check(state.sleeps.join(',') === '500,1000,2000,4000', 'push failure: exponential backoff up to 5 attempts', state.sleeps.join(','));
const exhaustedDoc = notificationDoc('stu-1_20000_arrival');
check(getChannelsPush(exhaustedDoc) === 'failed', 'push failure: channels.push failed');
check(getInteger(exhaustedDoc, 'pushAttempts') === 5, 'push failure: pushAttempts 5');
check(getString(exhaustedDoc, 'pushLastError') === 'UNAVAILABLE', 'push failure: pushLastError recorded');

// Permanent errors delete dead devices and do not retry.
resetState();
enablePush();
seedDevice('parent-1', 'device-bad', 'token-bad');
seedDevice('parent-1', 'device-invalid', 'token-invalid');
seedAttendance('stu-1_time_in_20000');
state.fcmResponder = (body) => (
  body.message.token === 'token-bad'
    ? fcmError(404, 'NOT_FOUND', 'UNREGISTERED')
    : fcmError(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT')
);
result = callWorker(basePayload('stu-1_time_in_20000'));
check(state.mails.length === 1, 'push permanent error: email still sent');
check(state.fcmCalls.length === 2, 'push permanent error: one try per token, no retries');
check(state.sleeps.length === 0, 'push permanent error: no backoff sleeps');
check(state.deviceDeleteCalls.length === 2, 'push permanent error: dead devices deleted');
check(state.deviceDeleteCalls.every((c) => c.auth === 'Bearer ' + OAUTH_TOKEN), 'push permanent error: deletion uses service account token');
check(state.docs.devices.size === 0, 'push permanent error: dead device docs removed');
const permanentDoc = notificationDoc('stu-1_20000_arrival');
check(getChannelsPush(permanentDoc) === 'failed', 'push permanent error: channels.push failed');
check(getInteger(permanentDoc, 'pushAttempts') === 1, 'push permanent error: pushAttempts 1');
check(getString(permanentDoc, 'pushLastError') === 'INVALID_ARGUMENT', 'push permanent error: pushLastError recorded');

// Push already sent is never sent again when email retries.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
state.mailError = 'smtp down';
seedAttendance('stu-1_time_in_20000');
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === false && result.status === 'failed', 'push sent + email fail: returns failed email status');
check(state.fcmCalls.length === 1 && state.mails.length === 0, 'push sent + email fail: push delivered first time');
const emailRetryDoc = notificationDoc('stu-1_20000_arrival');
check(getChannelsPush(emailRetryDoc) === 'sent' && getChannelsEmail(emailRetryDoc) === 'failed', 'push sent + email fail: channel states independent');
check(getInteger(emailRetryDoc, 'pushAttempts') === 1, 'push sent + email fail: pushAttempts 1');
state.mailError = null;
result = callWorker(basePayload('stu-1_time_in_20000'));
check(result.ok === true && result.status === 'sent' && state.mails.length === 1, 'email retry after push sent: email retried and sent');
check(state.fcmCalls.length === 1, 'email retry after push sent: push not sent again');
const retriedEmailDoc = notificationDoc('stu-1_20000_arrival');
check(getStatus(retriedEmailDoc) === 'sent' && getChannelsEmail(retriedEmailDoc) === 'sent', 'email retry after push sent: email sent');
check(getChannelsPush(retriedEmailDoc) === 'sent', 'email retry after push sent: push stays sent');
check(getInteger(retriedEmailDoc, 'attempts') === 2, 'email retry after push sent: email attempts incremented');

// --- 13. Absent trigger and retry pass ---
const ABSENT_NOW = manilaDate(LOG_DAY, 10, 30).getTime();
function settingsGetCount() {
  return state.fetchCalls.filter((c) =>
    c.url.indexOf('/documents/settings/school') !== -1 &&
    (!c.options || !c.options.method || c.options.method === 'get')
  ).length;
}

// Before absentAfter exits after only settings read.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
result = sandbox.processAbsentNotifications(manilaDate(LOG_DAY, 9, 30).getTime());
check(result.ok === true && result.status === 'skipped' && result.reason === 'before_absent_after', 'absent before cutoff: skipped', JSON.stringify(result));
check(settingsGetCount() === 1 && state.queries.length === 0, 'absent before cutoff: reads only settings');
check(state.commits.length === 0 && state.mails.length === 0 && state.fcmCalls.length === 0, 'absent before cutoff: no sends or writes');
check(!scriptProps.ABSENT_DONE_LOGDAY, 'absent before cutoff: done property not set');

// No-class day exits after only settings read.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
result = sandbox.processAbsentNotifications(manilaDate(SATURDAY, 10, 30).getTime());
check(result.ok === true && result.status === 'skipped' && result.reason === 'no_class', 'absent no-class day: skipped', JSON.stringify(result));
check(settingsGetCount() === 1 && state.queries.length === 0, 'absent no-class day: reads only settings');
check(state.commits.length === 0 && state.mails.length === 0 && state.fcmCalls.length === 0, 'absent no-class day: no sends or writes');

// Done property exits after only settings read.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
scriptProps.ABSENT_DONE_LOGDAY = String(LOG_DAY);
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.ok === true && result.status === 'skipped' && result.reason === 'already_done', 'absent already done: skipped', JSON.stringify(result));
check(settingsGetCount() === 1 && state.queries.length === 0, 'absent already done: reads only settings');
check(state.commits.length === 0 && state.mails.length === 0 && state.fcmCalls.length === 0, 'absent already done: no sends or writes');

// Absent pass creates deterministic notification once, push before email.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedDoc('students', 'stu-2', {
  id: 'stu-2',
  studentName: 'Withdrawn Student',
  guardianName: 'Parent Two',
  guardianEmail: 'parent2@example.com',
  approved: true,
  approvedAt: manilaDate(19900, 8, 0),
  status: 'withdrawn',
  statusChangedAt: manilaDate(19999, 12, 0),
  createdAt: manilaDate(19900, 8, 0)
});
seedDoc('students', 'stu-3', {
  id: 'stu-3',
  studentName: 'Pending Student',
  guardianName: 'Parent Three',
  guardianEmail: 'parent3@example.com',
  approved: false,
  createdAt: manilaDate(19900, 8, 0)
});
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.ok === true && result.logDay === LOG_DAY, 'absent run: returns today logDay', JSON.stringify(result));
check(result.created === 1 && result.done === true && result.remaining === 0 && result.retried === 0, 'absent run: creates and completes one absent notification', JSON.stringify(result));
check(scriptProps.ABSENT_DONE_LOGDAY === String(LOG_DAY), 'absent run: sets ABSENT_DONE_LOGDAY');
check(scriptProps.ABSENT_DONE_LOGDAY && state.propWrites.some((w) => w.key === 'ABSENT_DONE_LOGDAY' && w.value === String(LOG_DAY)), 'absent run: done property written once');
const absentDoc = notificationDoc('stu-1_20000_absent');
check(!notificationDoc('stu-2_20000_absent') && !notificationDoc('stu-3_20000_absent'), 'absent run: skips withdrawn and unapproved students');
check(!!absentDoc, 'absent run: deterministic notification doc id');
check(getString(absentDoc, 'type') === 'absent', 'absent run: notification type absent');
check(getString(absentDoc, 'attendanceId') === '', 'absent run: empty attendanceId');
check(getInteger(absentDoc, 'logDay') === LOG_DAY, 'absent run: logDay stored');
check(getStatus(absentDoc) === 'sent' && getChannelsEmail(absentDoc) === 'sent', 'absent run: email sent');
check(getChannelsPush(absentDoc) === 'sent', 'absent run: push sent');
check(getInteger(absentDoc, 'pushAttempts') === 1, 'absent run: pushAttempts 1');
check(state.mails.length === 1 && state.fcmCalls.length === 1, 'absent run: one email and one push');
check(state.events.indexOf('fcm') !== -1 && state.events.indexOf('mail') !== -1 &&
  state.events.indexOf('fcm') < state.events.indexOf('mail'), 'absent run: push sent before email');
const attendanceQueries = state.queries.filter((q) => q.collectionId === 'attendance');
check(attendanceQueries.length === 1, 'absent run: attendance fetched in one query', String(attendanceQueries.length));
check(attendanceQueries[0].filter.field.fieldPath === 'logDay' &&
  attendanceQueries[0].filter.value.integerValue === String(LOG_DAY), 'absent run: attendance query filtered by today logDay');
check(state.queries.every((q) => q.auth === 'Bearer ' + OAUTH_TOKEN), 'absent run: queries use service account token');
check(state.commitAuths.length === 2 && state.commitAuths.every((a) => a === 'Bearer ' + OAUTH_TOKEN), 'absent run: creates and updates with service account token');
// Simulate a rerun without the done property: no duplicate notification/send.
delete scriptProps.ABSENT_DONE_LOGDAY;
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.done === true && result.created === 0 && result.handledExisting === 1 && result.remaining === 0, 'absent rerun: recognizes existing handled notification', JSON.stringify(result));
check(state.docs.notifications.size === 1 && state.mails.length === 1 && state.fcmCalls.length === 1, 'absent rerun: no duplicate notification or sends');
check(scriptProps.ABSENT_DONE_LOGDAY === String(LOG_DAY), 'absent rerun: sets done property');

// Retry pass retries today's failed channels, push first, preserving push state.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedNotification('stu-1_20000_absent', {
  attendanceId: '',
  studentId: 'stu-1',
  logDay: LOG_DAY,
  type: 'absent',
  guardianEmail: 'parent@example.com',
  channel: 'email',
  channels: { email: 'failed', push: 'failed' },
  status: 'failed',
  attempts: 1,
  lastError: 'smtp temp',
  pushAttempts: 1,
  pushLastError: 'UNAVAILABLE',
  createdAt: manilaDate(LOG_DAY, 10, 5),
  updatedAt: manilaDate(LOG_DAY, 10, 5)
});
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.retried === 1 && result.created === 0 && result.done === true && result.remaining === 0, 'absent retry: retries failed email and push', JSON.stringify(result));
check(state.mails.length === 1 && state.fcmCalls.length === 1, 'absent retry: sends email and push once each');
check(state.events.indexOf('fcm') !== -1 && state.events.indexOf('mail') !== -1 &&
  state.events.indexOf('fcm') < state.events.indexOf('mail'), 'absent retry: push sent before email');
const absentRetryDoc = notificationDoc('stu-1_20000_absent');
check(getStatus(absentRetryDoc) === 'sent' && getChannelsEmail(absentRetryDoc) === 'sent', 'absent retry: email ends sent');
check(getChannelsPush(absentRetryDoc) === 'sent', 'absent retry: push ends sent');
check(getInteger(absentRetryDoc, 'attempts') === 2, 'absent retry: email attempts incremented');
check(getInteger(absentRetryDoc, 'pushAttempts') === 2, 'absent retry: push attempts incremented');
check(!absentRetryDoc.fields.pushLastError, 'absent retry: pushLastError cleared');
check(state.docs.notifications.size === 1, 'absent retry: no duplicate notification created');

// Quota failure leaves ABSENT_DONE unset; next run retries email without resending push.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
state.quota = 0;
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.created === 1 && result.done === false && result.remaining === 1, 'absent quota failure: not marked done', JSON.stringify(result));
check(!scriptProps.ABSENT_DONE_LOGDAY, 'absent quota failure: done property not set');
const absentQuotaDoc = notificationDoc('stu-1_20000_absent');
check(getChannelsPush(absentQuotaDoc) === 'sent', 'absent quota failure: push still sent');
check(getChannelsEmail(absentQuotaDoc) === 'failed' && getStatus(absentQuotaDoc) === 'failed', 'absent quota failure: email marked failed');
check(state.mails.length === 0 && state.fcmCalls.length === 1, 'absent quota failure: push sent, email not sent');
state.quota = 100;
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.retried === 1 && result.done === true && result.remaining === 0, 'absent quota recovery: retries email and completes', JSON.stringify(result));
check(scriptProps.ABSENT_DONE_LOGDAY === String(LOG_DAY), 'absent quota recovery: sets done property');
check(state.mails.length === 1 && state.fcmCalls.length === 1, 'absent quota recovery: email sent, push not resent');
const absentQuotaRetryDoc = notificationDoc('stu-1_20000_absent');
check(getStatus(absentQuotaRetryDoc) === 'sent' && getChannelsEmail(absentQuotaRetryDoc) === 'sent', 'absent quota recovery: email sent');
check(getChannelsPush(absentQuotaRetryDoc) === 'sent' && getInteger(absentQuotaRetryDoc, 'pushAttempts') === 1, 'absent quota recovery: push stays sent');
check(getInteger(absentQuotaRetryDoc, 'attempts') === 2, 'absent quota recovery: email attempts incremented');

// Push-only retry preserves sent email status and does not resend email.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'fcm-token-1');
seedNotification('stu-1_20000_absent', {
  attendanceId: '',
  studentId: 'stu-1',
  logDay: LOG_DAY,
  type: 'absent',
  guardianEmail: 'parent@example.com',
  channel: 'email',
  channels: { email: 'sent', push: 'failed' },
  status: 'sent',
  attempts: 1,
  pushAttempts: 2,
  pushLastError: 'UNAVAILABLE',
  createdAt: manilaDate(LOG_DAY, 10, 5),
  updatedAt: manilaDate(LOG_DAY, 10, 5)
});
result = sandbox.processAbsentNotifications(ABSENT_NOW);
check(result.retried === 1 && result.done === true && result.remaining === 0, 'absent push-only retry: completes', JSON.stringify(result));
check(state.mails.length === 0 && state.fcmCalls.length === 1, 'absent push-only retry: only push sent');
const pushOnlyRetryDoc = notificationDoc('stu-1_20000_absent');
check(getStatus(pushOnlyRetryDoc) === 'sent' && getChannelsEmail(pushOnlyRetryDoc) === 'sent', 'absent push-only retry: email sent preserved');
check(getChannelsPush(pushOnlyRetryDoc) === 'sent', 'absent push-only retry: push sent');
check(getInteger(pushOnlyRetryDoc, 'pushAttempts') === 3, 'absent push-only retry: pushAttempts incremented');
check(!pushOnlyRetryDoc.fields.pushLastError, 'absent push-only retry: pushLastError cleared');

// Trigger install removes duplicates and creates one 15-minute trigger; remove deletes it.
resetState();
const otherTrigger = { getHandlerFunction: () => 'otherJob' };
const dupTrigger1 = { getHandlerFunction: () => 'sendAbsentNotifications' };
const dupTrigger2 = { getHandlerFunction: () => 'sendAbsentNotifications' };
state.triggers = [otherTrigger, dupTrigger1, dupTrigger2];
let triggerResult = sandbox.installAbsentTrigger();
check(triggerResult.ok === true && triggerResult.everyMinutes === 15, 'installAbsentTrigger: returns 15-minute config');
const installedAbsentTriggers = state.triggers.filter((t) => t.getHandlerFunction() === 'sendAbsentNotifications');
check(installedAbsentTriggers.length === 1, 'installAbsentTrigger: leaves exactly one absent trigger');
check(installedAbsentTriggers[0].minutes === 15, 'installAbsentTrigger: trigger runs every 15 minutes');
check(state.triggers.some((t) => t.getHandlerFunction() === 'otherJob'), 'installAbsentTrigger: keeps unrelated triggers');
triggerResult = sandbox.removeAbsentTrigger();
check(triggerResult.ok === true && triggerResult.removed === 1, 'removeAbsentTrigger: removes absent trigger');
check(state.triggers.filter((t) => t.getHandlerFunction() === 'sendAbsentNotifications').length === 0, 'removeAbsentTrigger: no absent triggers left');
check(state.triggers.some((t) => t.getHandlerFunction() === 'otherJob'), 'removeAbsentTrigger: keeps unrelated triggers');

// --- 14. School announcements (posts) delivery ---
// Successful grouped delivery: one push message per family (parent email),
// optional email per family, approved/non-withdrawn audience filter, truncated
// push preview, counts and completion recorded on the post doc.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-parent-1');
seedDoc('parents', 'parent-2', {
  email: 'parent2@example.com',
  prefs: {
    email: true, push: true, arrival: true, departure: true,
    late: true, absent: true, earlyDeparture: true
  }
});
seedDevice('parent-2', 'device-2', 'token-parent-2-a');
seedDevice('parent-2', 'device-3', 'token-parent-2-b');
seedDoc('students', 'stu-2', {
  id: 'stu-2', studentName: 'Student Two', guardianEmail: 'parent@example.com',
  gradeSection: 'Grade 7 - Sampaguita', approved: true, status: 'active'
});
seedDoc('students', 'stu-3', {
  id: 'stu-3', studentName: 'Student Three', guardianEmail: 'parent2@example.com',
  gradeSection: 'Grade 7 - Sampaguita', approved: true, status: 'active'
});
seedDoc('students', 'stu-4', {
  id: 'stu-4', studentName: 'Withdrawn Four', guardianEmail: 'parent2@example.com',
  gradeSection: 'Grade 7 - Sampaguita', approved: true, status: 'withdrawn'
});
seedDoc('students', 'stu-5', {
  id: 'stu-5', studentName: 'Pending Five', guardianEmail: 'parent3@example.com',
  gradeSection: 'Grade 7 - Sampaguita', approved: false, status: 'active'
});
seedDoc('students', 'stu-6', {
  id: 'stu-6', studentName: 'Other Grade', guardianEmail: 'parent4@example.com',
  gradeSection: 'Grade 8 - Sampaguita', approved: true, status: 'active'
});
const LONG_POST_BODY = 'A'.repeat(60) + 'B'.repeat(60);
seedPost('post-1', {
  title: 'School closed',
  body: LONG_POST_BODY,
  audience: { type: 'section', grade: 'Grade 7', section: 'Sampaguita' },
  sendEmail: true
});
result = callDeliverPost('post-1');
check(result.ok === true && result.status === 'sent' && result.remaining === 0, 'post delivery: completes and returns sent', JSON.stringify(result));
check(result.counts.recipients === 2 && result.counts.pushSent === 2 &&
  result.counts.pushFailed === 0 && result.counts.emailSent === 2 &&
  result.counts.emailFailed === 0, 'post delivery: grouped counts for 2 families', JSON.stringify(result.counts));
const deliveredPost = getPost('post-1');
check(getString(deliveredPost, 'status') === 'sent', 'post delivery: doc status sent');
check(deliveredPost.fields.completedAt && !!deliveredPost.fields.completedAt.timestampValue, 'post delivery: completedAt timestamp set');
check(!!deliveredPost.fields.updatedAt && !!deliveredPost.fields.updatedAt.timestampValue, 'post delivery: updatedAt timestamp set');
check(getInteger(deliveredPost, 'deliveryCursor') === 2, 'post delivery: cursor reaches recipient count');
const deliveredCounts = getPostCounts(deliveredPost);
check(deliveredCounts.pushSent === 2 && deliveredCounts.pushFailed === 0 &&
  deliveredCounts.emailSent === 2 && deliveredCounts.emailFailed === 0 &&
  deliveredCounts.recipients === 2, 'post delivery: counts stored on post doc', JSON.stringify(deliveredCounts));
check(state.fcmCalls.length === 3, 'post delivery: sends to all devices of 2 families (1 + 2 devices)', String(state.fcmCalls.length));
check(state.fcmCalls.every((c) => c.body.message.data && c.body.message.data.kind === 'post'),
  'post delivery: push data has kind post');
const postPushNotification = state.fcmCalls[0].body.message.notification;
check(postPushNotification.title === 'School closed', 'post delivery: push title matches post title');
check(postPushNotification.body === LONG_POST_BODY.slice(0, 100),
  'post delivery: push body truncated to first 100 chars', postPushNotification.body);
const allPushText = JSON.stringify(state.fcmCalls.map((c) => c.body));
check(allPushText.indexOf('Student Two') === -1 && allPushText.indexOf('Student Three') === -1 &&
  allPushText.indexOf('123456789012') === -1, 'post delivery: push payload has no student names or student data');
check(state.mails.length === 2, 'post delivery: one email per family (2 families)', String(state.mails.length));
const mailRecipients = state.mails.map((m) => m.to).sort().join(',');
check(mailRecipients === 'parent2@example.com,parent@example.com', 'post delivery: emails grouped by unique guardian email', mailRecipients);
check(state.mails[0].subject === 'School closed' && state.mails[0].body.indexOf(LONG_POST_BODY) !== -1,
  'post delivery: email uses title and full body');
check(state.commits.length === 3, 'post delivery: claim + batch progress + final commit', String(state.commits.length));
check(state.commitAuths.length === 3 && state.commitAuths.every((a) => a === 'Bearer ' + OAUTH_TOKEN),
  'post delivery: commits use service account token');
const studentPostQuery = state.queries.find((q) => q.collectionId === 'students' && q.filter &&
  q.filter.field && q.filter.field.fieldPath === 'approved');
check(!!studentPostQuery && studentPostQuery.filter.value.booleanValue === true &&
  studentPostQuery.auth === 'Bearer ' + OAUTH_TOKEN,
  'post delivery: student lookup filters approved with service account token');
check(state.queries.some((q) => q.collectionId === 'parents' && q.filter &&
  q.filter.field.fieldPath === 'email'),
  'post delivery: parent prefs looked up by email');

// Idempotency: sent posts and recently-sending posts never re-send.
const fcmAfterFirst = state.fcmCalls.length;
const mailsAfterFirst = state.mails.length;
const commitsAfterFirst = state.commits.length;
result = callDeliverPost('post-1');
check(result.ok === true && result.status === 'already' && result.counts.pushSent === 2,
  'post idempotency: sent post returns already with counts', JSON.stringify(result));
check(state.fcmCalls.length === fcmAfterFirst && state.mails.length === mailsAfterFirst &&
  state.commits.length === commitsAfterFirst, 'post idempotency: sent post causes no writes or sends');
seedPost('post-recent', { status: 'sending', updatedAt: new Date(Date.now() - 2 * 60 * 1000) });
result = callDeliverPost('post-recent');
check(result.ok === true && result.status === 'already', 'post idempotency: sending post with progress 2 min ago returns already', JSON.stringify(result));
check(state.fcmCalls.length === fcmAfterFirst && state.mails.length === mailsAfterFirst &&
  state.commits.length === commitsAfterFirst && getString(getPost('post-recent'), 'status') === 'sending',
  'post idempotency: recent sending post is untouched');

// Resume from a stored cursor on a stale sending post.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-parent-1');
seedDevice('parent-2', 'device-2', 'token-parent-2');
seedDoc('parents', 'parent-2', { email: 'parent2@example.com' });
seedDoc('students', 'stu-2', {
  id: 'stu-2', studentName: 'Student Two', guardianEmail: 'parent@example.com',
  gradeSection: 'Grade 7', approved: true, status: 'active'
});
seedDoc('students', 'stu-3', {
  id: 'stu-3', studentName: 'Student Three', guardianEmail: 'parent2@example.com',
  gradeSection: 'Grade 7', approved: true, status: 'active'
});
seedPost('post-resume', {
  title: 'Resumed post',
  body: 'Resumed body',
  audience: { type: 'all', grade: '', section: '' },
  status: 'sending',
  updatedAt: new Date(Date.now() - 10 * 60 * 1000),
  deliveryCursor: 1,
  counts: { pushSent: 1, pushFailed: 0, emailSent: 0, emailFailed: 0, recipients: 1 }
});
result = callDeliverPost('post-resume');
check(result.ok === true && result.status === 'sent' && result.remaining === 0,
  'post resume: stale sending post resumes and completes', JSON.stringify(result));
check(state.fcmCalls.length === 1 && state.fcmCalls[0].body.message.token === 'token-parent-1',
  'post resume: only remaining family is delivered', JSON.stringify(state.fcmCalls.map((c) => c.body.message.token)));
const resumedCounts = getPostCounts(getPost('post-resume'));
check(resumedCounts.recipients === 2 && resumedCounts.pushSent === 2,
  'post resume: counts accumulate on the post doc', JSON.stringify(resumedCounts));
check(state.commits.length === 3 && state.mails.length === 0, 'post resume: claim, progress and final commits only');

// Quota failure is recorded but does not block push and does not fail the post.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
state.quota = 0;
seedPost('post-quota', { title: 'Quota test', sendEmail: true });
result = callDeliverPost('post-quota');
check(result.ok === true && result.status === 'sent', 'post quota: push success keeps final status sent', JSON.stringify(result));
const quotaPostCounts = getPostCounts(getPost('post-quota'));
check(quotaPostCounts.pushSent === 1 && quotaPostCounts.emailFailed === 1 && quotaPostCounts.emailSent === 0,
  'post quota: push counted sent and email counted failed', JSON.stringify(quotaPostCounts));
check(state.fcmCalls.length === 1 && state.mails.length === 0, 'post quota: push sent and zero-quota email skipped');

resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
state.quotaError = 'quota service unavailable';
seedPost('post-quota-error', { title: 'Quota service error', sendEmail: true });
result = callDeliverPost('post-quota-error');
const quotaErrorCounts = getPostCounts(getPost('post-quota-error'));
check(result.ok === true && result.status === 'sent' && quotaErrorCounts.pushSent === 1 &&
  quotaErrorCounts.emailFailed === 1 && state.fcmCalls.length === 1 && state.mails.length === 0,
  'post quota error: thrown quota error is counted, push still delivered', JSON.stringify(quotaErrorCounts));

// Parent preferences: push off/email on, then email off/push on.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
seedDoc('parents', 'parent-1', {
  email: 'parent@example.com',
  prefs: {
    email: true, push: false, arrival: true, departure: true,
    late: true, absent: true, earlyDeparture: true
  }
});
seedPost('post-nopush', { title: 'No push', sendEmail: true });
result = callDeliverPost('post-nopush');
const noPushCounts = getPostCounts(getPost('post-nopush'));
check(result.ok === true && noPushCounts.pushSent === 0 && noPushCounts.emailSent === 1 &&
  state.fcmCalls.length === 0 && state.mails.length === 1 && state.deviceListCalls.length === 0,
  'post prefs: push off skips push and still sends email', JSON.stringify(noPushCounts));

resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
seedDoc('parents', 'parent-1', {
  email: 'parent@example.com',
  prefs: {
    email: false, push: true, arrival: true, departure: true,
    late: true, absent: true, earlyDeparture: true
  }
});
seedPost('post-noemail', { title: 'No email', sendEmail: true });
result = callDeliverPost('post-noemail');
const noEmailCounts = getPostCounts(getPost('post-noemail'));
check(result.ok === true && noEmailCounts.pushSent === 1 && noEmailCounts.emailSent === 0 &&
  state.fcmCalls.length === 1 && state.mails.length === 0,
  'post prefs: email off skips email and still sends push', JSON.stringify(noEmailCounts));

// Dry run skips push and email but still resolves recipients and completes.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
scriptProps.EMAIL_DRY_RUN = 'true';
seedPost('post-dry', { title: 'Dry run', sendEmail: true });
result = callDeliverPost('post-dry');
const dryPost = getPost('post-dry');
const dryCounts = getPostCounts(dryPost);
check(result.ok === true && result.status === 'sent' && dryCounts.recipients === 1 &&
  dryCounts.pushSent === 0 && dryCounts.emailSent === 0,
  'post dry run: completes with recipients and no sends', JSON.stringify(dryCounts));
check(state.fcmCalls.length === 0 && state.mails.length === 0 &&
  !!dryPost.fields.completedAt && !!dryPost.fields.completedAt.timestampValue,
  'post dry run: no push/email and completedAt set');

// Permanent push error deletes dead device; all-failed post ends failed.
resetState();
enablePush();
seedDevice('parent-1', 'device-bad', 'token-bad');
state.fcmResponder = () => fcmError(404, 'NOT_FOUND', 'UNREGISTERED');
seedPost('post-dead', { title: 'Dead device', sendEmail: false });
result = callDeliverPost('post-dead');
const deadPostCounts = getPostCounts(getPost('post-dead'));
check(result.ok === true && result.status === 'failed' && deadPostCounts.pushFailed === 1 &&
  deadPostCounts.pushSent === 0, 'post permanent push error: all failed -> status failed', JSON.stringify(deadPostCounts));
check(state.fcmCalls.length === 1 && state.sleeps.length === 0 &&
  state.deviceDeleteCalls.length === 1 && state.docs.devices.size === 0,
  'post permanent push error: no retry, dead device deleted');
check(!!getPost('post-dead').fields.completedAt, 'post permanent push error: completedAt set');

// Transient push error retries with backoff and succeeds.
resetState();
enablePush();
seedDevice('parent-1', 'device-1', 'token-1');
state.fcmResponder = (body, idx) => (idx < 1 ? fcmError(503, 'UNAVAILABLE', 'UNAVAILABLE') : null);
seedPost('post-retry', { title: 'Retry push', sendEmail: false });
result = callDeliverPost('post-retry');
const retryPostCounts = getPostCounts(getPost('post-retry'));
check(result.ok === true && result.status === 'sent' && state.fcmCalls.length === 2 &&
  state.sleeps.join(',') === '500' && retryPostCounts.pushSent === 1 &&
  retryPostCounts.pushFailed === 0,
  'post transient push error: retries with backoff and succeeds', JSON.stringify(retryPostCounts));

// Admin-only authorization for deliverPost.
resetState();
seedDoc('staff', 'staff-2', { name: 'Teacher', role: 'teacher' });
seedPost('post-auth', {});
result = callDeliverPost('post-auth', { idToken: 'teacher-token' });
check(result.ok === false && result.error === 'Admin only',
  'post delivery auth: non-admin staff rejected', JSON.stringify(result));
result = callDeliverPost('post-auth', { idToken: 'invalid-token' });
check(result.ok === false && result.error === 'Invalid token',
  'post delivery auth: invalid token rejected', JSON.stringify(result));
result = callDeliverPost('post-auth', { idToken: '' });
check(result.ok === false && /Missing/.test(result.error || ''),
  'post delivery auth: missing token rejected', JSON.stringify(result));
check(state.commits.length === 0 && state.fcmCalls.length === 0 && state.mails.length === 0 &&
  getString(getPost('post-auth'), 'status') === 'sending',
  'post delivery auth: rejected calls perform no writes or sends');

// --- 15. Helper behavior exposed for tests ---
check(sandbox.buildNotificationId('stu-9', 20000, 'departure') === 'stu-9_20000_departure', 'buildNotificationId helper matches shared format');
check(sandbox.deriveEventTypeForAttendance('time_in', manilaDate(LOG_DAY, 8, 1).getTime(), { lateAfter: '08:00' }) === 'late', 'worker derives late after lateAfter');
check(sandbox.deriveEventTypeForAttendance('time_out', manilaDate(LOG_DAY, 14, 0).getTime(), { earlyDepartureBefore: '' }) === 'departure', 'worker derives departure when early cutoff blank');
check(sandbox.getEarlyDepartureMinutes({ earlyDepartureBefore: '15:00' }) === 900, 'worker parses earlyDepartureBefore cutoff');
check(sandbox.isNoClassLogDayGS({ logDay: SATURDAY, settings: { schoolYearStart: '2024-01-01', schoolYearEnd: '2024-12-31', schoolDays: [1, 2, 3, 4, 5], holidays: [] }, studentDoc: null, nowMillis: manilaDate(LOG_DAY, 12, 0).getTime() }) === true, 'worker no-class helper weekend');

console.log('\nCode.gs test results: Total: ' + (pass + fail) + ' | PASS: ' + pass + ' | FAIL: ' + fail);
process.exit(fail > 0 ? 1 : 0);
