import { getFirestore, doc, getDoc, collection, query, where, limit, getDocs } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import { initAuthGuard, hidePageContent, showPageContent, signOutAndRedirect } from "./auth-guard.js";
import { initStaffNav } from "./nav.js";
import { DEFAULT_SETTINGS, todayLogDay, DAY_MS, getDayStatus, formatManilaTime, dayToDateString, logDayFromMillis } from "./school-calendar.js";
import { requestEmail } from "./email.js";
import { initEmailSweeper, stopEmailSweeper, attendanceMap, notificationsMap, subscribeToMaps, getNotificationByAttendanceId } from "./email-sweeper.js";
import { maskEmail, maskPhone, setSchoolNameFromSettings } from "./site-config.js";
import { downloadCsv } from "./csv.js";
import { initSchoolSettings } from "./school-settings.js";
import { isNoClassLogDay } from "./notification-events.js";

const db = getFirestore(app);

// DOM elements
const statusMessage = document.querySelector("#status-message");
const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const emptyState = document.querySelector("#empty-state");
const dashboardBody = document.querySelector("#dashboard-body");
const dashboardTable = document.querySelector("#dashboard-table");
const nameSearch = document.querySelector("#name-search");
const statusTabs = document.querySelector("#status-tabs");
const tabButtons = statusTabs.querySelectorAll(".filter-chip");
const exportButton = document.querySelector("#export-button");
const todayDateLine = document.querySelector("#today-date-line");
const todayDateChip = document.querySelector("#today-date-chip");

// Summary cards
const valArrived = document.querySelector("#val-arrived");
const valLeft = document.querySelector("#val-left");
const valAbsent = document.querySelector("#val-absent");
const notYetDetail = document.querySelector("#not-yet-detail");
const valFailedEmails = document.querySelector("#val-failed-emails");
const arrivedProgress = document.querySelector("#arrived-progress");
const arrivedProgressBar = document.querySelector("#arrived-progress-bar");

// Email problems banner
const emailProblemsSection = document.querySelector("#email-problems-section");
const emailProblemsTitle = document.querySelector("#email-problems-title");
const emailProblemsStatus = document.querySelector("#email-problems-status");
const emailResendButton = document.querySelector("#email-resend-button");

// State
let settings = { ...DEFAULT_SETTINGS };
let students = [];
let studentMap = new Map();
let currentStatusFilter = "all";
let isLoading = true;

setTodayLabels();

// Hide page content until auth resolves
hidePageContent();

// Initialize auth guard
initAuthGuard().then((staff) => {
  if (!staff) {
    window.location.href = "login.html";
    return;
  }

  initStaffNav("dashboard.html");
  const signoutButton = document.querySelector("#signout-button");
  if (signoutButton) {
    signoutButton.addEventListener("click", stopEmailSweeper);
  }
  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;

  const sweeperStatusEl = document.querySelector("#email-sweeper-status");
  initEmailSweeper(sweeperStatusEl);
  subscribeToMaps(() => {
    renderDashboard();
  });

  loadSettings();
});

window.addEventListener("pagehide", stopEmailSweeper);

statusTabs.addEventListener("click", (event) => {
  const button = event.target.closest(".filter-chip");
  if (!button) return;

  currentStatusFilter = button.dataset.status;

  tabButtons.forEach((btn) => {
    const isActive = btn.dataset.status === currentStatusFilter;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });

  renderDashboard();
});

nameSearch.addEventListener("input", () => renderDashboard());
exportButton.addEventListener("click", exportTodayCsv);
emailResendButton.addEventListener("click", resendProblemEmails);

function setTodayLabels() {
  const now = new Date();
  const longDate = now.toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "long",
    month: "long",
    day: "numeric"
  });
  const shortDate = now.toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric"
  });
  if (todayDateLine) todayDateLine.textContent = longDate;
  if (todayDateChip) todayDateChip.textContent = shortDate;
}

// Load school settings (shared cached settings, with fallback to defaults)
async function loadSettings() {
  try {
    const loaded = await initSchoolSettings();
    settings = { ...DEFAULT_SETTINGS, ...loaded };
    setSchoolNameFromSettings(loaded);
    await loadStudents();
  } catch (error) {
    console.error("Failed to load settings:", error);
    showStatus("Failed to load settings. Using defaults.", true);
    await loadStudents();
  }
}

