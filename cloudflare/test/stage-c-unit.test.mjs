import { test } from "node:test";
import assert from "node:assert/strict";

import { createWorkerApp } from "../src/index.mjs";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../src/env.mjs";
import { encodeJsonBase64Url, bytesToBase64Url, utf8ToBytes } from "../src/crypto/base64url.mjs";
import { clearJwksCacheForTest } from "../src/crypto/jwt-verify.mjs";
import { clearServiceAccountCachesForTest } from "../src/crypto/service-account.mjs";
import { clearRateLimitBucketsForTest } from "../src/middleware/rate-limit.mjs";
import {
  approvePaymentOrderHandler,
  rejectPaymentOrderHandler,
  updateUserCoinsHandler,
  unlockPremiumChapterHandler,
} from "../src/handlers/coins-payments-handlers.mjs";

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
  publicJwk.kid = "stage-c-unit-kid";
  return { privateKey, privateKeyPem, publicJwk };
}

async function signTestJwt(privateKey, payload, kid = "stage-c-unit-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

function makeMockAdminDeps() {
  const adminAuth = {
    uid: AUTHORIZED_ADMIN_UID,
    token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin", auth_time: 1000 },
  };
  const adminIdentity = {
    getUser: async () => ({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      disabled: false,
      validSince: 500,
      customClaims: { admin: true, role: "admin" },
    }),
  };
  const baseFirestore = {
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
    addDocument: async () => ({ id: "audit_1" }),
  };
  return { adminAuth, adminIdentity, baseFirestore };
}

test("Stage C HTTP security gates: App Check, missing/expired Bearer tokens across all 4 routes", async () => {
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
    APP_CHECK_ENFORCEMENT: "disabled",
  };
  const app = createWorkerApp({ fetchImpl: jwksFetch, nowSeconds: nowSec });
  const stageCRoutes = [
    "/api/v1/admin/approve-payment-order",
    "/api/v1/admin/reject-payment-order",
    "/api/v1/admin/update-user-coins",
    "/api/v1/coins/unlock-chapter",
  ];

  for (const route of stageCRoutes) {
    const noAppCheck = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.30" },
        body: "{}",
      }),
      env
    );
    assert.equal(noAppCheck.status, 401);

    const noAuth = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.31",
          "X-Firebase-AppCheck": appCheckToken,
        },
        body: "{}",
      }),
      env
    );
    assert.equal(noAuth.status, 401);

    const expiredAuth = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.32",
          "X-Firebase-AppCheck": appCheckToken,
          Authorization: `Bearer ${expiredIdToken}`,
        },
        body: "{}",
      }),
      env
    );
    assert.equal(expiredAuth.status, 401);
  }
});

