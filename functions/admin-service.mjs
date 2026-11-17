import { FieldValue } from "firebase-admin/firestore";

export class HttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HttpsError";
    this.code = code;
  }
}

export const AUTHORIZED_ADMIN_UID = "R5idvX3ZhUUieWCi0mYFCESwPSA3";
export const INITIAL_ADMIN_UID = AUTHORIZED_ADMIN_UID;
export const AUTHORIZED_ADMIN_EMAIL = "lwin09528@gmail.com";
export const AUTHORIZED_ADMIN_USERNAME = "Aizel";
export const AUTHORIZED_ADMIN_USERNAME_LOWER = "aizel";

const ALLOWED_CONTENT_TYPES = new Set([
  "NOVEL",
  "MANGA",
  "MANHUA",
  "MANHWA",
  "LIGHT_NOVEL",
]);
const ALLOWED_LANGUAGES = new Set(["my", "en"]);
const ALLOWED_SERIES_STATUSES = new Set(["ONGOING", "COMPLETED"]);
const ALLOWED_CHAPTER_TYPES = new Set(["TEXT", "IMAGE"]);
const ALLOWED_ACCOUNT_STATUSES = new Set(["ACTIVE", "RESTRICTED"]);
const VALID_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

function assertValidId(value, fieldName = "id") {
  if (typeof value !== "string" || !VALID_ID_REGEX.test(value)) {
    throw new HttpsError("invalid-argument", `A valid ${fieldName} is required.`);
  }
  return value;
}

function assertBoundedString(value, fieldName, { min = 0, max = 500, defaultValue = "" } = {}) {
  if (value === undefined || value === null) {
    if (min > 0) {
      throw new HttpsError("invalid-argument", `${fieldName} is required.`);
    }
    return defaultValue;
  }
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpsError(
      "invalid-argument",
      `${fieldName} must be between ${min} and ${max} characters.`
    );
  }
  return trimmed;
}

function assertNonNegativeInt(value, fieldName, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpsError("invalid-argument", `${fieldName} must be a non-negative integer.`);
  }
  return value;
}

