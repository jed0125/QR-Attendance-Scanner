# QR School Attendance System

A QR-based attendance system for a school. Students register once and get a QR code. Teachers scan it at the gate, and the guardian gets an email when the student arrives and leaves. Guardians can also sign in to a read-only portal to see attendance history.

**Stack:** plain HTML, CSS and JavaScript. Firebase (Authentication, Firestore, Hosting) and a Google Apps Script web app for email. No npm packages, no framework, no build step.

**Pinned CDN libraries:** Firebase Web SDK `13.1.0` (gstatic), QRCode.js `1.0.0` (cdnjs), html5-qrcode `2.3.8` (jsDelivr).

---

## Quick links

| Page | Who uses it | Live site | Local (VS Code Live Server) |
|------|-------------|-----------|------------------------------|
| Student registration | Students / guardians | https://gcnhs-attendance.web.app/index.html | http://127.0.0.1:5500/index.html |
| Staff login | Teachers and admins | https://gcnhs-attendance.web.app/login.html | http://127.0.0.1:5500/login.html |
| Parent login | Guardians | https://gcnhs-attendance.web.app/parent-login.html | http://127.0.0.1:5500/parent-login.html |

**Pages reached after signing in:**

| Page | File | Access |
|------|------|--------|
| Approvals | `approvals.html` | Staff |
| Gate scanner | `scanner.html` | Staff |
| Dashboard (today) | `dashboard.html` | Staff |
| Approved students and QR cards | `students.html` | Staff |
| Reports | `reports.html` | Staff |
| School calendar settings | `settings.html` | Admin only |
| Backup / export | `backup.html` | Admin only |
| Parent portal | `parent.html` | Verified guardian |

The Firebase project ID is `gcnhs-attendance`. Firebase web configuration values are public by design. Access is protected by `firestore.rules`, not by hiding the config.

---

## How it works

1. **Register.** A student (or guardian) fills in the form at `index.html`: student name, grade and section, LRN, guardian name, guardian email, guardian mobile number, and consent. The page creates a student record with `approved: false` and shows a QR code that holds only a random ID.
2. **Approve.** A teacher or admin signs in at `login.html`, opens **Approvals**, checks the details (including the LRN and guardian email) and approves or rejects the registration.
3. **Scan.** At the gate, staff open **Scanner**, choose Time In or Time Out, and scan the QR. If the camera is not available, staff can type the student's 12-digit LRN instead. The scanner rejects unapproved students, withdrawn students, unknown QR codes, and duplicate scans.
4. **Email.** After a scan is saved, the guardian gets an email through the Apps Script web app. Each attendance record has a notification record that prevents duplicate sends and allows limited retries.
5. **Parent portal.** Guardians sign in at `parent-login.html` with an email link and see only their own approved children: today's status, monthly history, and a monthly summary.

---

## Features

- QR registration with an LRN (Learner Reference Number) field. The LRN is exactly 12 digits and is visible to staff only.
- Staff approval flow, with a warning if two students share an LRN.
- Gate scanner with Time In / Time Out, camera switching, manual LRN entry, and a live list of today's scans.
- Email notifications via Google Apps Script, with status tracking and retry.
- Dashboard with today's counts, filters, guardian phone numbers for absent students, and an email-problems panel.
- Reports for a date range (up to 93 days) with CSV export and A4 print layout.
- Student list with guardian phone, per-student QR, and printable QR card sheets.
- Admin-managed school calendar (school days, holidays, late and absent cut-off times).
- Student status: `active` or `withdrawn`. Only admins can change it. Withdrawn students are rejected at the scanner with "This student is no longer enrolled."
- Admin-only backup page. See `docs/RECOVERY.md`.
- Shared guardian phone formatting (`js/phone.js`): stored as `639XXXXXXXXX`, displayed as `09XX XXX XXXX`.
- School name is set in one place (`js/site-config.js`).

---

## Roles

| Role | How it is set | Can do |
|------|---------------|--------|
| **Admin** | `staff/{uid}` document with `role: "admin"` | Everything a teacher can do, plus settings, backup, and withdrawing or reactivating students |
| **Teacher** | `staff/{uid}` document with `role: "teacher"` | Approve registrations, scan, view dashboard, students and reports |
| **Guardian** | Firebase email-link sign-in, verified email matching `guardianEmail` | Read-only view of their own approved children |
| **Student** | No login | Registers once and receives a QR code |

---

## Setup

### 1. Firebase project

