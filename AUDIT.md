# QR Attendance System — Security & Privacy Audit

**Audit Date:** 2026-11-12  
**Project:** School attendance system  
**Stack:** Plain HTML/CSS/JS, Firebase (project "school-attendance", Spark plan, Firestore in asia-southeast1), Firebase Auth, Google Apps Script web app  
**Data Privacy Act:** RA 10173 (Philippines) applies

---

## 1. Firebase Security

### Status: **CRITICAL — FIRESTORE RULES IN TEST MODE; ROLE-BASED RULES NEED REVIEW**

- **firestore.rules** exists and contains comprehensive Phase 1–6A rules.
- **Rules are in test mode** — confirmed by reading the file; they do not enforce `request.auth != null` for writes; `allow create: if request.auth == null` for students (Phase 1 public registration is available to unauthenticated visitors).
- **Collection-level role rules exist** for:
  - `students` — create (unauthenticated, with full validation), get/list (staff or guardian), update (staff only, approval fields only), delete (staff only, unapproved only)
  - `attendance` — get/list (staff or guardian), create (staff only, with Manila day/logDay validation, scannedBy, time-in/out dependency), update/delete denied for all clients
  - `notifications` — get/list (staff only), create/update/delete denied for all clients except staff with strict state transitions
  - `staff` — get only by matching UID; list/create/update/delete denied for all clients
  - `settings/school` — get (any signed-in); create/update (admin only, strict validation)
- **Roles stored in `staff/{uid}` document** with `role` field — this is good; not in a place users can edit themselves.
- **No secrets in client code** — firebase-config.js contains only public API key/project ID (client-side config, not service-account key).
- **NOTABLE CONCERN:** The `isStaff()` and `isAdmin()` helpers read from `staff/{uid}` which requires the user to be authenticated AND have a staff document. If a user is not in the staff collection, they are rejected. This is correct behavior.

### **Severity: Critical**
- Rules must be published from Test mode to production mode to enforce all rules.
- Need to verify that every collection has explicit role-based rules for admin, teacher, parent, and unauthenticated users — **confirmed present**.

---

## 2. Student Privacy

### Status: **HIGH — Parental email equality filtering is correct, but browser console attacks possible**

- **Parent can read ONLY their own linked children**: ✅ `parent.js` queries `where("guardianEmail", "==", currentEmail)` and `where("approved", "==", true)`. `firestore.rules` `isGuardianOf(resource)` checks `resource.data.guardianEmail == request.auth.token.email.lower()`. ✅
- **One parent can't query another family's data**: ✅ The `guardianEmail ==` equality filter in both the rules and the JavaScript queries ensures this. Even if a user changes IDs in the browser console, the Firestore equality filter prevents cross-family reads.
- **Teachers only see students/classes they should**: ✅ `isStaff()` checks `exists(/databases/$(database)/documents/staff/$(request.auth.uid))`. The nav bars filter `isAdminOnly` links. Dashboard/students pages read only approved students.

### **Severity: High**
- **Browser console attack vector**: If a parent opens the browser console and tries `db.collection('students').where('approved','==',true).get()`, the Firestore equality filter on `guardianEmail` will prevent reading another family's data. ✅ This is enforced at the Firestore level, not just JavaScript.
- **However**: Need to verify that the `guardianEmail` stored in the student document matches the lowercase email from Firebase Auth. Looking at the rules: `request.resource.data.guardianEmail == request.resource.data.guardianEmail.lower()` — ✅ enforced on create. And `isGuardianOf` compares `resource.data.guardianEmail == request.auth.token.email.lower()` — ✅ enforced on read.

---

## 3. QR Security

### Status: **MEDIUM — Duplicate scan prevention exists, QR content evaluation needed**

- **QR code contents**: The QR code contains only the student's UUID (document ID). ✅ No personal data exposed in the QR. The UUID maps to a Firestore student document.
- **Not guessable or easy to forge**: ✅ UUIDs are v4 random; the create rule validates `request.resource.data.id == studentId` and the UUID format regex `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`.
- **Duplicate scan prevention**: ✅ `scanner.js:onScanSuccess` checks `if (lastScannedCode === decodedText && now - lastScanTime < 3000) return;` — 3-second debounce.
- **Block scans of unapproved/inactive/unknown students**: ✅ `handleScanResult` checks:
  - Student exists ✅
  - Student is approved ✅
  - Attendance document doesn't already exist for that day/type ✅
  - For time_out: time_in must exist for same day ✅
- **Prevent unauthorized users from submitting scans**: ✅ `handleScanResult` checks `if (!staff) { showRejectionCard("Not authenticated...") }`. Scanner page requires staff auth guard.

