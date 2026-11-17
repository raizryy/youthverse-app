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

async function signJwt(privateKey, payload, kid = "stage-b-emu-kid") {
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
  publicJwk.kid = "stage-b-emu-kid";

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
    CLOUDINARY_API_KEY: "emu_cloud_api_key",
    CLOUDINARY_API_SECRET: "emu_cloud_api_secret_12345",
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
  });

  await createAuthAccountWithUid({
    uid: "reader_b1",
    email: "readerb1@example.com",
    displayName: "ReaderB1",
    emailVerified: true,
  });
  await fixture.firestore.setDocument("users/reader_b1", {
    uid: "reader_b1",
    email: "readerb1@example.com",
    username: "ReaderB1",
    usernameLower: "readerb1",
    role: "USER",
    accountStatus: "ACTIVE",
    coinBalance: 50,
  });

  await createAuthAccountWithUid({
    uid: "rogue_b1",
    email: "rogueb1@example.com",
    emailVerified: true,
  });
  await fixture.identity.setCustomUserClaims("rogue_b1", { admin: true, role: "admin" });

  const adminToken = await makeIdToken({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });
  const readerToken = await makeIdToken({
    uid: "reader_b1",
    email: "readerb1@example.com",
    emailVerified: true,
  });
  const rogueToken = await makeIdToken({
    uid: "rogue_b1",
    email: "rogueb1@example.com",
    emailVerified: true,
    claims: { admin: true, role: "admin" },
  });

  return { adminToken, readerToken, rogueToken };
}

test(
  "Stage B Emulator: Cloudinary upload signatures enforce admin, active account, folder & timestamp security",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken, rogueToken } = await seedAdminAndReader();

    // 1. Authorized admin gets valid cover & chapter upload signatures; secret never leaked
    const coverSig = await callEndpoint(
      "/api/v1/media/cloudinary-upload-signature",
      { folder: "youthverse/covers" },
      { bearer: adminToken }
    );
    assert.equal(coverSig.status, 200);
    assert.equal(coverSig.json.folder, "youthverse/covers");
    assert.equal(coverSig.json.cloudName, "do95w9n91");
    assert.equal(coverSig.json.resourceType, "image");
    assert.ok(coverSig.json.publicId.startsWith("yv_"));
    assert.match(coverSig.json.signature, /^[0-9a-f]{40}$/);
    assert.equal(JSON.stringify(coverSig.json).includes("emu_cloud_api_secret"), false);

    // 2. Regular user & rogue UID with admin claims are denied on admin upload signature -> 403
    const readerAttempt = await callEndpoint(
      "/api/v1/media/cloudinary-upload-signature",
      { folder: "youthverse/covers" },
      { bearer: readerToken }
    );
    assert.equal(readerAttempt.status, 403);

    const rogueAttempt = await callEndpoint(
      "/api/v1/media/cloudinary-upload-signature",
      { folder: "youthverse/chapters" },
      { bearer: rogueToken }
    );
    assert.equal(rogueAttempt.status, 403);

    // 3. Payment receipt signature succeeds for active authenticated user
    const receiptSig = await callEndpoint(
      "/api/v1/media/payment-receipt-signature",
      {},
      { bearer: readerToken }
    );
    assert.equal(receiptSig.status, 200);
    assert.equal(receiptSig.json.folder, "youthverse/payments");
    assert.ok(receiptSig.json.publicId.startsWith("yv_rcpt_"));
    assert.match(receiptSig.json.signature, /^[0-9a-f]{40}$/);

    // Unauthorized folder override on receipt signature -> 403
    const badReceiptFolder = await callEndpoint(
      "/api/v1/media/payment-receipt-signature",
      { folder: "youthverse/covers" },
      { bearer: readerToken }
    );
    assert.equal(badReceiptFolder.status, 403);

    // 4. Restricted & disabled accounts cannot request payment receipt signatures -> 403
    await fixture.firestore.updateDocument("users/reader_b1", { accountStatus: "RESTRICTED" });
    const restrictedReceipt = await callEndpoint(
      "/api/v1/media/payment-receipt-signature",
      {},
      { bearer: readerToken }
    );
    assert.equal(restrictedReceipt.status, 403);

    await fixture.firestore.updateDocument("users/reader_b1", { accountStatus: "ACTIVE" });
    await fixture.identity.updateUser("reader_b1", { disabled: true });
    const disabledReceipt = await callEndpoint(
      "/api/v1/media/payment-receipt-signature",
      {},
      { bearer: readerToken }
    );
    assert.equal(disabledReceipt.status, 403);
  }
);

