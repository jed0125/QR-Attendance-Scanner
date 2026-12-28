/**
 * Shared guardian-email validation and typo suggestions.
 * Kept dependency-free so both browser modules and Node tests can import it.
 */

export const ALLOWED_GUARDIAN_DOMAINS = ["gmail.com", "yahoo.com", "yahoo.com.ph"];
export const GUARDIAN_EMAIL_DOMAIN_ERROR = "Please use a Gmail or Yahoo email address.";

// Common domain misspellings that are valid-looking but almost always typos.
const DOMAIN_TYPOS = {
  "gmial.com": "gmail.com",
  "gmial.co": "gmail.com",
  "gmil.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.comm": "gmail.com",
  "gmailcom": "gmail.com",
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yhoo.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "yahoo.cm": "yahoo.com",
  "yahoocom": "yahoo.com",
  "yahoo.com.p": "yahoo.com.ph",
  "yahoo.co.ph": "yahoo.com.ph",
  "yahoo.com.phh": "yahoo.com.ph"
};

/**
 * Trim and lowercase an email address for storage and comparison.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * Strict, practical email check for guardian addresses.
 * Rejects empty/malformed local parts, missing or broken domain labels,
 * consecutive dots, spaces, and addresses that are too long.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > 253) return false;
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) return false;

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (!local || local.length > 64 || !domain) return false;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;

  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return false;
  }

  const tld = labels[labels.length - 1];
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)) return false;
  return true;
}

/**
 * True when the email is well-formed and uses an accepted guardian domain.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAllowedGuardianEmail(value) {
  const email = normalizeEmail(value);
  if (!isValidEmail(email)) return false;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return ALLOWED_GUARDIAN_DOMAINS.includes(domain);
}

/**
 * Validate a guardian email for registration and parent login.
 * @param {unknown} value
 * @param {string} [requiredMessage]
 * @returns {string} Empty string when valid; otherwise the message to show.
 */
export function validateGuardianEmail(value, requiredMessage = "Guardian email is required.") {
  const email = normalizeEmail(value);
  if (!email) return requiredMessage;
  if (!isValidEmail(email)) return "Enter a valid email address, like name@gmail.com.";
  if (!isAllowedGuardianEmail(email)) return GUARDIAN_EMAIL_DOMAIN_ERROR;
  return "";
}

/**
 * Suggest a corrected email when the domain is a common typo (for example gmial.com).
 * Returns an empty string when there is no suggestion.
 * @param {unknown} value
 * @returns {string}
 */
export function getEmailTypoSuggestion(value) {
  const email = normalizeEmail(value);
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) return "";
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const correctedDomain = DOMAIN_TYPOS[domain];
  if (!correctedDomain || !local) return "";
  return `${local}@${correctedDomain}`;
}