1. Create a Firebase project (the Spark plan is enough to start). Skip Google Analytics. Add a **Web app** and leave "Set up Firebase Hosting" unchecked.
2. Put the web app configuration in `js/firebase-config.js`. Keep the CDN-style imports that are already in that file. Do not paste the npm-style snippet from the Firebase console.
3. **Authentication → Sign-in method:** enable **Email/Password** and **Email link (passwordless sign-in)**.
4. **Firestore Database:** create the database in `asia-southeast1` and start in **production mode**. The location cannot be changed later.
5. Sign in to the Firebase CLI with the Google account that owns the project, select the project, and deploy the rules and indexes:

   ```bash
   firebase login
   firebase use gcnhs-attendance
   firebase deploy --only firestore:rules,firestore:indexes
   ```

   Always check that the output says the rules were released to `cloud.firestore`. Rules that exist only on your computer protect nothing, and an out-of-date live ruleset causes `permission-denied` errors.

### 2. Staff accounts

For each teacher or admin:

1. **Authentication → Users → Add user** with an email and a strong password. Copy the generated UID.
2. **Firestore → Data.** For the very first staff member, use **Start collection** and name it `staff`. For everyone after that, open the `staff` collection and use the **Add document** button in the middle column. Never use "Start collection" inside an existing document.
3. Set **Document ID** to the UID exactly (paste it, do not retype it).
4. Add fields: `name` (string) and `role` (string, `teacher` or `admin`).

The browser never writes to `staff`. If someone signs in but sees "This account is not authorized", the `staff/{uid}` document is missing or its ID does not match the UID.

### 3. Site configuration (`js/site-config.js`)

`SCHOOL_NAME` is set to **General Santos City National High School** and is shown on every page. The following values must be filled in with the school before real students register, because the privacy notice shows them to parents:

- `SCHOOL_ADDRESS`
- `SENDER_EMAIL` (the address that sends attendance emails)
- `DPO_NAME` and `DPO_EMAIL` (data protection officer)
- `BREACH_CONTACT`
- `RETENTION_NOTE`
- `PRIVACY_VERSION` (change it whenever the privacy notice changes)

### 4. Email via Google Apps Script

