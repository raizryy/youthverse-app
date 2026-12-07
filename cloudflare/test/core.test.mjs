import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import workerApp, { readJsonBody } from "../src/index.mjs";
import {
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
  normalizePemPrivateKey,
  resolveWorkerConfig,
} from "../src/env.mjs";
import {
  encodeJsonBase64Url,
  bytesToBase64Url,
  decodeJsonBase64Url,
  base64UrlToBytes,
  utf8ToBytes,
} from "../src/crypto/base64url.mjs";
import {
  createGoogleServiceAccountAssertion,
  getGoogleAccessToken,
  clearServiceAccountCachesForTest,
} from "../src/crypto/service-account.mjs";
import { createFirebaseCustomToken } from "../src/crypto/custom-token.mjs";
import {
  verifyFirebaseIdToken,
  verifyAppCheckJwt,
  clearJwksCacheForTest,
} from "../src/crypto/jwt-verify.mjs";
import {
  createCloudinarySignature,
  createPaymentReceiptSignature,
} from "../src/crypto/cloudinary-sha1.mjs";
import {
  FirestoreRestClient,
  SERVER_TIMESTAMP,
  incrementValue,
  encodeFirestoreValue,
  decodeFirestoreValue,
} from "../src/clients/firestore-rest.mjs";
import { IdentityToolkitClient } from "../src/clients/identity-toolkit.mjs";
import { requireVerifiedAdmin } from "../src/middleware/require-admin.mjs";
import { createCloudinarySignature as legacyNodeCloudinarySig } from "../../functions/cloudinary-signature.mjs";

function arrayBufferToPem(buffer, label) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") || b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

async function generateTestKeyPair() {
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
  publicJwk.kid = "test-kid-1";
  return { publicKey, privateKey, privateKeyPem, publicJwk };
}

async function signJwtWithKey(privateKey, payload, kid = "test-kid-1") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const signingInput = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    utf8ToBytes(signingInput)
  );
  return `${signingInput}.${bytesToBase64Url(sig)}`;
}

test("Web Crypto Custom Token and OAuth2 Assertion sign and verify cleanly", async () => {
  clearServiceAccountCachesForTest();
  const { publicKey, privateKeyPem } = await generateTestKeyPair();
  const escapedPem = privateKeyPem.replace(/\n/g, "\\n");
  assert.equal(normalizePemPrivateKey(escapedPem), privateKeyPem);

  const config = resolveWorkerConfig({
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: escapedPem,
  });

  const nowSec = 1731670000;
  const customToken = await createFirebaseCustomToken({
    uid: "reader_uid_123",
    claims: { premiumTester: true },
    config,
    nowSeconds: nowSec,
  });

  const [h, p, s] = customToken.split(".");
  const header = decodeJsonBase64Url(h);
  const payload = decodeJsonBase64Url(p);
  assert.equal(header.alg, "RS256");
  assert.equal(payload.iss, config.clientEmail);
  assert.equal(payload.sub, config.clientEmail);
  assert.equal(payload.uid, "reader_uid_123");
  assert.equal(payload.exp, nowSec + 3600);
  assert.deepEqual(payload.claims, { premiumTester: true });

  const verifiedSig = await globalThis.crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    base64UrlToBytes(s),
    utf8ToBytes(`${h}.${p}`)
  );
  assert.equal(verifiedSig, true);

  const assertion = await createGoogleServiceAccountAssertion({
    clientEmail: config.clientEmail,
    privateKeyPem: config.privateKeyPem,
    nowSeconds: nowSec,
  });
  const assertionPayload = decodeJsonBase64Url(assertion.split(".")[1]);
  assert.equal(assertionPayload.aud, "https://oauth2.googleapis.com/token");
  assert.ok(assertionPayload.scope.includes("datastore"));
  assert.ok(assertionPayload.scope.includes("identitytoolkit"));

  let oauthCalls = 0;
  const mockFetch = async () => {
    oauthCalls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: "ya29.mock_access_token", expires_in: 3600 }),
    };
  };
  const tok1 = await getGoogleAccessToken(config, {
    fetchImpl: mockFetch,
    nowMs: () => nowSec * 1000,
  });
  const tok2 = await getGoogleAccessToken(config, {
    fetchImpl: mockFetch,
    nowMs: () => (nowSec + 600) * 1000,
  });
  assert.equal(tok1, "ya29.mock_access_token");
  assert.equal(tok2, "ya29.mock_access_token");
  assert.equal(oauthCalls, 1);
});

