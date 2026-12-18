// tests/holiday-helper-tests.mjs
// Node unit tests for the plain-string holiday date/range helpers in
// js/school-calendar.js. Run: node tests/holiday-helper-tests.mjs

import * as Cal from "../js/school-calendar.js";

let pass = 0;
let fail = 0;

function assert(cond, label, detail = "") {
  if (cond) {
    pass++;
    console.log(`✓ PASS: ${label}`);
  } else {
    fail++;
    console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}

function assertEqual(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  assert(ok, label, ok ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// --- Date validation --------------------------------------------------------

assertEqual(Cal.isValidDateString("2026-06-15"), true, "valid date string");
assertEqual(Cal.isValidDateString("2024-02-29"), true, "leap day is valid");
assertEqual(Cal.isValidDateString("2026-02-29"), false, "non-leap Feb 29 is invalid");
assertEqual(Cal.isValidDateString("2026-13-01"), false, "month 13 is invalid");
assertEqual(Cal.isValidDateString("2026-6-5"), false, "non-padded date is invalid");
assertEqual(Cal.isValidDateString("not-a-date"), false, "garbage date is invalid");

// --- Day arithmetic and weekday --------------------------------------------

assertEqual(Cal.addDaysToDateString("2026-01-31", 1), "2026-02-01", "add day across month boundary");
assertEqual(Cal.addDaysToDateString("2025-12-31", 1), "2026-01-01", "add day across year boundary");
assertEqual(Cal.addDaysToDateString("2024-02-28", 1), "2024-02-29", "add day into leap day");
assertEqual(Cal.addDaysToDateString("2026-01-01", -1), "2025-12-31", "subtract day across year boundary");
assertEqual(Cal.weekdaySun0ForDate("2026-06-15"), 1, "2026-06-15 is Monday (Sunday=0)");
assertEqual(Cal.weekdaySun0ForDate("2026-06-14"), 0, "2026-06-14 is Sunday");

// --- Ranges across month and year boundaries --------------------------------

assertEqual(
  Cal.enumerateDateRange("2026-01-30", "2026-02-02"),
  ["2026-01-30", "2026-01-31", "2026-02-01", "2026-02-02"],
  "range crosses month boundary"
);
assertEqual(
  Cal.enumerateDateRange("2025-12-30", "2026-01-02"),
  ["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"],
  "range crosses year boundary"
);
assertEqual(
  Cal.enumerateDateRange("2026-02-28", "2026-03-01"),
  ["2026-02-28", "2026-03-01"],
  "range crosses non-leap February boundary"
);
assertEqual(
  Cal.enumerateDateRange("2024-02-28", "2024-03-01"),
  ["2024-02-28", "2024-02-29", "2024-03-01"],
  "range includes leap day"
);
assertEqual(Cal.enumerateDateRange("2026-02-02", "2026-01-30"), [], "reversed range returns empty");
assertEqual(Cal.enumerateDateRange("2026-01-01", "2026-01-01"), ["2026-01-01"], "single-day range");

// --- Duplicates and the 100-holiday limit -----------------------------------

const merged = Cal.mergeHolidayDates(
  ["2026-01-01"],
  ["2026-01-01", "2026-02-01", "2026-02-01", "bad-date"],
  100
);
assertEqual(merged.holidays, ["2026-01-01", "2026-02-01"], "merge deduplicates existing and new dates");
assertEqual(merged.added, ["2026-02-01"], "merge reports only newly added dates");
assertEqual(merged.duplicates, ["2026-01-01", "2026-02-01"], "merge reports duplicates");
assertEqual(merged.invalid, ["bad-date"], "merge reports invalid dates");

const existing99 = Array.from({ length: 99 }, (_, i) => {
  const date = Cal.addDaysToDateString("2026-01-01", i);
  return date;
});
const limited = Cal.mergeHolidayDates(
  existing99,
  ["2026-04-10", "2026-04-11", "2026-04-12"],
  100
);
assertEqual(limited.holidays.length, 100, "100-holiday limit is enforced");
assertEqual(limited.added, ["2026-04-10"], "only the date that fits is added at the limit");
assertEqual(limited.overflow, ["2026-04-11", "2026-04-12"], "dates beyond the limit are reported as overflow");
assertEqual(limited.holidays.includes("2026-04-10"), true, "date that fits is present");
assertEqual(limited.holidays.includes("2026-04-11"), false, "date over limit is absent");

// --- Names and audit log ----------------------------------------------------

assertEqual(Cal.normalizeHolidayName("  Holy Week  "), "Holy Week", "name is trimmed");
assertEqual(Cal.normalizeHolidayName("x".repeat(80)).length, 60, "name is capped at 60 chars");
assertEqual(
  Cal.sanitizeHolidayNames(
    {
      "2026-06-12": "Independence Day",
      "2026-06-13": "Not a holiday",
      "2026-06-14": "   "
    },
    ["2026-06-12", "2026-06-14"]
  ),
  { "2026-06-12": "Independence Day" },
  "names are limited to holiday dates and non-empty values"
);

const log = Array.from({ length: 60 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, action: "added" }));
const capped = Cal.capHolidayLog(log);
assertEqual(capped.length, 50, "holiday log is capped at 50");
assertEqual(capped[0].date, "2026-01-11", "holiday log keeps the last 50 entries");

// --- Defaults ---------------------------------------------------------------

assertEqual(Cal.DEFAULT_SETTINGS.holidayNames, {}, "DEFAULT_SETTINGS has holidayNames object");
assertEqual(Cal.DEFAULT_SETTINGS.holidayLog, [], "DEFAULT_SETTINGS has holidayLog array");
assertEqual(Cal.isValidDateString(Cal.todayDateString()), true, "todayDateString returns a valid YYYY-MM-DD string");

console.log(`\nHoliday helper test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
