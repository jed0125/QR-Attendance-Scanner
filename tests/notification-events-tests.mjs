// tests/notification-events-tests.mjs
// Pure unit tests for js/notification-events.js (Task A).
// Run: node tests/notification-events-tests.mjs

import {
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_LABELS,
  DEFAULT_PARENT_PREFS,
  normalizeParentPrefs,
  isEmailEnabledForEvent,
  buildNotificationId,
  getEarlyDepartureMinutes,
  deriveEventTypeForAttendance,
  deriveNotificationEvent,
  isNoClassLogDay,
  deriveScanNotification,
  getParentTodayDisplay
} from "../js/notification-events.js";
import {
  DEFAULT_SETTINGS,
  DAY_MS,
  MANILA_OFFSET_MS,
  dayToDateString
} from "../js/school-calendar.js";

let pass = 0;
let fail = 0;
const failures = [];

function check(cond, label, detail = "") {
  if (cond) {
    pass++;
    console.log(`PASS: ${label}`);
  } else {
    fail++;
    const msg = `FAIL: ${label}${detail ? " - " + detail : ""}`;
    failures.push(msg);
    console.error(msg);
  }
}

function manilaMillis(logDay, hour, minute) {
  return logDay * DAY_MS - MANILA_OFFSET_MS + hour * 3600000 + minute * 60000;
}

const LOG_DAY = 20000; // 2024-10-04, Friday
const SATURDAY = 20001; // 2024-10-05
check(dayToDateString(LOG_DAY) === "2024-10-04", "fixture logDay is 2024-10-04");
check(dayToDateString(SATURDAY) === "2024-10-05", "fixture Saturday is 2024-10-05");

const BASE_SETTINGS = {
  ...DEFAULT_SETTINGS,
  schoolYearStart: "2024-01-01",
  schoolYearEnd: "2024-12-31",
  schoolDays: [1, 2, 3, 4, 5],
  holidays: [],
  lateAfter: "08:00",
  absentAfter: "10:00",
  earlyDepartureBefore: ""
};

// --- Event types & labels ---
check(
  JSON.stringify(NOTIFICATION_TYPES) === JSON.stringify(["arrival", "departure", "late", "absent", "earlyDeparture"]),
  "shared helper defines exactly the five event types"
);
for (const type of NOTIFICATION_TYPES) {
  check(typeof NOTIFICATION_TYPE_LABELS[type] === "string" && NOTIFICATION_TYPE_LABELS[type].length > 0, `label exists for ${type}`);
}

// --- Parent prefs ---
check(
  Object.values(DEFAULT_PARENT_PREFS).every((v) => v === true),
  "DEFAULT_PARENT_PREFS has all seven boolean prefs true"
);
check(
  Object.keys(DEFAULT_PARENT_PREFS).sort().join(",") ===
    "absent,arrival,departure,earlyDeparture,email,late,push",
  "DEFAULT_PARENT_PREFS has exactly the expected keys"
);
const normalized = normalizeParentPrefs({ email: false, arrival: "nope", late: false });
check(normalized.email === false && normalized.late === false && normalized.arrival === true, "normalizeParentPrefs keeps booleans, ignores non-booleans, defaults missing");
check(normalized.push === true && normalized.departure === true && normalized.absent === true && normalized.earlyDeparture === true, "normalizeParentPrefs fills missing keys with true");
check(normalizeParentPrefs(null).email === true, "normalizeParentPrefs handles null");

check(isEmailEnabledForEvent(DEFAULT_PARENT_PREFS, "arrival") === true, "email enabled by default for arrival");
check(isEmailEnabledForEvent({ ...DEFAULT_PARENT_PREFS, email: false }, "arrival") === false, "email channel off disables email");
check(isEmailEnabledForEvent({ ...DEFAULT_PARENT_PREFS, arrival: false }, "arrival") === false, "event off disables email for that event");
check(isEmailEnabledForEvent({ ...DEFAULT_PARENT_PREFS, arrival: false }, "late") === true, "event off does not disable other events");
check(isEmailEnabledForEvent(DEFAULT_PARENT_PREFS, "unknown") === false, "unknown event type disables email");
check(isEmailEnabledForEvent(null, "departure") === true, "missing prefs falls back to defaults (enabled)");