test("Firebase ID Token and App Check JWKS verification enforce claims and reject spoofing", async () => {
  clearJwksCacheForTest();
  const { privateKey, publicJwk } = await generateTestKeyPair();
  const nowSec = 1731670000;
  const jwksFetch = async () => ({
    ok: true,
    headers: { get: () => "max-age=3600" },
    json: async () => ({ keys: [publicJwk] }),
  });

  const validIdToken = await signJwtWithKey(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: AUTHORIZED_ADMIN_UID,
    user_id: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    admin: true,
    role: "admin",
    iat: nowSec - 10,
    exp: nowSec + 3600,
    auth_time: nowSec - 10,
  });

  const verifiedId = await verifyFirebaseIdToken(validIdToken, {
    projectId: "youthverse-yadanarlynn",
    fetchImpl: jwksFetch,
    nowSeconds: nowSec,
  });
  assert.equal(verifiedId.uid, AUTHORIZED_ADMIN_UID);
  assert.equal(verifiedId.token.email, AUTHORIZED_ADMIN_EMAIL);

  const wrongAudToken = await signJwtWithKey(privateKey, {
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "attacker-project",
    sub: AUTHORIZED_ADMIN_UID,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  await assert.rejects(
    verifyFirebaseIdToken(wrongAudToken, {
      projectId: "youthverse-yadanarlynn",
      fetchImpl: jwksFetch,
      nowSeconds: nowSec,
    }),
    { code: "unauthenticated" }
  );

  const validAppCheck = await signJwtWithKey(privateKey, {
    iss: "https://firebaseappcheck.googleapis.com/197254768036",
    aud: ["projects/197254768036"],
    sub: "1:197254768036:android:4427b759cca729c17d8d31",
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  const verifiedApp = await verifyAppCheckJwt(validAppCheck, {
    projectNumber: "197254768036",
    androidAppId: "1:197254768036:android:4427b759cca729c17d8d31",
    fetchImpl: jwksFetch,
    nowSeconds: nowSec,
  });
  assert.equal(verifiedApp.appId, "1:197254768036:android:4427b759cca729c17d8d31");

  const wrongAppJwt = await signJwtWithKey(privateKey, {
    iss: "https://firebaseappcheck.googleapis.com/197254768036",
    aud: ["projects/197254768036"],
    sub: "1:197254768036:android:wrongapp",
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  await assert.rejects(
    verifyAppCheckJwt(wrongAppJwt, {
      projectNumber: "197254768036",
      androidAppId: "1:197254768036:android:4427b759cca729c17d8d31",
      fetchImpl: jwksFetch,
      nowSeconds: nowSec,
    }),
    { code: "permission-denied" }
  );
});

test("Web Crypto SHA-1 Cloudinary signature matches Node legacy implementation byte-for-byte", async () => {
  const params = {
    folder: "youthverse/covers",
    publicId: "yv_testcover_12345",
    timestamp: 1731670000,
    apiSecret: "super_secret_key_value",
  };
  const webSig = await createCloudinarySignature(params);
  const nodeSig = legacyNodeCloudinarySig(params);
  assert.equal(webSig, nodeSig);

  const receiptSig = await createPaymentReceiptSignature({
    publicId: "yv_rcpt_987654321",
    timestamp: 1731670001,
    apiSecret: "super_secret_key_value",
  });
  const expectedSha1 = createHash("sha1")
    .update("folder=youthverse/payments&public_id=yv_rcpt_987654321&timestamp=1731670001super_secret_key_value")
    .digest("hex");
  assert.equal(receiptSig, expectedSha1);
});

test("Firestore REST codecs, server transforms, and transactions construct valid REST requests", async () => {
  const encodedMap = encodeFirestoreValue({
    coins: 100,
    rating: 4.5,
    active: true,
    tags: ["Fantasy", "Action"],
    empty: null,
  });
  const decodedMap = decodeFirestoreValue(encodedMap);
  assert.deepEqual(decodedMap, {
    coins: 100,
    rating: 4.5,
    active: true,
    tags: ["Fantasy", "Action"],
    empty: null,
  });

  const captured = [];
  const config = resolveWorkerConfig({
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8085",
  });
  const fsClient = new FirestoreRestClient(config, {
    fetchImpl: async (url, init) => {
      captured.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith(":beginTransaction")) {
        return { ok: true, status: 200, json: async () => ({ transaction: "tx_token_1" }) };
      }
      if (url.endsWith(":batchGet")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { missing: "projects/youthverse-yadanarlynn/databases/(default)/documents/usernames/reader_one" },
          ],
        };
      }
      if (url.includes("/documents/usernames/reader_one")) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      if (url.endsWith(":commit")) {
        return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  await fsClient.runTransaction(async (tx) => {
    const snap = await tx.get("usernames/reader_one");
    assert.equal(snap.exists, false);
    tx.set(
      "usernames/reader_one",
      {
        username: "Reader_One",
        usernameLower: "reader_one",
        uid: "uid_1",
        createdAt: SERVER_TIMESTAMP,
      },
      { currentDocument: { exists: false } }
    );
    tx.update("content/series_1", {
      publishedChapterCount: incrementValue(1),
      updatedAt: SERVER_TIMESTAMP,
    });
  });

  const commitCall = captured.find((c) => c.url.endsWith(":commit"));
  assert.ok(commitCall);
  assert.equal(commitCall.body.transaction, "tx_token_1");
  assert.deepEqual(commitCall.body.writes[0].currentDocument, { exists: false });
  assert.equal(commitCall.body.writes[0].updateTransforms[0].setToServerValue, "REQUEST_TIME");
  assert.equal(commitCall.body.writes[1].updateTransforms[0].increment.integerValue, "1");
});

test("requireVerifiedAdmin enforces UID + email + claims + revocation + /usernames/aizel", async () => {
  const validAuth = {
    uid: AUTHORIZED_ADMIN_UID,
    token: {
      email: AUTHORIZED_ADMIN_EMAIL,
      admin: true,
      role: "admin",
      auth_time: 1000,
    },
  };

  const mockIdentity = {
    getUser: async () => ({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      disabled: false,
      validSince: 900,
      customClaims: { admin: true, role: "admin" },
    }),
  };

  const mockFirestore = {
    getDocument: async (path) => {
      if (path === `usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`) {
        return { exists: true, data: { uid: AUTHORIZED_ADMIN_UID } };
      }
      return {
        exists: true,
        data: { usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER, accountStatus: "ACTIVE" },
      };
    },
  };

  const verified = await requireVerifiedAdmin({
    auth: validAuth,
    identityClient: mockIdentity,
    firestoreClient: mockFirestore,
  });
  assert.equal(verified.uid, AUTHORIZED_ADMIN_UID);
  assert.equal(verified.username, "Aizel");

  await assert.rejects(
    requireVerifiedAdmin({
      auth: { ...validAuth, token: { ...validAuth.token, auth_time: 800 } },
      identityClient: mockIdentity,
      firestoreClient: mockFirestore,
    }),
    { code: "unauthenticated" }
  );

  await assert.rejects(
    requireVerifiedAdmin({
      auth: validAuth,
      identityClient: {
        getUser: async () => ({
          uid: AUTHORIZED_ADMIN_UID,
          email: AUTHORIZED_ADMIN_EMAIL,
          emailVerified: false,
          disabled: false,
          validSince: 900,
          customClaims: { admin: true, role: "admin" },
        }),
      },
      firestoreClient: mockFirestore,
    }),
    { code: "permission-denied" }
  );

  await assert.rejects(
    requireVerifiedAdmin({
      auth: { uid: "other_user", token: validAuth.token },
      identityClient: mockIdentity,
      firestoreClient: mockFirestore,
    }),
    { code: "permission-denied" }
  );
});

test("readJsonBody enforces a streaming UTF-8 byte limit for unknown-length requests", async () => {
  const encoder = new TextEncoder();
  const makeStreamRequest = (chunks) => {
    let index = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
        } else {
          controller.enqueue(chunks[index++]);
        }
      },
    });
    return new Request("https://api.example.com/api/v1/test", {
      method: "POST",
      body,
      duplex: "half",
    });
  };

  const validBytes = encoder.encode(JSON.stringify({ title: "မြန်မာစာ" }));
  const valid = makeStreamRequest([validBytes.slice(0, 7), validBytes.slice(7)]);
  assert.deepEqual(await readJsonBody(valid), { title: "မြန်မာစာ" });

  // More than 1 MiB of UTF-8 data, but fewer than 1 MiB of JS UTF-16 code units.
  const multibytePayload = encoder.encode(JSON.stringify({ value: "漢".repeat(349526) }));
  assert.ok(multibytePayload.byteLength > 1024 * 1024);
  const multibyteRequest = makeStreamRequest([
    multibytePayload.slice(0, 300000),
    multibytePayload.slice(300000),
  ]);
  await assert.rejects(readJsonBody(multibyteRequest), {
    code: "invalid-argument",
    message: "Request body exceeds maximum allowed size.",
  });

  // Chunked payloads without Content-Length are also capped during stream consumption.
  const oversizedChunked = makeStreamRequest([
    encoder.encode('{"value":"'),
    encoder.encode("x".repeat(1024 * 1024)),
    encoder.encode('"}'),
  ]);
  await assert.rejects(readJsonBody(oversizedChunked), {
    code: "invalid-argument",
    message: "Request body exceeds maximum allowed size.",
  });
});

test("Worker entrypoint health route and strict App Check enforcement behave correctly", async () => {
  const healthRes = await workerApp.fetch(new Request("https://api.example.com/api/v1/health"));
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.firebasePlan, "spark");

  const unverifiedPost = await workerApp.fetch(
    new Request("https://api.example.com/api/v1/auth/signin-username", {
      method: "POST",
      body: JSON.stringify({ username: "Aizel", password: "test" }),
    })
  );
  assert.equal(unverifiedPost.status, 401);
  const errBody = await unverifiedPost.json();
  assert.equal(errBody.error.code, "unauthenticated");

  // IdentityToolkitClient request shape check
  const calls = [];
  const idClient = new IdentityToolkitClient(
    resolveWorkerConfig({ FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" }),
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({}) };
      },
    }
  );
  await idClient.setCustomUserClaims(AUTHORIZED_ADMIN_UID, { admin: true, role: "admin" });
  assert.equal(calls[0].body.localId, AUTHORIZED_ADMIN_UID);
  assert.equal(calls[0].body.customAttributes, JSON.stringify({ admin: true, role: "admin" }));
});
