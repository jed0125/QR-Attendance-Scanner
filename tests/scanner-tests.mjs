// tests/scanner-tests.mjs
// Node test for js/scanner.js Batch-B changes:
//  - camera error names mapped to plain teacher instructions (raw error kept
//    in the console),
//  - AudioContext created/resumed from a user tap (shared context),
//  - offline vs other failure in the scan error message,
//  - write logic / duplicate / time-out rules untouched,
//  - no Firestore offline persistence configured anywhere.
// The module's imports are stripped and stubbed, exactly like the source is
// evaluated in tests/reports-tests.mjs.
// Run: node tests/scanner-tests.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
const failures = [];
function check(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else {
    fail++;
    const message = `✗ FAIL: ${label}${detail ? " — " + detail : ""}`;
    failures.push(message);
  }
}

const scannerSource = readFileSync(join(root, "js", "scanner.js"), "utf8").replace(/\r\n/g, "\n");
const configSource = readFileSync(join(root, "js", "firebase-config.js"), "utf8");
const rulesSource = readFileSync(join(root, "firestore.rules"), "utf8");

// --- Static source checks ----------------------------------------------------

// 1. The four camera error names map to plain instructions.
for (const name of ["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError"]) {
  check(
    scannerSource.includes(`${name}:`),
    `camera error ${name} is mapped to plain guidance`
  );
}
check(
  scannerSource.includes("Camera is blocked. Tap the lock icon next to the address, allow Camera, then reload."),
  "NotAllowedError guidance tells the teacher to allow Camera via the lock icon"
);

