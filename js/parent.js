import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { getFirestore, collection, query, where, getDocs, onSnapshot, orderBy, limit, doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import {
  DEFAULT_SETTINGS,
  todayLogDay,
  getDayStatus,
  summarize,
  getMonthLogDayRange,
  formatLogDay,
  formatManilaTime,
  getStatusDisplay,
  logDayFromMillis
} from "./school-calendar.js";
import { maskEmail, setSchoolNameFromSettings } from "./site-config.js";
import { ensureParentProfile } from "./parent-profile.js";
import {
  DEFAULT_PARENT_PREFS,
  normalizeParentPrefs,
  NOTIFICATION_TYPE_LABELS,
  getParentTodayDisplay
} from "./alert-events.js";

const auth = getAuth(app);
const db = getFirestore(app);

const parentEmailEl = document.querySelector("#parent-email");
const signoutButton = document.querySelector("#signout-button");
const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const statusMessage = document.querySelector("#status-message");
const childSwitcher = document.querySelector("#child-switcher");
const childSelect = document.querySelector("#child-select");
const childPillNav = document.querySelector("#child-pill-nav");
const tabNav = document.querySelector("#tab-nav");
const tabButtons = document.querySelectorAll(".tab-button");
const tabPanels = {
  today: document.querySelector("#panel-today"),
  history: document.querySelector("#panel-history"),
  summary: document.querySelector("#panel-summary"),
  notifications: document.querySelector("#panel-notifications"),
  announcements: document.querySelector("#panel-announcements"),
  preferences: document.querySelector("#panel-preferences")
};
const todayContainer = document.querySelector("#today-container");
const todayEmpty = document.querySelector("#today-empty");
const historyBody = document.querySelector("#history-body");
const historyEmpty = document.querySelector("#history-empty");
const monthDisplay = document.querySelector("#month-display");
const prevMonthBtn = document.querySelector("#prev-month");
const nextMonthBtn = document.querySelector("#next-month");
const summaryGrid = document.querySelector("#summary-grid");
const lateDatesList = document.querySelector("#late-dates");
const absentDatesList = document.querySelector("#absent-dates");
const notificationList = document.querySelector("#notification-list");
const notificationEmpty = document.querySelector("#notification-empty");
const postsList = document.querySelector("#posts-list");
const postsEmpty = document.querySelector("#posts-empty");
const postsBadge = document.querySelector("#posts-unread-badge");
const prefsMessage = document.querySelector("#prefs-message");
const pushMessage = document.querySelector("#push-message");
const installAppButton = document.querySelector("#install-app-button");
const prefInputs = document.querySelectorAll("input[data-pref]");
const emptyState = document.querySelector("#empty-state");

let currentEmail = null;
let currentUser = null;
let students = [];
let currentStudentIndex = 0;
let settings = { ...DEFAULT_SETTINGS };
let attendanceUnsubscribe = null;
let historyUnsubscribe = null;
let notificationUnsubscribe = null;
let currentMonth = new Date().getMonth();
let currentYear = new Date().getFullYear();
let parentDocRef = null;
let parentPrefs = { ...DEFAULT_PARENT_PREFS };
let prefsSaving = false;
let pushBusy = false;
let devicePushRegistered = false;
let deferredInstallPrompt = null;
let todayRefreshTimer = null;

const DEVICE_ALERTS_BLOCKED_MESSAGE =
  "Push notifications are blocked by your browser or ad blocker. Turn it off for this site to enable them.";
let deviceAlertsModule = null;
let deviceAlertsLoadError = null;
let deviceAlertsLoadPromise = null;
let familyPostsModule = null;
let familyPostsLoadError = null;
let familyPostsLoadPromise = null;

function loadDeviceAlertsModule() {
  if (deviceAlertsModule) return Promise.resolve(deviceAlertsModule);
  if (!deviceAlertsLoadPromise) {
    deviceAlertsLoadPromise = (async () => {
      try {
        const module = await import("./device-alerts.js");
        deviceAlertsModule = module;
        return module;
      } catch (error) {
        deviceAlertsLoadError = error || new Error("device-alerts module failed to load");
        deviceAlertsModule = null;
        const code = (error && (error.code || error.name || error.message)) || "module_load_error";
        console.warn(`Device alerts module blocked or unavailable (${code}):`, error);
        return null;
      }
    })();
  }
  return deviceAlertsLoadPromise;
}

function markDeviceAlertsUnavailable() {
  devicePushRegistered = false;
  renderPreferences();
  showPushMessage(DEVICE_ALERTS_BLOCKED_MESSAGE, true);
}

function loadFamilyPostsModule() {
  if (familyPostsModule) return Promise.resolve(familyPostsModule);
  if (!familyPostsLoadPromise) {
    familyPostsLoadPromise = (async () => {
      try {
        const module = await import("./family-posts.js");
        familyPostsModule = module;
        return module;
      } catch (error) {
        familyPostsLoadError = error || new Error("family posts module failed to load");
        familyPostsModule = null;
        const code = (error && (error.code || error.name || error.message)) || "module_load_error";
        console.warn(`Announcements module blocked or unavailable (${code}):`, error);
        return null;
      }
    })();
  }
  return familyPostsLoadPromise;
}

async function refreshAnnouncements({ markSeen = false } = {}) {
  const module = await loadFamilyPostsModule();
  if (!module) {
    if (postsList) postsList.replaceChildren();
    if (postsEmpty) {
      postsEmpty.textContent = "Announcements are unavailable right now.";
      postsEmpty.hidden = false;
    }
    return;
  }
  try {
    await module.loadFamilyPosts({
      db,
      students,
      listEl: postsList,
      emptyEl: postsEmpty,
      badgeEl: postsBadge
    });
    if (markSeen) {
      module.markFamilyPostsSeen({ badgeEl: postsBadge });
    }
  } catch (error) {
    console.warn("Announcements load failed:", error);
    if (postsList) postsList.replaceChildren();
    if (postsEmpty) {
      postsEmpty.textContent = "Unable to load announcements right now.";
      postsEmpty.hidden = false;
    }
  }
}

// Hide page content until auth resolves
document.body.style.visibility = "hidden";

// Start the optional device-alerts module load early. A blocked/failed load is
// caught inside loadDeviceAlertsModule() and must never stop the portal.
void loadDeviceAlertsModule().then((module) => {
  if (!module) markDeviceAlertsUnavailable();
}).catch((error) => {
  console.warn("Device alerts UI update skipped:", error);
});

// Start the optional announcements module load early. A blocked/failed load
// is caught inside loadFamilyPostsModule() and must never stop the portal.
void loadFamilyPostsModule();

// Guard: wait for auth state
onAuthStateChanged(auth, async (user) => {
  if (!user || !user.emailVerified || !user.email) {
    location.href = "parent-login.html";
    return;
  }

  currentUser = user;
  currentEmail = user.email.toLowerCase();
  const maskedEmail = maskEmail(currentEmail);
  parentEmailEl.textContent = maskedEmail.includes("\u2022") ? maskedEmail : "\u2014";
  document.body.style.visibility = "";
  mainContent.hidden = false;
  pageFooter.hidden = false;

  await ensureParentDocument(user);
  renderPreferences();
  await loadSettings();
  await loadStudents();
  startTodayRefreshTimer();
  if (students.length > 0 && location.hash !== "#announcements") {
    void refreshAnnouncements();
  }
  void refreshPushState(currentUser);
});

// Open the deep-linked announcements tab if the hash changes while loaded.
window.addEventListener("hashchange", () => {
  if (location.hash === "#announcements" && !tabNav.hidden) {
    switchTab("announcements");
  }
});

// Sign out handler
signoutButton.addEventListener("click", async () => {
  signoutButton.disabled = true;
  cleanupListeners();
  try {
    await signOut(auth);
    location.href = "parent-login.html";
  } catch (error) {
    console.error("Unable to sign out parent:", error);
    showStatus("Unable to sign out right now. Please try again.", true);
    signoutButton.disabled = false;
  }
});

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "var(--ds-danger)" : "var(--ds-primary)";
}

