/**
 * Parent profile bootstrap helper.
 *
 * Kept in a separately named module (no "push"/"notification" in the filename)
 * so the parent portal can still create/load parents/{uid} when ad blockers
 * block the optional device-alerts module.
 */

import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { db } from "./firebase-config.js";
import { DEFAULT_PARENT_PREFS, normalizeParentPrefs } from "./alert-events.js";

export function getErrorCode(error, fallback = "error") {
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
