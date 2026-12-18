/**
 * Email sweeper — retry pending email notifications.
 * Runs sweepToday() periodically and on page load / online events.
 * Shared in-memory Maps populated by onSnapshot listeners.
 */

import { needsEmail, getNotificationAttendanceId } from "./email-rules.js";
import { requestEmail, flushOutbox } from "./email.js";
import { todayLogDay } from "./school-calendar.js";
import { isNoClassLogDay } from "./notification-events.js";
import { getSchoolSettings } from "./school-settings.js";
import {
  getFirestore,
  collection,
  query,
  where,
  onSnapshot,
  Timestamp
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";

const db = getFirestore(app);

// Lock flag — never run two sweeps at once
let sweeping = false;
let quotaExceededToday = false;

// Status line element (e.g. on scanner.html and dashboard.html)
let statusLineElement = null;

/**
 * Set the status line element on a page.
 * @param {HTMLElement|null} el
 */
export function setStatusLineElement(el) {
  statusLineElement = el;
}

/**
 * Update the status line text.
 * @param {string} message
 */
function updateStatusLine(message) {
  if (statusLineElement) {
    statusLineElement.textContent = message;
  }
}

/**
 * Shared in-memory Maps. Populated by the onSnapshot listeners and read
 * by sweepToday() with zero new Firestore reads.
 * attendanceMap is keyed by attendance document ID (e.g., "studentId_time_in_logDay")
 * notificationsMap is keyed by attendance document ID (same key)
 * @type {Map<string, Object>}
 */
export const attendanceMap = new Map();
/**
 * @type {Map<string, Object>}
 */
export const notificationsMap = new Map();

// Secondary index: attendanceId -> notification data.
// Notification doc IDs are {studentId}_{logDay}_{type}; attendance/email keys
// remain {studentId}_{type}_{logDay}. All email lookups use the notification's
// attendanceId field so a new doc ID cannot trigger duplicate email requests.
const notificationsByAttendanceId = new Map();
const notificationAttendanceKeyByDocId = new Map();
const mapSubscribers = new Set();

function indexNotificationDoc(docId, data) {
  const previousKey = notificationAttendanceKeyByDocId.get(docId);
  if (previousKey && notificationsByAttendanceId.get(previousKey) === notificationsMap.get(docId)) {
    notificationsByAttendanceId.delete(previousKey);
  }

  notificationsMap.set(docId, data);
  const attendanceId = getNotificationAttendanceId(data);
  if (attendanceId) {
    notificationsByAttendanceId.set(attendanceId, data);
    notificationAttendanceKeyByDocId.set(docId, attendanceId);
  } else {
    notificationAttendanceKeyByDocId.delete(docId);
  }
}

function removeNotificationDoc(docId) {
  const previousData = notificationsMap.get(docId);
  const attendanceId = notificationAttendanceKeyByDocId.get(docId);
  if (attendanceId && notificationsByAttendanceId.get(attendanceId) === previousData) {
    notificationsByAttendanceId.delete(attendanceId);
  }
  notificationsMap.delete(docId);
  notificationAttendanceKeyByDocId.delete(docId);
}

/**
 * Get the notification for an attendance record regardless of notification
 * document ID (legacy ID == attendanceId or new deterministic event ID).
 * @param {string} attendanceId
 * @returns {Object|null}
 */
export function getNotificationByAttendanceId(attendanceId) {
  if (!attendanceId) return null;
  return notificationsByAttendanceId.get(attendanceId) || null;
}

/**
 * Subscribe to updates from the shared attendance and notification Maps.
 * @param {Function} callback
 * @returns {Function} Unsubscribe function
 */
export function subscribeToMaps(callback, onError) {
  const subscriber = { callback, onError };
  mapSubscribers.add(subscriber);
  notifyMapSubscriber(subscriber);
  return () => mapSubscribers.delete(subscriber);
}

function notifyMapSubscriber(subscriber) {
  try {
    subscriber.callback();
  } catch (error) {
    console.error("Shared email map subscriber failed:", error);
  }
}

function notifyMapSubscribers() {
  for (const subscriber of mapSubscribers) {
    notifyMapSubscriber(subscriber);
  }
}

function reportListenerError(error, source) {
  console.error(`Email sweeper ${source} listener error:`, error);
  for (const subscriber of mapSubscribers) {
    if (typeof subscriber.onError === "function") {
      try {
        subscriber.onError(error, source);
      } catch (subscriberError) {
        console.error("Shared email map subscriber error handler failed:", subscriberError);
      }
    }
  }
}

// Listener handles — null when not subscribed
let attendanceUnsubscribe = null;
let notificationsUnsubscribe = null;

// Current subscribed logDay and notifications start timestamp
let subscribedLogDay = null;
let attendanceReady = false;
let notificationsReady = false;

// Sweep interval ID
let sweepInterval = null;

// Visibility / hidden timer state
let hiddenTimer = null;
let hiddenSince = null;
let midnightTimeout = null;
let handleOnline = null;
let handleVisibilityChange = null;
let sweeperInitialized = false;
const HIDDEN_RESUBSCRIBE_MS = 10 * 60 * 1000;

/**
 * Build the Firestore query for today's attendance (logDay == today).
 * @param {number} logDay
 * @returns {import("firebase/firestore").Query}
 */
function buildAttendanceQuery(logDay) {
  return query(collection(db, "attendance"), where("logDay", "==", logDay));
}

/**
 * Build the Firestore query for notifications created at or after the
 * start of today (Manila).
 * @param {number} startMillis - UTC millis of today 00:00 Manila
 * @returns {import("firebase/firestore").Query}
 */
function buildNotificationsQuery(startMillis) {
  return query(
    collection(db, "notifications"),
    where("createdAt", ">=", Timestamp.fromMillis(startMillis))
  );
}

/**
 * Start the two onSnapshot listeners for the given logDay.
 * Safe to call multiple times — unsubscribes any existing listeners first.
 * @param {number} logDay
 */
export function startListeners(logDay) {
  stopListeners();

  const manilaOffsetMs = 8 * 3600 * 1000;
  const todayStartMs = logDay * 86400000 - manilaOffsetMs;

  subscribedLogDay = logDay;

  attendanceUnsubscribe = onSnapshot(
    buildAttendanceQuery(logDay),
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === "removed") {
          attendanceMap.delete(change.doc.id);
        } else {
          attendanceMap.set(change.doc.id, change.doc.data());
        }
      });
      attendanceReady = true;
      notifyMapSubscribers();
    },
    (error) => {
      attendanceReady = false;
      reportListenerError(error, "attendance");
    }
  );

  notificationsUnsubscribe = onSnapshot(
    buildNotificationsQuery(todayStartMs),
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === "removed") {
          removeNotificationDoc(change.doc.id);
        } else {
          indexNotificationDoc(change.doc.id, change.doc.data());
        }
      });
      notificationsReady = true;
      notifyMapSubscribers();
    },
    (error) => {
      notificationsReady = false;
      reportListenerError(error, "notifications");
    }
  );
}

