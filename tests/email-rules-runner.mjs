import { needsEmail, getNotificationAttendanceId } from "../js/email-rules.js";

let passCount = 0;
let failCount = 0;

const nowMillis = 1700000000000;

function assert(condition, message) {
  if (condition) {
    console.log(`✓ PASS: ${message}`);
    passCount++;
  } else {
    console.error(`✗ FAIL: ${message}`);
    failCount++;
  }
}

function notif(status, attempts, updatedAtMillis) {
  const n = { status, attempts };
  if (updatedAtMillis !== undefined) {
    n.updatedAt = { toMillis: () => updatedAtMillis };
  }
  return n;
}

function attendance() {
  return { studentId: "std-123", type: "time_in", logDay: 20000 };
}

// 1. Missing notification -> true
assert(needsEmail({ attendance: attendance(), notification: undefined, nowMillis }) === true, "Missing notification (undefined) -> true");
assert(needsEmail({ attendance: attendance(), notification: null, nowMillis }) === true, "Missing notification (null) -> true");

// 2. Sent status -> false
assert(needsEmail({ attendance: attendance(), notification: notif("sent", 1, nowMillis - 60000), nowMillis }) === false, "Status 'sent' -> false");
assert(needsEmail({ attendance: attendance(), notification: notif("sent", 0, nowMillis - 150000), nowMillis }) === false, "Status 'sent' even if stale -> false");

// 3. Skipped status -> false
assert(needsEmail({ attendance: attendance(), notification: notif("skipped", 1, nowMillis - 60000), nowMillis }) === false, "Status 'skipped' -> false");

// 4. Failed with attempts < 3 -> true
assert(needsEmail({ attendance: attendance(), notification: notif("failed", 0, nowMillis - 60000), nowMillis }) === true, "Status 'failed' attempts=0 -> true");
assert(needsEmail({ attendance: attendance(), notification: notif("failed", 1, nowMillis - 60000), nowMillis }) === true, "Status 'failed' attempts=1 -> true");
assert(needsEmail({ attendance: attendance(), notification: notif("failed", 2, nowMillis - 60000), nowMillis }) === true, "Status 'failed' attempts=2 -> true");

// 5. Failed with attempts >= 3 -> false
assert(needsEmail({ attendance: attendance(), notification: notif("failed", 3, nowMillis - 60000), nowMillis }) === false, "Status 'failed' attempts=3 -> false");
assert(needsEmail({ attendance: attendance(), notification: notif("failed", 4, nowMillis - 60000), nowMillis }) === false, "Status 'failed' attempts=4 -> false");

// 6. Sending fresh (<= 125000 ms) -> false
assert(needsEmail({ attendance: attendance(), notification: notif("sending", 1, nowMillis - 30000), nowMillis }) === false, "Status 'sending' 30s ago -> false");
assert(needsEmail({ attendance: attendance(), notification: notif("sending", 1, nowMillis - 125000), nowMillis }) === false, "Status 'sending' exactly 125000ms ago (boundary) -> false");

// 7. Sending stale (> 125000 ms) -> true
assert(needsEmail({ attendance: attendance(), notification: notif("sending", 1, nowMillis - 125001), nowMillis }) === true, "Status 'sending' 125001ms ago -> true");
assert(needsEmail({ attendance: attendance(), notification: notif("sending", 2, nowMillis - 300000), nowMillis }) === true, "Status 'sending' 5min ago attempts=2 -> true");

// 8. Sending stale but attempts >= 3 -> false
assert(needsEmail({ attendance: attendance(), notification: notif("sending", 3, nowMillis - 300000), nowMillis }) === false, "Status 'sending' stale but attempts=3 -> false");

// 9. Firestore Timestamp formats (seconds/nanoseconds and Date)
assert(needsEmail({ attendance: attendance(), notification: { status: "sending", attempts: 1, updatedAt: { seconds: Math.floor((nowMillis - 150000) / 1000), nanoseconds: 0 } }, nowMillis }) === true, "Timestamp with seconds/nanos stale -> true");
assert(needsEmail({ attendance: attendance(), notification: { status: "sending", attempts: 1, updatedAt: new Date(nowMillis - 150000) }, nowMillis }) === true, "Date instance stale -> true");
assert(needsEmail({ attendance: attendance(), notification: { status: "sending", attempts: 1, updatedAt: nowMillis - 150000 }, nowMillis }) === true, "Numeric millis stale -> true");

// 10. getNotificationAttendanceId uses the notification's attendanceId field.
assert(getNotificationAttendanceId({ attendanceId: "stu_time_in_20000", type: "arrival" }) === "stu_time_in_20000", "getNotificationAttendanceId returns attendanceId field");
assert(getNotificationAttendanceId({ type: "arrival" }) === null, "getNotificationAttendanceId returns null when attendanceId missing");
assert(getNotificationAttendanceId({ attendanceId: "" }) === null, "getNotificationAttendanceId returns null for empty attendanceId");
assert(getNotificationAttendanceId(null) === null, "getNotificationAttendanceId handles null");
assert(getNotificationAttendanceId(undefined) === null, "getNotificationAttendanceId handles undefined");
assert(getNotificationAttendanceId({ attendanceId: 123 }) === null, "getNotificationAttendanceId requires string attendanceId");

console.log(`\nEmail rules test results: Total: ${passCount + failCount} | PASS: ${passCount} | FAIL: ${failCount}`);
if (failCount > 0) process.exit(1);