function clearStatus() {
  statusMessage.textContent = "";
}

function cleanupListeners() {
  if (attendanceUnsubscribe) {
    attendanceUnsubscribe();
    attendanceUnsubscribe = null;
  }
  if (historyUnsubscribe) {
    historyUnsubscribe();
    historyUnsubscribe = null;
  }
  if (notificationUnsubscribe) {
    notificationUnsubscribe();
    notificationUnsubscribe = null;
  }
}

window.addEventListener("pagehide", () => {
  cleanupListeners();
  if (todayRefreshTimer) {
    clearInterval(todayRefreshTimer);
    todayRefreshTimer = null;
  }
});

// Create parents/{uid} on first parent login and load saved preferences.
async function ensureParentDocument(user) {
  parentDocRef = doc(db, "parents", user.uid);
  const result = await ensureParentProfile({ uid: user.uid, email: currentEmail });
  if (result.ok) {
    parentPrefs = normalizeParentPrefs(result.prefs);
    return result;
  }

  parentPrefs = { ...DEFAULT_PARENT_PREFS };
  const code = result.code || "unknown";
  console.error(`Unable to initialize parent profile (${code}):`, result.message);
  showPushMessage(
    `Could not create your parent profile (${code}). Push alerts are unavailable until this is fixed.`,
    true
  );
  return result;
}

function pushErrorText(message, code) {
  const base = message || "Push notifications could not be updated. Please try again.";
  return code ? `${base} (${code})` : base;
}

