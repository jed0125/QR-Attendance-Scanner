import { getAuth } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { app } from "./firebase-config.js";
import { APPS_SCRIPT_URL } from "./firebase-config.js";

const auth = getAuth(app);

// Email outbox in localStorage. Base key stays an array of queue keys
// (legacy entries are attendanceId strings). Optional sidecar metadata extends
// the keying without replacing the existing array format.
const EMAIL_OUTBOX_KEY = "emailOutbox";
const EMAIL_OUTBOX_META_KEY = "emailOutboxMeta";
const MAX_OUTBOX = 200;

const META_FIELDS = ["notificationId", "eventType", "studentId", "logDay"];

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== "object") return null;
  const clean = {};
  for (const field of META_FIELDS) {
    if (meta[field] !== undefined && meta[field] !== null && meta[field] !== "") {
      clean[field] = meta[field];
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

function readOutbox() {
  try {
    const raw = localStorage.getItem(EMAIL_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOutbox(arr) {
  localStorage.setItem(EMAIL_OUTBOX_KEY, JSON.stringify(arr));
}

function readOutboxMeta() {
  try {
    const raw = localStorage.getItem(EMAIL_OUTBOX_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeOutboxMeta(map) {
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      localStorage.removeItem(EMAIL_OUTBOX_META_KEY);
    } else {
      localStorage.setItem(EMAIL_OUTBOX_META_KEY, JSON.stringify(map));
    }
  } catch (e) {
    console.warn("Email outbox metadata write error:", e);
  }
}

/**
 * Add attendanceId (queue key) to localStorage outbox (max 200, de-duplicated).
 * @param {string} attendanceId
 * @param {Object} [metadata] - optional { notificationId, eventType, studentId, logDay }
 */
export function addToOutbox(attendanceId, metadata) {
  if (!attendanceId) return false;
  try {
    let arr = readOutbox();
    if (!arr.includes(attendanceId)) {
      arr.push(attendanceId);
      if (arr.length > MAX_OUTBOX) {
        const removed = arr.slice(0, arr.length - MAX_OUTBOX);
        arr = arr.slice(arr.length - MAX_OUTBOX);
        const metaMap = readOutboxMeta();
        removed.forEach((key) => delete metaMap[key]);
        writeOutboxMeta(metaMap);
      }
      writeOutbox(arr);
    }
    const cleanMeta = sanitizeMeta(metadata);
    if (cleanMeta) {
      const metaMap = readOutboxMeta();
      metaMap[attendanceId] = cleanMeta;
      // Keep metadata bounded to keys still in the outbox.
      const active = new Set(arr);
      for (const key of Object.keys(metaMap)) {
        if (!active.has(key)) delete metaMap[key];
      }
      writeOutboxMeta(metaMap);
    }
    return true;
  } catch (e) {
    console.warn("Email outbox write error:", e);
    return false;
  }
}

/**
 * Remove attendanceId (and its metadata) from localStorage outbox.
 * @param {string} attendanceId
 */
export function removeFromOutbox(attendanceId) {
  if (!attendanceId) return;
  try {
    const arr = readOutbox();
    const filtered = arr.filter((id) => id !== attendanceId);
    writeOutbox(filtered);
    const metaMap = readOutboxMeta();
    if (Object.prototype.hasOwnProperty.call(metaMap, attendanceId)) {
      delete metaMap[attendanceId];
      writeOutboxMeta(metaMap);
    }
  } catch (e) {
    console.warn("Email outbox remove error:", e);
  }
}

/**
 * Read metadata stored for a queue key (used by flushOutbox/reload retries).
 * @param {string} attendanceId
 * @returns {Object|null}
 */
export function getOutboxMetadata(attendanceId) {
  if (!attendanceId) return null;
  const metaMap = readOutboxMeta();
  return sanitizeMeta(metaMap[attendanceId]);
}

/**
 * Obtain a fresh ID token (forced refresh if older than 50 minutes).
 */
async function getFreshIdToken() {
  const user = auth.currentUser;
  if (!user) return null;

  let forceRefresh = false;
  try {
    const tokenResult = await user.getIdTokenResult();
    const issuedTime = new Date(tokenResult.issuedAtTime).getTime();
    if (Date.now() - issuedTime > 50 * 60 * 1000) {
      forceRefresh = true;
    }
  } catch {
    // If reading token result fails, let default getIdToken handle it
  }

  return await user.getIdToken(forceRefresh);
}

/**
 * Send a single POST request to APPS_SCRIPT_URL with a 15-second timeout.
 * @param {string} idToken
 * @param {string} attendanceId
 * @param {Object|null} metadata
 */
async function sendOnce(idToken, attendanceId, metadata) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const body = { idToken, attendanceId };
    const cleanMeta = sanitizeMeta(metadata);
    if (cleanMeta) Object.assign(body, cleanMeta);

    const response = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(body),
      redirect: "follow",
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Apps Script HTTP error: ${response.status}`);
    }

    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("Invalid non-JSON response from Apps Script");
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

function extractMetadata(options) {
  if (!options || typeof options !== "object") return null;
  return sanitizeMeta({
    notificationId: options.notificationId,
    eventType: options.eventType,
    studentId: options.studentId,
    logDay: options.logDay
  });
}

/**
 * Request email notification via Apps Script web app.
 * Up to 3 attempts with 1s and 3s backoff on network errors or non-JSON responses.
 * @param {string} attendanceId
 * @param {Object} [options]
 * @param {boolean} [options.skipOutbox]
 * @param {string} [options.notificationId]
 * @param {string} [options.eventType]
 * @param {string} [options.studentId]
 * @param {number} [options.logDay]
 * @returns {Promise<{ok: boolean, status?: string, queued?: boolean, persisted?: boolean, reason?: string, quota?: boolean}>}
 */
export async function requestEmail(attendanceId, options = {}) {
  const metadata = extractMetadata(options) || getOutboxMetadata(attendanceId);
  const user = auth.currentUser;
  if (!user) {
    console.warn("Email request skipped: no authenticated user.");
    const persisted = !options.skipOutbox && addToOutbox(attendanceId, metadata);
    return persisted
      ? { ok: false, queued: true, persisted: true, reason: "No authenticated user" }
      : { ok: false, queued: false, persisted: false, reason: "No authenticated user" };
  }

  const backoffs = [1000, 3000];
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) throw new Error("Could not obtain ID token");

      const data = await sendOnce(idToken, attendanceId, metadata);

      // Daily quota reached check
      if (data && (data.error === "quota" || data.reason === "daily limit reached")) {
        const persisted = !options.skipOutbox && addToOutbox(attendanceId, metadata);
        return persisted
          ? { ok: false, queued: true, persisted: true, reason: "daily limit reached", quota: true }
          : { ok: false, queued: false, persisted: false, reason: "daily limit reached", quota: true };
      }

      if (data && data.ok) {
        // Treat 'sent', 'already', 'skipped' as success
        removeFromOutbox(attendanceId);
        return { ok: true, status: data.status || "sent", remainingQuota: data.remainingQuota };
      }

      lastError = data?.error || data?.reason || "Server error";
      // A client-side validation mismatch is permanent; do not retry/queue it.
      if (data && (data.code === "event_mismatch" || data.code === "invalid_event")) {
        return { ok: false, queued: false, persisted: false, reason: lastError, invalid: true };
      }
    } catch (err) {
      lastError = err?.message || "Network error";
    }

    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, backoffs[attempt - 1]));
    }
  }

  // All attempts failed: save to localStorage outbox
  if (options.skipOutbox) {
    return { ok: false, queued: false, persisted: false, reason: lastError || "Failed after 3 attempts" };
  }
  const persisted = addToOutbox(attendanceId, metadata);
  return persisted
    ? { ok: false, queued: true, persisted: true, reason: lastError || "Failed after 3 attempts" }
    : { ok: false, queued: false, persisted: false, reason: lastError || "Failed after 3 attempts" };
}

/**
 * Flush the outbox: send queued ids one at a time with 1 second gap,
 * remove each on success, stop and keep the rest on the first quota error.
 */
export async function flushOutbox() {
  try {
    const arr = readOutbox();
    if (arr.length === 0) return;

    const queue = [...arr];
    for (const attendanceId of queue) {
      const metadata = getOutboxMetadata(attendanceId);
      const result = await requestEmail(attendanceId, { skipOutbox: true, ...(metadata || {}) });
      if (result.ok) {
        removeFromOutbox(attendanceId);
      } else if (result.quota || result.reason === "daily limit reached") {
        // Daily limit reached: stop and keep remaining
        break;
      } else if (result.invalid) {
        // Permanent mismatch: drop so it cannot poison every flush.
        removeFromOutbox(attendanceId);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (e) {
    console.warn("Email outbox flush error:", e);
  }
}