// 2. Raw error is still logged to the console.
check(
  /function showScannerError\(context, error\) \{\n  console\.error\(\`\$\{context\}:\`, error\);/.test(scannerSource),
  "showScannerError still console.errors the raw error"
);

// 3. Insecure context already maps to a plain instruction.
check(
  scannerSource.includes("The camera needs HTTPS. Open the site using its https:// address."),
  "insecure-context case shows a plain HTTPS instruction"
);

// 4. AudioContext is primed from user taps.
check(
  scannerSource.includes('timeInButton.addEventListener("click", () => { ensureAudioContext(); setMode("time_in"); });'),
  "Time In button primes the AudioContext"
);
check(
  scannerSource.includes('timeOutButton.addEventListener("click", () => { ensureAudioContext(); setMode("time_out"); });'),
  "Time Out button primes the AudioContext"
);
check(
  /cameraSwitchButton\.addEventListener\("click", async \(\) => \{\n  ensureAudioContext\(\);/.test(scannerSource),
  "camera switch button primes the AudioContext"
);
check(
  /studentIdForm\.addEventListener\("submit", async \(event\) => \{\n  event\.preventDefault\(\);\n  ensureAudioContext\(\);/.test(scannerSource),
  "student ID form submit primes the AudioContext"
);
check(
  scannerSource.includes('document.addEventListener("pointerdown", () => { ensureAudioContext(); }, { once: true });'),
  "first tap anywhere on the page primes the AudioContext (once)"
);

// 5. playFeedback reuses the shared context; no per-feedback construction.
check(!scannerSource.includes("new (window.AudioContext"), "playFeedback no longer constructs AudioContext per beep");
check(scannerSource.includes("const ctx = ensureAudioContext();"), "playFeedback uses the shared AudioContext");

// 6. Vibration stays guarded.
check(/if \("vibrate" in navigator\) \{/.test(scannerSource), "vibration stays behind the \"vibrate\" in navigator guard");

// 7. Offline branch present, before the permission branch, in the catch.
check(
  /if \(navigator\.onLine === false\) \{\n\s+showRejectionCard\("You are offline\./.test(scannerSource),
  "offline failure shows a clear offline message (navigator.onLine === false)"
);

// 8. Write logic / duplicate / time-out rules untouched.
check(
  scannerSource.includes("const setDocWrite = setDoc(attendanceRef, {")
    && scannerSource.includes("await Promise.race([setDocWrite, timeoutPromise])"),
  "attendance write is bounded by the timeout"
);
check(scannerSource.includes('showRejectionCard(`Already ${label} today at ${timeStr}`, "amber");'), "duplicate scan rejection unchanged");
check(scannerSource.includes('showRejectionCard("No time in recorded today", "amber");'), "time-out-before-time-in rule unchanged");
check(scannerSource.includes("const attendanceSnap = await getDoc(attendanceRef);"), "duplicate check still reads the doc before writing");
check(!rulesSource.includes("allow update, delete: if true"), "firestore.rules still denies attendance update/delete");

// 9. No offline persistence anywhere (basis of the mid-scan finding).
check(
  configSource.includes("export const db = getFirestore(app);"),
  "firebase-config.js uses plain getFirestore(app) (no persistence options)"
);
check(
  !configSource.includes("persistentLocalCache") && !configSource.includes("enableIndexedDbPersistence") && !configSource.includes("initializeFirestore"),
  "no offline persistence is configured in firebase-config.js"
);

// --- Behavioral: evaluate the module with stubs ------------------------------

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.textContent = "";
    this.hidden = false;
    this.className = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
  }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute() {}
  getAttribute() { return null; }
  addEventListener() {}
  removeEventListener() {}
  click() {}
}

const elements = new Map();
const fakeDoc = {
  createElement: (tag) => new FakeElement(tag),
  querySelector: (sel) => {
    if (!elements.has(sel)) elements.set(sel, new FakeElement("div"));
    return elements.get(sel);
  },
  querySelectorAll: () => [],
  addEventListener: () => {},
  body: new FakeElement("body"),
  visibilityState: "visible"
};

class FakeGainNode {
  constructor() { this.gain = { value: 0 }; }
  connect() {}
}
class FakeOscillator {
  constructor() { this.frequency = { value: 0 }; this.type = ""; this.started = false; this.stopped = false; }
  connect() {}
  start() { this.started = true; }
  stop() { this.stopped = true; }
}
class FakeAudioContext {
  constructor() {
    this.state = "suspended";
    this.destination = {};
    this.currentTime = 0;
    this.resumeCalls = 0;
    FakeAudioContext.instances.push(this);
  }
  resume() { this.resumeCalls++; this.state = "running"; return Promise.resolve(); }
  createOscillator() { return new FakeOscillator(); }
  createGain() { return new FakeGainNode(); }
}
FakeAudioContext.instances = [];

let vibrateCalls = [];
// Node's real navigator object is patchable; scanner.js reads navigator.onLine
// and "vibrate" in navigator.
Object.defineProperty(navigator, "onLine", { value: true, configurable: true });

const errorCalls = [];
const realConsoleError = console.error;
console.error = (...args) => { errorCalls.push(args); };

const stripped = scannerSource.replace(/^import .*$/gm, "");
const factory = new Function(
  "getFirestore", "doc", "getDoc", "setDoc", "serverTimestamp",
  "getAuth", "onAuthStateChanged", "app",
  "initAuthGuard", "getCurrentStaff", "hidePageContent", "showPageContent", "signOutAndRedirect",
  "initStaffNav",
  "requestEmail",
  "attendanceMap", "initEmailSweeper", "stopEmailSweeper", "subscribeToMaps", "getNotificationByAttendanceId",
  "setSchoolNameFromSettings", "deriveScanNotification", "isNoClassLogDay",
  "getSchoolSettings", "initSchoolSettings",
  "document", "window",
  stripped + `
  return {
    showScannerError,
    playFeedback,
    ensureAudioContext,
    handleScanResult,
    CAMERA_ERROR_GUIDANCE
  };`
);

const studentSnap = { exists: () => true, data: () => ({ approved: true, studentName: "Alex Example", guardianEmail: "parent@example.com", guardianName: "Pat Example", status: "active" }) };
const emptySnap = { exists: () => false, data: () => ({}) };
let getDocCalls = 0;
let setDocCalls = 0;
let setDocError = null;

const winStub = {
  isSecureContext: true,
  location: { protocol: "https:", hostname: "example" },
  Html5Qrcode: undefined,
  AudioContext: FakeAudioContext,
  webkitAudioContext: FakeAudioContext,
  addEventListener: () => {}
};

const mod = factory(
  () => ({}),                                  // getFirestore
  () => ({}),                                  // doc
  async () => { getDocCalls++; return getDocCalls === 1 ? studentSnap : emptySnap; }, // getDoc
  async () => { setDocCalls++; if (setDocError) throw setDocError; },                 // setDoc
  () => ({}),                                  // serverTimestamp
  () => ({}),                                  // getAuth
  () => ({}),                                  // onAuthStateChanged
  {},                                          // app
  () => Promise.resolve({ uid: "t1", name: "T", role: "admin" }), // initAuthGuard
  () => ({ uid: "t1", name: "T", role: "admin" }), // getCurrentStaff
  () => {},                                    // hidePageContent
  () => {},                                    // showPageContent
  () => {},                                    // signOutAndRedirect
  () => {},                                    // initStaffNav
  () => Promise.resolve({ queued: true }),     // requestEmail
  new Map(),                                   // attendanceMap
  () => {},                                    // initEmailSweeper
  () => {},                                    // stopEmailSweeper
  () => () => {},                              // subscribeToMaps
  () => null,                                  // getNotificationByAttendanceId
  () => {},                                    // setSchoolNameFromSettings
  () => null,                                  // deriveScanNotification
  () => false,                                 // isNoClassLogDay
  () => ({ schoolDays: [1, 2, 3, 4, 5], holidays: [], lateAfter: "08:00", absentAfter: "10:00", earlyDepartureBefore: "" }), // getSchoolSettings
  () => Promise.resolve({ schoolName: "Test School" }), // initSchoolSettings
  fakeDoc,                                     // document
  winStub                                      // window
);
await Promise.resolve();
await new Promise((r) => setTimeout(r, 50));
// console.error stays stubbed until after the error-mapping tests below;
// it is restored at the end of the file.

const scanMessageEl = fakeDoc.querySelector("#scan-message");
const resultTextEl = fakeDoc.querySelector("#result-text");

// --- Behavioral assertions ---------------------------------------------------

// 10. Mapped camera errors show plain guidance, raw error still logged.
const errNames = ["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError"];
const expectedTexts = [
  "Camera is blocked. Tap the lock icon next to the address, allow Camera, then reload.",
  "No camera found on this device. Connect a camera and reload.",
  "The camera is busy or could not be opened. Close other apps using the camera and reload.",
  "This camera does not meet the app's requirements. Tap Switch camera, or reload the page."
];
errNames.forEach((name, i) => {
  errorCalls.length = 0;
  mod.showScannerError("Unable to start camera", new DOMException("raw detail", name));
  check(
    scanMessageEl.textContent === expectedTexts[i],
    `${name} shows plain instruction: "${scanMessageEl.textContent}"`
  );
  check(
    !scanMessageEl.textContent.includes("DOMException") && !scanMessageEl.textContent.includes("raw detail"),
    `${name} hides technical details from the teacher`
  );
  check(
    errorCalls.length >= 1 && String(errorCalls[0][1]).includes("raw detail"),
    `${name} raw error still goes to the console`
  );
});

// 11. Unmapped errors keep the technical fallback.
errorCalls.length = 0;
mod.showScannerError("Unable to start camera", new TypeError("boom"));
check(
  scanMessageEl.textContent.includes("TypeError") && scanMessageEl.textContent.includes("boom"),
  "unmapped error still shows context, name and message"
);

// 12. AudioContext primed on tap, shared across beeps.
mod.ensureAudioContext();
check(FakeAudioContext.instances.length === 1, "first tap creates exactly one AudioContext");
check(FakeAudioContext.instances[0].resumeCalls === 1, "suspended context is resumed on the tap");
const before = FakeAudioContext.instances.length;
mod.playFeedback("success");
mod.playFeedback("warning");
mod.playFeedback("error");
check(FakeAudioContext.instances.length === before, "playFeedback reuses the shared AudioContext (no new instance per beep)");
check(FakeAudioContext.instances[0].resumeCalls === 1, "resume not repeated for every beep");

// 13. Vibration guard: vibrate only called when present.
navigator.vibrate = (p) => { vibrateCalls.push(p); return true; };
mod.playFeedback("success");
check(
  JSON.stringify(vibrateCalls[vibrateCalls.length - 1]) === JSON.stringify([100, 50, 100]),
  "success still vibrates [100,50,100] when vibrate exists"
);
delete navigator.vibrate;
let vibrateThrew = false;
try { mod.playFeedback("error"); } catch { vibrateThrew = true; }
check(!vibrateThrew && vibrateCalls.length === 1, "no vibrate call (and no throw) when navigator.vibrate is absent");

// 14. No AudioContext at all → silent, no crash.
const savedCtor = winStub.AudioContext;
winStub.AudioContext = undefined;
winStub.webkitAudioContext = undefined;
let audioThrew = false;
try { mod.playFeedback("warning"); } catch { audioThrew = true; }
check(!audioThrew, "playFeedback is a no-op when AudioContext is unavailable");
winStub.AudioContext = savedCtor;
winStub.webkitAudioContext = savedCtor;

// 15. Mid-scan connection drop, device reports offline → clear offline message.
getDocCalls = 0;
setDocCalls = 0;
setDocError = new Error("simulated network drop during write");
Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
await mod.handleScanResult("123e4567-e89b-42d3-a456-426614174000");
check(setDocCalls === 0, "offline status prevents an attendance write");
check(
  resultTextEl.textContent.includes("offline") && resultTextEl.textContent.includes("not saved"),
  `offline message shown: "${resultTextEl.textContent}"`
);

// 16. Same failure but navigator.onLine true → generic message, not the offline one.
Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
getDocCalls = 0;
setDocCalls = 0;
setDocError = new Error("simulated network drop during write");
await mod.handleScanResult("123e4567-e89b-42d3-a456-426614174000");
check(
  resultTextEl.textContent === "Scan failed. Please try again.",
  `non-offline failure keeps the generic message: "${resultTextEl.textContent}"`
);

// 17. Permission-denied path still works after the offline branch.
getDocCalls = 0;
setDocCalls = 0;
setDocError = Object.assign(new Error("missing or insufficient permissions"), { code: "permission-denied" });
await mod.handleScanResult("123e4567-e89b-42d3-a456-426614174000");
check(
  resultTextEl.textContent.includes("Permission denied"),
  "permission-denied scans still show the rules message"
);

console.error = realConsoleError;
if (failures.length > 0) {
  console.error("\nFailing assertions:");
  failures.forEach((failure) => console.error(failure));
}
console.log(`\nScanner test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