function renderPreferences() {
  prefInputs.forEach((input) => {
    const key = input.dataset.pref;
    if (!key) return;
    if (key === "push") {
      // Reflect whether THIS device is registered, not the account-level pref.
      const alertsBlocked = Boolean(deviceAlertsLoadError);
      input.checked = alertsBlocked ? false : devicePushRegistered;
      input.disabled = prefsSaving || pushBusy || alertsBlocked;
      return;
    }
    input.checked = parentPrefs[key] === true;
    input.disabled = prefsSaving;
  });
}

function readPreferencesFromControls() {
  const next = { ...parentPrefs };
  prefInputs.forEach((input) => {
    const key = input.dataset.pref;
    if (!key || key === "push") return;
    next[key] = Boolean(input.checked);
  });
  // Push is managed by the per-device enable/disable flow; keep the stored value.
  next.push = parentPrefs.push === true;
  return normalizeParentPrefs(next);
}

function showPushMessage(message, isError = false) {
  if (!pushMessage) return;
  pushMessage.textContent = message || "";
  pushMessage.style.color = isError ? "#b42318" : "var(--color-text-muted)";
}

async function saveParentPrefs(nextPrefs) {
  if (!parentDocRef) return { ok: false, code: "no_parent_doc" };
  const previous = parentPrefs;
  parentPrefs = normalizeParentPrefs(nextPrefs);
  renderPreferences();
  try {
    await setDoc(parentDocRef, {
      prefs: parentPrefs,
      updatedAt: serverTimestamp()
    }, { merge: true });
    return { ok: true };
  } catch (error) {
    const code = (error && (error.code || error.name)) || "save_failed";
    console.error(`Unable to save parent preferences (${code}):`, error);
    parentPrefs = previous;
    renderPreferences();
    return { ok: false, code };
  }
}

async function handlePushToggleChange(event) {
  const input = event.currentTarget;
  const wantEnable = input.checked;
  if (pushBusy || !currentUser) {
    renderPreferences();
    return;
  }
  pushBusy = true;
  renderPreferences();
  try {
    const alerts = await loadDeviceAlertsModule();
    if (!alerts) {
      markDeviceAlertsUnavailable();
      return;
    }
    if (wantEnable) {
      const capability = alerts.getPushCapability();
      if (!capability.supported) {
        showPushMessage(pushErrorText(capability.message, capability.code), true);
        return;
      }
      showPushMessage("Enabling push notifications on this device…");
      const result = await alerts.enablePushDevice({ uid: currentUser.uid, email: currentEmail });
      if (!result.ok) {
        devicePushRegistered = false;
        showPushMessage(pushErrorText(result.message, result.code), true);
        return;
      }
      devicePushRegistered = true;
      renderPreferences();
      const saved = await saveParentPrefs({ ...parentPrefs, push: true });
      if (!saved.ok) {
        showPushMessage(pushErrorText("This device was registered, but your account preference could not be saved.", saved.code), true);
        return;
      }
      showPushMessage("Push notifications enabled on this device.");
    } else {
      showPushMessage("Disabling push notifications on this device…");
      const result = await alerts.disablePushDevice({ uid: currentUser.uid });
      // This device is unregistered even if a cleanup step warned, so the
      // checkbox must never stay stuck in the checked state.
      devicePushRegistered = false;
      renderPreferences();
      if (!result.ok) {
        showPushMessage(pushErrorText(result.message, result.code), true);
        return;
      }
      const nextPushPref = result.remainingDevices === null
        ? parentPrefs.push === true
        : result.remainingDevices > 0;
      const saved = await saveParentPrefs({ ...parentPrefs, push: nextPushPref });
      if (!saved.ok) {
        showPushMessage(pushErrorText("This device was removed, but your account preference could not be saved.", saved.code), true);
        return;
      }
      if (result.warning) {
        showPushMessage(`Push notifications disabled on this device. ${result.warning}`, true);
        return;
      }
      showPushMessage(result.remainingDevices > 0
        ? "Push notifications disabled on this device. Other devices are still registered."
        : "Push notifications disabled on this device.");
    }
  } finally {
    pushBusy = false;
    renderPreferences();
  }
}

async function refreshPushState(user) {
  if (!user) return;
  try {
    const alerts = await loadDeviceAlertsModule();
    if (!alerts) {
      markDeviceAlertsUnavailable();
      return;
    }
    if (!alerts.getPushCapability().supported) {
      devicePushRegistered = false;
      renderPreferences();
      return;
    }
    const result = await alerts.refreshDeviceLastSeen({ uid: user.uid });
    devicePushRegistered = Boolean(result && result.registered);
    renderPreferences();
    if (!devicePushRegistered && result && result.code === "permission_denied" && parentPrefs.push === true) {
      showPushMessage("Notifications are blocked for this site in your browser settings. Allow notifications so this device can receive push alerts.", true);
    }
  } catch (error) {
    const code = (error && (error.code || error.name)) || "error";
    console.warn(`Push state refresh skipped (${code}):`, error);
  }
}

