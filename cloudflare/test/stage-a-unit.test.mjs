import { test } from "node:test";
import assert from "node:assert/strict";

import { createWorkerApp } from "../src/index.mjs";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
  resolveWorkerConfig,
} from "../src/env.mjs";
import { encodeJsonBase64Url, bytesToBase64Url, utf8ToBytes } from "../src/crypto/base64url.mjs";
import { clearJwksCacheForTest } from "../src/crypto/jwt-verify.mjs";
import { clearServiceAccountCachesForTest } from "../src/crypto/service-account.mjs";
import { clearRateLimitBucketsForTest } from "../src/middleware/rate-limit.mjs";
import { registerWithUsernameHandler } from "../src/handlers/auth-handlers.mjs";
import {
  bootstrapInitialAdminHandler,
  updateAdminRoleHandler,
  updateUserAccountStatusHandler,
} from "../src/handlers/admin-identity-handlers.mjs";

function arrayBufferToPem(buffer, label) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") || b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

async function createCryptoFixture() {
  const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const pkcs8 = await globalThis.crypto.subtle.exportKey("pkcs8", privateKey);
  const privateKeyPem = arrayBufferToPem(pkcs8, "PRIVATE KEY");
  const publicJwk = await globalThis.crypto.subtle.exportKey("jwk", publicKey);
  publicJwk.kid = "stage-a-unit-kid";
  return { privateKey, privateKeyPem, publicJwk };
}

async function signTestJwt(privateKey, payload, kid = "stage-a-unit-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

test("Stage A HTTP security gates: App Check, JWT expiry, body limits, and auth rate limiting", async () => {
  clearJwksCacheForTest();
  clearServiceAccountCachesForTest();
  clearRateLimitBucketsForTest();

  const { privateKey, privateKeyPem, publicJwk } = await createCryptoFixture();
  const nowSec = Math.floor(Date.now() / 1000);
  const jwksFetch = async () => ({
    ok: true,
    headers: { get: () => "max-age=3600" },
    json: async () => ({ keys: [publicJwk] }),
  });

  const appCheckToken = await signTestJwt(privateKey, {
    iss: "https://firebaseappcheck.googleapis.com/197254768036",
    aud: ["projects/197254768036"],
    sub: "1:197254768036:android:4427b759cca729c17d8d31",
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const expiredIdToken = await signTestJwt(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: AUTHORIZED_ADMIN_UID,
    user_id: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    admin: true,
    role: "admin",
    iat: nowSec - 7200,
    exp: nowSec - 60,
    auth_time: nowSec - 7200,
  });

  const env = {
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKeyPem,
    FIREBASE_WEB_API_KEY: "test-web-api-key",
    APP_CHECK_ENFORCEMENT: "disabled", // Must NOT bypass in non-emulator production mode
  };

  const app = createWorkerApp({ fetchImpl: jwksFetch, nowSeconds: nowSec });
  const stageARoutes = [
    "/api/v1/auth/register-username",
    "/api/v1/auth/signin-username",
    "/api/v1/auth/claim-username",
    "/api/v1/auth/reset-password-username",
    "/api/v1/admin/bootstrap",
    "/api/v1/admin/verify-access",
    "/api/v1/admin/update-role",
    "/api/v1/admin/revoke-role",
    "/api/v1/admin/update-user-status",
  ];

  // 1. Missing App Check fails on ALL 9 routes even if env sets APP_CHECK_ENFORCEMENT=disabled
  for (const route of stageARoutes) {
    const res = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.1" },
        body: "{}",
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 for missing App Check on ${route}`);
    const body = await res.json();
    assert.equal(body.error.code, "unauthenticated");
  }

  // 2. Expired ID token fails on authenticated routes
  for (const route of [
    "/api/v1/auth/claim-username",
    "/api/v1/admin/bootstrap",
    "/api/v1/admin/verify-access",
    "/api/v1/admin/update-role",
    "/api/v1/admin/revoke-role",
    "/api/v1/admin/update-user-status",
  ]) {
    const res = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.2",
          "X-Firebase-AppCheck": appCheckToken,
          Authorization: `Bearer ${expiredIdToken}`,
        },
        body: "{}",
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 for expired token on ${route}`);
    const body = await res.json();
    assert.equal(body.error.code, "unauthenticated");
  }

  // 3. Invalid JSON body and non-object body return 400 invalid-argument
  const badJsonRes = await app.fetch(
    new Request("https://api.example.com/api/v1/auth/signin-username", {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "198.51.100.3",
        "X-Firebase-AppCheck": appCheckToken,
      },
      body: "{not-json",
    }),
    env
  );
  assert.equal(badJsonRes.status, 400);

  // 4. Auth rate limiter returns 429 after 20 requests within 60s window
  for (let i = 0; i < 20; i++) {
    const r = await app.fetch(
      new Request("https://api.example.com/api/v1/auth/signin-username", {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "203.0.113.55",
          "X-Firebase-AppCheck": appCheckToken,
        },
        body: JSON.stringify({ username: "", password: "" }),
      }),
      env
    );
    assert.equal(r.status, 401);
  }
  const limited = await app.fetch(
    new Request("https://api.example.com/api/v1/auth/signin-username", {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "203.0.113.55",
        "X-Firebase-AppCheck": appCheckToken,
      },
      body: JSON.stringify({ username: "", password: "" }),
    }),
    env
  );
  assert.equal(limited.status, 429);
  const limitedJson = await limited.json();
  assert.equal(limitedJson.error.code, "resource-exhausted");
});

