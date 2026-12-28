# QR School Attendance System

A QR-based attendance system for a school. Students register once and get a QR code. Teachers scan it at the gate, and the guardian is told right away by email and by phone notification. Guardians sign in to a portal that shows today's status, history, notifications and school announcements, and they can install it on their phone.

**Stack:** plain HTML, CSS and JavaScript. Firebase (Authentication, Firestore, Hosting, Cloud Messaging) and a Google Apps Script web app that sends the email and the push messages. No framework and no build step for the website. `package.json` exists only for the test tooling.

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
| Announcements | `posts.html` | Admin only |
| School calendar settings | `settings.html` | Admin only |
| Backup / export | `backup.html` | Admin only |
| Parent portal (installable app) | `parent.html` | Guardian (email-link sign-in) |

The Firebase project ID is `gcnhs-attendance`. Firebase web configuration values and the FCM Web Push (VAPID) public key are public by design. Access is protected by `firestore.rules`, not by hiding the config.

---

## How it works

1. **Register.** A student (or guardian) fills in the form at `index.html`: student name, grade and section, LRN, guardian name, guardian email, guardian mobile number, and consent. The guardian email must end in `@gmail.com`, `@yahoo.com` or `@yahoo.com.ph`; any other domain is rejected with "Please use a Gmail or Yahoo email address." There is no email verification step and no guardian password. Pressing **Create my QR code** saves the student record directly with `approved: false` and shows a QR code that holds only a random ID. The page signs out any existing session so the public create rule sees an unauthenticated request.
2. **Approve.** A teacher or admin signs in at `login.html`, opens **Approvals**, checks the details and approves or rejects the registration.
3. **Scan.** At the gate, staff open **Scanner**, choose Time In or Time Out, and scan the QR. If the camera is not available, staff can type the student's 12-digit LRN. The scanner rejects unapproved students, withdrawn students, unknown QR codes, and duplicate scans.
4. **Notify.** After a scan is saved, the scanner asks the Apps Script web app to deliver a notification. The worker works out the event (arrival, late, departure, early departure), creates one notification record with a fixed ID, then sends the email and the push message independently, following the parent's preferences.
5. **Absent alerts.** An optional time-driven trigger runs after the absent cut-off on school days and notifies parents of approved students with no time-in.
6. **Parent portal.** Guardians sign in at `parent-login.html` with a one-time email link sent to their Gmail or Yahoo guardian email; no password is used. They see only their own approved children: today's status with Time In and Time Out, history, a monthly summary, notification history, announcements and their notification preferences. The portal can be installed on a phone like an app.
7. **Announcements.** An admin writes a post at `posts.html` for everyone, one grade, or one section. It goes to each family once as a push message, optionally by email, and stays readable in the portal's Announcements tab.

On weekends, holidays, and any day outside the school year, a scan is still saved but **no notification is created**.

---

## Features

**Attendance**
- QR registration with a 12-digit LRN. The LRN is visible to staff only and never appears in QR codes, emails, push messages, attendance or notification records.
- Staff approval flow, with a warning if two students share an LRN.
- Gate scanner with Time In / Time Out, camera switching, manual LRN entry and a live list of today's scans.
- Dashboard with today's counts, filters, guardian phone numbers for absent students, and an email-problems panel.
- Reports for a date range (up to 93 days) with CSV export and A4 print layout.
- Student list with per-student QR and printable QR card sheets.
- Student status `active` or `withdrawn`, changeable by admins only.
- Admin-only backup page. See `docs/RECOVERY.md`.

**Notifications**
- Events: arrival, late arrival, departure, early departure, absent.
- Email through Apps Script and phone push through Firebase Cloud Messaging (FCM HTTP v1, sent from Apps Script using a service account).
- Each parent chooses email, push or both, and which event types they want.
- One notification record per event, with a deterministic ID so a double scan cannot send twice.
- Per-channel delivery status (`pending`, `sent`, `failed`, `retrying`, `skipped`), attempt counts and error text.
- Automatic retry for temporary failures, and automatic removal of dead device tokens.
- Push messages contain only the student's first name and the event. No LRN, no email address.

**Parent portal (PWA)**
- Password-free email-link sign-in with the registered Gmail or Yahoo guardian email.
- Installable on Android through Chrome. On iPhone, push only works after "Add to Home Screen" on iOS 16.4 or later.
- Tabs: Today, History, Summary, Notifications, Preferences, Announcements (with an unread badge).
- Child switcher when one email is linked to several students.

