import { getFirestore, doc, getDoc, getDocs, setDoc, serverTimestamp, collection, query, where, limit } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { app } from "./firebase-config.js";
import { initAuthGuard, getCurrentStaff, hidePageContent, showPageContent, signOutAndRedirect } from "./auth-guard.js";
import { initStaffNav } from "./nav.js";
import { requestEmail } from "./email.js";
import { attendanceMap, notificationsMap, initEmailSweeper, stopEmailSweeper, subscribeToMaps } from "./email-sweeper.js";
import "./site-config.js";

const db = getFirestore(app);
const auth = getAuth(app);

// DOM elements
const staffNameEl = document.querySelector("#staff-name");
const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const scanMessage = document.querySelector("#scan-message");
const resultCard = document.querySelector("#result-card");
const resultChip = document.querySelector("#result-chip");
const resultText = document.querySelector("#result-text");
const resultTime = document.querySelector("#result-time");
const resultLabel = document.querySelector("#result-label");
const emailStatus = document.querySelector("#email-status");
const timeInButton = document.querySelector("#time-in-button");
const timeOutButton = document.querySelector("#time-out-button");
const cameraSwitchButton = document.querySelector("#camera-switch-button");
const logsBody = document.querySelector("#logs-body");
const logsEmptyState = document.querySelector("#logs-empty-state");
const logsTable = document.querySelector("#logs-table");
const logsMessage = document.querySelector("#logs-message");
const signoutButton = document.querySelector("#signout-button");
const studentIdForm = document.querySelector("#student-id-form");
const studentIdInput = document.querySelector("#student-id-input");
const qrImageInput = document.querySelector("#qr-image-input");
const scannerOptionsMessage = document.querySelector("#scanner-options-message");

// State
let currentMode = "time_in";
let html5QrCode = null;
let cameraIsRunning = false;
let currentCameraId = null;
let cameras = [];
let lastScannedCode = null;
let lastScanTime = 0;
let logsUnsubscribe = null;
let lastAttendanceId = null;
let emailStatusUnsubscribe = null;
let currentStaffUid = null;
let lastGuardianName = "";
let wakeLock = null;
let cameraShouldResume = false;
let signedOut = false;
let sharedAudioCtx = null;

async function requestWakeLock() {
  if ("wakeLock" in navigator && typeof navigator.wakeLock.request === "function") {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    } catch (err) {
      console.warn("Screen Wake Lock not available:", err);
    }
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    try {
      wakeLock.release();
    } catch {
      // Ignore
    }
    wakeLock = null;
  }
}

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "hidden") {
    cameraShouldResume = cameraIsRunning;
    await stopCamera();
    return;
  }

  if (cameraShouldResume && !signedOut && currentStaffUid) {
    cameraShouldResume = false;
    currentCameraId = getRearCameraId();
    updateCameraSwitchButtonLabel();
    await startScanning(currentCameraId);
  }
});

window.addEventListener("pagehide", () => {
  cameraShouldResume = false;
  void stopCamera();
  stopEmailSweeper();
});

// Hide page content until auth resolves
hidePageContent();

// Initialize auth guard
initAuthGuard().then((staff) => {
  if (!staff) {
    window.location.href = "login.html";
    return;
  }

  currentStaffUid = staff.uid;
  if (staffNameEl) {
    staffNameEl.textContent = staff.name || "Teacher";
  }

  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;

  if (signoutButton) {
    signoutButton.addEventListener("click", () => {
      signedOut = true;
      cameraShouldResume = false;
      void stopCamera();
      if (logsUnsubscribe) {
        logsUnsubscribe();
        logsUnsubscribe = null;
      }
      if (emailStatusUnsubscribe) {
        emailStatusUnsubscribe();
        emailStatusUnsubscribe = null;
      }
      stopEmailSweeper();
      signOutAndRedirect();
    });
  }

  const sweeperStatusEl = document.querySelector("#email-sweeper-status");
  initEmailSweeper(sweeperStatusEl);

  initializeScanner();
  startLogsListener();
});

