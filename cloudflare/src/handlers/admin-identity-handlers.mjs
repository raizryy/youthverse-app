import {
  AUTHORIZED_ADMIN_UID,
  INITIAL_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../env.mjs";
import { ApiError } from "../errors.mjs";
import { SERVER_TIMESTAMP } from "../clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import {
  ALLOWED_ACCOUNT_STATUSES,
  assertBoundedString,
  assertValidId,
  writeAuditLog,
} from "./shared.mjs";

/**
 * POST /api/v1/admin/bootstrap
 * One-time server-enforced bootstrap strictly for the designated administrator
 * matching UID R5idvX3ZhUUieWCi0mYFCESwPSA3, verified email lwin09528@gmail.com,
 * and username Aizel.
 */
export async function bootstrapInitialAdminHandler({ auth, identityClient, firestoreClient }) {
  if (!auth || !auth.uid) {
    throw new ApiError("unauthenticated", "Sign in is required.");
  }
  if (auth.uid !== AUTHORIZED_ADMIN_UID) {
    throw new ApiError(
      "permission-denied",
      "Bootstrap is strictly restricted to the authorized administrator UID."
    );
  }

  const tokenEmail = String(auth.token?.email || "").trim().toLowerCase();
  if (tokenEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new ApiError("permission-denied", "Authorized administrator email verification failed.");
  }

  let userRecord;
  try {
    userRecord = auth.userRecord || (await identityClient.getUser(AUTHORIZED_ADMIN_UID));
  } catch (err) {
    if (err?.code === "not-found") {
      throw new ApiError(
        "failed-precondition",
        "Authorized administrator UID was not found in Firebase Authentication."
      );
    }
    throw new ApiError("internal", "Unable to inspect authorized administrator account.");
  }

  if (userRecord.disabled) {
    throw new ApiError("failed-precondition", "Authorized administrator account is disabled.");
  }

  const liveEmail = String(userRecord.email || "").trim().toLowerCase();
  if (liveEmail !== AUTHORIZED_ADMIN_EMAIL) {
    throw new ApiError("permission-denied", "Authorized administrator email verification failed.");
  }

  if (!userRecord.emailVerified) {
    throw new ApiError("permission-denied", "Administrator email verification is required.");
  }

  if (
    userRecord.validSince != null &&
    auth.token?.auth_time != null &&
    auth.token.auth_time + 1 < userRecord.validSince
  ) {
    throw new ApiError(
      "unauthenticated",
      "Your session token has expired or been revoked. Please sign in again."
    );
  }

  const bootstrapPath = "system/adminBootstrap";
  const userPath = `users/${AUTHORIZED_ADMIN_UID}`;
  const adminPath = `admins/${AUTHORIZED_ADMIN_UID}`;
  const usernamePath = `usernames/${AUTHORIZED_ADMIN_USERNAME_LOWER}`;

  const [existingBootstrap, existingUsername] = await Promise.all([
    firestoreClient.getDocument(bootstrapPath),
    firestoreClient.getDocument(usernamePath),
  ]);

  if (existingBootstrap.exists && existingBootstrap.data?.completed === true) {
    throw new ApiError(
      "failed-precondition",
      "Initial administrator bootstrap has already been completed."
    );
  }

  if (existingUsername.exists && existingUsername.data?.uid !== AUTHORIZED_ADMIN_UID) {
    throw new ApiError(
      "failed-precondition",
      "Authorized administrator username is already assigned to another account."
    );
  }

  const previousClaims = userRecord.customClaims || {};
  const newClaims = {
    ...previousClaims,
    admin: true,
    role: "admin",
  };
  await identityClient.setCustomUserClaims(AUTHORIZED_ADMIN_UID, newClaims);

  try {
    await firestoreClient.runTransaction(async (tx) => {
      const [lockSnap, userSnap, usernameSnap] = await tx.getAll([
        bootstrapPath,
        userPath,
        usernamePath,
      ]);

      if (lockSnap.exists && lockSnap.data?.completed === true) {
        throw new ApiError(
          "failed-precondition",
          "Initial administrator bootstrap has already been completed."
        );
      }

      if (usernameSnap.exists && usernameSnap.data?.uid !== AUTHORIZED_ADMIN_UID) {
        throw new ApiError(
          "failed-precondition",
          "Authorized administrator username is already assigned to another account."
        );
      }

      if (userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED") {
        throw new ApiError("permission-denied", "This administrator account is restricted.");
      }

      tx.set(bootstrapPath, {
        completed: true,
        initialAdminUid: AUTHORIZED_ADMIN_UID,
        authorizedAdminEmail: AUTHORIZED_ADMIN_EMAIL,
        authorizedAdminUsername: AUTHORIZED_ADMIN_USERNAME,
        completedBy: auth.uid,
        completedAt: SERVER_TIMESTAMP,
      });

      tx.set(usernamePath, {
        username: AUTHORIZED_ADMIN_USERNAME,
        usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
        uid: AUTHORIZED_ADMIN_UID,
        createdAt: SERVER_TIMESTAMP,
      });

      if (userSnap.exists) {
        tx.update(userPath, {
          uid: AUTHORIZED_ADMIN_UID,
          username: AUTHORIZED_ADMIN_USERNAME,
          usernameLower: AUTHORIZED_ADMIN_USERNAME_LOWER,
          email: AUTHORIZED_ADMIN_EMAIL,
          emailVerified: Boolean(userRecord.emailVerified),
          role: "ADMIN",
          accountStatus: "ACTIVE",
          updatedAt: SERVER_TIMESTAMP,
        });
      } else {
        tx.set(
          userPath,
          {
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
            createdAt: SERVER_TIMESTAMP,
            updatedAt: SERVER_TIMESTAMP,
          },
          { currentDocument: { exists: false } }
        );
      }

      tx.set(adminPath, {
        uid: AUTHORIZED_ADMIN_UID,
        username: AUTHORIZED_ADMIN_USERNAME,
        email: AUTHORIZED_ADMIN_EMAIL,
        role: "admin",
        addedAt: SERVER_TIMESTAMP,
        addedBy: "bootstrapInitialAdmin",
      });
    });
  } catch (err) {
    if (!(err instanceof ApiError && err.code === "failed-precondition")) {
      await identityClient.setCustomUserClaims(AUTHORIZED_ADMIN_UID, previousClaims).catch(() => {});
    }
    throw err;
  }

  await writeAuditLog(firestoreClient, {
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

/**
 * POST /api/v1/admin/verify-access
 */
export async function verifyAdminAccessHandler({ auth, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  return {
    authorized: true,
    uid: actor.uid,
    username: actor.username,
    admin: true,
    role: "admin",
    isInitialAdmin: actor.uid === INITIAL_ADMIN_UID,
  };
}

/**
 * POST /api/v1/admin/update-role
 * Enforces the Single-Administrator Policy: additional promotions are always rejected.
 */
export async function updateAdminRoleHandler({ auth, data, identityClient, firestoreClient }) {
  await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const makeAdmin = data?.admin === undefined ? true : Boolean(data.admin);

  if (!makeAdmin) {
    return revokeAdminRoleHandler({ auth, data: { targetUid }, identityClient, firestoreClient });
  }

  throw new ApiError(
    "permission-denied",
    "Single-administrator policy is enforced. Additional administrator accounts cannot be created or promoted."
  );
}

/**
 * POST /api/v1/admin/revoke-role
 */
export async function revokeAdminRoleHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const targetUid = assertValidId(data?.targetUid, "targetUid");

  if (targetUid === actor.uid) {
    throw new ApiError(
      "failed-precondition",
      "Administrators cannot revoke their own privileges."
    );
  }
  if (targetUid === INITIAL_ADMIN_UID) {
    throw new ApiError(
      "failed-precondition",
      "The designated initial administrator cannot be revoked."
    );
  }

  let targetUser;
  try {
    targetUser = await identityClient.getUser(targetUid);
  } catch (err) {
    if (err?.code === "not-found") {
      throw new ApiError("not-found", "Target user was not found.");
    }
    throw new ApiError("internal", "Unable to inspect target user.");
  }

  const updatedClaims = {
    ...(targetUser.customClaims || {}),
    admin: false,
    role: "user",
  };
  await identityClient.updateUser(targetUid, {
    customClaims: updatedClaims,
    validSince: Math.floor(Date.now() / 1000),
  });

  const userPath = `users/${targetUid}`;
  const userSnap = await firestoreClient.getDocument(userPath);
  if (userSnap.exists) {
    await firestoreClient.updateDocument(userPath, {
      role: "USER",
      updatedAt: SERVER_TIMESTAMP,
    });
  }
  await firestoreClient.deleteDocument(`admins/${targetUid}`);

  await writeAuditLog(firestoreClient, {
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

/**
 * POST /api/v1/admin/update-user-status
 */
export async function updateUserAccountStatusHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const targetUid = assertValidId(data?.targetUid, "targetUid");
  const status = assertBoundedString(data?.status, "status", { min: 1, max: 30 }).toUpperCase();
  if (!ALLOWED_ACCOUNT_STATUSES.has(status)) {
    throw new ApiError("invalid-argument", "Invalid account status.");
  }

  if (status === "RESTRICTED") {
    if (targetUid === actor.uid) {
      throw new ApiError("failed-precondition", "You cannot restrict your own account.");
    }
    if (targetUid === INITIAL_ADMIN_UID) {
      throw new ApiError(
        "failed-precondition",
        "The initial administrator account cannot be restricted."
      );
    }
  }

  const userPath = `users/${targetUid}`;
  const [targetUser, snap] = await Promise.all([
    identityClient.getUser(targetUid).catch((err) => {
      if (err?.code === "not-found") {
        throw new ApiError("not-found", "Target user was not found.");
      }
      throw err;
    }),
    firestoreClient.getDocument(userPath),
  ]);

  if (!targetUser) {
    throw new ApiError("not-found", "Target user was not found.");
  }
  if (!snap.exists) {
    throw new ApiError("not-found", "User profile was not found.");
  }

  const authUpdate = { disabled: status === "RESTRICTED" };
  if (status === "RESTRICTED") {
    authUpdate.validSince = Math.floor(Date.now() / 1000);
  }
  await identityClient.updateUser(targetUid, authUpdate);

  await firestoreClient.updateDocument(userPath, {
    accountStatus: status,
    updatedAt: SERVER_TIMESTAMP,
  });

  await writeAuditLog(firestoreClient, {
    action: "UPDATE_USER_STATUS",
    actorUid: actor.uid,
    targetId: targetUid,
    metadata: { status },
  });

  return { updated: true, targetUid, accountStatus: status };
}