// Load all approved students (limit 2000)
async function loadStudents() {
  isLoading = true;
  showStatus("Loading students…");
  renderDashboard();

  try {
    const studentsRef = collection(db, "students");
    const q = query(studentsRef, where("approved", "==", true), limit(2000));
    const snapshot = await getDocs(q);

    students = [];
    studentMap.clear();

    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      const student = { id: docSnap.id, ...data };
      students.push(student);
      studentMap.set(docSnap.id, student);
    });

    students.sort((a, b) => (a.studentName || "").localeCompare(b.studentName || ""));
    isLoading = false;

    if (students.length === 2000) {
      showStatus("Warning: Showing first 2000 approved students. List may be truncated.", true);
    } else {
      clearStatus();
    }

    renderDashboard();
  } catch (error) {
    console.error("Failed to load students:", error);
    isLoading = false;
    showStatus("Failed to load students.", true);
    renderDashboard();
  }
}

// Build studentId-keyed attendance view from shared attendanceMap
function buildStudentAttendanceMap() {
  const studentAttendanceMap = new Map();
  for (const [attendanceId, data] of attendanceMap) {
    const studentId = data.studentId;
    if (!studentAttendanceMap.has(studentId)) {
      studentAttendanceMap.set(studentId, { timeIn: null, timeOut: null });
    }
    const entry = studentAttendanceMap.get(studentId);
    if (data.type === "time_in") {
      entry.timeIn = data;
    } else {
      entry.timeOut = data;
    }
  }
  return studentAttendanceMap;
}

function approvedLogDayFor(student) {
  if (student.approvedAt) {
    const millis = student.approvedAt.toMillis ? student.approvedAt.toMillis() : (student.approvedAt.seconds ? student.approvedAt.seconds * 1000 : 0);
    if (millis) return Math.floor((millis + 8 * 3600 * 1000) / (24 * 3600 * 1000));
  } else if (student.createdAt) {
    const millis = student.createdAt.toMillis ? student.createdAt.toMillis() : (student.createdAt.seconds ? student.createdAt.seconds * 1000 : 0);
    if (millis) return Math.floor((millis + 8 * 3600 * 1000) / (24 * 3600 * 1000));
  }
  return 0;
}

function millisFromTimestamp(timestamp) {
  if (!timestamp) return null;
  return timestamp.toMillis ? timestamp.toMillis() : (timestamp.seconds ? timestamp.seconds * 1000 : null);
}

function withdrawnLogDayFor(student) {
  if (!student || student.status !== "withdrawn" || !student.statusChangedAt) return null;
  const millis = millisFromTimestamp(student.statusChangedAt);
  return millis ? logDayFromMillis(millis) : null;
}

// Compute status for each student and return the daily rows.
function computeStudentStatuses() {
  const logDay = todayLogDay();
  const nowMillis = Date.now();
  const studentAttendanceMap = buildStudentAttendanceMap();
  const results = [];

  for (const student of students) {
    // Withdrawn students are excluded from the dashboard table and counts.
    // Absent status always means active: only a literal 'withdrawn' is excluded.
    if (student.status === "withdrawn") continue;

    const attendance = studentAttendanceMap.get(student.id) || { timeIn: null, timeOut: null };
    const timeInMillis = millisFromTimestamp(attendance.timeIn?.createdAt);
    const timeOutMillis = millisFromTimestamp(attendance.timeOut?.createdAt);

    const status = getDayStatus({
      logDay,
      settings,
      approvedLogDay: approvedLogDayFor(student),
      timeInMillis,
      timeOutMillis,
      nowMillis
    });

    results.push({
      student,
      attendance,
      status,
      timeInMillis,
      timeOutMillis
    });
  }

  return results;
}

function emailSummaryFor(student, attendance) {
  const logDay = todayLogDay();
  const attendanceIds = [];

  if (attendance.timeIn) {
    attendanceIds.push(`${student.id}_time_in_${logDay}`);
  }
  if (attendance.timeOut) {
    attendanceIds.push(`${student.id}_time_out_${logDay}`);
  }

  let sentCount = 0;
  let sending = false;
  const failedIds = [];

  for (const attendanceId of attendanceIds) {
    const notification = getNotificationByAttendanceId(attendanceId);
    if (!notification) continue;
    if (notification.status === "sent") {
      sentCount++;
    } else if (notification.status === "failed") {
      failedIds.push(attendanceId);
    } else if (notification.status === "sending") {
      sending = true;
    }
  }

  return { attendanceIds, sentCount, sending, failedIds };
}

