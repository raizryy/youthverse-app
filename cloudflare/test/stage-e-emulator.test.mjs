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

async function signJwt(privateKey, payload, kid = "stage-e-emu-kid") {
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
  publicJwk.kid = "stage-e-emu-kid";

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

async function callEndpoint(path, body = {}, { appCheck = null, bearer = null, ip = "198.51.100.55" } = {}) {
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

async function seedActors() {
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
    uid: "reader_e1",
    email: "readere1@example.com",
    displayName: "ReaderE1",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/reader_e1", {
    uid: "reader_e1",
    email: "readere1@example.com",
    username: "ReaderE1",
    usernameLower: "readere1",
    role: "USER",
    accountStatus: "ACTIVE",
    coinBalance: 250,
  });

  await createAuthAccountWithUid({
    uid: "reader_e2",
    email: "readere2@example.com",
    displayName: "ReaderE2",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/reader_e2", {
    uid: "reader_e2",
    email: "readere2@example.com",
    username: "ReaderE2",
    usernameLower: "readere2",
    role: "USER",
    accountStatus: "ACTIVE",
    coinBalance: 50,
  });

  const adminToken = await makeIdToken({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });
  const readerToken = await makeIdToken({
    uid: "reader_e1",
    email: "readere1@example.com",
    emailVerified: true,
  });

  return { adminToken, readerToken };
}

test(
  "Stage E Emulator: full cascade scope, unrelated preservation, non-admin rejection & idempotent repeat",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken } = await seedActors();

    // Create target & unrelated series via Worker endpoints
    await callEndpoint(
      "/api/v1/admin/create-series",
      { contentId: "series_target", title: "Target To Delete", author: "A1" },
      { bearer: adminToken }
    );
    await callEndpoint(
      "/api/v1/admin/create-series",
      { contentId: "series_keep", title: "Keep Unrelated", author: "A2" },
      { bearer: adminToken }
    );
    await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_target",
        chapterId: "ch_prem",
        chapterNumber: 1,
        title: "VIP",
        contentType: "TEXT",
        textContent: "Secret VIP Body",
        isPremium: true,
        coinCost: 20,
      },
      { bearer: adminToken }
    );
    await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_keep",
        chapterId: "ch_keep",
        chapterNumber: 1,
        title: "Keep Free",
        contentType: "TEXT",
        textContent: "Keep Body",
      },
      { bearer: adminToken }
    );

    // Seed target social, library, history, unlockedChapters & historical order/transaction
    await fixture.firestore.setDocument("comments/cmt_t1", { contentId: "series_target", userId: "reader_e1", text: "c1" });
    await fixture.firestore.setDocument("comments/cmt_keep", { contentId: "series_keep", userId: "reader_e1", text: "keep" });
    await fixture.firestore.setDocument("reviews/rev_t1", { contentId: "series_target", userId: "reader_e1", rating: 5 });
    await fixture.firestore.setDocument("reviews/rev_keep", { contentId: "series_keep", userId: "reader_e1", rating: 4 });
    await fixture.firestore.setDocument("users/reader_e1/library/series_target", { contentId: "series_target", userId: "reader_e1" });
    await fixture.firestore.setDocument("users/reader_e2/library/series_target", { contentId: "series_target", userId: "reader_e2" });
    await fixture.firestore.setDocument("users/reader_e1/library/series_keep", { contentId: "series_keep", userId: "reader_e1" });
    await fixture.firestore.setDocument("users/reader_e1/history/series_target", { contentId: "series_target", userId: "reader_e1", chapterId: "ch_prem" });
    await fixture.firestore.setDocument("users/reader_e1/history/series_keep", { contentId: "series_keep", userId: "reader_e1", chapterId: "ch_keep" });
    await fixture.firestore.setDocument("users/reader_e1/unlockedChapters/series_target_ch_prem", { contentId: "series_target", chapterId: "ch_prem" });
    await fixture.firestore.setDocument("transactions/tx_hist_keep", { userId: "reader_e1", type: "CHAPTER_UNLOCK", amountCoins: -20, contentId: "series_target", chapterId: "ch_prem" });

    // Non-admin blocked -> 403
    assert.equal(
      (await callEndpoint("/api/v1/admin/delete-content-cascade", { contentId: "series_target" }, { bearer: readerToken })).status,
      403
    );
    // Missing content -> 404
    assert.equal(
      (await callEndpoint("/api/v1/admin/delete-content-cascade", { contentId: "missing_xyz" }, { bearer: adminToken })).status,
      404
    );

    // Small full cascade completes cleanly
    const delRes = await callEndpoint(
      "/api/v1/admin/delete-content-cascade",
      { contentId: "series_target" },
      { bearer: adminToken }
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.status, "COMPLETED");
    assert.equal(delRes.json.deleted, true);

    // All target docs removed
    for (const removedPath of [
      "content/series_target",
      "content/series_target/chapters/ch_prem",
      "content/series_target/chapterBodies/ch_prem",
      "comments/cmt_t1",
      "reviews/rev_t1",
      "users/reader_e1/library/series_target",
      "users/reader_e2/library/series_target",
      "users/reader_e1/history/series_target",
      "users/reader_e1/unlockedChapters/series_target_ch_prem",
    ]) {
      assert.equal((await fixture.firestore.getDocument(removedPath)).exists, false, `Expected deleted: ${removedPath}`);
    }

    // Unrelated user profiles, coins, unrelated content & immutable ledger preserved
    for (const keptPath of [
      "users/reader_e1",
      "users/reader_e2",
      "content/series_keep",
      "content/series_keep/chapters/ch_keep",
      "comments/cmt_keep",
      "reviews/rev_keep",
      "users/reader_e1/library/series_keep",
      "users/reader_e1/history/series_keep",
      "transactions/tx_hist_keep",
    ]) {
      assert.equal((await fixture.firestore.getDocument(keptPath)).exists, true, `Expected preserved: ${keptPath}`);
    }
    assert.equal((await fixture.firestore.getDocument("users/reader_e1")).data.coinBalance, 250);

    // Idempotent duplicate request returns 200 alreadyCompleted: true
    const repeatRes = await callEndpoint(
      "/api/v1/admin/delete-content-cascade",
      { contentId: "series_target" },
      { bearer: adminToken }
    );
    assert.equal(repeatRes.status, 200);
    assert.equal(repeatRes.json.alreadyCompleted, true);
    assert.equal(repeatRes.json.status, "COMPLETED");
  }
);

