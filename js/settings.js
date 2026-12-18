import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app } from "./firebase-config.js";
import { initAuthGuard, getCurrentStaff, hidePageContent, showPageContent, signOutAndRedirect } from "./auth-guard.js";
import { initStaffNav } from "./nav.js";
import { setSchoolNameFromSettings } from "./site-config.js";
import {
  DEFAULT_SETTINGS,
  todayDateString,
  isValidDateString,
  formatDateString,
  daysInMonth,
  weekdaySun0ForDate,
  addDaysToDateString,
  enumerateDateRange,
  mergeHolidayDates,
  normalizeHolidayName,
  sanitizeHolidayNames,
  capHolidayLog
} from "./school-calendar.js";

const db = getFirestore(app);

const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const statusMessage = document.querySelector("#status-message");
const settingsSection = document.querySelector(".settings-section");
const adminOnlyMessage = document.querySelector("#admin-only-message");
const form = document.querySelector("#settings-form");
const saveButton = document.querySelector("#save-button");
const formMessage = document.querySelector("#form-message");
const daysError = document.querySelector("#days-error");
const holidayError = document.querySelector("#holiday-error");
const holidayCount = document.querySelector("#holiday-count");
const holidayList = document.querySelector("#holiday-list");
const holidayNameInput = document.querySelector("#holiday-name");
const dayCheckboxes = document.querySelector("#day-checkboxes");

const calendarGrid = document.querySelector("#holiday-calendar-grid");
const monthLabel = document.querySelector("#holiday-month-label");
const yearSelect = document.querySelector("#holiday-year-select");
const prevMonthButton = document.querySelector("#holiday-prev-month");
const nextMonthButton = document.querySelector("#holiday-next-month");
const rangeToggleButton = document.querySelector("#holiday-range-toggle");
const presetsButton = document.querySelector("#holiday-presets-button");
const presetsPanel = document.querySelector("#holiday-presets");
const presetYearInput = document.querySelector("#preset-year");
const presetGenerateButton = document.querySelector("#preset-generate");
const presetPreviewPanel = document.querySelector("#preset-preview");
const presetPreviewList = document.querySelector("#preset-preview-list");
const presetAddPreviewButton = document.querySelector("#preset-add-preview");
const presetCancelButton = document.querySelector("#preset-cancel");
const addSelectedButton = document.querySelector("#add-selected-holidays");
const clearSelectionButton = document.querySelector("#clear-holiday-selection");
const selectionSummary = document.querySelector("#holiday-selection-summary");
const calendarHint = document.querySelector("#holiday-calendar-hint");

const DAYS_OF_WEEK = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 7, label: "Sunday" }
];

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

// Common fixed-date Philippine holidays only. Movable holidays and
// DepEd-announced suspensions must be added/verified by the admin.
const FIXED_PH_HOLIDAYS = [
  { month: 1, day: 1, name: "New Year's Day" },
  { month: 2, day: 25, name: "EDSA People Power Revolution Anniversary" },
  { month: 4, day: 9, name: "Araw ng Kagitingan" },
  { month: 5, day: 1, name: "Labor Day" },
  { month: 6, day: 12, name: "Independence Day" },
  { month: 8, day: 21, name: "Ninoy Aquino Day" },
  { month: 11, day: 1, name: "All Saints' Day" },
  { month: 11, day: 2, name: "All Souls' Day" },
  { month: 11, day: 30, name: "Bonifacio Day" },
  { month: 12, day: 8, name: "Feast of the Immaculate Conception" },
  { month: 12, day: 25, name: "Christmas Day" },
  { month: 12, day: 30, name: "Rizal Day" },
  { month: 12, day: 31, name: "Last Day of the Year" }
];

let holidays = [];
let holidayNames = {};
let holidayLog = [];
let isAdmin = false;
let currentStaff = null;

const initialToday = todayDateString();
let viewYear = Number(initialToday.slice(0, 4));
let viewMonth = Number(initialToday.slice(5, 7)) - 1;
let focusedDate = initialToday;

const pendingSelection = new Set();
let lastClickedDate = null;
let rangeMode = false;
let presetPreview = [];

