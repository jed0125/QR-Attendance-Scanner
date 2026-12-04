# Privacy Checklist — School Attendance System

**Purpose:** Inventory of personal data, retention rules, and procedures for handling
correction/deletion requests and breaches under the Data Privacy Act of 2012 (RA 10173).

> **⚠️ Draft — for school and DPO confirmation. This is not legal advice.**
> The school must confirm all items marked `TODO-SCHOOL-CONFIRM` in `js/site-config.js`
> before publishing.

---

## 1. Personal Data Inventory

| # | Data Item | Where Stored | Who Can See It | Why Collected |
|---|-----------|--------------|----------------|---------------|
| 1 | Student name | `students/{id}.studentName` | Authorized staff; guardian of that student | Attendance monitoring |
| 2 | Grade and section | `students/{id}.gradeSection` | Authorized staff; guardian of that student | Attendance monitoring |
| 3 | Guardian name | `students/{id}.guardianName` | Authorized staff; guardian of that student | Attendance monitoring |
| 4 | Guardian email | `students/{id}.guardianEmail` | Authorized staff; guardian of that student | Email notifications; login |
| 5 | Guardian phone | `students/{id}.guardianPhone` | Authorized staff; guardian of that student | Contact |
| 6 | Attendance times | `attendance/{docId}` (time_in, time_out, logDay) | Authorized staff; guardian of that student | Attendance monitoring |
| 7 | Email notification records | `notifications/{docId}` (status, attempts, sentAt) | Authorized staff only | Audit trail of emails sent |
| 8 | QR UUID | `students/{id}.id` | Authorized staff; guardian of that student | Student identification (random UUID, no personal data) |
| 9 | Consent status | `students/{id}.consent` | Authorized staff only | Legal basis for processing |
| 10 | Consent version | `students/{id}.consentVersion` | Authorized staff only | Track which privacy notice version was agreed to |
| 11 | Approval status | `students/{id}.approved`, `approvedBy`, `approvedAt` | Authorized staff only | Registration workflow |
| 12 | School settings | `settings/school` | Authorized staff only | Calendar/logic configuration |

---

## 2. Suggested Retention Rule

> **TODO-SCHOOL-CONFIRM:** The school and DPO must confirm the retention period.
> Suggested default in `js/site-config.js`: `RETENTION_NOTE`.

Suggested retention schedule:

| Data | Retention Period | Basis |
|------|------------------|-------|
| Student registration data | Until student graduates or withdraws + 3 years | School records |
| Attendance logs | 3 school years | School records |
| Email notification records | 1 year | Audit trail |
| Consent records | Duration of enrollment + 3 years | Legal basis |

Deletion requests must be honored within **30 days** of receipt (NPC Implementing Rules).

---

## 3. How to Handle a Correction Request

1. Receive request via email to the DPO (see `DPO_EMAIL` in `js/site-config.js`).
2. Verify the requester is the guardian of the student (match email to `guardianEmail`).
3. If correction is to student name, grade, guardian name, email, or phone:
   - Staff updates the `students/{id}` document in Firebase console.
   - Firestore rules allow staff to update these fields after approval.
4. If correction is to attendance logs:
   - Attendance logs are **immutable** (Firestore rules deny update/delete).
   - Staff must add a comment to the student record explaining the correction.
   - Consider adding a `corrections` collection if needed.
5. Confirm the correction to the requester within 30 days.

---

## 4. How to Handle a Deletion Request

1. Receive request via email to the DPO.
2. Verify the requester is the guardian of the student.
3. Delete the `students/{id}` document in Firebase console.
   - Firestore rules allow staff to delete only if `approved == false`.
   - If already approved, staff must use the Firebase Admin SDK (server-side) or the Firebase console directly.
4. Attendance logs are **immutable** and cannot be deleted by client rules.
   - For full deletion, use the Firebase Admin SDK (server-side) or contact Firebase support.
5. Notification records are also immutable (audit trail).
6. Confirm deletion to the requester within 30 days.

---

## 5. How to Withdraw Consent

1. Guardian emails the DPO.
2. Staff sets `consent = false` on the `students/{id}` document.
   - Note: Firestore rules do not currently allow updating `consent` after approval.
   - Staff must use the Firebase Admin SDK (server-side) or Firebase console.
3. Stop sending email notifications to that guardian.
4. Keep attendance logs (legal basis: school records, not consent).

---

## 6. Breach Response Steps

1. **Detect:** Staff notices unauthorized access, data leak, or suspicious activity.
2. **Contain:** Immediately revoke access, change passwords, disable compromised accounts.
3. **Assess:** Determine scope — what data, how many students/guardians, what was exposed.
4. **Notify the DPO:** Within 24 hours of detection.
5. **Notify the NPC:** Within 72 hours of becoming aware of the breach (RA 10173 Sec. 13).
6. **Notify affected guardians:** If there is risk of harm, notify within 72 hours.
   - Use the `guardianEmail` and `guardianPhone` on file.
7. **Document:** Record the breach, response actions, and lessons learned.
8. **Review:** Update security measures to prevent recurrence.

**Breach contact:** See `BREACH_CONTACT` in `js/site-config.js`.

---

## 7. Items the School or DPO Must Confirm

- [ ] `SCHOOL_NAME` in `js/site-config.js`
- [ ] `SENDER_EMAIL` in `js/site-config.js`
- [ ] `DPO_NAME` in `js/site-config.js`
- [ ] `DPO_EMAIL` in `js/site-config.js`
- [ ] `BREACH_CONTACT` in `js/site-config.js`
- [ ] `RETENTION_NOTE` in `js/site-config.js`
- [ ] `PRIVACY_NOTICE` text in `js/site-config.js`
- [ ] Whether registration with the National Privacy Commission (NPC) applies
- [ ] Whether the school has a Data Protection Officer appointed
- [ ] Whether the school has a Privacy Manual
- [ ] Whether the school has conducted a Privacy Impact Assessment
- [ ] Whether the school has a data breach response plan
- [ ] Whether the retention schedule in Section 2 is correct
- [ ] Whether the consent wording in `index.html` is legally sufficient
- [ ] Whether the school needs to appoint a Data Protection Officer under RA 10173 Sec. 22

---

## 8. NPC Contact

**National Privacy Commission**
- Website: https://npc.gov.ph
- Email: parent@example.com
- Telephone: (02) 8000-0000

---

*This checklist is a draft for the school and DPO to confirm. It is not legal advice.*
