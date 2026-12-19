/**
 * Parent portal PWA + FCM push helpers.
 *
 * Uses the Firebase compat messaging SDK (loaded via <script> tags on
 * parent.html from the same 13.1.0 gstatic CDN as the rest of the site).
 * Firestore device documents live at parents/{uid}/devices/{sha256(token)}
 * with fields { token, createdAt, lastSeen, userAgent }.
 */

import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  collection,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { db, firebaseConfig } from "./firebase-config.js";
import { FCM_VAPID_KEY, isFcmVapidKeyConfigured, SCHOOL_NAME } from "./site-config.js";
import { DEFAULT_PARENT_PREFS, normalizeParentPrefs } from "./notification-events.js";

const SW_PATH = "/firebase-messaging-sw.js";
const SW_SCOPE = "/";
const COMPAT_APP_NAME = "push-compat";
const DEVICE_ID_STORAGE_PREFIX = "parentPortalPushDeviceId:";
const MAX_USER_AGENT_LENGTH = 512;

/** @returns {boolean} */
export function isStandalone() {
  if (typeof window === "undefined") return false;
  try {
    if (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) {
      return true;
    }
  } catch (error) {
    // Ignore matchMedia failures.
  }
  return Boolean(window.navigator && window.navigator.standalone === true);
}

function isIOSDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ may report a desktop Mac user agent.
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

