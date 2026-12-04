import { getAuth } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { app } from "./firebase-config.js";
import { APPS_SCRIPT_URL } from "./firebase-config.js";

const auth = getAuth(app);

// Email outbox in localStorage
const EMAIL_OUTBOX_KEY = "emailOutbox";
const MAX_OUTBOX = 200;

/**
 * Add attendanceId to localStorage outbox (max 200, de-duplicated).
 * @param {string} attendanceId
 */
export function addToOutbox(attendanceId) {
  if (!attendanceId) return false;
  try {
    const raw = localStorage.getItem(EMAIL_OUTBOX_KEY);
    let arr = [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
    if (!arr.includes(attendanceId)) {
      arr.push(attendanceId);
      if (arr.length > MAX_OUTBOX) {
        arr = arr.slice(arr.length - MAX_OUTBOX);
      }
      localStorage.setItem(EMAIL_OUTBOX_KEY, JSON.stringify(arr));
    }
    return true;
  } catch (e) {
    console.warn("Email outbox write error:", e);
    return false;
  }
}

/**
 * Remove attendanceId from localStorage outbox.
 * @param {string} attendanceId
 */
export function removeFromOutbox(attendanceId) {
  if (!attendanceId) return;
  try {
    const raw = localStorage.getItem(EMAIL_OUTBOX_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const filtered = parsed.filter((id) => id !== attendanceId);
      localStorage.setItem(EMAIL_OUTBOX_KEY, JSON.stringify(filtered));
    }
  } catch (e) {
    console.warn("Email outbox remove error:", e);
  }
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
 */
async function sendOnce(idToken, attendanceId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify({ idToken, attendanceId }),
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

/**
 * Request email notification via Apps Script web app.
 * Up to 3 attempts with 1s and 3s backoff on network errors or non-JSON responses.
 * @param {string} attendanceId
 * @param {Object} [options]
 * @param {boolean} [options.skipOutbox]
 * @returns {Promise<{ok: boolean, status?: string, queued?: boolean, persisted?: boolean, reason?: string, quota?: boolean}>}
 */
export async function requestEmail(attendanceId, options = {}) {
  const user = auth.currentUser;
  if (!user) {
    console.warn("Email request skipped: no authenticated user.");
    const persisted = !options.skipOutbox && addToOutbox(attendanceId);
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

      const data = await sendOnce(idToken, attendanceId);

      // Daily quota reached check
      if (data && (data.error === "quota" || data.reason === "daily limit reached")) {
        const persisted = !options.skipOutbox && addToOutbox(attendanceId);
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
  const persisted = addToOutbox(attendanceId);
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
    const raw = localStorage.getItem(EMAIL_OUTBOX_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length === 0) return;

    const queue = [...arr];
    for (const attendanceId of queue) {
      const result = await requestEmail(attendanceId, { skipOutbox: true });
      if (result.ok) {
        removeFromOutbox(attendanceId);
      } else if (result.quota || result.reason === "daily limit reached") {
        // Daily limit reached: stop and keep remaining
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } catch (e) {
    console.warn("Email outbox flush error:", e);
  }
}