// --- Deterministic notification ID ---
check(buildNotificationId("stu-1", 20000, "arrival") === "stu-1_20000_arrival", "deterministic ID format {studentId}_{logDay}_{type}");

// --- Early departure cutoff ---
check(getEarlyDepartureMinutes(BASE_SETTINGS) === null, "blank earlyDepartureBefore disables early-departure");
check(getEarlyDepartureMinutes({ ...BASE_SETTINGS, earlyDepartureBefore: "15:00" }) === 900, "valid earlyDepartureBefore parsed to minutes");
check(getEarlyDepartureMinutes({ ...BASE_SETTINGS, earlyDepartureBefore: "bad" }) === null, "invalid earlyDepartureBefore treated as disabled");
check(DEFAULT_SETTINGS.earlyDepartureBefore === "", "DEFAULT_SETTINGS.earlyDepartureBefore is blank, not 15:00 placeholder");

// --- Event type derivation ---
const at = (h, m, day = LOG_DAY) => manilaMillis(day, h, m);
check(deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: at(7, 59), settings: BASE_SETTINGS }) === "arrival", "07:59 time_in -> arrival");
check(deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: at(8, 0), settings: BASE_SETTINGS }) === "arrival", "exactly lateAfter -> arrival (not late)");
check(deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: at(8, 1), settings: BASE_SETTINGS }) === "late", "08:01 time_in -> late");
check(
  deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: at(8, 31), settings: { ...BASE_SETTINGS, lateAfter: "08:30" } }) === "late",
  "late uses configured lateAfter"
);
check(
  deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: at(8, 30), settings: { ...BASE_SETTINGS, lateAfter: "08:30" } }) === "arrival",
  "exactly configured lateAfter -> arrival"
);
check(deriveEventTypeForAttendance({ attendanceType: "time_out", createdAtMillis: at(14, 0), settings: { ...BASE_SETTINGS, earlyDepartureBefore: "15:00" } }) === "earlyDeparture", "time_out before earlyDepartureBefore -> earlyDeparture");
check(deriveEventTypeForAttendance({ attendanceType: "time_out", createdAtMillis: at(15, 0), settings: { ...BASE_SETTINGS, earlyDepartureBefore: "15:00" } }) === "departure", "time_out exactly at earlyDepartureBefore -> departure");
check(deriveEventTypeForAttendance({ attendanceType: "time_out", createdAtMillis: at(14, 0), settings: BASE_SETTINGS }) === "departure", "time_out with blank earlyDepartureBefore -> departure");
check(deriveEventTypeForAttendance({ attendanceType: "time_out", createdAtMillis: at(16, 0), settings: { ...BASE_SETTINGS, earlyDepartureBefore: "15:00" } }) === "departure", "time_out after cutoff -> departure");
check(deriveEventTypeForAttendance({ attendanceType: "time_in", createdAtMillis: NaN, settings: BASE_SETTINGS }) === null, "invalid timestamp -> null");
check(deriveEventTypeForAttendance({ attendanceType: "other", createdAtMillis: at(7, 0), settings: BASE_SETTINGS }) === null, "unknown attendance type -> null");

// --- deriveNotificationEvent from attendance docs ---
const timeInDoc = {
  studentId: "stu-1",
  type: "time_in",
  logDay: LOG_DAY,
  guardianEmail: "parent@example.com",
  createdAt: new Date(at(8, 15))
};
const derived = deriveNotificationEvent({ attendance: timeInDoc, settings: BASE_SETTINGS });
check(derived && derived.type === "late" && derived.notificationId === "stu-1_20000_late", "deriveNotificationEvent late uses Date createdAt");
const derivedSeconds = deriveNotificationEvent({
  attendance: { ...timeInDoc, createdAt: { seconds: Math.floor(at(7, 30) / 1000), nanoseconds: 0 } },
  settings: BASE_SETTINGS
});
check(derivedSeconds && derivedSeconds.type === "arrival" && derivedSeconds.notificationId === "stu-1_20000_arrival", "deriveNotificationEvent handles Firestore-style timestamp");
check(deriveNotificationEvent({ attendance: { studentId: "stu-1", type: "time_in", logDay: LOG_DAY, createdAt: at(7, 0) }, settings: BASE_SETTINGS }) !== null, "deriveNotificationEvent works without guardianEmail");
check(deriveNotificationEvent({ attendance: null, settings: BASE_SETTINGS }) === null, "deriveNotificationEvent null attendance -> null");
check(deriveNotificationEvent({ attendance: { ...timeInDoc, logDay: "20000" }, settings: BASE_SETTINGS }) === null, "non-integer logDay -> null");