// Mode toggle handlers
timeInButton.addEventListener("click", () => { ensureAudioContext(); setMode("time_in"); });
timeOutButton.addEventListener("click", () => { ensureAudioContext(); setMode("time_out"); });

function setMode(mode) {
  currentMode = mode;
  const isTimeIn = mode === "time_in";
  timeInButton.setAttribute("aria-pressed", String(isTimeIn));
  timeOutButton.setAttribute("aria-pressed", String(!isTimeIn));
  clearScanMessage();
  hideResultCard();
}

// Camera switch handler
cameraSwitchButton.addEventListener("click", async () => {
  ensureAudioContext();
  if (cameras.length <= 1) return;
  const currentIndex = cameras.findIndex((c) => c.id === currentCameraId);
  const nextIndex = (currentIndex + 1) % cameras.length;
  await switchCamera(cameras[nextIndex].id);
});

studentIdForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  ensureAudioContext();

  const raw = studentIdInput.value.trim().replace(/[\s-]/g, "");
  const errorEl = document.querySelector("#student-id-error");

  if (!/^[0-9]{12}$/.test(raw)) {
    errorEl.textContent = "Enter a 12-digit LRN.";
    return;
  }
  errorEl.textContent = "";

  // Look up student by LRN
  scannerOptionsMessage.textContent = "";
  try {
    const studentsRef = collection(db, "students");
    const q = query(studentsRef, where("lrn", "==", raw), limit(2));
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      scannerOptionsMessage.textContent = "No student found with that LRN. Older registrations may not have an LRN, so scan their QR code instead.";
      scannerOptionsMessage.style.color = "var(--ds-danger)";
      return;
    }
    if (snapshot.size > 1) {
      scannerOptionsMessage.textContent = "More than one student has this LRN. Scan their QR code and tell the school office.";
      scannerOptionsMessage.style.color = "var(--ds-danger)";
      return;
    }
    // Exactly 1 result
    const studentDoc = snapshot.docs[0];
    handleScanResult(studentDoc.id);
  } catch (error) {
    console.error("LRN lookup failed:", error);
    scannerOptionsMessage.textContent = "Lookup failed. Please try again.";
    scannerOptionsMessage.style.color = "var(--ds-danger)";
  }
});

// Fallback: the camera starts automatically on load, so there is no explicit
// "start" button to tap. Prime the AudioContext from the first tap anywhere
// on the page (viewfinder, mode buttons, camera switch, submit) so iOS Safari
// allows the beep in playFeedback. ensureAudioContext is idempotent.
document.addEventListener("pointerdown", () => { ensureAudioContext(); }, { once: true });

qrImageInput.addEventListener("change", scanQrImage);

async function initializeScanner() {
  const isSecure = window.isSecureContext ||
    window.location.protocol === "https:" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";

  if (!isSecure) {
    showScanMessage("The camera needs HTTPS. Open the site using its https:// address.", true);
    cameraSwitchButton.hidden = true;
    return;
  }

  const Html5Qrcode = window.Html5Qrcode;
  if (typeof Html5Qrcode === "undefined") {
    console.error("Scanner library failed to load: window.Html5Qrcode is undefined.");
    showScanMessage("Scanner library failed to load. Check your connection or browser blocking settings.", true);
    cameraSwitchButton.hidden = true;
    return;
  }

  try {
    html5QrCode = new Html5Qrcode("camera-view");
    cameras = await Html5Qrcode.getCameras();
  } catch (error) {
    showScannerError("Unable to access cameras", error);
    cameraSwitchButton.hidden = true;
    return;
  }

  if (cameras.length === 0) {
    showScanMessage("No camera found. Please connect a camera and reload.", true);
    cameraSwitchButton.hidden = true;
    return;
  }

  // Prefer rear camera (environment) first
  currentCameraId = getRearCameraId();

  cameraSwitchButton.hidden = cameras.length <= 1;
  updateCameraSwitchButtonLabel();

  await startScanning(currentCameraId);
}

