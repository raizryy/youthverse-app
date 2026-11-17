import { randomUUID } from "node:crypto";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import {
  createCloudinarySignature,
  createPaymentReceiptSignature,
  ALLOWED_FOLDERS,
  PAYMENT_RECEIPT_FOLDER,
} from "./cloudinary-signature.mjs";
import {
  requireVerifiedAdmin,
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
import {
  registerWithUsernameHandler,
  signInWithUsernameHandler,
  claimUsernameHandler,
  requestPasswordResetByUsernameHandler,
} from "./auth-service.mjs";

initializeApp();
const adminAuth = getAuth();
const adminDb = getFirestore();

const cloudinaryApiKey = defineSecret("CLOUDINARY_API_KEY");
const cloudinaryApiSecret = defineSecret("CLOUDINARY_API_SECRET");
const firebaseWebApiKey = defineSecret("FIREBASE_WEB_API_KEY");
const CLOUDINARY_CLOUD_NAME = "do95w9n91";

export const createCloudinaryUploadSignature = onCall({
  region: "us-central1",
  secrets: [cloudinaryApiKey, cloudinaryApiSecret],
  enforceAppCheck: true,
  maxInstances: 3,
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in is required.");
  if (request.auth.token.admin !== true) throw new HttpsError("permission-denied", "Administrator permission is required.");
  try {
    await requireVerifiedAdmin({ auth: request.auth, adminAuth, adminDb });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError(err?.code || "permission-denied", err?.message || "Administrator permission is required.");
  }
  const folder = request.data?.folder;
  if (typeof folder !== "string" || !ALLOWED_FOLDERS.has(folder)) {
    throw new HttpsError("invalid-argument", "Unsupported upload folder.");
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `yv_${randomUUID().replaceAll("-", "")}`;
  const apiKey = cloudinaryApiKey.value();
  const apiSecret = cloudinaryApiSecret.value();
  if (!apiKey || !apiSecret) throw new HttpsError("failed-precondition", "Cloudinary server credentials are not configured.");
  let signature;
  try { signature = createCloudinarySignature({ folder, publicId, timestamp, apiSecret }); }
  catch { throw new HttpsError("internal", "Could not create upload authorization."); }
  return { cloudName: CLOUDINARY_CLOUD_NAME, apiKey, timestamp, folder, publicId, signature };
});

export const createPaymentReceiptUploadSignature = onCall({
  region: "us-central1",
  secrets: [cloudinaryApiKey, cloudinaryApiSecret],
  enforceAppCheck: true,
  maxInstances: 3,
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in is required.");
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `yv_rcpt_${randomUUID().replaceAll("-", "")}`;
  const apiKey = cloudinaryApiKey.value();
  const apiSecret = cloudinaryApiSecret.value();
  if (!apiKey || !apiSecret) {
    throw new HttpsError("failed-precondition", "Cloudinary server credentials are not configured.");
  }
  let signature;
  try {
    signature = createPaymentReceiptSignature({ publicId, timestamp, apiSecret });
  } catch {
    throw new HttpsError("internal", "Could not create upload authorization.");
  }
  return {
    cloudName: CLOUDINARY_CLOUD_NAME,
    apiKey,
    timestamp,
    folder: PAYMENT_RECEIPT_FOLDER,
    publicId,
    signature,
  };
});

/**
 * Deletes a content item and all Firestore records that reference it.
 * Client-side Firestore deletes are deliberately disabled by the rules; this
 * callable is the single authorized deletion path.
 */
export const deleteContentCascade = onCall({
  region: "us-central1",
  enforceAppCheck: true,
  maxInstances: 3,
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in is required.");
  if (request.auth.token.admin !== true) {
    throw new HttpsError("permission-denied", "Administrator permission is required.");
  }
  try {
    await requireVerifiedAdmin({ auth: request.auth, adminAuth, adminDb });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError(err?.code || "permission-denied", err?.message || "Administrator permission is required.");
  }

  const contentId = request.data?.contentId;
  if (typeof contentId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(contentId)) {
    throw new HttpsError("invalid-argument", "A valid content ID is required.");
  }

  const contentRef = adminDb.collection("content").doc(contentId);
  const contentSnapshot = await contentRef.get();
  if (!contentSnapshot.exists) throw new HttpsError("not-found", "Content was not found.");

  // Delete top-level social records and user-owned references in bounded batches.
  const relatedCollections = ["comments", "reviews"];
  for (const collectionName of relatedCollections) {
    await deleteQueryInBatches(adminDb.collection(collectionName).where("contentId", "==", contentId));
  }
  for (const collectionName of ["library", "history"]) {
    await deleteQueryInBatches(adminDb.collectionGroup(collectionName).where("contentId", "==", contentId));
  }
  await deleteQueryInBatches(adminDb.collectionGroup("unlockedChapters").where("contentId", "==", contentId));

  // recursiveDelete removes the content document and its nested chapters & chapterBodies.
  await adminDb.recursiveDelete(contentRef);
  return { deleted: true, contentId };
});

async function deleteQueryInBatches(query) {
  while (true) {
    const snapshot = await query.limit(400).get();
    if (snapshot.empty) return;
    const batch = adminDb.batch();
    for (const document of snapshot.docs) batch.delete(document.ref);
    await batch.commit();
    if (snapshot.size < 400) return;
  }
}

const CALLABLE_OPTS = {
  region: "us-central1",
  enforceAppCheck: true,
  maxInstances: 5,
};

function wrapServiceCall(handler) {
  return async (request) => {
    try {
      return await handler(request);
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (typeof err?.code === "string" && err.name === "HttpsError") {
        throw new HttpsError(err.code, err.message);
      }
      throw new HttpsError("internal", err?.message || "Unexpected server error.");
    }
  };
}

export const bootstrapInitialAdmin = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => bootstrapInitialAdminHandler({ auth: request.auth, adminAuth, adminDb }))
);

