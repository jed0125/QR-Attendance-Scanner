// tests/privacy-tests.mjs
// Node test: verify privacy-notice wiring in app.js and index.html.
// Run: node tests/privacy-tests.mjs

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
function assert(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

const appJs = readFileSync(join(root, "js", "app.js"), "utf8");
const indexHtml = readFileSync(join(root, "index.html"), "utf8");
const privacyHtml = readFileSync(join(root, "privacy.html"), "utf8");

// 1. app.js imports PRIVACY_VERSION from site-config.js
assert(/import\s*\{[^}]*PRIVACY_VERSION[^}]*\}\s*from\s*["']\.\/site-config\.js["']/.test(appJs),
  "app.js imports PRIVACY_VERSION from site-config.js");

// 2. app.js payload includes consentVersion: PRIVACY_VERSION
assert(/consentVersion:\s*PRIVACY_VERSION/.test(appJs),
  "app.js sends consentVersion: PRIVACY_VERSION in the student payload");

// 3. app.js still sends all original required fields (no regressions)
for (const field of ["id,", "studentName:", "guardianName:", "guardianEmail:", "guardianPhone:", "gradeSection:", "approved: false", "consent: true", "createdAt: serverTimestamp()"]) {
  assert(appJs.includes(field), `app.js payload still contains ${field.trim()}`);
}

// 4. app.js consent error message uses the new wording
assert(/I \(or my parent\/guardian\) have read the privacy notice/.test(appJs),
  "app.js consent error uses 'I (or my parent/guardian) have read the privacy notice'");

// 5. index.html has the privacy summary section above the consent box
const privacyIdx = indexHtml.indexOf("How we use your information");
const consentIdx = indexHtml.indexOf('id="consent"');
assert(privacyIdx > -1, "index.html contains 'How we use your information' section");
assert(consentIdx > -1, "index.html contains consent checkbox");
assert(privacyIdx < consentIdx, "privacy summary appears above the consent box");

// 6. index.html consent wording matches the required text
assert(/I \(or my parent\/guardian\) have read the privacy notice and agree to the stated purposes\./.test(indexHtml),
  "index.html consent wording matches required text");

// 7. index.html links to privacy.html
assert(/href="privacy\.html"/.test(indexHtml), "index.html links to privacy.html");

// 8. privacy.html exists and renders PRIVACY_NOTICE with textContent
assert(existsSync(join(root, "privacy.html")), "privacy.html exists");
assert(/PRIVACY_NOTICE/.test(privacyHtml), "privacy.html references PRIVACY_NOTICE");
assert(/\.textContent/.test(privacyHtml), "privacy.html renders via textContent (not innerHTML)");
assert(/createElement\('ul'\)/.test(privacyHtml) || /createElement\("ul"\)/.test(privacyHtml),
  "privacy.html renders bullet lines as a <ul> list");

// 9. Footer links to privacy.html on registration, parent login, parent pages
for (const page of ["index.html", "parent-login.html", "parent.html"]) {
  const html = readFileSync(join(root, page), "utf8");
  assert(/href="privacy\.html"/.test(html), `${page} footer links to privacy.html`);
}

// 10. index.html has no duplicate ids
const idMatches = indexHtml.match(/id="([^"]+)"/g) || [];
const ids = idMatches.map(m => m.slice(3, -1));
const seen = new Set();
const dupes = [];
for (const id of ids) {
  if (seen.has(id)) dupes.push(id);
  seen.add(id);
}
assert(dupes.length === 0, `index.html has no duplicate ids (dupes: ${dupes.join(", ") || "none"})`);

// 11. index.html has no leftover privacy-notice-link button
assert(!/privacy-notice-link/.test(indexHtml), "index.html has no leftover privacy-notice-link button");

// 12. Every id app.js queries exists in index.html
const appJsIdQueries = [...appJs.matchAll(/querySelector\("#([^"]+)"\)/g)].map(m => m[1]);
const missing = appJsIdQueries.filter(id => !new RegExp(`id="${id}"`).test(indexHtml));
assert(missing.length === 0, `every id app.js queries exists in index.html (missing: ${missing.join(", ") || "none"})`);

// 13. privacy.html does not use innerHTML
assert(!/innerHTML/.test(privacyHtml), "privacy.html does not use innerHTML");

console.log(`\nPrivacy test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
