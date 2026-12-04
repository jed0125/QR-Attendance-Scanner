# Recovery Procedures

> **⚠️ UNTESTED DOCUMENT — READ FIRST**
>
> **No step in this document has been tested end to end.** Every step below is
> labelled **TESTED** or **UNTESTED**. As of 2026-11-17 every step is
> **UNTESTED** unless its label says otherwise. Do not rely on a step because it
> is written here; run it in a non-production copy of the project first.

This document covers how to recover from the most common disasters.
Every restore step that has **not** been executed against a live project is
marked **UNTESTED**. Do not assume a step works until it has been run.

> Backup exports are produced by the admin-only **Backup & Export** page
> (`backup.html`). They are plain JSON files that include the Asia/Manila date
> in the filename, e.g. `backup-all-2026-11-17.json`.
>
> The settings export reads the single document `settings/school` with one
> `getDoc` call, because the Firestore rules only allow a document `get` there —
> a collection query on `settings` is denied. This was fixed on 2026-11-17; the
> fix itself has **not** been exercised against a live project. See
> [Known limitations](#known-limitations).

---

## 0. Before you start

- Confirm you are signed in as a staff member with role **admin**. **UNTESTED**
- Keep the backup file in a locked, access-controlled location. It contains
  personal data of minors. **Never email it. Never upload it publicly.** **UNTESTED**
- Note the `schemaVersion` field in the file. Restore steps below assume
  schema version `1`. **UNTESTED**

---

## 1. Accidental delete of a student record

A deleted student document cannot be recovered from Firestore itself (there is
no trash can). Recovery is from the backup JSON.

1. Open `backup-students-<date>.json` (or `backup-all-<date>.json`). **UNTESTED**
2. Find the document by its `id` field. **UNTESTED**
3. Recreate the document in the `students` collection with the same `id` and
   the same field values, converting any ISO timestamp strings back into
   Firestore `Timestamp` values on write. **UNTESTED**
4. Re-check attendance and notification documents that reference the student
   by `studentId`. They were not deleted, but they will not show up anywhere
   until the student document exists again. **UNTESTED**

---

## 2. Bad rules deploy

Firestore keeps a history of your rules.

1. Open the Firebase console → Firestore Database → **Rules**. **UNTESTED**
2. Open the rules history (the clock/"previous versions" control). **UNTESTED**
3. Select the last known-good version and **Roll back**. **UNTESTED**
4. Verify on the live site that the broken behaviour is gone. **UNTESTED**

   If the bad rules blocked all writes and you cannot reach the console,
   restore from the `firestore.rules` file in this repository with the
   Firebase CLI: `firebase deploy --only firestore:rules`. **UNTESTED** (this
   project is deployed manually; the CLI has not been run here.)

> This project's rules are source-controlled in `firestore.rules`. If a deploy
   is unrecoverable, redeploy that file.

---

## 3. Lost admin access

If no one can sign in as admin:

1. Sign in to the Firebase console with the Google account that owns the
   project. **UNTESTED**
2. Open **Authentication** → **Users** and confirm the staff account exists
   and its email is verified. **UNTESTED**
3. Open **Firestore Database** → **Data** → `staff` collection. **UNTESTED**
4. Edit the staff member's document and set `role` to `admin`. **UNTESTED**
5. If the staff document is missing entirely, create it with the user's UID as
   the document ID and fields `name` and `role: "admin"`. **UNTESTED**

The admin gate is enforced in `firestore.rules` via `isAdmin()`, which reads
`staff/{uid}.role == 'admin'`. The staff document is the source of truth.

---

## 4. Apps Script redeploy

The email notifier runs as a Google Apps Script web app. If it is broken or
its URL changed:

1. Open script.google.com and open the project. **UNTESTED**
2. **Deploy → Manage deployments → Edit deployment** (or deploy a new one). **UNTESTED**
3. Copy the new web app URL. **UNTESTED**
4. Update `APPS_SCRIPT_URL` in `js/firebase-config.js` to the new URL. **UNTESTED**
5. Redeploy hosting: `firebase deploy --only hosting`. **UNTESTED**

The Apps Script source lives in `apps-script/Code.gs`. If the script itself
was lost, copy that file's contents into a new script project and redeploy.

---

## 5. Hosting rollback

Firebase Hosting keeps previous releases.

1. Open the Firebase console → **Hosting**. **UNTESTED**
2. Find the release you want to return to. **UNTESTED**
3. Choose **Roll back** (or redeploy the files from this repository with
   `firebase deploy --only hosting`). **UNTESTED**

Hosting is configured in `firebase.json`. Static files (HTML/CSS/JS) are
source-controlled, so a bad deploy can always be fixed by fixing the file and
redeploying.

---

## 6. Step-by-step restore from a JSON backup

This is the full procedure to restore data from a backup file. Every step is
**UNTESTED** unless marked otherwise — no restore has ever been executed
against the live project.

**Prerequisites**

- A backup JSON file produced by the Backup & Export page. **UNTESTED**
- Admin access to the Firebase project (see §3 if lost). **UNTESTED**
- Node.js and the Firebase CLI, authenticated with `firebase login`. **UNTESTED**

**Steps**

1. Verify the backup: confirm `exportedAt` is recent and `schemaVersion`
   matches the version this project expects (`1`). **UNTESTED**
2. Read the `counts` block to see how many documents each collection should
   have. **UNTESTED**
3. For each collection in `collections`:
   a. For each document, write it back to Firestore under its `id`.
      **UNTESTED**
   b. Convert every ISO timestamp string back into a Firestore `Timestamp`
      before writing. Writing a plain string will not match the rules or the
      app's expectations. **UNTESTED**
   c. Respect field-level constraints from `firestore.rules` (e.g. students
      require `approved == false` on public create; staff writes go through
      the admin update rules). **UNTESTED**
4. After writing, count the documents in each collection and compare to
   `counts`. **UNTESTED**
5. Spot-check one student, one attendance record, and one notification in the
   live app. **UNTESTED**

**Warnings**

- Restoring will **overwrite** current documents with the same IDs. If new
  data was added after the backup, decide per-document whether to keep it.
- `notifications` are an audit trail; restoring them may resurrect emails that
   were already sent. **UNTESTED**
- Never restore a backup onto a project with a different `schemaVersion`
  without first understanding the differences.

---

## Known limitations

1. **Settings export fix is untested against live rules.** The settings export
   now reads the single document `settings/school` with one `getDoc` call
   (the rules allow only a document `get` there, not a collection query), and
   "Export all" records `collectionStatus` plus `exportErrors` in the JSON so a
   partial backup is never silent, and shows an error naming the failed
   collection. This behaviour has been verified by unit test and static review
   only; it has not been run against a live Firebase project.
2. **No automated restore.** Nothing in this repository restores a backup.
   There is no script, CLI command, or admin-page button that writes a backup
   JSON back into Firestore. §6 is a manual procedure and is entirely
   **UNTESTED**.
3. **The backup page is hidden from teachers in the UI only.** Non-admin staff
   see "Admins only" and the export controls are hidden, but the Firestore
   rules let **any staff member** (any signed-in user with a `staff` document,
   regardless of role) `get`/`list` the whole `students`, `attendance`, and
   `notifications` collections. Hiding the page does not stop a teacher from
   reading that data through the console, the REST API, or their own code. The
   data is also present in every full backup file the admin exports. If that
   exposure is unacceptable, tighten the rules themselves — the UI is not a
   security boundary.
4. **The backup page itself has not been used in a browser.** The page has not
   been opened in Chrome/Edge/Firefox, and no export has been downloaded. See
   the verification report for what was and was not checked.