// --- No-class determination (uses getDayStatus semantics) ---
const NOON = at(12, 0, LOG_DAY);
const satNoon = at(12, 0, SATURDAY);

check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: NOON }) === false,
  "Friday school day with approval is not no-class"
);
check(
  isNoClassLogDay({ logDay: SATURDAY, settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: at(12, 0, SATURDAY) }) === true,
  "Saturday is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: { ...BASE_SETTINGS, holidays: ["2024-10-04"] }, approvedLogDay: 0, nowMillis: NOON }) === true,
  "holiday is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: LOG_DAY + 1, nowMillis: NOON }) === true,
  "day before approval is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: LOG_DAY, nowMillis: NOON }) === false,
  "approval day itself is class day"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: 0, withdrawnLogDay: LOG_DAY - 1, nowMillis: NOON }) === true,
  "day after withdrawal is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: 0, withdrawnLogDay: LOG_DAY, nowMillis: NOON }) === false,
  "withdrawal day itself is class day"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: at(12, 0, LOG_DAY - 1) }) === true,
  "future day is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: { ...BASE_SETTINGS, schoolYearStart: "2025-01-01", schoolYearEnd: "2025-12-31" }, approvedLogDay: 0, nowMillis: NOON }) === true,
  "day outside school year is no-class"
);
check(
  isNoClassLogDay({ logDay: LOG_DAY, settings: { ...BASE_SETTINGS, schoolDays: [1, 2, 3, 4] }, approvedLogDay: 0, nowMillis: NOON }) === true,
  "day not in configured schoolDays is no-class"
);

// --- deriveScanNotification ---
check(
  deriveScanNotification({
    studentId: "stu-1", attendanceType: "time_in", logDay: SATURDAY, createdAtMillis: at(8, 15, SATURDAY),
    settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: at(12, 0, SATURDAY)
  }) === null,
  "scan on weekend derives no notification"
);
check(
  deriveScanNotification({
    studentId: "stu-1", attendanceType: "time_in", logDay: LOG_DAY, createdAtMillis: at(8, 15),
    settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: NOON
  })?.notificationId === "stu-1_20000_late",
  "late scan derives deterministic late notification"
);
check(
  deriveScanNotification({
    studentId: "stu-1", attendanceType: "time_out", logDay: LOG_DAY, createdAtMillis: at(14, 0),
    settings: { ...BASE_SETTINGS, earlyDepartureBefore: "15:00" }, approvedLogDay: 0, nowMillis: NOON
  })?.type === "earlyDeparture",
  "scan derives earlyDeparture when enabled"
);
check(
  deriveScanNotification({
    studentId: "stu-1", attendanceType: "time_out", logDay: LOG_DAY, createdAtMillis: at(14, 0),
    settings: BASE_SETTINGS, approvedLogDay: 0, nowMillis: NOON
  })?.type === "departure",
  "scan derives departure when earlyDepartureBefore is blank"
);

// --- Parent today display ---
check(getParentTodayDisplay({ status: "not_yet_in" }).text === "Not yet in", "parent today: not_yet_in -> Not yet in");
check(getParentTodayDisplay({ status: "present" }).text === "In school", "parent today: present -> In school");
check(getParentTodayDisplay({ status: "present", hasTimeOut: true }).text === "Left", "parent today: present + time_out -> Left");
check(getParentTodayDisplay({ status: "late", hasTimeOut: false }).text === "Late", "parent today: late -> Late");
check(getParentTodayDisplay({ status: "late", hasTimeOut: true }).text === "Left", "parent today: late + time_out -> Left");
check(getParentTodayDisplay({ status: "absent" }).text === "Absent", "parent today: absent -> Absent");
check(getParentTodayDisplay({ status: "no_class" }).text === "No class today", "parent today: no_class -> No class today");

console.log(`\nNotification events test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
if (failures.length > 0) {
  console.error("Failures:");
  failures.forEach((f) => console.error(f));
}
process.exit(fail > 0 ? 1 : 0);