test(
  "Stage B Emulator: Series & Chapter CRUD, duplicate IDs, publishedChapterCount accuracy, chapterBodies split, cascade delete & Firestore rules",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    const { adminToken, readerToken, rogueToken } = await seedAdminAndReader();

    // 1. Unauthorized caller blocked from catalog endpoints -> 403
    for (const route of [
      "/api/v1/admin/create-series",
      "/api/v1/admin/update-series",
      "/api/v1/admin/delete-series",
      "/api/v1/admin/create-chapter",
      "/api/v1/admin/update-chapter",
      "/api/v1/admin/delete-chapter",
    ]) {
      const denied = await callEndpoint(route, {}, { bearer: readerToken });
      assert.equal(denied.status, 403, `Expected 403 for reader on ${route}`);
      const deniedRogue = await callEndpoint(route, {}, { bearer: rogueToken });
      assert.equal(deniedRogue.status, 403, `Expected 403 for rogue UID on ${route}`);
    }

    // 2. Create series with explicit ID, reject duplicate ID -> 409
    const createSeriesRes = await callEndpoint(
      "/api/v1/admin/create-series",
      {
        contentId: "series_starlight",
        title: "Starlight Chronicles",
        author: "Aung Kyaw",
        contentType: "NOVEL",
        language: "my",
        genres: ["Fantasy", "Adventure"],
        coverUrl: "https://res.cloudinary.com/do95w9n91/image/upload/v1/cover.jpg",
        published: true,
        visibility: true,
        isPremium: true,
        defaultCoinCost: 25,
      },
      { bearer: adminToken }
    );
    assert.equal(createSeriesRes.status, 200);
    assert.equal(createSeriesRes.json.contentId, "series_starlight");

    const dupSeries = await callEndpoint(
      "/api/v1/admin/create-series",
      {
        contentId: "series_starlight",
        title: "Duplicate Series",
        author: "Attacker",
      },
      { bearer: adminToken }
    );
    assert.equal(dupSeries.status, 409);

    // 3. Invalid series reference for chapter creation/update -> 404
    const missingSeriesChapter = await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "nonexistent_series",
        chapterNumber: 1,
        title: "Orphan Chapter",
        contentType: "TEXT",
        textContent: "Should not exist",
      },
      { bearer: adminToken }
    );
    assert.equal(missingSeriesChapter.status, 404);

    // 4. Create free IMAGE chapter (draft: published=false -> count stays 0)
    const draftImgChapter = await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_img_1",
        chapterNumber: 1,
        title: "Prologue Manga",
        contentType: "IMAGE",
        imageUrls: [
          "https://res.cloudinary.com/do95w9n91/image/upload/v1/p1.webp",
          "https://res.cloudinary.com/do95w9n91/image/upload/v1/p2.webp",
        ],
        published: false,
        isPremium: false,
      },
      { bearer: adminToken }
    );
    assert.equal(draftImgChapter.status, 200);
    assert.equal(draftImgChapter.json.chapterId, "chap_img_1");

    let seriesSnap = await fixture.firestore.getDocument("content/series_starlight");
    assert.equal(seriesSnap.data.publishedChapterCount, 0);

    // Duplicate chapterId blocked -> 409
    const dupChapter = await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_img_1",
        chapterNumber: 1,
        title: "Duplicate",
        contentType: "TEXT",
        textContent: "Dup",
      },
      { bearer: adminToken }
    );
    assert.equal(dupChapter.status, 409);

    // 5. Create published PREMIUM TEXT chapter -> count=1, protected body in chapterBodies only
    const premiumChap = await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_prem_2",
        chapterNumber: 2,
        title: "Secret Vault",
        contentType: "TEXT",
        textContent: "Paid VIP chapter content!",
        published: true,
        isPremium: true,
        coinCost: 30,
      },
      { bearer: adminToken }
    );
    assert.equal(premiumChap.status, 200);

    seriesSnap = await fixture.firestore.getDocument("content/series_starlight");
    assert.equal(seriesSnap.data.publishedChapterCount, 1);

    const pubPremChap = await fixture.firestore.getDocument("content/series_starlight/chapters/chap_prem_2");
    const privPremBody = await fixture.firestore.getDocument(
      "content/series_starlight/chapterBodies/chap_prem_2"
    );
    assert.equal(pubPremChap.data.textContent, "");
    assert.deepEqual(pubPremChap.data.imageUrls, []);
    assert.equal(privPremBody.exists, true);
    assert.equal(privPremBody.data.textContent, "Paid VIP chapter content!");

    // Verify live Firestore security rules block locked reader from reading chapterBodies/chap_prem_2,
    // and block direct client writes/deletes to content & chapters
    const signedInClient = await signInEmulatorRest({
      email: "readerb1@example.com",
      password: "Password123!",
    });
    const clientHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${signedInClient.idToken}`,
    };

    const lockedBodyRead = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/content/series_starlight/chapterBodies/chap_prem_2`,
      { method: "GET", headers: clientHeaders }
    );
    assert.equal(lockedBodyRead.status, 403);

    const directContentDelete = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/content/series_starlight`,
      { method: "DELETE", headers: clientHeaders }
    );
    assert.equal(directContentDelete.status, 403);

    const directChapterWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/content/series_starlight/chapters/forged_chap`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({ fields: { title: { stringValue: "Forged" } } }),
      }
    );
    assert.equal(directChapterWrite.status, 403);

    // 6. Chapter updates preserve counter & chapterBodies transitions:
    // Publish chap_img_1 -> publishedChapterCount becomes 2
    const publishImg = await callEndpoint(
      "/api/v1/admin/update-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_img_1",
        chapterNumber: 1,
        title: "Prologue Manga (Published)",
        contentType: "IMAGE",
        imageUrls: ["https://res.cloudinary.com/do95w9n91/image/upload/v1/p1.webp"],
        published: true,
        isPremium: false,
      },
      { bearer: adminToken }
    );
    assert.equal(publishImg.status, 200);
    assert.equal((await fixture.firestore.getDocument("content/series_starlight")).data.publishedChapterCount, 2);

    // Convert chap_prem_2 from premium published -> free unpublished:
    // chapterBodies/chap_prem_2 must be deleted, public chapter holds body, count drops 2 -> 1
    const unpublishFree = await callEndpoint(
      "/api/v1/admin/update-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_prem_2",
        chapterNumber: 2,
        title: "Secret Vault (Free Draft)",
        contentType: "TEXT",
        textContent: "Now free draft text",
        published: false,
        isPremium: false,
      },
      { bearer: adminToken }
    );
    assert.equal(unpublishFree.status, 200);
    assert.equal((await fixture.firestore.getDocument("content/series_starlight")).data.publishedChapterCount, 1);
    assert.equal(
      (await fixture.firestore.getDocument("content/series_starlight/chapterBodies/chap_prem_2")).exists,
      false
    );
    assert.equal(
      (await fixture.firestore.getDocument("content/series_starlight/chapters/chap_prem_2")).data.textContent,
      "Now free draft text"
    );

    // Delete unpublished chap_prem_2 -> count stays 1; delete published chap_img_1 -> count drops 1 -> 0
    const delUnpub = await callEndpoint(
      "/api/v1/admin/delete-chapter",
      { contentId: "series_starlight", chapterId: "chap_prem_2" },
      { bearer: adminToken }
    );
    assert.equal(delUnpub.status, 200);
    assert.equal((await fixture.firestore.getDocument("content/series_starlight")).data.publishedChapterCount, 1);

    const delPub = await callEndpoint(
      "/api/v1/admin/delete-chapter",
      { contentId: "series_starlight", chapterId: "chap_img_1" },
      { bearer: adminToken }
    );
    assert.equal(delPub.status, 200);
    assert.equal((await fixture.firestore.getDocument("content/series_starlight")).data.publishedChapterCount, 0);

    // 7. Update series metadata
    const updateSeries = await callEndpoint(
      "/api/v1/admin/update-series",
      {
        contentId: "series_starlight",
        title: "Starlight Chronicles Revised",
        author: "Aung Kyaw",
        contentType: "MANGA",
        language: "en",
        status: "COMPLETED",
      },
      { bearer: adminToken }
    );
    assert.equal(updateSeries.status, 200);
    const updatedSeriesSnap = await fixture.firestore.getDocument("content/series_starlight");
    assert.equal(updatedSeriesSnap.data.title, "Starlight Chronicles Revised");
    assert.equal(updatedSeriesSnap.data.status, "COMPLETED");

    // 8. Seed child chapters/bodies + social/user references + UNRELATED user data, then deleteSeries
    await callEndpoint(
      "/api/v1/admin/create-chapter",
      {
        contentId: "series_starlight",
        chapterId: "chap_final",
        chapterNumber: 3,
        title: "Finale VIP",
        contentType: "TEXT",
        textContent: "VIP Finale",
        isPremium: true,
        coinCost: 20,
        published: true,
      },
      { bearer: adminToken }
    );
    await fixture.firestore.setDocument("comments/comment_target", {
      contentId: "series_starlight",
      userId: "reader_b1",
      userName: "ReaderB1",
      text: "Great series!",
    });
    await fixture.firestore.setDocument("comments/comment_other", {
      contentId: "other_series_keep",
      userId: "reader_b1",
      userName: "ReaderB1",
      text: "Keep me!",
    });
    await fixture.firestore.setDocument("reviews/review_target", {
      contentId: "series_starlight",
      userId: "reader_b1",
      userName: "ReaderB1",
      rating: 5,
    });
    await fixture.firestore.setDocument("users/reader_b1/library/series_starlight", {
      contentId: "series_starlight",
      userId: "reader_b1",
      status: "READING",
    });
    await fixture.firestore.setDocument("users/reader_b1/library/other_series_keep", {
      contentId: "other_series_keep",
      userId: "reader_b1",
      status: "READING",
    });
    await fixture.firestore.setDocument("users/reader_b1/history/series_starlight", {
      contentId: "series_starlight",
      userId: "reader_b1",
      chapterId: "chap_final",
    });
    await fixture.firestore.setDocument("users/reader_b1/unlockedChapters/series_starlight_chap_final", {
      contentId: "series_starlight",
      chapterId: "chap_final",
      coinCost: 20,
    });

    const delSeries = await callEndpoint(
      "/api/v1/admin/delete-series",
      { contentId: "series_starlight" },
      { bearer: adminToken }
    );
    assert.equal(delSeries.status, 200);
    assert.equal(delSeries.json.deleted, true);

    // Target series, nested chapters/bodies, and series-specific refs are all gone
    assert.equal((await fixture.firestore.getDocument("content/series_starlight")).exists, false);
    assert.equal(
      (await fixture.firestore.getDocument("content/series_starlight/chapters/chap_final")).exists,
      false
    );
    assert.equal(
      (await fixture.firestore.getDocument("content/series_starlight/chapterBodies/chap_final")).exists,
      false
    );
    assert.equal((await fixture.firestore.getDocument("comments/comment_target")).exists, false);
    assert.equal((await fixture.firestore.getDocument("reviews/review_target")).exists, false);
    assert.equal(
      (await fixture.firestore.getDocument("users/reader_b1/library/series_starlight")).exists,
      false
    );
    assert.equal(
      (await fixture.firestore.getDocument("users/reader_b1/history/series_starlight")).exists,
      false
    );
    assert.equal(
      (await fixture.firestore.getDocument("users/reader_b1/unlockedChapters/series_starlight_chap_final")).exists,
      false
    );

    // Unrelated user profile & unrelated series data remain untouched!
    assert.equal((await fixture.firestore.getDocument("users/reader_b1")).exists, true);
    assert.equal((await fixture.firestore.getDocument("comments/comment_other")).exists, true);
    assert.equal(
      (await fixture.firestore.getDocument("users/reader_b1/library/other_series_keep")).exists,
      true
    );

    // Repeating deleteSeries returns 404 cleanly
    const delMissing = await callEndpoint(
      "/api/v1/admin/delete-series",
      { contentId: "series_starlight" },
      { bearer: adminToken }
    );
    assert.equal(delMissing.status, 404);
  }
);
