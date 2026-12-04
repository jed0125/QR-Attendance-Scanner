/**
 * Site configuration — shared across all pages.
 * Change SCHOOL_NAME here to update the header on every page.
 * TODO-SCHOOL-CONFIRM: The school or Data Protection Officer (DPO) must confirm these values.
 */

export const SCHOOL_NAME = "General Santos City National High School";
export const SCHOOL_ADDRESS = "[SCHOOL ADDRESS]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const SENDER_EMAIL = "your-school-gmail@gmail.com";
export const DPO_NAME = "[DPO NAME]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const DPO_EMAIL = "[dpo@school.domain]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const BREACH_CONTACT = "[BREACH CONTACT]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm
export const RETENTION_NOTE = "[RETENTION NOTE]"; // TODO-SCHOOL-CONFIRM: school or DPO must confirm. How long personal data is kept (e.g., "3 years" or "Until student graduates")
export const PRIVACY_VERSION = "2026-12-v2"; // YYYY-MM-vX
export const PRIVACY_NOTICE = [
  "We, " + SCHOOL_NAME + ", are the personal data controller of the services provided through this QR attendance system (the “Service”). Our office is located at " + SCHOOL_ADDRESS + ".",
  "",
  "What we collect:",
  "- Student name, grade and section",
  "- LRN (Learner Reference Number) — a 12-digit national ID assigned by the Department of Education",
  "- Guardian name, email, and phone number",
  "- Attendance logs (time‑in/out events)",
  "- Email notification records",
  "- QR UUID (random identifier, no personal data)",
  "",
  "Why we collect it:",
  "- To monitor student attendance and notify guardians via email.",
  "- To uniquely identify students across the Philippine basic education system using the LRN.",
  "",
  "Who can see it:",
  "- Authorized staff (admin and teacher roles) for attendance management.",
  "- The guardian of the student (verified by guardianEmail).",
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
  "- Emails are sent through Gmail from " + SENDER_EMAIL + "."
];

/**
 * Logo mark as inline SVG string (mint on dark, currentColor).
 * Used in site header and as favicon data URI.
 */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="17" y="3" width="8" height="8" rx="1"/><rect x="3" y="17" width="8" height="8" rx="1"/><path d="M17 17h3v3h-3zM22 22h3M22 17v2"/>`;

/**
 * Mint-accented logo SVG as data URI for favicon.
 */
export const LOGO_FAVICON = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="%237FD6BE" stroke-width="2"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="17" y="3" width="8" height="8" rx="1"/><rect x="3" y="17" width="8" height="8" rx="1"/><path d="M17 17h3v3h-3zM22 22h3M22 17v2"/></svg>`
);

/**
 * Apply site config: school name, favicon, and sender email cues.
 */
export function applySiteConfig() {
  // Update all school-name elements safely with textContent
  document.querySelectorAll(".school-name").forEach((el) => {
    el.textContent = SCHOOL_NAME;
  });

  document.querySelectorAll(".sender-email").forEach((el) => {
    el.textContent = SENDER_EMAIL;
  });

  // Set or update favicon to inline-SVG data URI
  let favicon = document.querySelector('link[rel="icon"]');
  if (!favicon) {
    favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.type = "image/svg+xml";
    document.head.appendChild(favicon);
  }
  favicon.href = LOGO_FAVICON;
}

// Auto-run when DOM is ready
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applySiteConfig);
  } else {
    applySiteConfig();
  }
}