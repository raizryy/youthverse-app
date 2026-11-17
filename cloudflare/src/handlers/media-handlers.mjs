import { assertCloudinaryConfigured } from "../env.mjs";
import { ApiError } from "../errors.mjs";
import {
  ALLOWED_FOLDERS,
  PAYMENT_RECEIPT_FOLDER,
  createCloudinarySignature,
  createPaymentReceiptSignature,
} from "../crypto/cloudinary-sha1.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import { writeAuditLog } from "./shared.mjs";

const ALLOWED_RESOURCE_TYPES = new Set(["image"]);
const SAFE_PUBLIC_ID_REGEX = /^[A-Za-z0-9_-]{8,80}$/;
const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const SIGNATURE_TTL_SECONDS = 3600;

function generateRandomHex(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === "function") {
    return cryptoImpl.randomUUID().replaceAll("-", "");
  }
  const bytes = new Uint8Array(16);
  cryptoImpl.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function validateResourceType(rawResourceType) {
  if (rawResourceType === undefined || rawResourceType === null || rawResourceType === "") {
    return "image";
  }
  if (typeof rawResourceType !== "string") {
    throw new ApiError("invalid-argument", "resourceType must be a string.");
  }
  const normalized = rawResourceType.trim().toLowerCase();
  if (!ALLOWED_RESOURCE_TYPES.has(normalized)) {
    throw new ApiError("invalid-argument", "Unsupported media resourceType. Only image is allowed.");
  }
  return normalized;
}

function validateSignatureTimestamp(rawTimestamp, nowSeconds) {
  const currentSec = Number.isSafeInteger(nowSeconds) ? nowSeconds : Math.floor(Date.now() / 1000);
  if (rawTimestamp === undefined || rawTimestamp === null) {
    return currentSec;
  }
  if (typeof rawTimestamp !== "number" || !Number.isSafeInteger(rawTimestamp) || rawTimestamp <= 0) {
    throw new ApiError("invalid-argument", "Upload timestamp must be a positive integer.");
  }
  if (rawTimestamp < currentSec - MAX_TIMESTAMP_SKEW_SECONDS) {
    throw new ApiError("invalid-argument", "Upload signature timestamp has expired.");
  }
  if (rawTimestamp > currentSec + MAX_TIMESTAMP_SKEW_SECONDS) {
    throw new ApiError("invalid-argument", "Upload signature timestamp is too far in the future.");
  }
  return rawTimestamp;
}

function validatePublicId(rawPublicId, requiredPrefix, cryptoImpl) {
  if (rawPublicId === undefined || rawPublicId === null || rawPublicId === "") {
    return `${requiredPrefix}${generateRandomHex(cryptoImpl)}`;
  }
  if (typeof rawPublicId !== "string") {
    throw new ApiError("invalid-argument", "publicId must be a string.");
  }
  const trimmed = rawPublicId.trim();
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    throw new ApiError("invalid-argument", "Invalid publicId path.");
  }
  if (!SAFE_PUBLIC_ID_REGEX.test(trimmed) || !trimmed.startsWith(requiredPrefix)) {
    throw new ApiError("invalid-argument", "Invalid publicId format.");
  }
  return trimmed;
}

function validateAdminFolder(rawFolder) {
  if (typeof rawFolder !== "string" || !rawFolder.trim()) {
    throw new ApiError("invalid-argument", "Unsupported upload folder.");
  }
  const trimmed = rawFolder.trim();
  if (trimmed.includes("..") || trimmed.includes("\\") || trimmed.startsWith("/") || trimmed.endsWith("/")) {
    throw new ApiError("invalid-argument", "Invalid upload folder path.");
  }
  if (!ALLOWED_FOLDERS.has(trimmed)) {
    throw new ApiError("invalid-argument", "Unsupported upload folder.");
  }
  return trimmed;
}

function validateReceiptFolder(rawFolder) {
  if (rawFolder === undefined || rawFolder === null || rawFolder === "") {
    return PAYMENT_RECEIPT_FOLDER;
  }
  if (typeof rawFolder !== "string") {
    throw new ApiError("invalid-argument", "folder must be a string.");
  }
  const trimmed = rawFolder.trim();
  if (trimmed.includes("..") || trimmed.includes("\\") || trimmed.startsWith("/") || trimmed.endsWith("/")) {
    throw new ApiError("invalid-argument", "Invalid upload folder path.");
  }
  if (trimmed !== PAYMENT_RECEIPT_FOLDER) {
    throw new ApiError("permission-denied", "Upload folder is not authorized for payment receipts.");
  }
  return PAYMENT_RECEIPT_FOLDER;
}

/**
 * POST /api/v1/media/cloudinary-upload-signature
 * Verified Single-Admin endpoint for signing cover and chapter image uploads.
 */
export async function createCloudinaryUploadSignatureHandler({
  auth,
  data,
  config,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  assertCloudinaryConfigured(config);

  const folder = validateAdminFolder(data?.folder);
  const resourceType = validateResourceType(data?.resourceType);
  const timestamp = validateSignatureTimestamp(data?.timestamp, deps.nowSeconds);
  const publicId = validatePublicId(data?.publicId, "yv_", deps.cryptoImpl);

  let signature;
  try {
    signature = await createCloudinarySignature(
      {
        folder,
        publicId,
        timestamp,
        apiSecret: config.cloudinaryApiSecret,
      },
      deps.cryptoImpl
    );
  } catch {
    throw new ApiError("internal", "Could not create upload authorization.");
  }

  await writeAuditLog(firestoreClient, {
    action: "CREATE_CLOUDINARY_UPLOAD_SIGNATURE",
    actorUid: actor.uid,
    targetId: publicId,
    metadata: { folder, resourceType },
  });

  return {
    cloudName: config.cloudinaryCloudName,
    apiKey: config.cloudinaryApiKey,
    timestamp,
    expiresAt: timestamp + SIGNATURE_TTL_SECONDS,
    folder,
    resourceType,
    publicId,
    signature,
  };
}

/**
 * POST /api/v1/media/payment-receipt-signature
 * Authenticated, active-account endpoint for signing payment receipt uploads.
 */
export async function createPaymentReceiptUploadSignatureHandler({
  auth,
  data,
  config,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  if (!auth || !auth.uid) {
    throw new ApiError("unauthenticated", "Sign in is required.");
  }

  const userRecord = auth.userRecord || (await identityClient.getUser(auth.uid));
  if (userRecord.disabled) {
    throw new ApiError("permission-denied", "This account has been disabled.");
  }
  if (firestoreClient) {
    const userSnap = await firestoreClient.getDocument(`users/${auth.uid}`);
    if (userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED") {
      throw new ApiError("permission-denied", "Your account is currently restricted.");
    }
  }

  assertCloudinaryConfigured(config);

  const folder = validateReceiptFolder(data?.folder);
  const resourceType = validateResourceType(data?.resourceType);
  const timestamp = validateSignatureTimestamp(data?.timestamp, deps.nowSeconds);
  const publicId = validatePublicId(data?.publicId, "yv_rcpt_", deps.cryptoImpl);

  let signature;
  try {
    signature = await createPaymentReceiptSignature(
      {
        publicId,
        timestamp,
        apiSecret: config.cloudinaryApiSecret,
      },
      deps.cryptoImpl
    );
  } catch {
    throw new ApiError("internal", "Could not create upload authorization.");
  }

  return {
    cloudName: config.cloudinaryCloudName,
    apiKey: config.cloudinaryApiKey,
    timestamp,
    expiresAt: timestamp + SIGNATURE_TTL_SECONDS,
    folder,
    resourceType,
    publicId,
    signature,
  };
}