async function savePreferences() {
  if (prefsSaving || !parentDocRef) return;
  const nextPrefs = readPreferencesFromControls();
  prefsSaving = true;
  parentPrefs = nextPrefs;
  renderPreferences();
  if (prefsMessage) {
    prefsMessage.textContent = "Saving preferences…";
    prefsMessage.style.color = "var(--color-text-muted)";
  }
  try {
    await setDoc(parentDocRef, {
      prefs: nextPrefs,
      updatedAt: serverTimestamp()
    }, { merge: true });
    if (prefsMessage) {
      prefsMessage.textContent = "Preferences saved.";
      prefsMessage.style.color = "#28745e";
    }
  } catch (error) {
    console.error("Unable to save parent preferences:", error);
    if (prefsMessage) {
      prefsMessage.textContent = "Could not save preferences. Please try again.";
      prefsMessage.style.color = "#b42318";
    }
  } finally {
    prefsSaving = false;
    renderPreferences();
  }
}

prefInputs.forEach((input) => {
  if (input.dataset.pref === "push") {
    input.addEventListener("change", handlePushToggleChange);
    return;
  }
  input.addEventListener("change", savePreferences);
});

// Android/Chrome install prompt: show the Install button only when the browser
// fires beforeinstallprompt (i.e. the PWA is installable and not yet installed).
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (installAppButton) installAppButton.hidden = false;
});

if (installAppButton) {
  installAppButton.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    installAppButton.disabled = true;
    try {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
    } catch (error) {
      console.warn("Install prompt failed:", error);
    }
    deferredInstallPrompt = null;
    installAppButton.disabled = false;
    installAppButton.hidden = true;
  });
}

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  if (installAppButton) installAppButton.hidden = true;
  showPushMessage("App installed. Open it from your Home Screen for the full experience.");
});

function startTodayRefreshTimer() {
  if (todayRefreshTimer) clearInterval(todayRefreshTimer);
  todayRefreshTimer = setInterval(() => {
    if (document.visibilityState === "hidden") return;
    if (currentStudentIndex >= students.length) return;
    if (tabPanels.today.hidden) return;
    if (attendanceUnsubscribe) {
      attendanceUnsubscribe();
      attendanceUnsubscribe = null;
    }
    void loadTodayAttendance();
  }, 60_000);
}

async function updateManifestNameIfAvailable(schoolName) {
  const alerts = await loadDeviceAlertsModule();
  if (!alerts || typeof alerts.updateManifestName !== "function") return;
  try {
    await alerts.updateManifestName(schoolName);
  } catch (error) {
    console.warn("Manifest name update skipped:", error);
  }
}

// Load school settings
async function loadSettings() {
  try {
    const settingsRef = doc(db, "settings", "school");
    const snap = await getDoc(settingsRef);
    if (snap.exists()) {
      settings = { ...DEFAULT_SETTINGS, ...snap.data() };
    } else {
      settings = { ...DEFAULT_SETTINGS };
    }
  } catch (error) {
    console.error("Failed to load settings:", error);
    settings = { ...DEFAULT_SETTINGS };
  }
  setSchoolNameFromSettings(settings);
  void updateManifestNameIfAvailable(settings.schoolName);
}

// Load approved children for this guardian
async function loadStudents() {
  showStatus("Loading your children…");
  try {
    const studentsQuery = query(
      collection(db, "students"),
      where("guardianEmail", "==", currentEmail),
      where("approved", "==", true)
    );
    const studentsSnapshot = await getDocs(studentsQuery);
    students = studentsSnapshot.docs
      .map((studentDoc) => ({ id: studentDoc.id, ...studentDoc.data() }))
      .sort((a, b) => (a.studentName || "").localeCompare(b.studentName || ""));

    if (students.length === 0) {
      emptyState.hidden = false;
      childSwitcher.hidden = true;
      tabNav.hidden = true;
      Object.values(tabPanels).forEach(p => p.hidden = true);
      clearStatus();
      return;
    }

    emptyState.hidden = true;

    // Populate child switcher as pill buttons
    if (childPillNav) {
      childPillNav.replaceChildren();
      students.forEach((student, index) => {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "child-pill" + (index === 0 ? " active" : "");
        pill.textContent = student.studentName + (student.status === "withdrawn" ? " (Withdrawn)" : "");
        pill.addEventListener("click", () => switchChild(index));
        childPillNav.appendChild(pill);
      });
    }

    childSwitcher.hidden = students.length <= 1;
    tabNav.hidden = false;

    // Load first child
    currentStudentIndex = 0;
    await switchChild(0);

    // Set up tab handlers
    tabButtons.forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Deep link from a post push notification (/parent.html#announcements).
    if (location.hash === "#announcements") {
      switchTab("announcements");
    }

    // Set up month navigation
    prevMonthBtn.addEventListener("click", () => navigateMonth(-1));
    nextMonthBtn.addEventListener("click", () => navigateMonth(1));

    clearStatus();
  } catch (error) {
    console.error("Unable to load parent students:", error);
    emptyState.hidden = true;
    showStatus("Your children could not be loaded. Please refresh the page.", true);
  }
}

async function switchChild(index) {
  if (index < 0 || index >= students.length) return;
  currentStudentIndex = index;

  if (childPillNav) {
    const pills = childPillNav.querySelectorAll(".child-pill");
    pills.forEach((p, i) => {
      p.classList.toggle("active", i === index);
    });
  }

  cleanupListeners();
  await loadTodayAttendance();
  await loadHistoryAttendance();
  await loadSummaryAttendance();
  await loadNotificationHistory();
}

function switchTab(tabName) {
  tabButtons.forEach(btn => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });

  Object.entries(tabPanels).forEach(([key, panel]) => {
    panel.hidden = key !== tabName;
  });

  if (tabName === "announcements") {
    void refreshAnnouncements({ markSeen: true });
  }
}