test("Stage A failure recovery: registerWithUsername rolls back Auth user when Firestore transaction conflicts", async () => {
  const { privateKeyPem } = await createCryptoFixture();
  const config = resolveWorkerConfig({
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKeyPem,
  });

  const deletedUids = [];
  const mockIdentity = {
    getUserByEmail: async () => {
      const err = new Error("not-found");
      err.code = "not-found";
      throw err;
    },
    createUser: async ({ email, displayName }) => ({
      uid: "created_orphan_uid_1",
      email,
      displayName,
    }),
    deleteUser: async (uid) => {
      deletedUids.push(uid);
    },
  };

  const mockFirestore = {
    getDocument: async () => ({ exists: false, data: null }),
    runTransaction: async () => {
      const err = new Error("Document already exists.");
      err.code = "already-exists";
      throw err;
    },
  };

  // Transaction failure throws clean Error / ApiError and triggers Auth cleanup
  await assert.rejects(
    registerWithUsernameHandler({
      data: {
        username: "ContentionUser",
        email: "contention@example.com",
        password: "Password123!",
      },
      config,
      identityClient: mockIdentity,
      firestoreClient: {
        ...mockFirestore,
        runTransaction: async () => {
          throw new Error("Simulated transient commit failure");
        },
      },
    }),
    { code: "internal", message: "Failed to finalize account registration." }
  );
  assert.deepEqual(deletedUids, ["created_orphan_uid_1"]);
});

test("Stage A failure recovery & validation: bootstrapInitialAdmin rolls back claims on unexpected tx error & enforces guards", async () => {
  const claimCalls = [];
  const mockIdentity = {
    getUser: async () => ({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      disabled: false,
      validSince: 500,
      customClaims: { legacy: "preserved" },
    }),
    setCustomUserClaims: async (uid, claims) => {
      claimCalls.push({ uid, claims });
    },
  };

  const mockFirestore = {
    getDocument: async () => ({ exists: false, data: null }),
    runTransaction: async () => {
      throw new Error("Simulated Firestore write failure");
    },
  };

  await assert.rejects(
    bootstrapInitialAdminHandler({
      auth: {
        uid: AUTHORIZED_ADMIN_UID,
        token: { email: AUTHORIZED_ADMIN_EMAIL, auth_time: 1000 },
      },
      identityClient: mockIdentity,
      firestoreClient: mockFirestore,
    }),
    /Simulated Firestore write failure/
  );

  // Should have set claims and then rolled them back to previousClaims
  assert.equal(claimCalls.length, 2);
  assert.deepEqual(claimCalls[0].claims, { legacy: "preserved", admin: true, role: "admin" });
  assert.deepEqual(claimCalls[1].claims, { legacy: "preserved" });

  // Revoked token on bootstrap must fail cleanly
  await assert.rejects(
    bootstrapInitialAdminHandler({
      auth: {
        uid: AUTHORIZED_ADMIN_UID,
        token: { email: AUTHORIZED_ADMIN_EMAIL, auth_time: 400 },
      },
      identityClient: mockIdentity,
      firestoreClient: mockFirestore,
    }),
    { code: "unauthenticated" }
  );

  // Invalid status on updateUserAccountStatus rejects cleanly
  await assert.rejects(
    updateUserAccountStatusHandler({
      auth: {
        uid: AUTHORIZED_ADMIN_UID,
        token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin", auth_time: 1000 },
      },
      data: { targetUid: "some_user", status: "BANNED" },
      identityClient: {
        getUser: async () => ({
          uid: AUTHORIZED_ADMIN_UID,
          email: AUTHORIZED_ADMIN_EMAIL,
          emailVerified: true,
          disabled: false,
          validSince: 500,
          customClaims: { admin: true, role: "admin" },
        }),
      },
      firestoreClient: {
        getDocument: async (path) =>
          path === `usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`
            ? { exists: true, data: { uid: AUTHORIZED_ADMIN_UID } }
            : { exists: true, data: { usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER, accountStatus: "ACTIVE" } },
      },
    }),
    { code: "invalid-argument" }
  );

  // updateAdminRole with admin:true rejects cleanly
  await assert.rejects(
    updateAdminRoleHandler({
      auth: {
        uid: AUTHORIZED_ADMIN_UID,
        token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin", auth_time: 1000 },
      },
      data: { targetUid: "some_user", admin: true },
      identityClient: {
        getUser: async () => ({
          uid: AUTHORIZED_ADMIN_UID,
          email: AUTHORIZED_ADMIN_EMAIL,
          emailVerified: true,
          disabled: false,
          validSince: 500,
          customClaims: { admin: true, role: "admin" },
        }),
      },
      firestoreClient: {
        getDocument: async (path) =>
          path === `usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`
            ? { exists: true, data: { uid: AUTHORIZED_ADMIN_UID } }
            : { exists: true, data: { usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER, accountStatus: "ACTIVE" } },
      },
    }),
    { code: "permission-denied" }
  );
});