**School settings (admin)**
- School name, school year, school days, late and absent cut-off times, optional early-departure time (leave blank to turn early-departure alerts off).
- Multi-date holiday calendar with names, range selection and a change log.

---

## Roles

| Role | How it is set | Can do |
|------|---------------|--------|
| **Admin** | `staff/{uid}` document with `role: "admin"` | Everything a teacher can do, plus settings, backup, announcements, and withdrawing or reactivating students |
| **Teacher** | `staff/{uid}` document with `role: "teacher"` | Approve registrations, scan, view dashboard, students and reports |
| **Guardian** | Firebase email-link sign-in; email matches `guardianEmail` | Their own children's records, their own preferences and devices, announcements |
| **Student** | No login | Registers once and receives a QR code |

---

## Project layout

| Path | Purpose |
|------|---------|
| `apps-script/Code.gs` | Email and push delivery, retries, announcements, absent-notification trigger |
| `firestore.rules`, `firestore.indexes.json` | Security rules and indexes |
| `firebase-messaging-sw.js` | Service worker: shows push messages, caches the parent app shell |
| `manifest.json`, `img/icons/` | PWA manifest and icons |
| `js/site-config.js` | School name, privacy values, FCM public key |
| `js/email-validation.js` | Shared guardian email validation and typo suggestions |
| `js/school-calendar.js`, `js/school-settings.js` | Day status rules and the cached school settings |
| `js/alert-events.js` | Shared event logic and notification IDs |
| `js/device-alerts.js` | Phone registration for push (parent portal) |
| `js/email.js`, `js/email-rules.js`, `js/email-sweeper.js` | Delivery requests, retry rules and the background sweeper |
| `js/scanner.js`, `js/dashboard.js`, `js/settings.js`, `js/posts-admin.js` | Staff pages |
| `js/parent.js`, `js/family-posts.js` | Parent portal |
| `tests/` | Node tests, emulator rules tests and browser test pages |

**File names matter.** Ad blockers (for example Brave Shields) block files whose names contain words like `push`, `notification`, `track`, `ads` or `analytics`. Keep shipped file names neutral, and load optional modules with a dynamic `import()` inside `try/catch` so a blocked file can never blank the page.

---

## Setup

### 1. Firebase project

1. Create a Firebase project. Skip Google Analytics. Add a **Web app** and leave "Set up Firebase Hosting" unchecked.
2. Put the web app configuration in `js/firebase-config.js`. Keep the CDN-style imports that are already in that file.
3. **Authentication → Sign-in method:** enable **Email/Password** and **Email link (passwordless sign-in)**. Email/Password is used for staff accounts only. Email link is used for parent portal sign-in. Guardians never create or use a password.
   - **Authentication → Templates:** enable **Email sign-in link**, and check the sender name/reply-to address and action URL. The action URL must use an authorized domain. The email verification template and password reset are not used.
   - **Authentication → Settings → Authorized domains:** include the production Hosting domain, your custom domain if any, and your local test domain (for example `127.0.0.1` or `localhost`) so parent sign-in links open correctly during testing.
4. **Firestore Database:** create the database in `asia-southeast1` in **production mode**. The location cannot be changed later.
5. Sign in to the Firebase CLI with the account that owns the project and deploy the rules and indexes:

   ```bash
   firebase login
   firebase use gcnhs-attendance
   firebase deploy --only firestore:rules,firestore:indexes
   ```

   Check that the output says the rules were released to `cloud.firestore`. Indexes can take a few minutes to build. Wait for them to show **Enabled** in the console.

### 2. Staff accounts

For each teacher or admin:

1. **Authentication → Users → Add user** with an email and a strong password. Copy the generated UID.
2. **Firestore → Data.** For the very first staff member, use **Start collection** and name it `staff`. For everyone after that, open the `staff` collection and use **Add document** in the middle column.
3. Set **Document ID** to the UID exactly (paste it, do not retype it).
4. Add fields: `name` (string) and `role` (string, `teacher` or `admin`).

The browser never writes to `staff`. If someone signs in but sees "This account is not authorized", the `staff/{uid}` document is missing or its ID does not match the UID.

### 3. Site configuration (`js/site-config.js`)

`SCHOOL_NAME` is shown on every page, and an admin can also set the school name in **Settings**. The following values must be filled in with the school before real students register, because the privacy notice shows them to parents:

