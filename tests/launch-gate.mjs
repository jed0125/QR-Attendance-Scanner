// tests/launch-gate.mjs
// LAUNCH GATE — run manually before launch, NOT part of the normal test run.
// FAILS if any value in js/site-config.js still looks like a [PLACEHOLDER].
// Run: node tests/launch-gate.mjs

import * as Config from "../js/site-config.js";

let pass = 0, fail = 0;
function assert(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

const placeholderPattern = /^\[.*\]$/; // [SCHOOL NAME], [DPO NAME], [SCHOOL ADDRESS], ...
const values = {
  SCHOOL_NAME: Config.SCHOOL_NAME,
  SCHOOL_ADDRESS: Config.SCHOOL_ADDRESS,
  SENDER_EMAIL: Config.SENDER_EMAIL,
  DPO_NAME: Config.DPO_NAME,
  DPO_EMAIL: Config.DPO_EMAIL,
  BREACH_CONTACT: Config.BREACH_CONTACT,
  RETENTION_NOTE: Config.RETENTION_NOTE
};

console.log("Launch gate: checking js/site-config.js values for unresolved [PLACEHOLDER] tokens\n");

for (const [name, value] of Object.entries(values)) {
  assert(typeof value === "string" && value.length > 0, `${name} is a non-empty string`);
  assert(!placeholderPattern.test(value), `${name} is not a [PLACEHOLDER]`, `(got ${JSON.stringify(value)})`);
}

console.log(`\nLaunch gate results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
if (fail > 0) {
  console.error("LAUNCH BLOCKED: site-config.js still contains placeholder values.");
}
process.exit(fail > 0 ? 1 : 0);