export const verifyAdminAccess = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => verifyAdminAccessHandler({ auth: request.auth, adminAuth, adminDb }))
);

export const updateAdminRole = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateAdminRoleHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const revokeAdminRole = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => revokeAdminRoleHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const updateUserAccountStatus = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateUserAccountStatusHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const approvePaymentOrder = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => approvePaymentOrderHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const rejectPaymentOrder = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => rejectPaymentOrderHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const updateUserCoins = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateUserCoinsHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const unlockPremiumChapter = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => unlockPremiumChapterHandler({ auth: request.auth, data: request.data, adminDb }))
);

export const createSeries = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => createSeriesHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const updateSeries = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateSeriesHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const deleteSeries = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => deleteSeriesHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const createChapter = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => createChapterHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const updateChapter = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateChapterHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const deleteChapter = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => deleteChapterHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const updateAppSettings = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => updateAppSettingsHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const upsertCoinPackage = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => upsertCoinPackageHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const deleteCoinPackage = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => deleteCoinPackageHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const registerWithUsername = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => registerWithUsernameHandler({ data: request.data, adminAuth, adminDb }))
);

export const signInWithUsername = onCall(
  {
    ...CALLABLE_OPTS,
    secrets: [firebaseWebApiKey],
  },
  wrapServiceCall((request) =>
    signInWithUsernameHandler({
      data: request.data,
      adminAuth,
      adminDb,
      webApiKey: process.env.FIREBASE_WEB_API_KEY || firebaseWebApiKey.value(),
    })
  )
);

export const claimUsername = onCall(
  CALLABLE_OPTS,
  wrapServiceCall((request) => claimUsernameHandler({ auth: request.auth, data: request.data, adminAuth, adminDb }))
);

export const requestPasswordResetByUsername = onCall(
  {
    ...CALLABLE_OPTS,
    secrets: [firebaseWebApiKey],
  },
  wrapServiceCall((request) =>
    requestPasswordResetByUsernameHandler({
      data: request.data,
      adminAuth,
      adminDb,
      webApiKey: process.env.FIREBASE_WEB_API_KEY || firebaseWebApiKey.value(),
    })
  )
);
