import {
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "../env.mjs";
import { ApiError } from "../errors.mjs";
import { createFirebaseCustomToken } from "../crypto/custom-token.mjs";
import { SERVER_TIMESTAMP } from "../clients/firestore-rest.mjs";

export const USERNAME_REGEX = /^[A-Za-z0-9_]{3,20}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const MIN_PASSWORD_LENGTH = 8;

export function normalizeUsername(rawUsername) {
  if (typeof rawUsername !== "string") {
    throw new ApiError("invalid-argument", "Username is required.");
  }
  const trimmed = rawUsername.trim();
  if (!USERNAME_REGEX.test(trimmed)) {
    throw new ApiError(
      "invalid-argument",
      "Username must be 3 to 20 characters using letters, numbers, and underscores only."
    );
  }
  return {
    username: trimmed,
    usernameLower: trimmed.toLowerCase(),
  };
}

export function normalizeEmail(rawEmail) {
  if (typeof rawEmail !== "string") {
    throw new ApiError("invalid-argument", "Email address is required.");
  }
  const trimmed = rawEmail.trim();
  if (trimmed.length === 0 || trimmed.length > 200 || !EMAIL_REGEX.test(trimmed)) {
    throw new ApiError("invalid-argument", "Please enter a valid email address.");
  }
  return trimmed.toLowerCase();
}

export function validatePassword(rawPassword) {
  if (typeof rawPassword !== "string" || rawPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ApiError(
      "invalid-argument",
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
    );
  }
  if (rawPassword.length > 128) {
    throw new ApiError("invalid-argument", "Password is too long.");
  }
  return rawPassword;
}

/**
 * POST /api/v1/auth/register-username
 * Creates a Firebase Auth account, reserves lowercase username atomically in /usernames,
 * initializes /users/{uid}, and returns a custom token.
 */
export async function registerWithUsernameHandler({ data, config, identityClient, firestoreClient, deps = {} }) {
  const { username, usernameLower } = normalizeUsername(data?.username);
  const email = normalizeEmail(data?.email);
  const password = validatePassword(data?.password);
  const rawLang = typeof data?.preferredLanguage === "string" ? data.preferredLanguage.trim().toLowerCase() : "my";
  const preferredLanguage = rawLang === "en" ? "en" : "my";

  if (usernameLower === AUTHORIZED_ADMIN_USERNAME_LOWER) {
    throw new ApiError("already-exists", "This username is already taken.");
  }
  if (email === AUTHORIZED_ADMIN_EMAIL) {
    throw new ApiError("already-exists", "An account already exists with this email address.");
  }

  const existingUsername = await firestoreClient.getDocument(`usernames/${usernameLower}`);
  if (existingUsername.exists) {
    throw new ApiError("already-exists", "This username is already taken.");
  }

  let existingEmailUser = null;
  try {
    existingEmailUser = await identityClient.getUserByEmail(email);
  } catch (err) {
    if (err?.code !== "not-found") {
      throw new ApiError("internal", "Unable to verify account availability.");
    }
  }
  if (existingEmailUser) {
    throw new ApiError("already-exists", "An account already exists with this email address.");
  }

  const createdUser = await identityClient.createUser({
    email,
    password,
    displayName: username,
    emailVerified: false,
  });

  try {
    await firestoreClient.runTransaction(async (tx) => {
      const lockSnap = await tx.get(`usernames/${usernameLower}`);
      if (lockSnap.exists) {
        throw new ApiError("already-exists", "This username is already taken.");
      }

      tx.set(
        `usernames/${usernameLower}`,
        {
          username,
          usernameLower,
          uid: createdUser.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );

      tx.set(
        `users/${createdUser.uid}`,
        {
          uid: createdUser.uid,
          username,
          usernameLower,
          displayName: username,
          email,
          photoUrl: "",
          provider: "password",
          role: "USER",
          emailVerified: false,
          preferredLanguage,
          coinBalance: 0,
          accountStatus: "ACTIVE",
          createdAt: SERVER_TIMESTAMP,
          updatedAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );
    });
  } catch (err) {
    await identityClient.deleteUser(createdUser.uid).catch(() => {});
    if (err instanceof ApiError) {
      if (err.code === "already-exists") {
        throw new ApiError("already-exists", "This username is already taken.");
      }
      throw err;
    }
    throw new ApiError("internal", "Failed to finalize account registration.");
  }

  const customToken = await createFirebaseCustomToken(
    {
      uid: createdUser.uid,
      config,
      nowSeconds: deps.nowSeconds,
    },
    deps.cryptoImpl
  );

  return {
    created: true,
    uid: createdUser.uid,
    username,
    customToken,
  };
}

/**
 * POST /api/v1/auth/signin-username
 * Verifies username + password against Identity Toolkit without leaking email or handle existence.
 */
export async function signInWithUsernameHandler({ data, config, identityClient, firestoreClient, deps = {} }) {
  const rawUsername = typeof data?.username === "string" ? data.username.trim() : "";
  const rawPassword = typeof data?.password === "string" ? data.password : "";

  if (!USERNAME_REGEX.test(rawUsername) || rawPassword.length === 0 || rawPassword.length > 128) {
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  const usernameLower = rawUsername.toLowerCase();
  const usernameSnap = await firestoreClient.getDocument(`usernames/${usernameLower}`);
  if (!usernameSnap.exists) {
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  const targetUid = usernameSnap.data?.uid;
  if (typeof targetUid !== "string" || !targetUid) {
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  let userRecord;
  try {
    userRecord = await identityClient.getUser(targetUid);
  } catch {
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  if (userRecord.disabled) {
    throw new ApiError("permission-denied", "This account has been disabled.");
  }

  const userSnap = await firestoreClient.getDocument(`users/${targetUid}`);
  if (userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED") {
    throw new ApiError("permission-denied", "This account has been restricted.");
  }

  if (!userRecord.email) {
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  const verification = await identityClient.verifyPassword({
    email: userRecord.email,
    password: rawPassword,
  });

  if (!verification.ok) {
    if (String(verification.errorCode).includes("TOO_MANY_ATTEMPTS")) {
      throw new ApiError(
        "resource-exhausted",
        "Too many sign-in attempts. Please wait and try again."
      );
    }
    if (String(verification.errorCode).includes("USER_DISABLED")) {
      throw new ApiError("permission-denied", "This account has been disabled.");
    }
    throw new ApiError("unauthenticated", "Invalid username or password.");
  }

  const customToken = await createFirebaseCustomToken(
    {
      uid: targetUid,
      config,
      nowSeconds: deps.nowSeconds,
    },
    deps.cryptoImpl
  );

  return {
    customToken,
    username: usernameSnap.data?.username || rawUsername,
  };
}

/**
 * POST /api/v1/auth/claim-username
 * Lets an authenticated, active, non-restricted user claim a unique handle once.
 * Reserves "aizel" strictly for AUTHORIZED_ADMIN_UID + AUTHORIZED_ADMIN_EMAIL.
 */
export async function claimUsernameHandler({ auth, data, identityClient, firestoreClient }) {
  if (!auth || !auth.uid) {
    throw new ApiError("unauthenticated", "Sign in is required.");
  }
  const { username, usernameLower } = normalizeUsername(data?.username);

  const userRecord = auth.userRecord || (await identityClient.getUser(auth.uid));
  if (userRecord.disabled) {
    throw new ApiError("permission-denied", "This account has been disabled.");
  }

  const accountEmail = (userRecord.email || "").trim().toLowerCase();

  if (usernameLower === AUTHORIZED_ADMIN_USERNAME_LOWER) {
    if (auth.uid !== AUTHORIZED_ADMIN_UID || accountEmail !== AUTHORIZED_ADMIN_EMAIL) {
      throw new ApiError("permission-denied", "This username is reserved.");
    }
  }

  const usernamePath = `usernames/${usernameLower}`;
  const userPath = `users/${auth.uid}`;

  await firestoreClient.runTransaction(async (tx) => {
    const [usernameSnap, userSnap] = await tx.getAll([usernamePath, userPath]);

    if (usernameSnap.exists && usernameSnap.data?.uid !== auth.uid) {
      throw new ApiError("already-exists", "This username is already taken.");
    }

    if (userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED") {
      throw new ApiError("permission-denied", "Your account is currently restricted.");
    }

    const existingLower = userSnap.exists
      ? String(userSnap.data?.usernameLower || "").trim().toLowerCase()
      : "";
    if (existingLower && existingLower !== usernameLower) {
      throw new ApiError("failed-precondition", "A username is already set for this account.");
    }

    if (!usernameSnap.exists) {
      tx.set(
        usernamePath,
        {
          username,
          usernameLower,
          uid: auth.uid,
          createdAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );
    }

    if (userSnap.exists) {
      const currentDisplay = String(userSnap.data?.displayName || "").trim();
      tx.update(userPath, {
        username,
        usernameLower,
        displayName: currentDisplay && currentDisplay !== "Reader" ? currentDisplay : username,
        updatedAt: SERVER_TIMESTAMP,
      });
    } else {
      tx.set(
        userPath,
        {
          uid: auth.uid,
          username,
          usernameLower,
          displayName: userRecord.displayName || username,
          email: accountEmail,
          photoUrl: userRecord.photoURL || "",
          provider: "password",
          role: "USER",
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
  });

  if (!userRecord.displayName) {
    await identityClient.updateUser(auth.uid, { displayName: username }).catch(() => {});
  }

  return { claimed: true, username, usernameLower };
}

/**
 * POST /api/v1/auth/reset-password-username
 * Dispatches password reset email silently without revealing username existence.
 */
export async function requestPasswordResetByUsernameHandler({ data, identityClient, firestoreClient }) {
  const { usernameLower } = normalizeUsername(data?.username);
  const usernameSnap = await firestoreClient.getDocument(`usernames/${usernameLower}`);

  if (usernameSnap.exists) {
    const uid = usernameSnap.data?.uid;
    if (typeof uid === "string" && uid) {
      try {
        const [userRecord, userSnap] = await Promise.all([
          identityClient.getUser(uid),
          firestoreClient.getDocument(`users/${uid}`),
        ]);
        const isRestricted = userSnap.exists && userSnap.data?.accountStatus === "RESTRICTED";
        if (userRecord?.email && !userRecord.disabled && !isRestricted) {
          await identityClient.sendPasswordResetEmail({ email: userRecord.email });
        }
      } catch {
        // Intentionally swallow errors to prevent username enumeration.
      }
    }
  }

  return { accepted: true };
}
