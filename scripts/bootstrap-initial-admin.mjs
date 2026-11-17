import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../functions/admin-service.mjs";

const projectId = process.env.FIREBASE_PROJECT_ID || "youthverse-yadanarlynn";
const targetUid = process.argv[2] || AUTHORIZED_ADMIN_UID;

if (targetUid !== AUTHORIZED_ADMIN_UID) {
  throw new Error(
    `Refusing bootstrap: UID '${targetUid}' does not match authorized admin UID '${AUTHORIZED_ADMIN_UID}'.`
  );
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error(
    "Set GOOGLE_APPLICATION_CREDENTIALS (or FIREBASE_AUTH_EMULATOR_HOST for local emulator) before running bootstrap."
  );
}

const app = process.env.FIREBASE_AUTH_EMULATOR_HOST
  ? initializeApp({ projectId })
  : initializeApp({ credential: applicationDefault(), projectId });

const auth = getAuth(app);
const db = getFirestore(app);

const userRecord = await auth.getUser(AUTHORIZED_ADMIN_UID);
if (userRecord.disabled) {
  throw new Error(`Authorized admin user ${AUTHORIZED_ADMIN_UID} is disabled in Firebase Auth.`);
}

const liveEmail = String(userRecord.email || "").trim().toLowerCase();
if (liveEmail !== AUTHORIZED_ADMIN_EMAIL) {
  throw new Error(
    `Refusing bootstrap: Firebase Auth email '${liveEmail}' does not match authorized admin email '${AUTHORIZED_ADMIN_EMAIL}'.`
  );
}

const bootstrapRef = db.collection("system").doc("adminBootstrap");
const existingBootstrap = await bootstrapRef.get();
if (existingBootstrap.exists && existingBootstrap.data()?.completed === true) {
  throw new Error("Initial admin bootstrap has already been completed.");
}

await auth.setCustomUserClaims(AUTHORIZED_ADMIN_UID, {
  ...(userRecord.customClaims || {}),
  admin: true,
  role: "admin",
});

await db.runTransaction(async (tx) => {
  const usernameRef = db.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER);
  const userRef = db.collection("users").doc(AUTHORIZED_ADMIN_UID);
  const [lockSnap, userSnap, usernameSnap] = await Promise.all([
    tx.get(bootstrapRef),
    tx.get(userRef),
    tx.get(usernameRef),
  ]);

  if (lockSnap.exists && lockSnap.data()?.completed === true) {
    throw new Error("Initial admin bootstrap has already been completed.");
  }
  if (usernameSnap.exists && usernameSnap.data()?.uid !== AUTHORIZED_ADMIN_UID) {
    throw new Error(`Username '${AUTHORIZED_ADMIN_USERNAME}' is already claimed by another UID.`);
  }

  tx.set(bootstrapRef, {
    completed: true,
    initialAdminUid: AUTHORIZED_ADMIN_UID,
    authorizedAdminEmail: AUTHORIZED_ADMIN_EMAIL,
    authorizedAdminUsername: AUTHORIZED_ADMIN_USERNAME,
    completedBy: "cli-bootstrap",
    completedAt: FieldValue.serverTimestamp(),
  });

  tx.set(usernameRef, {
    username: AUTHORIZED_ADMIN_USERNAME,
    usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
    uid: AUTHORIZED_ADMIN_UID,
    createdAt: FieldValue.serverTimestamp(),
  });

  if (userSnap.exists) {
    tx.update(userRef, {
      uid: AUTHORIZED_ADMIN_UID,
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: Boolean(userRecord.emailVerified),
      role: "ADMIN",
      accountStatus: "ACTIVE",
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    tx.set(userRef, {
      uid: AUTHORIZED_ADMIN_UID,
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      email: AUTHORIZED_ADMIN_EMAIL,
      displayName: userRecord.displayName || AUTHORIZED_ADMIN_USERNAME,
      photoUrl: userRecord.photoURL || "",
      provider: "password",
      role: "ADMIN",
      emailVerified: Boolean(userRecord.emailVerified),
      preferredLanguage: "my",
      coinBalance: 0,
      accountStatus: "ACTIVE",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  tx.set(db.collection("admins").doc(AUTHORIZED_ADMIN_UID), {
    uid: AUTHORIZED_ADMIN_UID,
    username: AUTHORIZED_ADMIN_USERNAME,
    email: AUTHORIZED_ADMIN_EMAIL,
    role: "admin",
    addedAt: FieldValue.serverTimestamp(),
    addedBy: "cli-bootstrap",
  });
});

console.log(
  `Single authorized admin bootstrap complete for ${AUTHORIZED_ADMIN_USERNAME} (${AUTHORIZED_ADMIN_UID}) in project ${projectId}.`
);
