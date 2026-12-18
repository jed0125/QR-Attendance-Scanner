/**
 * School settings cache for staff pages (especially the scanner).
 *
 * - Hydrates synchronously from localStorage (last known settings).
 * - Refreshes settings/school in the background after auth, on online,
 *   on visibilitychange, and every 5 minutes.
 * - Scan handling reads getSchoolSettings() synchronously; it never waits on
 *   a network request.
 * - Fallback order: memory -> localStorage -> DEFAULT_SETTINGS.
 */

import { getFirestore, doc, getDoc } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import { DEFAULT_SETTINGS } from "./school-calendar.js";

const db = getFirestore(app);
const SETTINGS_CACHE_KEY = "schoolSettingsCache";
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

let currentSettings = null;
let refreshPromise = null;
let listenersAttached = false;
let intervalId = null;

function normalizeSettings(data) {
  const merged = { ...DEFAULT_SETTINGS, ...(data && typeof data === "object" ? data : {}) };
  if (typeof merged.earlyDepartureBefore !== "string") merged.earlyDepartureBefore = "";
  if (typeof merged.schoolName !== "string" || !merged.schoolName.trim()) {
    merged.schoolName = DEFAULT_SETTINGS.schoolName;
  }
  return merged;
}

function readLocalCache() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? normalizeSettings(parsed) : null;
  } catch {
    return null;
  }
}

function writeLocalCache(settings) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be unavailable/full; the in-memory cache still works.
  }
}

/**
 * Synchronous settings read used by scan handlers.
 * @returns {Object}
 */
export function getSchoolSettings() {
  if (currentSettings) return currentSettings;
  const cached = readLocalCache();
  if (cached) {
    currentSettings = cached;
    return currentSettings;
  }
  return normalizeSettings({});
}

/**
 * Force a refresh from Firestore, falling back silently to the cache/defaults.
 * @returns {Promise<Object>}
 */
export function refreshSchoolSettings() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const snap = await getDoc(doc(db, "settings", "school"));
      if (snap.exists()) {
        currentSettings = normalizeSettings(snap.data());
        writeLocalCache(currentSettings);
      }
    } catch (error) {
      console.warn("School settings refresh failed; using cached/default settings:", error);
    }
    return getSchoolSettings();
  })().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

/**
 * Hydrate cache, start a refresh, and attach refresh triggers once.
 * @returns {Promise<Object>}
 */
export function initSchoolSettings() {
  if (!currentSettings) {
    const cached = readLocalCache();
    if (cached) currentSettings = cached;
  }

  if (!listenersAttached && typeof window !== "undefined") {
    listenersAttached = true;
    window.addEventListener("online", () => {
      void refreshSchoolSettings();
    });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          void refreshSchoolSettings();
        }
      });
    }
    intervalId = window.setInterval(() => {
      void refreshSchoolSettings();
    }, REFRESH_INTERVAL_MS);
  }

  return refreshSchoolSettings();
}

/**
 * Stop the periodic refresh timer (used on pagehide/tests).
 */
export function stopSchoolSettings() {
  if (intervalId !== null && typeof window !== "undefined") {
    window.clearInterval(intervalId);
    intervalId = null;
  }
  listenersAttached = false;
}

// Exported for tests.
export function __resetSchoolSettingsCacheForTests() {
  currentSettings = null;
  refreshPromise = null;
}
