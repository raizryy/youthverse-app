import { ApiError } from "../errors.mjs";
import { base64UrlToBytes, decodeJsonBase64Url, utf8ToBytes } from "./base64url.mjs";

export const SECURE_TOKEN_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
export const APP_CHECK_JWKS_URL = "https://firebaseappcheck.googleapis.com/v1/jwks";

const jwksCache = new Map();

function parseMaxAgeSeconds(cacheControlHeader, fallbackSeconds = 3600) {
  if (!cacheControlHeader) return fallbackSeconds;
  const match = String(cacheControlHeader).match(/max-age=(\d+)/i);
  if (!match) return fallbackSeconds;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSeconds;
}

async function importRs256Jwk(jwk, cryptoImpl = globalThis.crypto) {
  return cryptoImpl.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
}

async function fetchJwksMap(
  jwksUrl,
  { forceRefresh = false, fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, nowMs = () => Date.now() } = {}
) {
  const existing = jwksCache.get(jwksUrl);
  if (!forceRefresh && existing && existing.expiresAtMs > nowMs()) {
    return existing.keys;
  }

  const response = await fetchImpl(jwksUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    if (existing) return existing.keys;
    throw new ApiError("unavailable", `Unable to fetch verification keys (${response.status}).`);
  }

  const body = await response.json().catch(() => ({}));
  const keysList = Array.isArray(body?.keys) ? body.keys : [];
  const keyMap = new Map();
  for (const jwk of keysList) {
    if (jwk && typeof jwk.kid === "string" && jwk.kty === "RSA") {
      const cryptoKey = await importRs256Jwk(jwk, cryptoImpl);
      keyMap.set(jwk.kid, cryptoKey);
    }
  }

  const maxAgeSec = parseMaxAgeSeconds(response.headers?.get?.("cache-control"), 3600);
  jwksCache.set(jwksUrl, {
    keys: keyMap,
    expiresAtMs: nowMs() + maxAgeSec * 1000,
  });
  return keyMap;
}

function splitJwt(token) {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return null;
  }
  return parts;
}

async function verifyJwtWithJwks(
  token,
  jwksUrl,
  { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, nowMs = () => Date.now() } = {}
) {
  const parts = splitJwt(token);
  if (!parts) {
    throw new ApiError("unauthenticated", "Malformed authentication token.");
  }

  let header;
  let payload;
  try {
    header = decodeJsonBase64Url(parts[0]);
    payload = decodeJsonBase64Url(parts[1]);
  } catch {
    throw new ApiError("unauthenticated", "Invalid token encoding.");
  }

  if (header?.alg !== "RS256" || typeof header?.kid !== "string" || !header.kid) {
    throw new ApiError("unauthenticated", "Unsupported or invalid token signature header.");
  }

  let keyMap = await fetchJwksMap(jwksUrl, { fetchImpl, cryptoImpl, nowMs });
  let verifyKey = keyMap.get(header.kid);
  if (!verifyKey) {
    keyMap = await fetchJwksMap(jwksUrl, { forceRefresh: true, fetchImpl, cryptoImpl, nowMs });
    verifyKey = keyMap.get(header.kid);
  }
  if (!verifyKey) {
    throw new ApiError("unauthenticated", "Token signing key could not be resolved.");
  }

  const signingInput = utf8ToBytes(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToBytes(parts[2]);
  const valid = await cryptoImpl.subtle.verify("RSASSA-PKCS1-v1_5", verifyKey, signature, signingInput);
  if (!valid) {
    throw new ApiError("unauthenticated", "Token signature verification failed.");
  }

  return { header, payload };
}

export async function verifyFirebaseIdToken(
  idToken,
  {
    projectId,
    jwksUrl = SECURE_TOKEN_JWKS_URL,
    fetchImpl = globalThis.fetch,
    cryptoImpl = globalThis.crypto,
    nowSeconds = Math.floor(Date.now() / 1000),
    allowEmulatorUnsigned = false,
  } = {}
) {
  let payload;
  if (allowEmulatorUnsigned) {
    const parts = splitJwt(idToken);
    if (!parts) throw new ApiError("unauthenticated", "Malformed emulator token.");
    payload = decodeJsonBase64Url(parts[1]);
  } else {
    ({ payload } = await verifyJwtWithJwks(idToken, jwksUrl, {
      fetchImpl,
      cryptoImpl,
      nowMs: () => nowSeconds * 1000,
    }));
  }

  const expectedIss = `https://securetoken.google.com/${projectId}`;
  if (payload?.iss !== expectedIss) {
    throw new ApiError("unauthenticated", "Firebase ID token issuer mismatch.");
  }
  if (payload?.aud !== projectId) {
    throw new ApiError("unauthenticated", "Firebase ID token audience mismatch.");
  }
  if (typeof payload?.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new ApiError("unauthenticated", "Firebase ID token subject is invalid.");
  }
  if (payload?.user_id && payload.user_id !== payload.sub) {
    throw new ApiError("unauthenticated", "Firebase ID token user_id mismatch.");
  }
  if (typeof payload?.exp !== "number" || payload.exp <= nowSeconds) {
    throw new ApiError("unauthenticated", "Firebase ID token has expired.");
  }
  if (typeof payload?.iat !== "number" || payload.iat > nowSeconds + 300) {
    throw new ApiError("unauthenticated", "Firebase ID token issued-at timestamp is invalid.");
  }
  if (payload?.auth_time != null && (typeof payload.auth_time !== "number" || payload.auth_time > nowSeconds + 300)) {
    throw new ApiError("unauthenticated", "Firebase ID token auth_time is invalid.");
  }

  return {
    uid: payload.sub,
    token: payload,
  };
}

export async function verifyAppCheckJwt(
  appCheckToken,
  {
    projectNumber,
    androidAppId,
    jwksUrl = APP_CHECK_JWKS_URL,
    fetchImpl = globalThis.fetch,
    cryptoImpl = globalThis.crypto,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = {}
) {
  if (typeof appCheckToken !== "string" || !appCheckToken.trim()) {
    throw new ApiError("unauthenticated", "App Check token is required.");
  }

  const { payload } = await verifyJwtWithJwks(appCheckToken, jwksUrl, {
    fetchImpl,
    cryptoImpl,
    nowMs: () => nowSeconds * 1000,
  });

  const expectedIss = `https://firebaseappcheck.googleapis.com/${projectNumber}`;
  if (payload?.iss !== expectedIss) {
    throw new ApiError("permission-denied", "App Check issuer mismatch.");
  }

  const audiences = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud];
  if (!audiences.includes(`projects/${projectNumber}`)) {
    throw new ApiError("permission-denied", "App Check audience mismatch.");
  }

  if (androidAppId && payload?.sub !== androidAppId) {
    throw new ApiError("permission-denied", "App Check application identity mismatch.");
  }

  if (typeof payload?.exp !== "number" || payload.exp <= nowSeconds) {
    throw new ApiError("unauthenticated", "App Check token has expired.");
  }
  if (typeof payload?.iat !== "number" || payload.iat > nowSeconds + 300) {
    throw new ApiError("unauthenticated", "App Check token issued-at timestamp is invalid.");
  }

  return {
    appId: payload.sub,
    payload,
  };
}

export function clearJwksCacheForTest() {
  jwksCache.clear();
}
