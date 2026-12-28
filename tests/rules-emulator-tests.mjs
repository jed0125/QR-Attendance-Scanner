// tests/rules-emulator-tests.mjs
// Real Firestore emulator tests for Task A rules:
//  - parent A cannot read parent B's notifications/students/attendance/parents doc
//  - parent A can read their own students/attendance/notifications/parents doc
//  - duplicate deterministic notification ID create is rejected
//  - parent prefs must be all booleans
//  - notification update status/channels transitions stay driven by legacy fields
//
// Run through the Firebase emulator:
//   npx firebase emulators:exec --only firestore --project demo-qr-attendance-task-a "node tests/rules-emulator-tests.mjs"
// (or: npm run test:rules-emulator)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from "@firebase/rules-unit-testing";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  serverTimestamp
} from "firebase/firestore";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const PROJECT_ID = "demo-qr-attendance-task-a";

let pass = 0;
let fail = 0;
function check(cond, label, detail = "") {
  if (cond) {
    pass++;
    console.log(`PASS: ${label}`);
  } else {
    fail++;
    console.error(`FAIL: ${label}${detail ? " - " + detail : ""}`);
  }
}

async function expectSucceeds(promise, label) {
  try {
    await assertSucceeds(promise);
    check(true, label);
  } catch (error) {
    check(false, label, error && error.message ? error.message : String(error));
  }
}

async function expectFails(promise, label) {
  try {
    await assertFails(promise);
    check(true, label);
  } catch (error) {
    check(false, label, error && error.message ? error.message : String(error));
  }
}

const ALL_TRUE_PREFS = {
  email: true,
  push: true,
  arrival: true,
  departure: true,
  late: true,
  absent: true,
  earlyDeparture: true
};

const LOG_DAY = 20000; // 2024-10-04 (Friday)
const STUDENT_A = "11111111-1111-4111-8111-111111111111";
const STUDENT_B = "22222222-2222-4222-8222-222222222222";
const ATT_A = `${STUDENT_A}_time_in_${LOG_DAY}`;
const ATT_B = `${STUDENT_B}_time_in_${LOG_DAY}`;
const NOTIF_A = `${STUDENT_A}_${LOG_DAY}_arrival`;
const NOTIF_B = `${STUDENT_B}_${LOG_DAY}_arrival`;

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: {
    rules: readFileSync(join(root, "firestore.rules"), "utf8"),
    host: "127.0.0.1",
    port: 8080
  }
});

