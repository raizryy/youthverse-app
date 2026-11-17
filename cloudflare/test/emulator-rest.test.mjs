import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
  resolveWorkerConfig,
} from "../src/env.mjs";
import { IdentityToolkitClient } from "../src/clients/identity-toolkit.mjs";
import {
  FirestoreRestClient,
  SERVER_TIMESTAMP,
  incrementValue,
} from "../src/clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../src/middleware/require-admin.mjs";

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-no-project";
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const FIRESTORE_EMULATOR = process.env.FIRESTORE_EMULATOR_HOST || "";
const EMULATOR_ACTIVE = Boolean(AUTH_EMULATOR && FIRESTORE_EMULATOR);

async function clearEmulators() {
  await fetch(`http://${AUTH_EMULATOR}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
    method: "DELETE",
  });
  await fetch(
    `http://${FIRESTORE_EMULATOR}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" }
  );
}

beforeEach(async () => {
  if (EMULATOR_ACTIVE) {
    await clearEmulators();
  }
});

test(
  "Live Emulator: IdentityToolkitClient & FirestoreRestClient REST compatibility",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const config = resolveWorkerConfig({
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_AUTH_EMULATOR_HOST: AUTH_EMULATOR,
      FIRESTORE_EMULATOR_HOST: FIRESTORE_EMULATOR,
    });
    const identityClient = new IdentityToolkitClient(config);
    const firestoreClient = new FirestoreRestClient(config);

    // 1. Create a normal reader account via Identity Toolkit REST
    const createdReader = await identityClient.createUser({
      email: "rest_reader@example.com",
      password: "Password123!",
      displayName: "RestReader",
      emailVerified: false,
    });
    assert.ok(createdReader.uid);

    // 2. Verify password via accounts:signInWithPassword REST
    const goodPwd = await identityClient.verifyPassword({
      email: "rest_reader@example.com",
      password: "Password123!",
    });
    assert.equal(goodPwd.ok, true);

    const badPwd = await identityClient.verifyPassword({
      email: "rest_reader@example.com",
      password: "WrongPassword!",
    });
    assert.equal(badPwd.ok, false);

    // 3. Set custom claims & emailVerified via accounts:update and read back via accounts:lookup
    await identityClient.updateUser(createdReader.uid, {
      emailVerified: true,
      customClaims: { admin: false, role: "user", tier: "reader" },
    });
    const lookedUp = await identityClient.getUser(createdReader.uid);
    assert.equal(lookedUp.emailVerified, true);
    assert.deepEqual(lookedUp.customClaims, { admin: false, role: "user", tier: "reader" });

    // 4. Send password reset via accounts:sendOobCode
    const resetSent = await identityClient.sendPasswordResetEmail({
      email: "rest_reader@example.com",
    });
    assert.equal(resetSent, true);

    // 5. Revoke refresh tokens (validSince) & disable user
    const nowSec = Math.floor(Date.now() / 1000);
    await identityClient.revokeRefreshTokens(createdReader.uid, nowSec);
    await identityClient.updateUser(createdReader.uid, { disabled: true });
    const updatedReader = await identityClient.getUserByEmail("rest_reader@example.com");
    assert.equal(updatedReader.disabled, true);
    assert.ok(updatedReader.validSince != null && updatedReader.validSince >= nowSec - 2);

    // 6. Firestore REST runTransaction: create with exists:false precondition + incrementValue + SERVER_TIMESTAMP
    await firestoreClient.runTransaction(async (tx) => {
      tx.set(
        `users/${createdReader.uid}`,
        {
          uid: createdReader.uid,
          email: "rest_reader@example.com",
          coinBalance: 50,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );
      tx.set(
        "usernames/rest_reader",
        {
          uid: createdReader.uid,
          username: "RestReader",
          usernameLower: "rest_reader",
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );
    });

    // Verify duplicate creation fails precondition immediately with already-exists
    await assert.rejects(
      firestoreClient.runTransaction(async (tx) => {
        tx.set(
          "usernames/rest_reader",
          { uid: "other", username: "RestReader", usernameLower: "rest_reader" },
          { currentDocument: { exists: false } }
        );
      }),
      { code: "already-exists" }
    );

    // Verify transactional batchGet (tx.get & tx.getAll) + atomic increment transform
    await firestoreClient.runTransaction(async (tx) => {
      const [snap, usernameSnap] = await tx.getAll([
        `users/${createdReader.uid}`,
        "usernames/rest_reader",
      ]);
      assert.equal(snap.exists, true);
      assert.equal(usernameSnap.exists, true);
      assert.equal(snap.data.coinBalance, 50);
      tx.update(`users/${createdReader.uid}`, {
        coinBalance: incrementValue(25),
        updatedAt: SERVER_TIMESTAMP,
      });
    });

    const userAfterInc = await firestoreClient.getDocument(`users/${createdReader.uid}`);
    assert.equal(userAfterInc.exists, true);
    assert.equal(userAfterInc.data.coinBalance, 75);
    assert.ok(userAfterInc.data.updatedAt instanceof Date);

    // 7. Verify structuredQuery via :runQuery
    const queried = await firestoreClient.runQuery({
      structuredQuery: {
        from: [{ collectionId: "users" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "uid" },
            op: "EQUAL",
            value: { stringValue: createdReader.uid },
          },
        },
        limit: 5,
      },
    });
    assert.equal(queried.length, 1);
    assert.equal(queried[0].id, createdReader.uid);

    // 8. Delete test auth user via accounts:delete
    await identityClient.deleteUser(createdReader.uid);
    await assert.rejects(identityClient.getUser(createdReader.uid), { code: "not-found" });

    // 9. Verify requireVerifiedAdmin end-to-end against Auth + Firestore REST emulators
    const seedRes = await fetch(
      `http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer owner",
        },
        body: JSON.stringify({
          localId: AUTHORIZED_ADMIN_UID,
          email: AUTHORIZED_ADMIN_EMAIL,
          password: "Password123!",
          displayName: AUTHORIZED_ADMIN_USERNAME,
          emailVerified: true,
        }),
      }
    );
    assert.equal(seedRes.ok, true);
    await identityClient.setCustomUserClaims(AUTHORIZED_ADMIN_UID, { admin: true, role: "admin" });

    await firestoreClient.runTransaction(async (tx) => {
      tx.set(`usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`, {
        uid: AUTHORIZED_ADMIN_UID,
        username: AUTHORIZED_ADMIN_USERNAME,
        usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
        createdAt: SERVER_TIMESTAMP,
      });
      tx.set(`users/${AUTHORIZED_ADMIN_UID}`, {
        uid: AUTHORIZED_ADMIN_UID,
        username: AUTHORIZED_ADMIN_USERNAME,
        usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
        email: AUTHORIZED_ADMIN_EMAIL,
        emailVerified: true,
        role: "ADMIN",
        accountStatus: "ACTIVE",
        createdAt: SERVER_TIMESTAMP,
      });
    });

    const verifiedAdmin = await requireVerifiedAdmin({
      auth: {
        uid: AUTHORIZED_ADMIN_UID,
        token: {
          email: AUTHORIZED_ADMIN_EMAIL,
          admin: true,
          role: "admin",
          auth_time: Math.floor(Date.now() / 1000),
        },
      },
      identityClient,
      firestoreClient,
    });
    assert.equal(verifiedAdmin.uid, AUTHORIZED_ADMIN_UID);
    assert.equal(verifiedAdmin.username, AUTHORIZED_ADMIN_USERNAME);
  }
);
