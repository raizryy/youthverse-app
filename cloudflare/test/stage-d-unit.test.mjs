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
  updateAppSettingsHandler,
  upsertCoinPackageHandler,
  deleteCoinPackageHandler,
} from "../src/handlers/settings-packages-handlers.mjs";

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
  publicJwk.kid = "stage-d-unit-kid";
  return { privateKey, privateKeyPem, publicJwk };
}

async function signTestJwt(privateKey, payload, kid = "stage-d-unit-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

function makeMockAdminDeps() {
  const auditLogs = [];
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
    addDocument: async (col, doc) => {
      auditLogs.push({ col, doc });
      return { id: `audit_${auditLogs.length}` };
    },
    runQuery: async () => [],
  };
  return { adminAuth, adminIdentity, baseFirestore, auditLogs };
}

test("Stage D HTTP security gates: App Check, missing/expired Bearer tokens across all 3 routes", async () => {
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
    APP_CHECK_ENFORCEMENT: "strict",
  };
  const app = createWorkerApp({ fetchImpl: jwksFetch, nowSeconds: nowSec });
  const stageDRoutes = [
    "/api/v1/admin/update-app-settings",
    "/api/v1/admin/upsert-coin-package",
    "/api/v1/admin/delete-coin-package",
  ];

  for (const route of stageDRoutes) {
    const noAppCheck = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.40" },
        body: "{}",
      }),
      env
    );
    assert.equal(noAppCheck.status, 401);

    const noAuth = await app.fetch(
      new Request(`https://api.example.com${route}`, {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.41",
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
          "CF-Connecting-IP": "198.51.100.42",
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

test("Stage D validation guards: protected fields, path injection, payment contacts, coin package bounds & IDs", async () => {
  const { adminAuth, adminIdentity, baseFirestore } = makeMockAdminDeps();

  // Protected system / privilege fields rejected with permission-denied
  for (const badPayload of [
    { role: "ADMIN" },
    { admin: true },
    { updatedBy: "attacker" },
    { createdAt: 12345 },
    { apiSecret: "leak" },
    { privateKey: "pem" },
  ]) {
    await assert.rejects(
      updateAppSettingsHandler({
        auth: adminAuth,
        data: badPayload,
        identityClient: adminIdentity,
        firestoreClient: baseFirestore,
      }),
      { code: "permission-denied" }
    );
  }

  // Arbitrary paths & unknown settings fields rejected with invalid-argument
  for (const badPayload of [
    {},
    { path: "users/someone" },
    { docPath: "admins/rogue" },
    { unknownSetting: 123 },
    { kbzPayPhone: "not-a-valid-phone!@#" },
    { wavePayPhone: "12" },
    { defaultChapterCoinCost: 0 },
    { defaultChapterCoinCost: 999999 },
    { supportedLanguages: [] },
    { supportedLanguages: ["fr"] },
    { enabledCategories: ["COMICS_INVALID"] },
    { maintenanceMode: "true" },
    { minSupportedAppVersion: "bad version!!" },
  ]) {
    await assert.rejects(
      updateAppSettingsHandler({
        auth: adminAuth,
        data: badPayload,
        identityClient: adminIdentity,
        firestoreClient: baseFirestore,
      }),
      { code: "invalid-argument" }
    );
  }

  // Invalid coin package payloads
  for (const badPkg of [
    { name: "", coins: 10, priceMmk: 1000 },
    { name: "Bad Coins", coins: 0, priceMmk: 1000 },
    { name: "Float Coins", coins: 10.5, priceMmk: 1000 },
    { name: "Negative Bonus", coins: 10, bonusCoins: -1, priceMmk: 1000 },
    { name: "Zero Price", coins: 10, priceMmk: 0 },
    { name: "Huge Coins", coins: 10_000_000, priceMmk: 1000 },
    { name: "Huge Price", coins: 100, priceMmk: 999_000_000 },
    { name: "Bad Active", coins: 10, priceMmk: 1000, active: "yes" },
    { packageId: "../evil", name: "Traversal", coins: 10, priceMmk: 1000 },
    { name: "Extra Prop", coins: 10, priceMmk: 1000, coinBalance: 9999 },
  ]) {
    await assert.rejects(
      upsertCoinPackageHandler({
        auth: adminAuth,
        data: badPkg,
        identityClient: adminIdentity,
        firestoreClient: baseFirestore,
      }),
      { code: "invalid-argument" }
    );
  }

  // deleteCoinPackage invalid ID
  await assert.rejects(
    deleteCoinPackageHandler({
      auth: adminAuth,
      data: { packageId: "bad/id" },
      identityClient: adminIdentity,
      firestoreClient: baseFirestore,
    }),
    { code: "invalid-argument" }
  );
});

test("Stage D transaction rollback, contention recovery, partial settings preservation & duplicate ID guard", async () => {
  const { adminAuth, adminIdentity, baseFirestore, auditLogs } = makeMockAdminDeps();

  const store = new Map([
    [
      "appSettings/config",
      {
        appName: "YouthVerse",
        kbzPayAccountName: "Original KBZ",
        kbzPayPhone: "09123456789",
        kbzPayEnabled: true,
        wavePayAccountName: "Original Wave",
        wavePayPhone: "09987654321",
        wavePayEnabled: true,
        defaultChapterCoinCost: 25,
        supportedLanguages: ["my", "en"],
        enabledCategories: ["NOVEL", "MANGA"],
        maintenanceMode: false,
      },
    ],
  ]);

  let commitFailuresBeforeSuccess = 0;
  let abortedContentionCount = 0;

  const statefulFirestore = {
    getDocument: async (path) => {
      if (store.has(path)) return { exists: true, data: structuredClone(store.get(path)) };
      return baseFirestore.getDocument(path);
    },
    addDocument: baseFirestore.addDocument,
    runQuery: async () => [],
    runTransaction: async (fn, { maxAttempts = 5 } = {}) => {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const staged = [];
        const tx = {
          get: async (path) =>
            store.has(path)
              ? { exists: true, data: structuredClone(store.get(path)) }
              : { exists: false, data: null },
          set: (path, data) => staged.push({ op: "set", path, data }),
          update: (path, data) => staged.push({ op: "update", path, data }),
          delete: (path) => staged.push({ op: "delete", path }),
        };
        try {
          const result = await fn(tx);
          if (commitFailuresBeforeSuccess > 0) {
            commitFailuresBeforeSuccess -= 1;
            throw new Error("Simulated commit outage");
          }
          if (abortedContentionCount > 0) {
            abortedContentionCount -= 1;
            const err = new Error("ABORTED contention");
            err.isAborted = true;
            throw err;
          }
          for (const write of staged) {
            if (write.op === "set") {
              store.set(write.path, structuredClone(write.data));
            } else if (write.op === "update") {
              const cur = store.get(write.path) || {};
              store.set(write.path, { ...cur, ...structuredClone(write.data) });
            } else if (write.op === "delete") {
              store.delete(write.path);
            }
          }
          return result;
        } catch (err) {
          if (err?.isAborted && attempt < maxAttempts) continue;
          throw err;
        }
      }
      throw new Error("Exceeded maxAttempts");
    },
  };

  // 1. Outage rollback during partial settings update leaves settings untouched
  commitFailuresBeforeSuccess = 1;
  await assert.rejects(
    updateAppSettingsHandler({
      auth: adminAuth,
      data: { maintenanceMode: true, maintenanceMessage: "Upgrading servers" },
      identityClient: adminIdentity,
      firestoreClient: statefulFirestore,
    }),
    /Simulated commit outage/
  );
  assert.equal(store.get("appSettings/config").maintenanceMode, false);

  // 2. Contention retry succeeds and preserves all unspecified fields
  abortedContentionCount = 2;
  const updRes = await updateAppSettingsHandler({
    auth: adminAuth,
    data: { maintenanceMode: true, minSupportedAppVersion: "1.4.0" },
    identityClient: adminIdentity,
    firestoreClient: statefulFirestore,
  });
  assert.equal(updRes.updated, true);
  assert.equal(store.get("appSettings/config").maintenanceMode, true);
  assert.equal(store.get("appSettings/config").minSupportedAppVersion, "1.4.0");
  assert.equal(store.get("appSettings/config").kbzPayPhone, "09123456789");
  assert.equal(store.get("appSettings/config").defaultChapterCoinCost, 25);

  // 3. Duplicate packageId rejection with createOnly / mode='create' -> 409 already-exists
  const created = await upsertCoinPackageHandler({
    auth: adminAuth,
    data: { packageId: "pack_unit", mode: "create", name: "Starter", coins: 50, priceMmk: 1500 },
    identityClient: adminIdentity,
    firestoreClient: statefulFirestore,
  });
  assert.equal(created.created, true);

  await assert.rejects(
    upsertCoinPackageHandler({
      auth: adminAuth,
      data: { packageId: "pack_unit", mode: "create", name: "Duplicate", coins: 50, priceMmk: 1500 },
      identityClient: adminIdentity,
      firestoreClient: statefulFirestore,
    }),
    { code: "already-exists" }
  );

  // Audit logs recorded for settings update and package creation only (not failed attempts)
  assert.equal(auditLogs.length, 2);
  assert.equal(auditLogs[0].doc.action, "UPDATE_APP_SETTINGS");
  assert.equal(auditLogs[1].doc.action, "CREATE_COIN_PACKAGE");
});