try {
  // Seed data with rules disabled.
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();

    await setDoc(doc(db, "staff", "staff-1"), {
      name: "Teacher One",
      role: "admin"
    });

    await setDoc(doc(db, "staff", "staff-2"), {
      name: "Teacher Two",
      role: "teacher"
    });

    await setDoc(doc(db, "settings", "school"), {
      schoolName: "Test National High School",
      schoolYearStart: "2024-01-01",
      schoolYearEnd: "2024-12-31",
      schoolDays: [1, 2, 3, 4, 5],
      lateAfter: "08:00",
      absentAfter: "10:00",
      earlyDepartureBefore: "",
      holidays: [],
      holidayNames: {},
      holidayLog: [],
      updatedAt: new Date(),
      updatedBy: "staff-1"
    });

    await setDoc(doc(db, "students", STUDENT_A), {
      id: STUDENT_A,
      studentName: "Student Alpha",
      guardianName: "Parent Alpha",
      guardianEmail: "parent-a@example.com",
      guardianPhone: "639170000001",
      gradeSection: "Grade 7",
      lrn: "123456789012",
      approved: true,
      approvedBy: "staff-1",
      approvedAt: new Date(LOG_DAY * 86400000 - 8 * 3600000),
      consent: true,
      createdAt: new Date(LOG_DAY * 86400000 - 8 * 3600000)
    });

    await setDoc(doc(db, "students", STUDENT_B), {
      id: STUDENT_B,
      studentName: "Student Beta",
      guardianName: "Parent Beta",
      guardianEmail: "parent-b@example.com",
      guardianPhone: "639170000002",
      gradeSection: "Grade 7",
      lrn: "123456789013",
      approved: true,
      approvedBy: "staff-1",
      approvedAt: new Date(LOG_DAY * 86400000 - 8 * 3600000),
      consent: true,
      createdAt: new Date(LOG_DAY * 86400000 - 8 * 3600000)
    });

    await setDoc(doc(db, "attendance", ATT_A), {
      studentId: STUDENT_A,
      type: "time_in",
      logDay: LOG_DAY,
      studentName: "Student Alpha",
      guardianEmail: "parent-a@example.com",
      scannedBy: "staff-1",
      createdAt: new Date(LOG_DAY * 86400000 - 8 * 3600000 + 7 * 3600000 + 45 * 60000)
    });

    await setDoc(doc(db, "attendance", ATT_B), {
      studentId: STUDENT_B,
      type: "time_in",
      logDay: LOG_DAY,
      studentName: "Student Beta",
      guardianEmail: "parent-b@example.com",
      scannedBy: "staff-1",
      createdAt: new Date(LOG_DAY * 86400000 - 8 * 3600000 + 7 * 3600000 + 46 * 60000)
    });

    await setDoc(doc(db, "notifications", NOTIF_A), {
      attendanceId: ATT_A,
      studentId: STUDENT_A,
      logDay: LOG_DAY,
      type: "arrival",
      guardianEmail: "parent-a@example.com",
      channel: "email",
      channels: { email: "sent", push: "pending" },
      status: "sent",
      attempts: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      sentAt: new Date()
    });

    await setDoc(doc(db, "notifications", NOTIF_B), {
      attendanceId: ATT_B,
      studentId: STUDENT_B,
      logDay: LOG_DAY,
      type: "arrival",
      guardianEmail: "parent-b@example.com",
      channel: "email",
      channels: { email: "sent", push: "pending" },
      status: "sent",
      attempts: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      sentAt: new Date()
    });

    await setDoc(doc(db, "parents", "parent-a"), {
      email: "parent-a@example.com",
      prefs: ALL_TRUE_PREFS,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    await setDoc(doc(db, "parents", "parent-b"), {
      email: "parent-b@example.com",
      prefs: ALL_TRUE_PREFS,
      createdAt: new Date(),
      updatedAt: new Date()
    });
  });

  const parentA = testEnv.authenticatedContext("parent-a", {
    email: "parent-a@example.com",
    email_verified: true
  }).firestore();

  const parentB = testEnv.authenticatedContext("parent-b", {
    email: "parent-b@example.com",
    email_verified: true
  }).firestore();

  const staff = testEnv.authenticatedContext("staff-1", {
    email: "staff@example.com",
    email_verified: true
  }).firestore();

  const teacher = testEnv.authenticatedContext("staff-2", {
    email: "teacher@example.com",
    email_verified: true
  }).firestore();

  const unverifiedReader = testEnv.authenticatedContext("parent-post-unverified", {
    email: "unverified@example.com",
    email_verified: false
  }).firestore();

  const parentC = testEnv.authenticatedContext("parent-c", {
    email: "parent-c@example.com",
    email_verified: true
  }).firestore();

  // --- Parent A can read own records ---
  await expectSucceeds(getDoc(doc(parentA, "students", STUDENT_A)), "parent A can get own student");
  await expectSucceeds(getDoc(doc(parentA, "attendance", ATT_A)), "parent A can get own attendance");
  await expectSucceeds(getDoc(doc(parentA, "notifications", NOTIF_A)), "parent A can get own notification");
  await expectSucceeds(getDoc(doc(parentA, "parents", "parent-a")), "parent A can get own parents doc");
  await expectSucceeds(
    getDocs(query(collection(parentA, "notifications"), where("guardianEmail", "==", "parent-a@example.com"))),
    "parent A can list own notifications with guardianEmail filter"
  );
  await expectSucceeds(
    getDocs(query(
      collection(parentA, "students"),
      where("guardianEmail", "==", "parent-a@example.com"),
      where("approved", "==", true)
    )),
    "parent A can list own approved students with guardianEmail filter"
  );
  await expectSucceeds(
    getDocs(query(collection(parentA, "attendance"), where("guardianEmail", "==", "parent-a@example.com"))),
    "parent A can list own attendance with guardianEmail filter"
  );

  // --- Parent A cannot read Parent B's records ---
  await expectFails(getDoc(doc(parentA, "students", STUDENT_B)), "parent A cannot get parent B student");
  await expectFails(getDoc(doc(parentA, "attendance", ATT_B)), "parent A cannot get parent B attendance");
  await expectFails(getDoc(doc(parentA, "notifications", NOTIF_B)), "parent A cannot get parent B notification");
  await expectFails(getDoc(doc(parentA, "parents", "parent-b")), "parent A cannot get parent B parents doc");
  await expectFails(
    getDocs(query(collection(parentA, "notifications"), where("guardianEmail", "==", "parent-b@example.com"))),
    "parent A cannot list parent B notifications"
  );
  await expectFails(
    getDocs(query(collection(parentA, "students"), where("guardianEmail", "==", "parent-b@example.com"))),
    "parent A cannot list parent B students"
  );
  await expectFails(
    getDocs(query(collection(parentA, "attendance"), where("guardianEmail", "==", "parent-b@example.com"))),
    "parent A cannot list parent B attendance"
  );
  await expectFails(getDocs(collection(parentA, "notifications")), "parent A cannot list all notifications");
  await expectFails(getDocs(collection(parentA, "students")), "parent A cannot list all students");
  await expectFails(getDocs(collection(parentA, "parents")), "parent A cannot list parents collection");

  // Parent B can read own records (symmetry check)
  await expectSucceeds(getDoc(doc(parentB, "notifications", NOTIF_B)), "parent B can get own notification");
  await expectFails(getDoc(doc(parentB, "notifications", NOTIF_A)), "parent B cannot get parent A notification");

  // --- Unverified-email parent token is denied everywhere a parent rule applies ---
  const unverifiedParent = testEnv.authenticatedContext("parent-a-unverified", {
    email: "parent-a@example.com",
    email_verified: false
  }).firestore();
  await expectFails(
    getDoc(doc(unverifiedParent, "students", STUDENT_A)),
    "unverified-email parent cannot get own child student"
  );
  await expectFails(
    getDoc(doc(unverifiedParent, "attendance", ATT_A)),
    "unverified-email parent cannot get own child attendance"
  );
  await expectFails(
    getDoc(doc(unverifiedParent, "notifications", NOTIF_A)),
    "unverified-email parent cannot get own child notification"
  );
  await expectFails(
    getDoc(doc(unverifiedParent, "parents", "parent-a-unverified")),
    "unverified-email parent cannot get own parents doc"
  );
  await expectFails(
    getDocs(query(collection(unverifiedParent, "notifications"), where("guardianEmail", "==", "parent-a@example.com"))),
    "unverified-email parent cannot list own notifications"
  );

  // --- Parents are read-only for attendance and notifications ---
  const parentAttendanceId = `${STUDENT_A}_time_in_${LOG_DAY + 5}`;
  await expectFails(
    setDoc(doc(parentA, "attendance", parentAttendanceId), {
      studentId: STUDENT_A,
      type: "time_in",
      logDay: LOG_DAY + 5,
      studentName: "Student Alpha",
      guardianEmail: "parent-a@example.com",
      scannedBy: "parent-a",
      createdAt: serverTimestamp()
    }),
    "parent cannot create attendance"
  );
  await expectFails(
    updateDoc(doc(parentA, "attendance", ATT_A), {
      studentName: "Forged Name"
    }),
    "parent cannot update attendance"
  );
  await expectFails(
    deleteDoc(doc(parentA, "attendance", ATT_A)),
    "parent cannot delete attendance"
  );

  const parentNotificationPayload = {
    attendanceId: ATT_A,
    studentId: STUDENT_A,
    logDay: LOG_DAY,
    type: "late",
    guardianEmail: "parent-a@example.com",
    channel: "email",
    channels: { email: "pending", push: "pending" },
    status: "sending",
    attempts: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  await expectFails(
    setDoc(doc(parentA, "notifications", `${STUDENT_A}_${LOG_DAY}_late`), parentNotificationPayload),
    "parent cannot create notifications"
  );
  await expectFails(
    updateDoc(doc(parentA, "notifications", NOTIF_A), {
      status: "failed",
      channels: { email: "failed", push: "pending" },
      lastError: "forged",
      updatedAt: serverTimestamp()
    }),
    "parent cannot update notifications"
  );
  await expectFails(
    deleteDoc(doc(parentA, "notifications", NOTIF_A)),
    "parent cannot delete notifications"
  );

  // --- Notification create: deterministic ID, duplicate rejected ---
  const freshAttendanceId = `${STUDENT_A}_time_out_${LOG_DAY}`;
  const freshNotificationId = `${STUDENT_A}_${LOG_DAY}_departure`;
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "attendance", freshAttendanceId), {
      studentId: STUDENT_A,
      type: "time_out",
      logDay: LOG_DAY,
      studentName: "Student Alpha",
      guardianEmail: "parent-a@example.com",
      scannedBy: "staff-1",
      createdAt: new Date()
    });
  });

  const validNewNotification = () => ({
    attendanceId: freshAttendanceId,
    studentId: STUDENT_A,
    logDay: LOG_DAY,
    type: "departure",
    guardianEmail: "parent-a@example.com",
    channel: "email",
    channels: { email: "pending", push: "pending" },
    status: "sending",
    attempts: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  // Non-deterministic doc ID is rejected
  await expectFails(
    setDoc(doc(staff, "notifications", "wrong-id"), validNewNotification()),
    "notification create with non-deterministic ID is rejected"
  );

  // Doc ID must be exactly {studentId}_{logDay}_{type}.
  // Legacy attendance-style ID ({studentId}_{type}_{logDay}) is rejected.
  await expectFails(
    setDoc(doc(staff, "notifications", `${STUDENT_A}_departure_${LOG_DAY}`), validNewNotification()),
    "notification ID with attendance-style ordering is rejected"
  );
  // Doc ID whose type segment disagrees with the payload is rejected.
  await expectFails(
    setDoc(doc(staff, "notifications", `${STUDENT_A}_${LOG_DAY}_late`), validNewNotification()),
    "notification ID whose type segment does not match the payload is rejected"
  );
  // Legacy doc ID == attendanceId is no longer a valid notification ID for creates.
  await expectFails(
    setDoc(doc(staff, "notifications", freshAttendanceId), validNewNotification()),
    "notification ID equal to the attendance document ID is rejected"
  );

  // First deterministic create succeeds
  await expectSucceeds(
    setDoc(doc(staff, "notifications", freshNotificationId), validNewNotification()),
    "staff can create notification with deterministic ID and matching attendance"
  );

  // Duplicate create at the same deterministic ID is rejected
  await expectFails(
    setDoc(doc(staff, "notifications", freshNotificationId), validNewNotification()),
    "duplicate deterministic notification ID create is rejected"
  );

  // Mismatched event type/attendance family is rejected
  const mismatchAttendanceId = `${STUDENT_A}_time_in_${LOG_DAY + 1}`;
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "attendance", mismatchAttendanceId), {
      studentId: STUDENT_A,
      type: "time_in",
      logDay: LOG_DAY + 1,
      studentName: "Student Alpha",
      guardianEmail: "parent-a@example.com",
      scannedBy: "staff-1",
      createdAt: new Date()
    });
  });
  await expectFails(
    setDoc(doc(staff, "notifications", `${STUDENT_A}_${LOG_DAY + 1}_departure`), {
      attendanceId: mismatchAttendanceId,
      studentId: STUDENT_A,
      logDay: LOG_DAY + 1,
      type: "departure",
      guardianEmail: "parent-a@example.com",
      channel: "email",
      channels: { email: "pending", push: "pending" },
      status: "sending",
      attempts: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "notification create rejects event type that does not match attendance type"
  );

  // Absent events are defined in the helper but not emitted from scans in Task A
  await expectFails(
    setDoc(doc(staff, "notifications", `${STUDENT_A}_${LOG_DAY + 1}_absent`), {
      attendanceId: mismatchAttendanceId,
      studentId: STUDENT_A,
      logDay: LOG_DAY + 1,
      type: "absent",
      guardianEmail: "parent-a@example.com",
      channel: "email",
      channels: { email: "pending", push: "pending" },
      status: "sending",
      attempts: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "absent notification create is rejected in Task A"
  );

  // --- Notification updates stay driven by legacy status fields ---
  // Initial status is sending; terminal sent update must set sentAt and mirror channels.email.
  await expectSucceeds(
    updateDoc(doc(staff, "notifications", freshNotificationId), {
      status: "sent",
      channels: { email: "sent", push: "pending" },
      sentAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "staff can mark sending notification sent with sentAt and channel mirror"
  );
  await expectFails(
    updateDoc(doc(staff, "notifications", freshNotificationId), {
      status: "failed",
      channels: { email: "failed", push: "pending" },
      lastError: "late failure",
      updatedAt: serverTimestamp()
    }),
    "terminal sent notification cannot be changed again"
  );
  await expectFails(
    updateDoc(doc(staff, "notifications", freshNotificationId), {
      status: "sending",
      attempts: 2,
      channels: { email: "retrying", push: "pending" },
      updatedAt: serverTimestamp()
    }),
    "channels mirror cannot loosen legacy transition rules"
  );

  // Linking/changing immutable fields is rejected
  await expectFails(
    updateDoc(doc(staff, "notifications", NOTIF_A), {
      guardianEmail: "parent-b@example.com",
      updatedAt: serverTimestamp()
    }),
    "notification update cannot change guardianEmail"
  );

  // Creating a new notification needs sending state; cannot create directly as sent
  await expectFails(
    setDoc(doc(staff, "notifications", `${STUDENT_B}_${LOG_DAY}_late`), {
      attendanceId: ATT_B,
      studentId: STUDENT_B,
      logDay: LOG_DAY,
      type: "late",
      guardianEmail: "parent-b@example.com",
      channel: "email",
      channels: { email: "sent", push: "pending" },
      status: "sent",
      attempts: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "notification create must start as sending/pending"
  );

  // --- Parents prefs rules ---
  // All-boolean prefs create succeeds for own uid
  await expectSucceeds(
    setDoc(doc(parentC, "parents", "parent-c"), {
      email: "parent-c@example.com",
      prefs: ALL_TRUE_PREFS,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "parent can create own parents doc with all-boolean prefs"
  );

  // Creating with non-boolean pref fails (fresh uid to avoid overwrite)
  const parentD = testEnv.authenticatedContext("parent-d", {
    email: "parent-d@example.com",
    email_verified: true
  }).firestore();
  await expectFails(
    setDoc(doc(parentD, "parents", "parent-d"), {
      email: "parent-d@example.com",
      prefs: { ...ALL_TRUE_PREFS, email: "yes" },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "parent create rejects non-boolean prefs.email"
  );
  await expectFails(
    setDoc(doc(parentD, "parents", "parent-d"), {
      email: "parent-d@example.com",
      prefs: { ...ALL_TRUE_PREFS, push: 1 },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "parent create rejects non-boolean prefs.push"
  );
  await expectFails(
    setDoc(doc(parentD, "parents", "parent-d"), {
      email: "parent-d@example.com",
      prefs: { email: true, push: true, arrival: true, departure: true, late: true, absent: true },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }),
    "parent create rejects prefs missing earlyDeparture"
  );

  // Reading a missing own parents doc must be allowed (null resource) so the
  // portal can detect first login and create it.
  await expectSucceeds(
    getDoc(doc(parentD, "parents", "parent-d")),
    "parent can read own missing parents doc"
  );

  // Updating own prefs with all booleans succeeds
  await expectSucceeds(
    updateDoc(doc(parentC, "parents", "parent-c"), {
      prefs: { ...ALL_TRUE_PREFS, arrival: false },
      updatedAt: serverTimestamp()
    }),
    "parent can update own prefs with all booleans"
  );

  // Updating own prefs with a non-boolean fails
  await expectFails(
    updateDoc(doc(parentC, "parents", "parent-c"), {
      prefs: { ...ALL_TRUE_PREFS, late: "no" },
      updatedAt: serverTimestamp()
    }),
    "parent update rejects non-boolean prefs.late"
  );

  // Parent cannot write another parent's doc or its own email field
  await expectFails(
    updateDoc(doc(parentC, "parents", "parent-b"), {
      prefs: ALL_TRUE_PREFS,
      updatedAt: serverTimestamp()
    }),
    "parent cannot update another parent's parents doc"
  );
  await expectFails(
    setDoc(doc(parentA, "parents", "parent-a"), {
      email: "parent-b@example.com",
      prefs: ALL_TRUE_PREFS,
      updatedAt: serverTimestamp()
    }),
    "parent cannot create/overwrite another email into own parents doc"
  );
  await expectFails(
    updateDoc(doc(parentC, "parents", "parent-c"), {
      email: "someone@example.com",
      updatedAt: serverTimestamp()
    }),
    "parent cannot change email on own parents doc"
  );
  await expectFails(
    deleteDoc(doc(parentC, "parents", "parent-c")),
    "parent cannot delete own parents doc"
  );

  // --- Parent device tokens (parents/{uid}/devices/{sha256(token)}) ---
  const DEVICE_A = "device-a-1";
  const devicePayload = {
    token: "fcm-token-for-parent-a-device",
    createdAt: serverTimestamp(),
    lastSeen: serverTimestamp(),
    userAgent: "Mozilla/5.0 Test"
  };

  // Parent A can manage their own device doc.
  await expectSucceeds(
    setDoc(doc(parentA, "parents", "parent-a", "devices", DEVICE_A), devicePayload),
    "parent can create own device doc"
  );
  await expectSucceeds(
    getDoc(doc(parentA, "parents", "parent-a", "devices", DEVICE_A)),
    "parent can read own device doc"
  );
  await expectSucceeds(
    getDocs(collection(parentA, "parents", "parent-a", "devices")),
    "parent can list own device docs"
  );
  await expectSucceeds(
    updateDoc(doc(parentA, "parents", "parent-a", "devices", DEVICE_A), {
      lastSeen: serverTimestamp()
    }),
    "parent can update lastSeen on own device doc"
  );

  // Another parent cannot read or write it.
  await expectFails(
    getDoc(doc(parentB, "parents", "parent-a", "devices", DEVICE_A)),
    "another parent cannot read device doc"
  );
  await expectFails(
    getDocs(collection(parentB, "parents", "parent-a", "devices")),
    "another parent cannot list device docs"
  );
  await expectFails(
    setDoc(doc(parentB, "parents", "parent-a", "devices", "device-b-write"), devicePayload),
    "another parent cannot create device doc"
  );
  await expectFails(
    updateDoc(doc(parentB, "parents", "parent-a", "devices", DEVICE_A), {
      lastSeen: serverTimestamp()
    }),
    "another parent cannot update device doc"
  );
  await expectFails(
    deleteDoc(doc(parentB, "parents", "parent-a", "devices", DEVICE_A)),
    "another parent cannot delete device doc"
  );

  // Staff cannot read or write it.
  await expectFails(
    getDoc(doc(staff, "parents", "parent-a", "devices", DEVICE_A)),
    "staff cannot read device doc"
  );
  await expectFails(
    getDocs(collection(staff, "parents", "parent-a", "devices")),
    "staff cannot list device docs"
  );
  await expectFails(
    setDoc(doc(staff, "parents", "parent-a", "devices", "staff-device"), devicePayload),
    "staff cannot create device doc"
  );
  await expectFails(
    updateDoc(doc(staff, "parents", "parent-a", "devices", DEVICE_A), {
      lastSeen: serverTimestamp()
    }),
    "staff cannot update device doc"
  );
  await expectFails(
    deleteDoc(doc(staff, "parents", "parent-a", "devices", DEVICE_A)),
    "staff cannot delete device doc"
  );

  // Parent A can delete their own device doc when disabling push.
  await expectSucceeds(
    deleteDoc(doc(parentA, "parents", "parent-a", "devices", DEVICE_A)),
    "parent can delete own device doc"
  );

  // Staff can read/list parents docs (needed by Apps Script worker)
  await expectSucceeds(getDoc(doc(staff, "parents", "parent-a")), "staff can get parent prefs doc");
  await expectSucceeds(
    getDocs(query(collection(staff, "parents"), where("email", "==", "parent-a@example.com"))),
    "staff can query parents by email"
  );
  await expectFails(
    setDoc(doc(parentA, "staff", "staff-1"), { role: "admin" }),
    "parent cannot create staff doc"
  );

  // --- School announcements (posts) rules ---
  const postCounts = {
    pushSent: 0,
    pushFailed: 0,
    emailSent: 0,
    emailFailed: 0,
    recipients: 0
  };
  const validPost = {
    title: "School closed",
    body: "Classes are suspended tomorrow due to heavy rain.",
    audience: { type: "all", grade: "", section: "" },
    sendEmail: false,
    createdBy: "staff-1",
    createdAt: serverTimestamp(),
    status: "sending",
    counts: postCounts,
    completedAt: null
  };

  // Admin staff can create a valid announcement in initial sending state.
  await expectSucceeds(
    setDoc(doc(staff, "posts", "post-1"), validPost),
    "admin staff can create valid post"
  );

  // Any verified-email parent and staff can read/list posts with the portal query.
  await expectSucceeds(
    getDoc(doc(parentA, "posts", "post-1")),
    "verified parent can get post"
  );
  await expectSucceeds(
    getDocs(query(collection(parentA, "posts"), orderBy("createdAt", "desc"), limit(30))),
    "verified parent can list posts ordered by createdAt desc limit 30"
  );
  await expectSucceeds(
    getDoc(doc(teacher, "posts", "post-1")),
    "staff can get post"
  );
  await expectSucceeds(
    getDocs(query(collection(teacher, "posts"), orderBy("createdAt", "desc"), limit(30))),
    "staff can list posts ordered by createdAt desc limit 30"
  );
  await expectFails(
    getDoc(doc(unverifiedReader, "posts", "post-1")),
    "unverified parent cannot read post"
  );

  // Parents and teachers cannot create; admin cannot create invalid posts.
  await expectFails(
    setDoc(doc(parentA, "posts", "post-parent"), { ...validPost, createdBy: "parent-a" }),
    "parent cannot create post"
  );
  await expectFails(
    setDoc(doc(teacher, "posts", "post-teacher"), { ...validPost, createdBy: "staff-2" }),
    "non-admin staff cannot create post"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-no-title"), { ...validPost, title: "" }),
    "post create rejects empty title"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-long-title"), { ...validPost, title: "x".repeat(101) }),
    "post create rejects title over 100 chars"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-long-body"), { ...validPost, body: "x".repeat(1001) }),
    "post create rejects body over 1000 chars"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-audience"), {
      ...validPost,
      audience: { type: "grade", grade: "", section: "" }
    }),
    "post create rejects grade audience without grade"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-audience-type"), {
      ...validPost,
      audience: { type: "class", grade: "Grade 7", section: "" }
    }),
    "post create rejects unknown audience type"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-email"), { ...validPost, sendEmail: "no" }),
    "post create rejects non-boolean sendEmail"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-created-by"), { ...validPost, createdBy: "staff-2" }),
    "post create rejects createdBy mismatch"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-status"), { ...validPost, status: "sent" }),
    "post create rejects non-sending initial status"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-extra-field"), {
      ...validPost,
      studentNames: ["Student Alpha"]
    }),
    "post create rejects unknown/personal-data field"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-bad-counts"), {
      ...validPost,
      counts: { ...postCounts, pushSent: -1 }
    }),
    "post create rejects negative counts"
  );
  await expectFails(
    setDoc(doc(staff, "posts", "post-done"), {
      ...validPost,
      completedAt: new Date()
    }),
    "post create rejects non-null completedAt"
  );

  // Posts are undeletable and unmodifiable by clients, including admin staff.
  await expectFails(
    updateDoc(doc(staff, "posts", "post-1"), { title: "Edited by client" }),
    "admin staff cannot update post"
  );
  await expectFails(
    updateDoc(doc(parentA, "posts", "post-1"), { title: "Edited by parent" }),
    "parent cannot update post"
  );
  await expectFails(
    deleteDoc(doc(staff, "posts", "post-1")),
    "admin staff cannot delete post"
  );
  await expectFails(
    deleteDoc(doc(parentA, "posts", "post-1")),
    "parent cannot delete post"
  );

  // --- Public student registration: unauthenticated, Gmail/Yahoo emails only ---
  const REG_ID_A = "33333333-3333-4333-8333-333333333331";
  const REG_ID_B = "33333333-3333-4333-8333-333333333332";
  const REG_ID_C = "33333333-3333-4333-8333-333333333333";
  const REG_ID_D = "33333333-3333-4333-8333-333333333334";
  const REG_ID_E = "33333333-3333-4333-8333-333333333335";
  const REG_ID_F = "33333333-3333-4333-8333-333333333336";
  const REG_ID_G = "33333333-3333-4333-8333-333333333337";
  const REG_ID_H = "33333333-3333-4333-8333-333333333338";
  const REG_ID_I = "33333333-3333-4333-8333-333333333339";
  const REG_ID_J = "33333333-3333-4333-8333-333333333340";
  const REG_ID_K = "33333333-3333-4333-8333-333333333341";
  const REG_ID_L = "33333333-3333-4333-8333-333333333342";

  const unauthenticated = testEnv.unauthenticatedContext().firestore();
  const signedInGuardian = testEnv.authenticatedContext("guardian-new", {
    email: "new.guardian@gmail.com",
    email_verified: true
  }).firestore();

  const registrationPayload = (id, guardianEmail, overrides = {}) => ({
    id,
    studentName: "New Student",
    guardianName: "New Guardian",
    guardianEmail,
    guardianPhone: "639171234567",
    gradeSection: "Grade 7 - A",
    lrn: "123456789012",
    approved: false,
    consent: true,
    createdAt: serverTimestamp(),
    consentVersion: "2026-12-v5",
    status: "active",
    ...overrides
  });

  await expectSucceeds(
    setDoc(doc(unauthenticated, "students", REG_ID_A), registrationPayload(REG_ID_A, "new.guardian@gmail.com")),
    "unauthenticated visitor can register with a Gmail guardian email"
  );
  await expectSucceeds(
    setDoc(doc(unauthenticated, "students", REG_ID_B), registrationPayload(REG_ID_B, "new.guardian@yahoo.com")),
    "unauthenticated visitor can register with a Yahoo guardian email"
  );
  await expectSucceeds(
    setDoc(doc(unauthenticated, "students", REG_ID_C), registrationPayload(REG_ID_C, "new.guardian@yahoo.com.ph")),
    "unauthenticated visitor can register with a Yahoo Philippines guardian email"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_D), registrationPayload(REG_ID_D, "new.guardian@example.com")),
    "unauthenticated visitor cannot register with an example.com guardian email"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_E), registrationPayload(REG_ID_E, "new.guardian@hotmail.com")),
    "unauthenticated visitor cannot register with a hotmail.com guardian email"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_F), registrationPayload(REG_ID_F, "new.guardian@gmail.com.evil")),
    "guardianEmail must end exactly with an accepted domain (gmail.com.evil rejected)"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_G), registrationPayload(REG_ID_G, "New.Guardian@Gmail.com")),
    "guardianEmail must still be stored lowercase"
  );
  await expectFails(
    setDoc(doc(signedInGuardian, "students", REG_ID_H), registrationPayload(REG_ID_H, "new.guardian@gmail.com")),
    "signed-in guardian cannot use the public create rule"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_I), registrationPayload(REG_ID_I, "new.guardian@gmail.com", { approved: true })),
    "public registration still cannot bypass approved == false"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_J), registrationPayload(REG_ID_J, "new.guardian@gmail.com", { lrn: "12345" })),
    "public registration still cannot bypass LRN validation"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_K), registrationPayload(REG_ID_K, "new.guardian@yahoo.com.ph.evil")),
    "guardianEmail must end exactly with an accepted domain (yahoo.com.ph.evil rejected)"
  );
  await expectFails(
    setDoc(doc(unauthenticated, "students", REG_ID_L), registrationPayload(REG_ID_L, "new.guardian@yahoo.com.ph", { consent: false })),
    "public registration still requires consent == true"
  );
} finally {
  await testEnv.cleanup();
}

console.log(`\nRules emulator test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
