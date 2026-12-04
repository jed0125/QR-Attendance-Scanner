import { getFirestore, collection, query, limit, startAfter, getDocs, doc, getDoc } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import { initAuthGuard, getCurrentStaff, hidePageContent, showPageContent, signOutAndRedirect } from "./auth-guard.js";
import { initStaffNav } from "./nav.js";

const db = getFirestore(app);

// DOM elements
const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const statusMessage = document.querySelector("#status-message");
const adminOnlyMessage = document.querySelector("#admin-only-message");
const backupSection = document.querySelector("#backup-section");

const exportStudentsBtn = document.querySelector("#export-students");
const exportAttendanceBtn = document.querySelector("#export-attendance");
const exportNotificationsBtn = document.querySelector("#export-notifications");
const exportSettingsBtn = document.querySelector("#export-settings");
const exportAllBtn = document.querySelector("#export-all");

const progressSection = document.querySelector("#progress-section");
const progressLabel = document.querySelector("#progress-label");
const progressBar = document.querySelector("#progress-bar");
const progressBarTrack = document.querySelector("#progress-bar-track");
const progressDetail = document.querySelector("#progress-detail");

const confirmDialog = document.querySelector("#confirm-dialog");
const confirmClose = document.querySelector("#confirm-close");
const confirmCancel = document.querySelector("#confirm-cancel");
const confirmOk = document.querySelector("#confirm-ok");

// --- Pure serialization (no DOM, no Firebase) ------------------------------
//
// Firestore Timestamp objects are not JSON-serializable in a useful way, so
// every value is walked here and Timestamps are converted to ISO strings.
// This function is pure: same input always yields the same output, and it has
// no side effects (no DOM, no network, no clocks except Date passed in).

/**
 * Convert a Firestore Timestamp-like value to an ISO string.
 * Accepts the real firebase firestore.Timestamp (has toDate()/toMillis()),
 * the raw {seconds, nanoseconds} shape, a Date, or a number.
 * @param {*} ts
 * @returns {string|null} ISO string, or null when unrecognizable
 */
export function timestampToIso(ts) {
  if (ts === null || ts === undefined) return null;
  try {
    if (typeof ts.toDate === "function") return ts.toDate().toISOString();
    if (typeof ts.toMillis === "function") return new Date(ts.toMillis()).toISOString();
    if (typeof ts.seconds === "number") {
      const nanos = typeof ts.nanoseconds === "number" ? ts.nanoseconds : 0;
      return new Date(ts.seconds * 1000 + Math.floor(nanos / 1e6)).toISOString();
    }
    if (ts instanceof Date) return ts.toISOString();
    if (typeof ts === "number" && Number.isFinite(ts)) return new Date(ts).toISOString();
  } catch (e) {
    return null;
  }
  return null;
}

/**
 * Recursively serialize a Firestore document snapshot's data for export.
 * Timestamps become ISO strings. GeoPoints, Blobs, and DocumentReferences are
 * represented as plain descriptive objects. Everything else passes through.
 * @param {*} value
 * @returns {*} JSON-safe value
 */
export function serializeValue(value) {
  if (value === null || value === undefined) return value === undefined ? null : value;

  // Timestamp-like (checked before plain object so toDate wins)
  if (
    (typeof value.toDate === "function") ||
    (typeof value.toMillis === "function") ||
    (typeof value.seconds === "number" && typeof value.nanoseconds === "number")
  ) {
    const iso = timestampToIso(value);
    return iso === null ? null : iso;
  }

  if (value instanceof Date) return value.toISOString();

  if (Array.isArray(value)) return value.map(serializeValue);

  if (typeof value === "object") {
    // GeoPoint / Blob / DocumentReference / FieldValue have a _typeName-ish
    // constructor name or specific fields; represent them readably.
    const ctorName = value.constructor && value.constructor.name ? value.constructor.name : "Object";
    if (ctorName === "GeoPoint" && typeof value.latitude === "number" && typeof value.longitude === "number") {
      return { __type: "GeoPoint", latitude: value.latitude, longitude: value.longitude };
    }
    if (ctorName === "Blob" && typeof value.toBase64 === "function") {
      return { __type: "Blob", base64: value.toBase64() };
    }
    if (ctorName === "DocumentReference" && typeof value.path === "string") {
      return { __type: "DocumentReference", path: value.path };
    }
    if (ctorName === "FieldValue") {
      return { __type: "FieldValue", op: String(value._methodName || "sentinel") };
    }
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = serializeValue(value[key]);
    }
    return out;
  }

  return value;
}

/**
 * Serialize a single document snapshot into a plain export record:
 *   { id: <docId>, ...serializedData }
 * Accepts a QueryDocumentSnapshot (has .id and .data()) or a plain object.
 * @param {Object} docSnap
 * @returns {Object}
 */
