import { ApiError } from "../errors.mjs";
import { SERVER_TIMESTAMP } from "../clients/firestore-rest.mjs";

export const VALID_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
export const ALLOWED_ACCOUNT_STATUSES = new Set(["ACTIVE", "RESTRICTED"]);

export function assertValidId(value, fieldName = "id") {
  if (typeof value !== "string" || !VALID_ID_REGEX.test(value)) {
    throw new ApiError("invalid-argument", `A valid ${fieldName} is required.`);
  }
  return value;
}

export function assertBoundedString(value, fieldName, { min = 0, max = 500, defaultValue = "" } = {}) {
  if (value === undefined || value === null) {
    if (min > 0) {
      throw new ApiError("invalid-argument", `${fieldName} is required.`);
    }
    return defaultValue;
  }
  if (typeof value !== "string") {
    throw new ApiError("invalid-argument", `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(
      "invalid-argument",
      `${fieldName} must be between ${min} and ${max} characters.`
    );
  }
  return trimmed;
}

export function assertNonNegativeInt(value, fieldName, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError("invalid-argument", `${fieldName} must be a non-negative integer.`);
  }
  return value;
}

export async function writeAuditLog(firestoreClient, { action, actorUid, targetId = "", metadata = {} }) {
  return firestoreClient.addDocument("adminAuditLogs", {
    action,
    actorUid,
    targetId,
    metadata,
    createdAt: SERVER_TIMESTAMP,
  });
}
