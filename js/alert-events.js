/**
 * Pure notification event helpers (no Firebase dependencies).
 *
 * Notification event types:
 *   arrival, departure, late, absent, earlyDeparture
 *
 * Scan events:
 *   time_in  -> arrival (<= lateAfter) or late (> lateAfter)
 *   time_out -> earlyDeparture (< earlyDepartureBefore, when set) or departure
 *
 * `absent` is defined here for Task C's scheduled trigger. Task A does not emit
 * absent events.
 */

import {
  DEFAULT_SETTINGS,
  getDayStatus,
  manilaMinutes,
  parseTimeToMinutes
} from "./school-calendar.js";

export const NOTIFICATION_TYPES = Object.freeze([
  "arrival",
  "departure",
  "late",
  "absent",
  "earlyDeparture"
]);

export const NOTIFICATION_TYPE_LABELS = Object.freeze({
  arrival: "Arrival",
  departure: "Departure",
  late: "Late arrival",
  absent: "Absent",
  earlyDeparture: "Early departure"
});

export const DEFAULT_PARENT_PREFS = Object.freeze({
  email: true,
  push: true,
  arrival: true,
  departure: true,
  late: true,
  absent: true,
  earlyDeparture: true
});

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Return a complete prefs object with boolean values, falling back to defaults.
 * @param {Object|null|undefined} prefs
 * @returns {{email:boolean,push:boolean,arrival:boolean,departure:boolean,late:boolean,absent:boolean,earlyDeparture:boolean}}
 */
export function normalizeParentPrefs(prefs) {
  const result = { ...DEFAULT_PARENT_PREFS };
  if (!prefs || typeof prefs !== "object") return result;
  for (const key of Object.keys(result)) {
    if (typeof prefs[key] === "boolean") result[key] = prefs[key];
  }
  return result;
}

/**
 * Whether email should be attempted for this event type.
 * @param {Object|null|undefined} prefs
 * @param {string} type
 * @returns {boolean}
 */
export function isEmailEnabledForEvent(prefs, type) {
  if (!NOTIFICATION_TYPES.includes(type)) return false;
  const normalized = normalizeParentPrefs(prefs);
  return normalized.email === true && normalized[type] === true;
}

/**
 * Deterministic notification document ID: {studentId}_{logDay}_{type}.
 * @param {string} studentId
 * @param {number} logDay
 * @param {string} type
 * @returns {string}
 */
export function buildNotificationId(studentId, logDay, type) {
  return `${studentId}_${logDay}_${type}`;
}

