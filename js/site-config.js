/**
 * Site configuration — shared across all pages.
 * Change SCHOOL_NAME here to update the header on every page.
 * TODO-SCHOOL-CONFIRM: The school or Data Protection Officer (DPO) must confirm these values.
 */

export const SCHOOL_NAME = "General Santos City National High School";
export const SCHOOL_TAGLINE = "Daily attendance · Calumpang";
// Runtime school name resolved from settings/school.schoolName, falling back
// to SCHOOL_NAME. Public pre-auth pages keep the static fallback because
// settings/school requires an authenticated read.
let activeSchoolName = SCHOOL_NAME;
let previousSchoolName = SCHOOL_NAME;
export const SCHOOL_ADDRESS = "[SCHOOL ADDRESS]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const SCHOOL_PHONE = "[SCHOOL PHONE]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const SENDER_EMAIL = "your-school-gmail@gmail.com";
export const DPO_NAME = "[DPO NAME]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const DPO_EMAIL = "[dpo@school.domain]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const BREACH_CONTACT = "[BREACH CONTACT]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const RETENTION_NOTE = "[RETENTION NOTE]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm. How long personal data is kept (e.g., "3 years" or "Until student graduates")
export const PRIVACY_VERSION = "2026-12-v5"; // YYYY-MM-vX

// Firebase Cloud Messaging Web Push certificate public key (VAPID).
// Get it from Firebase Console: Project settings -> Cloud Messaging ->
// Web configuration -> Web Push certificates. The value below is a placeholder;
// push stays disabled with a clear message until a real key is pasted here.
export const FCM_VAPID_KEY = "BOkpJ3LbrORx-cvQ7F6ZdTTGrO8Du137P9FUW5wNn-2Rbc9f8lv6LF0Ppekm0F9bh1ryDeJfNl1yIuysmvd-9uQ";

/**
 * True when FCM_VAPID_KEY contains a real key rather than an empty or
 * angle-bracket placeholder value.
 * @param {string} [key]
 * @returns {boolean}
 */
export function isFcmVapidKeyConfigured(key = FCM_VAPID_KEY) {
  if (typeof key !== "string") return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (/^<.*>$/.test(trimmed)) return false;
  if (/PASTE/i.test(trimmed)) return false;
  return true;
}
export const PRIVACY_NOTICE = [
  "We, " + SCHOOL_NAME + ", are the personal data controller of the services provided through this QR attendance system (the “Service”). Our office is located at " + SCHOOL_ADDRESS + ".",
  "",
  "What we collect:",
  "- Student name, grade and section",
  "- LRN (Learner Reference Number) — a 12-digit national ID assigned by the Department of Education",
  "- Guardian name, email, and phone number",
  "- Guardian email address (Gmail or Yahoo only) and parent portal authentication handled by Google Firebase Authentication",
  "- Attendance logs (time‑in/out events)",
  "- Email notification records",
  "- Account emails (such as parent portal email sign-in link messages)",
  "- QR UUID (random identifier, no personal data)",
  "",
  "Why we collect it:",
  "- To monitor student attendance and notify guardians via email.",
  "- To uniquely identify students across the Philippine basic education system using the LRN.",
  "- To send attendance emails, secure the parent portal with one-time email links, and let the guardian sign in and manage notification preferences.",
  "",
  "Who can see it:",
  "- Authorized staff (admin and teacher roles) for attendance management.",
  "- The guardian of the student who signs in to the parent portal with an email sign-in link sent to the guardian email on file. Authentication is handled by Google Firebase Authentication; school staff cannot see sign-in links. No guardian passwords are collected, chosen, or stored.",
  "",
  "Where it is stored:",
  "- Google Firebase and Google services.",
  "",
  "How long we keep it:",
  RETENTION_NOTE,
  "",
  "How to correct or delete your data / withdraw consent:",
  "- Contact the Data Protection Officer (DPO) at " + DPO_NAME + " (" + DPO_EMAIL + ") to request correction, deletion, or withdrawal of consent.",
  "",
  "How to complain:",
  "- File a complaint with the National Privacy Commission (NPC) at https://npc.gov.ph.",
  "",
  "Email notifications:",
  "- Attendance emails are sent through Gmail from " + SENDER_EMAIL + ".",
  "- Account emails such as parent portal sign-in links are sent through Google Firebase Authentication."
];

/**
 * Logo configuration
 */
export const LOGO_URL = "img/school-logo.png"; // TODO-SCHOOL-CONFIRM: school must provide logo file
export const QR_CENTER_LOGO = true; // Set to false to restore plain QR without center logo

/**
 * Grade options for the registration grade select dropdown.
 * Each string must be 40 characters or fewer.
 * The section is entered separately via a text input.
 * TODO-SCHOOL-CONFIRM: School must confirm actual grade names.
 */