// Hide page content until auth resolves
hidePageContent();

// Initialize auth guard
initAuthGuard().then((staff) => {
  if (!staff) {
    window.location.href = "login.html";
    return;
  }

  currentStaff = staff;
  initStaffNav("settings.html");
  isAdmin = staff.role === "admin";

  if (!isAdmin) {
    showPageContent();
    mainContent.hidden = false;
    pageFooter.hidden = false;
    adminOnlyMessage.hidden = false;
    settingsSection.hidden = true;
    return;
  }

  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;
  adminOnlyMessage.hidden = true;
  settingsSection.hidden = false;

  renderDayCheckboxes();
  setupHolidayEventListeners();
  loadSettings();
});

// Sign out handler (button is rendered by the shared nav)
const signoutButton = document.querySelector("#signout-button");
if (signoutButton) {
  signoutButton.addEventListener("click", () => {
    signOutAndRedirect();
  });
}

// Render day checkboxes
function renderDayCheckboxes() {
  dayCheckboxes.replaceChildren();
  DAYS_OF_WEEK.forEach((day) => {
    const label = document.createElement("label");
    label.className = "day-checkbox-label";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = "schoolDays";
    checkbox.value = String(day.value);
    checkbox.id = `day-${day.value}`;
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(day.label));
    dayCheckboxes.appendChild(label);
  });
}

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "#b42318" : "#28745e";
}

function clearStatus() {
  statusMessage.textContent = "";
}

function setFieldError(fieldId, message) {
  const errorEl = document.querySelector(`#${fieldId}-error`);
  const inputEl = document.querySelector(`#${fieldId}`);
  if (errorEl) errorEl.textContent = message;
  if (inputEl) inputEl.setAttribute("aria-invalid", String(Boolean(message)));
}

function clearFieldErrors() {
  document.querySelectorAll(".field-error").forEach(el => el.textContent = "");
  document.querySelectorAll("input[aria-invalid]").forEach(el => el.setAttribute("aria-invalid", "false"));
}

function setHolidayMessage(message, tone = "error") {
  holidayError.textContent = message;
  holidayError.style.color = tone === "success"
    ? "#28745e"
    : tone === "warn"
      ? "#8A4A0B"
      : "#b42318";
}

function clearHolidayMessage() {
  holidayError.textContent = "";
  holidayError.style.color = "";
}

async function loadSettings() {
  showStatus("Loading settings…");
  try {
    const settingsRef = doc(db, "settings", "school");
    const snap = await getDoc(settingsRef);

    let settings = { ...DEFAULT_SETTINGS };
    if (snap.exists()) {
      settings = { ...DEFAULT_SETTINGS, ...snap.data() };
    }

    // Fill form
    document.querySelector("#school-name").value = settings.schoolName || DEFAULT_SETTINGS.schoolName;
    document.querySelector("#school-year-start").value = settings.schoolYearStart || "";
    document.querySelector("#school-year-end").value = settings.schoolYearEnd || "";
    document.querySelector("#late-after").value = settings.lateAfter || DEFAULT_SETTINGS.lateAfter;
    document.querySelector("#absent-after").value = settings.absentAfter || DEFAULT_SETTINGS.absentAfter;
    // Blank means early-departure notifications are disabled. "15:00" is only
    // the form placeholder, never a runtime default.
    document.querySelector("#early-departure-before").value = settings.earlyDepartureBefore || "";

    // Check day checkboxes
    (settings.schoolDays || DEFAULT_SETTINGS.schoolDays).forEach(d => {
      const cb = document.querySelector(`#day-${d}`);
      if (cb) cb.checked = true;
    });

    // Load holidays. holidays stays an array of YYYY-MM-DD strings.
    const loaded = mergeHolidayDates([], settings.holidays || [], 100).holidays;
    holidays = loaded;
    holidayNames = sanitizeHolidayNames(settings.holidayNames || {}, holidays);
    holidayLog = capHolidayLog(Array.isArray(settings.holidayLog) ? settings.holidayLog : []);

    pendingSelection.clear();
    lastClickedDate = null;
    rangeMode = false;
    rangeToggleButton.setAttribute("aria-pressed", "false");
    presetPreview = [];
    presetPreviewPanel.hidden = true;
    presetsPanel.hidden = true;
    presetsButton.setAttribute("aria-expanded", "false");

    const today = todayDateString();
    viewYear = Number(today.slice(0, 4));
    viewMonth = Number(today.slice(5, 7)) - 1;
    focusedDate = today;
    populateYearSelect(viewYear);
    presetYearInput.value = String(viewYear);
    holidayNameInput.value = "";

    renderAllHolidayViews();
    clearHolidayMessage();
    clearStatus();
  } catch (error) {
    console.error("Failed to load settings:", error);
    showStatus("Failed to load settings. Please refresh.", true);
  }
}