function navigateMonth(delta) {
  currentMonth += delta;
  if (currentMonth < 0) {
    currentMonth = 11;
    currentYear--;
  } else if (currentMonth > 11) {
    currentMonth = 0;
    currentYear++;
  }
  loadHistoryAttendance();
  loadSummaryAttendance();
}

function getCurrentStudent() {
  return students[currentStudentIndex];
}

function getApprovedLogDay(student) {
  if (student.approvedAt) {
    const millis = student.approvedAt.toMillis ? student.approvedAt.toMillis() : (student.approvedAt.seconds ? student.approvedAt.seconds * 1000 : 0);
    if (millis) return Math.floor((millis + 8 * 3600 * 1000) / (24 * 3600 * 1000));
  }
  if (student.createdAt) {
    const millis = student.createdAt.toMillis ? student.createdAt.toMillis() : (student.createdAt.seconds ? student.createdAt.seconds * 1000 : 0);
    if (millis) return Math.floor((millis + 8 * 3600 * 1000) / (24 * 3600 * 1000));
  }
  return 0;
}

// Load today's attendance for the current child
async function loadTodayAttendance() {
  const student = getCurrentStudent();
  if (!student) return;

  const logDay = todayLogDay();
  const approvedLogDay = getApprovedLogDay(student);
  const nowMillis = Date.now();

  const attendanceQuery = query(
    collection(db, "attendance"),
    where("guardianEmail", "==", currentEmail),
    where("studentId", "==", student.id),
    where("logDay", "==", logDay)
  );

  todayContainer.replaceChildren();
  todayEmpty.hidden = true;

  attendanceUnsubscribe = onSnapshot(attendanceQuery, (snapshot) => {
    const attendanceDocs = [];
    snapshot.forEach(docSnap => attendanceDocs.push({ id: docSnap.id, ...docSnap.data() }));

    // Compute withdrawnLogDay from statusChangedAt if student is withdrawn
    let withdrawnLogDay = null;
    if (student.status === "withdrawn" && student.statusChangedAt) {
      const millis = student.statusChangedAt.toMillis
        ? student.statusChangedAt.toMillis()
        : (student.statusChangedAt.seconds ? student.statusChangedAt.seconds * 1000 : 0);
      if (millis) withdrawnLogDay = logDayFromMillis(millis);
    }

    const timeInDoc = attendanceDocs.find(d => d.type === "time_in");
    const timeOutDoc = attendanceDocs.find(d => d.type === "time_out");
    const timeInMillis = timeInDoc?.createdAt?.toMillis
      ? timeInDoc.createdAt.toMillis()
      : (timeInDoc?.createdAt?.seconds ? timeInDoc.createdAt.seconds * 1000 : null);
    const timeOutMillis = timeOutDoc?.createdAt?.toMillis
      ? timeOutDoc.createdAt.toMillis()
      : (timeOutDoc?.createdAt?.seconds ? timeOutDoc.createdAt.seconds * 1000 : null);

    const status = getDayStatus({
      logDay,
      settings,
      approvedLogDay,
      withdrawnLogDay,
      timeInMillis,
      timeOutMillis,
      nowMillis: Date.now()
    });

    renderTodayStatus(student, attendanceDocs, status);
  }, (error) => {
    console.error("Today attendance listener error:", error);
    todayEmpty.hidden = false;
    todayEmpty.textContent = "Unable to load today's attendance.";
  });
}

