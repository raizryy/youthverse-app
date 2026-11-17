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

async function signJwt(privateKey, payload, kid = "stage-d-emu-kid") {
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
  publicJwk.kid = "stage-d-emu-kid";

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

async function callEndpoint(path, body = {}, { appCheck = null, bearer = null, ip = "198.51.100.77" } = {}) {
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

async function seedAdminAndReader() {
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
    uid: "reader_d1",
    email: "readerd1@example.com",
    displayName: "ReaderD1",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/reader_d1", {
    uid: "reader_d1",
    email: "readerd1@example.com",
    username: "ReaderD1",
    usernameLower: "readerd1",
    role: "USER",
    accountStatus: "ACTIVE",
    coinBalance: 0,
  });

  await createAuthAccountWithUid({
    uid: "rogue_d1",
    email: "rogued1@example.com",
    emailVerified: true,
  });
  await fixture.identity.setCustomUserClaims("rogue_d1", { admin: true, role: "admin" });

  const adminToken = await makeIdToken({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });
  const readerToken = await makeIdToken({
    uid: "reader_d1",
    email: "readerd1@example.com",
    emailVerified: true,
  });
  const rogueToken = await makeIdToken({
    uid: "rogue_d1",
    email: "rogued1@example.com",
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });

  await createAuthAccountWithUid({
    uid: "restricted_d1",
    email: "restrictedd1@example.com",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/restricted_d1", {
    uid: "restricted_d1",
    email: "restrictedd1@example.com",
    username: "RestrictedD1",
    usernameLower: "restrictedd1",
    role: "USER",
    accountStatus: "RESTRICTED",
    coinBalance: 0,
  });
  const restrictedToken = await makeIdToken({
    uid: "restricted_d1",
    email: "restrictedd1@example.com",
    emailVerified: true,
  });

  return { adminToken, readerToken, rogueToken, restrictedToken };
}

test(
  "Stage D Emulator: updateAppSettings authorization, partial merge preservation, validation, and audit logging",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken, rogueToken, restrictedToken } = await seedAdminAndReader();

    // 1. App Check rejection -> 401; unauthorized non-admin, restricted, or spoofed rogue admin -> 403
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { maintenanceMode: false }, { appCheck: false, bearer: adminToken })).status,
      401
    );
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { maintenanceMode: false }, { bearer: readerToken })).status,
      403
    );
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { maintenanceMode: false }, { bearer: restrictedToken })).status,
      403
    );
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { maintenanceMode: false }, { bearer: rogueToken })).status,
      403
    );

    // 2. Full settings initialization
    const initRes = await callEndpoint(
      "/api/v1/admin/update-app-settings",
      {
        appName: "YouthVerse",
        appDescription: "Myanmar Novels & Comics Platform",
        kbzPayAccountName: "Aizel Pay",
        kbzPayPhone: "09 777 888 999",
        kbzPayEnabled: true,
        wavePayAccountName: "Aizel Wave",
        wavePayPhone: "+959111222333",
        wavePayEnabled: true,
        paymentContactInfo: "Support Telegram: @youthverse_support",
        defaultChapterCoinCost: 25,
        supportedLanguages: ["my", "en"],
        enabledCategories: ["NOVEL", "MANGA", "MANHWA"],
        maintenanceMode: false,
        minSupportedAppVersion: "1.2.0",
        minSupportedVersionCode: 12,
      },
      { bearer: adminToken }
    );
    assert.equal(initRes.status, 200);
    assert.equal(initRes.json.updated, true);

    // 3. Partial settings update preserves all unspecified values
    const partialRes = await callEndpoint(
      "/api/v1/admin/update-app-settings",
      {
        maintenanceMode: true,
        maintenanceMessage: "Scheduled database backup in progress",
        defaultChapterCoinCost: 30,
      },
      { bearer: adminToken }
    );
    assert.equal(partialRes.status, 200);
    const storedConfig = await fixture.firestore.getDocument("appSettings/config");
    assert.equal(storedConfig.exists, true);
    assert.equal(storedConfig.data.maintenanceMode, true);
    assert.equal(storedConfig.data.maintenanceMessage, "Scheduled database backup in progress");
    assert.equal(storedConfig.data.defaultChapterCoinCost, 30);
    assert.equal(storedConfig.data.kbzPayAccountName, "Aizel Pay");
    assert.equal(storedConfig.data.kbzPayPhone, "09 777 888 999");
    assert.equal(storedConfig.data.wavePayPhone, "+959111222333");
    assert.equal(storedConfig.data.minSupportedAppVersion, "1.2.0");
    assert.equal(storedConfig.data.updatedBy, AUTHORIZED_ADMIN_UID);

    // 4. Invalid fields & protected privilege tampering fail and do not overwrite stored config
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { role: "SUPERADMIN" }, { bearer: adminToken })).status,
      403
    );
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { path: "admins/other" }, { bearer: adminToken })).status,
      400
    );
    assert.equal(
      (await callEndpoint("/api/v1/admin/update-app-settings", { kbzPayPhone: "invalid_phone" }, { bearer: adminToken })).status,
      400
    );

    // 5. Verify admin audit logs recorded settings updates without exposing secrets
    const audits = await fixture.firestore.runQuery({
      structuredQuery: {
        from: [{ collectionId: "adminAuditLogs" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "action" },
            op: "EQUAL",
            value: { stringValue: "UPDATE_APP_SETTINGS" },
          },
        },
      },
    });
    assert.equal(audits.length, 2);
    assert.equal(audits[0].data.actorUid, AUTHORIZED_ADMIN_UID);
    assert.equal(JSON.stringify(audits).includes("PRIVATE KEY"), false);
  }
);

