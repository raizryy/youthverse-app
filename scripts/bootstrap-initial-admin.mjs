import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { INITIAL_ADMIN_UID } from "../functions/admin-service.mjs";

const projectId = process.env.FIREBASE_PROJECT_ID || "youthverse-yadanarlynn";
const targetUid = process.argv[2] || INITIAL_ADMIN_UID;

if (targetUid !== INITIAL_ADMIN_UID) {
  throw new Error(
    `Refusing bootstrap: UID '${targetUid}' does not match designated initial admin UID '${INITIAL_ADMIN_UID}'.`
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

const userRecord = await auth.getUser(INITIAL_ADMIN_UID);
if (userRecord.disabled) {
  throw new Error(`Initial admin user ${INITIAL_ADMIN_UID} is disabled in Firebase Auth.`);
}

const bootstrapRef = db.collection("system").doc("adminBootstrap");
const existingBootstrap = await bootstrapRef.get();
if (existingBootstrap.exists && existingBootstrap.data()?.completed === true) {
  throw new Error("Initial admin bootstrap has already been completed.");
}

await auth.setCustomUserClaims(INITIAL_ADMIN_UID, {
  ...(userRecord.customClaims || {}),
  admin: true,
  role: "admin",
});

await db.runTransaction(async (tx) => {
  const lockSnap = await tx.get(bootstrapRef);
  if (lockSnap.exists && lockSnap.data()?.completed === true) {
    throw new Error("Initial admin bootstrap has already been completed.");
  }
  const userRef = db.collection("users").doc(INITIAL_ADMIN_UID);
  const userSnap = await tx.get(userRef);

  tx.set(bootstrapRef, {
    completed: true,
    initialAdminUid: INITIAL_ADMIN_UID,
    completedBy: "cli-bootstrap",
    completedAt: FieldValue.serverTimestamp(),
  });

  if (userSnap.exists) {
    tx.update(userRef, {
      uid: INITIAL_ADMIN_UID,
      email: userRecord.email || userSnap.data()?.email || "",
      role: "ADMIN",
      accountStatus: "ACTIVE",
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    tx.set(userRef, {
      uid: INITIAL_ADMIN_UID,
      email: userRecord.email || "",
      displayName: userRecord.displayName || "Initial Administrator",
      photoUrl: userRecord.photoURL || "",
      provider: "password",
      role: "ADMIN",
      preferredLanguage: "my",
      coinBalance: 0,
      accountStatus: "ACTIVE",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  tx.set(db.collection("admins").doc(INITIAL_ADMIN_UID), {
    uid: INITIAL_ADMIN_UID,
    email: userRecord.email || "",
    role: "admin",
    addedAt: FieldValue.serverTimestamp(),
    addedBy: "cli-bootstrap",
  });
});

console.log(
  `Initial admin bootstrap complete for UID ${INITIAL_ADMIN_UID} in project ${projectId}.`
);
