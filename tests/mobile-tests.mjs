// tests/mobile-tests.mjs
// Static checks for the Batch-B mobile fixes:
//  - footer/privacy links on index, login, parent-login, privacy have a 44px
//    touch target (css/styles.css .footer-link + .page-footer a),
//  - scanner camera-control buttons keep >=44px, including in the short-screen
//    @media (max-height: 700px) rule,
//  - .btn-sm is NOT globally bumped (other pages' small buttons unchanged).
// Run: node tests/mobile-tests.mjs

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

const css = readFileSync(join(root, "css", "styles.css"), "utf8");

function ruleBlock(selector) {
  const start = css.indexOf(selector);
  if (start === -1) return null;
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

// --- 1. Footer / privacy links: 44px touch target ---------------------------

const footerLink = ruleBlock(".footer-link {");
check(footerLink !== null, ".footer-link rule exists");
check(
  /display:\s*inline-block;/.test(footerLink || ""),
  ".footer-link is inline-block (box can carry a height)"
);
check(
  /min-height:\s*44px;/.test(footerLink || ""),
  ".footer-link has min-height: 44px"
);
check(
  /line-height:\s*44px;/.test(footerLink || ""),
  ".footer-link text is vertically centred inside the 44px box"
);
check(
  /color:\s*var\(--ds-primary\);/.test(footerLink || "") &&
    /text-decoration:\s*underline;/.test(footerLink || ""),
  ".footer-link keeps its original colour/underline (look unchanged)"
);

const pageFooterA = ruleBlock(".page-footer a {");
check(pageFooterA !== null, ".page-footer a rule exists (privacy.html's unclassed link)");
check(
  /min-height:\s*44px;/.test(pageFooterA || "") && /line-height:\s*44px;/.test(pageFooterA || ""),
  ".page-footer a has the same 44px target"
);
check(
  !/color:/.test(pageFooterA || "") && !/font-weight:/.test(pageFooterA || ""),
  ".page-footer a changes size only, not the look"
);

// --- 2. The four pages actually contain the links ----------------------------

const indexHtml = readFileSync(join(root, "index.html"), "utf8");
const loginHtml = readFileSync(join(root, "login.html"), "utf8");
const parentLoginHtml = readFileSync(join(root, "parent-login.html"), "utf8");
const privacyHtml = readFileSync(join(root, "privacy.html"), "utf8");

check((indexHtml.match(/class="footer-link"/g) || []).length >= 2, "index.html has footer-link privacy links (card + footer)");
check(loginHtml.includes('class="footer-link"'), "login.html has a footer-link (parent login switch)");
check((parentLoginHtml.match(/class="footer-link"/g) || []).length >= 2, "parent-login.html has footer-links (staff switch + footer)");
check(/<footer class="page-footer">[\s\S]*<a href="privacy.html">Privacy Policy<\/a>/.test(privacyHtml), "privacy.html footer link is inside .page-footer (covered by .page-footer a)");

// --- 3. Scanner camera-control buttons: >=44px everywhere --------------------

const cameraBtn = ruleBlock(".camera-controls .btn {");
check(cameraBtn !== null, "base .camera-controls .btn rule exists");
check(/min-height:\s*44px;/.test(cameraBtn || ""), "base .camera-controls .btn is 44px (overrides .btn-sm 40px)");

const shortScreen = css.indexOf("@media (max-height: 700px)");
check(shortScreen !== -1, "short-screen media rule exists");
const shortBlock = css.slice(shortScreen, css.indexOf("}", css.indexOf(".camera-controls .btn", shortScreen)) + 1);
check(/min-height:\s*44px;/.test(shortBlock), "short-screen .camera-controls .btn is 44px (was 38px)");
check(!css.includes("min-height: 38px"), "no 38px camera button height remains");

check(
  css.indexOf(".camera-controls .btn {") < shortScreen,
  "base camera-control rule precedes the media override"
);

const scannerHtml = readFileSync(join(root, "scanner.html"), "utf8");
check(
  /class="camera-controls"[\s\S]*id="camera-switch-button"/.test(scannerHtml),
  "scanner.html camera switch button sits inside .camera-controls"
);

// --- 4. Scope discipline: nothing else was resized ---------------------------

const btnSm = ruleBlock(".btn-sm,");
check(btnSm !== null && /min-height:\s*40px;/.test(btnSm), ".btn-sm still 40px (other pages' small buttons untouched)");

const braceBalance = (css.match(/\{/g) || []).length === (css.match(/\}/g) || []).length;
check(braceBalance, "styles.css braces still balanced");

console.log(`\nMobile test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