- `SCHOOL_ADDRESS`, `SCHOOL_PHONE`
- `SENDER_EMAIL` (the address that sends attendance emails)
- `DPO_NAME` and `DPO_EMAIL` (data protection officer)
- `BREACH_CONTACT`
- `RETENTION_NOTE`
- `PRIVACY_VERSION` (change it whenever the privacy notice changes)

### 4. Phone push (Firebase Cloud Messaging)

1. **Project settings → Cloud Messaging → Web configuration → Web Push certificates → Generate key pair.** Copy the public key into `FCM_VAPID_KEY` in `js/site-config.js`. Paste it without angle brackets. A value in `< >` is treated as a placeholder and push stays off.
2. `firebase-messaging-sw.js` contains its own copy of the Firebase web config, because a service worker cannot use the page's modules. Check it matches your project.
3. **Project settings → Service accounts → Generate new private key.** Copy the whole JSON into the Apps Script property `FCM_SERVICE_ACCOUNT` (see the next section). Then **delete the downloaded file**. Never keep it in the project folder, never commit it, never paste it into chat. The hosting `ignore` list does not protect a file you leave in the project folder if you rename or move things.
4. Parents turn push on in the portal under **Preferences**. This registers their device at `parents/{uid}/devices/{id}`. Only that parent can read or write their devices. Staff cannot read device tokens. The Apps Script reads them with the service account.

### 5. Email and push delivery via Google Apps Script

