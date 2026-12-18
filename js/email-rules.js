/**
 * Pure module for email retry rules — no Firebase calls.
 * Determines whether an attendance record needs an email notification.
 *
 * @param {Object} params
 * @param {Object} [params.attendance] - Attendance document data
 * @param {Object|null|undefined} [params.notification] - Notification document data
 * @param {number} params.nowMillis - Current time in milliseconds
 * @returns {boolean} true when notification is missing, or status is 'failed' with attempts < 3,
 *                    or status is 'sending' and updatedAt is more than 125000 ms old;
 *                    false when 'sent' or 'skipped' or attempts >= 3.
 */
export function needsEmail({ attendance, notification, nowMillis }) {
  // If notification is missing, it needs an email
  if (!notification) return true;

  const status = notification.status;
  const attempts = typeof notification.attempts === "number" ? notification.attempts : 0;

  // Terminal states or max attempts reached
  if (status === "sent" || status === "skipped" || attempts >= 3) {
    return false;
  }

  // Failed with attempts < 3
  if (status === "failed") {
    return attempts < 3;
  }

  // Sending and updatedAt more than 125,000 ms old
  if (status === "sending") {
    const updatedAt = notification.updatedAt;
    let updatedMillis = 0;
    if (typeof updatedAt === "number") {
      updatedMillis = updatedAt;
    } else if (updatedAt instanceof Date) {
      updatedMillis = updatedAt.getTime();
    } else if (typeof updatedAt?.toMillis === "function") {
      updatedMillis = updatedAt.toMillis();
    } else if (typeof updatedAt?.seconds === "number") {
      updatedMillis = updatedAt.seconds * 1000 + (updatedAt.nanoseconds ? Math.floor(updatedAt.nanoseconds / 1000000) : 0);
    } else if (typeof updatedAt === "string") {
      updatedMillis = new Date(updatedAt).getTime();
    }
    return (nowMillis - updatedMillis) > 125000;
  }

  return false;
}

/**
 * Notification lookups must be keyed by the notification's attendanceId field,
 * because new notification doc IDs are {studentId}_{logDay}_{type} while email
 * requests are keyed by attendanceId.
 * @param {Object|null|undefined} notification
 * @returns {string|null}
 */
export function getNotificationAttendanceId(notification) {
  if (!notification || typeof notification !== "object") return null;
  return typeof notification.attendanceId === "string" && notification.attendanceId
    ? notification.attendanceId
    : null;
}
