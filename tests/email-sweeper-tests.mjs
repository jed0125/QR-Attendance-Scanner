// tests/email-sweeper-tests.mjs
// Tests that email-sweeper notification lookups are keyed by the notification's
// attendanceId field (so deterministic notification IDs cannot cause duplicate
// email requests), plus static dashboard checks.
// Run: node tests/email-sweeper-tests.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { needsEmail, getNotificationAttendanceId } from "../js/email-rules.js";
import { isNoClassLogDay } from "../js/notification-events.js";
import { todayLogDay } from "../js/school-calendar.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0;
let fail = 0;
function check(cond, label, detail = "") {
  if (cond) {
    pass++;
    console.log(`PASS: ${label}`);
  } else {
    fail++;
    console.error(`FAIL: ${label}${detail ? " - " + detail : ""}`);
  }
}

const source = readFileSync(join(root, "js", "email-sweeper.js"), "utf8").replace(/\r\n/g, "\n");
const stripped = source
  .replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
  .replace(/^export /gm, "");

let listeners = [];
const requestEmailCalls = [];

const factory = new Function(
  "getFirestore", "collection", "query", "where", "onSnapshot", "Timestamp", "app",
  "needsEmail", "getNotificationAttendanceId", "requestEmail", "flushOutbox",
  "todayLogDay", "isNoClassLogDay", "getSchoolSettings", "document", "window", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
  stripped + `
  return {
    attendanceMap,
    notificationsMap,
    startListeners,
    stopListeners,
    getNotificationByAttendanceId,
    sweepToday
  };`
);

const settings = {
  schoolName: "Test School",
  schoolYearStart: "2024-01-01",
  schoolYearEnd: "2024-12-31",
  schoolDays: [1, 2, 3, 4, 5],
  lateAfter: "08:00",
  absentAfter: "10:00",
  earlyDepartureBefore: "",
  holidays: []
};

const mod = factory(
  () => ({}),
  (db, name) => ({ __collection: name }),
  (target) => target,
  () => ({}),
  (target, next, error) => {
    const entry = { collection: target.__collection, next, error, active: true };
    listeners.push(entry);
    return () => {
      entry.active = false;
      listeners = listeners.filter((l) => l !== entry);
    };
  },
  { fromMillis: (m) => ({ toMillis: () => m }) },
  {},
  needsEmail,
  getNotificationAttendanceId,
  async (...args) => {
    requestEmailCalls.push(args);
    return { ok: true, status: "sent" };
  },
  async () => {},
  todayLogDay,
  isNoClassLogDay,
  () => settings,
  { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible" },
  { addEventListener: () => {}, removeEventListener: () => {} },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval
);

function fire(collectionName, changes) {
  const listener = listeners.find((l) => l.collection === collectionName && l.active);
  if (!listener) throw new Error(`No active listener for ${collectionName}`);
  listener.next({
    docChanges: () => changes.map((c) => ({
      type: c.type || "added",
      doc: { id: c.id, data: () => c.data }
    }))
  });
}

const ATTENDANCE_ID = "stu-1_time_in_20000";
const DETERMINISTIC_ID = "stu-1_20000_arrival";
const LOG_DAY = 20000;

mod.startListeners(LOG_DAY);
check(listeners.length === 2, "startListeners subscribes attendance and notifications");

fire("attendance", [{ id: ATTENDANCE_ID, data: { studentId: "stu-1", type: "time_in", logDay: LOG_DAY } }]);

// Only the attendance snapshot has arrived. sweepToday must not send anything
// (and must not treat the missing notification as "needs email") until the
// notifications snapshot has also delivered its first result.
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 0, "sweep before the notifications snapshot sends nothing");

fire("notifications", [{
  id: DETERMINISTIC_ID,
  data: {
    attendanceId: ATTENDANCE_ID,
    studentId: "stu-1",
    logDay: LOG_DAY,
    type: "arrival",
    guardianEmail: "parent@example.com",
    channels: { email: "sent", push: "pending" },
    status: "sent",
    attempts: 1
  }
}]);

