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
import { deleteContentCascadeHandler } from "../src/handlers/content-cascade-handlers.mjs";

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
  publicJwk.kid = "stage-e-unit-kid";
  return { privateKey, privateKeyPem, publicJwk };
}

async function signTestJwt(privateKey, payload, kid = "stage-e-unit-kid") {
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
  };
  return { adminAuth, adminIdentity, baseFirestore, auditLogs };
}

test("Stage E HTTP security gates: App Check, missing/invalid/revoked/non-admin/restricted callers", async () => {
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

  const revokedAdminToken = await signTestJwt(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: AUTHORIZED_ADMIN_UID,
    user_id: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    email_verified: true,
    admin: true,
    role: "admin",
    iat: nowSec - 100,
    exp: nowSec + 3600,
    auth_time: nowSec - 100,
  });

  const rogueAdminToken = await signTestJwt(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: "rogue_uid_999",
    user_id: "rogue_uid_999",
    email: "rogue@example.com",
    email_verified: true,
    admin: true,
    role: "admin",
    iat: nowSec,
    exp: nowSec + 3600,
    auth_time: nowSec,
  });

  const restrictedUserToken = await signTestJwt(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: "restricted_user_1",
    user_id: "restricted_user_1",
    email: "restricted@example.com",
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 3600,
    auth_time: nowSec,
  });

  const mockIdentity = {
    getUser: async (uid) => {
      if (uid === AUTHORIZED_ADMIN_UID) {
        return {
          uid,
          email: AUTHORIZED_ADMIN_EMAIL,
          emailVerified: true,
          disabled: false,
          validSince: nowSec, // auth_time is nowSec - 100 -> revoked!
          customClaims: { admin: true, role: "admin" },
        };
      }
      if (uid === "restricted_user_1") {
        return {
          uid,
          email: "restricted@example.com",
          emailVerified: true,
          disabled: false,
          validSince: nowSec - 300,
          customClaims: {},
        };
      }
      return {
        uid,
        email: "rogue@example.com",
        emailVerified: true,
        disabled: false,
        validSince: nowSec - 300,
        customClaims: { admin: true, role: "admin" },
      };
    },
  };

  const mockFirestore = {
    getDocument: async (path) => {
      if (path === "users/restricted_user_1") {
        return { exists: true, data: { accountStatus: "RESTRICTED" } };
      }
      if (path === `users/${AUTHORIZED_ADMIN_UID}`) {
        return { exists: true, data: { accountStatus: "ACTIVE", usernameLower: "aizel" } };
      }
      if (path === "users/rogue_uid_999") {
        return { exists: true, data: { accountStatus: "ACTIVE" } };
      }
      if (path === "usernames/aizel") {
        return { exists: true, data: { uid: AUTHORIZED_ADMIN_UID } };
      }
      return { exists: false, data: null };
    },
  };

  const env = {
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKeyPem,
    APP_CHECK_ENFORCEMENT: "strict",
  };
  const app = createWorkerApp({
    fetchImpl: jwksFetch,
    nowSeconds: nowSec,
    identityClient: mockIdentity,
    firestoreClient: mockFirestore,
  });

  const route = "https://api.example.com/api/v1/admin/delete-content-cascade";

  // Missing App Check -> 401
  assert.equal(
    (
      await app.fetch(
        new Request(route, {
          method: "POST",
          headers: { "CF-Connecting-IP": "198.51.100.10" },
          body: JSON.stringify({ contentId: "series_1" }),
        }),
        env
      )
    ).status,
    401
  );

  // Missing Bearer -> 401
  assert.equal(
    (
      await app.fetch(
        new Request(route, {
          method: "POST",
          headers: {
            "CF-Connecting-IP": "198.51.100.11",
            "X-Firebase-AppCheck": appCheckToken,
          },
          body: JSON.stringify({ contentId: "series_1" }),
        }),
        env
      )
    ).status,
    401
  );

  // Revoked admin token -> 401
  assert.equal(
    (
      await app.fetch(
        new Request(route, {
          method: "POST",
          headers: {
            "CF-Connecting-IP": "198.51.100.12",
            "X-Firebase-AppCheck": appCheckToken,
            Authorization: `Bearer ${revokedAdminToken}`,
          },
          body: JSON.stringify({ contentId: "series_1" }),
        }),
        env
      )
    ).status,
    401
  );

  // Restricted ordinary user -> 403
  assert.equal(
    (
      await app.fetch(
        new Request(route, {
          method: "POST",
          headers: {
            "CF-Connecting-IP": "198.51.100.13",
            "X-Firebase-AppCheck": appCheckToken,
            Authorization: `Bearer ${restrictedUserToken}`,
          },
          body: JSON.stringify({ contentId: "series_1" }),
        }),
        env
      )
    ).status,
    403
  );

  // Spoofed rogue admin -> 403
  assert.equal(
    (
      await app.fetch(
        new Request(route, {
          method: "POST",
          headers: {
            "CF-Connecting-IP": "198.51.100.14",
            "X-Firebase-AppCheck": appCheckToken,
            Authorization: `Bearer ${rogueAdminToken}`,
          },
          body: JSON.stringify({ contentId: "series_1" }),
        }),
        env
      )
    ).status,
    403
  );
});

