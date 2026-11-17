import { ApiError } from "../errors.mjs";
import { SERVER_TIMESTAMP } from "../clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import {
  assertBoundedString,
  assertValidId,
  writeAuditLog,
} from "./shared.mjs";

const ALLOWED_PAYMENT_METHODS = new Set(["KBZPAY", "WAVEPAY"]);
const MAX_COIN_ADJUSTMENT_ABS = 1_000_000;

function validateOptionalHttpUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null || rawUrl === "") {
    return "";
  }
  if (typeof rawUrl !== "string") {
    throw new ApiError("failed-precondition", "Payment receipt URL has an invalid format.");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.length > 500 || !/^https?:\/\/\S+$/i.test(trimmed)) {
    throw new ApiError("failed-precondition", "Payment receipt URL is invalid.");
  }
  return trimmed;
}

/**
 * POST /api/v1/admin/approve-payment-order
 * Atomically approves a PENDING payment order after validating package pricing,
 * receipt reference, and user profile against trusted Firestore records.
 */
export async function approvePaymentOrderHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const orderId = assertValidId(data?.orderId, "orderId");
  const reviewNote =
    assertBoundedString(data?.reviewNote, "reviewNote", {
      min: 0,
      max: 300,
    }) || "Approved payment order";

  const orderPath = `orders/${orderId}`;
  const txPath = `transactions/order_${orderId}`;

  const outcome = await firestoreClient.runTransaction(
    async (tx) => {
      const orderSnap = await tx.get(orderPath);
      if (!orderSnap.exists) {
        throw new ApiError("not-found", "Payment order was not found.");
      }
      const order = orderSnap.data || {};
      if (order.status !== "PENDING") {
        throw new ApiError(
          "failed-precondition",
          `Order has already been ${String(order.status || "processed").toLowerCase()}.`
        );
      }

      const paymentMethod = String(order.paymentMethod || "").trim().toUpperCase();
      if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
        throw new ApiError("failed-precondition", "Order has an unsupported payment method.");
      }

      const referenceId = String(order.referenceId || "").trim();
      if (!referenceId || referenceId.length > 100) {
        throw new ApiError(
          "failed-precondition",
          "Payment order is missing a valid payment receipt reference."
        );
      }
      const receiptImageUrl = validateOptionalHttpUrl(order.receiptImageUrl);

      let userId;
      let packageId;
      try {
        userId = assertValidId(order.userId, "userId");
      } catch {
        throw new ApiError("failed-precondition", "Order owner UID is invalid.");
      }
      try {
        packageId = assertValidId(order.packageId, "packageId");
      } catch {
        throw new ApiError("failed-precondition", "Order references an invalid coin package.");
      }

      const orderAmountMmk = Number(order.amountMmk || 0);
      const orderCoinsGranted = Number(order.coinsGranted || 0);
      if (!Number.isSafeInteger(orderAmountMmk) || orderAmountMmk <= 0) {
        throw new ApiError("failed-precondition", "Order contains an invalid payment amount.");
      }
      if (!Number.isSafeInteger(orderCoinsGranted) || orderCoinsGranted <= 0) {
        throw new ApiError("failed-precondition", "Order contains an invalid coin amount.");
      }

      const userPath = `users/${userId}`;
      const packagePath = `coinPackages/${packageId}`;
      const [userSnap, packageSnap, existingTxSnap] = await tx.getAll([
        userPath,
        packagePath,
        txPath,
      ]);

      if (existingTxSnap.exists) {
        throw new ApiError(
          "failed-precondition",
          "Payment order transaction has already been processed."
        );
      }
      if (!userSnap.exists) {
        throw new ApiError("failed-precondition", "Order owner profile does not exist.");
      }
      if (!packageSnap.exists) {
        throw new ApiError("failed-precondition", "Referenced coin package was not found.");
      }

      const pkg = packageSnap.data || {};
      const baseCoins = Number(pkg.coins || 0);
      const bonusCoins = Number(pkg.bonusCoins || 0);
      const trustedCoins = baseCoins + bonusCoins;
      const trustedPriceMmk = Number(pkg.priceMmk || 0);

      if (
        !Number.isSafeInteger(baseCoins) ||
        baseCoins <= 0 ||
        !Number.isSafeInteger(bonusCoins) ||
        bonusCoins < 0 ||
        !Number.isSafeInteger(trustedCoins) ||
        trustedCoins <= 0 ||
        !Number.isSafeInteger(trustedPriceMmk) ||
        trustedPriceMmk <= 0
      ) {
        throw new ApiError("failed-precondition", "Referenced coin package configuration is invalid.");
      }

      let resolvedPriceMmk = trustedPriceMmk;
      let resolvedCoins = trustedCoins;
      const matchesCurrentOffering =
        pkg.active !== false &&
        orderAmountMmk === trustedPriceMmk &&
        orderCoinsGranted === trustedCoins;

      if (!matchesCurrentOffering) {
        let matchedSnapshot = null;
        if (Array.isArray(pkg.pricingHistory) && pkg.pricingHistory.length > 0) {
          const orderCreatedAtMs =
            order.createdAt instanceof Date
              ? order.createdAt.getTime()
              : typeof order.createdAt === "number"
                ? order.createdAt
                : null;
          if (orderCreatedAtMs !== null) {
            for (const snapEntry of pkg.pricingHistory) {
              if (!snapEntry || snapEntry.active !== true) continue;
              const snapPrice = Number(snapEntry.priceMmk || 0);
              const snapCoins = Number(snapEntry.coins || 0) + Number(snapEntry.bonusCoins || 0);
              const effectiveUntilMs = Number(snapEntry.effectiveUntilMs || 0);
              if (
                Number.isSafeInteger(snapPrice) &&
                snapPrice === orderAmountMmk &&
                Number.isSafeInteger(snapCoins) &&
                snapCoins === orderCoinsGranted &&
                Number.isFinite(effectiveUntilMs) &&
                orderCreatedAtMs <= effectiveUntilMs
              ) {
                matchedSnapshot = { priceMmk: snapPrice, coinsGranted: snapCoins };
                break;
              }
            }
          }
        }

        if (matchedSnapshot) {
          resolvedPriceMmk = matchedSnapshot.priceMmk;
          resolvedCoins = matchedSnapshot.coinsGranted;
        } else {
          if (pkg.active === false) {
            throw new ApiError("failed-precondition", "Referenced coin package is inactive.");
          }
          if (orderAmountMmk !== trustedPriceMmk) {
            throw new ApiError(
              "failed-precondition",
              "Order payment amount does not match the selected coin package price."
            );
          }
          throw new ApiError(
            "failed-precondition",
            "Order coin grant does not match the selected coin package."
          );
        }
      }

      const previousBalance = Number(userSnap.data?.coinBalance || 0);
      if (!Number.isSafeInteger(previousBalance) || previousBalance < 0) {
        throw new ApiError("failed-precondition", "Order owner has an invalid coin balance state.");
      }
      const newBalance = previousBalance + resolvedCoins;

      tx.update(orderPath, {
        status: "APPROVED",
        reviewedBy: actor.uid,
        reviewedAt: SERVER_TIMESTAMP,
        reviewNote,
        updatedAt: SERVER_TIMESTAMP,
      });

      tx.update(userPath, {
        coinBalance: newBalance,
        updatedAt: SERVER_TIMESTAMP,
      });

      tx.set(
        txPath,
        {
          userId,
          type: "PAYMENT_TOPUP",
          amountCoins: resolvedCoins,
          balanceBefore: previousBalance,
          balanceAfter: newBalance,
          orderId,
          packageId,
          amountMmk: resolvedPriceMmk,
          paymentMethod,
          referenceId,
          receiptImageUrl,
          note: reviewNote,
          createdBy: actor.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      return {
        approved: true,
        orderId,
        userId,
        packageId,
        amountMmk: resolvedPriceMmk,
        coinsGranted: resolvedCoins,
        balanceBefore: previousBalance,
        balanceAfter: newBalance,
      };
    },
    { maxAttempts: 5 }
  );

  await writeAuditLog(firestoreClient, {
    action: "APPROVE_PAYMENT_ORDER",
    actorUid: actor.uid,
    targetId: orderId,
    metadata: {
      userId: outcome.userId,
      packageId: outcome.packageId,
      amountMmk: outcome.amountMmk,
      coinsGranted: outcome.coinsGranted,
      balanceBefore: outcome.balanceBefore,
      balanceAfter: outcome.balanceAfter,
    },
  });

  return outcome;
}

