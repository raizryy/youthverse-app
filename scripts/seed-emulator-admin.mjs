import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../functions/admin-service.mjs";

const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-no-project";
const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const adminPassword = "password123";

if (!emulatorHost || !["127.0.0.1:9099", "localhost:9099"].includes(emulatorHost)) {
  throw new Error(
    "Refusing to seed an admin account: FIREBASE_AUTH_EMULATOR_HOST must point to the local Auth Emulator at 127.0.0.1:9099."
  );
}

const app = initializeApp({ projectId }, "youthverse-emulator-admin-seed");

try {
  const auth = getAuth(app);
  let user;

  try {
    user = await auth.getUser(AUTHORIZED_ADMIN_UID);
    user = await auth.updateUser(AUTHORIZED_ADMIN_UID, {
      email: AUTHORIZED_ADMIN_EMAIL,
      password: adminPassword,
      displayName: AUTHORIZED_ADMIN_USERNAME,
      emailVerified: true,
    });
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
    // Remove any conflicting user with the same email on a different UID in the emulator
    const existingByEmail = await auth.getUserByEmail(AUTHORIZED_ADMIN_EMAIL).catch(() => null);
    if (existingByEmail) {
      await auth.deleteUser(existingByEmail.uid);
    }
    user = await auth.createUser({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      password: adminPassword,
      displayName: AUTHORIZED_ADMIN_USERNAME,
      emailVerified: true,
    });
  }

  await auth.setCustomUserClaims(AUTHORIZED_ADMIN_UID, { admin: true, role: "admin" });

  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const db = getFirestore(app);
    await db.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).set({
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      uid: AUTHORIZED_ADMIN_UID,
      createdAt: new Date(),
    });
    await db.collection("users").doc(AUTHORIZED_ADMIN_UID).set({
      uid: AUTHORIZED_ADMIN_UID,
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      displayName: AUTHORIZED_ADMIN_USERNAME,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      provider: "password",
      role: "ADMIN",
      preferredLanguage: "my",
      coinBalance: 0,
      accountStatus: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  console.log(
    `Seeded emulator-only authorized admin ${AUTHORIZED_ADMIN_USERNAME} (${AUTHORIZED_ADMIN_EMAIL} / ${user.uid}).`
  );
} finally {
  await deleteApp(app);
}
