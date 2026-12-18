// tests/site-config-tests.mjs
// Node test: imports js/site-config.js (it only uses exports and document-guarded
// code, so it runs in Node) and asserts the privacy-notice content is well-formed.
// Run: node tests/site-config-tests.mjs

import * as Config from "../js/site-config.js";

let pass = 0, fail = 0;
function assert(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

// 1. Required exports exist and are the right type
assert(typeof Config.SCHOOL_NAME === "string", "SCHOOL_NAME is a string");
assert(typeof Config.SCHOOL_ADDRESS === "string", "SCHOOL_ADDRESS is a string");
assert(typeof Config.SENDER_EMAIL === "string", "SENDER_EMAIL is a string");
assert(typeof Config.DPO_NAME === "string", "DPO_NAME is a string");
assert(typeof Config.DPO_EMAIL === "string", "DPO_EMAIL is a string");
assert(typeof Config.BREACH_CONTACT === "string", "BREACH_CONTACT is a string");
assert(typeof Config.RETENTION_NOTE === "string", "RETENTION_NOTE is a string");
assert(typeof Config.PRIVACY_VERSION === "string", "PRIVACY_VERSION is a string");
assert(Array.isArray(Config.PRIVACY_NOTICE), "PRIVACY_NOTICE is an array");
assert(typeof Config.applySiteConfig === "function", "applySiteConfig is a function");

// 2. Every PRIVACY_NOTICE entry is a string
assert(Config.PRIVACY_NOTICE.every(e => typeof e === "string"), "every PRIVACY_NOTICE entry is a string");

// 3. No entry contains the literal text "SENDER_EMAIL" (must be interpolated)
assert(!Config.PRIVACY_NOTICE.some(e => e.includes("SENDER_EMAIL")), 'no entry contains literal "SENDER_EMAIL"');

// 4. No entry contains the Firebase project id
assert(!Config.PRIVACY_NOTICE.some(e => e.includes("school-attendance-a487d")), 'no entry contains "school-attendance-a487d"');

// 5. The notice contains the SENDER_EMAIL value somewhere
assert(Config.PRIVACY_NOTICE.some(e => e.includes(Config.SENDER_EMAIL)), "notice contains the SENDER_EMAIL value");

// 6. The notice contains the SCHOOL_NAME value
assert(Config.PRIVACY_NOTICE.some(e => e.includes(Config.SCHOOL_NAME)), "notice contains the SCHOOL_NAME value");

// 7. The notice contains the SCHOOL_ADDRESS value
assert(Config.PRIVACY_NOTICE.some(e => e.includes(Config.SCHOOL_ADDRESS)), "notice contains the SCHOOL_ADDRESS value");

// 8. PRIVACY_VERSION matches YYYY-MM-vN
assert(/^\d{4}-\d{2}-v\d+$/.test(Config.PRIVACY_VERSION), `PRIVACY_VERSION matches YYYY-MM-vN (got ${Config.PRIVACY_VERSION})`);

// 9. Config values are non-empty strings (school/DPO must still replace placeholders with real values)
assert(Config.SCHOOL_NAME.length > 0, "SCHOOL_NAME is a non-empty string");
assert(Config.SCHOOL_ADDRESS.length > 0, "SCHOOL_ADDRESS is a non-empty string");
assert(Config.DPO_NAME.length > 0, "DPO_NAME is a non-empty string");
assert(Config.DPO_EMAIL.length > 0, "DPO_EMAIL is a non-empty string");
assert(Config.BREACH_CONTACT.length > 0, "BREACH_CONTACT is a non-empty string");
assert(Config.RETENTION_NOTE.length > 0, "RETENTION_NOTE is a non-empty string");

// 10. applySiteConfig is document-guarded: importing in Node did not throw
assert(true, "module imported in Node without touching document (guarded)");

console.log(`\nSite-config test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
