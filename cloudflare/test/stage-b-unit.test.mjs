import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createWorkerApp } from "../src/index.mjs";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
  resolveWorkerConfig,
} from "../src/env.mjs";
import { encodeJsonBase64Url, bytesToBase64Url, utf8ToBytes } from "../src/crypto/base64url.mjs";
import { clearJwksCacheForTest } from "../src/crypto/jwt-verify.mjs";
import { clearServiceAccountCachesForTest } from "../src/crypto/service-account.mjs";
import { clearRateLimitBucketsForTest } from "../src/middleware/rate-limit.mjs";
import {
  createCloudinaryUploadSignatureHandler,
  createPaymentReceiptUploadSignatureHandler,
} from "../src/handlers/media-handlers.mjs";
import {
  createSeriesHandler,
  updateSeriesHandler,
  deleteSeriesCascade,
  createChapterHandler,
  updateChapterHandler,
  deleteChapterHandler,
} from "../src/handlers/catalog-handlers.mjs";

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
  publicJwk.kid = "stage-b-unit-kid";
  return { privateKey, privateKeyPem, publicJwk };
}

async function signTestJwt(privateKey, payload, kid = "stage-b-unit-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

function makeMockAdminDeps() {
  const auditLogs = [];
  const adminIdentity = {
    getUser: async (uid) => ({
      uid,
      email: uid === AUTHORIZED_ADMIN_UID ? AUTHORIZED_ADMIN_EMAIL : "reader@example.com",
      emailVerified: true,
      disabled: false,
      validSince: 500,
      customClaims:
        uid === AUTHORIZED_ADMIN_UID ? { admin: true, role: "admin" } : { admin: false, role: "user" },
    }),
  };
  const adminAuth = {
    uid: AUTHORIZED_ADMIN_UID,
    token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin", auth_time: 1000 },
  };
  const adminFirestore = {
    auditLogs,
    getDocument: async (path) => {
      if (path === `usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`) {
        return { exists: true, data: { uid: AUTHORIZED_ADMIN_UID } };
      }
      if (path === `users/${AUTHORIZED_ADMIN_UID}`) {
        return {
          exists: true,
          data: { usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER, accountStatus: "ACTIVE" },
        };
      }
      return { exists: false, data: null };
    },
    addDocument: async (col, data) => {
      auditLogs.push({ col, data });
      return { id: `log_${auditLogs.length}` };
    },
  };
  return { adminAuth, adminIdentity, adminFirestore, auditLogs };
}

test("Stage B HTTP security gates: App Check, expired/invalid tokens, and strict JSON validation across all 8 routes", async () => {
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
    CLOUDINARY_API_KEY: "test_cloudinary_key",
    CLOUDINARY_API_SECRET: "test_cloudinary_secret_value",
    APP_CHECK_ENFORCEMENT: "disabled", // Must be ignored in non-emulator production mode
  };

  const app = createWorkerApp({ fetchImpl: jwksFetch, nowSeconds: nowSec });
  const stageBRoutes = [
    "/api/v1/media/cloudinary-upload-signature",
    "/api/v1/media/payment-receipt-signature",
    "/api/v1/admin/create-series",
    "/api/v1/admin/update-series",
    "/api/v1/admin/delete-series",
    "/api/v1/admin/create-chapter",
    "/api/v1/admin/update-chapter",
    "/api/v1/admin/delete-chapter",
  ];

  // 1. Missing App Check rejected with 401 on all 8 endpoints
  for (const route of stageBRoutes) {
    const res = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.20" },
        body: "{}",
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 for missing App Check on ${route}`);
  }

  // 2. Missing Bearer token rejected with 401 on all 8 endpoints
  for (const route of stageBRoutes) {
    const res = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.21",
          "X-Firebase-AppCheck": appCheckToken,
        },
        body: "{}",
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 for missing Bearer token on ${route}`);
  }

  // 3. Expired ID token rejected with 401 on all 8 endpoints
  for (const route of stageBRoutes) {
    const res = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.22",
          "X-Firebase-AppCheck": appCheckToken,
          Authorization: `Bearer ${expiredIdToken}`,
        },
        body: "{}",
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 for expired ID token on ${route}`);
  }

  // 4. Forged/malformed Bearer token rejected with 401
  const forgedRes = await app.fetch(
    new Request("https://api.example.com/api/v1/admin/create-series", {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "198.51.100.23",
        "X-Firebase-AppCheck": appCheckToken,
        Authorization: "Bearer not.a.jwt",
      },
      body: "{}",
    }),
    env
  );
  assert.equal(forgedRes.status, 401);
});

test("Stage B Cloudinary signature validation: parameter sanitization, expiration, folder locks, and secret protection", async () => {
  const { adminAuth, adminIdentity, adminFirestore, auditLogs } = makeMockAdminDeps();
  const nowSec = 1731670000;
  const secret = "unit_test_cloudinary_secret_999";
  const config = resolveWorkerConfig({
    CLOUDINARY_API_KEY: "unit_test_key",
    CLOUDINARY_API_SECRET: secret,
  });

  // Valid admin cover signature + deterministic SHA-1 check
  const signed = await createCloudinaryUploadSignatureHandler({
    auth: adminAuth,
    data: { folder: "youthverse/covers", resourceType: "image", timestamp: nowSec, publicId: "yv_cover_custom_01" },
    config,
    identityClient: adminIdentity,
    firestoreClient: adminFirestore,
    deps: { nowSeconds: nowSec },
  });
  const expectedSig = createHash("sha1")
    .update(`folder=youthverse/covers&public_id=yv_cover_custom_01&timestamp=${nowSec}${secret}`)
    .digest("hex");
  assert.equal(signed.signature, expectedSig);
  assert.equal(signed.cloudName, "do95w9n91");
  assert.equal(signed.expiresAt, nowSec + 3600);
  assert.equal(JSON.stringify(signed).includes(secret), false);
  assert.equal(auditLogs.length, 1);

  // Reject unsupported folders, traversal, invalid resourceType, expired/future timestamps, traversal publicId
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/payments" },
      config,
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/covers/../secrets" },
      config,
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/covers", resourceType: "raw" },
      config,
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/covers", timestamp: nowSec - 600 },
      config,
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/covers", publicId: "yv_bad/../../path" },
      config,
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "invalid-argument" }
  );

  // Missing Cloudinary secret -> 412 failed-precondition without leaking details
  await assert.rejects(
    createCloudinaryUploadSignatureHandler({
      auth: adminAuth,
      data: { folder: "youthverse/chapters" },
      config: resolveWorkerConfig({}),
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
      deps: { nowSeconds: nowSec },
    }),
    { code: "failed-precondition" }
  );

  // Payment receipt signature: regular active user succeeds ONLY for youthverse/payments
  const readerReceipt = await createPaymentReceiptUploadSignatureHandler({
    auth: { uid: "reader_uid_1", token: {} },
    data: {},
    config,
    identityClient: adminIdentity,
    firestoreClient: {
      getDocument: async () => ({ exists: true, data: { accountStatus: "ACTIVE" } }),
    },
    deps: { nowSeconds: nowSec },
  });
  assert.equal(readerReceipt.folder, "youthverse/payments");
  assert.ok(readerReceipt.publicId.startsWith("yv_rcpt_"));
  assert.equal(JSON.stringify(readerReceipt).includes(secret), false);

  // Regular user requesting admin catalog folder on payment-receipt endpoint -> 403 permission-denied
  await assert.rejects(
    createPaymentReceiptUploadSignatureHandler({
      auth: { uid: "reader_uid_1", token: {} },
      data: { folder: "youthverse/covers" },
      config,
      identityClient: adminIdentity,
      firestoreClient: {
        getDocument: async () => ({ exists: true, data: { accountStatus: "ACTIVE" } }),
      },
      deps: { nowSeconds: nowSec },
    }),
    { code: "permission-denied" }
  );
});

test("Stage B catalog validation, transaction contention retry, and resumable deletion failure recovery", async () => {
  const { adminAuth, adminIdentity, adminFirestore, auditLogs } = makeMockAdminDeps();

  // 1. Validate URL scheme injection & field validation on series & chapters
  await assert.rejects(
    createSeriesHandler({
      auth: adminAuth,
      data: {
        title: "Bad Cover Series",
        author: "Author",
        contentType: "NOVEL",
        coverUrl: "javascript:alert(1)",
      },
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
    }),
    { code: "invalid-argument" }
  );

  await assert.rejects(
    createChapterHandler({
      auth: adminAuth,
      data: {
        contentId: "series_1",
        chapterNumber: 1,
        title: "Premium 0-coin bug",
        contentType: "TEXT",
        textContent: "Body",
        isPremium: true,
        coinCost: 0,
      },
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
    }),
    { code: "invalid-argument" }
  );

  await assert.rejects(
    updateSeriesHandler({
      auth: adminAuth,
      data: {
        contentId: "../bad_id",
        title: "Title",
        author: "Author",
      },
      identityClient: adminIdentity,
      firestoreClient: adminFirestore,
    }),
    { code: "invalid-argument" }
  );

  // 2. Transaction conflict handling in createChapterHandler & deleteChapterHandler
  let txAttempts = 0;
  const conflictFirestore = {
    ...adminFirestore,
    runTransaction: async (fn) => {
      txAttempts += 1;
      const err = new Error("Transaction contention detected.");
      err.code = "failed-precondition";
      err.status = 409;
      err.isAborted = true;
      throw err;
    },
  };
  await assert.rejects(
    createChapterHandler({
      auth: adminAuth,
      data: {
        contentId: "series_1",
        chapterNumber: 1,
        title: "Ch 1",
        contentType: "TEXT",
        textContent: "Hello world",
      },
      identityClient: adminIdentity,
      firestoreClient: conflictFirestore,
    }),
    { code: "failed-precondition" }
  );
  assert.equal(txAttempts, 1);

  await assert.rejects(
    updateChapterHandler({
      auth: adminAuth,
      data: {
        contentId: "series_1",
        chapterId: "chap_1",
        chapterNumber: 1,
        title: "Ch 1",
        contentType: "TEXT",
        textContent: "Hello world",
      },
      identityClient: adminIdentity,
      firestoreClient: conflictFirestore,
    }),
    { code: "failed-precondition" }
  );

  await assert.rejects(
    deleteChapterHandler({
      auth: adminAuth,
      data: { contentId: "series_1", chapterId: "chap_1" },
      identityClient: adminIdentity,
      firestoreClient: conflictFirestore,
    }),
    { code: "failed-precondition" }
  );

  // 3. Resumable deletion failure recovery: parent doc stays intact until ALL child docs delete cleanly
  const docs = new Map([
    ["content/series_recover", { title: "Recover Me" }],
    ["content/series_recover/chapters/ch1", { contentId: "series_recover" }],
    ["comments/c1", { contentId: "series_recover" }],
  ]);
  let failBatchOnce = true;

  const recoveryFirestore = {
    getDocument: async (path) =>
      docs.has(path) ? { exists: true, data: docs.get(path) } : { exists: false, data: null },
    runQuery: async ({ structuredQuery, parentDocPath }) => {
      const colId = structuredQuery.from[0].collectionId;
      const matches = [];
      for (const [key] of docs.entries()) {
        if (parentDocPath && key.startsWith(`${parentDocPath}/${colId}/`)) {
          matches.push({ name: `projects/demo/databases/(default)/documents/${key}` });
        } else if (!parentDocPath && key.startsWith(`${colId}/`)) {
          matches.push({ name: `projects/demo/databases/(default)/documents/${key}` });
        }
      }
      return matches;
    },
    batchDeleteDocumentNames: async (names) => {
      if (failBatchOnce) {
        failBatchOnce = false;
        throw new Error("Simulated transient network drop mid-cascade");
      }
      for (const fullName of names) {
        const rel = fullName.split("/documents/")[1];
        docs.delete(rel);
      }
      return names.length;
    },
    deleteDocument: async (path) => {
      docs.delete(path);
    },
    addDocument: async (col, data) => {
      auditLogs.push({ col, data });
      return { id: `log_${auditLogs.length}` };
    },
  };

  // Attempt 1 fails mid-cascade; parent content doc must STILL exist for retryability
  await assert.rejects(
    deleteSeriesCascade({
      actorUid: AUTHORIZED_ADMIN_UID,
      contentId: "series_recover",
      firestoreClient: recoveryFirestore,
    }),
    /Simulated transient network drop/
  );
  assert.equal(docs.has("content/series_recover"), true);
  assert.equal(docs.has("content/series_recover/chapters/ch1"), true);

  // Retry succeeds cleanly and removes parent + all children
  const retryRes = await deleteSeriesCascade({
    actorUid: AUTHORIZED_ADMIN_UID,
    contentId: "series_recover",
    firestoreClient: recoveryFirestore,
  });
  assert.equal(retryRes.deleted, true);
  assert.equal(retryRes.deletedRefsCount, 2);
  assert.equal(docs.size, 0);
});
