/**
 * School Calendar — Shared pure functions for late/absent logic and date helpers.
 * No Firebase dependencies. Can be imported as an ES module.
 */

export const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000; // +8 hours in ms
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Default settings used when settings/school document doesn't exist.
 */
export const DEFAULT_SETTINGS = {
  schoolYearStart: null, // YYYY-MM-DD string or null
  schoolYearEnd: null,   // YYYY-MM-DD string or null
  schoolDays: [1, 2, 3, 4, 5], // Monday-Friday (1=Monday, 7=Sunday)
  lateAfter: "08:00",    // HH:MM 24-hour
  absentAfter: "10:00",  // HH:MM 24-hour
  // Blank disables early-departure notifications. The admin form shows "15:00"
  // only as a placeholder, not as a runtime default.
  earlyDepartureBefore: "",
  schoolName: "General Santos City National High School", // fallback for settings/school.schoolName
  holidays: [],          // array of YYYY-MM-DD strings
  holidayNames: {},      // map of YYYY-MM-DD -> holiday name (max 60 chars)
  holidayLog: []         // capped audit log: {date, action, by, at}
};

/**
 * Convert a logDay (days since epoch with Manila offset) to a YYYY-MM-DD date string.
 * logDay is computed as floor((millis + 28800000) / 86400000).
 * @param {number} logDay
 * @returns {string} YYYY-MM-DD
 */
