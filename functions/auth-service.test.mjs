import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  registerWithUsernameHandler,
  signInWithUsernameHandler,
  claimUsernameHandler,
  requestPasswordResetByUsernameHandler,
} from "./auth-service.mjs";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "./admin-service.mjs";

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-no-project";
const EMULATOR_REQUIRED =
  Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST) && Boolean(process.env.FIRESTORE_EMULATOR_HOST);

let app;
let adminAuth;
let adminDb;

async function clearEmulators() {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (authHost) {
    await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
      method: "DELETE",
    });
  }
  if (fsHost) {
    await fetch(
      `http://${fsHost}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
      { method: "DELETE" }
    );
  }
}

before(async () => {
  if (!EMULATOR_REQUIRED) return;
  app = initializeApp({ projectId: PROJECT_ID }, "youthverse-auth-service-test");
  adminAuth = getAuth(app);
  adminDb = getFirestore(app);
});

after(async () => {
  if (app) {
    await deleteApp(app);
  }
});

beforeEach(async () => {
  if (EMULATOR_REQUIRED) {
    await clearEmulators();
  }
});

test(
  "registerWithUsername creates Auth account, /usernames lock, /users profile, and rejects case-insensitive duplicates",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    const reg = await registerWithUsernameHandler({
      data: {
        username: "Reader_One",
        email: "ReaderOne@Example.com",
        password: "Password123!",
        preferredLanguage: "en",
      },
      adminAuth,
      adminDb,
    });

    assert.equal(reg.created, true);
    assert.equal(reg.username, "Reader_One");
    assert.ok(reg.uid);
    assert.ok(reg.customToken);

    const usernameSnap = await adminDb.collection("usernames").doc("reader_one").get();
    assert.equal(usernameSnap.exists, true);
    assert.equal(usernameSnap.data().uid, reg.uid);
    assert.equal(usernameSnap.data().username, "Reader_One");
    assert.equal(usernameSnap.data().usernameLower, "reader_one");

    const userSnap = await adminDb.collection("users").doc(reg.uid).get();
    assert.equal(userSnap.exists, true);
    assert.equal(userSnap.data().username, "Reader_One");
    assert.equal(userSnap.data().usernameLower, "reader_one");
    assert.equal(userSnap.data().email, "readerone@example.com");
    assert.equal(userSnap.data().role, "USER");
    assert.equal(userSnap.data().provider, "password");
    assert.equal("password" in userSnap.data(), false);

    // Case-insensitive username collision must be rejected cleanly
    await assert.rejects(
      registerWithUsernameHandler({
        data: {
          username: "READER_ONE",
          email: "other@example.com",
          password: "Password123!",
        },
        adminAuth,
        adminDb,
      }),
      { code: "already-exists" }
    );

    // Email collision must be rejected without creating duplicate username doc
    await assert.rejects(
      registerWithUsernameHandler({
        data: {
          username: "reader_two",
          email: "readerone@example.com",
          password: "Password123!",
        },
        adminAuth,
        adminDb,
      }),
      { code: "already-exists" }
    );
    const unusedUsernameSnap = await adminDb.collection("usernames").doc("reader_two").get();
    assert.equal(unusedUsernameSnap.exists, false);

    // Reserved admin username and email cannot be claimed by regular sign-up
    await assert.rejects(
      registerWithUsernameHandler({
        data: {
          username: AUTHORIZED_ADMIN_USERNAME,
          email: "attacker@example.com",
          password: "Password123!",
        },
        adminAuth,
        adminDb,
      }),
      { code: "already-exists" }
    );
    await assert.rejects(
      registerWithUsernameHandler({
        data: {
          username: "attacker_user",
          email: AUTHORIZED_ADMIN_EMAIL,
          password: "Password123!",
        },
        adminAuth,
        adminDb,
      }),
      { code: "already-exists" }
    );
  }
);

test(
  "signInWithUsername verifies password via Auth Emulator without leaking email or username existence",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    await registerWithUsernameHandler({
      data: {
        username: "KyawMin_99",
        email: "kyawmin@example.com",
        password: "SecretPass123!",
        preferredLanguage: "my",
      },
      adminAuth,
      adminDb,
    });

    // Case-insensitive username login returns customToken and NEVER includes email
    const loginRes = await signInWithUsernameHandler({
      data: {
        username: "kyawmin_99",
        password: "SecretPass123!",
      },
      adminAuth,
      adminDb,
    });
    assert.ok(loginRes.customToken);
    assert.equal(loginRes.username, "KyawMin_99");
    assert.equal("email" in loginRes, false);

    // Wrong password and unknown username must both return identical generic unauthenticated error
    await assert.rejects(
      signInWithUsernameHandler({
        data: { username: "kyawmin_99", password: "WrongPassword!" },
        adminAuth,
        adminDb,
      }),
      { code: "unauthenticated", message: "Invalid username or password." }
    );

    await assert.rejects(
      signInWithUsernameHandler({
        data: { username: "nonexistent_user", password: "SecretPass123!" },
        adminAuth,
        adminDb,
      }),
      { code: "unauthenticated", message: "Invalid username or password." }
    );

    // Disabled / restricted user is blocked even with correct password
    const userRecord = await adminAuth.getUserByEmail("kyawmin@example.com");
    await adminAuth.updateUser(userRecord.uid, { disabled: true });
    await assert.rejects(
      signInWithUsernameHandler({
        data: { username: "kyawmin_99", password: "SecretPass123!" },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );
  }
);

test(
  "claimUsername lets legacy users set unique handle once and reserves Aizel exclusively for verified admin",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    const legacyUser = await adminAuth.createUser({
      uid: "legacy_email_user",
      email: "legacy@example.com",
      password: "Password123!",
      emailVerified: true,
    });

    // Ordinary user cannot claim reserved admin username "aizel"
    await assert.rejects(
      claimUsernameHandler({
        auth: { uid: legacyUser.uid },
        data: { username: "AiZeL" },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Ordinary user claims valid username once
    const claimed = await claimUsernameHandler({
      auth: { uid: legacyUser.uid },
      data: { username: "Legacy_Reader" },
      adminAuth,
      adminDb,
    });
    assert.equal(claimed.claimed, true);
    assert.equal(claimed.usernameLower, "legacy_reader");

    // Cannot change username to a different handle after claiming
    await assert.rejects(
      claimUsernameHandler({
        auth: { uid: legacyUser.uid },
        data: { username: "Another_Handle" },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );

    // Designated authorized admin can claim Aizel when email + UID match
    await adminAuth.createUser({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      password: "AdminPassword123!",
      emailVerified: true,
    });
    const adminClaim = await claimUsernameHandler({
      auth: { uid: AUTHORIZED_ADMIN_UID },
      data: { username: AUTHORIZED_ADMIN_USERNAME },
      adminAuth,
      adminDb,
    });
    assert.equal(adminClaim.claimed, true);
    assert.equal(adminClaim.usernameLower, AUTHORIZED_ADMIN_USERNAME_LOWER);
  }
);

test(
  "requestPasswordResetByUsername prevents username enumeration and dispatches reset only for active user",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    await registerWithUsernameHandler({
      data: {
        username: "Reset_Reader",
        email: "resetreader@example.com",
        password: "Password123!",
      },
      adminAuth,
      adminDb,
    });

    let capturedRequests = [];
    const mockFetch = async (url, init) => {
      capturedRequests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({}) };
    };

    const existingRes = await requestPasswordResetByUsernameHandler({
      data: { username: "reset_reader" },
      adminAuth,
      adminDb,
      webApiKey: "test-key",
      fetchImpl: mockFetch,
    });
    assert.deepEqual(existingRes, { accepted: true });
    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].body.email, "resetreader@example.com");

    // Unknown username returns identical { accepted: true } without outbound reset call
    capturedRequests = [];
    const unknownRes = await requestPasswordResetByUsernameHandler({
      data: { username: "does_not_exist" },
      adminAuth,
      adminDb,
      webApiKey: "test-key",
      fetchImpl: mockFetch,
    });
    assert.deepEqual(unknownRes, { accepted: true });
    assert.equal(capturedRequests.length, 0);
  }
);