export const GRADE_SECTIONS = [
  "Grade 7",
  "Grade 8",
  "Grade 9",
  "Grade 10",
  "Grade 11",
  "Grade 12"
];

/**
 * Logo mark as inline SVG string (mint on dark, currentColor).
 * Used in site header and as favicon data URI.
 */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="17" y="3" width="8" height="8" rx="1"/><rect x="3" y="17" width="8" height="8" rx="1"/><path d="M17 17h3v3h-3zM22 22h3M22 17v2"/></svg>`;

/**
 * Mint-accented logo SVG as data URI for favicon.
 */
export const LOGO_FAVICON = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="%237FD6BE" stroke-width="2"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="17" y="3" width="8" height="8" rx="1"/><rect x="3" y="17" width="8" height="8" rx="1"/><path d="M17 17h3v3h-3zM22 22h3M22 17v2"/></svg>`
);

/**
 * Current resolved school name (settings/school.schoolName or fallback).
 * @returns {string}
 */
export function getActiveSchoolName() {
  return activeSchoolName;
}

/**
 * Update the active school name from settings/school data and re-apply it.
 * @param {Object|null|undefined} settings
 */
export function setSchoolNameFromSettings(settings) {
  const candidate = settings && typeof settings.schoolName === "string"
    ? settings.schoolName.trim()
    : "";
  previousSchoolName = activeSchoolName;
  activeSchoolName = candidate || SCHOOL_NAME;
  if (typeof document !== "undefined") {
    applySiteConfig();
  }
}

/**
 * Apply site config: school name, tagline, favicon, and sender email cues.
 */
export function applySiteConfig() {
  // Update all school-name elements safely with textContent
  document.querySelectorAll(".school-name").forEach((el) => {
    el.textContent = activeSchoolName;
  });

  document.querySelectorAll("#id-school-name").forEach((el) => {
    el.textContent = activeSchoolName;
  });

  if (typeof document.title === "string" && previousSchoolName && previousSchoolName !== activeSchoolName) {
    document.title = document.title.split(previousSchoolName).join(activeSchoolName);
  }

  document.querySelectorAll(".school-tagline").forEach((el) => {
    el.textContent = SCHOOL_TAGLINE;
  });

  document.querySelectorAll(".sender-email").forEach((el) => {
    el.textContent = SENDER_EMAIL;
  });

  // Use the school logo as the favicon.
  let favicon = document.querySelector('link[rel="icon"]');
  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    document.head.appendChild(favicon);
  }
  favicon.type = "image/png";
  favicon.href = LOGO_URL;
}

/**
 * Mask an email for display (e.g., m•••@gmail.com)
 * @param {string} email
 * @returns {string}
 */
export function maskEmail(email) {
  if (!email) return "";
  const [local, domain] = email.split("@");
  if (!domain) return email;
  const maskedLocal = local.charAt(0) + "•••";
  return maskedLocal + "@" + domain;
}

/**
 * Mask a Philippine mobile number for display (e.g., 0917 ••• 0142)
 * Expects format 639XXXXXXXXX or 09XXXXXXXXX
 * @param {string} phone
 * @returns {string}
 */
export function maskPhone(phone) {
  if (!phone) return "";
  let normalized = phone.trim().replace(/[\s()-]/g, "");
  // Convert 639... to 09...
  if (normalized.startsWith("639")) {
    normalized = "0" + normalized.slice(1);
  }
  if (!/^09\d{9}$/.test(normalized)) return phone;
  return `${normalized.slice(0, 4)} ••• ${normalized.slice(-4)}`;
}

/**
 * Format a Philippine mobile number to 639XXXXXXXXX for storage.
 * Accepts 9XXXXXXXXX (the 10 digits after the fixed +63 prefix),
 * 09XXXXXXXXX, +639XXXXXXXXX, or 639XXXXXXXXX.
 * @param {string} phone
 * @returns {{value: string, error: string}}
 */
export function normalizePhoneForStorage(phone) {
  const compact = phone.trim().replace(/[\s()-]/g, "");
  if (compact === "") {
    return { value: "", error: "Guardian mobile number is required." };
  }
  // Registration UI shows a fixed "+63" box, so the input is 10 digits.
  if (/^9\d{9}$/.test(compact)) {
    return { value: `63${compact}`, error: "" };
  }
  if (/^09\d{9}$/.test(compact)) {
    return { value: `63${compact.slice(1)}`, error: "" };
  }
  if (/^\+639\d{9}$/.test(compact)) {
    return { value: compact.slice(1), error: "" };
  }
  if (/^639\d{9}$/.test(compact)) {
    return { value: compact, error: "" };
  }
  return {
    value: "",
    error: "Enter a valid Philippine mobile number, such as 09000000000 or +639000000000."
  };
}

// Auto-run when DOM is ready
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applySiteConfig);
  } else {
    applySiteConfig();
  }
}