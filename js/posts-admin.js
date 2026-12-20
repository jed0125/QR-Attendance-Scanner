/**
 * Staff announcements page (admin only).
 * Creates posts docs and asks the Apps Script service to deliver them.
 * No student names or personal data are written into posts.
 */

import { getAuth } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  doc,
  setDoc,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { app, APPS_SCRIPT_URL } from "./firebase-config.js";
import {
  initAuthGuard,
  hidePageContent,
  showPageContent
} from "./auth-guard.js";
import { initStaffNav } from "./nav.js";
import { GRADE_SECTIONS } from "./site-config.js";

const auth = getAuth(app);
const db = getFirestore(app);

const mainContent = document.querySelector("#main-content");
const pageFooter = document.querySelector("#page-footer");
const statusMessage = document.querySelector("#status-message");
const adminOnlyMessage = document.querySelector("#admin-only-message");
const postsSection = document.querySelector("#posts-section");
const composeForm = document.querySelector("#compose-form");
const postTitle = document.querySelector("#post-title");
const postBody = document.querySelector("#post-body");
const titleCounter = document.querySelector("#title-counter");
const bodyCounter = document.querySelector("#body-counter");
const titleError = document.querySelector("#title-error");
const bodyError = document.querySelector("#body-error");
const audienceType = document.querySelector("#audience-type");
const audienceGrade = document.querySelector("#audience-grade");
const audienceGradeField = document.querySelector("#audience-grade-field");
const audienceSection = document.querySelector("#audience-section");
const audienceSectionField = document.querySelector("#audience-section-field");
const audienceError = document.querySelector("#audience-error");
const recipientSummary = document.querySelector("#recipient-summary");
const sendEmailInput = document.querySelector("#send-email");
const formMessage = document.querySelector("#form-message");
const sendPostButton = document.querySelector("#send-post-button");
const postsList = document.querySelector("#posts-list");
const postsEmpty = document.querySelector("#posts-empty");
const confirmDialog = document.querySelector("#confirm-dialog");
const confirmAudience = document.querySelector("#confirm-audience");
const confirmRecipients = document.querySelector("#confirm-recipients");
const confirmEmail = document.querySelector("#confirm-email");
const confirmOk = document.querySelector("#confirm-ok");
const confirmCancel = document.querySelector("#confirm-cancel");
const confirmClose = document.querySelector("#confirm-close");

const RESUME_AFTER_MS = 3 * 60 * 1000;
const DELIVERY_REQUEST_TIMEOUT_MS = 250000;

let staff = null;
let students = [];
let lastPosts = [];
let postsUnsubscribe = null;
let resumeTimer = null;
let submitting = false;
const resumingIds = new Set();

function timestampMillis(timestamp) {
  if (!timestamp) return 0;
  if (typeof timestamp === "number") return timestamp;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp.toMillis === "function") return timestamp.toMillis();
  if (typeof timestamp.seconds === "number") {
    return timestamp.seconds * 1000 +
      (timestamp.nanoseconds ? Math.floor(timestamp.nanoseconds / 1000000) : 0);
  }
  return 0;
}

function parseGradeSection(gradeSection) {
  const raw = String(gradeSection || "").trim();
  if (!raw) return { grade: "", section: "" };
  const parts = raw.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    return {
      grade: parts[0].trim(),
      section: parts.slice(1).join(" - ").trim()
    };
  }
  return { grade: raw, section: "" };
}