function formatDateDisplay(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  return `${WEEKDAY_NAMES[weekdaySun0ForDate(dateStr)]}, ${MONTH_NAMES[month - 1]} ${day}, ${year}`;
}

function formatShortDate(dateStr) {
  const [, month, day] = dateStr.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]} ${day}`;
}

function formatMonthYear(dateStr) {
  const [year, month] = dateStr.split("-").map(Number);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

function updateHolidayCount() {
  holidayCount.textContent = `${holidays.length} / 100 holidays`;
}

function renderAllHolidayViews() {
  renderHolidays();
  renderCalendar();
  updateHolidayCount();
  updateSelectionSummary();
}

function renderHolidays() {
  holidayList.replaceChildren();
  const sorted = [...holidays].sort();

  if (sorted.length === 0) {
    const empty = document.createElement("p");
    empty.className = "holiday-empty";
    empty.textContent = "No holidays added yet.";
    holidayList.appendChild(empty);
    updateHolidayCount();
    return;
  }

  const groups = new Map();
  sorted.forEach((dateStr) => {
    const monthKey = dateStr.slice(0, 7);
    if (!groups.has(monthKey)) groups.set(monthKey, []);
    groups.get(monthKey).push(dateStr);
  });

  for (const [monthKey, dates] of groups) {
    const group = document.createElement("div");
    group.className = "holiday-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", formatMonthYear(monthKey + "-01"));

    const title = document.createElement("h5");
    title.className = "holiday-group__title";
    title.textContent = formatMonthYear(monthKey + "-01");
    group.appendChild(title);

    const chips = document.createElement("div");
    chips.className = "holiday-group__chips";
    chips.setAttribute("role", "list");

    dates.forEach((dateStr) => {
      const name = holidayNames[dateStr] || "";
      const chip = document.createElement("div");
      chip.className = "holiday-chip";
      chip.setAttribute("role", "listitem");

      const dateEl = document.createElement("span");
      dateEl.className = "holiday-chip__date";
      dateEl.textContent = formatDateDisplay(dateStr);
      chip.appendChild(dateEl);

      const nameEl = document.createElement("span");
      nameEl.className = "holiday-chip__name";
      nameEl.textContent = name || "No name";
      chip.appendChild(nameEl);

      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "holiday-chip__remove";
      removeButton.textContent = "×";
      removeButton.setAttribute(
        "aria-label",
        `Remove holiday ${dateStr}${name ? ` (${name})` : ""}`
      );
      removeButton.addEventListener("click", () => removeHoliday(dateStr));
      chip.appendChild(removeButton);

      chips.appendChild(chip);
    });

    group.appendChild(chips);
    holidayList.appendChild(group);
  }

  updateHolidayCount();
}

function populateYearSelect(centerYear) {
  const years = [];
  for (let year = centerYear - 10; year <= centerYear + 10; year++) {
    years.push(year);
  }
  if (!years.includes(viewYear)) years.push(viewYear);
  years.sort((a, b) => a - b);

  yearSelect.replaceChildren();
  years.forEach((year) => {
    const option = document.createElement("option");
    option.value = String(year);
    option.textContent = String(year);
    yearSelect.appendChild(option);
  });
  yearSelect.value = String(viewYear);
}

function ensureYearOption(year) {
  const value = String(year);
  const exists = Array.from(yearSelect.options).some((option) => option.value === value);
  if (exists) return;
  const option = document.createElement("option");
  option.value = value;
  option.textContent = value;
  yearSelect.appendChild(option);
  const options = Array.from(yearSelect.options).sort((a, b) => Number(a.value) - Number(b.value));
  yearSelect.replaceChildren(...options);
}

function renderCalendar() {
  if (!monthLabel || !calendarGrid) return;

  monthLabel.textContent = `${MONTH_NAMES[viewMonth]} ${viewYear}`;
  ensureYearOption(viewYear);
  yearSelect.value = String(viewYear);
  calendarGrid.replaceChildren();

  const firstDate = formatDateString(viewYear, viewMonth + 1, 1);
  const firstWeekday = weekdaySun0ForDate(firstDate);
  const leadingSpacers = (firstWeekday + 6) % 7; // Monday-first grid
  const numberOfDays = daysInMonth(viewYear, viewMonth + 1);
  const today = todayDateString();
  const visibleMonthKey = firstDate.slice(0, 7);
  const tabbableDate = focusedDate && focusedDate.slice(0, 7) === visibleMonthKey
    ? focusedDate
    : firstDate;

  for (let i = 0; i < leadingSpacers; i++) {
    const spacer = document.createElement("div");
    spacer.className = "holiday-day-spacer";
    spacer.setAttribute("aria-hidden", "true");
    calendarGrid.appendChild(spacer);
  }

  for (let day = 1; day <= numberOfDays; day++) {
    const dateStr = formatDateString(viewYear, viewMonth + 1, day);
    const weekday = weekdaySun0ForDate(dateStr);
    const isHoliday = holidays.includes(dateStr);
    const isSelected = pendingSelection.has(dateStr);
    const name = holidayNames[dateStr] || "";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "holiday-day";
    button.dataset.date = dateStr;
    button.setAttribute("role", "gridcell");
    button.setAttribute("aria-selected", String(isSelected));
    button.setAttribute(
      "aria-label",
      `${formatDateDisplay(dateStr)}${isHoliday ? ", holiday" : ""}${name ? `: ${name}` : ""}${isSelected ? ", selected" : ""}`
    );
    if (dateStr === today) button.classList.add("holiday-day--today");
    if (weekday === 0 || weekday === 6) button.classList.add("holiday-day--weekend");
    if (isHoliday) button.classList.add("holiday-day--holiday");
    if (isSelected) button.classList.add("holiday-day--selected");
    if (dateStr === tabbableDate) {
      button.tabIndex = 0;
    } else {
      button.tabIndex = -1;
    }
    button.textContent = String(day);
    button.addEventListener("click", (event) => handleDayClick(dateStr, event));
    calendarGrid.appendChild(button);
  }
}

function focusDay(dateStr) {
  const focus = () => {
    const button = calendarGrid.querySelector(`[data-date="${dateStr}"]`);
    if (button) button.focus();
  };
  if (window.requestAnimationFrame) {
    window.requestAnimationFrame(focus);
  } else {
    setTimeout(focus, 0);
  }
}

function changeMonth(delta) {
  let nextMonth = viewMonth + delta;
  let nextYear = viewYear;
  if (nextMonth < 0) {
    nextMonth = 11;
    nextYear -= 1;
  } else if (nextMonth > 11) {
    nextMonth = 0;
    nextYear += 1;
  }
  viewYear = nextYear;
  viewMonth = nextMonth;
  focusedDate = formatDateString(viewYear, viewMonth + 1, 1);
  ensureYearOption(viewYear);
  renderCalendar();
}

function handleDayClick(dateStr, event) {
  const useRange = Boolean(event.shiftKey) || rangeMode;
  clearHolidayMessage();

  if (useRange) {
    if (!lastClickedDate) {
      pendingSelection.add(dateStr);
      lastClickedDate = dateStr;
      setHolidayMessage(`Range start ${formatShortDate(dateStr)}. Choose the end date.`, "warn");
    } else {
      const start = lastClickedDate <= dateStr ? lastClickedDate : dateStr;
      const end = lastClickedDate <= dateStr ? dateStr : lastClickedDate;
      const rangeDates = enumerateDateRange(start, end);
      rangeDates.forEach((d) => pendingSelection.add(d));
      lastClickedDate = dateStr;
      setHolidayMessage(
        `Selected ${rangeDates.length} day${rangeDates.length === 1 ? "" : "s"} from ${formatShortDate(start)} to ${formatShortDate(end)}.`,
        "warn"
      );
    }
  } else {
    if (pendingSelection.has(dateStr)) {
      pendingSelection.delete(dateStr);
    } else {
      pendingSelection.add(dateStr);
    }
    lastClickedDate = dateStr;
  }

  focusedDate = dateStr;
  renderAllHolidayViews();
  focusDay(dateStr);
}

function handleCalendarKeydown(event) {
  const target = event.target.closest(".holiday-day");
  if (!target) return;
  const dateStr = target.dataset.date;
  if (!dateStr) return;

  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    handleDayClick(dateStr, event);
    return;
  }

  let delta = 0;
  if (event.key === "ArrowLeft") delta = -1;
  else if (event.key === "ArrowRight") delta = 1;
  else if (event.key === "ArrowUp") delta = -7;
  else if (event.key === "ArrowDown") delta = 7;
  else return;

  event.preventDefault();
  const nextDate = addDaysToDateString(dateStr, delta);
  if (!nextDate || !isValidDateString(nextDate)) return;

  const [nextYear, nextMonth] = nextDate.split("-").map(Number);
  focusedDate = nextDate;
  if (nextYear !== viewYear || nextMonth - 1 !== viewMonth) {
    viewYear = nextYear;
    viewMonth = nextMonth - 1;
    ensureYearOption(viewYear);
  }
  renderCalendar();
  focusDay(nextDate);
}

function updateSelectionSummary() {
  const count = pendingSelection.size;
  addSelectedButton.disabled = count === 0;
  clearSelectionButton.disabled = count === 0;

  if (count === 0) {
    selectionSummary.textContent = "No days selected.";
    return;
  }

  const selected = [...pendingSelection].sort();
  const today = todayDateString();
  const pastCount = selected.filter((d) => d < today).length;
  let text = `${count} day${count === 1 ? "" : "s"} selected`;
  if (pastCount > 0) {
    text += `, including ${pastCount} past date${pastCount === 1 ? "" : "s"}. Past attendance reports will not be recalculated.`;
  } else {
    text += ".";
  }
  selectionSummary.textContent = text;
}

function addSelectedHolidays() {
  const selected = [...pendingSelection].sort();
  if (selected.length === 0) {
    setHolidayMessage("Select at least one day.");
    return;
  }

  const name = normalizeHolidayName(holidayNameInput.value);
  const today = todayDateString();
  const result = mergeHolidayDates(holidays, selected, 100);

  if (result.added.length === 0) {
    const parts = [];
    if (result.duplicates.length) parts.push(`${result.duplicates.length} duplicate date${result.duplicates.length === 1 ? "" : "s"} ignored.`);
    if (result.overflow.length) parts.push(`${result.overflow.length} date${result.overflow.length === 1 ? "" : "s"} skipped because the 100-holiday limit was reached.`);
    if (result.invalid.length) parts.push(`${result.invalid.length} invalid date${result.invalid.length === 1 ? "" : "s"} ignored.`);
    setHolidayMessage(parts.length ? parts.join(" ") : "No holidays were added.");
    return;
  }

  holidays = result.holidays;
  result.added.forEach((dateStr) => {
    if (name) {
      holidayNames[dateStr] = name;
    } else {
      delete holidayNames[dateStr];
    }
    logHoliday(dateStr, "added");
  });
  holidayNames = sanitizeHolidayNames(holidayNames, holidays);

  pendingSelection.clear();
  lastClickedDate = null;
  holidayNameInput.value = "";
  renderAllHolidayViews();

  const parts = [`Added ${result.added.length} holiday${result.added.length === 1 ? "" : "s"}.`];
  if (result.duplicates.length) parts.push(`${result.duplicates.length} duplicate date${result.duplicates.length === 1 ? "" : "s"} ignored.`);
  if (result.overflow.length) parts.push(`${result.overflow.length} date${result.overflow.length === 1 ? "" : "s"} skipped because the 100-holiday limit was reached.`);
  if (result.invalid.length) parts.push(`${result.invalid.length} invalid date${result.invalid.length === 1 ? "" : "s"} ignored.`);
  if (selected.some((d) => d < today)) {
    parts.push("Past dates were included; past attendance reports will not be recalculated.");
  }
  const hasWarning = result.duplicates.length > 0 || result.overflow.length > 0 || result.invalid.length > 0 || selected.some((d) => d < today);
  setHolidayMessage(parts.join(" "), hasWarning ? "warn" : "success");
}

function removeHoliday(dateStr) {
  const name = holidayNames[dateStr] || "";
  const isPast = dateStr < todayDateString();
  let message = `Remove ${formatDateDisplay(dateStr)}${name ? ` (${name})` : ""}?`;
  if (isPast) {
    message += "\n\nThis is a past date. Past attendance reports will not be recalculated.";
  }
  if (typeof window.confirm === "function" && !window.confirm(message)) return;

  holidays = holidays.filter((d) => d !== dateStr);
  delete holidayNames[dateStr];
  pendingSelection.delete(dateStr);
  if (lastClickedDate === dateStr) lastClickedDate = null;
  logHoliday(dateStr, "removed");
  renderAllHolidayViews();
  setHolidayMessage(`Removed ${formatDateDisplay(dateStr)}.`, "success");
}

function logHoliday(dateStr, action) {
  const staff = currentStaff || getCurrentStaff() || {};
  holidayLog.push({
    date: dateStr,
    action,
    by: staff.uid || "unknown",
    at: new Date().toISOString()
  });
  holidayLog = capHolidayLog(holidayLog);
}

function generatePresetPreview() {
  const year = Number(presetYearInput.value);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    setHolidayMessage("Enter a valid preset year between 1900 and 2200.");
    return;
  }

  presetPreview = FIXED_PH_HOLIDAYS.map((holiday) => ({
    date: formatDateString(year, holiday.month, holiday.day),
    name: holiday.name
  }));
  presetGenerateButton.textContent = `Preview common fixed-date PH holidays for ${year}`;
  renderPresetPreview();
  presetPreviewPanel.hidden = false;
  setHolidayMessage(`Preview ready for ${year}. Edit the rows, then confirm to add them.`, "warn");
}

function renderPresetPreview() {
  presetPreviewList.replaceChildren();
  presetAddPreviewButton.disabled = presetPreview.length === 0;

  if (presetPreview.length === 0) {
    const empty = document.createElement("p");
    empty.className = "holiday-empty";
    empty.textContent = "No dates left in the preview.";
    presetPreviewList.appendChild(empty);
    return;
  }

  presetPreview.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "holiday-preset-row";

    const dateInput = document.createElement("input");
    dateInput.type = "date";
    dateInput.value = item.date;
    dateInput.setAttribute("aria-label", `Preview holiday date ${index + 1}`);
    dateInput.addEventListener("input", () => {
      presetPreview[index].date = dateInput.value;
    });

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 60;
    nameInput.value = item.name;
    nameInput.setAttribute("aria-label", `Preview holiday name ${index + 1}`);
    nameInput.addEventListener("input", () => {
      presetPreview[index].name = nameInput.value;
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "holiday-chip__remove";
    removeButton.textContent = "×";
    removeButton.setAttribute("aria-label", `Remove preview row ${index + 1}`);
    removeButton.addEventListener("click", () => {
      presetPreview.splice(index, 1);
      renderPresetPreview();
    });

    row.appendChild(dateInput);
    row.appendChild(nameInput);
    row.appendChild(removeButton);
    presetPreviewList.appendChild(row);
  });
}

function applyPresetPreview() {
  if (presetPreview.length === 0) {
    setHolidayMessage("No previewed dates to add.");
    return;
  }

  const entries = [];
  const invalid = [];
  presetPreview.forEach((item) => {
    if (!isValidDateString(item.date)) {
      invalid.push(item.date);
      return;
    }
    entries.push({ date: item.date, name: normalizeHolidayName(item.name) });
  });

  if (entries.length === 0) {
    setHolidayMessage("The preview has no valid dates to add.");
    return;
  }

  const dates = entries.map((entry) => entry.date);
  const nameByDate = new Map(entries.map((entry) => [entry.date, entry.name]));
  const today = todayDateString();
  const result = mergeHolidayDates(holidays, dates, 100);

  if (result.added.length === 0) {
    const parts = [];
    if (result.duplicates.length) parts.push(`${result.duplicates.length} duplicate date${result.duplicates.length === 1 ? "" : "s"} ignored.`);
    if (result.overflow.length) parts.push(`${result.overflow.length} date${result.overflow.length === 1 ? "" : "s"} skipped because the 100-holiday limit was reached.`);
    if (invalid.length) parts.push(`${invalid.length} invalid preview date${invalid.length === 1 ? "" : "s"} ignored.`);
    setHolidayMessage(parts.length ? parts.join(" ") : "No holidays were added.");
    return;
  }

  holidays = result.holidays;
  result.added.forEach((dateStr) => {
    const name = nameByDate.get(dateStr) || "";
    if (name) {
      holidayNames[dateStr] = name;
    } else {
      delete holidayNames[dateStr];
    }
    logHoliday(dateStr, "added");
  });
  holidayNames = sanitizeHolidayNames(holidayNames, holidays);
  renderAllHolidayViews();

  const parts = [`Added ${result.added.length} previewed holiday${result.added.length === 1 ? "" : "s"}.`];
  if (result.duplicates.length) parts.push(`${result.duplicates.length} duplicate date${result.duplicates.length === 1 ? "" : "s"} ignored.`);
  if (result.overflow.length) parts.push(`${result.overflow.length} date${result.overflow.length === 1 ? "" : "s"} skipped because the 100-holiday limit was reached.`);
  if (invalid.length) parts.push(`${invalid.length} invalid preview date${invalid.length === 1 ? "" : "s"} ignored.`);
  if (dates.some((d) => d < today)) {
    parts.push("Past dates were included; past attendance reports will not be recalculated.");
  }
  const hasWarning = result.duplicates.length > 0 || result.overflow.length > 0 || invalid.length > 0 || dates.some((d) => d < today);
  setHolidayMessage(parts.join(" "), hasWarning ? "warn" : "success");
}

function setupHolidayEventListeners() {
  if (!calendarGrid) return;

  populateYearSelect(viewYear);
  presetYearInput.value = String(viewYear);
  calendarGrid.addEventListener("keydown", handleCalendarKeydown);

  prevMonthButton.addEventListener("click", () => changeMonth(-1));
  nextMonthButton.addEventListener("click", () => changeMonth(1));

  yearSelect.addEventListener("change", () => {
    const selectedYear = Number(yearSelect.value);
    if (!Number.isInteger(selectedYear)) return;
    viewYear = selectedYear;
    focusedDate = formatDateString(viewYear, viewMonth + 1, 1);
    renderCalendar();
  });

  rangeToggleButton.addEventListener("click", () => {
    rangeMode = !rangeMode;
    rangeToggleButton.setAttribute("aria-pressed", String(rangeMode));
    lastClickedDate = null;
    if (rangeMode) {
      calendarHint.textContent = "Range mode on: click a start date, then an end date. Click Range again to return to single-day selection.";
    } else {
      calendarHint.textContent = "Click a day to select it. Shift-click or turn on Range to select a span. Use arrow keys and Enter/Space in the calendar.";
    }
    renderCalendar();
  });

  presetsButton.addEventListener("click", () => {
    const willOpen = presetsPanel.hidden;
    presetsPanel.hidden = !willOpen;
    presetsButton.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      presetYearInput.value = String(viewYear);
      generatePresetPreview();
    }
  });

  presetGenerateButton.addEventListener("click", generatePresetPreview);
  presetAddPreviewButton.addEventListener("click", applyPresetPreview);
  presetCancelButton.addEventListener("click", () => {
    presetPreview = [];
    presetPreviewList.replaceChildren();
    presetPreviewPanel.hidden = true;
    presetsPanel.hidden = true;
    presetsButton.setAttribute("aria-expanded", "false");
    clearHolidayMessage();
  });

  addSelectedButton.addEventListener("click", addSelectedHolidays);
  clearSelectionButton.addEventListener("click", () => {
    pendingSelection.clear();
    lastClickedDate = null;
    clearHolidayMessage();
    renderAllHolidayViews();
  });

  holidayNameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addSelectedHolidays();
    }
  });
}

function validateForm() {
  clearFieldErrors();
  daysError.textContent = "";
  holidayError.textContent = "";
  holidayError.style.color = "";
  let valid = true;

  const start = document.querySelector("#school-year-start").value;
  const end = document.querySelector("#school-year-end").value;
  const lateAfter = document.querySelector("#late-after").value;
  const absentAfter = document.querySelector("#absent-after").value;
  const schoolName = document.querySelector("#school-name").value.trim();
  const earlyDepartureBefore = document.querySelector("#early-departure-before").value.trim();

  // Validate school name (fallback is applied on save when blank)
  if (schoolName.length > 120) {
    setFieldError("school-name", "School name must be 120 characters or fewer.");
    valid = false;
  }

  // Check at least one day selected
  const selectedDays = Array.from(document.querySelectorAll('input[name="schoolDays"]:checked')).map(cb => Number(cb.value));
  if (selectedDays.length === 0) {
    daysError.textContent = "Select at least one school day.";
    valid = false;
  }

  // Validate dates if provided
  if (start && end) {
    if (start >= end) {
      setFieldError("school-year-end", "School year end must be after start.");
      valid = false;
    }
  }

  // Validate times
  if (lateAfter && absentAfter) {
    const lateMinutes = parseTimeToMinutes(lateAfter);
    const absentMinutes = parseTimeToMinutes(absentAfter);
    if (lateMinutes >= absentMinutes) {
      setFieldError("absent-after", "Absent after must be later than late after.");
      valid = false;
    }
  }

  // Early departure is optional; blank disables it.
  if (earlyDepartureBefore && !/^([01]\d|2[0-3]):[0-5]\d$/.test(earlyDepartureBefore)) {
    setFieldError("early-departure-before", "Enter a valid time (HH:MM) or leave blank.");
    valid = false;
  }

  // Validate holidays count
  if (holidays.length > 100) {
    holidayError.textContent = "Maximum 100 holidays allowed.";
    valid = false;
  }

  return { valid, selectedDays };
}

function parseTimeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearStatus();
  formMessage.textContent = "";

  const { valid, selectedDays } = validateForm();
  if (!valid) {
    formMessage.textContent = "Please correct the highlighted fields.";
    formMessage.style.color = "#b42318";
    return;
  }

  saveButton.disabled = true;
  saveButton.textContent = "Saving…";

  try {
    const settingsRef = doc(db, "settings", "school");
    const staff = getCurrentStaff();
    holidayNames = sanitizeHolidayNames(holidayNames, holidays);
    holidayLog = capHolidayLog(holidayLog);
    const savedSchoolName = document.querySelector("#school-name").value.trim() || DEFAULT_SETTINGS.schoolName;
    const savedEarlyDepartureBefore = document.querySelector("#early-departure-before").value.trim();
    await setDoc(settingsRef, {
      schoolName: savedSchoolName,
      schoolYearStart: document.querySelector("#school-year-start").value || null,
      schoolYearEnd: document.querySelector("#school-year-end").value || null,
      schoolDays: selectedDays,
      lateAfter: document.querySelector("#late-after").value || DEFAULT_SETTINGS.lateAfter,
      absentAfter: document.querySelector("#absent-after").value || DEFAULT_SETTINGS.absentAfter,
      earlyDepartureBefore: savedEarlyDepartureBefore,
      holidays,
      holidayNames,
      holidayLog,
      updatedAt: serverTimestamp(),
      updatedBy: staff.uid
    });
    setSchoolNameFromSettings({ schoolName: savedSchoolName });

    showStatus("Settings saved successfully.", false);
    formMessage.textContent = "Settings saved.";
    formMessage.style.color = "#28745e";
  } catch (error) {
    console.error("Failed to save settings:", error);
    showStatus("Failed to save settings. Please try again.", true);
    formMessage.textContent = "Save failed. Check your connection and permissions.";
    formMessage.style.color = "#b42318";
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = "Save Settings";
  }
});