function renderTodayStatus(student, attendanceDocs, status) {
  todayContainer.replaceChildren();
  todayEmpty.hidden = true;

  const card = document.createElement("article");
  card.className = "card parent-today-card";

  const headerRow = document.createElement("div");
  headerRow.className = "parent-today-header";

  const nameEl = document.createElement("h3");
  nameEl.className = "parent-today-name";
  nameEl.textContent = student.studentName;
  if (student.gradeSection) {
    const gradeEl = document.createElement("span");
    gradeEl.className = "parent-today-grade";
    gradeEl.textContent = ` — ${student.gradeSection}`;
    nameEl.appendChild(gradeEl);
  }
  headerRow.appendChild(nameEl);

  const hasTimeOut = attendanceDocs.some(d => d.type === "time_out");
  const display = getParentTodayDisplay({ status: status.status, hasTimeOut });
  const chip = document.createElement("span");
  chip.className = `chip ${display.className}`;
  chip.textContent = display.text;
  if (student.status !== "withdrawn") {
    headerRow.appendChild(chip);
  }

  // Show only a "Withdrawn" label for withdrawn children (no Absent chip).
  if (student.status === "withdrawn") {
    const withdrawnChip = document.createElement("span");
    withdrawnChip.className = "chip chip--withdrawn parent-withdrawn-chip";
    withdrawnChip.textContent = "Withdrawn";
    headerRow.appendChild(withdrawnChip);
  }

  card.appendChild(headerRow);

  // Time details
  if (attendanceDocs.length > 0) {
    const detailsEl = document.createElement("div");
    detailsEl.className = "parent-today-details";

    attendanceDocs.forEach(att => {
      const item = document.createElement("div");
      const isTimeIn = att.type === "time_in";
      item.className = isTimeIn
        ? "parent-today-detail parent-today-detail--in"
        : "parent-today-detail parent-today-detail--out";
      const typeLabel = isTimeIn ? "Time In" : "Time Out";
      const timeStr = formatManilaTime(att.createdAt?.toMillis ? att.createdAt.toMillis() : (att.createdAt?.seconds ? att.createdAt.seconds * 1000 : 0));
      item.textContent = `${typeLabel}: ${timeStr}`;
      detailsEl.appendChild(item);
    });

    if (status.missingTimeOut) {
      const note = document.createElement("div");
      note.className = "parent-today-timeout-note";
      note.textContent = "⚠️ No time-out recorded";
      detailsEl.appendChild(note);
    }

    card.appendChild(detailsEl);
  } else {
    const noScans = document.createElement("p");
    noScans.className = "parent-today-empty";
    noScans.textContent = "No check-in or check-out scans recorded for today yet.";
    card.appendChild(noScans);
  }

  todayContainer.appendChild(card);
}

// Load history attendance for the current child and month
async function loadHistoryAttendance() {
  const student = getCurrentStudent();
  if (!student) return;

  const { firstLogDay, lastLogDay } = getMonthLogDayRange(currentYear, currentMonth);
  monthDisplay.textContent = new Date(currentYear, currentMonth, 1).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "long"
  });

  historyBody.replaceChildren();
  historyEmpty.hidden = true;

  const attendanceQuery = query(
    collection(db, "attendance"),
    where("guardianEmail", "==", currentEmail),
    where("logDay", ">=", firstLogDay),
    where("logDay", "<=", lastLogDay),
    orderBy("logDay"),
    orderBy("createdAt")
  );

  const approvedLogDay = getApprovedLogDay(student);

  historyUnsubscribe = onSnapshot(attendanceQuery, (snapshot) => {
    const byDayAndStudent = new Map();
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      const key = `${data.logDay}-${data.studentId}`;
      if (!byDayAndStudent.has(key)) {
        byDayAndStudent.set(key, { timeIn: null, timeOut: null });
      }
      const entry = byDayAndStudent.get(key);
      if (data.type === "time_in") entry.timeIn = data;
      else entry.timeOut = data;
    });

    historyBody.replaceChildren();
    const rows = [];

    // Compute withdrawnLogDay from statusChangedAt if student is withdrawn
    let withdrawnLogDay = null;
    if (student.status === "withdrawn" && student.statusChangedAt) {
      const millis = student.statusChangedAt.toMillis
        ? student.statusChangedAt.toMillis()
        : (student.statusChangedAt.seconds ? student.statusChangedAt.seconds * 1000 : 0);
      if (millis) withdrawnLogDay = logDayFromMillis(millis);
    }

    for (let logDay = firstLogDay; logDay <= lastLogDay; logDay++) {
      if (logDay > todayLogDay()) break;
      const entry = byDayAndStudent.get(`${logDay}-${student.id}`);
      const timeIn = entry?.timeIn || null;
      const timeOut = entry?.timeOut || null;

      const status = getDayStatus({
        logDay,
        settings,
        approvedLogDay,
        withdrawnLogDay,
        timeInMillis: timeIn?.createdAt?.toMillis ? timeIn.createdAt.toMillis() : (timeIn?.createdAt?.seconds ? timeIn.createdAt.seconds * 1000 : null),
        timeOutMillis: timeOut?.createdAt?.toMillis ? timeOut.createdAt.toMillis() : (timeOut?.createdAt?.seconds ? timeOut.createdAt.seconds * 1000 : null),
        nowMillis: Date.now()
      });

      const display = getStatusDisplay(status.status);

      const row = document.createElement("div");
      row.className = "history-day-row";

      // Left: Date & Weekday
      const left = document.createElement("div");
      left.className = "history-day-left";
      const dateSpan = document.createElement("span");
      dateSpan.className = "history-day-date";
      dateSpan.textContent = formatLogDay(logDay);
      const wdSpan = document.createElement("span");
      wdSpan.className = "history-day-weekday";
      const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const jsDate = new Date(logDay * 24 * 3600 * 1000);
      wdSpan.textContent = wd[jsDate.getUTCDay()];
      left.appendChild(dateSpan);
      left.appendChild(wdSpan);
      row.appendChild(left);

      // Center: In / Out Times
      const times = document.createElement("div");
      times.className = "history-day-times";
      const timeInStr = timeIn ? formatManilaTime(timeIn.createdAt.toMillis ? timeIn.createdAt.toMillis() : timeIn.createdAt.seconds * 1000) : "—";
      const timeOutStr = timeOut ? formatManilaTime(timeOut.createdAt.toMillis ? timeOut.createdAt.toMillis() : timeOut.createdAt.seconds * 1000) : "—";
      if (timeIn || timeOut) {
        times.textContent = `In: ${timeInStr} · Out: ${timeOutStr}`;
      } else {
        times.textContent = "—";
      }
      row.appendChild(times);

      // Right: Status Chip
      const right = document.createElement("div");
      right.className = "history-day-right";
      const chip = document.createElement("span");
      chip.className = `chip ${display.className}`;
      chip.textContent = display.text;
      right.appendChild(chip);

      if (status.missingTimeOut) {
        const warn = document.createElement("span");
        warn.className = "missing-timeout-note";
        warn.textContent = "⚠️ No out";
        right.appendChild(warn);
      }
      row.appendChild(right);

      rows.push(row);
    }

    if (rows.length === 0) {
      historyEmpty.hidden = false;
    } else {
      historyEmpty.hidden = true;
      historyBody.append(...rows);
    }
  }, (error) => {
    console.error("History attendance listener error:", error);
    historyEmpty.hidden = false;
    historyEmpty.textContent = "Unable to load attendance history.";
  });
}