function getRearCameraId() {
  const rearCamera = cameras.find((camera) => (
    camera.label.toLowerCase().includes("back") ||
    camera.label.toLowerCase().includes("rear") ||
    camera.label.toLowerCase().includes("environment")
  ));
  return rearCamera?.id || cameras[0]?.id || { facingMode: "environment" };
}

async function startScanning(cameraId) {
  if (!html5QrCode || signedOut) return;

  const qrboxCalc = (viewfinderWidth, viewfinderHeight) => {
    const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
    const edge = Math.max(160, Math.floor(minEdge * 0.7));
    return { width: edge, height: edge };
  };

  try {
    await html5QrCode.start(
      cameraId,
      {
        fps: 10,
        qrbox: qrboxCalc,
        aspectRatio: 1.0,
        disableFlip: false
      },
      onScanSuccess,
      onScanFailure
    );
    if (signedOut || document.visibilityState === "hidden") {
      cameraShouldResume = !signedOut;
      try {
        await html5QrCode.stop();
      } catch (error) {
        console.warn("Unable to stop scanner camera:", error);
      }
      cameraIsRunning = false;
      releaseWakeLock();
      return;
    }
    cameraIsRunning = true;
    await requestWakeLock();
  } catch (error) {
    cameraIsRunning = false;
    showScannerError("Unable to start camera", error);
  }
}

async function stopCamera() {
  if (html5QrCode && cameraIsRunning) {
    try {
      await html5QrCode.stop();
    } catch (error) {
      console.warn("Unable to stop scanner camera:", error);
    }
  }
  cameraIsRunning = false;
  releaseWakeLock();
}

async function switchCamera(cameraId) {
  if (!html5QrCode) return;
  try {
    await html5QrCode.stop();
    cameraIsRunning = false;
    currentCameraId = cameraId;
    updateCameraSwitchButtonLabel();
    await startScanning(cameraId);
  } catch (error) {
    showScannerError("Failed to switch camera", error);
  }
}

async function scanQrImage() {
  const file = qrImageInput.files[0];
  if (!file) return;
  if (!html5QrCode) {
    scannerOptionsMessage.textContent = "The scanner library is unavailable. Reload the page and try again.";
    return;
  }

  scannerOptionsMessage.textContent = "";
  const restartCameraId = cameraIsRunning ? currentCameraId : null;

  try {
    if (restartCameraId) {
      await html5QrCode.stop();
      cameraIsRunning = false;
    }

    const decodedText = await html5QrCode.scanFile(file, true);
    onScanSuccess(decodedText);
  } catch (error) {
    console.error("Failed to scan QR image:", error);
    const message = error instanceof Error ? error.message : String(error);
    if (/no qr|qr code.*(not found|read|decode|parse|format)|not found/i.test(message)) {
      scannerOptionsMessage.textContent = "No readable QR code found in that image.";
    } else {
      const name = error instanceof Error ? error.name : "Error";
      scannerOptionsMessage.textContent = `Could not scan QR image: ${name}: ${message}`;
    }
  } finally {
    qrImageInput.value = "";
    if (restartCameraId) {
      await startScanning(restartCameraId);
    }
  }
}

// Plain-language guidance for the camera errors a teacher can actually fix.
// The raw error is still logged to the console by showScannerError.
const CAMERA_ERROR_GUIDANCE = {
  NotAllowedError: "Camera is blocked. Tap the lock icon next to the address, allow Camera, then reload.",
  NotFoundError: "No camera found on this device. Connect a camera and reload.",
  NotReadableError: "The camera is busy or could not be opened. Close other apps using the camera and reload.",
  OverconstrainedError: "This camera does not meet the app's requirements. Tap Switch camera, or reload the page."
};

