import { assertServiceAccountConfigured } from "../env.mjs";
import { ApiError } from "../errors.mjs";
import { signRs256Jwt } from "./service-account.mjs";

const FIREBASE_CUSTOM_TOKEN_AUD =
  "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";

/**
 * Mints a Firebase Auth Custom Token compatible with FirebaseAuth.signInWithCustomToken()
 * using Web Crypto RSASSA-PKCS1-v1_5 SHA-256 (no external OAuth subrequests needed).
 */
export async function createFirebaseCustomToken(
  { uid, claims = undefined, config, nowSeconds = Math.floor(Date.now() / 1000) },
  cryptoImpl = globalThis.crypto
) {
  if (typeof uid !== "string" || uid.length === 0 || uid.length > 128) {
    throw new ApiError("invalid-argument", "Custom token UID must be 1..128 characters.");
  }
  assertServiceAccountConfigured(config);

  const payload = {
    iss: config.clientEmail,
    sub: config.clientEmail,
    aud: FIREBASE_CUSTOM_TOKEN_AUD,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
    uid,
  };

  if (claims && typeof claims === "object" && Object.keys(claims).length > 0) {
    payload.claims = claims;
  }

  return signRs256Jwt(
    {
      payload,
      privateKeyPem: config.privateKeyPem,
    },
    cryptoImpl
  );
}
