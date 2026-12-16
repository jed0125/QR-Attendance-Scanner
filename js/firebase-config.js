import { initializeApp } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD7F1i9V_vB6Ek97BAFZJJWgZQ97UWJYco",
  authDomain: "gcnhs-attendance.firebaseapp.com",
  projectId: "gcnhs-attendance",
  storageBucket: "gcnhs-attendance.firebasestorage.app",
  messagingSenderId: "303274821756",
  appId: "1:303274821756:web:47880d140807aa929ca1f9"
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);

// Apps Script web app URL used for attendance emails
export const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbxv5o3OlBxqm2SP24wvnf5TxkX6O1agj904cqIItDTR21mPSPGMvsHAe4O3nPPxtI7h/exec";