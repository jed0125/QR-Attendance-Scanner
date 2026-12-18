import { getFirestore, doc, getDoc, collection, query, where, getDocs, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import { initAuthGuard, hidePageContent, showPageContent, getCurrentStaff } from "./auth-guard.js";
import { initStaffNav } from "./nav.js";
import { DEFAULT_SETTINGS } from "./school-calendar.js";
import { downloadCsv } from "./csv.js";
import { formatGuardianPhone } from "./phone.js";
import { getActiveSchoolName, setSchoolNameFromSettings } from "./site-config.js";
import { createLogoImage } from "./brand.js";
import { renderQrCode } from "./qr-card.js";

const db = getFirestore(app);

const statusMessage = document.querySelector("#status-message");
const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const nameSearch = document.querySelector("#student-name-search");
const gradeFilter = document.querySelector("#student-grade-filter");
const studentsBody = document.querySelector("#students-body");
const studentsTable = document.querySelector("#students-table");
const studentsEmpty = document.querySelector("#students-empty");
const bulkActions = document.querySelector("#bulk-actions");
const selectAllHeader = document.querySelector("#select-all-header");
const selectAllButton = document.querySelector("#select-all-button");
const clearSelectionButton = document.querySelector("#clear-selection-button");
const selectedCountEl = document.querySelector("#selected-count");
const printQrCardsButton = document.querySelector("#print-qr-cards-button");
const exportCsvButton = document.querySelector("#export-csv-button");
const qrCodeContainer = document.querySelector("#qr-code");
const qrStudentName = document.querySelector("#qr-student-name");
const qrGradeSection = document.querySelector("#qr-grade-section");
const qrSchoolName = document.querySelector("#qr-card-school-name");
const qrCardLogo = document.querySelector("#qr-card-logo");
const qrDialog = document.querySelector("#qr-dialog");
const qrDialogClose = document.querySelector("#qr-dialog-close");
const qrDownloadPng = document.querySelector("#qr-download-png");
const qrPrint = document.querySelector("#qr-print");
const printSchoolName = document.querySelector("#print-school-name");
const qrCardsGrid = document.querySelector("#qr-cards-grid");

let settings = { ...DEFAULT_SETTINGS };
let students = [];
let staff = null;
const studentMap = new Map();
const selectedIds = new Set();

function formatApprovalDate(timestamp) {
  if (!timestamp) return "\u2014";
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return date.toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

function renderStudents() {
  const searchTerm = nameSearch.value.toLowerCase().trim();
  const gradeValue = gradeFilter.value;

  const visible = students.filter((s) => {
    if (searchTerm && !(s.studentName || "").toLowerCase().includes(searchTerm)) return false;
    if (gradeValue && s.gradeSection !== gradeValue) return false;
    return true;
  });

  const allVisibleSelected =
    visible.length > 0 && visible.every((s) => selectedIds.has(s.id));
  const someVisibleSelected = visible.some((s) => selectedIds.has(s.id));
  selectAllHeader.checked = allVisibleSelected;
  selectAllHeader.indeterminate = !allVisibleSelected && someVisibleSelected;

  studentsBody.replaceChildren();
  if (visible.length === 0) {
    studentsEmpty.hidden = false;
    studentsTable.hidden = true;
    bulkActions.hidden = true;
    return;
  }

  studentsEmpty.hidden = true;
  studentsTable.hidden = false;
  bulkActions.hidden = false;

  for (const student of visible) {
    const tr = document.createElement("tr");
    tr.dataset.studentId = student.id;

    const cbCell = document.createElement("td");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = student.id;
    cb.checked = selectedIds.has(student.id);
    cb.setAttribute("aria-label", `Select ${student.studentName || "student"} for bulk actions`);
    cb.addEventListener("change", () => {
      if (cb.checked) selectedIds.add(student.id);
      else selectedIds.delete(student.id);
      updateBulkState();
      updateSelectAllHeader(visible);
    });
    cbCell.appendChild(cb);
    tr.appendChild(cbCell);

    const nameCell = document.createElement("td");
    nameCell.textContent = student.studentName || "\u2014";
    tr.appendChild(nameCell);

    const gradeCell = document.createElement("td");
    gradeCell.textContent = student.gradeSection || "\u2014";
    tr.appendChild(gradeCell);

    const lrnCell = document.createElement("td");
    lrnCell.textContent = student.lrn || "\u2014";
    tr.appendChild(lrnCell);

    const guardianNameCell = document.createElement("td");
    guardianNameCell.textContent = student.guardianName || "\u2014";
    tr.appendChild(guardianNameCell);

    const guardianEmailCell = document.createElement("td");
    guardianEmailCell.textContent = student.guardianEmail || "\u2014";
    tr.appendChild(guardianEmailCell);

    const guardianPhoneCell = document.createElement("td");
    guardianPhoneCell.textContent = formatGuardianPhone(student.guardianPhone);
    tr.appendChild(guardianPhoneCell);

    const statusCell = document.createElement("td");
    statusCell.textContent = student.status === "withdrawn" ? "Withdrawn" : "Active";
    if (student.status === "withdrawn") {
      statusCell.style.color = "var(--ds-danger)";
      statusCell.style.fontWeight = "600";
    }
    tr.appendChild(statusCell);

    const approvedCell = document.createElement("td");
    approvedCell.textContent = formatApprovalDate(student.approvedAt);
    tr.appendChild(approvedCell);

    const actionsCell = document.createElement("td");
    const showQrButton = document.createElement("button");
    showQrButton.type = "button";
    showQrButton.className = "action-button";
    showQrButton.textContent = "Show QR";
    showQrButton.addEventListener("click", () => showStudentQr(student));
    actionsCell.appendChild(showQrButton);

    // Admin-only Withdraw / Reactivate button.
    // Client rule of thumb: "absent status" always means active, so we check
    // status !== 'withdrawn' rather than status === 'active'.
    if (staff && staff.role === "admin") {
      const withdrawBtn = document.createElement("button");
      withdrawBtn.type = "button";
      withdrawBtn.className = "action-button";
      withdrawBtn.style.marginLeft = "8px";
      const isWithdrawn = student.status === "withdrawn";
      withdrawBtn.textContent = isWithdrawn ? "Reactivate" : "Withdraw";
      withdrawBtn.addEventListener("click", () => confirmWithdrawReactivate(student));
      actionsCell.appendChild(withdrawBtn);
    }

    tr.appendChild(actionsCell);

    studentsBody.appendChild(tr);
  }

  updateBulkState();
}

function updateSelectAllHeader(visible) {
  const allVisibleSelected =
    visible.length > 0 && visible.every((s) => selectedIds.has(s.id));
  const someVisibleSelected = visible.some((s) => selectedIds.has(s.id));
  selectAllHeader.checked = allVisibleSelected;
  selectAllHeader.indeterminate = !allVisibleSelected && someVisibleSelected;
}

function updateBulkState() {
  selectedCountEl.textContent = String(selectedIds.size);
  printQrCardsButton.disabled = selectedIds.size === 0;
}

// Filter handlers
nameSearch.addEventListener("input", () => renderStudents());
gradeFilter.addEventListener("change", () => renderStudents());

function currentVisible() {
  const searchTerm = nameSearch.value.toLowerCase().trim();
  const gradeValue = gradeFilter.value;
  return students.filter((s) => {
    if (searchTerm && !(s.studentName || "").toLowerCase().includes(searchTerm)) return false;
    if (gradeValue && s.gradeSection !== gradeValue) return false;
    return true;
  });
}

// Select all / clear selection (current filtered view)
selectAllHeader.addEventListener("change", () => {
  const visible = currentVisible();
  if (selectAllHeader.checked) {
    visible.forEach((s) => selectedIds.add(s.id));
  } else {
    visible.forEach((s) => selectedIds.delete(s.id));
  }
  renderStudents();
});

selectAllButton.addEventListener("click", () => {
  currentVisible().forEach((s) => selectedIds.add(s.id));
  renderStudents();
});

clearSelectionButton.addEventListener("click", () => {
  selectedIds.clear();
  renderStudents();
});

exportCsvButton.addEventListener("click", () => {
  const rows = [
    ["Student Name", "Grade/Section", "LRN", "Guardian Name", "Guardian Email", "Guardian Phone", "Status", "Approval Date"]
  ];
  currentVisible().forEach((s) => {
    rows.push([
      s.studentName || "\u2014",
      s.gradeSection || "\u2014",
      s.lrn || "\u2014",
      s.guardianName || "\u2014",
      s.guardianEmail || "\u2014",
      formatGuardianPhone(s.guardianPhone),
      s.status === "withdrawn" ? "Withdrawn" : "Active",
      formatApprovalDate(s.approvedAt)
    ]);
  });
  downloadCsv("students-export", rows);
  showStatus("Students CSV exported.");
});

// --- QR code (single student) ---

function renderQr(container, text) {
  return renderQrCode(container, text, {
    width: 256,
    height: 256,
    colorDark: "#10231d"
  });
}

function downloadQrPng(container, filename) {
  const canvas = container.querySelector("canvas");
  const image = container.querySelector("img");
  const imageUrl = canvas ? canvas.toDataURL("image/png") : image ? image.src : null;
  if (!imageUrl) {
    showStatus("The QR image is not ready to download.", true);
    return;
  }
  const link = document.createElement("a");
  link.href = imageUrl;
  link.download = filename;
  link.click();
}

function showStudentQr(student) {
  renderQr(qrCodeContainer, student.id);
  if (qrSchoolName) qrSchoolName.textContent = getActiveSchoolName();
  qrStudentName.textContent = student.studentName || "\u2014";
  qrGradeSection.textContent = student.gradeSection || "\u2014";
  if (qrCardLogo && qrCardLogo.childElementCount === 0) {
    qrCardLogo.appendChild(createLogoImage("id-card__logo-img"));
  }
  qrDialog.showModal();

  const currentId = student.id;
  const currentFilename = `student-attendance-qr-${currentId}.png`;

  qrDownloadPng.onclick = () => downloadQrPng(qrCodeContainer, currentFilename);
  qrPrint.onclick = () => {
    qrDialog.close();
    printQrCards([currentId]);
  };
}

qrDialogClose.addEventListener("click", () => qrDialog.close());
qrDialog.addEventListener("click", (e) => {
  if (e.target === qrDialog) qrDialog.close();
});

// --- Print QR cards (selected students) ---

printQrCardsButton.addEventListener("click", () => {
  printQrCards([...selectedIds]);
});

// Build the shared ID-card markup for both the dialog preview and printed cards.
// Shows ONLY logo, school name, QR, student name, and grade/section.
function createQrCard(student, qrContainerId) {
  const card = document.createElement("div");
  card.className = "id-card";

  const header = document.createElement("div");
  header.className = "id-card__header";

  const headerContent = document.createElement("div");
  headerContent.className = "id-card__header-content";

  const logo = document.createElement("span");
  logo.className = "id-card__logo";
  logo.setAttribute("aria-hidden", "true");
  logo.appendChild(createLogoImage("id-card__logo-img"));
  headerContent.appendChild(logo);

  const schoolInfo = document.createElement("div");
  schoolInfo.className = "id-card__school-info";

  const schoolName = document.createElement("div");
  schoolName.className = "id-card__school-name";
  schoolName.textContent = getActiveSchoolName();
  schoolInfo.appendChild(schoolName);

  const idLabel = document.createElement("span");
  idLabel.className = "id-card__id-label";
  idLabel.textContent = "Attendance ID";
  schoolInfo.appendChild(idLabel);

  headerContent.appendChild(schoolInfo);
  header.appendChild(headerContent);
  card.appendChild(header);

  const body = document.createElement("div");
  body.className = "id-card__body";

  const qrContainer = document.createElement("div");
  qrContainer.className = "id-card__qr";
  qrContainer.id = qrContainerId;
  body.appendChild(qrContainer);

  const nameEl = document.createElement("p");
  nameEl.className = "id-card__student-name";
  nameEl.textContent = student.studentName || "\u2014";
  body.appendChild(nameEl);

  const gradeEl = document.createElement("p");
  gradeEl.className = "id-card__grade";
  gradeEl.textContent = student.gradeSection || "\u2014";
  body.appendChild(gradeEl);

  card.appendChild(body);
  return { card, qrContainer };
}

async function printQrCards(ids) {
  const validIds = ids.filter((id) => studentMap.has(id));
  if (validIds.length === 0) {
    showStatus("No valid students to print.", true);
    return;
  }

  printSchoolName.textContent = getActiveSchoolName();
  qrCardsGrid.replaceChildren();
  document.body.classList.add("printing-qr-cards");

  const logoPromises = [];
  for (const id of validIds) {
    const student = studentMap.get(id);

    const cutCard = document.createElement("div");
    cutCard.className = "qr-card";

    const { card, qrContainer } = createQrCard(student, `qr-print-${id}`);
    cutCard.appendChild(card);
    qrCardsGrid.appendChild(cutCard);

    try {
      const result = renderQr(qrContainer, id);
      if (result && result.logoPromise) logoPromises.push(result.logoPromise);
    } catch (error) {
      console.error("QR render failed:", error);
    }
  }

  try {
    await Promise.allSettled(logoPromises);
    window.print();
  } finally {
    document.body.classList.remove("printing-qr-cards");
    qrCardsGrid.replaceChildren();
  }
}

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "#b42318" : "#28745e";
}

// Admin-only: withdraw or reactivate a student.
// Uses status !== 'withdrawn' (absent status always means active).
async function confirmWithdrawReactivate(student) {
  const isWithdrawn = student.status === "withdrawn";
  const newStatus = isWithdrawn ? "active" : "withdrawn";
  const ok = window.confirm(
    (isWithdrawn ? "Reactivate" : "Withdraw")
    + ` ${student.studentName || "this student"}? `
    + (isWithdrawn
      ? "The student will be marked Active and can record attendance again."
      : "The student will be marked Withdrawn. Attendance will no longer be recorded, but existing records are kept.")
  );
  if (!ok) return;

  try {
    await updateDoc(doc(db, "students", student.id), {
      status: newStatus,
      statusChangedAt: serverTimestamp(),
      statusChangedBy: staff.uid
    });
    showStatus(`${student.studentName || "Student"} is now ${newStatus}.`, false);
    // Refresh the list so the button label and status column update immediately.
    await loadStudents();
  } catch (error) {
    console.error("Failed to update student status:", error);
    showStatus("Could not update student status. Check your role and the rules.", true);
  }
}

hidePageContent();
initAuthGuard().then((staffResult) => {
  if (!staffResult) {
    window.location.href = "login.html";
    return;
  }

  staff = staffResult;
  initStaffNav("students.html");
  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;
  loadStudents();
});

async function loadStudents() {
  let settingsLoadFailed = false;
  try {
    const settingsSnapshot = await getDoc(doc(db, "settings", "school"));
    if (settingsSnapshot.exists()) {
      settings = { ...DEFAULT_SETTINGS, ...settingsSnapshot.data() };
      setSchoolNameFromSettings(settings);
    }
  } catch (error) {
    console.error("Failed to load settings:", error);
    settingsLoadFailed = true;
    showStatus("Failed to load settings. Using defaults.", true);
  }

  try {
    showStatus("Loading students.");
    const studentsSnapshot = await getDocs(
      query(collection(db, "students"), where("approved", "==", true))
    );

    students = [];
    studentMap.clear();
    const gradeSections = new Set();
    studentsSnapshot.forEach((studentSnapshot) => {
      const data = studentSnapshot.data();
      const student = { id: studentSnapshot.id, ...data };
      students.push(student);
      studentMap.set(student.id, student);
      if (data.gradeSection) gradeSections.add(data.gradeSection);
    });

    students.sort((a, b) => (a.studentName || "").localeCompare(b.studentName || ""));
    gradeFilter.replaceChildren();
    const allGradesOption = document.createElement("option");
    allGradesOption.value = "";
    allGradesOption.textContent = "All grades/sections";
    gradeFilter.appendChild(allGradesOption);
    [...gradeSections].sort().forEach((gradeSection) => {
      const option = document.createElement("option");
      option.value = gradeSection;
      option.textContent = gradeSection;
      gradeFilter.appendChild(option);
    });

    renderStudents();
    const loadedMessage = `Loaded ${students.length} approved students.`;
    showStatus(
      settingsLoadFailed ? `${loadedMessage} School settings could not be loaded; defaults are in use.` : loadedMessage,
      settingsLoadFailed
    );
  } catch (error) {
    console.error("Failed to load students:", error);
    showStatus("Failed to load approved students.", true);
  }
}
