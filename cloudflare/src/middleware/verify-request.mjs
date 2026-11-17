import { ApiError } from "../errors.mjs";
import { verifyAppCheckJwt, verifyFirebaseIdToken } from "../crypto/jwt-verify.mjs";

export async function enforceAppCheck(request, config, deps = {}) {
  const isEmulator = Boolean(config.firebaseAuthEmulatorHost || config.firestoreEmulatorHost);
  const token = request.headers.get("X-Firebase-AppCheck") || "";
  if (isEmulator && config.appCheckEnforcement === "disabled") {
    return null;
  }
  if (!token.trim()) {
    if (isEmulator && config.appCheckEnforcement === "optional-test") {
      return null;
    }
    throw new ApiError("unauthenticated", "Firebase App Check verification is required.");
  }
  return verifyAppCheckJwt(token, {
    projectNumber: config.projectNumber,
    androidAppId: config.androidAppId,
    fetchImpl: deps.fetchImpl,
    cryptoImpl: deps.cryptoImpl,
    nowSeconds: deps.nowSeconds,
  });
}

export async function requireAuthenticatedUser(
  request,
  config,
  identityClient,
  {
    firestoreClient = null,
    checkRevocation = false,
    requireEmailVerified = false,
    checkAccountStatus = false,
    fetchImpl,
    cryptoImpl,
    nowSeconds,
    allowEmulatorUnsigned = false,
  } = {}
) {
  const authHeader = request.headers.get("Authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]?.trim()) {
    throw new ApiError("unauthenticated", "Sign in is required.");
  }

  const verified = await verifyFirebaseIdToken(match[1].trim(), {
    projectId: config.projectId,
    fetchImpl,
    cryptoImpl,
    nowSeconds,
    allowEmulatorUnsigned: Boolean(config.firebaseAuthEmulatorHost && allowEmulatorUnsigned),
  });

  if (requireEmailVerified && verified.token.email_verified !== true) {
    throw new ApiError(
      "permission-denied",
      "Please verify your email address before performing this action."
    );
  }

  let userRecord = null;
  if ((checkRevocation || requireEmailVerified) && identityClient) {
    userRecord = await identityClient.getUser(verified.uid).catch((err) => {
      if (err?.code === "not-found") {
        throw new ApiError("unauthenticated", "Authenticated account no longer exists.");
      }
      throw err;
    });
    if (userRecord.disabled) {
      throw new ApiError("permission-denied", "This account has been disabled.");
    }
    if (requireEmailVerified && !userRecord.emailVerified) {
      throw new ApiError(
        "permission-denied",
        "Please verify your email address before performing this action."
      );
    }
    if (
      userRecord.validSince != null &&
      verified.token.auth_time != null &&
      verified.token.auth_time + 1 < userRecord.validSince
    ) {
      throw new ApiError(
        "unauthenticated",
        "Your session token has expired or been revoked. Please sign in again."
      );
    }
  }

  if (checkAccountStatus && firestoreClient) {
    const userSnap = await firestoreClient.getDocument(`users/${verified.uid}`);
    if (userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED") {
      throw new ApiError("permission-denied", "Your account is currently restricted.");
    }
  }

  return userRecord ? { ...verified, userRecord } : verified;
}