// Load summary attendance for the current child and month
async function loadSummaryAttendance() {
  const student = getCurrentStudent();
  if (!student) return;

  const { firstLogDay, lastLogDay } = getMonthLogDayRange(currentYear, currentMonth);
  const approvedLogDay = getApprovedLogDay(student);

  const attendanceQuery = query(
    collection(db, "attendance"),
    where("guardianEmail", "==", currentEmail),
    where("logDay", ">=", firstLogDay),
    where("logDay", "<=", lastLogDay),
    orderBy("logDay"),
    orderBy("createdAt")
  );

  try {
    const snapshot = await getDocs(attendanceQuery);
    const byDayAndStudent = new Map();
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      const key = `${data.logDay}-${data.studentId}`;
      if (!byDayAndStudent.has(key)) {
        byDayAndStudent.set(key, { timeIn: null, timeOut: null });
      }
      const entry = byDayAndStudent.get(key);
      if (data.type === "time_in") entry.timeIn = data;
      else entry.timeOut = data;
    });

    const days = [];

    // Compute withdrawnLogDay from statusChangedAt if student is withdrawn
    let withdrawnLogDay = null;
    if (student.status === "withdrawn" && student.statusChangedAt) {
      const millis = student.statusChangedAt.toMillis
        ? student.statusChangedAt.toMillis()
        : (student.statusChangedAt.seconds ? student.statusChangedAt.seconds * 1000 : 0);
      if (millis) withdrawnLogDay = logDayFromMillis(millis);
    }

    for (let logDay = firstLogDay; logDay <= lastLogDay; logDay++) {
      if (logDay > todayLogDay()) break;
      const entry = byDayAndStudent.get(`${logDay}-${student.id}`);
      const timeIn = entry?.timeIn || null;
      const timeOut = entry?.timeOut || null;

      const status = getDayStatus({
        logDay,
        settings,
        approvedLogDay,
        withdrawnLogDay,
        timeInMillis: timeIn?.createdAt?.toMillis ? timeIn.createdAt.toMillis() : (timeIn?.createdAt?.seconds ? timeIn.createdAt.seconds * 1000 : null),
        timeOutMillis: timeOut?.createdAt?.toMillis ? timeOut.createdAt.toMillis() : (timeOut?.createdAt?.seconds ? timeOut.createdAt.seconds * 1000 : null),
        nowMillis: Date.now()
      });
      days.push({ logDay, ...status });
    }

    renderSummary(student, days);
  } catch (error) {
    console.error("Summary attendance error:", error);
    summaryGrid.replaceChildren();
    const p = document.createElement("p");
    p.textContent = "Unable to load summary.";
    summaryGrid.appendChild(p);
  }
}