function timestampToMillis(timestamp) {
  if (timestamp === null || timestamp === undefined) return null;
  if (typeof timestamp === "number") return timestamp;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp.toMillis === "function") return timestamp.toMillis();
  if (typeof timestamp.seconds === "number") {
    return timestamp.seconds * 1000 + (timestamp.nanoseconds ? Math.floor(timestamp.nanoseconds / 1000000) : 0);
  }
  if (typeof timestamp === "string") {
    const parsed = new Date(timestamp).getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parse earlyDepartureBefore only when it is a non-blank valid HH:MM value.
 * Blank means early-departure notifications are disabled.
 * @param {Object} settings
 * @returns {number|null} minutes since midnight, or null when disabled
 */
export function getEarlyDepartureMinutes(settings = DEFAULT_SETTINGS) {
  const raw = settings && typeof settings.earlyDepartureBefore === "string"
    ? settings.earlyDepartureBefore.trim()
    : "";
  if (!raw || !TIME_RE.test(raw)) return null;
  return parseTimeToMinutes(raw);
}

/**
 * Derive the event type from an attendance scan.
 * @param {Object} params
 * @param {"time_in"|"time_out"} params.attendanceType
 * @param {number} params.createdAtMillis
 * @param {Object} [params.settings]
 * @returns {"arrival"|"departure"|"late"|"earlyDeparture"|null}
 */
export function deriveEventTypeForAttendance({ attendanceType, createdAtMillis, settings = DEFAULT_SETTINGS }) {
  if (!Number.isFinite(createdAtMillis)) return null;
  const minutes = manilaMinutes(createdAtMillis);

  if (attendanceType === "time_in") {
    const lateAfterRaw = typeof settings?.lateAfter === "string" && TIME_RE.test(settings.lateAfter)
      ? settings.lateAfter
      : DEFAULT_SETTINGS.lateAfter;
    return minutes > parseTimeToMinutes(lateAfterRaw) ? "late" : "arrival";
  }

  if (attendanceType === "time_out") {
    const earlyMinutes = getEarlyDepartureMinutes(settings);
    if (earlyMinutes !== null && minutes < earlyMinutes) {
      return "earlyDeparture";
    }
    return "departure";
  }

  return null;
}

/**
 * Derive event type + deterministic notification ID from an attendance record.
 * @param {Object} params
 * @param {Object} params.attendance - attendance document data
 * @param {Object} [params.settings]
 * @returns {{type:string, notificationId:string}|null}
 */
export function deriveNotificationEvent({ attendance, settings = DEFAULT_SETTINGS }) {
  if (!attendance || typeof attendance !== "object") return null;
  const studentId = attendance.studentId;
  const attendanceType = attendance.type;
  const logDay = attendance.logDay;
  const createdAtMillis = timestampToMillis(attendance.createdAt);
  if (!studentId || !Number.isInteger(logDay)) return null;

  const type = deriveEventTypeForAttendance({
    attendanceType,
    createdAtMillis,
    settings
  });
  if (!type) return null;

  return {
    type,
    notificationId: buildNotificationId(studentId, logDay, type)
  };
}

/**
 * True when the day has no class according to the existing getDayStatus rules.
 * @param {Object} params
 * @returns {boolean}
 */
export function isNoClassLogDay({
  logDay,
  settings = DEFAULT_SETTINGS,
  approvedLogDay = 0,
  withdrawnLogDay = null,
  nowMillis = Date.now()
}) {
  const result = getDayStatus({
    logDay,
    settings,
    approvedLogDay,
    withdrawnLogDay,
    nowMillis
  });
  return result.status === "no_class";
}

/**
 * Full scan decision: returns null on no-class days (no notification should be
 * created), otherwise the event type and deterministic notification ID.
 * @param {Object} params
 * @returns {{type:string, notificationId:string}|null}
 */
export function deriveScanNotification({
  studentId,
  attendanceType,
  logDay,
  createdAtMillis,
  settings = DEFAULT_SETTINGS,
  approvedLogDay = 0,
  withdrawnLogDay = null,
  nowMillis = Date.now()
}) {
  if (!studentId || !Number.isInteger(logDay)) return null;
  if (isNoClassLogDay({ logDay, settings, approvedLogDay, withdrawnLogDay, nowMillis })) {
    return null;
  }
  const type = deriveEventTypeForAttendance({ attendanceType, createdAtMillis, settings });
  if (!type) return null;
  return { type, notificationId: buildNotificationId(studentId, logDay, type) };
}

/**
 * Parent-portal today status display.
 * @param {Object} params
 * @param {string} params.status - status from getDayStatus
 * @param {boolean} [params.hasTimeOut]
 * @returns {{text:string, className:string}}
 */
export function getParentTodayDisplay({ status, hasTimeOut = false }) {
  if (hasTimeOut && (status === "present" || status === "late")) {
    return { text: "Left", className: "status-chip--no-class" };
  }
  switch (status) {
    case "present":
      return { text: "In school", className: "status-chip--present" };
    case "late":
      return { text: "Late", className: "status-chip--late" };
    case "absent":
      return { text: "Absent", className: "status-chip--absent" };
    case "no_class":
      return { text: "No class today", className: "status-chip--no-class" };
    case "not_yet_in":
      return { text: "Not yet in", className: "status-chip--not-yet-in" };
    default:
      return { text: "—", className: "status-chip--unknown" };
  }
}

// Exported for tests and for mirrors that need the same conversion.
export const __private = { timestampToMillis, logDayToMillis: (logDay) => logDay * 86400000 };