/**
 * Unsubscribe both listeners and clear the in-memory Maps.
 */
export function stopListeners() {
  if (attendanceUnsubscribe) {
    attendanceUnsubscribe();
    attendanceUnsubscribe = null;
  }
  if (notificationsUnsubscribe) {
    notificationsUnsubscribe();
    notificationsUnsubscribe = null;
  }
  attendanceMap.clear();
  notificationsMap.clear();
  notificationsByAttendanceId.clear();
  notificationAttendanceKeyByDocId.clear();
  attendanceReady = false;
  notificationsReady = false;
  subscribedLogDay = null;
  notifyMapSubscribers();
}

function ensureCurrentDayListeners() {
  if (document.visibilityState !== "visible") {
    return;
  }
  const logDay = todayLogDay();
  if (logDay !== subscribedLogDay) {
    startListeners(logDay);
  }
}

/**
 * Sweep today's attendance records for notifications that still need emails.
 * Reads from the in-memory Maps only — zero new Firestore reads.
 * Processes at most 20 records per sweep, one at a time with a 1 second gap.
 */
export async function sweepToday() {
  if (sweeping) {
    return;
  }
  if (quotaExceededToday) {
    updateStatusLine("Daily email limit reached. Emails will resume tomorrow.");
    return;
  }
  if (!attendanceReady || !notificationsReady) {
    return;
  }

  sweeping = true;
  try {
    const nowMillis = Date.now();

    // Find records that need emails using needsEmail()
    const settings = getSchoolSettings();
    const recordsNeedingEmail = [];

    for (const [attendanceId, attendance] of attendanceMap) {
      // No-class days never create notifications.
      if (isNoClassLogDay({
        logDay: attendance.logDay,
        settings,
        nowMillis
      })) {
        continue;
      }
      const notif = getNotificationByAttendanceId(attendanceId);
      if (needsEmail({ attendance, notification: notif, nowMillis })) {
        recordsNeedingEmail.push(attendanceId);
      }
    }

    if (recordsNeedingEmail.length === 0) {
      updateStatusLine("Emails: all sent");
      return;
    }

    // Cap at 20 per sweep
    const toProcess = recordsNeedingEmail.slice(0, 20);
    updateStatusLine(`Emails: ${recordsNeedingEmail.length} waiting to send`);

    // Process one at a time with 1 second gap
    for (let i = 0; i < toProcess.length; i++) {
      const attendanceId = toProcess[i];
      const result = await requestEmail(attendanceId);

      if (result.quota || result.reason === "daily limit reached") {
        quotaExceededToday = true;
        updateStatusLine("Daily email limit reached. Emails will resume tomorrow.");
        return;
      }

      const remaining = recordsNeedingEmail.length - (i + 1);
      if (remaining > 0) {
        updateStatusLine(`Emails: ${remaining} waiting to send`);
      } else {
        updateStatusLine("Emails: all sent");
      }

      if (i < toProcess.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  } catch (error) {
    console.error("Email sweep failed:", error);
  } finally {
    sweeping = false;
  }
}

/**
 * Run flushOutbox then sweepToday.
 */
export async function runEmailMaintenance() {
  if (quotaExceededToday) {
    updateStatusLine("Daily email limit reached. Emails will resume tomorrow.");
    return;
  }
  await flushOutbox();
  await sweepToday();
}

/**
 * Initialize sweeper lifecycle on a page (scanner.html or dashboard.html):
 * - Runs flushOutbox() then sweepToday() on load
 * - Runs on online event
 * - Runs when page becomes visible
 * - Runs every 2 minutes while visible
 * - Unsubscribes listeners after being hidden > 10 min, resubscribes when visible
 * @param {HTMLElement|null} statusEl
 */
export function initEmailSweeper(statusEl) {
  if (sweeperInitialized) {
    stopEmailSweeper();
  }
  sweeperInitialized = true;

  if (statusEl) {
    setStatusLineElement(statusEl);
  }

  // Subscribe to the current day (handles day change / hidden > 10 min)
  startListeners(todayLogDay());

  // Initial maintenance run
  runEmailMaintenance();

  // On online event
  handleOnline = () => {
    ensureCurrentDayListeners();
    runEmailMaintenance();
  };
  window.addEventListener("online", handleOnline);

  // When page becomes visible / hidden
  handleVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      if (hiddenTimer !== null) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      hiddenSince = null;
      ensureCurrentDayListeners();
      runEmailMaintenance();
    } else {
      if (hiddenSince === null) {
        hiddenSince = Date.now();
      }
      if (hiddenTimer !== null) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      const hiddenDuration = Date.now() - hiddenSince;
      hiddenTimer = setTimeout(() => {
        hiddenTimer = null;
        stopListeners();
        hiddenSince = null;
      }, Math.max(0, HIDDEN_RESUBSCRIBE_MS - hiddenDuration));
    }
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);
  if (document.visibilityState !== "visible") {
    hiddenSince = Date.now();
    hiddenTimer = setTimeout(() => {
      hiddenTimer = null;
      stopListeners();
      hiddenSince = null;
    }, HIDDEN_RESUBSCRIBE_MS);
  }

  // Every 2 minutes while visible
  sweepInterval = setInterval(() => {
    if (document.visibilityState === "visible") {
      ensureCurrentDayListeners();
      runEmailMaintenance();
    }
  }, 2 * 60 * 1000);

  // Check precisely at the next Manila midnight; the interval is a fallback
  // for browsers that throttle timers while the page is backgrounded.
  const scheduleDayChangeCheck = () => {
    const nextDayStart = (todayLogDay() + 1) * 86400000 - 8 * 3600000;
    midnightTimeout = setTimeout(() => {
      midnightTimeout = null;
      if (!sweeperInitialized) return;
      ensureCurrentDayListeners();
      scheduleDayChangeCheck();
    }, Math.max(0, nextDayStart - Date.now()) + 50);
  };
  scheduleDayChangeCheck();
}

/**
 * Tear down the sweeper lifecycle.
 */
export function stopEmailSweeper() {
  if (sweepInterval !== null) {
    clearInterval(sweepInterval);
    sweepInterval = null;
  }
  if (hiddenTimer !== null) {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }
  if (midnightTimeout !== null) {
    clearTimeout(midnightTimeout);
    midnightTimeout = null;
  }
  if (handleOnline) {
    window.removeEventListener("online", handleOnline);
    handleOnline = null;
  }
  if (handleVisibilityChange) {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    handleVisibilityChange = null;
  }
  hiddenSince = null;
  sweeperInitialized = false;
  stopListeners();
  statusLineElement = null;
}