// Load latest 30 notifications for the current child, newest first.
async function loadNotificationHistory() {
  const student = getCurrentStudent();
  if (!student) return;

  if (notificationUnsubscribe) {
    notificationUnsubscribe();
    notificationUnsubscribe = null;
  }
  notificationList.replaceChildren();
  notificationEmpty.hidden = true;
  notificationEmpty.textContent = "No notifications for this child yet.";

  const notificationsQuery = query(
    collection(db, "notifications"),
    where("guardianEmail", "==", currentEmail),
    where("studentId", "==", student.id),
    orderBy("createdAt", "desc"),
    limit(30)
  );

  notificationUnsubscribe = onSnapshot(notificationsQuery, (snapshot) => {
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
    items.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
    renderNotificationHistory(items.slice(0, 30));
  }, (error) => {
    console.error("Notification history listener error:", error);
    notificationList.replaceChildren();
    notificationEmpty.hidden = false;
    notificationEmpty.textContent = "Unable to load notifications right now.";
  });
}

function timestampMillis(timestamp) {
  if (!timestamp) return 0;
  if (typeof timestamp === "number") return timestamp;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp.toMillis === "function") return timestamp.toMillis();
  if (typeof timestamp.seconds === "number") {
    return timestamp.seconds * 1000 + (timestamp.nanoseconds ? Math.floor(timestamp.nanoseconds / 1000000) : 0);
  }
  if (typeof timestamp === "string") {
    const parsed = new Date(timestamp).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatNotificationTimestamp(timestamp) {
  const millis = timestampMillis(timestamp);
  if (!millis) return "—";
  return new Date(millis).toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

function notificationStatusLabel(notification) {
  switch (notification.status) {
    case "sent":
      return "Emailed";
    case "skipped":
      return "Not sent";
    case "failed":
      return "Email failed";
    case "sending":
      return "Sending";
    default:
      return "";
  }
}

function renderNotificationHistory(items) {
  notificationList.replaceChildren();
  if (items.length === 0) {
    notificationEmpty.hidden = false;
    return;
  }
  notificationEmpty.hidden = true;

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "card parent-notification-item";

    const copy = document.createElement("div");
    copy.className = "parent-notification-copy";

    const typeEl = document.createElement("span");
    typeEl.className = "parent-notification-type";
    typeEl.textContent = NOTIFICATION_TYPE_LABELS[item.type] || item.type || "Notification";
    copy.appendChild(typeEl);

    const timeEl = document.createElement("span");
    timeEl.className = "parent-notification-time";
    timeEl.textContent = formatNotificationTimestamp(item.createdAt);
    copy.appendChild(timeEl);

    row.appendChild(copy);

    const statusText = notificationStatusLabel(item);
    if (statusText) {
      const statusEl = document.createElement("span");
      statusEl.className = "parent-notification-status";
      statusEl.textContent = statusText;
      row.appendChild(statusEl);
    }

    notificationList.appendChild(row);
  }
}

function renderSummary(student, days) {
  const summary = summarize(days);

  summaryGrid.replaceChildren();
  const stats = [
    { label: "School days", value: summary.schoolDays },
    { label: "Present", value: summary.present },
    { label: "Late", value: summary.late },
    { label: "Absent", value: summary.absent },
    { label: "Attendance rate", value: `${summary.attendanceRate}%` }
  ];

  stats.forEach(s => {
    const card = document.createElement("div");
    card.className = "stat-card";
    const label = document.createElement("div");
    label.className = "stat-card__label";
    label.textContent = s.label;
    card.appendChild(label);
    const value = document.createElement("div");
    value.className = "stat-card__value";
    value.textContent = s.value;
    card.appendChild(value);
    summaryGrid.appendChild(card);
  });

  // Late dates
  lateDatesList.replaceChildren();
  const lateDays = days.filter(d => d.status === "late");
  if (lateDays.length === 0) {
    const li = document.createElement("li");
    li.className = "parent-date-empty";
    li.textContent = "No late days this month.";
    lateDatesList.appendChild(li);
  } else {
    lateDays.forEach(d => {
      const li = document.createElement("li");
      li.textContent = formatLogDay(d.logDay);
      lateDatesList.appendChild(li);
    });
  }

  // Absent dates
  absentDatesList.replaceChildren();
  const absentDays = days.filter(d => d.status === "absent");
  if (absentDays.length === 0) {
    const li = document.createElement("li");
    li.className = "parent-date-empty";
    li.textContent = "No absent days this month.";
    absentDatesList.appendChild(li);
  } else {
    absentDays.forEach(d => {
      const li = document.createElement("li");
      li.textContent = formatLogDay(d.logDay);
      absentDatesList.appendChild(li);
    });
  }
}