function updateSummaryCards(results) {
  let arrivedCount = 0;
  let leftCount = 0;
  let notYetCount = 0;
  let soleNotYetStudent = null;

  for (const result of results) {
    if (result.status.status === "present" || result.status.status === "late") {
      arrivedCount++;
    }
    if (result.timeOutMillis !== null) {
      leftCount++;
    }
    if (result.status.status === "absent" || result.status.status === "not_yet_in") {
      notYetCount++;
      soleNotYetStudent = result.student;
    }
  }

  const expectedCount = results.length;
  const arrivedPercent = expectedCount > 0 ? Math.round((arrivedCount / expectedCount) * 100) : 0;

  valArrived.textContent = `${arrivedCount} of ${expectedCount} students`;
  valLeft.textContent = `${leftCount} timed out`;
  valAbsent.textContent = String(notYetCount);
  notYetDetail.textContent = notYetCount === 1
    ? (soleNotYetStudent?.studentName || "student")
    : "students";

  if (arrivedProgress) {
    arrivedProgress.setAttribute("aria-valuenow", String(arrivedPercent));
  }
  if (arrivedProgressBar) {
    arrivedProgressBar.style.width = `${arrivedPercent}%`;
  }

  let failedCount = 0;
  for (const notification of notificationsMap.values()) {
    if (notification.status === "failed") {
      failedCount++;
    }
  }
  valFailedEmails.textContent = `${failedCount} of ${notificationsMap.size} sent`;
}

function updateFilterCounts(results) {
  const notYetCount = results.filter((r) => r.status.status === "absent" || r.status.status === "not_yet_in").length;
  const emailFailedCount = results.filter((r) => emailSummaryFor(r.student, r.attendance).failedIds.length > 0).length;

  for (const button of tabButtons) {
    if (button.dataset.status === "all") {
      button.textContent = `All ${results.length}`;
    } else if (button.dataset.status === "not_yet_scanned") {
      button.textContent = `Not yet scanned ${notYetCount}`;
    } else if (button.dataset.status === "email_failed") {
      button.textContent = `Email failed ${emailFailedCount}`;
    }
  }
}

function safeMaskedEmail(email) {
  if (!email) return "—";
  const masked = maskEmail(email);
  return masked.includes("•") ? masked : "—";
}

function safeMaskedPhone(phone) {
  if (!phone) return "—";
  const masked = maskPhone(phone);
  return masked.includes("•") ? masked : "—";
}