test(
  "Stage E Emulator: large multi-chunk cursor resume, catalog lock while IN_PROGRESS, concurrency lock, failure retry & zero orphans",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken } = await seedActors();

    // Seed series + 8 chapters + 8 bodies + 10 comments + 6 reviews + 4 library/history/unlock entries
    await callEndpoint(
      "/api/v1/admin/create-series",
      { contentId: "series_large", title: "Large Cascade", author: "Author", published: true, visibility: true },
      { bearer: adminToken }
    );
    for (let i = 1; i <= 8; i++) {
      await callEndpoint(
        "/api/v1/admin/create-chapter",
        {
          contentId: "series_large",
          chapterId: `ch_${String(i).padStart(2, "0")}`,
          chapterNumber: i,
          title: `Chapter ${i}`,
          contentType: "TEXT",
          textContent: `VIP body ${i}`,
          isPremium: true,
          coinCost: 10,
          published: true,
        },
        { bearer: adminToken }
      );
    }
    for (let i = 1; i <= 10; i++) {
      await fixture.firestore.setDocument(`comments/lg_c_${String(i).padStart(2, "0")}`, {
        contentId: "series_large",
        userId: "reader_e1",
        text: `Comment ${i}`,
      });
    }
    for (let i = 1; i <= 6; i++) {
      await fixture.firestore.setDocument(`reviews/lg_r_${String(i).padStart(2, "0")}`, {
        contentId: "series_large",
        userId: "reader_e1",
        rating: 5,
      });
    }
    await fixture.firestore.setDocument("users/reader_e1/library/series_large", { contentId: "series_large", userId: "reader_e1" });
    await fixture.firestore.setDocument("users/reader_e2/library/series_large", { contentId: "series_large", userId: "reader_e2" });
    await fixture.firestore.setDocument("users/reader_e1/history/series_large", { contentId: "series_large", userId: "reader_e1" });
    await fixture.firestore.setDocument("users/reader_e1/unlockedChapters/series_large_ch_01", { contentId: "series_large", chapterId: "ch_01" });

    // Step 1: Start bounded cascade (chunkSize=3, maxDocuments=5) -> IN_PROGRESS
    const step1 = await callEndpoint(
      "/api/v1/admin/delete-content-cascade",
      { contentId: "series_large", chunkSize: 3, maxDocuments: 5 },
      { bearer: adminToken }
    );
    assert.equal(step1.status, 200);
    assert.equal(step1.json.status, "IN_PROGRESS");
    assert.equal(step1.json.deleted, false);
    assert.equal(step1.json.completed, false);
    assert.equal(step1.json.hasMore, true);
    assert.ok(step1.json.jobId === "del_content_series_large");
    assert.ok(step1.json.cursor);

    // Parent content STILL retained while dependent cleanup is incomplete, AND locked (deleting: true)
    const midParent = await fixture.firestore.getDocument("content/series_large");
    assert.equal(midParent.exists, true);
    assert.equal(midParent.data.deleting, true);

    // Catalog mutations are blocked while deletion is IN_PROGRESS -> 412
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/update-series",
          { contentId: "series_large", title: "Hijack", author: "X" },
          { bearer: adminToken }
        )
      ).status,
      412
    );
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/create-chapter",
          { contentId: "series_large", chapterNumber: 99, title: "New Ch", contentType: "TEXT", textContent: "Body" },
          { bearer: adminToken }
        )
      ).status,
      412
    );
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/update-chapter",
          { contentId: "series_large", chapterId: "ch_01", chapterNumber: 1, title: "Edit", contentType: "TEXT", textContent: "X", isPremium: true, coinCost: 10 },
          { bearer: adminToken }
        )
      ).status,
      412
    );
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/delete-chapter",
          { contentId: "series_large", chapterId: "ch_01" },
          { bearer: adminToken }
        )
      ).status,
      412
    );

    // Concurrent deletion attempt while another active lease is held -> 409 already-exists
    await fixture.firestore.updateDocument("deletionJobs/content_series_large", {
      leaseExpiresAtMs: Date.now() + 60_000,
    });
    const concurrentCall = await callEndpoint(
      "/api/v1/admin/delete-content-cascade",
      { contentId: "series_large" },
      { bearer: adminToken, ip: "198.51.100.56" }
    );
    assert.equal(concurrentCall.status, 409);

    // Non-admin cannot resume an in-progress deletion job -> 403
    assert.equal(
      (
        await callEndpoint(
          "/api/v1/admin/delete-content-cascade",
          { contentId: "series_large", jobId: step1.json.jobId, cursor: step1.json.cursor },
          { bearer: readerToken }
        )
      ).status,
      403
    );

    // Release simulated active lease (e.g. Worker finished/expired) & simulate interrupted retryable failure state
    await fixture.firestore.updateDocument("deletionJobs/content_series_large", {
      status: "FAILED_RETRYABLE",
      leaseExpiresAtMs: 0,
    });

    // Resume across multiple bounded cursor-paginated steps until COMPLETED!
    let latest = step1.json;
    let rounds = 0;
    while (latest.status !== "COMPLETED") {
      rounds += 1;
      assert.ok(rounds < 20, "Cascade loop exceeded expected chunk count");
      const next = await callEndpoint(
        "/api/v1/admin/delete-content-cascade",
        {
          contentId: "series_large",
          jobId: latest.jobId,
          cursor: latest.cursor,
          chunkSize: 4,
          maxDocuments: 7,
        },
        { bearer: adminToken, ip: `198.51.100.${60 + rounds}` }
      );
      assert.equal(next.status, 200);
      latest = next.json;
      if (latest.status === "IN_PROGRESS") {
        // Parent MUST still exist until verify -> parent completes
        assert.equal((await fixture.firestore.getDocument("content/series_large")).exists, true);
      }
    }

    assert.equal(latest.status, "COMPLETED");
    assert.equal(latest.deleted, true);
    assert.equal(latest.totalDeletedCount, 37); // 10 comments + 6 reviews + 2 library + 1 history + 1 unlock + 8 bodies + 8 chapters + 1 parent
    assert.equal(latest.deletedCounts.comments, 10);
    assert.equal(latest.deletedCounts.reviews, 6);
    assert.equal(latest.deletedCounts.library, 2);
    assert.equal(latest.deletedCounts.history, 1);
    assert.equal(latest.deletedCounts.unlockedChapters, 1);
    assert.equal(latest.deletedCounts.chapterBodies, 8);
    assert.equal(latest.deletedCounts.chapters, 8);
    assert.equal(latest.deletedCounts.parent, 1);

    // Verify ZERO orphans remain in emulator across every target scope
    for (const checkQuery of [
      { from: [{ collectionId: "comments" }], where: { fieldFilter: { field: { fieldPath: "contentId" }, op: "EQUAL", value: { stringValue: "series_large" } } } },
      { from: [{ collectionId: "reviews" }], where: { fieldFilter: { field: { fieldPath: "contentId" }, op: "EQUAL", value: { stringValue: "series_large" } } } },
      { from: [{ collectionId: "library", allDescendants: true }], where: { fieldFilter: { field: { fieldPath: "contentId" }, op: "EQUAL", value: { stringValue: "series_large" } } } },
      { from: [{ collectionId: "history", allDescendants: true }], where: { fieldFilter: { field: { fieldPath: "contentId" }, op: "EQUAL", value: { stringValue: "series_large" } } } },
      { from: [{ collectionId: "unlockedChapters", allDescendants: true }], where: { fieldFilter: { field: { fieldPath: "contentId" }, op: "EQUAL", value: { stringValue: "series_large" } } } },
    ]) {
      const remaining = await fixture.firestore.runQuery({ structuredQuery: checkQuery });
      assert.equal(remaining.length, 0);
    }
    assert.equal((await fixture.firestore.getDocument("content/series_large")).exists, false);
    assert.equal((await fixture.firestore.getDocument("content/series_large/chapters/ch_08")).exists, false);
    assert.equal((await fixture.firestore.getDocument("content/series_large/chapterBodies/ch_08")).exists, false);

    // Verify admin audit logs contain STARTED and exactly one COMPLETED (without leaking secrets)
    const audits = await fixture.firestore.runQuery({
      structuredQuery: {
        from: [{ collectionId: "adminAuditLogs" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "targetId" },
            op: "EQUAL",
            value: { stringValue: "series_large" },
          },
        },
      },
    });
    const actions = audits.map((a) => a.data.action);
    assert.equal(actions.filter((a) => a === "DELETE_CONTENT_CASCADE_STARTED").length, 1);
    assert.equal(actions.filter((a) => a === "DELETE_CONTENT_CASCADE_COMPLETED").length, 1);
    assert.equal(JSON.stringify(audits).includes("PRIVATE KEY"), false);
  }
);
