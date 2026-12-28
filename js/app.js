import { doc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { getAuth, signOut } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { db } from "./firebase-config.js";
import { app } from "./firebase-config.js";
import {
  PRIVACY_VERSION,
  SCHOOL_NAME,
  GRADE_SECTIONS,
  QR_CENTER_LOGO,
  maskEmail,
  normalizePhoneForStorage
} from "./site-config.js";
import {
  getEmailTypoSuggestion,
  GUARDIAN_EMAIL_DOMAIN_ERROR,
  isAllowedGuardianEmail,
  isValidEmail,
  normalizeEmail,
  validateGuardianEmail
} from "./email-validation.js";
import { buildPublicHeader, createLogoImage } from "./brand.js";
import { loadLogoImage, renderQrCode, roundedRect } from "./qr-card.js";

const auth = getAuth(app);

// Registration is for unauthenticated users only. Sign out any existing session.
signOut(auth).catch(() => {});

// Shared public header: round logo + school name + tagline (no Firestore reads).
buildPublicHeader(document.querySelector(".site-header"));

// DOM Elements - Step 1
const step1 = document.querySelector("#step-1");
const step2 = document.querySelector("#step-2");
const form = document.querySelector("#registration-form");
const submitButton = document.querySelector("#submit-button");
const formMessage = document.querySelector("#form-message");
const gradeSelect = document.querySelector("#grade");
const emailWarning = document.querySelector("#guardian-email-warning");

// DOM Elements - Step 2
const step2Title = document.querySelector("#step2-title");
const idCardLogo = document.querySelector("#id-card-logo");
const idSchoolName = document.querySelector("#id-school-name");
const idStudentName = document.querySelector("#id-student-name");
const idGradeSection = document.querySelector("#id-grade-section");
const idGuardianName = document.querySelector("#id-guardian-name");
const idGuardianEmail = document.querySelector("#id-guardian-email");
const downloadButton = document.querySelector("#download-button");
const printButton = document.querySelector("#print-button");
const registerAnotherButton = document.querySelector("#register-another-button");
const resultMessage = document.querySelector("#result-message");
const qrContainer = document.querySelector("#qr-code");

let savedStudentId = null;
let qrCanvas = null;
let centerLogoPromise = Promise.resolve(null);

const fields = {
  studentName: {
    input: document.querySelector("#student-name"),
    error: document.querySelector("#student-name-error")
  },
  grade: {
    input: document.querySelector("#grade"),
    error: document.querySelector("#grade-error")
  },
  section: {
    input: document.querySelector("#section"),
    error: document.querySelector("#section-error")
  },
  lrn: {
    input: document.querySelector("#lrn"),
    error: document.querySelector("#lrn-error")
  },
  guardianName: {
    input: document.querySelector("#guardian-name"),
    error: document.querySelector("#guardian-name-error")
  },
  guardianEmail: {
    input: document.querySelector("#guardian-email"),
    error: document.querySelector("#guardian-email-error")
  },
  guardianPhone: {
    input: document.querySelector("#guardian-phone"),
    error: document.querySelector("#guardian-phone-error")
  },
  consent: {
    input: document.querySelector("#consent"),
    error: document.querySelector("#consent-error")
  }
};

function setFieldError(field, message) {
  field.error.textContent = message;
  field.input.setAttribute("aria-invalid", String(Boolean(message)));
  field.input.setAttribute("aria-describedby", field.error.id);
}

function refreshEmailWarning() {
  const email = normalizeEmail(fields.guardianEmail.input.value);
  const suggestion = email ? getEmailTypoSuggestion(email) : "";
  emailWarning.textContent = suggestion
    ? `Did you mean ${suggestion}? Check the spelling of the email address.`
    : "";
}

function validateName(value, label) {
  const name = value.trim();
  if (name.length === 0) {
    return { value: name, error: `${label} is required.` };
  }
  if (name.length < 2 || name.length > 100) {
    return { value: name, error: `${label} must be between 2 and 100 characters.` };
  }
  return { value: name, error: "" };
}

function validateForm() {
  const student = validateName(fields.studentName.input.value, "Student full name");
  const guardian = validateName(fields.guardianName.input.value, "Parent / guardian name");
  const email = normalizeEmail(fields.guardianEmail.input.value);
  const phone = normalizePhoneForStorage(fields.guardianPhone.input.value);
  const grade = fields.grade.input.value;
  const section = fields.section.input.value.trim();
  const lrn = fields.lrn.input.value.trim().replace(/[\s-]/g, "");

  setFieldError(fields.studentName, student.error);
  setFieldError(fields.guardianName, guardian.error);

  let gradeError = "";
  if (!grade) {
    gradeError = "Grade is required.";
  }
  setFieldError(fields.grade, gradeError);

  let sectionError = "";
  if (!section) {
    sectionError = "Section is required.";
  } else if (section.length > 40) {
    sectionError = "Section must be 40 characters or fewer.";
  }
  setFieldError(fields.section, sectionError);

  let gradeSection = "";
  if (grade && section) {
    gradeSection = `${grade} - ${section}`;
    if (gradeSection.length > 40) {
      gradeSection = "";
      gradeError = "Grade and section must be 40 characters or fewer.";
      sectionError = sectionError || "Grade and section must be 40 characters or fewer.";
      setFieldError(fields.grade, gradeError);
      setFieldError(fields.section, sectionError);
    }
  }

  let lrnError = "";
  if (lrn.length === 0) {
    lrnError = "LRN is required.";
  } else if (!/^[0-9]{12}$/.test(lrn)) {
    lrnError = "Enter your 12-digit LRN.";
  }
  setFieldError(fields.lrn, lrnError);

  const emailError = validateGuardianEmail(email);
  setFieldError(fields.guardianEmail, emailError);

  setFieldError(fields.guardianPhone, phone.error);

  // TODO-SCHOOL-CONFIRM: DPO must confirm how consent works for students who are minors.
  const consentError = fields.consent.input.checked
    ? ""
    : "I (or my parent/guardian) have read the privacy notice and agree to the stated purposes.";
  setFieldError(fields.consent, consentError);

  const valid = !student.error && !guardian.error && !gradeError && !sectionError
    && !lrnError && !emailError && !phone.error && !consentError;
  return {
    valid,
    values: {
      studentName: student.value,
      guardianName: guardian.value,
      guardianEmail: email,
      guardianPhone: phone.value,
      gradeSection,
      lrn
    }
  };
}

// Populate grade/section select from site config.
function populateGradeSections() {
  if (!gradeSelect) return;
  while (gradeSelect.options.length > 1) {
    gradeSelect.remove(1);
  }
  GRADE_SECTIONS.forEach((section) => {
    const option = document.createElement("option");
    option.value = section;
    option.textContent = section;
    gradeSelect.appendChild(option);
  });
}

// Shared QR-with-logo drawing lives in ./qr-card.js so the students page can reuse it.
function renderQr(id) {
  qrContainer.replaceChildren();
  qrCanvas = null;

  // IMPORTANT: test every change on the scanner page AND with a phone camera.
  // Set QR_CENTER_LOGO = false in js/site-config.js to restore the old plain QR.
  const result = renderQrCode(qrContainer, id, {
    width: 260,
    height: 260,
    colorDark: "#0B2A14"
  });
  qrCanvas = result.canvas;
  centerLogoPromise = result.logoPromise;
}

function showQrLibraryError() {
  resultMessage.replaceChildren();
  resultMessage.append(document.createTextNode(
    "The QR code library failed to load. Check your connection or browser blocking settings."
  ));
  downloadButton.disabled = true;
  printButton.disabled = true;
  const tryAgainBtn = document.createElement("button");
  tryAgainBtn.type = "button";
  tryAgainBtn.className = "btn btn-primary";
  tryAgainBtn.textContent = "Try again";
  tryAgainBtn.style.marginTop = "8px";
  tryAgainBtn.addEventListener("click", () => {
    if (savedStudentId) {
      try {
        renderQr(savedStudentId);
        resultMessage.textContent = "";
        downloadButton.disabled = false;
        printButton.disabled = false;
      } catch (error) {
        console.error("Registration was saved, but QR generation failed.", error);
        if (error.message === "QR_CODE_LIBRARY_NOT_LOADED" || typeof window.QRCode !== "function") {
          showQrLibraryError();
        } else {
          resultMessage.textContent = "The QR code could not be drawn. Please try again.";
        }
      }
    }
  });
  resultMessage.append(document.createElement("br"), tryAgainBtn);
}

function resetForm() {
  form.reset();
  step1.hidden = false;
  step2.hidden = true;
  submitButton.disabled = false;
  submitButton.textContent = "Create my QR code →";
  formMessage.textContent = "";
  resultMessage.textContent = "";
  refreshEmailWarning();
  downloadButton.disabled = false;
  printButton.disabled = false;
  savedStudentId = null;
  qrCanvas = null;
  centerLogoPromise = Promise.resolve(null);
  qrContainer.replaceChildren();
  const firstField = fields.studentName.input;
  firstField.focus();
}

function wrapText(ctx, text, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawFallbackLogo(ctx, x, y, size) {
  ctx.save();
  ctx.strokeStyle = "#0F4A24";
  ctx.lineWidth = Math.max(2, size * 0.07);
  const cell = size * 0.22;
  const pad = size * 0.14;
  for (const [cx, cy] of [[pad, pad], [size - pad - cell, pad], [pad, size - pad - cell]]) {
    ctx.strokeRect(x + cx, y + cy, cell, cell);
  }
  ctx.beginPath();
  ctx.moveTo(x + size * 0.64, y + size * 0.64);
  ctx.lineTo(x + size * 0.78, y + size * 0.64);
  ctx.lineTo(x + size * 0.78, y + size * 0.78);
  ctx.stroke();
  ctx.restore();
}

/**
 * Build a phone-friendly PNG of the whole ID card.
 * Includes the same QR (with its center logo) shown on screen.
 */
async function buildIdCardPng(logoImage) {
  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Canvas can still use the system fallback fonts.
    }
  }

  const width = 720;
  const height = 1040;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  const headingFont = '"Bricolage Grotesque", system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
  const bodyFont = '"Inter", system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';

  // Card background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  // Green header band with yellow underline
  const headerHeight = 210;
  ctx.fillStyle = "#0F4A24";
  ctx.fillRect(0, 0, width, headerHeight);
  ctx.fillStyle = "#F5B400";
  ctx.fillRect(0, headerHeight - 6, width, 6);

  // Round logo
  const logoCenterX = 78;
  const logoCenterY = 105;
  const logoRadius = 46;
  ctx.save();
  ctx.beginPath();
  ctx.arc(logoCenterX, logoCenterY, logoRadius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(logoCenterX - logoRadius, logoCenterY - logoRadius, logoRadius * 2, logoRadius * 2);
  if (logoImage) {
    ctx.drawImage(logoImage, logoCenterX - logoRadius, logoCenterY - logoRadius, logoRadius * 2, logoRadius * 2);
  } else {
    drawFallbackLogo(ctx, logoCenterX - logoRadius, logoCenterY - logoRadius, logoRadius * 2);
  }
  ctx.restore();

  // School name
  const schoolName = idSchoolName.textContent || SCHOOL_NAME;
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 26px ${headingFont}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const schoolLines = wrapText(ctx, schoolName, 500);
  const schoolStartY = schoolLines.length > 1 ? 78 : 96;
  schoolLines.forEach((line, index) => {
    ctx.fillText(line, 142, schoolStartY + index * 32);
  });

  // Yellow "Attendance ID" label
  const labelText = "ATTENDANCE ID";
  ctx.font = `700 14px ${bodyFont}`;
  const labelWidth = ctx.measureText(labelText).width + 28;
  const labelY = schoolStartY + schoolLines.length * 32 - 8;
  ctx.fillStyle = "#F5B400";
  roundedRect(ctx, 142, labelY, labelWidth, 30, 15);
  ctx.fill();
  ctx.fillStyle = "#0F4A24";
  ctx.fillText(labelText, 156, labelY + 20);

  // QR on a white rounded panel
  const qrSize = 360;
  const qrX = (width - qrSize) / 2;
  const qrY = 250;
  ctx.fillStyle = "#ffffff";
  roundedRect(ctx, qrX - 12, qrY - 12, qrSize + 24, qrSize + 24, 20);
  ctx.fill();
  if (qrCanvas) {
    ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);
  }

  // Student name and grade/section
  ctx.textAlign = "center";
  ctx.fillStyle = "#0B2A14";
  ctx.font = `700 34px ${headingFont}`;
  ctx.fillText(idStudentName.textContent, width / 2, 690, 620);

  ctx.fillStyle = "#5B6B5F";
  ctx.font = `500 22px ${bodyFont}`;
  ctx.fillText(idGradeSection.textContent, width / 2, 730, 620);

  // Dashed divider
  ctx.strokeStyle = "#E4DFD0";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(72, 782);
  ctx.lineTo(width - 72, 782);
  ctx.stroke();
  ctx.setLineDash([]);

  // Guardian details (never printed; only on the saved card)
  ctx.textAlign = "left";
  ctx.fillStyle = "#0B2A14";
  ctx.font = `700 17px ${bodyFont}`;
  ctx.fillText("GUARDIAN", 72, 828);
  ctx.fillStyle = "#5B6B5F";
  ctx.font = `500 22px ${bodyFont}`;
  ctx.fillText(idGuardianName.textContent, 72, 858, 560);

  ctx.fillStyle = "#0B2A14";
  ctx.font = `700 17px ${bodyFont}`;
  ctx.fillText("EMAILS GO TO", 72, 908);
  ctx.fillStyle = "#5B6B5F";
  ctx.font = `500 22px ${bodyFont}`;
  ctx.fillText(idGuardianEmail.textContent, 72, 938, 560);

  // Footer accent
  ctx.fillStyle = "#F5B400";
  ctx.fillRect(0, height - 8, width, 8);

  return canvas.toDataURL("image/png");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  // Keep the current double-submit guard.
  if (submitButton.disabled) return;

  formMessage.textContent = "";
  resultMessage.textContent = "";

  const honeypot = document.querySelector("#website");
  if (honeypot.value.trim() !== "") {
    formMessage.textContent = "Unable to submit this registration. Please try again.";
    return;
  }

  const { valid, values } = validateForm();
  if (!valid) {
    formMessage.textContent = "Please correct the highlighted fields.";
    const firstInvalid = Object.values(fields).find((field) => (
      field.input.getAttribute("aria-invalid") === "true"
    ));
    firstInvalid?.input.focus();
    return;
  }

  if (!window.crypto?.randomUUID) {
    formMessage.textContent = "This browser cannot create a secure registration ID. Try a current browser.";
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = "Submitting…";

  const id = window.crypto.randomUUID();

  const studentPayload = {
    id,
    studentName: values.studentName,
    guardianName: values.guardianName,
    guardianEmail: values.guardianEmail,
    guardianPhone: values.guardianPhone,
    gradeSection: values.gradeSection,
    lrn: values.lrn,
    approved: false,
    consent: true,
    createdAt: serverTimestamp(),
    consentVersion: PRIVACY_VERSION,
    status: "active"
  };

  try {
    await setDoc(doc(db, "students", id), studentPayload);
  } catch (error) {
    console.error("Student registration failed.", error);
    formMessage.textContent = "We couldn't save your registration. Check your connection and Firebase setup, then try again.";
    submitButton.disabled = false;
    submitButton.textContent = "Create my QR code →";
    return;
  }

  savedStudentId = id;
  step1.hidden = true;
  step2.hidden = false;
  step2.focus();

  const firstName = values.studentName.split(/\s+/)[0] || values.studentName;
  step2Title.textContent = `Here's your QR, ${firstName}`;
  idSchoolName.textContent = SCHOOL_NAME;
  idStudentName.textContent = values.studentName;
  idGradeSection.textContent = values.gradeSection;
  idGuardianName.textContent = values.guardianName;
  idGuardianEmail.textContent = maskEmail(values.guardianEmail);

  if (idCardLogo && idCardLogo.childElementCount === 0) {
    idCardLogo.appendChild(createLogoImage("id-card__logo-img"));
  }

  try {
    renderQr(id);
  } catch (error) {
    console.error("Registration was saved, but QR generation failed.", error);
    if (error.message === "QR_CODE_LIBRARY_NOT_LOADED" || typeof window.QRCode !== "function") {
      showQrLibraryError();
    } else {
      resultMessage.textContent = "The QR code could not be drawn. Please try again.";
    }
  }
});