export function dayToDateString(logDay) {
  // logDay * DAY_MS gives milliseconds since epoch in Manila time (because of the +8h offset)
  const date = new Date(logDay * DAY_MS);
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

/**
 * Get today's logDay (Manila calendar day).
 * @returns {number}
 */
export function todayLogDay() {
  return Math.floor((Date.now() + MANILA_OFFSET_MS) / DAY_MS);
}

/**
 * Get the weekday for a logDay where 1=Monday, 7=Sunday.
 * logDay 0 = 1970-01-01 (Thursday). Adding 3 makes Monday=1.
 * @param {number} logDay
 * @returns {number} 1=Monday ... 7=Sunday
 */
export function weekdayMon1(logDay) {
  return ((logDay + 3) % 7) + 1;
}

// ---------------------------------------------------------------------------
// Date-only string helpers (YYYY-MM-DD)
//
// These helpers deliberately use plain strings and integer civil-date math.
// They never construct a Date in UTC and never call toISOString(), so a date
// such as "2026-06-15" cannot shift by a day because of the machine timezone.
// ---------------------------------------------------------------------------

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOLIDAY_NAME_MAX = 60;
const HOLIDAY_LOG_MAX = 50;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Number of days in a calendar month.
 * @param {number} year
 * @param {number} month - 1-12
 * @returns {number}
 */
export function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * Build a YYYY-MM-DD string from calendar parts.
 * @param {number} year
 * @param {number} month - 1-12
 * @param {number} day
 * @returns {string}
 */
export function formatDateString(year, month, day) {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Check that a value is a real calendar date in YYYY-MM-DD form.
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isValidDateString(dateStr) {
  if (typeof dateStr !== "string" || !DATE_ONLY_RE.test(dateStr)) return false;
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  return year >= 1
    && month >= 1 && month <= 12
    && day >= 1 && day <= daysInMonth(year, month);
}

// Howard Hinnant's civil-date algorithms, using integer arithmetic only.
function daysFromCivil(year, month, day) {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  const shifted = z + 719468;
  const era = Math.floor(shifted / 146097);
  const doe = shifted - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  let year = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  year += month <= 2 ? 1 : 0;
  return { year, month, day };
}

/**
 * Add a number of calendar days to a date string.
 * @param {string} dateStr - YYYY-MM-DD
 * @param {number} days - positive or negative integer
 * @returns {string|null} YYYY-MM-DD, or null for an invalid input
 */
export function addDaysToDateString(dateStr, days) {
  if (!isValidDateString(dateStr) || !Number.isInteger(days)) return null;
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  const result = civilFromDays(daysFromCivil(year, month, day) + days);
  return formatDateString(result.year, result.month, result.day);
}

/**
 * Weekday for a date string, with Sunday = 0 ... Saturday = 6.
 * @param {string} dateStr - YYYY-MM-DD
 * @returns {number|null}
 */
export function weekdaySun0ForDate(dateStr) {
  if (!isValidDateString(dateStr)) return null;
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  // 1970-01-01 was a Thursday (4).
  return ((daysFromCivil(year, month, day) + 4) % 7 + 7) % 7;
}

/**
 * Today's calendar date in Asia/Manila as YYYY-MM-DD.
 * @returns {string}
 */
export function todayDateString() {
  const result = civilFromDays(todayLogDay());
  return formatDateString(result.year, result.month, result.day);
}

/**
 * Enumerate every date from start to end inclusive.
 * Returns an empty list for invalid or reversed ranges.
 * @param {string} start - YYYY-MM-DD
 * @param {string} end - YYYY-MM-DD
 * @returns {string[]}
 */
export function enumerateDateRange(start, end) {
  if (!isValidDateString(start) || !isValidDateString(end)) return [];
  const startDay = daysFromCivil(
    Number(start.slice(0, 4)), Number(start.slice(5, 7)), Number(start.slice(8, 10))
  );
  const endDay = daysFromCivil(
    Number(end.slice(0, 4)), Number(end.slice(5, 7)), Number(end.slice(8, 10))
  );
  if (startDay > endDay) return [];

  const dates = [];
  for (let day = startDay; day <= endDay; day++) {
    const result = civilFromDays(day);
    dates.push(formatDateString(result.year, result.month, result.day));
  }
  return dates;
}

/**
 * Merge holiday dates, ignoring duplicates/invalid values and enforcing a cap.
 * @param {string[]} existing
 * @param {string[]} additions
 * @param {number} [limit=100]
 * @returns {{holidays: string[], added: string[], duplicates: string[], overflow: string[], invalid: string[]}}
 */
export function mergeHolidayDates(existing = [], additions = [], limit = 100) {
  const max = Number.isInteger(limit) && limit >= 0 ? limit : 100;
  const holidays = [];
  const seen = new Set();
  const duplicates = [];
  const overflow = [];
  const invalid = [];

  function consider(dateStr, isAddition) {
    if (!isValidDateString(dateStr)) {
      if (isAddition) invalid.push(dateStr);
      return false;
    }
    if (seen.has(dateStr)) {
      if (isAddition) duplicates.push(dateStr);
      return false;
    }
    if (holidays.length >= max) {
      if (isAddition) overflow.push(dateStr);
      return false;
    }
    seen.add(dateStr);
    holidays.push(dateStr);
    return true;
  }

  for (const dateStr of Array.isArray(existing) ? existing : []) {
    consider(dateStr, false);
  }

  const added = [];
  for (const dateStr of Array.isArray(additions) ? additions : []) {
    if (consider(dateStr, true)) added.push(dateStr);
  }

  holidays.sort();
  added.sort();
  return { holidays, added, duplicates, overflow, invalid };
}

/**
 * Trim a holiday name and enforce the 60-character maximum.
 * @param {string} name
 * @returns {string}
 */
export function normalizeHolidayName(name) {
  return String(name ?? "").trim().slice(0, HOLIDAY_NAME_MAX);
}

/**
 * Remove names for dates that are not in the holiday list.
 * @param {Object} names - map of date -> name
 * @param {string[]} holidays
 * @returns {Object}
 */
export function sanitizeHolidayNames(names, holidays) {
  const allowed = new Set(Array.isArray(holidays) ? holidays : []);
  const result = {};
  if (!names || typeof names !== "object") return result;

  for (const [dateStr, name] of Object.entries(names)) {
    if (!allowed.has(dateStr) || typeof name !== "string") continue;
    const normalized = normalizeHolidayName(name);
    if (normalized) result[dateStr] = normalized;
  }
  return result;
}

/**
 * Keep only the most recent entries in the holiday audit log.
 * @param {Object[]} log
 * @param {number} [limit=50]
 * @returns {Object[]}
 */
export function capHolidayLog(log, limit = HOLIDAY_LOG_MAX) {
  if (!Array.isArray(log)) return [];
  return log.slice(-limit);
}

/**
 * Get minutes since midnight in Manila time from a UTC timestamp.
 * @param {number} millis - UTC milliseconds since epoch
 * @returns {number} Minutes since midnight (0-1439)
 */
export function manilaMinutes(millis) {
  return Math.floor(((millis + MANILA_OFFSET_MS) % DAY_MS) / 60000);
}

/**
 * Parse HH:MM time string to minutes since midnight.
 * @param {string} timeStr - HH:MM in 24-hour format
 * @returns {number} Minutes since midnight
 */
export function parseTimeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Check if a date string (YYYY-MM-DD) is a holiday.
 * @param {string} dateStr - YYYY-MM-DD
 * @param {string[]} holidays - Array of YYYY-MM-DD strings
 * @returns {boolean}
 */
export function isHoliday(dateStr, holidays) {
  return holidays.includes(dateStr);
}

/**
 * Check if a logDay falls within the school year.
 * If schoolYearStart/End are not set, defaults to current calendar year.
 * @param {number} logDay
 * @param {Object} settings
 * @returns {boolean}
 */
export function isWithinSchoolYear(logDay, settings) {
  const dateStr = dayToDateString(logDay);
  const year = new Date().getFullYear();
  const start = settings.schoolYearStart || `${year}-01-01`;
  const end = settings.schoolYearEnd || `${year}-12-31`;
  return dateStr >= start && dateStr <= end;
}

/**
 * Determine the day status for a given calendar day.
 * @param {Object} params
 * @param {number} params.logDay - The logDay to check
 * @param {Object} params.settings - Settings object (or DEFAULT_SETTINGS)
 * @param {number} params.approvedLogDay - The logDay when student was approved
 * @param {number|null} [params.withdrawnLogDay] - The logDay when student was withdrawn; days after this are 'no_class'
 * @param {number|null} params.timeInMillis - UTC milliseconds of time_in, or null
 * @param {number|null} params.timeOutMillis - UTC milliseconds of time_out, or null
 * @param {number} params.nowMillis - Current UTC milliseconds (for "today" logic)
 * @returns {Object} { status, missingTimeOut, isToday, isPast }
 *   status: 'no_class' | 'present' | 'late' | 'absent' | 'not_yet_in'
 *   missingTimeOut: boolean (true when past day has time_in but no time_out)
 */
export function getDayStatus({
  logDay,
  settings = DEFAULT_SETTINGS,
  approvedLogDay,
  withdrawnLogDay = null,
  timeInMillis = null,
  timeOutMillis = null,
  nowMillis = Date.now()
}) {
  const dateStr = dayToDateString(logDay);
  const todayLogDay = Math.floor((nowMillis + MANILA_OFFSET_MS) / DAY_MS);
  const isToday = logDay === todayLogDay;
  const isPast = logDay < todayLogDay;

  // Check if this day is a "no class" day
  const wd = weekdayMon1(logDay);
  const isSchoolDay = settings.schoolDays.includes(wd);
  const isHolidayFlag = isHoliday(dateStr, settings.holidays);
  const withinYear = isWithinSchoolYear(logDay, settings);
  const afterApproval = logDay >= approvedLogDay;
  const isFuture = logDay > todayLogDay;
  const afterWithdrawal = withdrawnLogDay !== null && logDay > withdrawnLogDay;

  const noClass = !isSchoolDay || isHolidayFlag || !withinYear || !afterApproval || isFuture || afterWithdrawal;

  if (noClass) {
    return {
      status: "no_class",
      missingTimeOut: false,
      isToday,
      isPast
    };
  }

  const lateAfterMinutes = parseTimeToMinutes(settings.lateAfter);
  const absentAfterMinutes = parseTimeToMinutes(settings.absentAfter);

  // School day with time-in
  if (timeInMillis !== null) {
    const inMinutes = manilaMinutes(timeInMillis);
    const isLate = inMinutes > lateAfterMinutes;
    const hasMissingTimeOut = isPast && timeOutMillis === null;

    return {
      status: isLate ? "late" : "present",
      missingTimeOut: hasMissingTimeOut,
      isToday,
      isPast
    };
  }

  // School day, no time-in
  if (isToday) {
    const nowMinutes = manilaMinutes(nowMillis);
    // Before absentAfter cutoff: not_yet_in
    // After absentAfter cutoff: absent
    return {
      status: nowMinutes >= absentAfterMinutes ? "absent" : "not_yet_in",
      missingTimeOut: false,
      isToday,
      isPast
    };
  }

  // Past school day with no time-in = absent
  return {
    status: "absent",
    missingTimeOut: false,
    isToday,
    isPast
  };
}

/**
 * Summarize attendance for a list of days.
 * @param {Object[]} days - Array of day status objects from getDayStatus
 * @returns {Object} { schoolDays, present, late, absent, missingTimeOut, attendanceRate }
 */
export function summarize(days) {
  const schoolDays = days.filter(d => d.status !== "no_class").length;
  const present = days.filter(d => d.status === "present" || d.status === "late").length;
  const late = days.filter(d => d.status === "late").length;
  const absent = days.filter(d => d.status === "absent").length;
  const missingTimeOut = days.filter(d => d.missingTimeOut).length;
  const attendanceRate = schoolDays > 0 ? Math.round((present / schoolDays) * 100) : 0;

  return {
    schoolDays,
    present,
    late,
    absent,
    missingTimeOut,
    attendanceRate
  };
}

/**
 * Get the first and last logDay of a given month/year.
 * @param {number} year - e.g., 2026
 * @param {number} month - 0-11 (JS month)
 * @returns {Object} { firstLogDay, lastLogDay }
 */
export function getMonthLogDayRange(year, month) {
  const firstDate = new Date(year, month, 1);
  const lastDate = new Date(year, month + 1, 0); // last day of month
  const firstLogDay = Math.floor((firstDate.getTime() + MANILA_OFFSET_MS) / DAY_MS);
  const lastLogDay = Math.floor((lastDate.getTime() + MANILA_OFFSET_MS) / DAY_MS);
  return { firstLogDay, lastLogDay };
}

/**
 * Format a logDay as a human-readable date string (e.g., "Mon, Jan 15").
 * @param {number} logDay
 * @returns {string}
 */
export function formatLogDay(logDay) {
  const date = new Date(logDay * DAY_MS);
  return date.toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "short",
    month: "short",
    day: "numeric"
  });
}

/**
 * Format a UTC timestamp as HH:MM AM/PM in Manila time.
 * @param {number} millis
 * @returns {string}
 */
export function formatManilaTime(millis) {
  const date = new Date(millis);
  return date.toLocaleTimeString("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

/**
 * Get status display text and CSS class for a status.
 * @param {string} status
 * @returns {Object} { text, className }
 */
export function getStatusDisplay(status) {
  switch (status) {
    case "present":
      return { text: "Present", className: "status-chip--present" };
    case "late":
      return { text: "Late", className: "status-chip--late" };
    case "absent":
      return { text: "Absent", className: "status-chip--absent" };
    case "no_class":
      return { text: "No class", className: "status-chip--no-class" };
    case "not_yet_in":
      return { text: "Not yet in", className: "status-chip--not-yet-in" };
    default:
      return { text: "—", className: "status-chip--unknown" };
  }
}

/**
 * Convert UTC milliseconds to a Manila calendar logDay.
 * Mirrors the internal logDay calculation used across the app.
 * @param {number} millis - UTC milliseconds since epoch
 * @returns {number} Manila logDay
 */
export function logDayFromMillis(millis) {
  return Math.floor((millis + MANILA_OFFSET_MS) / DAY_MS);
}