function normalizeValue(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function studentMatchesAudience(student, audience) {
  if (!audience) return false;
  if (audience.type === "all") return true;
  const raw = student && typeof student.gradeSection === "string" ? student.gradeSection : "";
  const parsed = parseGradeSection(raw);
  const studentGrade = normalizeValue(parsed.grade);
  const studentSection = normalizeValue(parsed.section);
  const full = normalizeValue(raw);
  const wantGrade = normalizeValue(audience.grade);
  const wantSection = normalizeValue(audience.section);

  if (audience.type === "grade") {
    return !!wantGrade && (studentGrade === wantGrade || full === wantGrade);
  }
  if (audience.type === "section") {
    if (wantGrade && wantSection) {
      return studentGrade === wantGrade && studentSection === wantSection;
    }
    if (wantSection) {
      return studentSection === wantSection || full === wantSection;
    }
    return !!wantGrade && studentGrade === wantGrade;
  }
  return false;
}

function selectedAudience() {
  const type = audienceType.value;
  if (type === "all") {
    return { type: "all", grade: "", section: "" };
  }
  if (type === "grade") {
    return { type: "grade", grade: audienceGrade.value, section: "" };
  }
  return {
    type: "section",
    grade: audienceGrade.value,
    section: audienceSection.value.trim()
  };
}

function audienceLabel(audience) {
  if (!audience || audience.type === "all") return "All approved students";
  if (audience.type === "grade") return audience.grade || "Grade";
  if (audience.type === "section") {
    return [audience.grade, audience.section].filter(Boolean).join(" - ") || "Section";
  }
  return "—";
}

function formatAudienceLabel(audience) {
  if (!audience || audience.type === "all") return "All approved students";
  if (audience.type === "grade") return `Grade: ${audience.grade || "—"}`;
  if (audience.type === "section") {
    return `Section: ${audience.grade || "—"} - ${audience.section || "—"}`;
  }
  return "—";
}

function computeRecipients(audience) {
  if (audience.type === "section" && !audience.section) {
    return { students: 0, families: 0 };
  }
  const families = new Set();
  let studentCount = 0;
  for (const student of students) {
    if (student.approved !== true) continue;
    if (student.status === "withdrawn") continue;
    if (!studentMatchesAudience(student, audience)) continue;
    studentCount++;
    const email = String(student.guardianEmail || "").trim().toLowerCase();
    if (email) families.add(email);
  }
  return { students: studentCount, families: families.size };
}

function updateCounter(input, counter, max) {
  if (!input || !counter) return;
  counter.textContent = `${input.value.length} / ${max}`;
}

function updateAudienceFields() {
  const type = audienceType.value;
  audienceGradeField.hidden = type === "all";
  audienceSectionField.hidden = type !== "section";
  updateRecipientSummary();
}

function updateRecipientSummary() {
  const audience = selectedAudience();
  const stats = computeRecipients(audience);
  recipientSummary.textContent =
    `Audience: ${audienceLabel(audience)} · Recipients: ${stats.families} ` +
    `${stats.families === 1 ? "family" : "families"} · ${stats.students} ` +
    `${stats.students === 1 ? "student" : "students"}`;
}

function clearFormMessages() {
  titleError.textContent = "";
  bodyError.textContent = "";
  audienceError.textContent = "";
  formMessage.textContent = "";
}

function validateForm() {
  clearFormMessages();
  const title = postTitle.value.trim();
  const body = postBody.value.trim();
  const audience = selectedAudience();
  let valid = true;

  if (!title) {
    titleError.textContent = "Title is required.";
    valid = false;
  } else if (title.length > 100) {
    titleError.textContent = "Title must be 100 characters or fewer.";
    valid = false;
  }
  if (!body) {
    bodyError.textContent = "Message is required.";
    valid = false;
  } else if (body.length > 1000) {
    bodyError.textContent = "Message must be 1000 characters or fewer.";
    valid = false;
  }
  if (audience.type === "grade" && !audience.grade) {
    audienceError.textContent = "Choose a grade.";
    valid = false;
  }
  if (audience.type === "section" && (!audience.grade || !audience.section)) {
    audienceError.textContent = "Choose a grade and enter a section.";
    valid = false;
  }
  return { valid, title, body, audience, sendEmail: sendEmailInput.checked === true };
}

function confirmSend(info) {
  return new Promise((resolve) => {
    confirmAudience.textContent = `Audience: ${audienceLabel(info.audience)}`;
    confirmRecipients.textContent =
      `Recipients: ${info.stats.families} ${info.stats.families === 1 ? "family" : "families"}` +
      ` · ${info.stats.students} ${info.stats.students === 1 ? "student" : "students"}`;
    confirmEmail.textContent = `Also send email: ${info.sendEmail ? "Yes" : "No"}`;

    const ok = () => { cleanup(); resolve(true); };
    const no = () => { cleanup(); resolve(false); };
    const cleanup = () => {
      confirmOk.removeEventListener("click", ok);
      confirmCancel.removeEventListener("click", no);
      confirmClose.removeEventListener("click", no);
      confirmDialog.removeEventListener("cancel", no);
      if (confirmDialog.open) confirmDialog.close();
    };
    confirmOk.addEventListener("click", ok);
    confirmCancel.addEventListener("click", no);
    confirmClose.addEventListener("click", no);
    confirmDialog.addEventListener("cancel", no);
    if (typeof confirmDialog.showModal === "function") {
      confirmDialog.showModal();
    } else {
      cleanup();
      resolve(window.confirm(`${confirmAudience.textContent}\n${confirmRecipients.textContent}`));
    }
  });
}

async function requestDeliverPost(postId) {
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in");
  const idToken = await user.getIdToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DELIVERY_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "deliverPost", idToken, postId }),
      redirect: "follow",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Delivery service HTTP error: ${response.status}`);
    }
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Invalid response from delivery service");
    }
  } finally {
    clearTimeout(timer);
  }
}

async function createAndDeliver(data) {
  submitting = true;
  sendPostButton.disabled = true;
  formMessage.style.color = "";
  formMessage.textContent = "Saving announcement…";
  let createdId = null;
  try {
    const stats = computeRecipients(data.audience);
    const postRef = doc(collection(db, "posts"));
    await setDoc(postRef, {
      title: data.title,
      body: data.body,
      audience: data.audience,
      sendEmail: data.sendEmail,
      createdBy: staff.uid,
      createdAt: serverTimestamp(),
      status: "sending",
      counts: {
        pushSent: 0,
        pushFailed: 0,
        emailSent: 0,
        emailFailed: 0,
        recipients: stats.families
      },
      completedAt: null
    });
    createdId = postRef.id;

    composeForm.reset();
    updateCounter(postTitle, titleCounter, 100);
    updateCounter(postBody, bodyCounter, 1000);
    updateAudienceFields();
    formMessage.textContent = "Announcement saved. Starting delivery…";

    const result = await requestDeliverPost(createdId);
    if (result && result.ok && result.status === "sending") {
      formMessage.textContent =
        "Announcement is still sending in batches. Use Resume sending after 3 minutes if needed.";
    } else if (result && result.ok) {
      formMessage.textContent = "Announcement delivery finished.";
    } else {
      formMessage.style.color = "var(--ds-danger)";
      formMessage.textContent =
        `Announcement saved, but delivery reported: ${(result && result.error) || "unknown error"}.`;
    }
  } catch (error) {
    console.error("Announcement creation/delivery failed:", error);
    formMessage.style.color = "var(--ds-danger)";
    formMessage.textContent = createdId
      ? "Announcement saved, but the delivery request failed. Use Resume sending after 3 minutes."
      : "Announcement could not be created. Please try again.";
  } finally {
    submitting = false;
    sendPostButton.disabled = false;
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  if (submitting) return;
  const data = validateForm();
  if (!data.valid) return;
  const stats = computeRecipients(data.audience);
  const confirmed = await confirmSend({ ...data, stats });
  if (!confirmed) return;
  await createAndDeliver(data);
}

function formatPostDate(timestamp) {
  const millis = timestampMillis(timestamp);
  if (!millis) return "—";
  return new Date(millis).toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

function statusLabel(status) {
  if (status === "sending") return "Sending";
  if (status === "sent") return "Sent";
  if (status === "failed") return "Failed";
  return status || "—";
}

function renderPosts(posts) {
  lastPosts = posts || [];
  postsList.replaceChildren();
  if (!lastPosts.length) {
    postsEmpty.hidden = false;
    return;
  }
  postsEmpty.hidden = true;

  for (const post of lastPosts) {
    const row = document.createElement("article");
    row.className = "card posts-list-item";

    const header = document.createElement("div");
    header.className = "posts-list-item__head";
    const title = document.createElement("h3");
    title.className = "posts-list-item__title";
    title.textContent = post.title || "School announcement";
    header.appendChild(title);

    const badge = document.createElement("span");
    badge.className = `email-status-badge posts-status-badge posts-status-badge--${post.status || "sending"}`;
    badge.textContent = statusLabel(post.status);
    header.appendChild(badge);
    row.appendChild(header);

    const meta = document.createElement("p");
    meta.className = "posts-list-item__meta";
    meta.textContent = `${formatAudienceLabel(post.audience)} · ${formatPostDate(post.createdAt)}`;
    row.appendChild(meta);

    const preview = document.createElement("p");
    preview.className = "posts-list-item__body";
    preview.textContent = post.body || "";
    row.appendChild(preview);

    const counts = post.counts || {};
    const countsText = document.createElement("p");
    countsText.className = "posts-list-item__counts";
    countsText.textContent =
      `Push: ${counts.pushSent || 0} sent, ${counts.pushFailed || 0} failed · ` +
      `Email: ${counts.emailSent || 0} sent, ${counts.emailFailed || 0} failed · ` +
      `${counts.recipients || 0} families`;
    row.appendChild(countsText);

    const lastProgress = timestampMillis(post.updatedAt) || timestampMillis(post.createdAt);
    const canResume = post.status === "sending" &&
      lastProgress > 0 &&
      (Date.now() - lastProgress) > RESUME_AFTER_MS;
    if (canResume) {
      const resumeButton = document.createElement("button");
      resumeButton.type = "button";
      resumeButton.className = "btn btn-secondary btn-sm posts-resume-button";
      resumeButton.textContent = resumingIds.has(post.id) ? "Resuming…" : "Resume sending";
      resumeButton.disabled = resumingIds.has(post.id);
      resumeButton.addEventListener("click", async () => {
        if (resumingIds.has(post.id)) return;
        resumingIds.add(post.id);
        renderPosts(lastPosts);
        statusMessage.style.color = "";
        statusMessage.textContent = "Resuming announcement delivery…";
        try {
          const result = await requestDeliverPost(post.id);
          if (result && result.ok) {
            statusMessage.textContent = result.status === "sending"
              ? "Delivery is still sending in batches."
              : "Announcement delivery updated.";
          } else {
            statusMessage.style.color = "var(--ds-danger)";
            statusMessage.textContent =
              `Could not resume delivery: ${(result && result.error) || "unknown error"}.`;
          }
        } catch (error) {
          console.error("Resume announcement delivery failed:", error);
          statusMessage.style.color = "var(--ds-danger)";
          statusMessage.textContent = "Could not resume delivery right now.";
        } finally {
          resumingIds.delete(post.id);
          renderPosts(lastPosts);
        }
      });
      row.appendChild(resumeButton);
    }

    postsList.appendChild(row);
  }
}

async function loadStudents() {
  try {
    const studentsQuery = query(
      collection(db, "students"),
      where("approved", "==", true)
    );
    const snapshot = await getDocs(studentsQuery);
    students = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
  } catch (error) {
    console.error("Unable to load students for recipient counts:", error);
    students = [];
    statusMessage.style.color = "var(--ds-danger)";
    statusMessage.textContent = "Unable to load students for recipient counts.";
  }
  updateRecipientSummary();
}

function subscribePosts() {
  if (postsUnsubscribe) postsUnsubscribe();
  const postsQuery = query(
    collection(db, "posts"),
    orderBy("createdAt", "desc"),
    limit(50)
  );
  postsUnsubscribe = onSnapshot(postsQuery, (snapshot) => {
    const items = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
    renderPosts(items);
  }, (error) => {
    console.error("Announcements list listener error:", error);
    postsEmpty.textContent = "Unable to load announcements right now.";
    postsEmpty.hidden = false;
  });
}

function populateGrades() {
  audienceGrade.replaceChildren();
  for (const grade of GRADE_SECTIONS) {
    const option = document.createElement("option");
    option.value = grade;
    option.textContent = grade;
    audienceGrade.appendChild(option);
  }
}

function bindForm() {
  postTitle.addEventListener("input", () => updateCounter(postTitle, titleCounter, 100));
  postBody.addEventListener("input", () => updateCounter(postBody, bodyCounter, 1000));
  audienceType.addEventListener("change", updateAudienceFields);
  audienceGrade.addEventListener("change", updateRecipientSummary);
  audienceSection.addEventListener("input", updateRecipientSummary);
  composeForm.addEventListener("submit", handleSubmit);
}

hidePageContent();

initAuthGuard().then(async (current) => {
  if (!current) {
    window.location.href = "login.html";
    return;
  }
  staff = current;
  initStaffNav("posts.html");
  showPageContent();
  mainContent.hidden = false;
  pageFooter.hidden = false;

  if (staff.role !== "admin") {
    adminOnlyMessage.hidden = false;
    postsSection.hidden = true;
    return;
  }

  adminOnlyMessage.hidden = true;
  postsSection.hidden = false;
  populateGrades();
  bindForm();
  updateCounter(postTitle, titleCounter, 100);
  updateCounter(postBody, bodyCounter, 1000);
  updateAudienceFields();
  await loadStudents();
  subscribePosts();
  resumeTimer = setInterval(() => {
    if (lastPosts.length) renderPosts(lastPosts);
  }, 30000);
});

window.addEventListener("pagehide", () => {
  if (postsUnsubscribe) {
    postsUnsubscribe();
    postsUnsubscribe = null;
  }
  if (resumeTimer) {
    clearInterval(resumeTimer);
    resumeTimer = null;
  }
});
