import { FieldValue } from "firebase-admin/firestore";
import {
  HttpsError,
  AUTHORIZED_ADMIN_UID,
  AUTHORIZED_ADMIN_EMAIL,
  AUTHORIZED_ADMIN_USERNAME_LOWER,
} from "./admin-service.mjs";

export const USERNAME_REGEX = /^[A-Za-z0-9_]{3,20}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const MIN_PASSWORD_LENGTH = 8;

export function normalizeUsername(rawUsername) {
  if (typeof rawUsername !== "string") {
    throw new HttpsError("invalid-argument", "Username is required.");
  }
  const trimmed = rawUsername.trim();
  if (!USERNAME_REGEX.test(trimmed)) {
    throw new HttpsError(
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
    throw new HttpsError("invalid-argument", "Email address is required.");
  }
  const trimmed = rawEmail.trim();
  if (trimmed.length === 0 || trimmed.length > 200 || !EMAIL_REGEX.test(trimmed)) {
    throw new HttpsError("invalid-argument", "Please enter a valid email address.");
  }
  return trimmed.toLowerCase();
}

export function validatePassword(rawPassword) {
  if (typeof rawPassword !== "string" || rawPassword.length < MIN_PASSWORD_LENGTH) {
    throw new HttpsError(
      "invalid-argument",
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
    );
  }
  if (rawPassword.length > 128) {
    throw new HttpsError("invalid-argument", "Password is too long.");
  }
  return rawPassword;
}

function getIdentityToolkitBaseUrl() {
  const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulatorHost) {
    return `http://${emulatorHost}/identitytoolkit.googleapis.com/v1`;
  }
  return "https://identitytoolkit.googleapis.com/v1";
}

export async function verifyPasswordWithIdentityToolkit({
  email,
  password,
  webApiKey,
  fetchImpl = globalThis.fetch,
}) {
  const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const effectiveKey = webApiKey || (emulatorHost ? "fake-emulator-api-key" : "");
  if (!effectiveKey) {
    throw new HttpsError(
      "failed-precondition",
      "Authentication service configuration is incomplete on the server."
    );
  }

  const endpoint = `${getIdentityToolkitBaseUrl()}/accounts:signInWithPassword?key=${encodeURIComponent(effectiveKey)}`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      returnSecureToken: false,
    }),
  });

  if (response.ok) {
    return { ok: true };
  }

  const payload = await response.json().catch(() => ({}));
  const errorCode = payload?.error?.message || "INVALID_LOGIN_CREDENTIALS";
  return { ok: false, errorCode };
}

export async function sendPasswordResetWithIdentityToolkit({
  email,
  webApiKey,
  fetchImpl = globalThis.fetch,
}) {
  const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const effectiveKey = webApiKey || (emulatorHost ? "fake-emulator-api-key" : "");
  if (!effectiveKey) {
    throw new HttpsError(
      "failed-precondition",
      "Password reset configuration is incomplete on the server."
    );
  }

  const endpoint = `${getIdentityToolkitBaseUrl()}/accounts:sendOobCode?key=${encodeURIComponent(effectiveKey)}`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requestType: "PASSWORD_RESET",
      email,
    }),
  });
  return response.ok;
}