function showScannerError(context, error) {
  console.error(`${context}:`, error);
  const name = error instanceof Error ? error.name : "Error";
  const guidance = CAMERA_ERROR_GUIDANCE[name];
  if (guidance) {
    showScanMessage(guidance, true);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  showScanMessage(`${context}: ${name}: ${message}`, true);
}

function updateCameraSwitchButtonLabel() {
  const camera = cameras.find((c) => c.id === currentCameraId);
  const isFront = camera && (camera.label.toLowerCase().includes("front") || camera.label.toLowerCase().includes("user"));
  cameraSwitchButton.textContent = isFront ? "Switch to rear camera" : "Switch to front camera";
}

function onScanSuccess(decodedText) {
  const now = Date.now();
  if (lastScannedCode === decodedText && now - lastScanTime < 3000) {
    return;
  }
  lastScannedCode = decodedText;
  lastScanTime = now;
  handleScanResult(decodedText);
}

function onScanFailure() {
  // Ignore scan failures (no QR code in frame)
}

function isValidUUID(text) {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(text);
}

async function handleScanResult(studentId) {
  clearScanMessage();
  hideResultCard();

  if (!isValidUUID(studentId)) {
    showRejectionCard("Not a valid student QR", "red");
    playFeedback("error");
    return;
  }

  const staff = getCurrentStaff();
  if (!staff) {
    showRejectionCard("Not authenticated. Please sign in again.", "red");
    playFeedback("error");
    return;
  }

  try {
    // Get student document
    const studentRef = doc(db, "students", studentId);
    const studentSnap = await getDoc(studentRef);

    if (!studentSnap.exists()) {
      showRejectionCard("Student not found", "red");
      playFeedback("error");
      return;
    }

    const studentData = studentSnap.data();
    if (studentData.approved !== true) {
      showRejectionCard("Student registration not approved", "red");
      playFeedback("error");
      return;
    }

    // Absent status always means active: only a literal 'withdrawn' blocks attendance.
    if (studentData.status === "withdrawn") {
      showRejectionCard("This student is no longer enrolled.", "red");
      playFeedback("error");
      return;
    }

    lastGuardianName = studentData.guardianName || "";

    // Compute logDay in browser (Asia/Manila)
    const logDay = Math.floor((Date.now() + 28800000) / 86400000);
    const type = currentMode;
    const attendanceId = `${studentId}_${type}_${logDay}`;

    // Check if attendance document already exists
    const attendanceRef = doc(db, "attendance", attendanceId);
    const attendanceSnap = await getDoc(attendanceRef);

    if (attendanceSnap.exists()) {
      const existingData = attendanceSnap.data();
      const timeStr = formatTimeFromTimestamp(existingData.createdAt);
      const label = type === "time_in" ? "timed in" : "timed out";
      showRejectionCard(`Already ${label} today at ${timeStr}`, "amber");
      playFeedback("warning");
      return;
    }

    // For time_out, check that time_in exists
    if (type === "time_out") {
      const timeInId = `${studentId}_time_in_${logDay}`;
      const timeInRef = doc(db, "attendance", timeInId);
      const timeInSnap = await getDoc(timeInRef);
      if (!timeInSnap.exists()) {
        showRejectionCard("No time in recorded today", "amber");
        playFeedback("warning");
        return;
      }
    }

    // Check offline status before Firestore write (Batch C safety guard)
    if (navigator.onLine === false) {
      showRejectionCard("You are offline. The scan was not saved; reconnect to the internet, then scan the student again.", "red");
      playFeedback("error");
      return;
    }

    // Write attendance document, but never wait more than 10 seconds for it.
    // Without offline persistence a dropped connection can leave setDoc pending
    // forever, so a hung write must surface as "not confirmed" instead.
    const setDocWrite = setDoc(attendanceRef, {
      studentId,
      type,
      logDay,
      studentName: studentData.studentName,
      guardianEmail: studentData.guardianEmail,
      scannedBy: staff.uid,
      createdAt: serverTimestamp()
    });

    const timeoutToken = Symbol("scan-write-timeout");
    let timeoutId = null;
    const timeoutPromise = new Promise((resolve) => {
      timeoutId = setTimeout(() => resolve(timeoutToken), 10000);
    });

    const writeResult = await Promise.race([setDocWrite, timeoutPromise]);
    clearTimeout(timeoutId);

    if (writeResult === timeoutToken) {
      // The write is still pending. Tell the teacher plainly, with no success
      // sound, no vibration and no guardian email.
      showNotConfirmedCard("Connection is slow or lost. This scan may not be saved. Check the student list before scanning again.");
      // If it lands after all, record that in the console only.
      setDocWrite.then(() => {
        console.log(`Scan write finished after the 10s timeout (${attendanceId}).`);
      }).catch((error) => {
        console.warn("Scan write failed after it timed out:", error);
      });
      return;
    }

    // Read back to get server timestamp for display (only after setDoc resolved)
    const newSnap = await getDoc(attendanceRef);
    if (!newSnap.exists()) {
      showScanMessage("Write succeeded but could not read back. Please check logs.", true);
      playFeedback("error");
      return;
    }

    const newData = newSnap.data();
    const timeStr = formatTimeFromTimestamp(newData.createdAt);
    const typeLabel = type === "time_in" ? "Time In" : "Time Out";
    showResultCard(studentData.studentName, typeLabel, timeStr, lastGuardianName);
    playFeedback("success");

    // Start email notification flow (only after setDoc resolved)
    lastAttendanceId = attendanceId;
    startEmailStatusListener(attendanceId, lastGuardianName);
    requestEmail(attendanceId).then((res) => {
      if (res && res.queued) {
        showEmailStatus("Email queued, will retry automatically", "amber");
      } else if (res && res.persisted === false) {
        showEmailStatus("Email could not be queued. Use Retry in Today's logs.", "amber");
      }
    }).catch(() => {
      showEmailStatus("Email could not be queued. Use Retry in Today's logs.", "amber");
    });

  } catch (error) {
    console.error("Scan handling failed:", error);
    if (navigator.onLine === false) {
      showRejectionCard("You are offline. The scan was not saved; reconnect to the internet, then scan the student again.", "red");
    } else if (error.code === "permission-denied" || (error.message && error.message.includes("permission"))) {
      showRejectionCard("Permission denied. The security rules rejected this scan.", "red");
    } else {
      showRejectionCard("Scan failed. Please try again.", "red");
    }
    playFeedback("error");
  }
}

function formatTimeFromTimestamp(timestamp) {
  if (!timestamp) return "—";
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return date.toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

function showScanMessage(message, isError) {
  scanMessage.textContent = message;
  scanMessage.style.color = isError ? "var(--ds-danger)" : "var(--ds-amber)";
}

function clearScanMessage() {
  scanMessage.textContent = "";
  scanMessage.style.color = "";
}

function showResultCard(studentName, typeLabel, timeStr, guardianName) {
  resultCard.className = "scanner-result-card";
  resultLabel.textContent = "LAST SCAN";
  resultChip.textContent = typeLabel.toUpperCase();
  resultChip.className = typeLabel === "Time In" ? "chip chip--present" : "chip chip--late";
  resultText.textContent = studentName;
  resultTime.textContent = timeStr;
  resultCard.hidden = false;
  emailStatus.hidden = false;
  emailStatus.textContent = "Sending email…";
  emailStatus.style.color = "var(--ds-text-soft)";
}

function showRejectionCard(message, variant) {
  resultCard.className = "scanner-result-card " + (variant === "amber" ? "result-card--rejection-amber" : "result-card--rejection-red");
  resultLabel.textContent = "SCAN REJECTED";
  resultChip.textContent = variant === "amber" ? "WARNING" : "ERROR";
  resultChip.className = variant === "amber" ? "chip chip--late" : "chip chip--absent";
  resultText.textContent = message;
  resultTime.textContent = "";
  resultCard.hidden = false;
  emailStatus.hidden = true;
  emailStatus.textContent = "";
}

function hideResultCard() {
  resultCard.hidden = true;
  emailStatus.hidden = true;
  emailStatus.textContent = "";
}

/**
 * The write is still pending after 10 seconds: the teacher must not assume it
 * saved. Orange, labelled NOT CONFIRMED, no success feedback and no email.
 */
function showNotConfirmedCard(message) {
  resultCard.className = "scanner-result-card result-card--rejection-amber";
  resultLabel.textContent = "NOT CONFIRMED";
  resultChip.textContent = "NOT CONFIRMED";
  resultChip.className = "chip chip--late";
  resultText.textContent = message;
  resultTime.textContent = "";
  resultCard.hidden = false;
  emailStatus.hidden = true;
  emailStatus.textContent = "";
}

/**
 * Create or resume the shared AudioContext.
 * iOS Safari suspends AudioContexts that are not created or resumed inside a
 * user gesture, so the context is primed from tap handlers; playFeedback then
 * reuses it instead of building a new one after the gesture is gone.
 * @returns {AudioContext|null}
 */
function ensureAudioContext() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!sharedAudioCtx) sharedAudioCtx = new Ctor();
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playFeedback(type) {
  if ("vibrate" in navigator) {
    if (type === "success") {
      navigator.vibrate([100, 50, 100]);
    } else if (type === "warning") {
      navigator.vibrate([200, 100, 200]);
    } else {
      navigator.vibrate(300);
    }
  }

  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    const oscillator = ctx.createOscillator();
    const gainNode = ctx.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(ctx.destination);

    if (type === "success") {
      oscillator.frequency.value = 800;
      oscillator.type = "sine";
      gainNode.gain.value = 0.1;
      oscillator.start();
      oscillator.stop(ctx.currentTime + 0.15);
      setTimeout(() => {
        const osc2 = ctx.createOscillator();
        const g2 = ctx.createGain();
        osc2.connect(g2);
        g2.connect(ctx.destination);
        osc2.frequency.value = 1000;
        g2.gain.value = 0.1;
        osc2.start();
        osc2.stop(ctx.currentTime + 0.15);
      }, 150);
    } else if (type === "warning") {
      oscillator.frequency.value = 400;
      oscillator.type = "triangle";
      gainNode.gain.value = 0.1;
      oscillator.start();
      oscillator.stop(ctx.currentTime + 0.3);
    } else {
      oscillator.frequency.value = 200;
      oscillator.type = "sawtooth";
      gainNode.gain.value = 0.1;
      oscillator.start();
      oscillator.stop(ctx.currentTime + 0.4);
    }
  } catch {
    // Audio unavailable or blocked
  }
}