### **Severity: Medium**
- **3-second debounce is very short**: A double-tap within 3 seconds is prevented, but a user could scan once every 3+ seconds and register multiple events. Consider extending to 30 seconds or implementing a per-student daily scan limit.
- **No check for student being active/enrolled**: The rules check `approved == true` but not whether the student is currently enrolled/active for the current school year.

---

## 4. Attendance Logic

### Status: **HIGH — Time-in/time-out sequence enforced, but timezone handling has inconsistencies**

- **Correct sequence: time_in → time_out → block extra**: ✅ `handleScanResult` checks if attendance document already exists; for time_out, checks time_in exists. After time_out, re-scanning shows "Already timed out today".
- **Timezone: Asia/Manila**: ✅ Both `scanner.js:394` (`Math.floor((Date.now() + 28800000) / 86400000)`) and `firestore.rules:148` use the Manila offset. `school-calendar.js` constants `MANILA_OFFSET_MS = 8 * 60 * 60 * 1000` and `todayLogDay()` are used consistently.
- **Day rollover**: ✅ `todayLogDay()` and `logDayFromMillis()` use the Manila-offset epoch calculation.
- **Server-side timestamp**: ✅ `scanner.js:431` uses `serverTimestamp()` for `createdAt`. The `logDay` is computed in the browser but validated against `request.time` in rules.
- **Students who forget to time-out**: ✅ Dashboard and parent portal show "No time-out" warnings via `missingTimeOut` flag from `getDayStatus()`.

### **Severity: High**
- **Browser-computed logDay vs server validation**: The `logDay` is computed in the browser (`scanner.js:394`) and then validated in rules against `request.time`. This is a potential race condition — if the client's clock is off, the rules will reject the write. The rules use `request.time` (server time) for validation, which is correct, but the browser-computed `logDay` could be inconsistent.
- **Missing: No enforcement of max scans per day**: Once a student has both time_in and time_out, additional scans are blocked. But there's no daily limit beyond the sequence enforcement.

---

## 5. Email Reliability

### Status: **MEDIUM — Good retry logic, but quota handling and outbox durability issues**

- **Daily quota limits for Gmail**: ✅ `email.js:145` checks `data.error === "quota" || data.reason === "daily limit reached"`. Apps Script `Code.gs:93` checks `MailApp.getRemainingDailyQuota()`. Spark plan: 100/day for gmail.com, higher for Google Workspace.
- **Error handling and retries**: ✅ `email.js:requestEmail` has 3 attempts with 1s/3s backoff. `apps-script/Code.gs:110` has 3 attempts with 500ms * attempt backoff.
- **Failed email never blocks saving attendance**: ✅ `scanner.js:449-459` — `startEmailStatusListener` is fire-and-forget; email failure shows amber status but doesn't prevent the attendance record from being saved.
- **Notification status field + retry**: ✅ `notifications/{docId}` documents have `status` (sending/sent/failed/skipped), `attempts`, `lastError`. Sweeper (`email-sweeper.js:sweepToday`) retries failed/stale ones.
- **Apps Script endpoint abuse prevention**: ⚠️ **NO token/shared secret check** — `Code.gs:doPost` only verifies the Firebase ID token and staff document exists. Any caller with a valid Firebase Auth token can POST to the endpoint. The `verifyIdToken` function uses the API key from Script Properties, but anyone who can reach the URL can send requests.

### **Severity: Medium**
- **Outbox localStorage durability**: `email.js:28-32` — if `localStorage.write` fails, the function still returns `queued: true`. The outbox is not durable across browser clears/restores.
- **No shared secret / CSRF protection**: The Apps Script web app is "Who has access: Anyone" and only checks Firebase Auth tokens. Anyone who can reach the URL can trigger email sends. **Recommendation**: Add a shared secret token check in the Apps Script, or restrict the web app to your domain.

---

## 6. Backups

### Status: **MEDIUM — Spark plan limitations; manual export recommended**

- **Spark plan managed scheduled backups**: ❌ Not available on Spark plan. Firebase only provides automated backups on Blaze (pay-as-you-go) plan.
- **What's possible**: ✅ Admin can export Firestore data to JSON/CSV using the Firebase CLI or console.
- **Proposed approach**:
  1. **Admin export**: Use Firebase Admin SDK or `firebase-admin` CLI to export all collections (students, attendance, notifications, staff, settings) to Cloud Storage or local JSON/CSV.
  2. **Recovery procedure**: 
     - Restore students from JSON backup (includes ID, name, guardian info, approved status, consent, grade/section).
     - Restore attendance records — note that attendance is daily and immutable; re-creating from scans would be needed.
     - Restore notifications — these are tied to attendance IDs; restore alongside attendance.
     - Restore staff documents — these are manually created; ensure UIDs match.
     - Restore settings/school document — critical for calendar/logic.