export async function registerWithUsernameHandler({ data, adminAuth, adminDb }) {
  const { username, usernameLower } = normalizeUsername(data?.username);
  const email = normalizeEmail(data?.email);
  const password = validatePassword(data?.password);
  const rawLang = typeof data?.preferredLanguage === "string" ? data.preferredLanguage.trim().toLowerCase() : "my";
  const preferredLanguage = rawLang === "en" ? "en" : "my";

  if (usernameLower === AUTHORIZED_ADMIN_USERNAME_LOWER) {
    throw new HttpsError("already-exists", "This username is already taken.");
  }
  if (email === AUTHORIZED_ADMIN_EMAIL) {
    throw new HttpsError("already-exists", "An account already exists with this email address.");
  }

  const usernameRef = adminDb.collection("usernames").doc(usernameLower);
  const existingUsername = await usernameRef.get();
  if (existingUsername.exists) {
    throw new HttpsError("already-exists", "This username is already taken.");
  }

  let existingEmailUser = null;
  try {
    existingEmailUser = await adminAuth.getUserByEmail(email);
  } catch (err) {
    if (err?.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "Unable to verify account availability.");
    }
  }
  if (existingEmailUser) {
    throw new HttpsError("already-exists", "An account already exists with this email address.");
  }

  const createdUser = await adminAuth.createUser({
    email,
    password,
    displayName: username,
    emailVerified: false,
  });

  try {
    await adminDb.runTransaction(async (tx) => {
      const lockSnap = await tx.get(usernameRef);
      if (lockSnap.exists) {
        throw new HttpsError("already-exists", "This username is already taken.");
      }

      tx.set(usernameRef, {
        username,
        usernameLower,
        uid: createdUser.uid,
        createdAt: FieldValue.serverTimestamp(),
      });

      tx.set(adminDb.collection("users").doc(createdUser.uid), {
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
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  } catch (err) {
    await adminAuth.deleteUser(createdUser.uid).catch(() => {});
    if (err instanceof HttpsError) throw err;
    throw new HttpsError("internal", "Failed to finalize account registration.");
  }

  const customToken = await adminAuth.createCustomToken(createdUser.uid);
  return {
    created: true,
    uid: createdUser.uid,
    username,
    customToken,
  };
}

export async function signInWithUsernameHandler({
  data,
  adminAuth,
  adminDb,
  webApiKey,
  fetchImpl = globalThis.fetch,
}) {
  const rawUsername = typeof data?.username === "string" ? data.username.trim() : "";
  const rawPassword = typeof data?.password === "string" ? data.password : "";

  if (!USERNAME_REGEX.test(rawUsername) || rawPassword.length === 0) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  const usernameLower = rawUsername.toLowerCase();
  const usernameSnap = await adminDb.collection("usernames").doc(usernameLower).get();
  if (!usernameSnap.exists) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  const targetUid = usernameSnap.data()?.uid;
  if (typeof targetUid !== "string" || !targetUid) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  let userRecord;
  try {
    userRecord = await adminAuth.getUser(targetUid);
  } catch {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  if (userRecord.disabled) {
    throw new HttpsError("permission-denied", "This account has been disabled.");
  }

  const userSnap = await adminDb.collection("users").doc(targetUid).get();
  if (userSnap.exists && userSnap.data()?.accountStatus === "RESTRICTED") {
    throw new HttpsError("permission-denied", "This account has been restricted.");
  }

  if (!userRecord.email) {
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  const verification = await verifyPasswordWithIdentityToolkit({
    email: userRecord.email,
    password: rawPassword,
    webApiKey,
    fetchImpl,
  });

  if (!verification.ok) {
    if (String(verification.errorCode).includes("TOO_MANY_ATTEMPTS")) {
      throw new HttpsError("resource-exhausted", "Too many sign-in attempts. Please wait and try again.");
    }
    if (String(verification.errorCode).includes("USER_DISABLED")) {
      throw new HttpsError("permission-denied", "This account has been disabled.");
    }
    throw new HttpsError("unauthenticated", "Invalid username or password.");
  }

  const customToken = await adminAuth.createCustomToken(targetUid);
  return {
    customToken,
    username: usernameSnap.data()?.username || rawUsername,
  };
}

export async function claimUsernameHandler({ auth, data, adminAuth, adminDb }) {
  if (!auth || !auth.uid) {
    throw new HttpsError("unauthenticated", "Sign in is required.");
  }
  const { username, usernameLower } = normalizeUsername(data?.username);

  const userRecord = await adminAuth.getUser(auth.uid);
  const accountEmail = (userRecord.email || "").trim().toLowerCase();

  if (usernameLower === AUTHORIZED_ADMIN_USERNAME_LOWER) {
    if (auth.uid !== AUTHORIZED_ADMIN_UID || accountEmail !== AUTHORIZED_ADMIN_EMAIL) {
      throw new HttpsError("permission-denied", "This username is reserved.");
    }
  }

  const usernameRef = adminDb.collection("usernames").doc(usernameLower);
  const userRef = adminDb.collection("users").doc(auth.uid);

  await adminDb.runTransaction(async (tx) => {
    const [usernameSnap, userSnap] = await Promise.all([tx.get(usernameRef), tx.get(userRef)]);

    if (usernameSnap.exists && usernameSnap.data()?.uid !== auth.uid) {
      throw new HttpsError("already-exists", "This username is already taken.");
    }

    const existingLower = userSnap.exists ? String(userSnap.data()?.usernameLower || "").trim().toLowerCase() : "";
    if (existingLower && existingLower !== usernameLower) {
      throw new HttpsError("failed-precondition", "A username is already set for this account.");
    }

    if (!usernameSnap.exists) {
      tx.set(usernameRef, {
        username,
        usernameLower,
        uid: auth.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    if (userSnap.exists) {
      const currentDisplay = String(userSnap.data()?.displayName || "").trim();
      tx.update(userRef, {
        username,
        usernameLower,
        displayName: currentDisplay && currentDisplay !== "Reader" ? currentDisplay : username,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      tx.set(userRef, {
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
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  });

  if (!userRecord.displayName) {
    await adminAuth.updateUser(auth.uid, { displayName: username }).catch(() => {});
  }

  return { claimed: true, username, usernameLower };
}

export async function requestPasswordResetByUsernameHandler({
  data,
  adminAuth,
  adminDb,
  webApiKey,
  fetchImpl = globalThis.fetch,
}) {
  const { usernameLower } = normalizeUsername(data?.username);
  const usernameSnap = await adminDb.collection("usernames").doc(usernameLower).get();

  if (usernameSnap.exists) {
    const uid = usernameSnap.data()?.uid;
    if (typeof uid === "string" && uid) {
      try {
        const userRecord = await adminAuth.getUser(uid);
        if (userRecord?.email && !userRecord.disabled) {
          await sendPasswordResetWithIdentityToolkit({
            email: userRecord.email,
            webApiKey,
            fetchImpl,
          });
        }
      } catch {
        // Intentionally swallow not-found errors to prevent username enumeration.
      }
    }
  }

  return { accepted: true };
}