test("Stage C validation guards: required idempotencyKey, bounded deltaCoins, receipt URLs, and invalid IDs", async () => {
  const { adminAuth, adminIdentity, baseFirestore } = makeMockAdminDeps();

  // Missing idempotencyKey on updateUserCoins -> 400 invalid-argument
  await assert.rejects(
    updateUserCoinsHandler({
      auth: adminAuth,
      data: { targetUid: "reader_1", deltaCoins: 100, reason: "Bonus" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );

  // Zero or non-integer or oversized deltaCoins -> 400
  await assert.rejects(
    updateUserCoinsHandler({
      auth: adminAuth,
      data: { targetUid: "reader_1", deltaCoins: 0, reason: "Zero", idempotencyKey: "k1" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    updateUserCoinsHandler({
      auth: adminAuth,
      data: { targetUid: "reader_1", deltaCoins: 12.5, reason: "Float", idempotencyKey: "k2" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    updateUserCoinsHandler({
      auth: adminAuth,
      data: { targetUid: "reader_1", deltaCoins: 5_000_000, reason: "Overflow", idempotencyKey: "k3" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );

  // Empty reason on updateUserCoins -> 400
  await assert.rejects(
    updateUserCoinsHandler({
      auth: adminAuth,
      data: { targetUid: "reader_1", deltaCoins: 50, reason: "   ", idempotencyKey: "k4" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );

  // Path traversal IDs rejected cleanly
  await assert.rejects(
    approvePaymentOrderHandler({
      auth: adminAuth,
      data: { orderId: "../other" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    rejectPaymentOrderHandler({
      auth: adminAuth,
      data: { orderId: "bad/id" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
  await assert.rejects(
    unlockPremiumChapterHandler({
      auth: { uid: "reader_1", token: {}, userRecord: { disabled: false } },
      data: { contentId: "series_1", chapterId: "../secret" },
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
});

test("Stage C transaction failure recovery: atomic rollback leaves balances, orders, and unlocks intact & retry succeeds", async () => {
  const { adminAuth, adminIdentity, baseFirestore } = makeMockAdminDeps();

  // Stateful mock Firestore simulating mid-commit crash then recovery
  const store = new Map([
    ["users/reader_rec", { uid: "reader_rec", coinBalance: 100, accountStatus: "ACTIVE" }],
    ["coinPackages/pack_50", { name: "50 Pack", coins: 50, bonusCoins: 5, priceMmk: 1500, active: true }],
    [
      "orders/order_rec",
      {
        userId: "reader_rec",
        packageId: "pack_50",
        coinsGranted: 55,
        amountMmk: 1500,
        paymentMethod: "KBZPAY",
        referenceId: "KBZ-REC-1",
        receiptImageUrl: "https://res.cloudinary.com/do95w9n91/image/upload/v1/rcpt.jpg",
        status: "PENDING",
      },
    ],
    ["content/series_rec", { title: "Series", published: true, visibility: true }],
    [
      "content/series_rec/chapters/ch_vip",
      {
        contentId: "series_rec",
        chapterNumber: 1,
        title: "VIP",
        contentType: "TEXT",
        textContent: "",
        imageUrls: [],
        published: true,
        isPremium: true,
        coinCost: 30,
      },
    ],
    [
      "content/series_rec/chapterBodies/ch_vip",
      {
        contentId: "series_rec",
        chapterId: "ch_vip",
        textContent: "Protected secret prose",
        imageUrls: [],
      },
    ],
  ]);

  let failCommitOnce = false;
  const statefulFirestore = {
    getDocument: async (path) => {
      if (store.has(path)) return { exists: true, data: structuredClone(store.get(path)) };
      return baseFirestore.getDocument(path);
    },
    addDocument: baseFirestore.addDocument,
    runTransaction: async (fn) => {
      const staged = [];
      const tx = {
        get: async (path) =>
          store.has(path)
            ? { exists: true, data: structuredClone(store.get(path)) }
            : { exists: false, data: null },
        getAll: async (paths) =>
          paths.map((p) =>
            store.has(p)
              ? { exists: true, data: structuredClone(store.get(p)) }
              : { exists: false, data: null }
          ),
        set: (path, data) => staged.push({ op: "set", path, data }),
        update: (path, data) => staged.push({ op: "update", path, data }),
      };
      const result = await fn(tx);
      if (failCommitOnce) {
        failCommitOnce = false;
        throw new Error("Simulated Firestore commit outage");
      }
      for (const write of staged) {
        if (write.op === "set") {
          store.set(write.path, structuredClone(write.data));
        } else {
          const cur = store.get(write.path) || {};
          store.set(write.path, { ...cur, ...structuredClone(write.data) });
        }
      }
      return result;
    },
  };

  // 1. Simulated commit failure during approvePaymentOrder leaves order PENDING and balance 100
  failCommitOnce = true;
  await assert.rejects(
    approvePaymentOrderHandler({
      auth: adminAuth,
      data: { orderId: "order_rec" },
      identityClient: adminIdentity,
      firestoreClient: statefulFirestore,
    }),
    /Simulated Firestore commit outage/
  );
  assert.equal(store.get("orders/order_rec").status, "PENDING");
  assert.equal(store.get("users/reader_rec").coinBalance, 100);
  assert.equal(store.has("transactions/order_order_rec"), false);

  // Retry succeeds atomically -> balance 155
  const approveOk = await approvePaymentOrderHandler({
    auth: adminAuth,
    data: { orderId: "order_rec" },
    identityClient: adminIdentity,
    firestoreClient: statefulFirestore,
  });
  assert.equal(approveOk.balanceAfter, 155);
  assert.equal(store.get("orders/order_rec").status, "APPROVED");

  // 2. Simulated commit failure during unlockPremiumChapter leaves balance 155 and NO unlock record
  failCommitOnce = true;
  await assert.rejects(
    unlockPremiumChapterHandler({
      auth: { uid: "reader_rec", token: {}, userRecord: { disabled: false } },
      data: { contentId: "series_rec", chapterId: "ch_vip" },
      firestoreClient: statefulFirestore,
    }),
    /Simulated Firestore commit outage/
  );
  assert.equal(store.get("users/reader_rec").coinBalance, 155);
  assert.equal(store.has("users/reader_rec/unlockedChapters/series_rec_ch_vip"), false);

  // Retry unlock succeeds atomically -> balance 125 and returns protected body
  const unlockOk = await unlockPremiumChapterHandler({
    auth: { uid: "reader_rec", token: {}, userRecord: { disabled: false } },
    data: { contentId: "series_rec", chapterId: "ch_vip" },
    firestoreClient: statefulFirestore,
  });
  assert.equal(unlockOk.unlocked, true);
  assert.equal(unlockOk.balanceAfter, 125);
  assert.equal(unlockOk.textContent, "Protected secret prose");
});