function getIOSVersion() {
  if (typeof navigator === "undefined") return null;
  const match = (navigator.userAgent || "").match(/OS (\d+)[_.](\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

function isIOSVersionAtLeast(major, minor) {
  const version = getIOSVersion();
  if (!version) return true; // Unknown UA shape; do not block.
  if (version.major > major) return true;
  if (version.major < major) return false;
  return version.minor >= minor;
}

/**
 * Whether this browser/device can enable FCM web push right now.
 * @returns {{supported: boolean, code: string, message: string}}
 */
export function getPushCapability() {
  if (!isFcmVapidKeyConfigured()) {
    return {
      supported: false,
      code: "not_configured",
      message: "Push notifications are not configured yet (the VAPID key is missing). Please ask the school to finish setup."
    };
  }

  const ios = isIOSDevice();
  if (ios && !isStandalone()) {
    return {
      supported: false,
      code: "ios_install_required",
      message: "On iPhone and iPad, push notifications work only after adding this portal to your Home Screen. Tap Share → Add to Home Screen, open it from your Home Screen, then turn on push (requires iOS 16.4 or later)."
    };
  }
  if (ios && !isIOSVersionAtLeast(16, 4)) {
    return {
      supported: false,
      code: "ios_version_required",
      message: "Push notifications on iPhone and iPad require iOS 16.4 or later. Update iOS, open the portal from your Home Screen, then try again."
    };
  }

  const hasWindow = typeof window !== "undefined";
  const hasNotification = hasWindow && "Notification" in window;
  const hasServiceWorker = typeof navigator !== "undefined" && "serviceWorker" in navigator;
  const hasPushManager = hasWindow && "PushManager" in window;
  const hasFirebase = hasWindow
    && typeof window.firebase !== "undefined"
    && typeof window.firebase.messaging === "function";
  const secureContext = hasWindow && window.isSecureContext !== false;

  if (!hasNotification || !hasServiceWorker || !hasPushManager || !hasFirebase || !secureContext) {
    return {
      supported: false,
      code: "unsupported",
      message: "This browser does not support push notifications. Use Chrome on Android, or Safari on iPhone/iPad with iOS 16.4+ after adding the portal to your Home Screen."
    };
  }

  return { supported: true, code: "ok", message: "" };
}

/**
 * SHA-256 hex digest of a string (used as the device document ID).
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function rememberDeviceId(uid, deviceId) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DEVICE_ID_STORAGE_PREFIX + uid, deviceId);
    }
  } catch (error) {
    // Storage may be unavailable; deviceId can still be derived from the token.
  }
}

function readRememberedDeviceId(uid) {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(DEVICE_ID_STORAGE_PREFIX + uid) || null;
    }
  } catch (error) {
    // Ignore storage errors.
  }
  return null;
}

function forgetDeviceId(uid) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(DEVICE_ID_STORAGE_PREFIX + uid);
    }
  } catch (error) {
    // Ignore storage errors.
  }
}

function getErrorCode(error, fallback = "error") {
  return (error && (error.code || error.name)) || fallback;
}

/**
 * Ensure parents/{uid} exists before enabling push or saving preferences.
 * Rules require this parent document before device writes and include:
 *   - email == request.auth.token.email.lower()
 *   - prefs with every boolean key
 *   - createdAt/updatedAt == request.time (server timestamps)
 *
 * On older rules a get of a missing document is denied because the rule reads
 * resource.data on a null resource, so a permission-denied read falls through
 * to the create attempt instead of giving up.
 *
 * @param {{uid: string, email?: string}} params
 * @returns {Promise<{ok: boolean, created?: boolean, prefs?: Object, code?: string, message?: string}>}
 */
export async function ensureParentProfile({ uid, email } = {}) {
  if (!uid) {
    return { ok: false, code: "no_uid", message: "You must be signed in to set up your parent profile." };
  }
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalizedEmail) {
    return { ok: false, code: "no_email", message: "Your account is missing an email address." };
  }

  const parentRef = doc(db, "parents", uid);
  let readWasDenied = false;
  try {
    const snap = await getDoc(parentRef);
    if (snap.exists()) {
      return { ok: true, created: false, prefs: normalizeParentPrefs(snap.data().prefs) };
    }
  } catch (error) {
    const code = getErrorCode(error, "read_failed");
    if (code !== "permission-denied") {
      console.error(`Parent profile read failed (${code}):`, error);
      return {
        ok: false,
        code,
        message: "Could not load your parent profile. Please check your connection and try again."
      };
    }
    readWasDenied = true;
    console.warn("Parent profile read denied; attempting create:", error);
  }

  const initialPrefs = { ...DEFAULT_PARENT_PREFS };
  try {
    await setDoc(parentRef, {
      email: normalizedEmail,
      prefs: initialPrefs,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    return { ok: true, created: true, prefs: initialPrefs };
  } catch (error) {
    const code = getErrorCode(error, "create_failed");
    // A concurrent tab or an existing document (read denied) may have won the
    // race. Try reading it back so we return the stored preferences.
    if (readWasDenied || code === "permission-denied" || code === "already-exists") {
      try {
        const snap = await getDoc(parentRef);
        if (snap.exists()) {
          return { ok: true, created: false, prefs: normalizeParentPrefs(snap.data().prefs) };
        }
      } catch (readBackError) {
        // Fall through to the original error.
      }
    }
    console.error(`Parent profile create failed (${code}):`, error);
    return {
      ok: false,
      code,
      message: `Could not create your parent profile (${code}). Please sign out and sign in again, or contact the school.`
    };
  }
}

function getCompatMessaging() {
  if (typeof window === "undefined") return null;
  const fb = window.firebase;
  if (!fb || typeof fb.messaging !== "function") return null;
  try {
    let compatApp = (fb.apps || []).find((appItem) => appItem.name === COMPAT_APP_NAME);
    if (!compatApp) {
      compatApp = fb.initializeApp(firebaseConfig, COMPAT_APP_NAME);
    }
    return fb.messaging(compatApp);
  } catch (error) {
    console.warn("Compat messaging initialization failed:", error);
    return null;
  }
}

async function registerPushServiceWorker() {
  await navigator.serviceWorker.register(SW_PATH, { scope: SW_SCOPE });
  const ready = await navigator.serviceWorker.ready;
  return ready;
}

function describePushError(error) {
  const code = (error && error.code) || "";
  if (code === "messaging/permission-blocked" || code === "messaging/permission-default") {
    return "Notifications are blocked for this site. Open your browser's site settings, allow notifications, then try again.";
  }
  if (code === "messaging/unsupported-browser") {
    return "This browser does not support push notifications. On iPhone/iPad, add the portal to your Home Screen first and use iOS 16.4 or later.";
  }
  if (code === "messaging/failed-service-worker-registration") {
    return "The push service worker could not be registered. Check your connection and reload the portal, then try again.";
  }
  if (code === "messaging/invalid-vapid-key" || code === "messaging/token-subscribe-failed") {
    return "Push notifications could not be set up (invalid push configuration). Please ask the school to check the VAPID key.";
  }
  return "Unable to turn on push notifications right now. Please try again.";
}

/**
 * Enable push on this device: request permission (must be called from a click),
 * get the FCM token, and store parents/{uid}/devices/{sha256(token)}.
 * @param {{uid: string, email?: string, userAgent?: string}} params
 * @returns {Promise<{ok: boolean, deviceId?: string, token?: string, code?: string, message?: string}>}
 */
export async function enablePushDevice({ uid, email, userAgent } = {}) {
  if (!uid) return { ok: false, message: "You must be signed in to enable push notifications." };

  const capability = getPushCapability();
  if (!capability.supported) {
    return { ok: false, code: capability.code, message: capability.message };
  }

  // Ask for notification permission only here, after the user clicked the toggle.
  let permission;
  try {
    permission = await Notification.requestPermission();
  } catch (error) {
    return { ok: false, code: "permission_error", message: "Could not request notification permission. Please try again." };
  }
  if (permission !== "granted") {
    return {
      ok: false,
      code: "permission_denied",
      message: permission === "denied"
        ? "Notifications are blocked for this site. Open your browser's site settings, allow notifications, then try again."
        : "Notification permission was not granted. Tap the push toggle again and choose Allow."
    };
  }

  // Rules require parents/{uid} before any device write. Permission is requested
  // above so the user gesture is not lost while we create the parent document.
  const profile = await ensureParentProfile({ uid, email });
  if (!profile.ok) {
    return {
      ok: false,
      code: profile.code || "parent_profile_failed",
      message: profile.message || `Could not create your parent profile (${profile.code || "unknown"}).`
    };
  }

  try {
    const registration = await registerPushServiceWorker();
    const messaging = getCompatMessaging();
    if (!messaging) {
      return { ok: false, code: "messaging_unavailable", message: "Push messaging failed to load. Check your internet connection, reload the portal, then try again." };
    }

    const token = await messaging.getToken({
      vapidKey: FCM_VAPID_KEY.trim(),
      serviceWorkerRegistration: registration
    });
    if (!token) {
      return { ok: false, code: "no_token", message: "Could not get a push token for this device. Please try again." };
    }

    const deviceId = await sha256Hex(token);
    const deviceRef = doc(db, "parents", uid, "devices", deviceId);
    const existing = await getDoc(deviceRef);
    if (existing.exists()) {
      await updateDoc(deviceRef, { lastSeen: serverTimestamp() });
    } else {
      const ua = String(userAgent || (typeof navigator !== "undefined" ? navigator.userAgent : "") || "")
        .slice(0, MAX_USER_AGENT_LENGTH);
      await setDoc(deviceRef, {
        token,
        createdAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
        userAgent: ua
      });
    }

    // If this device's token changed, remove the stale device document.
    const previousDeviceId = readRememberedDeviceId(uid);
    if (previousDeviceId && previousDeviceId !== deviceId) {
      try {
        await deleteDoc(doc(db, "parents", uid, "devices", previousDeviceId));
      } catch (error) {
        console.warn("Could not remove previous device document:", error);
      }
    }
    rememberDeviceId(uid, deviceId);

    return { ok: true, deviceId, token };
  } catch (error) {
    console.error("Enable push failed:", error);
    return { ok: false, code: (error && error.code) || "push_error", message: describePushError(error) };
  }
}

/**
 * Disable push on this device. Every step is best-effort so the toggle can
 * never get stuck: token lookup, each device-document delete, the local token
 * delete, and the remaining-device query are wrapped separately. A missing
 * token, missing document, or not-found counts as success.
 * @param {{uid: string}} params
 * @returns {Promise<{ok: boolean, remainingDevices?: number|null, code?: string, warning?: string, message?: string}>}
 */
export async function disablePushDevice({ uid } = {}) {
  if (!uid) {
    return { ok: false, code: "no_uid", message: "You must be signed in to change push notifications." };
  }

  const idsToDelete = new Set();
  const warnings = [];

  // 1. Resolve the current FCM token. Permission may have been revoked, so any
  //    failure here is non-fatal.
  let messaging = null;
  try {
    messaging = getCompatMessaging();
    const registration = typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? await navigator.serviceWorker.getRegistration(SW_SCOPE)
      : null;
    if (messaging && registration && isFcmVapidKeyConfigured()) {
      const token = await messaging.getToken({
        vapidKey: FCM_VAPID_KEY.trim(),
        serviceWorkerRegistration: registration
      });
      if (token) idsToDelete.add(await sha256Hex(token));
    }
  } catch (error) {
    const code = getErrorCode(error, "token_error");
    console.warn(`Could not resolve current push token while disabling (${code}):`, error);
  }

  // 2. Always include the locally remembered device id, if any.
  const rememberedId = readRememberedDeviceId(uid);
  if (rememberedId) idsToDelete.add(rememberedId);

  // 3. Delete each device document independently. deleteDoc() is a no-op for a
  //    missing document, so not-found is success.
  for (const deviceId of idsToDelete) {
    try {
      await deleteDoc(doc(db, "parents", uid, "devices", deviceId));
    } catch (error) {
      const code = getErrorCode(error, "delete_failed");
      if (code !== "not-found") {
        warnings.push(`device ${String(deviceId).slice(0, 8)} (${code})`);
        console.warn(`Could not delete push device document (${code}):`, error);
      }
    }
  }

  // 4. Delete the local FCM token. Non-fatal.
  if (messaging) {
    try {
      await messaging.deleteToken();
    } catch (error) {
      const code = getErrorCode(error, "delete_token_failed");
      console.warn(`Could not delete local push token (${code}):`, error);
    }
  }
  forgetDeviceId(uid);

  // 5. Count remaining devices. If this fails (for example the parent document
  //    is missing) report null so the caller keeps the account preference.
  let remainingDevices = null;
  try {
    const remaining = await getDocs(collection(db, "parents", uid, "devices"));
    remainingDevices = remaining.size;
  } catch (error) {
    const code = getErrorCode(error, "list_failed");
    warnings.push(`device list (${code})`);
    console.warn(`Could not list remaining push devices (${code}):`, error);
  }

  return {
    ok: true,
    remainingDevices,
    code: warnings.length ? "partial" : "ok",
    warning: warnings.length ? `Some cleanup steps failed: ${warnings.join(", ")}.` : ""
  };
}

/**
 * Whether this device is registered for push. Registered means notification
 * permission is granted and a device document exists for this device's token,
 * or a stored local device id points at an existing document. prefs.push is an
 * account-level preference and is deliberately not used here.
 * @param {{uid: string}} params
 * @returns {Promise<{registered: boolean, code: string, deviceId?: string}>}
 */
export async function getDeviceRegistrationState({ uid } = {}) {
  if (!uid) return { registered: false, code: "no_uid" };
  if (typeof Notification === "undefined") return { registered: false, code: "unsupported" };
  if (Notification.permission !== "granted") {
    return {
      registered: false,
      code: Notification.permission === "denied" ? "permission_denied" : "permission_default"
    };
  }
  if (!getPushCapability().supported) return { registered: false, code: "unsupported" };

  const rememberedId = readRememberedDeviceId(uid);
  let deviceId = null;
  let tokenError = null;
  try {
    const registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    if (!registration) return { registered: false, code: "no_worker" };
    const messaging = getCompatMessaging();
    if (!messaging) return { registered: false, code: "messaging_unavailable" };
    const token = await messaging.getToken({
      vapidKey: FCM_VAPID_KEY.trim(),
      serviceWorkerRegistration: registration
    });
    if (token) deviceId = await sha256Hex(token);
  } catch (error) {
    tokenError = error;
    console.warn(`Could not resolve push token while checking registration (${getErrorCode(error)}):`, error);
  }

  const candidates = [];
  if (deviceId) candidates.push(deviceId);
  if (rememberedId && rememberedId !== deviceId) candidates.push(rememberedId);

  for (const candidate of candidates) {
    try {
      const snapshot = await getDoc(doc(db, "parents", uid, "devices", candidate));
      if (snapshot.exists()) {
        rememberDeviceId(uid, candidate);
        return { registered: true, code: "registered", deviceId: candidate };
      }
    } catch (error) {
      const code = getErrorCode(error, "read_failed");
      console.warn(`Could not read push device document (${code}):`, error);
      // Trust a stored local flag when the document cannot be read.
      if (rememberedId) {
        return { registered: true, code: "local_flag", deviceId: rememberedId };
      }
      return { registered: false, code };
    }
  }

  // The documents were readable and none matched; clear a stale local flag.
  if (rememberedId && !tokenError) forgetDeviceId(uid);
  return {
    registered: false,
    code: deviceId ? "not_registered" : (tokenError ? getErrorCode(tokenError, "token_error") : "no_token")
  };
}

/**
 * Refresh lastSeen for this device's document on portal load, if this device is
 * registered and notification permission is still granted.
 * @param {{uid: string}} params
 * @returns {Promise<{ok: boolean, registered: boolean, code?: string, deviceId?: string}>}
 */
export async function refreshDeviceLastSeen({ uid } = {}) {
  if (!uid) return { ok: false, registered: false, code: "no_uid" };

  const state = await getDeviceRegistrationState({ uid });
  if (!state.registered || !state.deviceId) {
    return { ok: false, registered: false, code: state.code };
  }

  try {
    await updateDoc(doc(db, "parents", uid, "devices", state.deviceId), {
      lastSeen: serverTimestamp()
    });
    return { ok: true, registered: true, code: "ok", deviceId: state.deviceId };
  } catch (error) {
    const code = getErrorCode(error, "error");
    console.warn(`Push lastSeen refresh skipped (${code}):`, error);
    return { ok: false, registered: true, code, deviceId: state.deviceId };
  }
}

/**
 * Update the linked web manifest's name from settings/school.schoolName,
 * falling back to SCHOOL_NAME. The static manifest.json keeps the fallback,
 * so this is best-effort (if fetch fails the link stays as-is).
 * @param {string|null|undefined} schoolName
 */
export async function updateManifestName(schoolName) {
  if (typeof document === "undefined") return;
  const link = document.querySelector('link[rel="manifest"]');
  if (!link) return;

  const candidate = typeof schoolName === "string" ? schoolName.trim() : "";
  const name = candidate || SCHOOL_NAME;
  try {
    const manifestUrl = new URL("manifest.json", document.baseURI).href;
    const response = await fetch(manifestUrl, { cache: "no-cache" });
    if (!response.ok) return;
    const manifest = await response.json();
    if (!manifest || typeof manifest !== "object") return;
    manifest.name = name;
    if (!manifest.short_name) manifest.short_name = "Parent Portal";
    const blob = new Blob([JSON.stringify(manifest)], { type: "application/manifest+json" });
    const blobUrl = URL.createObjectURL(blob);
    const previousBlobUrl = link.dataset.blobUrl;
    link.href = blobUrl;
    link.dataset.blobUrl = blobUrl;
    if (previousBlobUrl && previousBlobUrl !== blobUrl) {
      URL.revokeObjectURL(previousBlobUrl);
    }
  } catch (error) {
    console.warn("Manifest name update skipped:", error);
  }
}
