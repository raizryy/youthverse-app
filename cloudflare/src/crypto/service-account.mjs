import {
  assertServiceAccountConfigured,
} from "../env.mjs";
import { ApiError } from "../errors.mjs";
import {
  encodeJsonBase64Url,
  bytesToBase64Url,
  utf8ToBytes,
} from "./base64url.mjs";

const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DEFAULT_SCOPES = [
  "https://www.googleapis.com/auth/datastore",
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/firebaseappcheck",
].join(" ");

const privateKeyCache = new Map();
const oauthTokenCache = new Map();
const inflightTokenRequests = new Map();

export function pemToPkcs8Bytes(pem) {
  const cleaned = String(pem || "")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  if (!cleaned) {
    throw new ApiError("failed-precondition", "Invalid service account private key format.");
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function getSigningKey(privateKeyPem, cryptoImpl = globalThis.crypto) {
  const cached = privateKeyCache.get(privateKeyPem);
  if (cached) return cached;
  const der = pemToPkcs8Bytes(privateKeyPem);
  const key = await cryptoImpl.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  privateKeyCache.set(privateKeyPem, key);
  return key;
}

export async function signRs256Jwt(
  { header = { alg: "RS256", typ: "JWT" }, payload, privateKeyPem },
  cryptoImpl = globalThis.crypto
) {
  const key = await getSigningKey(privateKeyPem, cryptoImpl);
  const signingInput = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const signatureBuffer = await cryptoImpl.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    utf8ToBytes(signingInput)
  );
  return `${signingInput}.${bytesToBase64Url(signatureBuffer)}`;
}

export async function createGoogleServiceAccountAssertion(
  { clientEmail, privateKeyPem, scopes = DEFAULT_SCOPES, nowSeconds = Math.floor(Date.now() / 1000) },
  cryptoImpl = globalThis.crypto
) {
  return signRs256Jwt(
    {
      payload: {
        iss: clientEmail,
        scope: scopes,
        aud: GOOGLE_OAUTH_TOKEN_URL,
        iat: nowSeconds,
        exp: nowSeconds + 3600,
      },
      privateKeyPem,
    },
    cryptoImpl
  );
}

export async function getGoogleAccessToken(
  config,
  {
    scopes = DEFAULT_SCOPES,
    fetchImpl = globalThis.fetch,
    cryptoImpl = globalThis.crypto,
    nowMs = () => Date.now(),
  } = {}
) {
  if (config.firestoreEmulatorHost && config.firebaseAuthEmulatorHost && !config.privateKeyPem) {
    return "owner";
  }
  assertServiceAccountConfigured(config);

  const cacheKey = `${config.clientEmail}:${scopes}`;
  const cached = oauthTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - 300_000 > nowMs()) {
    return cached.accessToken;
  }

  if (inflightTokenRequests.has(cacheKey)) {
    return inflightTokenRequests.get(cacheKey);
  }

  const promise = (async () => {
    try {
      const assertion = await createGoogleServiceAccountAssertion(
        {
          clientEmail: config.clientEmail,
          privateKeyPem: config.privateKeyPem,
          scopes,
          nowSeconds: Math.floor(nowMs() / 1000),
        },
        cryptoImpl
      );
      const body = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      });
      const response = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.access_token) {
        throw new ApiError(
          "internal",
          `Google OAuth2 token exchange failed (${response.status}).`
        );
      }
      const ttlSeconds = Number(json.expires_in || 3600);
      oauthTokenCache.set(cacheKey, {
        accessToken: json.access_token,
        expiresAtMs: nowMs() + ttlSeconds * 1000,
      });
      return json.access_token;
    } finally {
      inflightTokenRequests.delete(cacheKey);
    }
  })();

  inflightTokenRequests.set(cacheKey, promise);
  return promise;
}

export function clearServiceAccountCachesForTest() {
  privateKeyCache.clear();
  oauthTokenCache.clear();
  inflightTokenRequests.clear();
}