check(mod.notificationsMap.has(DETERMINISTIC_ID), "notificationsMap still keyed by notification doc ID");
check(
  mod.getNotificationByAttendanceId(ATTENDANCE_ID)?.status === "sent",
  "getNotificationByAttendanceId finds deterministic notification via attendanceId field"
);
check(mod.getNotificationByAttendanceId(DETERMINISTIC_ID) === null, "notification doc ID is not used as an attendance key");

requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 0, "sent notification with deterministic doc ID does not trigger another email request");

// Failed notification should trigger exactly one request keyed by attendanceId.
fire("notifications", [{
  id: DETERMINISTIC_ID,
  type: "modified",
  data: {
    attendanceId: ATTENDANCE_ID,
    studentId: "stu-1",
    logDay: LOG_DAY,
    type: "arrival",
    guardianEmail: "parent@example.com",
    channels: { email: "failed", push: "pending" },
    status: "failed",
    attempts: 1
  }
}]);
check(mod.getNotificationByAttendanceId(ATTENDANCE_ID)?.status === "failed", "updated notification data is reflected in attendanceId index");
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 1, "failed notification triggers one email request");
check(
  requestEmailCalls[0][0] === ATTENDANCE_ID,
  "sweeper calls requestEmail with attendanceId (not notification doc ID)",
  JSON.stringify(requestEmailCalls[0])
);

// Removing the notification doc clears both indexes.
fire("notifications", [{ id: DETERMINISTIC_ID, type: "removed", data: {} }]);
check(mod.getNotificationByAttendanceId(ATTENDANCE_ID) === null, "removed notification clears attendanceId index");
check(!mod.notificationsMap.has(DETERMINISTIC_ID), "removed notification clears notificationsMap");

// Legacy notification doc ID == attendanceId still works.
mod.stopListeners();
listeners = [];
mod.startListeners(LOG_DAY);
fire("attendance", [{ id: ATTENDANCE_ID, data: { studentId: "stu-1", type: "time_in", logDay: LOG_DAY } }]);
fire("notifications", [{
  id: ATTENDANCE_ID,
  data: { attendanceId: ATTENDANCE_ID, status: "sent", attempts: 1 }
}]);
check(mod.getNotificationByAttendanceId(ATTENDANCE_ID)?.status === "sent", "legacy notification doc ID == attendanceId is handled");
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 0, "legacy sent notification does not trigger another email request");

// No-class day attendance without notification is skipped by the sweeper.
mod.stopListeners();
listeners = [];
const SATURDAY = 20001;
const SAT_ATTENDANCE_ID = "stu-1_time_in_20001";
mod.startListeners(SATURDAY);
fire("attendance", [{ id: SAT_ATTENDANCE_ID, data: { studentId: "stu-1", type: "time_in", logDay: SATURDAY } }]);
fire("notifications", []);
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 0, "sweeper skips no-class day attendance with no notification");

// Day change resets readiness. After startListeners(newDay) neither snapshot has
// arrived yet, so a sweep must send nothing until BOTH new snapshots deliver.
mod.stopListeners();
listeners = [];
const NEXT_DAY = 20010; // 2024-10-14 (Monday, school day)
const NEXT_ATTENDANCE_ID = "stu-1_time_in_20010";
mod.startListeners(NEXT_DAY);
fire("attendance", [{ id: NEXT_ATTENDANCE_ID, data: { studentId: "stu-1", type: "time_in", logDay: NEXT_DAY } }]);
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 0, "day change resets readiness: sweep before notifications snapshot sends nothing");

// Once the (empty) notifications snapshot arrives, the missing notification is actionable.
fire("notifications", []);
requestEmailCalls.length = 0;
await mod.sweepToday();
check(requestEmailCalls.length === 1, "sweep runs after both snapshots arrive for the new day");
check(requestEmailCalls[0][0] === NEXT_ATTENDANCE_ID, "new-day sweep targets the new attendanceId");

// Static dashboard check: uses attendanceId-keyed lookup, not notificationsMap.get(attendanceId).
const dashboardSource = readFileSync(join(root, "js", "dashboard.js"), "utf8");
check(dashboardSource.includes("getNotificationByAttendanceId(attendanceId)"), "dashboard uses getNotificationByAttendanceId(attendanceId)");
check(!dashboardSource.includes("notificationsMap.get(attendanceId)"), "dashboard no longer looks up notifications by attendanceId key directly");

console.log(`\nEmail sweeper test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
