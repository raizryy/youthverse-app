import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../env.mjs";
import { ApiError } from "../errors.mjs";

/**
 * Enforces the Single Authorized Administrator policy:
 *  - UID === R5idvX3ZhUUieWCi0mYFCESwPSA3
 *  - Token email + live Auth email === lwin09528@gmail.com
 *  - Server-issued custom claims admin === true and role === "admin"
 *  - Token auth_time not revoked before validSince
 *  - /usernames/aizel ownership points to AUTHORIZED_ADMIN_UID
 *  - User profile is not RESTRICTED and matches aizel
 */
export async function requireVerifiedAdmin({ auth, identityClient, firestoreClient }) {
  if (!auth || !auth.uid) {
    throw new ApiError("unauthenticated", "Sign in is required.");
  }

  if (auth.uid !== AUTHORIZED_ADMIN_UID) {
    throw new ApiError(
      "permission-denied",
      "Administrator access is strictly restricted to the authorized owner account."
    );
  }

  const tokenClaims = auth.token || {};
  const tokenEmail = String(tokenClaims.email || "").trim().toLowerCase();
  if (tokenEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new ApiError("permission-denied", "Administrator email identity mismatch.");
  }

  const tokenHasAdmin =
    tokenClaims.admin === true && (tokenClaims.role == null || tokenClaims.role === "admin");
  if (!tokenHasAdmin) {
    throw new ApiError("permission-denied", "Administrator permission is required.");
  }

  let userRecord;
  try {
    userRecord = await identityClient.getUser(auth.uid);
  } catch (err) {
    if (err?.code === "not-found") {
      throw new ApiError("unauthenticated", "Authenticated account no longer exists.");
    }
    throw new ApiError("internal", "Unable to verify administrator identity.");
  }

  if (userRecord.disabled) {
    throw new ApiError("permission-denied", "This administrator account has been disabled.");
  }

  const liveEmail = String(userRecord.email || "").trim().toLowerCase();
  if (liveEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new ApiError(
      "permission-denied",
      "Authenticated Firebase email does not match the authorized administrator email."
    );
  }
  if (!userRecord.emailVerified) {
    throw new ApiError(
      "permission-denied",
      "Administrator email verification is required."
    );
  }

  const liveClaims = userRecord.customClaims || {};
  const liveHasAdmin =
    liveClaims.admin === true && (liveClaims.role == null || liveClaims.role === "admin");
  if (!liveHasAdmin) {
    throw new ApiError(
      "permission-denied",
      "Administrator privileges have been revoked. Please refresh your session."
    );
  }

  if (
    userRecord.validSince != null &&
    tokenClaims.auth_time != null &&
    tokenClaims.auth_time + 1 < userRecord.validSince
  ) {
    throw new ApiError(
      "unauthenticated",
      "Your session token has expired or been revoked. Please sign in again."
    );
  }

  const [userSnap, usernameSnap] = await Promise.all([
    firestoreClient.getDocument(`users/${auth.uid}`),
    firestoreClient.getDocument(`usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`),
  ]);

  if (!usernameSnap.exists || usernameSnap.data?.uid !== AUTHORIZED_ADMIN_UID) {
    throw new ApiError(
      "permission-denied",
      "Authorized administrator username verification failed."
    );
  }

  if (userSnap.exists) {
    const userData = userSnap.data;
    if (userData?.accountStatus === "RESTRICTED") {
      throw new ApiError("permission-denied", "This administrator account is restricted.");
    }
    const profileUsernameLower = String(userData?.usernameLower || "").trim().toLowerCase();
    if (profileUsernameLower && profileUsernameLower !== AUTHORIZED_ADMIN_USERNAME_LOWER) {
      throw new ApiError("permission-denied", "Administrator profile username mismatch.");
    }
  }

  return {
    uid: auth.uid,
    email: AUTHORIZED_ADMIN_EMAIL,
    username: AUTHORIZED_ADMIN_USERNAME,
    claims: liveClaims,
  };
}