/**
 * Watch the shared notifications Map for the current attendance ID.
 */
function startEmailStatusListener(attendanceId, guardianName) {
  if (emailStatusUnsubscribe) {
    emailStatusUnsubscribe();
    emailStatusUnsubscribe = null;
  }

  let settled = false;
  const timeoutMs = 30000;
  const startTime = Date.now();
  let unsubscribe = null;

  const cleanup = () => {
    if (unsubscribe) {
      unsubscribe();
      if (emailStatusUnsubscribe === unsubscribe) {
        emailStatusUnsubscribe = null;
      }
    }
  };

  const checkStatus = () => {
    if (settled) return;

    const data = notificationsMap.get(attendanceId);
    if (!data) {
      if (Date.now() - startTime > timeoutMs) {
        showEmailStatus("Email status unknown", "amber");
        settled = true;
        cleanup();
      }
      return;
    }

    const status = data.status;

    if (status === "sending") {
      showEmailStatus("Sending email…", "soft");
    } else if (status === "sent") {
      const gText = guardianName ? `Email sent to ${guardianName}` : "Email sent";
      showEmailStatus(`✓ ${gText}`, "green");
      settled = true;
      cleanup();
    } else if (status === "skipped") {
      showEmailStatus("Email skipped (test mode)", "green");
      settled = true;
      cleanup();
    } else if (status === "failed") {
      showEmailStatus("Email failed", "amber");
      settled = true;
      cleanup();
    }
  };

  unsubscribe = subscribeToMaps(checkStatus, () => {
    if (!settled) {
      showEmailStatus("Email status unavailable", "amber");
      settled = true;
      cleanup();
    }
  });
  emailStatusUnsubscribe = unsubscribe;
  if (settled) cleanup();

  setTimeout(() => {
    if (!settled) {
      showEmailStatus("Email status timeout", "amber");
      settled = true;
      cleanup();
    }
  }, timeoutMs);
}

