import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
} from "../functions/admin-service.mjs";

const projectId = process.env.FIREBASE_PROJECT_ID || "youthverse-yadanarlynn";
const email = (process.argv[2] || AUTHORIZED_ADMIN_EMAIL).trim().toLowerCase();

if (email !== AUTHORIZED_ADMIN_EMAIL) {
  throw new Error(
    `Refusing claim update: single-administrator policy restricts admin access to ${AUTHORIZED_ADMIN_EMAIL}.`
  );
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  throw new Error("Set GOOGLE_APPLICATION_CREDENTIALS to a Firebase service-account JSON file path. Never commit that file.");
}

initializeApp({ credential: applicationDefault(), projectId });
const auth = getAuth();
const user = await auth.getUserByEmail(email);
if (user.uid !== AUTHORIZED_ADMIN_UID) {
  throw new Error(
    `UID mismatch for ${email}: expected ${AUTHORIZED_ADMIN_UID}, got ${user.uid}.`
  );
}

const existingClaims = user.customClaims || {};
await auth.setCustomUserClaims(user.uid, { ...existingClaims, admin: true, role: "admin" });
console.log(`Admin custom claim enabled for ${email} (${user.uid}). Sign out and sign in again on YouthVerse to refresh the ID token.`);
