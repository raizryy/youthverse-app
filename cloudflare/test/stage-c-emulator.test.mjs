import { test, before, beforeEach } from "node:test";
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
import {
  SECURE_TOKEN_JWKS_URL,
  APP_CHECK_JWKS_URL,
  clearJwksCacheForTest,
} from "../src/crypto/jwt-verify.mjs";
import { clearServiceAccountCachesForTest } from "../src/crypto/service-account.mjs";
import { clearRateLimitBucketsForTest } from "../src/middleware/rate-limit.mjs";
import { FirestoreRestClient } from "../src/clients/firestore-rest.mjs";
import { IdentityToolkitClient } from "../src/clients/identity-toolkit.mjs";

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-no-project";
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const FIRESTORE_EMULATOR = process.env.FIRESTORE_EMULATOR_HOST || "";
const EMULATOR_ACTIVE = Boolean(AUTH_EMULATOR && FIRESTORE_EMULATOR);

let fixture;

function arrayBufferToPem(buffer, label) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") || b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

async function clearEmulators() {
  await fetch(`http://${AUTH_EMULATOR}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
    method: "DELETE",
  });
  await fetch(
    `http://${FIRESTORE_EMULATOR}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: "DELETE" }
  );
}

async function signJwt(privateKey, payload, kid = "stage-c-emu-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

async function makeAppCheckToken() {
  const nowSec = Math.floor(Date.now() / 1000);
  return signJwt(fixture.privateKey, {
    iss: "https://firebaseappcheck.googleapis.com/197254768036",
    aud: ["projects/197254768036"],
    sub: "1:197254768036:android:4427b759cca729c17d8d31",
    iat: nowSec - 5,
    exp: nowSec + 3600,
  });
}

async function makeIdToken({ uid, email, emailVerified = true, claims = {}, authTime = null }) {
  const nowSec = Math.floor(Date.now() / 1000);
  return signJwt(fixture.privateKey, {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: uid,
    user_id: uid,
    email,
    email_verified: emailVerified,
    ...claims,
    iat: nowSec,
    exp: nowSec + 3600,
    auth_time: authTime ?? nowSec,
  });
}

async function createAuthAccountWithUid({
  uid,
  email,
  password = "Password123!",
  displayName = "",
  emailVerified = true,
}) {
  const res = await fetch(
    `http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer owner",
      },
      body: JSON.stringify({
        localId: uid,
        email,
        password,
        displayName,
        emailVerified,
      }),
    }
  );
  assert.equal(res.ok, true);
}

async function signInEmulatorRest({ email, password }) {
  const res = await fetch(
    `http://${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-emulator-api-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  assert.equal(res.ok, true);
  return res.json();
}

before(async () => {
  if (!EMULATOR_ACTIVE) return;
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
  publicJwk.kid = "stage-c-emu-kid";

  const jwksAwareFetch = async (url, init) => {
    const strUrl = String(url);
    if (strUrl === SECURE_TOKEN_JWKS_URL || strUrl === APP_CHECK_JWKS_URL) {
      return {
        ok: true,
        headers: { get: () => "max-age=3600" },
        json: async () => ({ keys: [publicJwk] }),
      };
    }
    return globalThis.fetch(url, init);
  };

  const env = {
    FIREBASE_PROJECT_ID: PROJECT_ID,
    FIREBASE_PROJECT_NUMBER: "197254768036",
    FIREBASE_ANDROID_APP_ID: "1:197254768036:android:4427b759cca729c17d8d31",
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk-test@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKeyPem,
    FIREBASE_WEB_API_KEY: "fake-emulator-api-key",
    FIREBASE_AUTH_EMULATOR_HOST: AUTH_EMULATOR,
    FIRESTORE_EMULATOR_HOST: FIRESTORE_EMULATOR,
    APP_CHECK_ENFORCEMENT: "strict",
  };

  const config = resolveWorkerConfig(env);
  fixture = {
    privateKey,
    env,
    config,
    app: createWorkerApp({ fetchImpl: jwksAwareFetch }),
    firestore: new FirestoreRestClient(config),
    identity: new IdentityToolkitClient(config),
  };
});

beforeEach(async () => {
  if (!EMULATOR_ACTIVE) return;
  clearJwksCacheForTest();
  clearServiceAccountCachesForTest();
  clearRateLimitBucketsForTest();
  await clearEmulators();
});

async function callEndpoint(path, body = {}, { appCheck = null, bearer = null, ip = "198.51.100.88" } = {}) {
  const headers = {
    "Content-Type": "application/json",
    "CF-Connecting-IP": ip,
  };
  if (appCheck !== false) {
    headers["X-Firebase-AppCheck"] = appCheck ?? (await makeAppCheckToken());
  }
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  const res = await fixture.app.fetch(
    new Request(`https://api.youthverse.test${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    fixture.env
  );
  const json = await res.json();
  return { status: res.status, json };
}

async function seedAccountsAndCatalog() {
  await createAuthAccountWithUid({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    displayName: AUTHORIZED_ADMIN_USERNAME,
    emailVerified: true,
  });
  await fixture.identity.setCustomUserClaims(AUTHORIZED_ADMIN_UID, { admin: true, role: "admin" });
  await fixture.firestore.setDocument(`usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`, {
    uid: AUTHORIZED_ADMIN_UID,
    username: AUTHORIZED_ADMIN_USERNAME,
    usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
  });
  await fixture.firestore.setDocument(`users/${AUTHORIZED_ADMIN_UID}`, {
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    username: AUTHORIZED_ADMIN_USERNAME,
    usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
    role: "ADMIN",
    accountStatus: "ACTIVE",
    coinBalance: 0,
  });

  await createAuthAccountWithUid({
    uid: "reader_c1",
    email: "readerc1@example.com",
    displayName: "ReaderC1",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/reader_c1", {
    uid: "reader_c1",
    email: "readerc1@example.com",
    username: "ReaderC1",
    usernameLower: "readerc1",
    role: "USER",
    accountStatus: "ACTIVE",
    coinBalance: 0,
  });

  await createAuthAccountWithUid({
    uid: "rogue_c1",
    email: "roguec1@example.com",
    emailVerified: true,
  });
  await fixture.identity.setCustomUserClaims("rogue_c1", { admin: true, role: "admin" });

  await fixture.firestore.setDocument("coinPackages/pack_100", {
    name: "100 Coins + 10 Bonus",
    coins: 100,
    bonusCoins: 10,
    priceMmk: 3000,
    active: true,
    sortOrder: 1,
  });
  await fixture.firestore.setDocument("coinPackages/pack_inactive", {
    name: "Retired Pack",
    coins: 50,
    bonusCoins: 0,
    priceMmk: 1500,
    active: false,
    sortOrder: 2,
  });

  const adminToken = await makeIdToken({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });
  const readerToken = await makeIdToken({
    uid: "reader_c1",
    email: "readerc1@example.com",
    emailVerified: true,
  });
  const rogueToken = await makeIdToken({
    uid: "rogue_c1",
    email: "roguec1@example.com",
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });

  return { adminToken, readerToken, rogueToken };
}

test(
  "Stage C Emulator: approvePaymentOrder & rejectPaymentOrder security, package/amount/receipt checks, concurrency & duplicate protection",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken, rogueToken } = await seedAccountsAndCatalog();

    // 1. Unauthorized admin callers blocked -> 403
    for (const route of [
      "/api/v1/admin/approve-payment-order",
      "/api/v1/admin/reject-payment-order",
      "/api/v1/admin/update-user-coins",
    ]) {
      assert.equal((await callEndpoint(route, {}, { bearer: readerToken })).status, 403);
      assert.equal((await callEndpoint(route, {}, { bearer: rogueToken })).status, 403);
    }

    // 2. Valid KBZPay pending order -> concurrent double-approval credits coins STRICTLY ONCE
    await fixture.firestore.setDocument("orders/order_valid_1", {
      userId: "reader_c1",
      packageId: "pack_100",
      packageName: "100 Coins + 10 Bonus",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-112233",
      receiptImageUrl: "https://res.cloudinary.com/do95w9n91/image/upload/v1/r1.jpg",
      status: "PENDING",
    });

    const [appA, appB] = await Promise.all([
      callEndpoint(
        "/api/v1/admin/approve-payment-order",
        { orderId: "order_valid_1", reviewNote: "Verified", coinsGranted: 999999 },
        { bearer: adminToken, ip: "198.51.100.89" }
      ),
      callEndpoint(
        "/api/v1/admin/approve-payment-order",
        { orderId: "order_valid_1", reviewNote: "Verified" },
        { bearer: adminToken, ip: "198.51.100.90" }
      ),
    ]);

    const statuses = [appA.status, appB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 412]);
    const winner = appA.status === 200 ? appA.json : appB.json;
    assert.equal(winner.approved, true);
    assert.equal(winner.coinsGranted, 110); // Ignored tampered client coinsGranted=999999
    assert.equal(winner.balanceBefore, 0);
    assert.equal(winner.balanceAfter, 110);

    // Sequential duplicate approval & rejecting an approved order both fail -> 412
    const seqDup = await callEndpoint(
      "/api/v1/admin/approve-payment-order",
      { orderId: "order_valid_1" },
      { bearer: adminToken }
    );
    assert.equal(seqDup.status, 412);

    const rejectApproved = await callEndpoint(
      "/api/v1/admin/reject-payment-order",
      { orderId: "order_valid_1", reviewNote: "Too late" },
      { bearer: adminToken }
    );
    assert.equal(rejectApproved.status, 412);

    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 110);
    const ledgerApprove = await fixture.firestore.getDocument("transactions/order_order_valid_1");
    assert.equal(ledgerApprove.exists, true);
    assert.equal(ledgerApprove.data.type, "PAYMENT_TOPUP");
    assert.equal(ledgerApprove.data.amountCoins, 110);

    // 3. Reject valid pending order -> balance stays 110, cannot be approved afterward -> 412
    await fixture.firestore.setDocument("orders/order_reject_2", {
      userId: "reader_c1",
      packageId: "pack_100",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "WAVEPAY",
      referenceId: "WAVE-FAKE",
      status: "PENDING",
    });
    const rejRes = await callEndpoint(
      "/api/v1/admin/reject-payment-order",
      { orderId: "order_reject_2", reviewNote: "Receipt reference mismatch" },
      { bearer: adminToken }
    );
    assert.equal(rejRes.status, 200);
    assert.equal(rejRes.json.rejected, true);
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 110);
    assert.equal((await fixture.firestore.getDocument("orders/order_reject_2")).data.reviewNote, "Receipt reference mismatch");
    assert.equal((await fixture.firestore.getDocument("transactions/order_order_reject_2")).data.type, "PAYMENT_REJECTED");

    const approveRejected = await callEndpoint(
      "/api/v1/admin/approve-payment-order",
      { orderId: "order_reject_2" },
      { bearer: adminToken }
    );
    assert.equal(approveRejected.status, 412);
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 110);

    // 4. Invalid payment amount, invalid/missing/inactive package, missing receipt reference -> 412
    await fixture.firestore.setDocument("orders/order_bad_amt", {
      userId: "reader_c1",
      packageId: "pack_100",
      coinsGranted: 110,
      amountMmk: 100, // Tampered price (package priceMmk is 3000)
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-TAMPER",
      status: "PENDING",
    });
    assert.equal(
      (await callEndpoint("/api/v1/admin/approve-payment-order", { orderId: "order_bad_amt" }, { bearer: adminToken })).status,
      412
    );

    await fixture.firestore.setDocument("orders/order_no_receipt", {
      userId: "reader_c1",
      packageId: "pack_100",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "", // Missing receipt reference
      status: "PENDING",
    });
    assert.equal(
      (await callEndpoint("/api/v1/admin/approve-payment-order", { orderId: "order_no_receipt" }, { bearer: adminToken })).status,
      412
    );

    await fixture.firestore.setDocument("orders/order_missing_pkg", {
      userId: "reader_c1",
      packageId: "pack_does_not_exist",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-OK",
      status: "PENDING",
    });
    assert.equal(
      (await callEndpoint("/api/v1/admin/approve-payment-order", { orderId: "order_missing_pkg" }, { bearer: adminToken })).status,
      412
    );

    await fixture.firestore.setDocument("orders/order_inactive_pkg", {
      userId: "reader_c1",
      packageId: "pack_inactive",
      coinsGranted: 50,
      amountMmk: 1500,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-INACT",
      status: "PENDING",
    });
    assert.equal(
      (await callEndpoint("/api/v1/admin/approve-payment-order", { orderId: "order_inactive_pkg" }, { bearer: adminToken })).status,
      412
    );
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 110);
  }
);

test(
  "Stage C Emulator: updateUserCoins idempotency, concurrency & negative balance + unlockPremiumChapter + Firestore rules boundaries",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken } = await seedAccountsAndCatalog();

    // Seed series & chapters (one premium TEXT, one premium IMAGE, one free TEXT, one unpublished)
    await fixture.firestore.setDocument("content/series_fin", {
      title: "Financial Test Series",
      author: "Author",
      contentType: "NOVEL",
      published: true,
      visibility: true,
      publishedChapterCount: 3,
    });
    await fixture.firestore.setDocument("content/series_fin/chapters/chap_prem_1", {
      contentId: "series_fin",
      chapterNumber: 1,
      title: "Premium Chapter 1",
      contentType: "TEXT",
      textContent: "",
      imageUrls: [],
      published: true,
      isPremium: true,
      coinCost: 35,
    });
    await fixture.firestore.setDocument("content/series_fin/chapterBodies/chap_prem_1", {
      contentId: "series_fin",
      chapterId: "chap_prem_1",
      textContent: "Secret Paid Chapter 1 Body",
      imageUrls: [],
    });
    await fixture.firestore.setDocument("content/series_fin/chapters/chap_prem_2", {
      contentId: "series_fin",
      chapterNumber: 2,
      title: "Premium Chapter 2",
      contentType: "IMAGE",
      textContent: "",
      imageUrls: [],
      published: true,
      isPremium: true,
      coinCost: 40,
    });
    await fixture.firestore.setDocument("content/series_fin/chapterBodies/chap_prem_2", {
      contentId: "series_fin",
      chapterId: "chap_prem_2",
      textContent: "",
      imageUrls: ["https://res.cloudinary.com/do95w9n91/image/upload/v1/p1.webp"],
    });
    await fixture.firestore.setDocument("content/series_fin/chapters/chap_free", {
      contentId: "series_fin",
      chapterNumber: 3,
      title: "Free Chapter",
      contentType: "TEXT",
      textContent: "Public Free Prose",
      imageUrls: [],
      published: true,
      isPremium: false,
      coinCost: 0,
    });
    await fixture.firestore.setDocument("content/series_fin/chapters/chap_draft", {
      contentId: "series_fin",
      chapterNumber: 4,
      title: "Unpublished VIP",
      contentType: "TEXT",
      textContent: "",
      imageUrls: [],
      published: false,
      isPremium: true,
      coinCost: 10,
    });
    await fixture.firestore.setDocument("content/series_fin/chapterBodies/chap_draft", {
      contentId: "series_fin",
      chapterId: "chap_draft",
      textContent: "Draft Leak Forbidden",
      imageUrls: [],
    });

    // 1. updateUserCoins: idempotency replay & conflicting key rejection
    const credit1 = await callEndpoint(
      "/api/v1/admin/update-user-coins",
      {
        targetUid: "reader_c1",
        deltaCoins: 50,
        reason: "Welcome reward",
        idempotencyKey: "adj_welcome_001",
      },
      { bearer: adminToken }
    );
    assert.equal(credit1.status, 200);
    assert.equal(credit1.json.idempotentReplay, false);
    assert.equal(credit1.json.balanceAfter, 50);

    // Identical replay -> 200 idempotentReplay: true, balance stays 50!
    const creditReplay = await callEndpoint(
      "/api/v1/admin/update-user-coins",
      {
        targetUid: "reader_c1",
        deltaCoins: 50,
        reason: "Welcome reward",
        idempotencyKey: "adj_welcome_001",
      },
      { bearer: adminToken }
    );
    assert.equal(creditReplay.status, 200);
    assert.equal(creditReplay.json.idempotentReplay, true);
    assert.equal(creditReplay.json.balanceAfter, 50);
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 50);

    // Same idempotencyKey with different amount -> 409 already-exists!
    const creditConflict = await callEndpoint(
      "/api/v1/admin/update-user-coins",
      {
        targetUid: "reader_c1",
        deltaCoins: 100,
        reason: "Welcome reward",
        idempotencyKey: "adj_welcome_001",
      },
      { bearer: adminToken }
    );
    assert.equal(creditConflict.status, 409);

    // Concurrent distinct coin updates -> atomic serialized balance (50 + 20 + 30 - 10 = 90)
    const concurrentCredits = await Promise.all([
      callEndpoint(
        "/api/v1/admin/update-user-coins",
        { targetUid: "reader_c1", deltaCoins: 20, reason: "Bonus A", idempotencyKey: "adj_conc_a" },
        { bearer: adminToken, ip: "198.51.100.91" }
      ),
      callEndpoint(
        "/api/v1/admin/update-user-coins",
        { targetUid: "reader_c1", deltaCoins: 30, reason: "Bonus B", idempotencyKey: "adj_conc_b" },
        { bearer: adminToken, ip: "198.51.100.92" }
      ),
      callEndpoint(
        "/api/v1/admin/update-user-coins",
        { targetUid: "reader_c1", deltaCoins: -10, reason: "Correction C", idempotencyKey: "adj_conc_c" },
        { bearer: adminToken, ip: "198.51.100.93" }
      ),
    ]);
    for (const res of concurrentCredits) {
      assert.equal(res.status, 200);
    }
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 90);

    // Negative balance prevention -> 412, balance stays 90
    const overdraft = await callEndpoint(
      "/api/v1/admin/update-user-coins",
      { targetUid: "reader_c1", deltaCoins: -91, reason: "Overdraft", idempotencyKey: "adj_overdraft" },
      { bearer: adminToken }
    );
    assert.equal(overdraft.status, 412);
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 90);

    // 2. Live Firestore rules block client direct reads of chapterBodies, coinBalance edits, transactions & unlockedChapters writes
    const clientAuth = await signInEmulatorRest({
      email: "readerc1@example.com",
      password: "Password123!",
    });
    const clientHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${clientAuth.idToken}`,
    };

    const preUnlockBodyRead = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/content/series_fin/chapterBodies/chap_prem_1`,
      { method: "GET", headers: clientHeaders }
    );
    assert.equal(preUnlockBodyRead.status, 403);

    const directUnlockWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/reader_c1/unlockedChapters/series_fin_chap_prem_1`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({ fields: { coinCost: { integerValue: "0" } } }),
      }
    );
    assert.equal(directUnlockWrite.status, 403);

    const directTxWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/transactions/forged_tx`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({ fields: { amountCoins: { integerValue: "500" } } }),
      }
    );
    assert.equal(directTxWrite.status, 403);

    // 3. Free chapter unlock charges 0 coins and returns public prose
    const freeRes = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_free" },
      { bearer: readerToken }
    );
    assert.equal(freeRes.status, 200);
    assert.equal(freeRes.json.coinCost, 0);
    assert.equal(freeRes.json.balanceAfter, 90);
    assert.equal(freeRes.json.textContent, "Public Free Prose");

    // 4. Unpublished chapter rejected -> 404 and does NOT leak body
    const draftRes = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_draft" },
      { bearer: readerToken }
    );
    assert.equal(draftRes.status, 404);
    assert.equal(JSON.stringify(draftRes.json).includes("Draft Leak Forbidden"), false);

    // 5. Concurrent premium chapter purchases of SAME chap_prem_1 (cost 35) -> charged ONLY ONCE (90 -> 55)
    const [unlock1a, unlock1b] = await Promise.all([
      callEndpoint(
        "/api/v1/coins/unlock-chapter",
        { contentId: "series_fin", chapterId: "chap_prem_1" },
        { bearer: readerToken, ip: "198.51.100.94" }
      ),
      callEndpoint(
        "/api/v1/coins/unlock-chapter",
        { contentId: "series_fin", chapterId: "chap_prem_1" },
        { bearer: readerToken, ip: "198.51.100.95" }
      ),
    ]);
    assert.equal(unlock1a.status, 200);
    assert.equal(unlock1b.status, 200);
    assert.equal(unlock1a.json.balanceAfter, 55);
    assert.equal(unlock1b.json.balanceAfter, 55);
    assert.equal(unlock1a.json.textContent, "Secret Paid Chapter 1 Body");
    assert.equal(unlock1b.json.textContent, "Secret Paid Chapter 1 Body");
    assert.equal([unlock1a.json.alreadyUnlocked, unlock1b.json.alreadyUnlocked].sort().join(","), "false,true");
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 55);

    // Post-unlock direct Firestore read of chapterBodies/chap_prem_1 now succeeds -> 200!
    const postUnlockBodyRead = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/content/series_fin/chapterBodies/chap_prem_1`,
      { method: "GET", headers: clientHeaders }
    );
    assert.equal(postUnlockBodyRead.status, 200);

    // 6. Purchase chap_prem_2 (cost 40): 55 -> 15 coins, returns protected imageUrls
    const unlock2 = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_prem_2" },
      { bearer: readerToken }
    );
    assert.equal(unlock2.status, 200);
    assert.equal(unlock2.json.balanceAfter, 15);
    assert.deepEqual(unlock2.json.imageUrls, [
      "https://res.cloudinary.com/do95w9n91/image/upload/v1/p1.webp",
    ]);

    // 7. Insufficient coins on a 3rd premium chapter (cost 30 while balance = 15) -> 412 & NO body leak!
    await fixture.firestore.setDocument("content/series_fin/chapters/chap_prem_3", {
      contentId: "series_fin",
      chapterNumber: 5,
      title: "Expensive Chapter",
      contentType: "TEXT",
      textContent: "",
      imageUrls: [],
      published: true,
      isPremium: true,
      coinCost: 30,
    });
    await fixture.firestore.setDocument("content/series_fin/chapterBodies/chap_prem_3", {
      contentId: "series_fin",
      chapterId: "chap_prem_3",
      textContent: "Too Expensive Secret",
      imageUrls: [],
    });

    const insufficientRes = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_prem_3" },
      { bearer: readerToken }
    );
    assert.equal(insufficientRes.status, 412);
    assert.equal(JSON.stringify(insufficientRes.json).includes("Too Expensive Secret"), false);
    assert.equal((await fixture.firestore.getDocument("users/reader_c1")).data.coinBalance, 15);

    // 8. Repeat call on already-unlocked chap_prem_1 with low balance (15 < 35) STILL succeeds without charging!
    const replayUnlock = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_prem_1" },
      { bearer: readerToken }
    );
    assert.equal(replayUnlock.status, 200);
    assert.equal(replayUnlock.json.alreadyUnlocked, true);
    assert.equal(replayUnlock.json.balanceAfter, 15);
    assert.equal(replayUnlock.json.textContent, "Secret Paid Chapter 1 Body");

    // 9. Restricted & disabled account rejection on unlockPremiumChapter -> 403 & NO body leak!
    await fixture.firestore.updateDocument("users/reader_c1", { accountStatus: "RESTRICTED" });
    const restrictedUnlock = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_prem_1" },
      { bearer: readerToken }
    );
    assert.equal(restrictedUnlock.status, 403);
    assert.equal(JSON.stringify(restrictedUnlock.json).includes("Secret Paid Chapter 1 Body"), false);

    await fixture.firestore.updateDocument("users/reader_c1", { accountStatus: "ACTIVE" });
    await fixture.identity.updateUser("reader_c1", { disabled: true });
    const disabledUnlock = await callEndpoint(
      "/api/v1/coins/unlock-chapter",
      { contentId: "series_fin", chapterId: "chap_prem_1" },
      { bearer: readerToken }
    );
    assert.equal(disabledUnlock.status, 403);
  }
);
