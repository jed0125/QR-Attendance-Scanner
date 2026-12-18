// tests/reports-tests.mjs
// Node test: execute the real renderSummaryTable from js/reports.js against a
// DOM stub and verify the withdrawn-student label in the on-screen summary.
// Run: node tests/reports-tests.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
function check(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

// --- Minimal DOM stub --------------------------------------------------------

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

const bySel = new Map();
const fakeDoc = {
  createElement: (tag) => new FakeElement(tag),
  querySelector: (sel) => {
    if (!bySel.has(sel)) bySel.set(sel, new FakeElement("div"));
    return bySel.get(sel);
  },
  querySelectorAll: () => [],
  body: new FakeElement("body")
};

// --- Load the real module with its imports stubbed ---------------------------

const source = readFileSync(join(root, "js", "reports.js"), "utf8");
const stripped = source.replace(/^import .*$/gm, "");

const noop = () => {};
const factory = new Function(
  "getFirestore", "collection", "query", "where", "getDocs", "app",
  "initAuthGuard", "getCurrentStaff", "hidePageContent", "showPageContent", "signOutAndRedirect",
  "initStaffNav",
  "DEFAULT_SETTINGS", "todayLogDay", "DAY_MS", "getDayStatus", "getStatusDisplay",
  "summarize", "formatLogDay", "dayToDateString", "weekdayMon1",
  "downloadCsv",
  "document", "window",
  stripped + `
  return {
    renderSummaryTable,
    __setAllReportData: (d) => { allReportData = d; }
  };`
);

// Silence the expected "Failed to load settings" from the stubbed dynamic
// Firebase import inside loadSettings().
const origError = console.error;
console.error = () => {};
const mod = factory(
  () => ({}),                       // getFirestore
  () => ({}),                       // collection
  () => ({}),                       // query
  () => ({}),                       // where
  async () => ({ size: 0, forEach: noop }), // getDocs
  {},                               // app
  () => Promise.resolve({ uid: "u1", role: "admin" }), // initAuthGuard
  () => ({}),                       // getCurrentStaff
  noop,                             // hidePageContent
  noop,                             // showPageContent
  noop,                             // signOutAndRedirect
  noop,                             // initStaffNav
  { schoolYearStart: "2026-01-01", schoolYearEnd: "2026-12-31", schoolDays: [1, 2, 3, 4, 5], lateAfter: "08:00", absentAfter: "09:00", holidays: [] }, // DEFAULT_SETTINGS
  () => 0,                          // todayLogDay
  86400000,                         // DAY_MS
  () => ({ status: "present" }),    // getDayStatus
  () => ({ present: 0, late: 0, absent: 0, missingTimeOut: 0, attendanceRate: 0, schoolDays: 0 }), // summarize
  () => ({ text: "Present", className: "chip" }), // getStatusDisplay
  () => "2026-01-01",               // formatLogDay
  () => "2026-01-01",               // dayToDateString
  () => 1,                          // weekdayMon1
  noop,                             // downloadCsv
  fakeDoc,                          // document
  { location: { href: "" } }        // window
);
// Let the async boot (.then chain) settle before rendering.
await Promise.resolve();
await new Promise((r) => setTimeout(r, 50));
console.error = origError;

// --- Static source check -----------------------------------------------------

check(
  source.includes('nameCell.textContent += " (Withdrawn)"'),
  "reports.js appends ' (Withdrawn)' to the name cell"
);
check(
  source.includes('row.student.status === "withdrawn"'),
  "reports.js gates the label on status === 'withdrawn'"
);

// --- Behavioral: renderSummaryTable with the stub DOM ------------------------

const summaryBody = fakeDoc.querySelector("#summary-body");
const summaryTable = fakeDoc.querySelector("#summary-table");
const summaryEmpty = fakeDoc.querySelector("#summary-empty");

const row = (name, status, rate) => ({
  student: { studentName: name, status, gradeSection: "G1" },
  summary: { schoolDays: 5, present: 4, late: 0, absent: 1, missingTimeOut: 0, attendanceRate: rate },
  days: []
});

mod.__setAllReportData([
  row("Alex Example", "withdrawn", 80),
  row("Blair Sample", "active", 100)
]);
mod.renderSummaryTable();

const trs = summaryBody.children.filter((c) => c.tagName === "TR");
check(trs.length === 2, `summary table rendered 2 rows (got ${trs.length})`);
// sortColumn defaults to "rate" desc, so Bob (100) renders first.
check(
  trs[0] && trs[0].children[0] && trs[0].children[0].textContent === "Blair Sample",
  `active student name renders unchanged (got ${trs[0] && trs[0].children[0] && trs[0].children[0].textContent})`
);
check(
  trs[1] && trs[1].children[0] && trs[1].children[0].textContent === "Alex Example (Withdrawn)",
  `withdrawn student name renders with "(Withdrawn)" (got ${trs[1] && trs[1].children[0] && trs[1].children[0].textContent})`
);

// Empty state still works.
mod.__setAllReportData([]);
mod.renderSummaryTable();
check(summaryTable.hidden === true, "empty data hides the summary table");
check(summaryEmpty.hidden === false, "empty data shows the empty message");

console.log(`\nReports test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