test(
  "Stage D Emulator: Coin Package CRUD, pending order pricing compatibility with Phase 3C, safe deletion & historical preservation",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken, rogueToken } = await seedAdminAndReader();

    // 1. Unauthorized package operations -> 403
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/upsert-coin-package",
          { name: "Rogue", coins: 10, priceMmk: 500 },
          { bearer: readerToken }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/delete-coin-package",
          { packageId: "any_pkg" },
          { bearer: rogueToken }
        )
      ).status,
      403
    );

    // 2. Create package with explicit ID + auto-generated ID + reject duplicate createOnly ID
    const createExplicit = await callEndpoint(
      "/api/v1/admin/upsert-coin-package",
      {
        packageId: "pack_std",
        mode: "create",
        name: "Standard 100",
        coins: 100,
        bonusCoins: 10,
        priceMmk: 3000,
        active: true,
        sortOrder: 1,
      },
      { bearer: adminToken }
    );
    assert.equal(createExplicit.status, 200);
    assert.equal(createExplicit.json.created, true);
    assert.equal(createExplicit.json.packageId, "pack_std");

    const dupCreate = await callEndpoint(
      "/api/v1/admin/upsert-coin-package",
      {
        packageId: "pack_std",
        mode: "create",
        name: "Standard Duplicate",
        coins: 100,
        priceMmk: 3000,
      },
      { bearer: adminToken }
    );
    assert.equal(dupCreate.status, 409);

    const createAuto = await callEndpoint(
      "/api/v1/admin/upsert-coin-package",
      {
        name: "Unused Mini Pack",
        coins: 20,
        bonusCoins: 0,
        priceMmk: 800,
        active: true,
        sortOrder: 2,
      },
      { bearer: adminToken }
    );
    assert.equal(createAuto.status, 200);
    const unusedPkgId = createAuto.json.packageId;
    assert.ok(unusedPkgId.length >= 10);

    // 3. Reader submits PENDING order under old pricing (3000 MMK / 110 coins)
    await fixture.firestore.setDocument("orders/order_pre_update", {
      userId: "reader_d1",
      packageId: "pack_std",
      packageName: "Standard 100",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-PRE-1",
      status: "PENDING",
      createdAt: new Date(Date.now() - 2000),
      updatedAt: new Date(Date.now() - 2000),
    });

    // Admin updates pack_std pricing to 4500 MMK / 150+25 coins
    const updatePkg = await callEndpoint(
      "/api/v1/admin/upsert-coin-package",
      {
        packageId: "pack_std",
        name: "Standard Updated",
        coins: 150,
        bonusCoins: 25,
        priceMmk: 4500,
        active: true,
        sortOrder: 1,
      },
      { bearer: adminToken }
    );
    assert.equal(updatePkg.status, 200);
    assert.equal(updatePkg.json.updated, true);
    assert.equal(updatePkg.json.pendingOrdersRetained, 1);

    // Original pending order retains original terms & wasn't modified silently
    const preOrderSnap = await fixture.firestore.getDocument("orders/order_pre_update");
    assert.equal(preOrderSnap.data.amountMmk, 3000);
    assert.equal(preOrderSnap.data.coinsGranted, 110);

    // Deleting a package with PENDING orders is BLOCKED (412)
    const blockedDelete = await callEndpoint(
      "/api/v1/admin/delete-coin-package",
      { packageId: "pack_std" },
      { bearer: adminToken }
    );
    assert.equal(blockedDelete.status, 412);
    assert.equal((await fixture.firestore.getDocument("coinPackages/pack_std")).exists, true);

    // An order forged AFTER the price update with old price (3000 MMK) MUST be rejected -> 412
    await fixture.firestore.setDocument("orders/order_post_update_stale", {
      userId: "reader_d1",
      packageId: "pack_std",
      packageName: "Standard 100",
      coinsGranted: 110,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-STALE-2",
      status: "PENDING",
      createdAt: new Date(Date.now() + 5000),
      updatedAt: new Date(Date.now() + 5000),
    });
    const rejectStale = await callEndpoint(
      "/api/v1/admin/approve-payment-order",
      { orderId: "order_post_update_stale" },
      { bearer: adminToken }
    );
    assert.equal(rejectStale.status, 412);

    // Phase 3C approvePaymentOrder STILL approves the legitimate pre-update PENDING order at 110 coins!
    const approvePreUpdate = await callEndpoint(
      "/api/v1/admin/approve-payment-order",
      { orderId: "order_pre_update", reviewNote: "Honored prior price" },
      { bearer: adminToken }
    );
    assert.equal(approvePreUpdate.status, 200);
    assert.equal(approvePreUpdate.json.coinsGranted, 110);
    assert.equal(approvePreUpdate.json.amountMmk, 3000);
    assert.equal((await fixture.firestore.getDocument("users/reader_d1")).data.coinBalance, 110);

    // Reject the stale post-update order so no pending orders remain on pack_std
    const rejectPendingStale = await callEndpoint(
      "/api/v1/admin/reject-payment-order",
      { orderId: "order_post_update_stale", reviewNote: "Outdated package price" },
      { bearer: adminToken }
    );
    assert.equal(rejectPendingStale.status, 200);

    // 4. Now deleting pack_std (which has APPROVED & REJECTED historical orders) SOFT-DEACTIVATES instead of erasing reference
    const softDeleteRes = await callEndpoint(
      "/api/v1/admin/delete-coin-package",
      { packageId: "pack_std" },
      { bearer: adminToken }
    );
    assert.equal(softDeleteRes.status, 200);
    assert.equal(softDeleteRes.json.deleted, true);
    assert.equal(softDeleteRes.json.softDeleted, true);
    assert.equal(softDeleteRes.json.historicalOrdersPreserved, 2);

    const archivedPkg = await fixture.firestore.getDocument("coinPackages/pack_std");
    assert.equal(archivedPkg.exists, true);
    assert.equal(archivedPkg.data.active, false);
    assert.equal(archivedPkg.data.archived, true);

    // Historical orders & transaction ledger remain untouched and readable even via client Firestore rules
    const histOrder = await fixture.firestore.getDocument("orders/order_pre_update");
    assert.equal(histOrder.exists, true);
    assert.equal(histOrder.data.status, "APPROVED");
    const histTx = await fixture.firestore.getDocument("transactions/order_order_pre_update");
    assert.equal(histTx.exists, true);
    assert.equal(histTx.data.amountCoins, 110);

    const readerSession = await signInEmulatorRest({
      email: "readerd1@example.com",
      password: "Password123!",
    });
    const readerHeaders = { Authorization: `Bearer ${readerSession.idToken}` };
    const deactivatedPkgClientRead = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/coinPackages/pack_std`,
      { headers: readerHeaders }
    );
    assert.equal(deactivatedPkgClientRead.status, 403);
    const readerHistTxRead = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/transactions/order_order_pre_update`,
      { headers: readerHeaders }
    );
    assert.equal(readerHistTxRead.status, 200);

    // Explicitly deactivating a package via upsertCoinPackage hides it too while keeping history intact
    const explicitDeactivate = await callEndpoint(
      "/api/v1/admin/upsert-coin-package",
      {
        packageId: unusedPkgId,
        name: "Unused Mini Pack",
        coins: 20,
        bonusCoins: 0,
        priceMmk: 800,
        active: false,
        sortOrder: 2,
      },
      { bearer: adminToken }
    );
    assert.equal(explicitDeactivate.status, 200);
    assert.equal(explicitDeactivate.json.active, false);

    // 5. Hard-deleting an unused package (0 orders) removes it completely; deleting again -> 404
    const hardDeleteRes = await callEndpoint(
      "/api/v1/admin/delete-coin-package",
      { packageId: unusedPkgId },
      { bearer: adminToken }
    );
    assert.equal(hardDeleteRes.status, 200);
    assert.equal(hardDeleteRes.json.softDeleted, false);
    assert.equal((await fixture.firestore.getDocument(`coinPackages/${unusedPkgId}`)).exists, false);

    const missingDelete = await callEndpoint(
      "/api/v1/admin/delete-coin-package",
      { packageId: "does_not_exist_pkg" },
      { bearer: adminToken }
    );
    assert.equal(missingDelete.status, 404);

    // 6. Verify admin audit trail captured package create, update, deactivate, and delete
    const allAudits = await fixture.firestore.runQuery({
      structuredQuery: {
        from: [{ collectionId: "adminAuditLogs" }],
      },
    });
    const actions = new Set(allAudits.map((a) => a.data.action));
    assert.equal(actions.has("CREATE_COIN_PACKAGE"), true);
    assert.equal(actions.has("UPDATE_COIN_PACKAGE"), true);
    assert.equal(actions.has("DEACTIVATE_COIN_PACKAGE"), true);
    assert.equal(actions.has("DELETE_COIN_PACKAGE"), true);
  }
);
