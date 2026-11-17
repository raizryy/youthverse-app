import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
  INITIAL_ADMIN_UID,
  bootstrapInitialAdminHandler,
  verifyAdminAccessHandler,
  updateAdminRoleHandler,
  revokeAdminRoleHandler,
  updateUserAccountStatusHandler,
  approvePaymentOrderHandler,
  rejectPaymentOrderHandler,
  updateUserCoinsHandler,
  unlockPremiumChapterHandler,
  createSeriesHandler,
  updateSeriesHandler,
  deleteSeriesHandler,
  createChapterHandler,
  updateChapterHandler,
  deleteChapterHandler,
  updateAppSettingsHandler,
  upsertCoinPackageHandler,
  deleteCoinPackageHandler,
} from "./admin-service.mjs";

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-no-project";
const EMULATOR_REQUIRED =
  Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST) && Boolean(process.env.FIRESTORE_EMULATOR_HOST);

let app;
let adminAuth;
let adminDb;

async function clearEmulators() {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (authHost) {
    await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
      method: "DELETE",
    });
  }
  if (fsHost) {
    await fetch(
      `http://${fsHost}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
      { method: "DELETE" }
    );
  }
}

before(async () => {
  if (!EMULATOR_REQUIRED) return;
  app = initializeApp({ projectId: PROJECT_ID }, "youthverse-admin-service-test");
  adminAuth = getAuth(app);
  adminDb = getFirestore(app);
});

after(async () => {
  if (app) {
    await deleteApp(app);
  }
});

beforeEach(async () => {
  if (EMULATOR_REQUIRED) {
    await clearEmulators();
  }
});

async function seedAuthorizedAdmin(claims = { admin: true, role: "admin" }) {
  await adminAuth.createUser({
    uid: AUTHORIZED_ADMIN_UID,
    email: AUTHORIZED_ADMIN_EMAIL,
    password: "Password123!",
    emailVerified: true,
    displayName: AUTHORIZED_ADMIN_USERNAME,
  });
  if (claims) {
    await adminAuth.setCustomUserClaims(AUTHORIZED_ADMIN_UID, claims);
  }
  await adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).set({
    username: AUTHORIZED_ADMIN_USERNAME,
    usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
    uid: AUTHORIZED_ADMIN_UID,
    createdAt: new Date(),
  });
  await adminDb.collection("users").doc(AUTHORIZED_ADMIN_UID).set({
    uid: AUTHORIZED_ADMIN_UID,
    username: AUTHORIZED_ADMIN_USERNAME,
    usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
    email: AUTHORIZED_ADMIN_EMAIL,
    displayName: AUTHORIZED_ADMIN_USERNAME,
    role: claims?.admin ? "ADMIN" : "USER",
    provider: "password",
    preferredLanguage: "my",
    coinBalance: 0,
    accountStatus: "ACTIVE",
    createdAt: new Date(),
  });
}

async function seedUser(uid, email, claims = null, username = null) {
  await adminAuth.createUser({
    uid,
    email,
    password: "Password123!",
    emailVerified: true,
    displayName: username || email.split("@")[0],
  });
  if (claims) {
    await adminAuth.setCustomUserClaims(uid, claims);
  }
  const usernameLower = username ? username.toLowerCase() : null;
  if (usernameLower) {
    await adminDb.collection("usernames").doc(usernameLower).set({
      username,
      usernameLower,
      uid,
      createdAt: new Date(),
    });
  }
  await adminDb.collection("users").doc(uid).set({
    uid,
    username: username || "",
    usernameLower: usernameLower || "",
    email,
    displayName: username || email.split("@")[0],
    role: claims?.admin ? "ADMIN" : "USER",
    provider: "password",
    preferredLanguage: "en",
    coinBalance: 0,
    accountStatus: "ACTIVE",
    createdAt: new Date(),
  });
}

test(
  "Bootstrap initial admin requires exact UID + exact authorized email and locks after completion",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    // 1. Fails cleanly if AUTHORIZED_ADMIN_UID does not exist in Firebase Auth
    await assert.rejects(
      bootstrapInitialAdminHandler({
        auth: { uid: INITIAL_ADMIN_UID, token: { email: AUTHORIZED_ADMIN_EMAIL } },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );

    // 2. Non-initial user cannot trigger bootstrap even with matching email
    await seedUser("regular_uid", "user@example.com");
    await assert.rejects(
      bootstrapInitialAdminHandler({
        auth: { uid: "regular_uid", token: { email: AUTHORIZED_ADMIN_EMAIL } },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // 3. Initial UID with WRONG email is rejected
    await seedUser(AUTHORIZED_ADMIN_UID, "wrong-owner@example.com");
    await assert.rejects(
      bootstrapInitialAdminHandler({
        auth: { uid: AUTHORIZED_ADMIN_UID, token: { email: "wrong-owner@example.com" } },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Reset and seed exact UID + exact authorized email
    await clearEmulators();
    await seedUser(AUTHORIZED_ADMIN_UID, AUTHORIZED_ADMIN_EMAIL);

    const res = await bootstrapInitialAdminHandler({
      auth: { uid: AUTHORIZED_ADMIN_UID, token: { email: AUTHORIZED_ADMIN_EMAIL } },
      adminAuth,
      adminDb,
    });
    assert.equal(res.bootstrapped, true);
    assert.equal(res.admin, true);
    assert.equal(res.role, "admin");
    assert.equal(res.username, AUTHORIZED_ADMIN_USERNAME);

    const updatedAuthUser = await adminAuth.getUser(AUTHORIZED_ADMIN_UID);
    assert.deepEqual(updatedAuthUser.customClaims, { admin: true, role: "admin" });
    const usernameSnap = await adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).get();
    assert.equal(usernameSnap.data().uid, AUTHORIZED_ADMIN_UID);

    // 4. Second bootstrap attempt is blocked once /system/adminBootstrap is locked
    await assert.rejects(
      bootstrapInitialAdminHandler({
        auth: {
          uid: AUTHORIZED_ADMIN_UID,
          token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin" },
        },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );
  }
);

test(
  "Single authorized admin enforcement rejects spoofed UID, mismatched email, missing username, and multi-admin promotion",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    await seedAuthorizedAdmin({ admin: true, role: "admin" });
    await seedUser("other_user", "other@youthverse.app", { admin: true, role: "admin" }, "OtherUser");
    await seedUser("plain_user", "plain@youthverse.app", null, "PlainUser");

    const validAdminAuth = {
      uid: AUTHORIZED_ADMIN_UID,
      token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin" },
    };

    // Valid authorized admin passes verification
    const adminVerify = await verifyAdminAccessHandler({
      auth: validAdminAuth,
      adminAuth,
      adminDb,
    });
    assert.equal(adminVerify.authorized, true);
    assert.equal(adminVerify.isInitialAdmin, true);
    assert.equal(adminVerify.username, AUTHORIZED_ADMIN_USERNAME);

    // Wrong UID even WITH admin=true custom claims must fail
    await assert.rejects(
      verifyAdminAccessHandler({
        auth: {
          uid: "other_user",
          token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin" },
        },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Right UID but mismatched email in token must fail
    await assert.rejects(
      verifyAdminAccessHandler({
        auth: {
          uid: AUTHORIZED_ADMIN_UID,
          token: { email: "spoof@youthverse.app", admin: true, role: "admin" },
        },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Single-admin policy blocks promoting any second user to admin
    await assert.rejects(
      updateAdminRoleHandler({
        auth: validAdminAuth,
        data: { targetUid: "plain_user", admin: true },
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Revoking an unauthorized legacy admin claim works, while revoking initial admin is denied
    const revokeOther = await revokeAdminRoleHandler({
      auth: validAdminAuth,
      data: { targetUid: "other_user" },
      adminAuth,
      adminDb,
    });
    assert.equal(revokeOther.revoked, true);

    await assert.rejects(
      revokeAdminRoleHandler({
        auth: validAdminAuth,
        data: { targetUid: AUTHORIZED_ADMIN_UID },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );

    // Stale token predating revokeRefreshTokens is rejected
    const beforeTime = Math.floor(Date.now() / 1000) - 120;
    await adminAuth.revokeRefreshTokens(AUTHORIZED_ADMIN_UID);
    await assert.rejects(
      verifyAdminAccessHandler({
        auth: {
          uid: AUTHORIZED_ADMIN_UID,
          token: {
            email: AUTHORIZED_ADMIN_EMAIL,
            admin: true,
            role: "admin",
            auth_time: beforeTime,
          },
        },
        adminAuth,
        adminDb,
      }),
      { code: "unauthenticated" }
    );

    // Missing /usernames/aizel ownership denies admin verification
    await adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).delete();
    await assert.rejects(
      verifyAdminAccessHandler({
        auth: validAdminAuth,
        adminAuth,
        adminDb,
      }),
      { code: "permission-denied" }
    );

    // Restrict plain user updates auth.disabled & accountStatus
    await adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).set({
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      uid: AUTHORIZED_ADMIN_UID,
      createdAt: new Date(),
    });
    await updateUserAccountStatusHandler({
      auth: validAdminAuth,
      data: { targetUid: "plain_user", status: "RESTRICTED" },
      adminAuth,
      adminDb,
    });
    const plainAuth = await adminAuth.getUser("plain_user");
    assert.equal(plainAuth.disabled, true);
  }
);

test(
  "Payment order approval/rejection, duplicate protection, coin updates, and premium chapter unlock",
  { skip: !EMULATOR_REQUIRED },
  async () => {
    await seedAuthorizedAdmin({ admin: true, role: "admin" });
    await seedUser("reader_1", "reader1@youthverse.app", null, "ReaderOne");

    // Seed pending KBZPay order
    const orderRef = adminDb.collection("orders").doc("order_kbz_1");
    await orderRef.set({
      userId: "reader_1",
      packageId: "pack_100",
      packageName: "100 Coins Pack",
      amountMmk: 3000,
      coinsGranted: 100,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-998877",
      receiptImageUrl: "",
      status: "PENDING",
      createdAt: new Date(),
    });

    const adminCtx = {
      uid: AUTHORIZED_ADMIN_UID,
      token: { email: AUTHORIZED_ADMIN_EMAIL, admin: true, role: "admin" },
    };

    // Approve order atomically credits coins + logs transaction
    const approveRes = await approvePaymentOrderHandler({
      auth: adminCtx,
      data: { orderId: "order_kbz_1", reviewNote: "Verified KBZ ref" },
      adminAuth,
      adminDb,
    });
    assert.equal(approveRes.balanceBefore, 0);
    assert.equal(approveRes.balanceAfter, 100);

    // Duplicate approval must fail!
    await assert.rejects(
      approvePaymentOrderHandler({
        auth: adminCtx,
        data: { orderId: "order_kbz_1" },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );

    // Seed second order & reject -> coin balance stays 100
    await adminDb.collection("orders").doc("order_wave_2").set({
      userId: "reader_1",
      packageId: "pack_100",
      packageName: "100 Coins Pack",
      amountMmk: 3000,
      coinsGranted: 100,
      paymentMethod: "WAVEPAY",
      referenceId: "WAVE-BAD",
      status: "PENDING",
      createdAt: new Date(),
    });
    await rejectPaymentOrderHandler({
      auth: adminCtx,
      data: { orderId: "order_wave_2", reviewNote: "Invalid transaction ID" },
      adminAuth,
      adminDb,
    });

    // Direct coin adjustment + overdraft prevention
    await assert.rejects(
      updateUserCoinsHandler({
        auth: adminCtx,
        data: { targetUid: "reader_1", deltaCoins: -500, reason: "Invalid overdraft" },
        adminAuth,
        adminDb,
      }),
      { code: "failed-precondition" }
    );
    const adjustRes = await updateUserCoinsHandler({
      auth: adminCtx,
      data: { targetUid: "reader_1", deltaCoins: 20, reason: "Support bonus" },
      adminAuth,
      adminDb,
    });
    assert.equal(adjustRes.balanceAfter, 120);

    // Create series & premium chapter (protected body stored in chapterBodies)
    const seriesRes = await createSeriesHandler({
      auth: adminCtx,
      data: {
        title: "Starlight Chronicles",
        author: "Aung Kyaw",
        contentType: "NOVEL",
        language: "my",
        published: true,
        visibility: true,
        isPremium: true,
        defaultCoinCost: 30,
      },
      adminAuth,
      adminDb,
    });
    const chapterRes = await createChapterHandler({
      auth: adminCtx,
      data: {
        contentId: seriesRes.contentId,
        chapterNumber: 1,
        title: "Chapter 1",
        contentType: "TEXT",
        textContent: "Secret premium chapter text!",
        published: true,
        isPremium: true,
        coinCost: 30,
      },
      adminAuth,
      adminDb,
    });

    const publicChapSnap = await adminDb
      .collection("content")
      .doc(seriesRes.contentId)
      .collection("chapters")
      .doc(chapterRes.chapterId)
      .get();
    assert.equal(publicChapSnap.data().textContent, "");

    const bodySnap = await adminDb
      .collection("content")
      .doc(seriesRes.contentId)
      .collection("chapterBodies")
      .doc(chapterRes.chapterId)
      .get();
    assert.equal(bodySnap.data().textContent, "Secret premium chapter text!");

    // Reader unlocks premium chapter atomically (120 -> 90 coins)
    const unlockRes = await unlockPremiumChapterHandler({
      auth: { uid: "reader_1", token: {} },
      data: { contentId: seriesRes.contentId, chapterId: chapterRes.chapterId },
      adminDb,
    });
    assert.equal(unlockRes.unlocked, true);
    assert.equal(unlockRes.balanceAfter, 90);

    // Repeated unlock call is idempotent and does not double-charge
    const secondUnlock = await unlockPremiumChapterHandler({
      auth: { uid: "reader_1", token: {} },
      data: { contentId: seriesRes.contentId, chapterId: chapterRes.chapterId },
      adminDb,
    });
    assert.equal(secondUnlock.alreadyUnlocked, true);
    assert.equal(secondUnlock.balanceAfter, 90);

    // Update & delete chapter, series, settings, packages
    await updateSeriesHandler({
      auth: adminCtx,
      data: {
        contentId: seriesRes.contentId,
        title: "Starlight Chronicles Revised",
        author: "Aung Kyaw",
        contentType: "NOVEL",
      },
      adminAuth,
      adminDb,
    });
    await updateChapterHandler({
      auth: adminCtx,
      data: {
        contentId: seriesRes.contentId,
        chapterId: chapterRes.chapterId,
        chapterNumber: 1,
        title: "Chapter 1 Updated",
        contentType: "TEXT",
        textContent: "Updated free text",
        published: true,
        isPremium: false,
        coinCost: 0,
      },
      adminAuth,
      adminDb,
    });
    await deleteChapterHandler({
      auth: adminCtx,
      data: { contentId: seriesRes.contentId, chapterId: chapterRes.chapterId },
      adminAuth,
      adminDb,
    });
    await deleteSeriesHandler({
      auth: adminCtx,
      data: { contentId: seriesRes.contentId },
      adminAuth,
      adminDb,
    });

    await updateAppSettingsHandler({
      auth: adminCtx,
      data: {
        kbzPayAccountName: "YouthVerse Official",
        kbzPayPhone: "09123456789",
        kbzPayEnabled: true,
        wavePayAccountName: "YouthVerse Wave",
        wavePayPhone: "09987654321",
        wavePayEnabled: true,
        defaultChapterCoinCost: 25,
        supportedLanguages: ["my", "en"],
        enabledCategories: ["NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL"],
        maintenanceMode: false,
      },
      adminAuth,
      adminDb,
    });
    const settingsSnap = await adminDb.collection("appSettings").doc("config").get();
    assert.equal(settingsSnap.data().defaultChapterCoinCost, 25);

    const pkgRes = await upsertCoinPackageHandler({
      auth: adminCtx,
      data: { name: "Starter 50", coins: 50, bonusCoins: 5, priceMmk: 1500, active: true },
      adminAuth,
      adminDb,
    });
    assert.ok(pkgRes.packageId);
    await deleteCoinPackageHandler({
      auth: adminCtx,
      data: { packageId: pkgRes.packageId },
      adminAuth,
      adminDb,
    });
  }
);
