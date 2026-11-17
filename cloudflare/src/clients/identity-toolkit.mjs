import { assertWebApiKeyConfigured } from "../env.mjs";
import { ApiError } from "../errors.mjs";
import { getGoogleAccessToken } from "../crypto/service-account.mjs";

function mapIdentityError(rawMessage) {
  const code = String(rawMessage || "");
  if (code.includes("EMAIL_EXISTS")) {
    return new ApiError("already-exists", "An account already exists with this email address.");
  }
  if (code.includes("USER_NOT_FOUND")) {
    return new ApiError("not-found", "Target user was not found.");
  }
  if (code.includes("INVALID_EMAIL")) {
    return new ApiError("invalid-argument", "Please enter a valid email address.");
  }
  if (code.includes("WEAK_PASSWORD")) {
    return new ApiError("invalid-argument", "Password must be at least 8 characters long.");
  }
  if (code.includes("TOO_MANY_ATTEMPTS")) {
    return new ApiError("resource-exhausted", "Too many authentication attempts. Please wait and try again.");
  }
  if (code.includes("USER_DISABLED")) {
    return new ApiError("permission-denied", "This account has been disabled.");
  }
  return new ApiError("internal", code || "Identity Toolkit request failed.");
}

function parseCustomClaims(customAttributes) {
  if (!customAttributes || typeof customAttributes !== "string") {
    return {};
  }
  try {
    const parsed = JSON.parse(customAttributes);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeUserRecord(raw) {
  if (!raw || !raw.localId) return null;
  return {
    uid: raw.localId,
    email: raw.email || "",
    emailVerified: Boolean(raw.emailVerified),
    displayName: raw.displayName || "",
    photoURL: raw.photoUrl || "",
    disabled: Boolean(raw.disabled),
    validSince: raw.validSince != null ? Number(raw.validSince) : null,
    customClaims: parseCustomClaims(raw.customAttributes),
  };
}

export class IdentityToolkitClient {
  constructor(config, { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto } = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.cryptoImpl = cryptoImpl;
  }

  get baseUrl() {
    if (this.config.firebaseAuthEmulatorHost) {
      return `http://${this.config.firebaseAuthEmulatorHost}/identitytoolkit.googleapis.com/v1`;
    }
    return "https://identitytoolkit.googleapis.com/v1";
  }

  async adminRequest(path, body) {
    const token = this.config.firebaseAuthEmulatorHost
      ? "owner"
      : await getGoogleAccessToken(this.config, {
          fetchImpl: this.fetchImpl,
          cryptoImpl: this.cryptoImpl,
        });

    const url = `${this.baseUrl}/projects/${encodeURIComponent(this.config.projectId)}${path}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });

    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw mapIdentityError(json?.error?.message || `HTTP_${response.status}`);
    }
    return json;
  }

  async getUser(uid) {
    const res = await this.adminRequest("/accounts:lookup", { localId: [uid] });
    const record = Array.isArray(res.users) ? normalizeUserRecord(res.users[0]) : null;
    if (!record) {
      throw new ApiError("not-found", "Target user was not found.");
    }
    return record;
  }

  async getUserByEmail(email) {
    const res = await this.adminRequest("/accounts:lookup", { email: [email] });
    const record = Array.isArray(res.users) ? normalizeUserRecord(res.users[0]) : null;
    if (!record) {
      throw new ApiError("not-found", "Target user was not found.");
    }
    return record;
  }

  async createUser({ email, password, displayName, emailVerified = false }) {
    const res = await this.adminRequest("/accounts", {
      email,
      password,
      displayName,
      emailVerified,
    });
    return {
      uid: res.localId,
      email: res.email || email,
      displayName: res.displayName || displayName || "",
      emailVerified: Boolean(emailVerified),
      disabled: false,
      customClaims: {},
    };
  }

  async updateUser(uid, { disabled, displayName, emailVerified, customClaims, validSince } = {}) {
    const body = { localId: uid };
    if (disabled !== undefined) body.disableUser = Boolean(disabled);
    if (displayName !== undefined) body.displayName = String(displayName);
    if (emailVerified !== undefined) body.emailVerified = Boolean(emailVerified);
    if (customClaims !== undefined) body.customAttributes = JSON.stringify(customClaims);
    if (validSince !== undefined) body.validSince = Number(validSince);
    return this.adminRequest("/accounts:update", body);
  }

  async setCustomUserClaims(uid, claims) {
    return this.updateUser(uid, { customClaims: claims });
  }

  async revokeRefreshTokens(uid, nowSeconds = Math.floor(Date.now() / 1000)) {
    return this.updateUser(uid, { validSince: nowSeconds });
  }

  async deleteUser(uid) {
    return this.adminRequest("/accounts:delete", { localId: uid });
  }

  async verifyPassword({ email, password }) {
    assertWebApiKeyConfigured(this.config);
    const key = this.config.firebaseWebApiKey || "fake-emulator-api-key";
    const endpoint = `${this.baseUrl}/accounts:signInWithPassword?key=${encodeURIComponent(key)}`;
    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: false }),
    });
    if (response.ok) {
      return { ok: true };
    }
    const json = await response.json().catch(() => ({}));
    return { ok: false, errorCode: json?.error?.message || "INVALID_LOGIN_CREDENTIALS" };
  }

  async sendPasswordResetEmail({ email }) {
    assertWebApiKeyConfigured(this.config);
    const key = this.config.firebaseWebApiKey || "fake-emulator-api-key";
    const endpoint = `${this.baseUrl}/accounts:sendOobCode?key=${encodeURIComponent(key)}`;
    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestType: "PASSWORD_RESET", email }),
    });
    return response.ok;
  }
}