test("Stage E input validation: bad contentId, body type, scope/path injection, invalid jobId & cursor", async () => {
  const { adminAuth, adminIdentity, baseFirestore } = makeMockAdminDeps();

  for (const badBody of [
    null,
    [],
    {},
    { contentId: "../users/victim" },
    { contentId: "ok_id", path: "users/victim" },
    { contentId: "ok_id", scope: ["users"] },
    { contentId: "ok_id", collections: ["users"] },
    { contentId: "ok_id", jobId: "del_content_other" },
    { contentId: "ok_id", cursor: "tampered-cursor" },
    { contentId: "ok_id", chunkSize: 0 },
    { contentId: "ok_id", chunkSize: 9999 },
    { contentId: "ok_id", maxDocuments: 0 },
    { contentId: "ok_id", maxDocuments: 50000 },
  ]) {
    await assert.rejects(
      deleteContentCascadeHandler({
        auth: adminAuth,
        data: badBody,
        identityClient: adminIdentity,
        firestoreClient: baseFirestore,
      }),
      { code: "invalid-argument" }
    );
  }
});

test("Stage E bounded chunks, mid-cascade retryable failure, cursor preservation, idempotency & no false COMPLETED", async () => {
  const { adminAuth, adminIdentity, baseFirestore, auditLogs } = makeMockAdminDeps();

  const docs = new Map([
    ["content/series_e_unit", { title: "Unit Cascade Series", published: true, visibility: true }],
    ["content/series_e_unit/chapters/ch1", { contentId: "series_e_unit" }],
    ["content/series_e_unit/chapters/ch2", { contentId: "series_e_unit" }],
    ["content/series_e_unit/chapterBodies/ch1", { contentId: "series_e_unit" }],
    ["comments/c1", { contentId: "series_e_unit" }],
    ["comments/c2", { contentId: "series_e_unit" }],
    ["comments/c3", { contentId: "series_e_unit" }],
    ["reviews/r1", { contentId: "series_e_unit" }],
    ["users/reader_1/library/series_e_unit", { contentId: "series_e_unit" }],
    ["users/reader_1/history/series_e_unit", { contentId: "series_e_unit" }],
    ["users/reader_1/unlockedChapters/series_e_unit_ch1", { contentId: "series_e_unit" }],
  ]);

  let failNextBatchDelete = false;
  let clockMs = 1_700_000_000_000;

  const mockFirestore = {
    getDocument: async (path) => {
      if (docs.has(path)) return { exists: true, data: structuredClone(docs.get(path)) };
      return baseFirestore.getDocument(path);
    },
    addDocument: baseFirestore.addDocument,
    updateDocument: async (path, patch) => {
      const cur = docs.get(path) || {};
      docs.set(path, { ...cur, ...structuredClone(patch) });
    },
    runTransaction: async (fn) => {
      const staged = [];
      const tx = {
        get: async (path) =>
          docs.has(path)
            ? { exists: true, data: structuredClone(docs.get(path)) }
            : { exists: false, data: null },
        getAll: async (paths) =>
          paths.map((p) =>
            docs.has(p)
              ? { exists: true, data: structuredClone(docs.get(p)) }
              : { exists: false, data: null }
          ),
        set: (path, val) => staged.push({ op: "set", path, val }),
        update: (path, val) => staged.push({ op: "update", path, val }),
        delete: (path) => staged.push({ op: "delete", path }),
      };
      const result = await fn(tx);
      for (const w of staged) {
        if (w.op === "set") docs.set(w.path, structuredClone(w.val));
        else if (w.op === "update") docs.set(w.path, { ...(docs.get(w.path) || {}), ...structuredClone(w.val) });
        else if (w.op === "delete") docs.delete(w.path);
      }
      return result;
    },
    runQuery: async ({ parentDocPath, structuredQuery }) => {
      const colId = structuredQuery.from[0].collectionId;
      const limit = structuredQuery.limit || 100;
      const startAfterName = structuredQuery.startAt?.values?.[0]?.referenceValue || "";
      const prefix = "projects/demo/databases/(default)/documents/";
      const matching = [];

      for (const [path, data] of docs.entries()) {
        if (parentDocPath) {
          if (!path.startsWith(`${parentDocPath}/${colId}/`)) continue;
        } else if (structuredQuery.from[0].allDescendants) {
          if (!path.includes(`/${colId}/`) || data.contentId !== "series_e_unit") continue;
        } else {
          if (!path.startsWith(`${colId}/`) || data.contentId !== "series_e_unit") continue;
        }
        const fullName = `${prefix}${path}`;
        if (!startAfterName || fullName > startAfterName) {
          matching.push({ name: fullName, data: structuredClone(data) });
        }
      }
      matching.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return matching.slice(0, limit);
    },
    batchDeleteDocumentNames: async (names) => {
      if (failNextBatchDelete) {
        failNextBatchDelete = false;
        throw new Error("Simulated Firestore batch outage");
      }
      for (const n of names) {
        const rel = n.split("/documents/")[1];
        docs.delete(rel);
      }
      return names.length;
    },
  };

  // 1. Bounded first call (maxDocuments: 2, chunkSize: 2) -> IN_PROGRESS, NOT COMPLETED, parent STILL exists!
  const step1 = await deleteContentCascadeHandler({
    auth: adminAuth,
    data: { contentId: "series_e_unit", chunkSize: 2, maxDocuments: 2 },
    identityClient: adminIdentity,
    firestoreClient: mockFirestore,
    deps: { nowMs: clockMs },
  });
  assert.equal(step1.status, "IN_PROGRESS");
  assert.equal(step1.deleted, false);
  assert.equal(step1.completed, false);
  assert.equal(step1.hasMore, true);
  assert.ok(step1.cursor);
  assert.equal(docs.has("content/series_e_unit"), true);
  assert.equal(docs.get("content/series_e_unit").deleting, true);
  // Initiation audit log written, NO completed audit log yet
  assert.equal(auditLogs.some((l) => l.doc.action === "DELETE_CONTENT_CASCADE_STARTED"), true);
  assert.equal(auditLogs.some((l) => l.doc.action === "DELETE_CONTENT_CASCADE_COMPLETED"), false);

  // 2. Tampered cursor rejected cleanly -> 400 invalid-argument
  await assert.rejects(
    deleteContentCascadeHandler({
      auth: adminAuth,
      data: { contentId: "series_e_unit", cursor: "v1.eyJzIjoiY29tbWVudHMiLCJkIjoieCJ9" },
      identityClient: adminIdentity,
      firestoreClient: mockFirestore,
      deps: { nowMs: clockMs },
    }),
    { code: "invalid-argument" }
  );

  // 3. Simulated transient failure on next batch -> throws 503 with FAILED_RETRYABLE, cursor preserved!
  failNextBatchDelete = true;
  const cursorBeforeFail = step1.cursor;
  let caughtErr;
  try {
    await deleteContentCascadeHandler({
      auth: adminAuth,
      data: { contentId: "series_e_unit", cursor: cursorBeforeFail, chunkSize: 2, maxDocuments: 2 },
      identityClient: adminIdentity,
      firestoreClient: mockFirestore,
      deps: { nowMs: clockMs },
    });
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr);
  assert.equal(caughtErr.code, "unavailable");
  assert.equal(caughtErr.details.status, "FAILED_RETRYABLE");
  assert.equal(caughtErr.details.retryable, true);
  assert.equal(caughtErr.details.cursor, cursorBeforeFail);
  assert.equal(docs.get("deletionJobs/content_series_e_unit").status, "FAILED_RETRYABLE");
  assert.equal(docs.get("deletionJobs/content_series_e_unit").cursor, cursorBeforeFail);

  // 4. Resume from preserved checkpoint and complete full cascade
  const done = await deleteContentCascadeHandler({
    auth: adminAuth,
    data: { contentId: "series_e_unit", cursor: cursorBeforeFail, chunkSize: 50, maxDocuments: 100 },
    identityClient: adminIdentity,
    firestoreClient: mockFirestore,
    deps: { nowMs: clockMs },
  });
  assert.equal(done.status, "COMPLETED");
  assert.equal(done.deleted, true);
  assert.equal(done.completed, true);
  assert.equal(done.alreadyCompleted, false);
  assert.equal(docs.has("content/series_e_unit"), false);
  assert.equal(auditLogs.some((l) => l.doc.action === "DELETE_CONTENT_CASCADE_COMPLETED"), true);

  // 5. Idempotent duplicate request after COMPLETED returns 200 alreadyCompleted without error
  const dup = await deleteContentCascadeHandler({
    auth: adminAuth,
    data: { contentId: "series_e_unit" },
    identityClient: adminIdentity,
    firestoreClient: mockFirestore,
    deps: { nowMs: clockMs },
  });
  assert.equal(dup.status, "COMPLETED");
  assert.equal(dup.deleted, true);
  assert.equal(dup.alreadyCompleted, true);
});