1. At [script.google.com](https://script.google.com/) create a project and paste in `apps-script/Code.gs`.
2. **Project Settings → Script properties:**

   | Property | Value |
   |----------|-------|
   | `FIREBASE_API_KEY` | Web API key from the Firebase web app config |
   | `FIREBASE_PROJECT_ID` | `gcnhs-attendance` |
   | `EMAIL_DRY_RUN` | `false` for real sending, `true` to test without sending |
   | `SENDER_NAME` | Sender display name, for example `School Attendance` |
   | `SCHOOL_NAME` | `General Santos City National High School` |
   | `REPLY_TO` | Optional reply-to address the school office will check |

3. **Deploy → New deployment → Web app.** Set **Execute as: Me** and **Who has access: Anyone**. Approve the Gmail permission prompt.
4. Copy the web app URL into `APPS_SCRIPT_URL` in `js/firebase-config.js`.

**Important:**

- After any change to the script code or its access settings, use **Deploy → Manage deployments → pencil icon → Version: New version → Deploy**. The old version keeps running until you do.
- Changing a Script property does not need a new deployment. The script reads its properties every time it runs.
- If the browser shows `401` or a CORS error when calling the script, the deployment is not public yet. Check that access is **Anyone** and that you deployed a new version.
- The Apps Script can belong to a different Google account than the Firebase project. If you move the Firebase project, only `FIREBASE_PROJECT_ID` and `FIREBASE_API_KEY` need new values.
- Use a dedicated school Gmail account for the script, not a personal account. Recipients can see the sending address.

### 5. Push notifications (FCM) and absent trigger

Push notifications use FCM HTTP v1 from Apps Script (Spark plan is enough).

1. In the Firebase console, open **Project settings → Service accounts → Generate new private key** and download the JSON file. Do not commit it, paste it into source code, or leave it in the project folder.
2. In the Apps Script project, open **Project Settings → Script properties** and add:

   | Property | Value |
   |----------|-------|
   | `FCM_SERVICE_ACCOUNT` | Full contents of the service-account JSON file (secret; never commit) |
   | `ABSENT_DONE_LOGDAY` | Managed automatically by the absent trigger; do not set manually unless resetting a test day |

   `EMAIL_DRY_RUN=true` skips both email and push. The service account is used server-side to read/delete parent device tokens and send pushes; the JSON and OAuth tokens are never logged.
3. In the Apps Script editor, select and run `installAbsentTrigger()` once and approve the authorization prompt. It removes duplicate `sendAbsentNotifications` triggers and installs a single time-driven trigger every 15 minutes. Run `removeAbsentTrigger()` to remove it.
4. Deploy a new web app version after changing `apps-script/Code.gs` (see above). Script property changes do not need a new deployment.

The absent trigger runs after `absentAfter` on school days, processes students in batches, stops after about 4 minutes (the next trigger continues), retries today's failed email/push channels within their attempt limits, and sets `ABSENT_DONE_LOGDAY` only when every approved, non-withdrawn student for that day is handled.

### 6. Hosting (Firebase Hosting)

```bash
firebase use gcnhs-attendance
firebase deploy --only firestore:rules,firestore:indexes,hosting
```

The site is served at `https://gcnhs-attendance.web.app` over HTTPS, which the phone camera requires.

The `hosting.public` setting in `firebase.json` is `"."`, so the whole project folder is a candidate for upload and the `ignore` list decides what stays private. The list excludes hidden folders (`.git`, `.kilo`, `.firebase`), tests, docs, SQL, the Apps Script, the rules files and all Markdown files.

After deploying:

1. The deploy output should say `found` about 35 to 45 files. A much larger number (for example 200 or more) means something extra is being uploaded, such as `.git`. Fix the `ignore` list before continuing.
2. Confirm that private files are **not** served. These should all return "Page Not Found": `/.git/config`, `/.git/HEAD`, `/AUDIT.md`, `/firestore.rules`, `/apps-script/Code.gs`, `/docs/RECOVERY.md`, `/tests/csv-tests.html`.
3. **Authentication → Settings → Authorized domains** should list `gcnhs-attendance.web.app` and `gcnhs-attendance.firebaseapp.com` (they are normally there by default).
4. Test the camera scanner and a parent login email on a real phone.

Deploying makes the registration page public on the internet. Use fake data until the privacy notice has been approved by the school.

### 7. Custom domain (optional)

Firebase Hosting connects a domain you already own. It does not sell domains.

1. Firebase console → **Hosting → Add custom domain**, and enter the domain.
2. Add the TXT record the wizard shows at your registrar's DNS page. Keep it there permanently.
3. Add the A records the wizard shows. Use the values from the wizard, not values copied from elsewhere.
4. Wait for the status to become **Connected**. DNS and the SSL certificate can take up to 24 hours.
5. **Authentication → Settings → Authorized domains:** add the new domain (and `www.` if used). Parent email-link login fails without this.
6. Check that the parent login redirect uses the current site address (`window.location.origin`) and not a hardcoded address.
7. If the Google Cloud API key is restricted to specific domains, add the new domain there too.

### 8. Local development

1. Open the folder in VS Code and install the **Live Server** extension.
2. Right-click `index.html` and choose **Open with Live Server**. The page opens at `http://127.0.0.1:5500`. Opening files with `file://` does not work with JavaScript modules.
3. If login fails locally, add `127.0.0.1` under **Authentication → Settings → Authorized domains**.
4. Use fake test data only: example emails, example phone numbers like `09171234567`, and fake LRNs like `123456789012`.

---

## Deploying for another school

Use one Firebase project and one Apps Script per school, so each school's student data stays separate and each has its own free quotas.

1. Create a new Firebase project and Web app, and replace the values in `js/firebase-config.js`.
2. Enable Email/Password and Email link sign-in, and create the Firestore database in production mode.
3. Change the project ID in `.firebaserc`, run `firebase login` with the right account, and deploy rules, indexes and hosting.
4. Create the first admin account and `staff/{uid}` document.
5. Set the school's name, address, DPO details and other values in `js/site-config.js`.
6. Create a new Apps Script project from `apps-script/Code.gs`, set its properties, deploy it as a web app, and put its URL in `APPS_SCRIPT_URL`.
7. Save the school calendar in **Settings** and run the smoke test below.

Firebase project IDs cannot be renamed, and the ID becomes the default site address, so choose it carefully.

---

## Data model

| Collection | Document ID | Main fields |
|------------|-------------|-------------|
| `students` | Random UUID (same as the QR value) | `id`, `studentName`, `gradeSection`, `lrn`, `guardianName`, `guardianEmail` (lowercase), `guardianPhone` (`639XXXXXXXXX`), `approved`, `consent`, `consentVersion`, `status` (`active` or `withdrawn`, missing means active), `createdAt`; set by staff: `approvedAt`, `approvedBy`, `statusChangedAt`, `statusChangedBy` |
| `attendance` | `{studentId}_{type}_{logDay}` | `studentId`, `type` (`time_in` or `time_out`), `logDay`, `studentName`, `guardianEmail`, `scannedBy`, `createdAt` |
| `notifications` | Same as the attendance ID | `attendanceId`, `channel`, `status` (`sending`, `sent`, `failed`, `skipped`), `attempts`, `lastError`, `createdAt`, `updatedAt`, `sentAt` |
| `settings/school` | Single document | School year, school days, holidays, `lateAfter`, `absentAfter`, `updatedAt`, `updatedBy` |
| `staff` | Auth UID | `name`, `role` |

`logDay` is the Asia/Manila day number. The deterministic attendance ID prevents duplicate scans. The LRN is never written to attendance records, notifications, emails, or the QR code.

### Attendance status rules (`js/school-calendar.js`)

| Status | When |
|--------|------|
| `present` | School day with time-in at or before `lateAfter` |
| `late` | Time-in after `lateAfter` (counts as attended) |
| `absent` | Past school day with no time-in, or today after `absentAfter` with no time-in |
| `not_yet_in` | Today, before `absentAfter`, no time-in yet |
| `no_class` | Weekend, holiday, outside the school year, before approval, or a future day |

A day with a time-in but no time-out is flagged "No time-out".

---

## Privacy and security

- **No secrets in the repository.** The Firebase web config is public by design. The Apps Script properties, staff passwords and any service-account keys must never be committed.
- **Rules are the security boundary.** Unauthenticated visitors can only create a student record with the exact allowed shape (`approved: false`, `consent: true`, server timestamp). Staff can read students, approve registrations and write attendance. Only admins can withdraw students or change settings. Attendance and notifications cannot be edited or deleted from the client.
- **Guardians** can read only approved students and attendance whose `guardianEmail` matches their verified sign-in email.
- **The LRN** is a government-issued identifier. It is shown to authorized staff only, kept out of the QR code, emails and attendance records, and covered in the privacy notice. Have the school's data protection officer confirm the legal basis and retention period.
- **Parent sign-in** always shows the same message whether or not the email is registered, to prevent email enumeration.
- **App Check** is not enabled yet. Consider enabling it before a large rollout.
- **Test data:** delete all test students, attendance and notifications once, before real registrations begin. Do not delete data from the Firebase console after the pilot starts.

---

## Quotas and limits

- **Email:** a personal Gmail account can send about 100 emails per day through Apps Script. With time-in and time-out emails that is about 50 students per day. Google Workspace allows far more. When the quota runs out, notifications are marked `failed`.
- **Firestore (Spark plan):** 50,000 document reads per day. The email sweeper, dashboard, reports and students pages read in bulk, so watch usage in the Firebase console.
- **Firebase Hosting (Spark plan):** 10 GB storage and 360 MB per day of data transfer. If a free quota is exceeded, that product stops until the next month. Check the current limits on the Firebase pricing page.
- **Reports:** limited to 93 days per request.

---

## Tests

- **Browser tests** (open with Live Server): `tests/calendar-tests.html`, `tests/csv-tests.html`, `tests/email-rules-tests.html`. All must show PASS.
- **Node tests:** `node tests/test-code-gs.js` checks that the Apps Script compiles. Run `node --check` on any JavaScript file you change.

### Smoke test before a release

- [ ] Register a student with fake data. The QR code appears.
- [ ] Approve the registration as a teacher. The LRN and guardian details show correctly.
- [ ] Scan Time In. A green result appears, an email arrives (check spam), and `notifications` shows `sent`.
- [ ] Scan Time In again. It is rejected as a duplicate.
- [ ] Scan Time Out. A second email arrives.
- [ ] Type an LRN in the manual entry box. The scan works.
- [ ] As an admin, withdraw a test student and scan them. The scanner says "This student is no longer enrolled."
- [ ] As a teacher, try to withdraw a student. It is denied.
- [ ] Sign in at the parent login with the guardian's email. Only that child's attendance shows.
- [ ] Open the live site on a phone and test the camera scanner.
- [ ] Check that `/.git/config`, `/firestore.rules` and `/AUDIT.md` return "Page Not Found" on the live site.

---

## Known limitations

- **Pagination and read cost.** Staff pages load full result sets without pagination. Read costs grow with enrollment.
- **Retention.** There is no built-in deletion or retention workflow. Attendance and notifications are immutable from the client, so removal needs an administrative script.
- **Browser storage.** The parent login email is kept in `localStorage` until sign-in completes. On a shared device another person could see it.
- **Script integrity.** The external scripts (QRCode.js, html5-qrcode) are version-pinned but have no Subresource Integrity hashes. Self-hosting reviewed copies is the robust fix.
- **Hosting folder.** Hosting serves the project root, so any new file added there is public unless the `ignore` list covers it. Moving the site files into a dedicated `public/` folder would remove this risk.
- **Withdrawal and reactivation gap.** Days between a withdrawal and a later reactivation have no record and appear as absent in reports.
- **Offline scanning.** If the device is offline, the scan is not saved. Have a paper fallback at the gate.
- **Gmail sending limit.** About 100 emails per day for a personal Gmail account.

---

## Before real students use it

- [ ] Fill in the `site-config.js` placeholders listed above.
- [ ] Create a dedicated school Gmail for the Apps Script sender and set `REPLY_TO`.
- [ ] Replace the test teacher account with real staff accounts and strong passwords.
- [ ] Remove all test students, attendance and notifications.
- [ ] Test on real phones (iOS Safari and Android Chrome).
- [ ] Get the school's and the data protection officer's approval of the privacy notice.
- [ ] Take a backup export before the pilot starts and on a regular schedule.
