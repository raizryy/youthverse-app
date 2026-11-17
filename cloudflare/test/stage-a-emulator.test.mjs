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

async function signJwt(privateKey, payload, kid = "stage-a-emu-kid") {
  const header = { alg: "RS256", typ: "JWT", kid };
  const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const sig = await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, utf8ToBytes(input));
  return `${input}.${bytesToBase64Url(sig)}`;
}

async function makeAppCheckToken(nowSec = Math.floor(Date.now() / 1000)) {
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

async function createAuthAccountWithUid({ uid, email, password = "Password123!", displayName = "", emailVerified = true }) {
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
  publicJwk.kid = "stage-a-emu-kid";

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

async function callEndpoint(path, body = {}, { appCheck = null, bearer = null, ip = "198.51.100.10" } = {}) {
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

test(
  "Stage A Emulator: register, signIn, resetPassword, claimUsername + Firestore permission boundaries",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    // 1. Register with username
    const reg = await callEndpoint("/api/v1/auth/register-username", {
      username: "Reader_Alpha",
      email: "ReaderAlpha@Example.com",
      password: "Password123!",
      preferredLanguage: "en",
    });
    assert.equal(reg.status, 200);
    assert.equal(reg.json.created, true);
    assert.equal(reg.json.username, "Reader_Alpha");
    assert.ok(reg.json.uid);
    assert.ok(reg.json.customToken);

    // Verify Firestore documents
    const unameDoc = await fixture.firestore.getDocument("usernames/reader_alpha");
    assert.equal(unameDoc.exists, true);
    assert.equal(unameDoc.data.uid, reg.json.uid);

    const userDoc = await fixture.firestore.getDocument(`users/${reg.json.uid}`);
    assert.equal(userDoc.exists, true);
    assert.equal(userDoc.data.role, "USER");
    assert.equal(userDoc.data.coinBalance, 0);
    assert.equal("password" in userDoc.data, false);

    // Duplicate case-insensitive username -> 409 & zero orphan email
    const dupUsername = await callEndpoint("/api/v1/auth/register-username", {
      username: "READER_ALPHA",
      email: "other_alpha@example.com",
      password: "Password123!",
    });
    assert.equal(dupUsername.status, 409);
    assert.equal(dupUsername.json.error.code, "already-exists");
    await assert.rejects(fixture.identity.getUserByEmail("other_alpha@example.com"), { code: "not-found" });

    // Duplicate email -> 409 & zero orphan username lock
    const dupEmail = await callEndpoint("/api/v1/auth/register-username", {
      username: "Reader_Beta",
      email: "readeralpha@example.com",
      password: "Password123!",
    });
    assert.equal(dupEmail.status, 409);
    const unusedHandle = await fixture.firestore.getDocument("usernames/reader_beta");
    assert.equal(unusedHandle.exists, false);

    // Reserved admin username/email blocked -> 409
    const resAdminHandle = await callEndpoint("/api/v1/auth/register-username", {
      username: "Aizel",
      email: "attacker@example.com",
      password: "Password123!",
    });
    assert.equal(resAdminHandle.status, 409);

    // 2. Sign in with username (case-insensitive) -> customToken without leaking email
    const loginOk = await callEndpoint("/api/v1/auth/signin-username", {
      username: "reader_alpha",
      password: "Password123!",
    });
    assert.equal(loginOk.status, 200);
    assert.ok(loginOk.json.customToken);
    assert.equal(loginOk.json.username, "Reader_Alpha");
    assert.equal("email" in loginOk.json, false);

    // Wrong password & unknown username produce identical 401 message
    const loginWrongPwd = await callEndpoint("/api/v1/auth/signin-username", {
      username: "reader_alpha",
      password: "WrongPassword!",
    });
    const loginUnknownUser = await callEndpoint("/api/v1/auth/signin-username", {
      username: "no_such_handle_99",
      password: "Password123!",
    });
    assert.equal(loginWrongPwd.status, 401);
    assert.equal(loginUnknownUser.status, 401);
    assert.equal(loginWrongPwd.json.error.message, "Invalid username or password.");
    assert.equal(loginUnknownUser.json.error.message, "Invalid username or password.");

    // 3. Password reset by username: both valid and unknown handles return { accepted: true }
    const resetKnown = await callEndpoint("/api/v1/auth/reset-password-username", {
      username: "reader_alpha",
    });
    const resetUnknown = await callEndpoint("/api/v1/auth/reset-password-username", {
      username: "ghost_handle",
    });
    assert.equal(resetKnown.status, 200);
    assert.deepEqual(resetKnown.json, { accepted: true });
    assert.equal(resetUnknown.status, 200);
    assert.deepEqual(resetUnknown.json, { accepted: true });

    // 4. claimUsername for legacy user without username
    await createAuthAccountWithUid({
      uid: "legacy_user_1",
      email: "legacy1@example.com",
      emailVerified: true,
    });
    const legacyToken = await makeIdToken({
      uid: "legacy_user_1",
      email: "legacy1@example.com",
      emailVerified: true,
    });

    // Cannot claim reserved Aizel
    const claimReserved = await callEndpoint(
      "/api/v1/auth/claim-username",
      { username: "AiZeL" },
      { bearer: legacyToken }
    );
    assert.equal(claimReserved.status, 403);

    // Cannot steal existing reader_alpha
    const claimTaken = await callEndpoint(
      "/api/v1/auth/claim-username",
      { username: "reader_alpha" },
      { bearer: legacyToken }
    );
    assert.equal(claimTaken.status, 409);

    // Valid first-time claim succeeds
    const claimOk = await callEndpoint(
      "/api/v1/auth/claim-username",
      { username: "Legacy_One" },
      { bearer: legacyToken }
    );
    assert.equal(claimOk.status, 200);
    assert.equal(claimOk.json.claimed, true);
    assert.equal(claimOk.json.usernameLower, "legacy_one");

    // Changing handle afterwards blocked -> 412
    const claimChange = await callEndpoint(
      "/api/v1/auth/claim-username",
      { username: "Legacy_Two" },
      { bearer: legacyToken }
    );
    assert.equal(claimChange.status, 412);

    // 5. Verify live Firestore security rules block direct client privilege/directory writes
    const signedInClient = await signInEmulatorRest({
      email: "readeralpha@example.com",
      password: "Password123!",
    });
    const clientHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${signedInClient.idToken}`,
    };
    const directUsernameWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/usernames/forged_name`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({
          fields: {
            uid: { stringValue: reg.json.uid },
            username: { stringValue: "forged_name" },
            usernameLower: { stringValue: "forged_name" },
          },
        }),
      }
    );
    assert.equal(directUsernameWrite.status, 403);

    const directBootstrapWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/system/adminBootstrap`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({
          fields: { completed: { booleanValue: true } },
        }),
      }
    );
    assert.equal(directBootstrapWrite.status, 403);

    // Direct client attempt to escalate own role to ADMIN or inflate coinBalance -> 403
    const roleEscalationWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${reg.json.uid}?updateMask.fieldPaths=role`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({
          fields: { role: { stringValue: "ADMIN" } },
        }),
      }
    );
    assert.equal(roleEscalationWrite.status, 403);

    const coinEscalationWrite = await fetch(
      `http://${FIRESTORE_EMULATOR}/v1/projects/${PROJECT_ID}/databases/(default)/documents/users/${reg.json.uid}?updateMask.fieldPaths=coinBalance`,
      {
        method: "PATCH",
        headers: clientHeaders,
        body: JSON.stringify({
          fields: { coinBalance: { integerValue: "99999" } },
        }),
      }
    );
    assert.equal(coinEscalationWrite.status, 403);
  }
);