function initialsFor(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function firstNameFor(name) {
  return String(name || "").trim().split(/\s+/).filter(Boolean)[0] || "";
}

function dashboardStatusFor(result) {
  if (result.timeOutMillis !== null) {
    return { text: "Left school", className: "chip--amber" };
  }

  switch (result.status.status) {
    case "present":
      return { text: "In school", className: "chip--green" };
    case "late":
      return { text: "Late", className: "chip--amber" };
    case "absent":
      return { text: "Absent", className: "chip--red" };
    case "not_yet_in":
      return { text: "Not yet scanned", className: "chip--grey" };
    case "no_class":
      return { text: "No class", className: "chip--grey" };
    default:
      return { text: "Unknown", className: "chip--grey" };
  }
}

function createStudentCell(student) {
  const cell = document.createElement("td");
  const wrap = document.createElement("div");
  wrap.className = "dashboard-student";

  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = initialsFor(student.studentName);

  const copy = document.createElement("div");
  copy.className = "dashboard-student__copy";

  const name = document.createElement("span");
  name.className = "dashboard-student__name";
  name.textContent = student.studentName || "—";

  const grade = document.createElement("span");
  grade.className = "dashboard-student__grade";
  grade.textContent = student.gradeSection || "—";

  copy.appendChild(name);
  copy.appendChild(grade);
  wrap.appendChild(avatar);
  wrap.appendChild(copy);
  cell.appendChild(wrap);
  return cell;
}

function createGuardianCell(student) {
  const cell = document.createElement("td");
  const wrap = document.createElement("div");
  wrap.className = "dashboard-guardian";

  const name = document.createElement("span");
  name.className = "dashboard-guardian__name";
  name.textContent = student.guardianName || "—";

  const email = document.createElement("span");
  email.className = "dashboard-guardian__contact";
  email.textContent = safeMaskedEmail(student.guardianEmail);

  const phone = document.createElement("span");
  phone.className = "dashboard-guardian__contact";
  phone.textContent = safeMaskedPhone(student.guardianPhone);

  wrap.appendChild(name);
  wrap.appendChild(email);
  wrap.appendChild(phone);
  cell.appendChild(wrap);
  return cell;
}

function createEmailCell(student, attendance) {
  const cell = document.createElement("td");
  const summary = emailSummaryFor(student, attendance);
  const wrap = document.createElement("div");
  wrap.className = "dashboard-email-cell";

  if (summary.failedIds.length > 0) {
    const failed = document.createElement("span");
    failed.className = "dashboard-email-cell__failed";
    failed.textContent = "✗ Failed";
    wrap.appendChild(failed);

    const resend = document.createElement("button");
    resend.type = "button";
    resend.className = "btn btn-outline btn-sm dashboard-resend-button";
    resend.textContent = "Resend";
    resend.addEventListener("click", async () => {
      resend.disabled = true;
      resend.textContent = "Resending…";
      for (let i = 0; i < summary.failedIds.length; i++) {
        const result = await requestEmail(summary.failedIds[i]);
        if (result?.quota || result?.reason === "daily limit reached") break;
        if (i < summary.failedIds.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      resend.disabled = false;
      resend.textContent = "Resend";
      renderDashboard();
    });
    wrap.appendChild(resend);
  } else if (summary.sentCount > 0) {
    const sent = document.createElement("span");
    sent.className = "dashboard-email-cell__sent";
    sent.textContent = `✓ ${summary.sentCount} sent`;
    wrap.appendChild(sent);
  } else if (summary.sending) {
    const sending = document.createElement("span");
    sending.className = "dashboard-email-cell__none";
    sending.textContent = "Sending…";
    wrap.appendChild(sending);
  } else {
    const none = document.createElement("span");
    none.className = "dashboard-email-cell__none";
    none.textContent = "None yet";
    wrap.appendChild(none);
  }

  cell.appendChild(wrap);
  return cell;
}

// Render the main dashboard table
function renderDashboard() {
  const results = computeStudentStatuses();
  updateSummaryCards(results);
  updateFilterCounts(results);
  updateEmailProblems(getEmailProblems());

  if (isLoading) {
    emptyState.textContent = "Loading students…";
    emptyState.hidden = false;
    dashboardTable.hidden = true;
    dashboardBody.replaceChildren();
    return;
  }

  emptyState.textContent = "No students match the current filters";

  let filtered = results;
  if (currentStatusFilter === "not_yet_scanned") {
    filtered = results.filter((r) => r.status.status === "absent" || r.status.status === "not_yet_in");
  } else if (currentStatusFilter === "email_failed") {
    filtered = results.filter((r) => emailSummaryFor(r.student, r.attendance).failedIds.length > 0);
  }

  const searchTerm = nameSearch.value.toLowerCase().trim();
  if (searchTerm) {
    filtered = filtered.filter((r) => {
      const studentName = (r.student.studentName || "").toLowerCase();
      const guardianName = (r.student.guardianName || "").toLowerCase();
      return studentName.includes(searchTerm) || guardianName.includes(searchTerm);
    });
  }

  dashboardBody.replaceChildren();
  if (filtered.length === 0) {
    emptyState.hidden = false;
    dashboardTable.hidden = true;
    return;
  }

  emptyState.hidden = true;
  dashboardTable.hidden = false;

  for (const result of filtered) {
    const row = document.createElement("tr");

    row.appendChild(createStudentCell(result.student));

    const guardianCell = createGuardianCell(result.student);
    row.appendChild(guardianCell);

    const timeInCell = document.createElement("td");
    timeInCell.className = "dashboard-time";
    timeInCell.textContent = result.timeInMillis !== null ? formatManilaTime(result.timeInMillis) : "—";
    row.appendChild(timeInCell);

    const timeOutCell = document.createElement("td");
    timeOutCell.className = "dashboard-time";
    timeOutCell.textContent = result.timeOutMillis !== null ? formatManilaTime(result.timeOutMillis) : "—";
    row.appendChild(timeOutCell);

    const statusCell = document.createElement("td");
    const statusChip = document.createElement("span");
    const display = dashboardStatusFor(result);
    statusChip.className = `chip ${display.className}`;
    statusChip.textContent = display.text;
    statusCell.appendChild(statusChip);
    row.appendChild(statusCell);

    row.appendChild(createEmailCell(result.student, result.attendance));

    dashboardBody.appendChild(row);
  }
}

// Build the email-problem list from the shared Maps only (no extra Firestore reads).
function getEmailProblems() {
  const logDay = todayLogDay();
  const attendanceIds = [];
  const studentAttendanceMap = buildStudentAttendanceMap();

  for (const [studentId, attendance] of studentAttendanceMap.entries()) {
    if (attendance.timeIn) {
      attendanceIds.push(`${studentId}_time_in_${logDay}`);
    }
    if (attendance.timeOut) {
      attendanceIds.push(`${studentId}_time_out_${logDay}`);
    }
  }

  const problems = [];
  const nowMillis = Date.now();

  for (const attendanceId of attendanceIds) {
    const notification = getNotificationByAttendanceId(attendanceId);
    const studentId = attendanceId.split("_")[0];
    const student = studentMap.get(studentId);

    // No-class days never get notifications, so do not flag them as problems.
    if (student && isNoClassLogDay({
      logDay,
      settings,
      approvedLogDay: approvedLogDayFor(student),
      withdrawnLogDay: withdrawnLogDayFor(student),
      nowMillis
    })) {
      continue;
    }

    if (!notification) {
      problems.push({ attendanceId, student, type: "missing", notification: null });
    } else if (notification.status === "failed") {
      problems.push({ attendanceId, student, type: "failed", notification });
    } else if (notification.status === "sending") {
      const updatedAt = notification.updatedAt?.toMillis ? notification.updatedAt.toMillis() : (notification.updatedAt?.seconds ? notification.updatedAt.seconds * 1000 : 0);
      if (updatedAt && Date.now() - updatedAt > 120000) {
        problems.push({ attendanceId, student, type: "stale", notification });
      }
    }
  }

  return problems;
}

function updateEmailProblems(problems) {
  if (problems.length === 0) {
    emailProblemsSection.hidden = true;
    emailProblemsTitle.textContent = "";
    emailProblemsStatus.textContent = "";
    return;
  }

  emailProblemsSection.hidden = false;

  if (problems.length === 1) {
    const firstName = firstNameFor(problems[0].student?.studentName);
    emailProblemsTitle.textContent = firstName
      ? `1 email didn't go through. ${firstName}'s guardian hasn't been told they arrived.`
      : "1 email didn't go through.";
    emailResendButton.textContent = "Resend now";
  } else {
    emailProblemsTitle.textContent = `${problems.length} emails didn't go through.`;
    emailResendButton.textContent = "Resend all";
  }
}

async function resendProblemEmails() {
  const problems = getEmailProblems();
  if (problems.length === 0) return;

  emailResendButton.disabled = true;
  emailResendButton.textContent = "Resending…";
  emailProblemsStatus.textContent = "";

  const queue = problems.slice(0, 20);
  let attempted = 0;

  for (let i = 0; i < queue.length; i++) {
    const result = await requestEmail(queue[i].attendanceId);
    attempted++;
    if (result?.quota || result?.reason === "daily limit reached") {
      emailProblemsStatus.textContent = "Daily email limit reached. Emails will resume tomorrow.";
      break;
    }
    if (i < queue.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  emailResendButton.disabled = false;
  emailResendButton.textContent = problems.length === 1 ? "Resend now" : "Resend all";
  emailProblemsStatus.textContent = `Resend requested for ${attempted} email${attempted === 1 ? "" : "s"}.`;
  renderDashboard();
}

function exportTodayCsv() {
  const results = computeStudentStatuses();
  if (results.length === 0) {
    showStatus("No attendance rows to export yet.", true);
    return;
  }

  const rows = [[
    "Student",
    "Grade/Section",
    "Guardian",
    "Guardian email",
    "Guardian mobile",
    "Time in",
    "Time out",
    "Status",
    "Email to guardian"
  ]];

  for (const result of results) {
    const summary = emailSummaryFor(result.student, result.attendance);
    const status = dashboardStatusFor(result).text;
    let emailStatus = "None yet";
    if (summary.failedIds.length > 0) {
      emailStatus = "Failed";
    } else if (summary.sentCount > 0) {
      emailStatus = `${summary.sentCount} sent`;
    } else if (summary.sending) {
      emailStatus = "Sending";
    }

    rows.push([
      result.student.studentName || "",
      result.student.gradeSection || "",
      result.student.guardianName || "",
      safeMaskedEmail(result.student.guardianEmail),
      safeMaskedPhone(result.student.guardianPhone),
      result.timeInMillis !== null ? formatManilaTime(result.timeInMillis) : "",
      result.timeOutMillis !== null ? formatManilaTime(result.timeOutMillis) : "",
      status,
      emailStatus
    ]);
  }

  downloadCsv(`todays-attendance-${dayToDateString(todayLogDay())}`, rows);
  showStatus("Today's attendance CSV downloaded.");
}

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "var(--ds-danger)" : "var(--ds-primary)";
}

function clearStatus() {
  statusMessage.textContent = "";
}