1. At [script.google.com](https://script.google.com/) create a project and paste in `apps-script/Code.gs`.
2. **Project Settings → Script properties:**

   | Property | Value |
   |----------|-------|
   | `FIREBASE_API_KEY` | Web API key from the Firebase web app config |
   | `FIREBASE_PROJECT_ID` | `gcnhs-attendance` |
   | `EMAIL_DRY_RUN` | `false` for real sending, `true` to test. **Dry-run also skips push.** |
   | `SENDER_NAME` | Sender display name, for example `School Attendance` |
   | `SCHOOL_NAME` | Fallback school name when Settings has none |
   | `SCHOOL_PHONE` | Optional, shown in departure emails |
   | `REPLY_TO` | Optional reply-to address the school office will check |
   | `FCM_SERVICE_ACCOUNT` | The full service account JSON (secret) |
   | `ABSENT_DONE_LOGDAY` | Managed automatically by the absent trigger. Clear it only to re-run a test day. |

3. **Deploy → New deployment → Web app.** Set **Execute as: Me** and **Who has access: Anyone**. Approve the permission prompts (Gmail, external requests).
4. Copy the web app URL into `APPS_SCRIPT_URL` in `js/firebase-config.js`.
5. To check the push setup, add a small function that logs `getServiceAccountConfig()` and calls `getServiceAccountAccessToken()`, run it from the editor, and look for a successful token request. Do not log the key itself.

**Absent notifications (optional).** In the Apps Script editor, select `installAbsentTrigger` and click **Run** once. It creates a 15-minute trigger. Each run exits quickly before the absent cut-off, on no-class days, and once the day is finished. Use `removeAbsentTrigger` to turn it off. Only install it when you are ready to alert real parents: it notifies the parents of every approved student without a time-in.

**Important:**

- After any change to the script code, use **Deploy → Manage deployments → pencil icon → Version: New version → Deploy**. The old version keeps running until you do. Do not create a new deployment, because that changes the URL.
- Changing a Script property does not need a new deployment.
- If the browser shows `401` or a CORS error when calling the script, the deployment is not public yet.
- Use a dedicated school Gmail account for the script. Recipients can see the sending address.

### 6. Hosting (Firebase Hosting)

```bash
firebase use gcnhs-attendance
firebase deploy --only firestore:rules,firestore:indexes,hosting
```

The site is served at `https://gcnhs-attendance.web.app` over HTTPS, which the phone camera and push both require.

The `hosting.public` setting in `firebase.json` is `"."`, so the whole project folder is a candidate for upload and the `ignore` list decides what stays private. The list should exclude hidden folders (`.git`, `.firebase`), `node_modules`, `package*.json`, tests, docs, SQL, the Apps Script, the rules files and Markdown files. `firebase-messaging-sw.js` is served with no-cache headers.

After deploying:

1. The deploy output should say `found` roughly 50 to 55 files. A much larger number means something extra is being uploaded.
2. Confirm private files are **not** served. These should all return "Page Not Found": `/.git/config`, `/firestore.rules`, `/apps-script/Code.gs`, `/docs/RECOVERY.md`, `/tests/csv-tests.html`, `/package.json`, and any `*adminsdk*.json` or other key file.
3. **Authentication → Settings → Authorized domains** should list `gcnhs-attendance.web.app` and `gcnhs-attendance.firebaseapp.com`.
4. Test the camera scanner, direct student registration with a Gmail/Yahoo guardian email, email-link parent login, and push on a real phone.

### 7. Custom domain (optional)

1. Firebase console → **Hosting → Add custom domain**, and enter a domain you already own.
2. Add the TXT and A records the wizard shows at your registrar. Wait for **Connected**.
3. **Authentication → Settings → Authorized domains:** add the new domain. Parent email-link sign-in fails without this.
4. The parent login redirect must use `window.location.origin`, not a hardcoded address.
5. If the Google Cloud API key is restricted to specific domains, add the new domain there too.

### 8. Local development

1. Open the folder in VS Code and install the **Live Server** extension.
2. Right-click `index.html` and choose **Open with Live Server** (`http://127.0.0.1:5500`). Opening files with `file://` does not work with JavaScript modules.
3. If login fails locally, add `127.0.0.1` under **Authentication → Settings → Authorized domains**.
4. Use fake test data only: Gmail or Yahoo test emails (for example `guardian@gmail.com`), example phone numbers such as `09171234567`, and fake LRNs such as `123456789012`.

Local pages use the **live** Firebase project. Test data you create locally is real data in that project.

---

## Deploying for another school

Use one Firebase project and one Apps Script per school, so each school's student data stays separate.

1. Create a new Firebase project and Web app, and replace the values in `js/firebase-config.js` and in `firebase-messaging-sw.js`.
2. Enable Email/Password (staff) and Email link (parent portal) sign-in, and create the Firestore database in production mode.
3. Change the project ID in `.firebaserc`, then deploy rules, indexes and hosting.
4. Create the first admin account and `staff/{uid}` document.
5. Generate a new VAPID key and a new service account key for that project. Do not reuse another school's.
6. Set the school's name, address, DPO details and other values in `js/site-config.js`, and the cut-off times in **Settings**.
7. Create a new Apps Script project from `apps-script/Code.gs`, set its properties, deploy it as a web app, and put its URL in `APPS_SCRIPT_URL`.
8. Run the smoke test below.

Firebase project IDs cannot be renamed, and the ID becomes the default site address, so choose it carefully.

---

## Data model

| Collection | Document ID | Main fields |
|------------|-------------|-------------|
| `students` | Random UUID (same as the QR value) | `studentName`, `gradeSection`, `lrn`, `guardianName`, `guardianEmail` (lowercase), `guardianPhone` (`639XXXXXXXXX`), `approved`, `consent`, `consentVersion`, `status` (`active` or `withdrawn`), `createdAt`; set by staff: `approvedAt`, `approvedBy`, `statusChangedAt`, `statusChangedBy` |
| `attendance` | `{studentId}_{type}_{logDay}` | `studentId`, `type` (`time_in` or `time_out`), `logDay`, `studentName`, `guardianEmail`, `scannedBy`, `createdAt` |
| `notifications` | `{studentId}_{logDay}_{type}` | `type` (`arrival`, `late`, `departure`, `earlyDeparture`, `absent`), `attendanceId`, `studentId`, `logDay`, `guardianEmail`, `status` and `attempts` (email), `channels` (`email` and `push` status), `pushAttempts`, `pushLastError`, `lastError`, `createdAt`, `updatedAt`, `sentAt` |
| `parents` | Auth UID | `email`, `prefs` (`email`, `push`, `arrival`, `departure`, `late`, `absent`, `earlyDeparture`, all booleans), `createdAt`, `updatedAt` |
| `parents/{uid}/devices` | Hash of the device token | `token`, `createdAt`, `lastSeen`, `userAgent` |
| `posts` | Auto ID | `title`, `body`, `audience` (`all`, `grade` or `section`), `sendEmail`, `createdBy`, `createdAt`, `status`, `counts`, `deliveryCursor`, `completedAt` |
| `settings/school` | Single document | `schoolName`, school year, `schoolDays`, `holidays`, `holidayNames`, `holidayLog`, `lateAfter`, `absentAfter`, `earlyDepartureBefore`, `updatedAt`, `updatedBy` |
| `staff` | Auth UID | `name`, `role` |

`logDay` is the Asia/Manila day number. Legacy notification documents whose ID equals the attendance ID are still recognised, so one event never creates two records.

### Attendance status rules (`js/school-calendar.js`)

| Status | When |
|--------|------|
| `present` | School day with time-in at or before `lateAfter` |
| `late` | Time-in after `lateAfter` (counts as attended) |
| `absent` | Past school day with no time-in, or today after `absentAfter` with no time-in |
| `not_yet_in` | Today, before `absentAfter`, no time-in yet |
| `no_class` | Weekend, holiday, outside the school year, before approval, after withdrawal, or a future day |

A day with a time-in but no time-out is flagged "No time-out".

---

## Privacy and security

- **No secrets in the repository.** The Firebase web config and the VAPID public key are public by design. Apps Script properties, staff passwords and the service account key must never be committed. Check with `dir *adminsdk*` and `git status` before every commit and deploy.
- **Rules are the security boundary.** A student record can only be created by an unauthenticated visitor (`request.auth == null`) with the exact allowed shape and a lowercase `guardianEmail` ending in `@gmail.com`, `@yahoo.com` or `@yahoo.com.ph`. Authenticated users, including parents, cannot use the public create rule. Staff can read students, approve registrations and write attendance. Only admins change settings, withdraw students or create announcements. Attendance, notifications and posts cannot be edited or deleted from the client.
- **Guardians** read only approved students, attendance and notifications whose `guardianEmail` matches their sign-in email. They read and write only their own `parents` document and devices.
- **Guardian accounts** sign in to the parent portal only with one-time email links; no guardian password is chosen or stored. One guardian email can manage several children, and staff never see sign-in links.
- **Device tokens** are readable only by their owner. Staff accounts cannot read them. Delivery uses a service account stored only in Apps Script.
- **Server-side checks.** The Apps Script verifies the staff token, then re-derives the event type and notification ID from the attendance record and settings. A request whose event or ID does not match is rejected.
- **The LRN** is a government-issued identifier. It is shown to authorized staff only and covered in the privacy notice. Have the school's data protection officer confirm the legal basis and retention period.
- **Parent sign-in** shows the same message whether or not the email is registered, to prevent email enumeration.
- **App Check** is not enabled yet. Consider it before a large rollout.
- **Test data:** delete all test students, attendance, notifications, parents and posts once before real registrations begin.

---

## Quotas and limits

- **Email:** a personal Gmail account can send about 100 emails per day through Apps Script. Time-in and time-out emails together limit that to roughly 50 students a day. Push has no such limit. Announcements default to push only for this reason. When the email quota runs out, notifications are marked `failed` for the email channel and push still goes out.
- **Firebase authentication emails:** Firebase limits how many parent sign-in link emails a project can send per day. On the free Spark plan the limit is low. Check the current limit in Firebase's documentation, and consider the Blaze plan before many parents sign in at once.
- **Firestore (Spark plan):** 50,000 document reads per day. The sweeper, dashboard and reports read in bulk. The absent trigger exits early to avoid repeated reads.
- **Hosting (Spark plan):** 10 GB storage and 360 MB per day of transfer. Check the current limits on the Firebase pricing page.
- **Apps Script:** a single run stops after about 6 minutes. Bulk jobs (absent alerts, announcements) work in batches with a 4-minute budget and resume on the next run or call.
- **Reports:** limited to 93 days per request.

---

## Tests

- **Browser tests** (open with Live Server): `tests/calendar-tests.html`, `tests/csv-tests.html`, `tests/email-rules-tests.html`. All must show PASS.
- **Node tests:** run `node tests/<file>` for each runner (for example `test-code-gs.js` for the Apps Script worker, `scanner-tests.mjs`, `email-sweeper-tests.mjs`, `notification-events-tests.mjs`, `firestore-rules-tests.mjs`).
- **Rules emulator tests:** need Java and the Firebase CLI. Run `npm install` once, then `npm run test:rules-emulator`. They check that a parent cannot read another family's records or devices, that duplicate notification IDs are rejected, that only admins can create posts, and that public student creation requires an unauthenticated request, a lowercase Gmail/Yahoo `guardianEmail`, and all field validation.
- `tests/*.mjs` is listed in `.gitignore`, so add new test files with `git add -f`.
- Run `node --check` on any JavaScript file you change.

### Smoke test before a release

- [ ] Register a student with fake data using a Gmail or Yahoo guardian email. The QR code appears immediately, with no verification step or password.
- [ ] Try an email at another domain (rejected with "Please use a Gmail or Yahoo email address."), a badly formatted email (rejected), and a typo such as `guardian@gmial.com` (warning suggests `gmail.com`).
- [ ] Register a second student with the same guardian email. Both children appear for that parent after email-link sign-in.
- [ ] Sign in at the parent portal with an email link (no password). Confirm the link works.
- [ ] Approve the registration. The LRN and guardian details show correctly.
- [ ] Scan Time In on a school day. The guardian gets one email and one phone notification, and the notification record shows both channels `sent`.
- [ ] Scan the same student again. It is rejected as a duplicate and no second message is sent.
- [ ] Scan Time Out. A departure message arrives.
- [ ] Scan on a holiday. Attendance saves, the scanner says "No notification (no class today)", and nothing is sent.
- [ ] Turn off one event type in the parent portal. The next matching scan is marked `skipped` for that channel.
- [ ] Sign in as a second guardian. They see none of the first guardian's children.
- [ ] Send an announcement to one grade. Only parents of that grade see it, and the post shows its delivery counts.
- [ ] Install the portal on an Android phone and turn on push. A device document appears under the parent.
- [ ] Withdraw a test student as an admin and scan them. The scanner says "This student is no longer enrolled."
- [ ] Check that `/.git/config`, `/firestore.rules`, `/package.json` and any key file return "Page Not Found" on the live site.

---

## Known limitations

- **Phone push on some devices.** Firebase can accept a push message and the phone may still not show it. During testing, an Infinix Zero 8 did not display any web push, including a test sent from the Firebase console. Brands that restrict background apps (Infinix, Xiaomi, Oppo, Vivo, Realme) may need Autostart and battery restrictions turned off. Test on a second phone before relying on push, and keep email as the fallback.
- **iPhone push** only works after the portal is added to the Home Screen (iOS 16.4 or later).
- **Ad blockers** can block scripts by file name. Keep file names neutral and optional modules in `try/catch`.
- **Firebase auth email limit** on the free plan (see Quotas).
- **Email link in another browser.** Parent sign-in links expect the browser where the link was requested (the pending email is kept in `localStorage`). If a link is opened elsewhere, the page asks for the email again.
- **Scanner camera.** Switching quickly between the Time In and Time Out tabs has left the camera preview black with start/stop errors in the console. Refreshing the page recovers it. The cause is still being investigated.
- **Absent alerts** go to every parent at once. Test with a few students first.
- **Parent filtering of announcements** happens in the browser. Posts are readable by any signed-in parent, so never put personal data in a post.
- **Pagination and read cost.** Staff pages load full result sets. Read costs grow with enrollment.
- **Retention.** There is no built-in deletion or retention workflow. Removal needs an administrative script.
- **Browser storage.** The pending parent login email is kept in `localStorage` until sign-in completes. On a shared device another person could see it.
- **Script integrity.** The external scripts (QRCode.js, html5-qrcode) are version-pinned but have no Subresource Integrity hashes.
- **Hosting folder.** Hosting serves the project root, so any new file added there is public unless the `ignore` list covers it. Moving the site files into a `public/` folder would remove this risk.
- **Withdrawal and reactivation gap.** Days between a withdrawal and a later reactivation have no record and appear as absent in reports.
- **Offline scanning.** If the device is offline, the scan is not saved. Have a paper fallback at the gate.

---

## Before real students use it

- [ ] Fill in the `site-config.js` placeholders listed above.
- [ ] Create a dedicated school Gmail for the Apps Script sender and set `REPLY_TO`.
- [ ] Replace the test staff account with real staff accounts and strong passwords.
- [ ] Remove all test students, attendance, notifications, parents and posts.
- [ ] Set the school year, school days, cut-off times and holidays in **Settings**.
- [ ] Confirm push on at least two real Android phones and one iPhone (Home Screen install).
- [ ] Decide about the Firebase plan, given the parent sign-in email limit.
- [ ] Install the absent trigger only when the school is ready for parents to receive absent alerts.
- [ ] Get the school's and the data protection officer's approval of the privacy notice.
- [ ] Take a backup export before the pilot starts and on a regular schedule.