test(
  "Stage A Emulator: bootstrapInitialAdmin, verifyAdminAccess, updateAdminRole, revokeAdminRole, updateUserAccountStatus",
  { skip: !EMULATOR_ACTIVE },
  async () => {
    // Seed regular user & rogue legacy-admin user & authorized admin Auth account
    await createAuthAccountWithUid({
      uid: "regular_uid_1",
      email: "regular1@example.com",
      emailVerified: true,
    });
    await fixture.firestore.setDocument("users/regular_uid_1", {
      uid: "regular_uid_1",
      email: "regular1@example.com",
      username: "RegularOne",
      usernameLower: "regularone",
      role: "USER",
      accountStatus: "ACTIVE",
      coinBalance: 0,
    });

    await createAuthAccountWithUid({
      uid: "rogue_admin_uid",
      email: "rogue@example.com",
      emailVerified: true,
    });
    await fixture.identity.setCustomUserClaims("rogue_admin_uid", { admin: true, role: "admin" });
    await fixture.firestore.setDocument("users/rogue_admin_uid", {
      uid: "rogue_admin_uid",
      email: "rogue@example.com",
      role: "ADMIN",
      accountStatus: "ACTIVE",
    });
    await fixture.firestore.setDocument("admins/rogue_admin_uid", {
      uid: "rogue_admin_uid",
      role: "admin",
    });

    // 1. Bootstrap fails cleanly if AUTHORIZED_ADMIN_UID doesn't exist yet -> 412
    const unseededAdminToken = await makeIdToken({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
    });
    const missingAuthBootstrap = await callEndpoint(
      "/api/v1/admin/bootstrap",
      {},
      { bearer: unseededAdminToken }
    );
    assert.equal(missingAuthBootstrap.status, 412);

    // 2. Non-authorized UID rejected -> 403
    const regularToken = await makeIdToken({
      uid: "regular_uid_1",
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
    });
    const badUidBootstrap = await callEndpoint(
      "/api/v1/admin/bootstrap",
      {},
      { bearer: regularToken }
    );
    assert.equal(badUidBootstrap.status, 403);

    // 3. Authorized UID with unverified email rejected -> 403
    await createAuthAccountWithUid({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      displayName: AUTHORIZED_ADMIN_USERNAME,
      emailVerified: false,
    });
    const unverifiedBootstrap = await callEndpoint(
      "/api/v1/admin/bootstrap",
      {},
      { bearer: unseededAdminToken }
    );
    assert.equal(unverifiedBootstrap.status, 403);

    // 4. Verify email -> mint post-creation session token -> Bootstrap succeeds once
    await fixture.identity.updateUser(AUTHORIZED_ADMIN_UID, { emailVerified: true });
    const verifiedAdminSessionToken = await makeIdToken({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
    });
    const okBootstrap = await callEndpoint(
      "/api/v1/admin/bootstrap",
      {},
      { bearer: verifiedAdminSessionToken }
    );
    assert.equal(okBootstrap.status, 200);
    assert.equal(okBootstrap.json.bootstrapped, true);
    assert.equal(okBootstrap.json.username, AUTHORIZED_ADMIN_USERNAME);

    const liveAdminRecord = await fixture.identity.getUser(AUTHORIZED_ADMIN_UID);
    assert.deepEqual(liveAdminRecord.customClaims, { admin: true, role: "admin" });
    const lockDoc = await fixture.firestore.getDocument("system/adminBootstrap");
    assert.equal(lockDoc.exists, true);
    assert.equal(lockDoc.data.completed, true);

    // 5. Duplicate bootstrap attempt fails -> 412
    const adminFreshToken = await makeIdToken({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      claims: { admin: true, role: "admin" },
    });
    const dupBootstrap = await callEndpoint(
      "/api/v1/admin/bootstrap",
      {},
      { bearer: adminFreshToken }
    );
    assert.equal(dupBootstrap.status, 412);

    // 6. verifyAdminAccess succeeds for Aizel, rejects rogue UID even with admin claims, rejects missing App Check
    const verifyOk = await callEndpoint("/api/v1/admin/verify-access", {}, { bearer: adminFreshToken });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.json.authorized, true);
    assert.equal(verifyOk.json.isInitialAdmin, true);

    const missingAppCheckVerify = await callEndpoint(
      "/api/v1/admin/verify-access",
      {},
      { appCheck: false, bearer: adminFreshToken }
    );
    assert.equal(missingAppCheckVerify.status, 401);

    const rogueToken = await makeIdToken({
      uid: "rogue_admin_uid",
      email: "rogue@example.com",
      emailVerified: true,
      claims: { admin: true, role: "admin" },
    });
    const verifyRogue = await callEndpoint("/api/v1/admin/verify-access", {}, { bearer: rogueToken });
    assert.equal(verifyRogue.status, 403);

    // 7. updateAdminRole blocks promoting any extra admin -> 403
    const promoteAttempt = await callEndpoint(
      "/api/v1/admin/update-role",
      { targetUid: "regular_uid_1", admin: true },
      { bearer: adminFreshToken }
    );
    assert.equal(promoteAttempt.status, 403);

    // 8. revokeAdminRole clears rogue admin claims, revokes refresh tokens, deletes /admins doc
    const revokeRogue = await callEndpoint(
      "/api/v1/admin/revoke-role",
      { targetUid: "rogue_admin_uid" },
      { bearer: adminFreshToken }
    );
    assert.equal(revokeRogue.status, 200);
    assert.equal(revokeRogue.json.revoked, true);
    const updatedRogue = await fixture.identity.getUser("rogue_admin_uid");
    assert.deepEqual(updatedRogue.customClaims, { admin: false, role: "user" });
    assert.equal((await fixture.firestore.getDocument("admins/rogue_admin_uid")).exists, false);
    assert.equal((await fixture.firestore.getDocument("users/rogue_admin_uid")).data.role, "USER");

    // Cannot revoke initial admin -> 412
    const revokeInitial = await callEndpoint(
      "/api/v1/admin/revoke-role",
      { targetUid: AUTHORIZED_ADMIN_UID },
      { bearer: adminFreshToken }
    );
    assert.equal(revokeInitial.status, 412);

    // 9. updateUserAccountStatus restricts regular_uid_1, blocks sign-in & authenticated calls, then restores
    const restrictRes = await callEndpoint(
      "/api/v1/admin/update-user-status",
      { targetUid: "regular_uid_1", status: "RESTRICTED" },
      { bearer: adminFreshToken }
    );
    assert.equal(restrictRes.status, 200);
    assert.equal(restrictRes.json.accountStatus, "RESTRICTED");
    const restrictedAuth = await fixture.identity.getUser("regular_uid_1");
    assert.equal(restrictedAuth.disabled, true);

    // Restricted user cannot claim username -> 403, nor signInWithUsername -> 403
    await fixture.firestore.setDocument("usernames/regularone", {
      uid: "regular_uid_1",
      username: "RegularOne",
      usernameLower: "regularone",
    });
    const restrictedSignIn = await callEndpoint("/api/v1/auth/signin-username", {
      username: "regularone",
      password: "Password123!",
    });
    assert.equal(restrictedSignIn.status, 403);

    const restrictedBearer = await makeIdToken({
      uid: "regular_uid_1",
      email: "regular1@example.com",
      emailVerified: true,
    });
    const claimWhileRestricted = await callEndpoint(
      "/api/v1/auth/claim-username",
      { username: "NewName123" },
      { bearer: restrictedBearer }
    );
    assert.equal(claimWhileRestricted.status, 403);

    // Also test Firestore-only restriction (Auth enabled, users/{uid}.accountStatus == RESTRICTED)
    await fixture.identity.updateUser("regular_uid_1", { disabled: false });
    const firestoreOnlyRestrictedSignIn = await callEndpoint("/api/v1/auth/signin-username", {
      username: "regularone",
      password: "Password123!",
    });
    assert.equal(firestoreOnlyRestrictedSignIn.status, 403);

    // Cannot restrict initial admin -> 412
    const restrictAdmin = await callEndpoint(
      "/api/v1/admin/update-user-status",
      { targetUid: AUTHORIZED_ADMIN_UID, status: "RESTRICTED" },
      { bearer: adminFreshToken }
    );
    assert.equal(restrictAdmin.status, 412);

    // Re-activate user -> 200
    const reactivateRes = await callEndpoint(
      "/api/v1/admin/update-user-status",
      { targetUid: "regular_uid_1", status: "ACTIVE" },
      { bearer: adminFreshToken }
    );
    assert.equal(reactivateRes.status, 200);
    assert.equal((await fixture.identity.getUser("regular_uid_1")).disabled, false);

    // 10. Revoked session token for admin is rejected -> 401
    await fixture.identity.revokeRefreshTokens(AUTHORIZED_ADMIN_UID);
    const staleAdminToken = await makeIdToken({
      uid: AUTHORIZED_ADMIN_UID,
      email: AUTHORIZED_ADMIN_EMAIL,
      emailVerified: true,
      claims: { admin: true, role: "admin" },
      authTime: Math.floor(Date.now() / 1000) - 120,
    });
    const staleVerify = await callEndpoint(
      "/api/v1/admin/verify-access",
      {},
      { bearer: staleAdminToken }
    );
    assert.equal(staleVerify.status, 401);
  }
);