downloadButton.addEventListener("click", async () => {
  if (!qrCanvas) {
    resultMessage.textContent = "The QR image is not ready to download. Please try again.";
    return;
  }

  downloadButton.disabled = true;
  try {
    const logoImage = QR_CENTER_LOGO
      ? await centerLogoPromise
      : await loadLogoImage();
    const imageUrl = await buildIdCardPng(logoImage);
    const downloadLink = document.createElement("a");
    downloadLink.href = imageUrl;
    downloadLink.download = "attendance-id-card.png";
    downloadLink.click();
    resultMessage.textContent = "";
  } catch (error) {
    console.error("The ID card image could not be created.", error);
    resultMessage.textContent = "The ID card image could not be created. Please try again.";
  } finally {
    downloadButton.disabled = false;
  }
});

printButton.addEventListener("click", () => {
  window.print();
});

function handleGuardianEmailEdited() {
  const email = normalizeEmail(fields.guardianEmail.input.value);
  refreshEmailWarning();
  if (!email) return;
  if (isValidEmail(email) && !isAllowedGuardianEmail(email)) {
    setFieldError(fields.guardianEmail, GUARDIAN_EMAIL_DOMAIN_ERROR);
  } else if (fields.guardianEmail.input.getAttribute("aria-invalid") === "true") {
    setFieldError(fields.guardianEmail, "");
  }
}

fields.guardianEmail.input.addEventListener("input", handleGuardianEmailEdited);
fields.guardianEmail.input.addEventListener("change", handleGuardianEmailEdited);

registerAnotherButton.addEventListener("click", resetForm);

// Initialize on load
populateGradeSections();
refreshEmailWarning();
