// tests/firestore-rules-tests.mjs
// Node test: simulate the Firestore rules logic for the students create rule.
// Run: node tests/firestore-rules-tests.mjs

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
function assert(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

const rules = readFileSync(join(root, "firestore.rules"), "utf8");

// Extract the students create rule block
const createMatch = rules.match(/allow create: if request\.auth == null([\s\S]*?);/);
assert(createMatch !== null, "students create rule found");
assert(/allow create: if request\.auth == null/.test(rules),
  "students create rule requires an unauthenticated request");
assert(!/allow create: if request\.auth != null/.test(rules),
  "students create rule no longer requires authentication");

if (createMatch) {
  const rule = createMatch[0];

  // 1. The create rule is public again and only accepts Gmail/Yahoo guardian emails
  assert(rule.includes("request.auth == null"), "create rule requires request.auth == null");
  assert(!rule.includes("request.auth != null"), "create rule does not require authentication");
  assert(!rule.includes("email_verified"), "create rule has no email_verified requirement");
  assert(!rule.includes("request.auth.token"), "create rule does not read auth token claims");
  const emailRuleMatch = rule.match(/request\.resource\.data\.guardianEmail\.matches\("([^"]+)"\)/);
  assert(emailRuleMatch !== null, "guardianEmail regex rule found");
  const emailPattern = emailRuleMatch ? emailRuleMatch[1].replace(/\\/g, "") : "";
  assert(emailPattern.includes("@(gmail.com|yahoo.com|yahoo.com.ph)$"),
    "guardianEmail regex allows only Gmail and Yahoo domains");
  assert(emailPattern.startsWith("^[a-z0-9."), "guardianEmail regex local part is lowercase only");
  assert(!/A-Z/.test(emailPattern), "guardianEmail regex accepts no uppercase letters");
  assert(
    rule.includes("request.resource.data.guardianEmail == request.resource.data.guardianEmail.lower()"),
    "create rule still requires lowercase guardianEmail on the student record"
  );
  assert(rule.includes("request.resource.data.guardianEmail.size() < 254"),
    "create rule still caps guardianEmail length");

  // 2. The rule still requires approved == false
  assert(rule.includes("approved == false"), "create rule requires approved == false");

  // 3. The rule still requires consent == true
  assert(rule.includes("consent == true"), "create rule requires consent == true");

  // 4. The rule still requires createdAt == request.time
  assert(rule.includes("createdAt == request.time"), "create rule requires createdAt == request.time");

  // 5. The rule now allows consentVersion and status in hasOnly
  assert(rule.includes("'consentVersion'"), "hasOnly list includes consentVersion");
  assert(rule.includes("'status'"), "hasOnly list includes status");

  // 6. The rule has optional validation for consentVersion
  assert(rule.includes("!request.resource.data.keys().hasAny(['consentVersion'])"), "consentVersion is optional (hasAny check)");
  assert(rule.includes("request.resource.data.consentVersion is string"), "consentVersion must be a string if present");
  assert(rule.includes("request.resource.data.consentVersion.size() >= 1"), "consentVersion min length 1");
  assert(rule.includes("request.resource.data.consentVersion.size() <= 40"), "consentVersion max length 40");

  // 7. hasAll still requires the original 9 fields (consentVersion NOT in hasAll)
  const hasAllMatch = rule.match(/hasAll\(\[([\s\S]*?)\]\)/);
  assert(hasAllMatch !== null, "hasAll list found");
  if (hasAllMatch) {
    assert(!hasAllMatch[1].includes("consentVersion"), "hasAll does NOT include consentVersion (optional)");
    for (const f of ["id", "studentName", "guardianName", "guardianEmail", "guardianPhone", "gradeSection", "approved", "consent", "createdAt"]) {
      assert(hasAllMatch[1].includes(`'${f}'`), `hasAll includes '${f}'`);
    }
  }
}

// 8. No other rules were changed (spot-check)
assert(rules.includes("allow get, list: if isStaff()"), "students get/list rule unchanged");
assert(rules.includes("allow update: if isStaff()"), "students update rule unchanged");
assert(rules.includes("allow delete: if isStaff()"), "students delete rule unchanged");
assert(rules.includes("allow update: if isAdmin()\n        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status', 'statusChangedAt', 'statusChangedBy'])"), "students admin-only status update rule added");
assert(rules.includes("request.resource.data.status == 'active' || request.resource.data.status == 'withdrawn'"), "status update rule validates status is 'active' or 'withdrawn'");
assert(rules.includes("request.resource.data.statusChangedAt == request.time"), "status update rule requires statusChangedAt == request.time");
assert(rules.includes("request.resource.data.statusChangedBy == request.auth.uid"), "status update rule requires statusChangedBy == request.auth.uid");
assert(rules.includes("allow get, list: if isStaff()\n        || isGuardianOf(resource);"), "attendance get/list rule unchanged");
assert(rules.includes("allow create: if isStaff()\n        && request.resource.data.keys().hasAll([\n          'studentId',"), "attendance create rule header unchanged");
assert(rules.includes("get(/databases/$(database)/documents/students/$(request.resource.data.studentId)).data.status == 'active'"), "attendance create rule requires student status == 'active' (or status absent)");
assert(rules.includes("allow get, list: if isStaff()\n        || isGuardianOf(resource);"), "parents can read own notifications via guardianEmail");
assert(rules.includes("allow create, update: if isAdmin()"), "settings create/update rule unchanged");
assert(rules.includes("allow read, write: if false;"), "catch-all deny unchanged");

// 8a. Task A notification event rules
const notificationsMatch = rules.match(/match \/notifications\/\{docId\} \{([\s\S]*?)\n    \}/);
assert(notificationsMatch !== null, "notifications rule block found");
const notificationsRule = notificationsMatch ? notificationsMatch[1] : "";
assert(notificationsRule.includes("allow get, list: if isStaff()\n        || isGuardianOf(resource);"), "notifications read allows staff or guardian");
assert(
  notificationsRule.includes("docId == request.resource.data.studentId + '_' + string(request.resource.data.logDay) + '_' + request.resource.data.type"),
  "notification create requires deterministic ID"
);
assert(notificationsRule.includes("request.resource.data.type in ['arrival', 'departure', 'late', 'earlyDeparture']"), "notification create rejects absent/unknown event types in Task A");
assert(
  notificationsRule.includes("get(/databases/$(database)/documents/attendance/$(request.resource.data.attendanceId)).data.type == 'time_in'"),
  "notification create verifies attendance event family (time_in)"
);
assert(
  notificationsRule.includes("get(/databases/$(database)/documents/attendance/$(request.resource.data.attendanceId)).data.type == 'time_out'"),
  "notification create verifies attendance event family (time_out)"
);
assert(notificationsRule.includes("request.resource.data.channels.email == 'pending'"), "notification create starts channels.email pending");
assert(notificationsRule.includes("request.resource.data.channels.push == 'pending'"), "notification create starts channels.push pending");
assert(notificationsRule.includes("request.resource.data.status == 'sending'"), "notification create starts legacy status sending");
assert(notificationsRule.includes("request.resource.data.diff(resource.data).affectedKeys().hasOnly(["), "notification update restricts affected keys");
assert(notificationsRule.includes("'channels'"), "notification update allows channels mirror");
assert(
  notificationsRule.includes("!request.resource.data.keys().hasAny(['channels'])"),
  "legacy notifications without channels remain updatable"
);
assert(notificationsRule.includes("resource.data.status == 'failed' && resource.data.attempts < 3"), "notification retry requires failed attempts < 3");
assert(
  notificationsRule.includes("(request.time.toMillis() - resource.data.updatedAt.toMillis()) > 125000"),
  "notification retry requires stale sending > 125000 ms"
);
assert(notificationsRule.includes("allow delete: if false;"), "notifications cannot be deleted");

// 8c. Parents collection rules
const parentsMatch = rules.match(/match \/parents\/\{uid\} \{([\s\S]*?)\n    \}/);
assert(parentsMatch !== null, "parents rule block found");
const parentsRule = parentsMatch ? parentsMatch[1] : "";
assert(parentsRule.includes("allow get: if isStaff()"), "staff can get parent prefs");
assert(parentsRule.includes("request.auth.uid == uid"), "parent can only read/write own parents doc");
assert(parentsRule.includes("resource.data.email == request.auth.token.email.lower()"), "parent read/write checks own email");
assert(parentsRule.includes("allow list: if isStaff();"), "only staff can list parents docs");
assert(parentsRule.includes("isValidParentPrefs(request.resource.data.prefs)"), "parents create/update validate prefs map");
assert(rules.includes("function isValidParentPrefs(prefs)"), "isValidParentPrefs helper exists");
assert(rules.includes("prefs.email is bool"), "prefs.email must be bool");
assert(rules.includes("prefs.push is bool"), "prefs.push must be bool");
assert(rules.includes("prefs.arrival is bool"), "prefs.arrival must be bool");
assert(rules.includes("prefs.departure is bool"), "prefs.departure must be bool");
assert(rules.includes("prefs.late is bool"), "prefs.late must be bool");
assert(rules.includes("prefs.absent is bool"), "prefs.absent must be bool");
assert(rules.includes("prefs.earlyDeparture is bool"), "prefs.earlyDeparture must be bool");
assert(parentsRule.includes("allow delete: if false;"), "parents docs cannot be deleted");

// 8b. Settings holiday metadata rules
const settingsRuleMatch = rules.match(/match \/settings\/school \{([\s\S]*?)\n    \}/);
assert(settingsRuleMatch !== null, "settings rule block found");
const settingsRule = settingsRuleMatch ? settingsRuleMatch[1] : "";
assert(settingsRule.includes("allow create, update: if isAdmin()"), "settings write remains admin-only");
assert(settingsRule.includes("'holidayNames'"), "settings hasOnly includes holidayNames");
assert(settingsRule.includes("'holidayLog'"), "settings hasOnly includes holidayLog");
assert(settingsRule.includes("'schoolName'"), "settings hasOnly includes schoolName");
assert(settingsRule.includes("'earlyDepartureBefore'"), "settings hasOnly includes earlyDepartureBefore");
assert(settingsRule.includes("!request.resource.data.keys().hasAny(['schoolName'])"), "schoolName is optional for backward compatibility");
assert(settingsRule.includes("request.resource.data.schoolName.size() <= 120"), "schoolName max length 120");
assert(
  settingsRule.includes("!request.resource.data.keys().hasAny(['earlyDepartureBefore'])"),
  "earlyDepartureBefore is optional for backward compatibility"
);
assert(
  settingsRule.includes("request.resource.data.earlyDepartureBefore == ''"),
  "earlyDepartureBefore blank is allowed (disables early-departure notifications)"
);
assert(settingsRule.includes("!request.resource.data.keys().hasAny(['holidayNames'])"), "holidayNames is optional for backward compatibility");
assert(settingsRule.includes("request.resource.data.holidayNames is map"), "holidayNames must be a map");
assert(settingsRule.includes("request.resource.data.holidayNames.size() <= 100"), "holidayNames max 100 entries");
assert(
  settingsRule.includes("request.resource.data.holidayNames.keys().hasOnly(request.resource.data.holidays)"),
  "holidayNames keys must be holiday dates (hasOnly holidays)"
);
assert(
  settingsRule.includes("request.resource.data.holidayNames.keys().join(',').matches('^$|^\\\\d{4}-\\\\d{2}-\\\\d{2}(,\\\\d{4}-\\\\d{2}-\\\\d{2})*$')"),
  "holidayNames keys match YYYY-MM-DD date regex"
);
assert(settingsRule.includes("request.resource.data.holidayNames.values().join('').size() <= 6000"), "holidayNames total value length capped (supports 100 x 60 names)");
assert(settingsRule.includes("!request.resource.data.keys().hasAny(['holidayLog'])"), "holidayLog is optional for backward compatibility");
assert(settingsRule.includes("request.resource.data.holidayLog is list"), "holidayLog must be a list");
assert(settingsRule.includes("request.resource.data.holidayLog.size() <= 50"), "holidayLog max 50 entries");
// Existing settings validation stays byte-for-byte intact.
assert(settingsRule.includes("request.resource.data.schoolYearStart.matches('^\\\\d{4}-\\\\d{2}-\\\\d{2}$')"), "existing schoolYearStart validation unchanged");
assert(settingsRule.includes("request.resource.data.schoolYearEnd.matches('^\\\\d{4}-\\\\d{2}-\\\\d{2}$')"), "existing schoolYearEnd validation unchanged");
assert(settingsRule.includes("request.resource.data.schoolDays.size() >= 1"), "existing schoolDays min validation unchanged");
assert(settingsRule.includes("request.resource.data.schoolDays.hasOnly([1, 2, 3, 4, 5, 6, 7])"), "existing schoolDays values validation unchanged");
assert(settingsRule.includes("request.resource.data.lateAfter.matches('^([01]\\\\d|2[0-3]):[0-5]\\\\d$')"), "existing lateAfter validation unchanged");
assert(settingsRule.includes("request.resource.data.absentAfter.matches('^([01]\\\\d|2[0-3]):[0-5]\\\\d$')"), "existing absentAfter validation unchanged");
assert(settingsRule.includes("request.resource.data.holidays is list"), "existing holidays type validation unchanged");
assert(settingsRule.includes("request.resource.data.holidays.size() <= 100"), "existing holidays max validation unchanged");

// 9. Count the number of allow statements (18 pre-Task-A + 5 parents allow lines + 4 devices allow lines + 3 posts allow lines = 30)
const allowLines = rules.split("\n").filter(l => /^\s*allow /.test(l));
assert(allowLines.length === 30, `total allow statements = ${allowLines.length} (expected 30: 18 + 5 parents + 4 devices + 3 posts rules)`);

console.log(`\nFirestore rules test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