function showEmailStatus(message, variant) {
  emailStatus.textContent = message;
  emailStatus.hidden = false;
  if (variant === "green") {
    emailStatus.style.color = "var(--ds-primary)";
  } else if (variant === "amber") {
    emailStatus.style.color = "#8A4A0B";
  } else {
    emailStatus.style.color = "var(--ds-text-soft)";
  }
}

function startLogsListener() {
  logsUnsubscribe = subscribeToMaps(() => {
    logsBody.replaceChildren();
    const logs = [...attendanceMap].map(([id, data]) => ({ id, ...data }));

    // Sort by createdAt descending (newest first)
    logs.sort((a, b) => {
      const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : 0);
      const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : 0);
      return timeB - timeA;
    });

    if (logs.length === 0) {
      logsEmptyState.hidden = false;
      logsTable.hidden = true;
      return;
    }

    logsEmptyState.hidden = true;
    logsTable.hidden = false;

    for (const log of logs) {
      const row = createLogRowWithEmailStatus(log);
      logsBody.appendChild(row);
    }
  }, () => {
    logsMessage.textContent = "Failed to load today's logs.";
    logsMessage.style.color = "var(--ds-danger)";
    logsEmptyState.hidden = false;
    logsTable.hidden = true;
  });
}

function createLogRowWithEmailStatus(log) {
  const row = document.createElement("tr");

  // Student Name on left
  const nameCell = document.createElement("td");
  nameCell.className = "earlier-name";
  nameCell.textContent = log.studentName || "—";
  row.appendChild(nameCell);

  // Time & Type on right: "7:41 AM - In"
  const timeCell = document.createElement("td");
  timeCell.className = "earlier-time";
  const typeShort = log.type === "time_in" ? "In" : "Out";
  timeCell.textContent = `${formatTimeFromTimestamp(log.createdAt)} - ${typeShort}`;
  row.appendChild(timeCell);

  // Email action / status
  const actionCell = document.createElement("td");
  actionCell.className = "earlier-action";

  const retryButton = document.createElement("button");
  retryButton.type = "button";
  retryButton.className = "btn btn-outline btn-sm";
  retryButton.textContent = "Retry";
  retryButton.style.color = "var(--ds-amber)";
  retryButton.style.borderColor = "var(--ds-amber)";
  retryButton.hidden = true;
  retryButton.addEventListener("click", () => {
    retryButton.disabled = true;
    retryButton.textContent = "Retrying…";
    requestEmail(log.id).finally(() => {
      retryButton.disabled = false;
      retryButton.textContent = "Retry";
    });
  });
  actionCell.appendChild(retryButton);
  row.appendChild(actionCell);

  const updateRetryButton = () => {
    const data = notificationsMap.get(log.id);
    if (!data) {
      retryButton.hidden = false;
      return;
    }
    const status = data.status;
    const attempts = data.attempts || 1;
    const updatedAt = data.updatedAt?.toDate ? data.updatedAt.toDate() : null;

    if (status === "failed") {
      const isStaleSending = status === "sending" && updatedAt && (Date.now() - updatedAt.getTime()) > 125000;
      if (attempts < 3 || isStaleSending) {
        retryButton.hidden = false;
      } else {
        retryButton.hidden = true;
      }
    } else {
      retryButton.hidden = true;
    }
  };
  updateRetryButton();

  return row;
}
