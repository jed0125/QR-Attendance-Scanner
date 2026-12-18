// tests/csv-tests-runner.mjs
// Runs the actual <script type="module"> body from tests/csv-tests.html in
// Node, with only the `import { toCsv, downloadCsv } from "../js/csv.js"` line
// stubbed to the real module. This executes the test page's own assertions —
// including the fixed BOM check — without a browser.
// Run: node tests/csv-tests-runner.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
function check(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

// --- Minimal DOM stub (what the page touches) --------------------------------

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.className = "";
    this.textContent = "";
    this.hidden = false;
    this.download = "";
    this.href = "";
    this.id = "";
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
  click() { if (this._onClick) this._onClick(); }
}

const resultsDiv = new Element("div");
const summaryDiv = new Element("div");
// The test page references HTMLAnchorElement.prototype.click.
globalThis.HTMLAnchorElement = class HTMLAnchorElement extends Element {};
globalThis.document = {
  body: new Element("body"),
  createElement: (tag) => (tag === "a" ? new HTMLAnchorElement(tag) : new Element(tag)),
  getElementById: (id) => (id === "results" ? resultsDiv : id === "summary" ? summaryDiv : null),
  querySelector: () => null,
  querySelectorAll: () => []
};

// --- Extract the test page's script body -------------------------------------

const html = readFileSync(join(root, "tests", "csv-tests.html"), "utf8");
const scriptMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  console.error("no module script found in tests/csv-tests.html");
  process.exit(1);
}
let js = scriptMatch[1];
check(js.includes("capturedBlob.arrayBuffer()"), "test page now asserts on arrayBuffer bytes");
check(!js.includes('capturedBlob.text().then((text) => {\n        assert(text.startsWith'), "old text-based BOM assertion is gone");
check(js.includes('bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF'), "test page asserts the EF BB BF byte sequence");

// Stub the page imports (they are the only imports the page has).
const importRe = /import \{ toCsv, downloadCsv \} from "\.\.\/js\/csv\.js";/;
check(importRe.test(js), "test page imports toCsv/downloadCsv from ../js/csv.js");
js = js.replace(importRe, "const { toCsv, downloadCsv } = globalThis.__csv;");

const phoneImportRe = /import \{ formatGuardianPhone \} from "\.\.\/js\/phone\.js";/;
check(phoneImportRe.test(js), "test page imports formatGuardianPhone from ../js/phone.js");
js = js.replace(phoneImportRe, "const { formatGuardianPhone } = globalThis.__phone;");

const tmp = join(tmpdir(), "csv-tests-body.mjs");
writeFileSync(tmp, js);

// --- Run it against the real module ------------------------------------------

const csvMod = await import("file://" + resolve(root, "js", "csv.js").replace(/\\/g, "/"));
globalThis.__csv = csvMod;
const phoneMod = await import("file://" + resolve(root, "js", "phone.js").replace(/\\/g, "/"));
globalThis.__phone = phoneMod;
await import("file://" + tmp.replace(/\\/g, "/"));

// The page's script appends PASS/FAIL divs into #results and writes a summary
// into #summary. Read those back as the page itself would.
const resultsText = resultsDiv.children.map((c) => c.textContent).join("\n");
console.log("--- results rendered by the test page ---");
console.log(resultsText);
console.log("--- summary ---");
console.log(summaryDiv.textContent);

const pagePasses = (resultsText.match(/✓ PASS:/g) || []).length;
const pageFails = (resultsText.match(/✗ FAIL:/g) || []).length;
check(pageFails === 0, `test page reported 0 failures (got ${pageFails})`);
check(pagePasses > 0, `test page reported passes (got ${pagePasses})`);

console.log(`\nCSV test-page runner: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