async function writeAuditLog(adminDb, { action, actorUid, targetId = "", metadata = {} }) {
  await adminDb.collection("adminAuditLogs").add({
    action,
    actorUid,
    targetId,
    metadata,
    createdAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Verifies that the caller matches ALL THREE authorized admin identifiers
 * (UID, email, and username Aizel), holds an active server-issued admin custom
 * claim, and is not disabled or restricted.
 */
export async function requireVerifiedAdmin({ auth, adminAuth, adminDb }) {
  if (!auth || !auth.uid) {
    throw new HttpsError("unauthenticated", "Sign in is required.");
  }

  if (auth.uid !== AUTHORIZED_ADMIN_UID) {
    throw new HttpsError(
      "permission-denied",
      "Administrator access is strictly restricted to the authorized owner account."
    );
  }

  const tokenClaims = auth.token || {};
  const tokenEmail = String(tokenClaims.email || "").trim().toLowerCase();
  if (tokenEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new HttpsError(
      "permission-denied",
      "Administrator email identity mismatch."
    );
  }

  const tokenHasAdmin =
    tokenClaims.admin === true &&
    (tokenClaims.role == null || tokenClaims.role === "admin");
  if (!tokenHasAdmin) {
    throw new HttpsError("permission-denied", "Administrator permission is required.");
  }

  let userRecord;
  try {
    userRecord = await adminAuth.getUser(auth.uid);
  } catch (err) {
    if (err?.code === "auth/user-not-found") {
      throw new HttpsError("unauthenticated", "Authenticated account no longer exists.");
    }
    throw new HttpsError("internal", "Unable to verify administrator identity.");
  }

  if (userRecord.disabled) {
    throw new HttpsError("permission-denied", "This administrator account has been disabled.");
  }

  const liveEmail = String(userRecord.email || "").trim().toLowerCase();
  if (liveEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new HttpsError(
      "permission-denied",
      "Authenticated Firebase email does not match the authorized administrator email."
    );
  }

  const liveClaims = userRecord.customClaims || {};
  const liveHasAdmin =
    liveClaims.admin === true &&
    (liveClaims.role == null || liveClaims.role === "admin");
  if (!liveHasAdmin) {
    throw new HttpsError(
      "permission-denied",
      "Administrator privileges have been revoked. Please refresh your session."
    );
  }

  if (userRecord.tokensValidAfterTime && tokenClaims.auth_time != null) {
    const validAfterSeconds = Math.floor(Date.parse(userRecord.tokensValidAfterTime) / 1000);
    if (Number.isFinite(validAfterSeconds) && tokenClaims.auth_time + 1 < validAfterSeconds) {
      throw new HttpsError(
        "unauthenticated",
        "Your session token has expired or been revoked. Please sign in again."
      );
    }
  }

  const [userSnap, usernameSnap] = await Promise.all([
    adminDb.collection("users").doc(auth.uid).get(),
    adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER).get(),
  ]);

  if (!usernameSnap.exists || usernameSnap.data()?.uid !== AUTHORIZED_ADMIN_UID) {
    throw new HttpsError(
      "permission-denied",
      "Authorized administrator username verification failed."
    );
  }

  if (userSnap.exists) {
    const userData = userSnap.data();
    if (userData?.accountStatus === "RESTRICTED") {
      throw new HttpsError("permission-denied", "This administrator account is restricted.");
    }
    const profileUsernameLower = String(userData?.usernameLower || "").trim().toLowerCase();
    if (profileUsernameLower && profileUsernameLower !== AUTHORIZED_ADMIN_USERNAME_LOWER) {
      throw new HttpsError(
        "permission-denied",
        "Administrator profile username mismatch."
      );
    }
  }

  return {
    uid: auth.uid,
    email: AUTHORIZED_ADMIN_EMAIL,
    username: AUTHORIZED_ADMIN_USERNAME,
    claims: liveClaims,
  };
}

/**
 * One-time server-enforced bootstrap strictly for the authorized administrator
 * matching UID R5idvX3ZhUUieWCi0mYFCESwPSA3 and email lwin09528@gmail.com.
 */
export async function bootstrapInitialAdminHandler({ auth, adminAuth, adminDb }) {
  if (!auth || !auth.uid) {
    throw new HttpsError("unauthenticated", "Sign in is required.");
  }
  if (auth.uid !== AUTHORIZED_ADMIN_UID) {
    throw new HttpsError(
      "permission-denied",
      "Bootstrap is strictly restricted to the authorized administrator UID."
    );
  }

  let userRecord;
  try {
    userRecord = await adminAuth.getUser(AUTHORIZED_ADMIN_UID);
  } catch (err) {
    if (err?.code === "auth/user-not-found") {
      throw new HttpsError(
        "failed-precondition",
        "Authorized administrator UID was not found in Firebase Authentication."
      );
    }
    throw new HttpsError("internal", "Unable to inspect authorized administrator account.");
  }

  if (userRecord.disabled) {
    throw new HttpsError("failed-precondition", "Authorized administrator account is disabled.");
  }

  const liveEmail = String(userRecord.email || "").trim().toLowerCase();
  if (liveEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new HttpsError(
      "permission-denied",
      "Authorized administrator email verification failed."
    );
  }

  const bootstrapRef = adminDb.collection("system").doc("adminBootstrap");
  const existingBootstrap = await bootstrapRef.get();
  if (existingBootstrap.exists && existingBootstrap.data()?.completed === true) {
    throw new HttpsError(
      "failed-precondition",
      "Initial administrator bootstrap has already been completed."
    );
  }

  const newClaims = {
    ...(userRecord.customClaims || {}),
    admin: true,
    role: "admin",
  };
  await adminAuth.setCustomUserClaims(AUTHORIZED_ADMIN_UID, newClaims);

  const userRef = adminDb.collection("users").doc(AUTHORIZED_ADMIN_UID);
  const adminRef = adminDb.collection("admins").doc(AUTHORIZED_ADMIN_UID);
  const usernameRef = adminDb.collection("usernames").doc(AUTHORIZED_ADMIN_USERNAME_LOWER);

  await adminDb.runTransaction(async (tx) => {
    const [lockSnap, userSnap, usernameSnap] = await Promise.all([
      tx.get(bootstrapRef),
      tx.get(userRef),
      tx.get(usernameRef),
    ]);

    if (lockSnap.exists && lockSnap.data()?.completed === true) {
      throw new HttpsError(
        "failed-precondition",
        "Initial administrator bootstrap has already been completed."
      );
    }

    if (usernameSnap.exists && usernameSnap.data()?.uid !== AUTHORIZED_ADMIN_UID) {
      throw new HttpsError(
        "failed-precondition",
        "Authorized administrator username is already assigned to another account."
      );
    }

    tx.set(bootstrapRef, {
      completed: true,
      initialAdminUid: AUTHORIZED_ADMIN_UID,
      authorizedAdminEmail: AUTHORIZED_ADMIN_EMAIL,
      authorizedAdminUsername: AUTHORIZED_ADMIN_USERNAME,
      completedBy: auth.uid,
      completedAt: FieldValue.serverTimestamp(),
    });

    tx.set(usernameRef, {
      username: AUTHORIZED_ADMIN_USERNAME,
      usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
      uid: AUTHORIZED_ADMIN_UID,
      createdAt: FieldValue.serverTimestamp(),
    });

    if (userSnap.exists) {
      tx.update(userRef, {
        uid: AUTHORIZED_ADMIN_UID,
        username: AUTHORIZED_ADMIN_USERNAME,
        usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
        email: AUTHORIZED_ADMIN_EMAIL,
        emailVerified: Boolean(userRecord.emailVerified),
        role: "ADMIN",
        accountStatus: "ACTIVE",
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.set(userRef, {
        uid: AUTHORIZED_ADMIN_UID,
        username: AUTHORIZED_ADMIN_USERNAME,
        usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
        email: AUTHORIZED_ADMIN_EMAIL,
        displayName: userRecord.displayName || AUTHORIZED_ADMIN_USERNAME,
        photoUrl: userRecord.photoURL || "",
        provider: "password",
        role: "ADMIN",
        emailVerified: Boolean(userRecord.emailVerified),
        preferredLanguage: "my",
        coinBalance: 0,
        accountStatus: "ACTIVE",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(adminRef, {
      uid: AUTHORIZED_ADMIN_UID,
      username: AUTHORIZED_ADMIN_USERNAME,
      email: AUTHORIZED_ADMIN_EMAIL,
      role: "admin",
      addedAt: FieldValue.serverTimestamp(),
      addedBy: "bootstrapInitialAdmin",
    });
  });

  await writeAuditLog(adminDb, {
    action: "BOOTSTRAP_INITIAL_ADMIN",
    actorUid: auth.uid,
    targetId: AUTHORIZED_ADMIN_UID,
  });

  return {
    bootstrapped: true,
    uid: AUTHORIZED_ADMIN_UID,
    username: AUTHORIZED_ADMIN_USERNAME,
    email: AUTHORIZED_ADMIN_EMAIL,
    admin: true,
    role: "admin",
  };
}

export async function verifyAdminAccessHandler({ auth, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  return {
    authorized: true,
    uid: actor.uid,
    username: actor.username,
    admin: true,
    role: "admin",
    isInitialAdmin: actor.uid === INITIAL_ADMIN_UID,
  };
}

export async function updateAdminRoleHandler({ auth, data, adminAuth, adminDb }) {
  await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const makeAdmin = data?.admin === undefined ? true : Boolean(data.admin);

  if (!makeAdmin) {
    return revokeAdminRoleHandler({ auth, data: { targetUid }, adminAuth, adminDb });
  }

  throw new HttpsError(
    "permission-denied",
    "Single-administrator policy is enforced. Additional administrator accounts cannot be created or promoted."
  );
}

export async function revokeAdminRoleHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const targetUid = assertValidId(data?.targetUid, "targetUid");

  if (targetUid === actor.uid) {
    throw new HttpsError(
      "failed-precondition",
      "Administrators cannot revoke their own privileges."
    );
  }
  if (targetUid === INITIAL_ADMIN_UID) {
    throw new HttpsError(
      "failed-precondition",
      "The designated initial administrator cannot be revoked."
    );
  }

  let targetUser;
  try {
    targetUser = await adminAuth.getUser(targetUid);
  } catch (err) {
    if (err?.code === "auth/user-not-found") {
      throw new HttpsError("not-found", "Target user was not found.");
    }
    throw new HttpsError("internal", "Unable to inspect target user.");
  }

  const updatedClaims = {
    ...(targetUser.customClaims || {}),
    admin: false,
    role: "user",
  };
  await adminAuth.setCustomUserClaims(targetUid, updatedClaims);
  await adminAuth.revokeRefreshTokens(targetUid);

  const userRef = adminDb.collection("users").doc(targetUid);
  const userSnap = await userRef.get();
  if (userSnap.exists) {
    await userRef.update({
      role: "USER",
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await adminDb.collection("admins").doc(targetUid).delete();

  await writeAuditLog(adminDb, {
    action: "REVOKE_ADMIN_ROLE",
    actorUid: actor.uid,
    targetId: targetUid,
  });

  return {
    revoked: true,
    targetUid,
    admin: false,
    role: "user",
  };
}

export async function updateUserAccountStatusHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const status = assertBoundedString(data?.status, "status", { min: 1, max: 30 }).toUpperCase();
  if (!ALLOWED_ACCOUNT_STATUSES.has(status)) {
    throw new HttpsError("invalid-argument", "Invalid account status.");
  }

  if (status === "RESTRICTED") {
    if (targetUid === actor.uid) {
      throw new HttpsError("failed-precondition", "You cannot restrict your own account.");
    }
    if (targetUid === INITIAL_ADMIN_UID) {
      throw new HttpsError(
        "failed-precondition",
        "The initial administrator account cannot be restricted."
      );
    }
  }

  await adminAuth.updateUser(targetUid, { disabled: status === "RESTRICTED" });
  if (status === "RESTRICTED") {
    await adminAuth.revokeRefreshTokens(targetUid);
  }

  const userRef = adminDb.collection("users").doc(targetUid);
  const snap = await userRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", "User profile was not found.");
  }
  await userRef.update({
    accountStatus: status,
    updatedAt: FieldValue.serverTimestamp(),
  });

  await writeAuditLog(adminDb, {
    action: "UPDATE_USER_STATUS",
    actorUid: actor.uid,
    targetId: targetUid,
    metadata: { status },
  });

  return { updated: true, targetUid, accountStatus: status };
}

export async function approvePaymentOrderHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const orderId = assertValidId(data?.orderId, "orderId");
  const reviewNote = assertBoundedString(data?.reviewNote, "reviewNote", {
    min: 0,
    max: 300,
    defaultValue: "Approved payment order",
  });

  const orderRef = adminDb.collection("orders").doc(orderId);
  const txRef = adminDb.collection("transactions").doc();

  const outcome = await adminDb.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new HttpsError("not-found", "Payment order was not found.");
    }
    const order = orderSnap.data();
    if (order.status !== "PENDING") {
      throw new HttpsError(
        "failed-precondition",
        `Order has already been ${String(order.status || "processed").toLowerCase()}.`
      );
    }

    const coinsGranted = Number(order.coinsGranted || 0);
    if (!Number.isSafeInteger(coinsGranted) || coinsGranted <= 0) {
      throw new HttpsError("failed-precondition", "Order contains an invalid coin amount.");
    }

    const userId = assertValidId(order.userId, "userId");
    const userRef = adminDb.collection("users").doc(userId);
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new HttpsError("failed-precondition", "Order owner profile does not exist.");
    }

    const previousBalance = Number(userSnap.data()?.coinBalance || 0);
    const newBalance = previousBalance + coinsGranted;

    tx.update(orderRef, {
      status: "APPROVED",
      reviewedBy: actor.uid,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewNote,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.update(userRef, {
      coinBalance: newBalance,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(txRef, {
      userId,
      type: "PAYMENT_TOPUP",
      amountCoins: coinsGranted,
      balanceBefore: previousBalance,
      balanceAfter: newBalance,
      orderId,
      paymentMethod: order.paymentMethod || "",
      referenceId: order.referenceId || "",
      note: reviewNote,
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
    });

    return {
      approved: true,
      orderId,
      userId,
      coinsGranted,
      balanceBefore: previousBalance,
      balanceAfter: newBalance,
    };
  });

  await writeAuditLog(adminDb, {
    action: "APPROVE_PAYMENT_ORDER",
    actorUid: actor.uid,
    targetId: orderId,
    metadata: {
      userId: outcome.userId,
      coinsGranted: outcome.coinsGranted,
      balanceAfter: outcome.balanceAfter,
    },
  });

  return outcome;
}

export async function rejectPaymentOrderHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const orderId = assertValidId(data?.orderId, "orderId");
  const reviewNote = assertBoundedString(data?.reviewNote, "reviewNote", {
    min: 0,
    max: 300,
    defaultValue: "Rejected by administrator",
  });

  const orderRef = adminDb.collection("orders").doc(orderId);
  const txRef = adminDb.collection("transactions").doc();

  const outcome = await adminDb.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new HttpsError("not-found", "Payment order was not found.");
    }
    const order = orderSnap.data();
    if (order.status !== "PENDING") {
      throw new HttpsError(
        "failed-precondition",
        `Order has already been ${String(order.status || "processed").toLowerCase()}.`
      );
    }

    const userId = assertValidId(order.userId, "userId");
    const userSnap = await tx.get(adminDb.collection("users").doc(userId));
    const currentBalance = userSnap.exists ? Number(userSnap.data()?.coinBalance || 0) : 0;

    tx.update(orderRef, {
      status: "REJECTED",
      reviewedBy: actor.uid,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewNote,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(txRef, {
      userId,
      type: "PAYMENT_REJECTED",
      amountCoins: 0,
      balanceBefore: currentBalance,
      balanceAfter: currentBalance,
      orderId,
      paymentMethod: order.paymentMethod || "",
      referenceId: order.referenceId || "",
      note: reviewNote,
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
    });

    return {
      rejected: true,
      orderId,
      userId,
    };
  });

  await writeAuditLog(adminDb, {
    action: "REJECT_PAYMENT_ORDER",
    actorUid: actor.uid,
    targetId: orderId,
    metadata: { userId: outcome.userId, reviewNote },
  });

  return outcome;
}

export async function updateUserCoinsHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const deltaCoins = data?.deltaCoins;
  if (typeof deltaCoins !== "number" || !Number.isSafeInteger(deltaCoins) || deltaCoins === 0) {
    throw new HttpsError("invalid-argument", "deltaCoins must be a non-zero integer.");
  }
  const reason = assertBoundedString(data?.reason, "reason", {
    min: 1,
    max: 300,
  });

  const userRef = adminDb.collection("users").doc(targetUid);
  const txRef = adminDb.collection("transactions").doc();

  const outcome = await adminDb.runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new HttpsError("not-found", "Target user profile was not found.");
    }
    const previousBalance = Number(userSnap.data()?.coinBalance || 0);
    const newBalance = previousBalance + deltaCoins;
    if (newBalance < 0) {
      throw new HttpsError(
        "failed-precondition",
        "Insufficient user coin balance for this deduction."
      );
    }

    tx.update(userRef, {
      coinBalance: newBalance,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(txRef, {
      userId: targetUid,
      type: deltaCoins > 0 ? "ADMIN_CREDIT" : "ADMIN_DEBIT",
      amountCoins: deltaCoins,
      balanceBefore: previousBalance,
      balanceAfter: newBalance,
      note: reason,
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
    });

    return {
      updated: true,
      targetUid,
      deltaCoins,
      balanceBefore: previousBalance,
      balanceAfter: newBalance,
    };
  });

  await writeAuditLog(adminDb, {
    action: "UPDATE_USER_COINS",
    actorUid: actor.uid,
    targetId: targetUid,
    metadata: {
      deltaCoins,
      balanceBefore: outcome.balanceBefore,
      balanceAfter: outcome.balanceAfter,
      reason,
    },
  });

  return outcome;
}

export async function unlockPremiumChapterHandler({ auth, data, adminDb }) {
  if (!auth || !auth.uid) {
    throw new HttpsError("unauthenticated", "Sign in is required to unlock chapters.");
  }
  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterId = assertValidId(data?.chapterId, "chapterId");

  const userRef = adminDb.collection("users").doc(auth.uid);
  const contentRef = adminDb.collection("content").doc(contentId);
  const chapterRef = contentRef.collection("chapters").doc(chapterId);
  const unlockRef = userRef.collection("unlockedChapters").doc(`${contentId}_${chapterId}`);
  const txRef = adminDb.collection("transactions").doc();

  return adminDb.runTransaction(async (tx) => {
    const [userSnap, contentSnap, chapterSnap, unlockSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(contentRef),
      tx.get(chapterRef),
      tx.get(unlockRef),
    ]);

    if (!userSnap.exists) {
      throw new HttpsError("failed-precondition", "User profile was not found.");
    }
    const userData = userSnap.data();
    if (userData?.accountStatus === "RESTRICTED") {
      throw new HttpsError("permission-denied", "Your account is currently restricted.");
    }
    if (!contentSnap.exists || contentSnap.data()?.published !== true || contentSnap.data()?.visibility !== true) {
      throw new HttpsError("not-found", "Series is not available.");
    }
    if (!chapterSnap.exists || chapterSnap.data()?.published !== true) {
      throw new HttpsError("not-found", "Chapter is not available.");
    }

    const currentBalance = Number(userData?.coinBalance || 0);
    if (unlockSnap.exists) {
      return {
        unlocked: true,
        alreadyUnlocked: true,
        contentId,
        chapterId,
        coinCost: Number(chapterSnap.data()?.coinCost || 0),
        balanceAfter: currentBalance,
      };
    }

    const chapter = chapterSnap.data();
    const isPremium = chapter?.isPremium === true;
    const coinCost = isPremium ? Number(chapter?.coinCost || 0) : 0;

    if (!isPremium || coinCost <= 0) {
      tx.set(unlockRef, {
        contentId,
        chapterId,
        coinCost: 0,
        unlockedAt: FieldValue.serverTimestamp(),
      });
      return {
        unlocked: true,
        alreadyUnlocked: false,
        contentId,
        chapterId,
        coinCost: 0,
        balanceAfter: currentBalance,
      };
    }

    if (currentBalance < coinCost) {
      throw new HttpsError(
        "failed-precondition",
        `Insufficient coins. Need ${coinCost} coins, available ${currentBalance}.`
      );
    }

    const newBalance = currentBalance - coinCost;
    tx.update(userRef, {
      coinBalance: newBalance,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(unlockRef, {
      contentId,
      chapterId,
      coinCost,
      unlockedAt: FieldValue.serverTimestamp(),
    });
    tx.set(txRef, {
      userId: auth.uid,
      type: "CHAPTER_UNLOCK",
      amountCoins: -coinCost,
      balanceBefore: currentBalance,
      balanceAfter: newBalance,
      contentId,
      chapterId,
      note: `Unlocked chapter: ${chapter.title || chapterId}`,
      createdBy: auth.uid,
      createdAt: FieldValue.serverTimestamp(),
    });

    return {
      unlocked: true,
      alreadyUnlocked: false,
      contentId,
      chapterId,
      coinCost,
      balanceAfter: newBalance,
    };
  });
}

function normalizeSeriesPayload(data) {
  const title = assertBoundedString(data?.title, "title", { min: 1, max: 200 });
  const author = assertBoundedString(data?.author, "author", { min: 1, max: 150 });
  const contentType = assertBoundedString(data?.contentType || "NOVEL", "contentType", {
    min: 1,
    max: 30,
  }).toUpperCase();
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new HttpsError("invalid-argument", "Unsupported contentType.");
  }

  const language = assertBoundedString(data?.language || "my", "language", {
    min: 2,
    max: 10,
  }).toLowerCase();
  if (!ALLOWED_LANGUAGES.has(language)) {
    throw new HttpsError("invalid-argument", "Unsupported language.");
  }

  const status = assertBoundedString(data?.status || "ONGOING", "status", {
    min: 1,
    max: 20,
  }).toUpperCase();
  if (!ALLOWED_SERIES_STATUSES.has(status)) {
    throw new HttpsError("invalid-argument", "Unsupported series status.");
  }

  const rawGenres = Array.isArray(data?.genres) ? data.genres : [];
  if (rawGenres.length > 20) {
    throw new HttpsError("invalid-argument", "At most 20 genres are supported.");
  }
  const genres = rawGenres
    .filter((g) => typeof g === "string")
    .map((g) => g.trim())
    .filter(Boolean)
    .slice(0, 20);

  const alternativeTitle = assertBoundedString(data?.alternativeTitle, "alternativeTitle", { max: 200 });
  const description = assertBoundedString(data?.description, "description", { max: 5000 });
  const translator = assertBoundedString(data?.translator, "translator", { max: 150 });
  const coverUrl = assertBoundedString(data?.coverUrl, "coverUrl", { max: 500 });
  const thumbnailUrl = assertBoundedString(data?.thumbnailUrl, "thumbnailUrl", {
    max: 500,
    defaultValue: coverUrl,
  });

  return {
    title,
    alternativeTitle,
    description,
    author,
    translator,
    coverUrl,
    thumbnailUrl,
    contentType,
    genres,
    language,
    status,
    visibility: data?.visibility === undefined ? true : Boolean(data.visibility),
    published: data?.published === undefined ? true : Boolean(data.published),
    isPremium: Boolean(data?.isPremium),
    defaultCoinCost: assertNonNegativeInt(data?.defaultCoinCost, "defaultCoinCost", 0),
  };
}

export async function createSeriesHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const payload = normalizeSeriesPayload(data);
  const docRef = adminDb.collection("content").doc();

  await docRef.set({
    ...payload,
    ratingAverage: 0,
    ratingCount: 0,
    publishedChapterCount: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  await writeAuditLog(adminDb, {
    action: "CREATE_SERIES",
    actorUid: actor.uid,
    targetId: docRef.id,
    metadata: { title: payload.title, contentType: payload.contentType },
  });

  return { created: true, contentId: docRef.id };
}

export async function updateSeriesHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const contentId = assertValidId(data?.contentId, "contentId");
  const payload = normalizeSeriesPayload(data);

  const docRef = adminDb.collection("content").doc(contentId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", "Series was not found.");
  }

  await docRef.update({
    ...payload,
    updatedAt: FieldValue.serverTimestamp(),
  });

  await writeAuditLog(adminDb, {
    action: "UPDATE_SERIES",
    actorUid: actor.uid,
    targetId: contentId,
    metadata: { title: payload.title },
  });

  return { updated: true, contentId };
}

async function deleteQueryInBatches(adminDb, query) {
  while (true) {
    const snapshot = await query.limit(400).get();
    if (snapshot.empty) return;
    const batch = adminDb.batch();
    for (const document of snapshot.docs) batch.delete(document.ref);
    await batch.commit();
    if (snapshot.size < 400) return;
  }
}

export async function deleteSeriesCascade({ actorUid, contentId, adminDb }) {
  const contentRef = adminDb.collection("content").doc(contentId);
  const contentSnap = await contentRef.get();
  if (!contentSnap.exists) {
    throw new HttpsError("not-found", "Content was not found.");
  }

  for (const collectionName of ["comments", "reviews"]) {
    await deleteQueryInBatches(
      adminDb,
      adminDb.collection(collectionName).where("contentId", "==", contentId)
    );
  }
  for (const collectionName of ["library", "history", "unlockedChapters"]) {
    await deleteQueryInBatches(
      adminDb,
      adminDb.collectionGroup(collectionName).where("contentId", "==", contentId)
    );
  }

  await adminDb.recursiveDelete(contentRef);

  await writeAuditLog(adminDb, {
    action: "DELETE_SERIES",
    actorUid,
    targetId: contentId,
  });

  return { deleted: true, contentId };
}

export async function deleteSeriesHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const contentId = assertValidId(data?.contentId, "contentId");
  return deleteSeriesCascade({ actorUid: actor.uid, contentId, adminDb });
}

function normalizeChapterPayload(data) {
  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterNumber = data?.chapterNumber;
  if (typeof chapterNumber !== "number" || !Number.isFinite(chapterNumber) || chapterNumber < 0) {
    throw new HttpsError("invalid-argument", "chapterNumber must be >= 0.");
  }
  const title = assertBoundedString(data?.title, "title", { min: 1, max: 200 });
  const contentType = assertBoundedString(data?.contentType || "TEXT", "contentType", {
    min: 1,
    max: 20,
  }).toUpperCase();
  if (!ALLOWED_CHAPTER_TYPES.has(contentType)) {
    throw new HttpsError("invalid-argument", "Unsupported chapter contentType.");
  }
  const textContent = assertBoundedString(data?.textContent, "textContent", { max: 200000 });
  const rawImageUrls = Array.isArray(data?.imageUrls) ? data.imageUrls : [];
  if (rawImageUrls.length > 300) {
    throw new HttpsError("invalid-argument", "At most 300 pages are allowed per chapter.");
  }
  const imageUrls = rawImageUrls
    .filter((u) => typeof u === "string")
    .map((u) => u.trim())
    .filter(Boolean);

  if (contentType === "TEXT" && textContent.length === 0) {
    throw new HttpsError("invalid-argument", "textContent is required for TEXT chapters.");
  }
  if (contentType === "IMAGE" && imageUrls.length === 0) {
    throw new HttpsError("invalid-argument", "At least one page URL is required for IMAGE chapters.");
  }

  const isPremium = Boolean(data?.isPremium);
  const coinCost = isPremium ? assertNonNegativeInt(data?.coinCost, "coinCost", 0) : 0;
  if (isPremium && coinCost <= 0) {
    throw new HttpsError("invalid-argument", "Premium chapters must require at least 1 coin.");
  }

  return {
    contentId,
    chapterNumber,
    title,
    contentType,
    textContent,
    imageUrls,
    published: data?.published === undefined ? true : Boolean(data.published),
    isPremium,
    coinCost,
  };
}

export async function createChapterHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const payload = normalizeChapterPayload(data);
  const parentRef = adminDb.collection("content").doc(payload.contentId);
  const chapterRef = parentRef.collection("chapters").doc();
  const bodyRef = parentRef.collection("chapterBodies").doc(chapterRef.id);

  await adminDb.runTransaction(async (tx) => {
    const parentSnap = await tx.get(parentRef);
    if (!parentSnap.exists) {
      throw new HttpsError("not-found", "Parent series was not found.");
    }

    const storeProtectedBody = payload.isPremium && payload.coinCost > 0;
    tx.set(chapterRef, {
      contentId: payload.contentId,
      chapterNumber: payload.chapterNumber,
      title: payload.title,
      contentType: payload.contentType,
      textContent: storeProtectedBody ? "" : payload.textContent,
      imageUrls: storeProtectedBody ? [] : payload.imageUrls,
      published: payload.published,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (storeProtectedBody) {
      tx.set(bodyRef, {
        contentId: payload.contentId,
        chapterId: chapterRef.id,
        textContent: payload.textContent,
        imageUrls: payload.imageUrls,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    if (payload.published) {
      tx.update(parentRef, {
        publishedChapterCount: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  });

  await writeAuditLog(adminDb, {
    action: "CREATE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterRef.id,
    metadata: {
      contentId: payload.contentId,
      chapterNumber: payload.chapterNumber,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
    },
  });

  return { created: true, contentId: payload.contentId, chapterId: chapterRef.id };
}

export async function updateChapterHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const chapterId = assertValidId(data?.chapterId, "chapterId");
  const payload = normalizeChapterPayload(data);

  const parentRef = adminDb.collection("content").doc(payload.contentId);
  const chapterRef = parentRef.collection("chapters").doc(chapterId);
  const bodyRef = parentRef.collection("chapterBodies").doc(chapterId);

  await adminDb.runTransaction(async (tx) => {
    const existingSnap = await tx.get(chapterRef);
    if (!existingSnap.exists) {
      throw new HttpsError("not-found", "Chapter was not found.");
    }
    const wasPublished = existingSnap.data()?.published === true;
    const storeProtectedBody = payload.isPremium && payload.coinCost > 0;

    tx.update(chapterRef, {
      chapterNumber: payload.chapterNumber,
      title: payload.title,
      contentType: payload.contentType,
      textContent: storeProtectedBody ? "" : payload.textContent,
      imageUrls: storeProtectedBody ? [] : payload.imageUrls,
      published: payload.published,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (storeProtectedBody) {
      tx.set(bodyRef, {
        contentId: payload.contentId,
        chapterId,
        textContent: payload.textContent,
        imageUrls: payload.imageUrls,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.delete(bodyRef);
    }

    if (wasPublished !== payload.published) {
      tx.update(parentRef, {
        publishedChapterCount: FieldValue.increment(payload.published ? 1 : -1),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.update(parentRef, { updatedAt: FieldValue.serverTimestamp() });
    }
  });

  await writeAuditLog(adminDb, {
    action: "UPDATE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterId,
    metadata: {
      contentId: payload.contentId,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
    },
  });

  return { updated: true, contentId: payload.contentId, chapterId };
}

export async function deleteChapterHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterId = assertValidId(data?.chapterId, "chapterId");

  const parentRef = adminDb.collection("content").doc(contentId);
  const chapterRef = parentRef.collection("chapters").doc(chapterId);
  const bodyRef = parentRef.collection("chapterBodies").doc(chapterId);

  await adminDb.runTransaction(async (tx) => {
    const existingSnap = await tx.get(chapterRef);
    if (!existingSnap.exists) {
      throw new HttpsError("not-found", "Chapter was not found.");
    }
    const wasPublished = existingSnap.data()?.published === true;
    tx.delete(chapterRef);
    tx.delete(bodyRef);
    if (wasPublished) {
      tx.update(parentRef, {
        publishedChapterCount: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  });

  await writeAuditLog(adminDb, {
    action: "DELETE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterId,
    metadata: { contentId },
  });

  return { deleted: true, contentId, chapterId };
}

export async function updateAppSettingsHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });

  const supportedLanguages = Array.isArray(data?.supportedLanguages)
    ? data.supportedLanguages.filter((l) => ALLOWED_LANGUAGES.has(String(l).toLowerCase()))
    : ["my", "en"];
  const enabledCategories = Array.isArray(data?.enabledCategories)
    ? data.enabledCategories
        .map((c) => String(c).toUpperCase())
        .filter((c) => ALLOWED_CONTENT_TYPES.has(c))
    : ["NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL"];

  const settingsPayload = {
    kbzPayAccountName: assertBoundedString(data?.kbzPayAccountName, "kbzPayAccountName", {
      max: 100,
    }),
    kbzPayPhone: assertBoundedString(data?.kbzPayPhone, "kbzPayPhone", { max: 40 }),
    kbzPayEnabled: data?.kbzPayEnabled === undefined ? true : Boolean(data.kbzPayEnabled),
    wavePayAccountName: assertBoundedString(data?.wavePayAccountName, "wavePayAccountName", {
      max: 100,
    }),
    wavePayPhone: assertBoundedString(data?.wavePayPhone, "wavePayPhone", { max: 40 }),
    wavePayEnabled: data?.wavePayEnabled === undefined ? true : Boolean(data.wavePayEnabled),
    paymentContactInfo: assertBoundedString(data?.paymentContactInfo, "paymentContactInfo", {
      max: 300,
    }),
    defaultChapterCoinCost: assertNonNegativeInt(
      data?.defaultChapterCoinCost,
      "defaultChapterCoinCost",
      20
    ),
    supportedLanguages: supportedLanguages.length > 0 ? supportedLanguages : ["my", "en"],
    enabledCategories:
      enabledCategories.length > 0
        ? enabledCategories
        : ["NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL"],
    maintenanceMode: Boolean(data?.maintenanceMode),
    updatedBy: actor.uid,
    updatedAt: FieldValue.serverTimestamp(),
  };

  await adminDb.collection("appSettings").doc("config").set(settingsPayload, { merge: true });

  await writeAuditLog(adminDb, {
    action: "UPDATE_APP_SETTINGS",
    actorUid: actor.uid,
    targetId: "config",
    metadata: {
      kbzPayEnabled: settingsPayload.kbzPayEnabled,
      wavePayEnabled: settingsPayload.wavePayEnabled,
      defaultChapterCoinCost: settingsPayload.defaultChapterCoinCost,
    },
  });

  return { updated: true };
}

export async function upsertCoinPackageHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const packageId = data?.packageId ? assertValidId(data.packageId, "packageId") : null;
  const name = assertBoundedString(data?.name, "name", { min: 1, max: 100 });
  const coins = assertNonNegativeInt(data?.coins, "coins");
  if (coins <= 0) {
    throw new HttpsError("invalid-argument", "coins must be greater than 0.");
  }
  const bonusCoins = assertNonNegativeInt(data?.bonusCoins, "bonusCoins", 0);
  const priceMmk = assertNonNegativeInt(data?.priceMmk, "priceMmk");
  if (priceMmk <= 0) {
    throw new HttpsError("invalid-argument", "priceMmk must be greater than 0.");
  }
  const sortOrder = assertNonNegativeInt(data?.sortOrder, "sortOrder", 0);
  const active = data?.active === undefined ? true : Boolean(data.active);

  const docRef = packageId
    ? adminDb.collection("coinPackages").doc(packageId)
    : adminDb.collection("coinPackages").doc();

  await docRef.set(
    {
      name,
      coins,
      bonusCoins,
      priceMmk,
      active,
      sortOrder,
      updatedBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  await writeAuditLog(adminDb, {
    action: "UPSERT_COIN_PACKAGE",
    actorUid: actor.uid,
    targetId: docRef.id,
    metadata: { name, coins, bonusCoins, priceMmk, active },
  });

  return { saved: true, packageId: docRef.id };
}

export async function deleteCoinPackageHandler({ auth, data, adminAuth, adminDb }) {
  const actor = await requireVerifiedAdmin({ auth, adminAuth, adminDb });
  const packageId = assertValidId(data?.packageId, "packageId");
  await adminDb.collection("coinPackages").doc(packageId).delete();

  await writeAuditLog(adminDb, {
    action: "DELETE_COIN_PACKAGE",
    actorUid: actor.uid,
    targetId: packageId,
  });

  return { deleted: true, packageId };
}
