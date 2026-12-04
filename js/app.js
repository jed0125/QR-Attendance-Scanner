import { doc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";
import { getAuth, signOut } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";
import { db } from "./firebase-config.js";
import { app } from "./firebase-config.js";
import { SENDER_EMAIL, PRIVACY_VERSION } from "./site-config.js";

const auth = getAuth(app);

// Registration is for unauthenticated users only. Sign out any existing session.
signOut(auth).catch(() => {});

const form = document.querySelector("#registration-form");
const submitButton = document.querySelector("#submit-button");
const formMessage = document.querySelector("#form-message");
const resultSection = document.querySelector("#registration-result");
const resultMessage = document.querySelector("#result-message");
const qrContainer = document.querySelector("#qr-code");
const studentNameOutput = document.querySelector("#registered-student-name");
const guardianNameOutput = document.querySelector("#registered-guardian-name");
const downloadButton = document.querySelector("#download-button");
const printButton = document.querySelector("#print-button");
const registerAnotherButton = document.querySelector("#register-another-button");
const senderEmailNote = document.querySelector("#sender-email-note");

let savedStudentId = null;

const fields = {
  studentName: {
    input: document.querySelector("#student-name"),
    error: document.querySelector("#student-name-error")
  },
  gradeSection: {
    input: document.querySelector("#grade-section"),
    error: document.querySelector("#grade-section-error")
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

function normalizePhone(value) {
  const compact = value.trim().replace(/[\s()-]/g, "");
  if (compact === "") {
    return { value: "", error: "Guardian mobile number is required." };
  }
  if (/^09\d{9}$/.test(compact)) {
    return { value: `63${compact.slice(1)}`, error: "" };
  }
  if (/^\+639\d{9}$/.test(compact)) {
    return { value: compact.slice(1), error: "" };
  }
  return {
    value: "",
    error: "Enter a valid Philippine mobile number, such as 09000000000 or +639000000000."
  };
}

function validateForm() {
  const student = validateName(fields.studentName.input.value, "Student full name");
  const guardian = validateName(fields.guardianName.input.value, "Parent / guardian name");
  const email = fields.guardianEmail.input.value.trim().toLowerCase();
  const phone = normalizePhone(fields.guardianPhone.input.value);
  const gradeSection = fields.gradeSection.input.value.trim();
  const lrn = fields.lrn.input.value.trim().replace(/[\s-]/g, "");

  setFieldError(fields.studentName, student.error);
  let gradeSectionError = "";
  if (gradeSection.length === 0) {
    gradeSectionError = "Grade and section is required.";
  } else if (gradeSection.length > 40) {
    gradeSectionError = "Grade and section must be 40 characters or fewer.";
  }
  setFieldError(fields.gradeSection, gradeSectionError);
  setFieldError(fields.guardianName, guardian.error);

  let lrnError = "";
  if (lrn.length === 0) {
    lrnError = "LRN is required.";
  } else if (!/^[0-9]{12}$/.test(lrn)) {
    lrnError = "Enter your 12-digit LRN.";
  }
  setFieldError(fields.lrn, lrnError);

  let emailError = "";
  if (email.length === 0) {
    emailError = "Guardian email is required.";
  } else if (!(email.length < 254
    && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email))) {
    emailError = "Enter a valid email address under 254 characters.";
  }
  setFieldError(fields.guardianEmail, emailError);
  setFieldError(fields.guardianPhone, phone.error);

  // TODO-SCHOOL-CONFIRM: DPO must confirm how consent works for students who are minors.
  const consentError = fields.consent.input.checked
    ? ""
    : "I (or my parent/guardian) have read the privacy notice and agree to the stated purposes.";
  setFieldError(fields.consent, consentError);

  const valid = !student.error && !gradeSectionError && !guardian.error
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

function renderQr(id) {
  qrContainer.replaceChildren();
  if (typeof window.QRCode !== "function") {
    throw new Error("QR_CODE_LIBRARY_NOT_LOADED");
  }
  new window.QRCode(qrContainer, {
    text: id,
    width: 230,
    height: 230,
    colorDark: "#12263A",
    colorLight: "#ffffff",
    correctLevel: window.QRCode.CorrectLevel.M
  });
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
  form.hidden = false;
  resultSection.hidden = true;
  submitButton.disabled = false;
  submitButton.textContent = "Get my QR code";
  formMessage.textContent = "";
  resultMessage.textContent = "";
  downloadButton.disabled = false;
  printButton.disabled = false;
  savedStudentId = null;
  const firstField = fields.studentName.input;
  firstField.focus();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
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
    submitButton.textContent = "Get my QR code";
    return;
  }

  savedStudentId = id;
  form.hidden = true;
  submitButton.disabled = true;
  resultSection.hidden = false;
  resultSection.focus();
  studentNameOutput.textContent = values.studentName;
  if (guardianNameOutput) {
    guardianNameOutput.textContent = `Guardian: ${values.guardianName}`;
  }

  // Sender email note: hide if placeholder, show otherwise (once, inside card only)
  if (senderEmailNote) {
    const senderEmailSpan = senderEmailNote.querySelector(".sender-email");
    if (senderEmailSpan) {
      senderEmailSpan.textContent = SENDER_EMAIL;
    }
    senderEmailNote.hidden = SENDER_EMAIL === "your-school-gmail@gmail.com";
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

downloadButton.addEventListener("click", () => {
  const canvas = qrContainer.querySelector("canvas");
  const image = qrContainer.querySelector("img");
  const imageUrl = canvas?.toDataURL("image/png") || image?.src;
  if (!imageUrl) {
    resultMessage.textContent = "The QR image is not ready to download. Please try again.";
    return;
  }
  const downloadLink = document.createElement("a");
  downloadLink.href = imageUrl;
  downloadLink.download = "student-attendance-qr.png";
  downloadLink.click();
});

printButton.addEventListener("click", () => {
  window.print();
});

registerAnotherButton.addEventListener("click", resetForm);