export function serializeDocument(docSnap) {
  const data = docSnap.data ? docSnap.data() : docSnap;
  const out = { id: docSnap.id };
  const source = data || {};
  for (const key of Object.keys(source)) {
    out[key] = serializeValue(source[key]);
  }
  return out;
}

/**
 * Build the top-level envelope for "Export all".
 * Pure function: given per-collection arrays, returns the wrapped payload.
 * @param {Object} collections - { students: [...], attendance: [...], ... }
 * @param {Object} meta - { exportedAt: ISOString, schemaVersion: string }
 * @returns {Object}
 */
export function buildAllBackup(collections, meta) {
  const counts = {};
  for (const key of Object.keys(collections)) {
    counts[key] = Array.isArray(collections[key]) ? collections[key].length : 0;
  }
  return {
    exportedAt: meta.exportedAt,
    schemaVersion: meta.schemaVersion,
    counts,
    collections
  };
}

/**
 * Attach the per-collection outcome of "Export all" to the payload so a partial
 * backup is never silent. Every collection appears in `collectionStatus` as
 * "succeeded" or "failed"; failed collections also appear in `exportErrors` as
 * "<name>: <message>" entries.
 * Pure: returns a new object; inputs are not mutated.
 * @param {Object} payload - envelope from buildAllBackup
 * @param {Object} status - { students: "succeeded", settings: "failed", ... }
 * @param {string[]} errors - human-readable "name: message" entries
 * @returns {Object} payload with collectionStatus and, if any, exportErrors
 */
export function markExportResults(payload, status, errors) {
  const out = { ...payload, collectionStatus: { ...status } };
  if (Array.isArray(errors) && errors.length > 0) {
    out.exportErrors = [...errors];
  }
  return out;
}

// --- Settings read ----------------------------------------------------------

/**
 * Read the settings/school document.
 * Firestore rules only allow `get` on settings/school (no list), so this must
 * be a single document read — a collection query on "settings" is denied.
 * @returns {Promise<Object|null>} serialized document, or null when absent
 */
export async function readSettingsDoc() {
  const snap = await getDoc(doc(db, "settings", "school"));
  if (!snap.exists()) return null;
  return serializeDocument({ id: snap.id, data: () => snap.data() });
}

/**
 * Read one collection for "Export all", returning its serialized documents.
 * The settings collection holds a single document (settings/school), so it is
 * read with getDoc; every other collection is read paged.
 * @param {string} name - collection name
 * @param {Function} onProgress
 * @returns {Promise<Object[]>} serialized documents
 */
async function readBackupCollection(name, onProgress) {
  if (name === "settings") {
    const settingsDoc = await readSettingsDoc();
    return settingsDoc ? [settingsDoc] : [];
  }
  return readCollectionPaged(name, onProgress);
}

// --- Paged reads ------------------------------------------------------------

const PAGE_SIZE = 500;

/**
 * Read a whole collection in pages of PAGE_SIZE so large collections don't
 * exhaust memory. Calls onProgress(collection, docsReadSoFar) after each page.
 * @param {string} name - collection name
 * @param {Function} onProgress
 * @returns {Promise<Object[]>} serialized documents
 */
export async function readCollectionPaged(name, onProgress) {
  const docs = [];
  let lastSnap = null;
  for (;;) {
    let q = query(collection(db, name), limit(PAGE_SIZE));
    if (lastSnap) q = query(collection(db, name), limit(PAGE_SIZE), startAfter(lastSnap));
    const snap = await getDocs(q);
    if (snap.empty) break;
    snap.forEach((docSnap) => docs.push(serializeDocument(docSnap)));
    if (typeof onProgress === "function") onProgress(name, docs.length);
    if (snap.size < PAGE_SIZE) break;
    lastSnap = snap.docs[snap.docs.length - 1];
  }
  return docs;
}

// --- UI helpers -------------------------------------------------------------

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "var(--ds-danger)" : "var(--ds-primary)";
}

function clearStatus() {
  statusMessage.textContent = "";
}

function setProgress(fraction, label, detail) {
  if (progressSection) progressSection.hidden = false;
  const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  if (progressLabel) progressLabel.textContent = label;
  if (progressBar) progressBar.style.width = `${pct}%`;
  if (progressBarTrack) progressBarTrack.setAttribute("aria-valuenow", String(pct));
  if (progressDetail) progressDetail.textContent = detail || "";
}

function resetProgress() {
  if (progressSection) progressSection.hidden = true;
  if (progressLabel) progressLabel.textContent = "Ready";
  if (progressBar) progressBar.style.width = "0%";
  if (progressBarTrack) progressBarTrack.setAttribute("aria-valuenow", "0");
  if (progressDetail) progressDetail.textContent = "";
}