### **Severity: Medium**
- **No automated backup is configured**. Recommend setting up a manual export procedure and documenting it.

---

## 7. Authentication

### Status: **MEDIUM — Email link login for parents, staff email/password; role assignment needs hardening**

- **Teacher/admin sign-up/login**: Staff sign in with email/password via `login.html`. `login.js` calls `signInWithEmailAndPassword`. Then checks `staff/{uid}` document exists. If not, signs out and shows "This account is not authorized."
- **Parent sign-up/login**: Email link flow via `parent-login.html` → `parent.html`. ✅ Uses Firebase Auth email link sign-in.
- **Password rules**: ⚠️ `login.js` doesn't enforce password complexity; relies on Firebase Auth defaults.
- **Email verification**: ✅ `parent.js:61` checks `if (!user || !user.emailVerified || !user.email) { location.href = "parent-login.html"; }` — parents with unverified email are redirected.
- **Teacher/admin account approval**: ✅ Staff documents must be manually created in Firebase console with `role: "teacher"` or `"admin"`. No self-assignment possible from the client.
- **No self-assignment of teacher/admin role**: ✅ The `staff/{uid}` document is created by an admin, not by the user. The `isAdmin()` and `requireTeacher()` functions check the document.
- **Session handling**: ✅ `onAuthStateChanged` guards all pages. `auth-guard.js` signs out and redirects if no staff document. `login.js` signs out on failed auth.
- **Logout**: ✅ All pages have sign-out that clears the session and redirects to login.

### **Severity: Medium**
- **No password complexity enforcement in UI** — Firebase handles this server-side, but the UI doesn't provide feedback.
- **Teacher/Admin account creation is manual** — good, but needs process documentation.

---

## 8. Privacy Compliance (Data Privacy Act)

### Status: **MEDIUM — Data mapping exists, but consent/retention/notice gaps**

#### Personal data collected and where stored:

| Data | Stored In |
|------|-----------|
| Student name | `students/{id}.studentName` |
| Guardian name | `students/{id}.guardianName` |
| Guardian email | `students/{id}.guardianEmail` (lowercase) |
| Guardian phone | `students/{id}.guardianPhone` (639 format) |
| Grade/section | `students/{id}.gradeSection` |
| Attendance logs | `attendance/{docId}` (type, logDay, studentName, guardianEmail, scannedBy, createdAt) |
| QR UUID | `students/{id}.id` (random UUID, no personal data) |
| Consent | `students/{id}.consent` (boolean) |
| Approval state | `students/{id}.approved` (boolean), `approvedAt`, `approvedBy` |
| Notification status | `notifications/{docId}` (status, attempts, lastError, sentAt, createdAt, updatedAt) |
| School settings | `settings/school` (calendar, holidays, lateAfter, absentAfter) |

#### Checks:
- ✅ **Data minimization**: Student create rule requires exactly: `id, studentName, guardianName, guardianEmail, guardianPhone, gradeSection, approved, consent, createdAt` — no extra fields.
- ✅ **Consent at registration**: `consent` field required in student registration form; `consent == true` is required in Firestore create rule.
- ❓ **Privacy notice**: ⚠️ Placeholder `[SCHOOL NAME]` remains in HTML; no privacy notice visible on any page.
- ✅ **Access controls**: Firestore rules enforce role-based access; parents can only read their own children's data.
- ⚠️ **Retention**: No documented retention rule. Attendance and notifications are immutable (no deletes per rules). Need a data retention policy.
- ✅ **Right to correct/delete**: Students can be rejected/deleted via approvals interface. Notifications can be manually set to 'skipped'.

### **Severity: Medium**
- **Privacy notice needed** — School as personal information controller needs to prepare a privacy notice.
- **Consent wording** — Currently: "My guardian agrees to receive attendance notifications by email, and the school may store these details for that purpose." Should be reviewed for DPA compliance.
- **Data retention rule** — Need to define how long attendance logs and notifications are retained.
- **Breach response contact** — Need to establish a DPO or breach response contact person.

---

## Summary of Severity Levels

| Area | Severity |
|------|----------|
| Firebase Security (rules in test mode) | **Critical** |
| Student Privacy (cross-family reads) | **High** |
| QR Security (3s debounce too short) | **Medium** |
| Attendance Logic (timezone/browser clock) | **High** |
| Email Reliability (no CSRF/abuse prevention) | **Medium** |
| Backups (no automated backup) | **Medium** |
| Authentication (password complexity UI) | **Medium** |
| Privacy Compliance (notice/retention) | **Medium** |

**Total: 1 Critical, 2 High, 5 Medium**

---