/**
 * POST /api/v1/admin/reject-payment-order
 * Atomically rejects an eligible PENDING order without crediting coins and records
 * an immutable transaction ledger entry + audit log.
 */
export async function rejectPaymentOrderHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const orderId = assertValidId(data?.orderId, "orderId");
  const reviewNote =
    assertBoundedString(data?.reviewNote ?? data?.reason, "reviewNote", {
      min: 0,
      max: 300,
    }) || "Rejected by administrator";

  const orderPath = `orders/${orderId}`;
  const txPath = `transactions/order_${orderId}`;

  const outcome = await firestoreClient.runTransaction(
    async (tx) => {
      const orderSnap = await tx.get(orderPath);
      if (!orderSnap.exists) {
        throw new ApiError("not-found", "Payment order was not found.");
      }
      const order = orderSnap.data || {};
      if (order.status !== "PENDING") {
        throw new ApiError(
          "failed-precondition",
          `Order has already been ${String(order.status || "processed").toLowerCase()}.`
        );
      }

      let userId;
      try {
        userId = assertValidId(order.userId, "userId");
      } catch {
        throw new ApiError("failed-precondition", "Order owner UID is invalid.");
      }

      const [userSnap, existingTxSnap] = await tx.getAll([`users/${userId}`, txPath]);
      if (existingTxSnap.exists) {
        throw new ApiError(
          "failed-precondition",
          "Payment order transaction has already been processed."
        );
      }

      const currentBalance = userSnap.exists ? Number(userSnap.data?.coinBalance || 0) : 0;

      tx.update(orderPath, {
        status: "REJECTED",
        reviewedBy: actor.uid,
        reviewedAt: SERVER_TIMESTAMP,
        reviewNote,
        updatedAt: SERVER_TIMESTAMP,
      });

      tx.set(
        txPath,
        {
          userId,
          type: "PAYMENT_REJECTED",
          amountCoins: 0,
          balanceBefore: currentBalance,
          balanceAfter: currentBalance,
          orderId,
          packageId: String(order.packageId || ""),
          amountMmk: Number(order.amountMmk || 0),
          paymentMethod: String(order.paymentMethod || ""),
          referenceId: String(order.referenceId || ""),
          note: reviewNote,
          createdBy: actor.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      return {
        rejected: true,
        orderId,
        userId,
        reviewNote,
      };
    },
    { maxAttempts: 5 }
  );

  await writeAuditLog(firestoreClient, {
    action: "REJECT_PAYMENT_ORDER",
    actorUid: actor.uid,
    targetId: orderId,
    metadata: { userId: outcome.userId, reviewNote: outcome.reviewNote },
  });

  return outcome;
}

/**
 * POST /api/v1/admin/update-user-coins
 * Idempotent, atomic coin credit/debit by the verified Single Admin.
 * Prevents negative balances and duplicate adjustments via required idempotencyKey.
 */
export async function updateUserCoinsHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const idempotencyKey = assertValidId(data?.idempotencyKey, "idempotencyKey");

  const deltaCoins = data?.deltaCoins;
  if (
    typeof deltaCoins !== "number" ||
    !Number.isSafeInteger(deltaCoins) ||
    deltaCoins === 0 ||
    Math.abs(deltaCoins) > MAX_COIN_ADJUSTMENT_ABS
  ) {
    throw new ApiError(
      "invalid-argument",
      `deltaCoins must be a non-zero integer between -${MAX_COIN_ADJUSTMENT_ABS} and ${MAX_COIN_ADJUSTMENT_ABS}.`
    );
  }
  const reason = assertBoundedString(data?.reason, "reason", { min: 1, max: 300 });

  const userPath = `users/${targetUid}`;
  const txId = `adj_${idempotencyKey}`;
  const txPath = `transactions/${txId}`;

  const outcome = await firestoreClient.runTransaction(
    async (tx) => {
      const [userSnap, existingTxSnap] = await tx.getAll([userPath, txPath]);

      if (existingTxSnap.exists) {
        const prev = existingTxSnap.data || {};
        if (
          prev.userId !== targetUid ||
          Number(prev.amountCoins) !== deltaCoins ||
          String(prev.note || "") !== reason
        ) {
          throw new ApiError(
            "already-exists",
            "Idempotency key has already been used for a different coin adjustment."
          );
        }
        return {
          updated: true,
          idempotentReplay: true,
          transactionId: txId,
          idempotencyKey,
          targetUid,
          deltaCoins,
          balanceBefore: Number(prev.balanceBefore || 0),
          balanceAfter: Number(prev.balanceAfter || 0),
        };
      }

      if (!userSnap.exists) {
        throw new ApiError("not-found", "Target user profile was not found.");
      }

      const previousBalance = Number(userSnap.data?.coinBalance || 0);
      if (!Number.isSafeInteger(previousBalance) || previousBalance < 0) {
        throw new ApiError("failed-precondition", "Target user has an invalid coin balance state.");
      }
      const newBalance = previousBalance + deltaCoins;
      if (newBalance < 0) {
        throw new ApiError(
          "failed-precondition",
          "Insufficient user coin balance for this deduction."
        );
      }

      tx.update(userPath, {
        coinBalance: newBalance,
        updatedAt: SERVER_TIMESTAMP,
      });

      tx.set(
        txPath,
        {
          userId: targetUid,
          type: deltaCoins > 0 ? "ADMIN_CREDIT" : "ADMIN_DEBIT",
          amountCoins: deltaCoins,
          balanceBefore: previousBalance,
          balanceAfter: newBalance,
          idempotencyKey,
          note: reason,
          createdBy: actor.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      return {
        updated: true,
        idempotentReplay: false,
        transactionId: txId,
        idempotencyKey,
        targetUid,
        deltaCoins,
        balanceBefore: previousBalance,
        balanceAfter: newBalance,
      };
    },
    { maxAttempts: 5 }
  );

  if (!outcome.idempotentReplay) {
    await writeAuditLog(firestoreClient, {
      action: "UPDATE_USER_COINS",
      actorUid: actor.uid,
      targetId: targetUid,
      metadata: {
        transactionId: outcome.transactionId,
        idempotencyKey,
        deltaCoins,
        balanceBefore: outcome.balanceBefore,
        balanceAfter: outcome.balanceAfter,
        reason,
      },
    });
  }

  return outcome;
}

/**
 * POST /api/v1/coins/unlock-chapter
 * Atomically verifies active account status, published series/chapter, entitlement,
 * deducts coins when required, records unlockedChapters & transactions ledger, and
 * returns protected chapterBodies ONLY after verified authorization.
 */
export async function unlockPremiumChapterHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  if (!auth || !auth.uid) {
    throw new ApiError("unauthenticated", "Sign in is required to unlock chapters.");
  }

  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterId = assertValidId(data?.chapterId, "chapterId");

  if (auth.userRecord?.disabled) {
    throw new ApiError("permission-denied", "This account has been disabled.");
  }
  if (!auth.userRecord && identityClient) {
    const userRecord = await identityClient.getUser(auth.uid).catch((err) => {
      if (err?.code === "not-found") {
        throw new ApiError("unauthenticated", "Authenticated account no longer exists.");
      }
      throw err;
    });
    if (userRecord.disabled) {
      throw new ApiError("permission-denied", "This account has been disabled.");
    }
  }

  const userPath = `users/${auth.uid}`;
  const contentPath = `content/${contentId}`;
  const chapterPath = `${contentPath}/chapters/${chapterId}`;
  const bodyPath = `${contentPath}/chapterBodies/${chapterId}`;
  const unlockPath = `${userPath}/unlockedChapters/${contentId}_${chapterId}`;
  const txPath = `transactions/unlock_${auth.uid}_${contentId}_${chapterId}`;

  return firestoreClient.runTransaction(
    async (tx) => {
      const [userSnap, contentSnap, chapterSnap, unlockSnap, bodySnap] = await tx.getAll([
        userPath,
        contentPath,
        chapterPath,
        unlockPath,
        bodyPath,
      ]);

      if (!userSnap.exists) {
        throw new ApiError("failed-precondition", "User profile was not found.");
      }
      const userData = userSnap.data || {};
      if (userData.accountStatus === "RESTRICTED") {
        throw new ApiError("permission-denied", "Your account is currently restricted.");
      }

      if (
        !contentSnap.exists ||
        contentSnap.data?.deleting === true ||
        contentSnap.data?.published !== true ||
        contentSnap.data?.visibility !== true
      ) {
        throw new ApiError("not-found", "Series is not available.");
      }
      if (!chapterSnap.exists || chapterSnap.data?.published !== true) {
        throw new ApiError("not-found", "Chapter is not available.");
      }

      const chapter = chapterSnap.data || {};
      const bodyData = bodySnap.exists ? bodySnap.data || {} : null;
      const isPremium = chapter.isPremium === true;
      const configuredCost = Number(chapter.coinCost || 0);
      const coinCost = isPremium && configuredCost > 0 ? configuredCost : 0;

      const resolvedContentType = chapter.contentType || "TEXT";
      const resolvedTextContent =
        bodyData && typeof bodyData.textContent === "string" && bodyData.textContent.length > 0
          ? bodyData.textContent
          : String(chapter.textContent || "");
      const resolvedImageUrls =
        bodyData && Array.isArray(bodyData.imageUrls) && bodyData.imageUrls.length > 0
          ? bodyData.imageUrls
          : Array.isArray(chapter.imageUrls)
            ? chapter.imageUrls
            : [];

      const currentBalance = Number(userData.coinBalance || 0);
      if (!Number.isSafeInteger(currentBalance) || currentBalance < 0) {
        throw new ApiError("failed-precondition", "Invalid user coin balance state.");
      }

      if (unlockSnap.exists) {
        return {
          unlocked: true,
          alreadyUnlocked: true,
          contentId,
          chapterId,
          coinCost,
          balanceAfter: currentBalance,
          contentType: resolvedContentType,
          textContent: resolvedTextContent,
          imageUrls: resolvedImageUrls,
        };
      }

      if (coinCost <= 0) {
        tx.set(
          unlockPath,
          {
            contentId,
            chapterId,
            coinCost: 0,
            unlockedAt: SERVER_TIMESTAMP,
          },
          { currentDocument: { exists: false } }
        );
        return {
          unlocked: true,
          alreadyUnlocked: false,
          isFree: true,
          contentId,
          chapterId,
          coinCost: 0,
          balanceAfter: currentBalance,
          contentType: resolvedContentType,
          textContent: resolvedTextContent,
          imageUrls: resolvedImageUrls,
        };
      }

      if (currentBalance < coinCost) {
        throw new ApiError(
          "failed-precondition",
          `Insufficient coins. Need ${coinCost} coins, available ${currentBalance}.`
        );
      }

      const newBalance = currentBalance - coinCost;
      tx.update(userPath, {
        coinBalance: newBalance,
        updatedAt: SERVER_TIMESTAMP,
      });

      tx.set(
        unlockPath,
        {
          contentId,
          chapterId,
          coinCost,
          unlockedAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      tx.set(
        txPath,
        {
          userId: auth.uid,
          type: "CHAPTER_UNLOCK",
          amountCoins: -coinCost,
          balanceBefore: currentBalance,
          balanceAfter: newBalance,
          contentId,
          chapterId,
          note: `Unlocked chapter: ${chapter.title || chapterId}`,
          createdBy: auth.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      return {
        unlocked: true,
        alreadyUnlocked: false,
        contentId,
        chapterId,
        coinCost,
        balanceAfter: newBalance,
        contentType: resolvedContentType,
        textContent: resolvedTextContent,
        imageUrls: resolvedImageUrls,
      };
    },
    { maxAttempts: 5 }
  );
}