/** Asia/Manila date string (YYYY-MM-DD) for filenames. */
export function manilaDateStamp(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

/** Build the download filename: <prefix>-<manila-date>.json */
export function backupFilename(prefix) {
  return `backup-${prefix}-${manilaDateStamp()}.json`;
}

/** Trigger a browser download of a JSON string. */
function downloadJson(filename, payload) {
  const text = JSON.stringify(payload, null, 2);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Show the confirm dialog; resolves true when the user accepts. */
function confirmExport(collectionLabel) {
  return new Promise((resolve) => {
    const ok = () => { cleanup(); resolve(true); };
    const no = () => { cleanup(); resolve(false); };
    const cleanup = () => {
      confirmOk.removeEventListener("click", ok);
      confirmCancel.removeEventListener("click", no);
      confirmClose.removeEventListener("click", no);
      confirmDialog.removeEventListener("cancel", no);
      if (confirmDialog.open) confirmDialog.close();
    };
    confirmOk.addEventListener("click", ok);
    confirmCancel.addEventListener("click", no);
    confirmClose.addEventListener("click", no);
    confirmDialog.addEventListener("cancel", no);
    const note = confirmDialog.querySelector("#confirm-collection-note");
    if (note) note.textContent = `Exporting: ${collectionLabel}`;
    confirmDialog.showModal();
  });
}

const SCHEMA_VERSION = "1";

/** Export one collection as its own JSON file. */
async function exportOne(collectionName, label) {
  if (!(await confirmExport(label))) return;
  try {
    setProgress(0, `Reading ${label}…`, "0 documents");
    const docs = await readBackupCollection(collectionName, (name, count) => {
      setProgress(Math.min(0.99, count / 5000), `Reading ${label}…`, `${count} documents read so far`);
    });
    const payload = {
      exportedAt: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
      collection: collectionName,
      count: docs.length,
      documents: docs
    };
    downloadJson(backupFilename(collectionName), payload);
    setProgress(1, `Exported ${label}`, `${docs.length} documents`);
    showStatus(`Exported ${docs.length} ${label} document(s).`, false);
  } catch (error) {
    console.error(`Export failed for ${collectionName}:`, error);
    showStatus(`Export failed for ${label}. Check your role and connection.`, true);
    resetProgress();
  }
}

/** Export every collection into one JSON file. */
async function exportAll() {
  if (!(await confirmExport("students, attendance, notifications, settings"))) return;
  const collections = ["students", "attendance", "notifications", "settings"];
  const out = {};
  // Per-collection outcome, recorded in the file itself so a partial backup is
  // never silent: every collection is explicitly "succeeded" or "failed".
  const status = {};
  const errors = [];

  for (let i = 0; i < collections.length; i++) {
    const name = collections[i];
    setProgress(i / collections.length, `Reading ${name}…`, `Collection ${i + 1} of ${collections.length}`);
    try {
      out[name] = await readBackupCollection(name, (n, count) => {
        setProgress((i + 0.5) / collections.length, `Reading ${n}…`, `${count} documents read so far`);
      });
      status[name] = "succeeded";
    } catch (error) {
      // One failing collection must not abort the rest of the backup.
      console.error(`Export all failed for ${name}:`, error);
      out[name] = [];
      status[name] = "failed";
      errors.push(`${name}: ${error && error.message ? error.message : String(error)}`);
    }
  }

  const payload = markExportResults(
    buildAllBackup(out, {
      exportedAt: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION
    }),
    status,
    errors
  );

  downloadJson(backupFilename("all"), payload);
  const summary = Object.keys(out)
    .map((k) => `${k}: ${status[k] === "failed" ? "FAILED" : out[k].length}`)
    .join(", ");
  setProgress(1, "Export complete", summary);

  if (errors.length > 0) {
    showStatus(`Export completed with errors — ${errors.join("; ")}`, true);
  } else {
    showStatus("Full backup exported.", false);
  }
}

// --- Boot -------------------------------------------------------------------

hidePageContent();

initAuthGuard().then((staff) => {
  if (!staff) {
    window.location.href = "login.html";
    return;
  }

  initStaffNav("backup.html");
  const isAdmin = staff.role === "admin";

  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;

  if (!isAdmin) {
    adminOnlyMessage.hidden = false;
    backupSection.hidden = true;
    return;
  }

  adminOnlyMessage.hidden = true;
  backupSection.hidden = false;

  exportStudentsBtn.addEventListener("click", () => exportOne("students", "students"));
  exportAttendanceBtn.addEventListener("click", () => exportOne("attendance", "attendance"));
  exportNotificationsBtn.addEventListener("click", () => exportOne("notifications", "notifications"));
  exportSettingsBtn.addEventListener("click", () => exportOne("settings", "settings"));
  exportAllBtn.addEventListener("click", exportAll);
});

// Sign out handler (button rendered by shared nav)
const signoutButton = document.querySelector("#signout-button");
if (signoutButton) {
  signoutButton.addEventListener("click", () => signOutAndRedirect());
}
