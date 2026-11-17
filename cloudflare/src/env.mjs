import { ApiError } from "./errors.mjs";

export const AUTHORIZED_ADMIN_UID = "R5idvX3ZhUUieWCi0mYFCESwPSA3";
export const INITIAL_ADMIN_UID = AUTHORIZED_ADMIN_UID;
export const AUTHORIZED_ADMIN_EMAIL = "lwin09528@gmail.com";
export const AUTHORIZED_ADMIN_USERNAME = "Aizel";
export const AUTHORIZED_ADMIN_USERNAME_LOWER = "aizel";

export const DEFAULT_CONFIG = Object.freeze({
  projectId: "youthverse-yadanarlynn",
  projectNumber: "197254768036",
  androidAppId: "1:197254768036:android:4427b759cca729c17d8d31",
  firestoreDatabaseId: "(default)",
  cloudinaryCloudName: "do95w9n91",
  appCheckEnforcement: "strict",
});

export function normalizePemPrivateKey(rawKey) {
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    return "";
  }
  return rawKey.replace(/\\n/g, "\n").trim();
}

export function resolveWorkerConfig(env = {}) {
  const projectId = String(env.FIREBASE_PROJECT_ID || DEFAULT_CONFIG.projectId).trim();
  const projectNumber = String(env.FIREBASE_PROJECT_NUMBER || DEFAULT_CONFIG.projectNumber).trim();
  const androidAppId = String(env.FIREBASE_ANDROID_APP_ID || DEFAULT_CONFIG.androidAppId).trim();
  const firestoreDatabaseId = String(
    env.FIRESTORE_DATABASE_ID || DEFAULT_CONFIG.firestoreDatabaseId
  ).trim();
  const cloudinaryCloudName = String(
    env.CLOUDINARY_CLOUD_NAME || DEFAULT_CONFIG.cloudinaryCloudName
  ).trim();
  const appCheckEnforcement = String(
    env.APP_CHECK_ENFORCEMENT || DEFAULT_CONFIG.appCheckEnforcement
  )
    .trim()
    .toLowerCase();

  return {
    projectId,
    projectNumber,
    androidAppId,
    firestoreDatabaseId,
    cloudinaryCloudName,
    appCheckEnforcement,
    clientEmail: String(env.FIREBASE_CLIENT_EMAIL || "").trim(),
    privateKeyPem: normalizePemPrivateKey(env.FIREBASE_PRIVATE_KEY || ""),
    firebaseWebApiKey: String(env.FIREBASE_WEB_API_KEY || "").trim(),
    cloudinaryApiKey: String(env.CLOUDINARY_API_KEY || "").trim(),
    cloudinaryApiSecret: String(env.CLOUDINARY_API_SECRET || "").trim(),
    firebaseAuthEmulatorHost: String(env.FIREBASE_AUTH_EMULATOR_HOST || "").trim(),
    firestoreEmulatorHost: String(env.FIRESTORE_EMULATOR_HOST || "").trim(),
  };
}

export function assertServiceAccountConfigured(config) {
  if (!config.clientEmail || !config.privateKeyPem) {
    throw new ApiError(
      "failed-precondition",
      "Firebase service account credentials are not configured on the server."
    );
  }
}

export function assertCloudinaryConfigured(config) {
  if (!config.cloudinaryApiKey || !config.cloudinaryApiSecret) {
    throw new ApiError(
      "failed-precondition",
      "Cloudinary server credentials are not configured."
    );
  }
}

export function assertWebApiKeyConfigured(config) {
  if (!config.firebaseWebApiKey && !config.firebaseAuthEmulatorHost) {
    throw new ApiError(
      "failed-precondition",
      "Authentication service configuration is incomplete on the server."
    );
  }
}
