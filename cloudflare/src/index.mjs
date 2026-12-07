import { resolveWorkerConfig } from "./env.mjs";
import { ApiError, jsonResponse, toErrorResponse } from "./errors.mjs";
import { IdentityToolkitClient } from "./clients/identity-toolkit.mjs";
import { FirestoreRestClient } from "./clients/firestore-rest.mjs";
import { enforceAppCheck, requireAuthenticatedUser } from "./middleware/verify-request.mjs";
import { enforceRateLimit } from "./middleware/rate-limit.mjs";
import {
  registerWithUsernameHandler,
  signInWithUsernameHandler,
  claimUsernameHandler,
  requestPasswordResetByUsernameHandler,
} from "./handlers/auth-handlers.mjs";
import {
  bootstrapInitialAdminHandler,
  verifyAdminAccessHandler,
  updateAdminRoleHandler,
  revokeAdminRoleHandler,
  updateUserAccountStatusHandler,
} from "./handlers/admin-identity-handlers.mjs";
import {
  createCloudinaryUploadSignatureHandler,
  createPaymentReceiptUploadSignatureHandler,
} from "./handlers/media-handlers.mjs";
import {
  createSeriesHandler,
  updateSeriesHandler,
  deleteSeriesHandler,
  createChapterHandler,
  updateChapterHandler,
  deleteChapterHandler,
} from "./handlers/catalog-handlers.mjs";
import {
  approvePaymentOrderHandler,
  rejectPaymentOrderHandler,
  updateUserCoinsHandler,
  unlockPremiumChapterHandler,
} from "./handlers/coins-payments-handlers.mjs";
import {
  updateAppSettingsHandler,
  upsertCoinPackageHandler,
  deleteCoinPackageHandler,
} from "./handlers/settings-packages-handlers.mjs";
import { deleteContentCascadeHandler } from "./handlers/content-cascade-handlers.mjs";

const MAX_REQUEST_BYTES = 1024 * 1024; // 1 MiB safety cap for JSON RPC calls

export async function readJsonBody(request) {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const contentLength = Number(rawContentLength);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      throw new ApiError("invalid-argument", "Invalid Content-Length header.");
    }
    if (contentLength > MAX_REQUEST_BYTES) {
      throw new ApiError("invalid-argument", "Request body exceeds maximum allowed size.");
    }
  }

  // Enforce the limit while streaming so chunked or misleading Content-Length
  // requests cannot force the Worker to buffer an unbounded body in memory.
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel("Request body exceeds maximum allowed size.");
        throw new ApiError("invalid-argument", "Request body exceeds maximum allowed size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return {};
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError("invalid-argument", "Request body must be valid UTF-8.");
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError("invalid-argument", "Request body must be a JSON object.");
    }
    return parsed;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("invalid-argument", "Invalid JSON request body.");
  }
}

export function createWorkerApp(deps = {}) {
  return {
    async fetch(request, env = {}) {
      try {
        const config = resolveWorkerConfig(env);
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "") || "/";

        if (request.method === "GET" && path === "/api/v1/health") {
          return jsonResponse({
            ok: true,
            service: "youthverse-api",
            runtime: "cloudflare-workers",
            projectId: config.projectId,
            firebasePlan: "spark",
          });
        }

        if (request.method !== "POST") {
          return jsonResponse(
            { error: { code: "invalid-argument", message: "Method not allowed." } },
            405
          );
        }

        const clientIp =
          request.headers.get("CF-Connecting-IP") ||
          request.headers.get("X-Forwarded-For") ||
          "unknown";

        if (path.startsWith("/api/v1/auth/")) {
          enforceRateLimit(`auth:${clientIp}`, { limit: 20, windowMs: 60_000, nowMs: deps.nowMs });
        } else {
          enforceRateLimit(`api:${clientIp}`, { limit: 60, windowMs: 60_000, nowMs: deps.nowMs });
        }

        await enforceAppCheck(request, config, deps);

        const identityClient = deps.identityClient || new IdentityToolkitClient(config, deps);
        const firestoreClient = deps.firestoreClient || new FirestoreRestClient(config, deps);

        switch (path) {
          // Stage A: Authentication & Username Identity (Public + App Check)
          case "/api/v1/auth/register-username": {
            const data = await readJsonBody(request);
            return jsonResponse(
              await registerWithUsernameHandler({
                data,
                config,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          case "/api/v1/auth/signin-username": {
            const data = await readJsonBody(request);
            return jsonResponse(
              await signInWithUsernameHandler({
                data,
                config,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          case "/api/v1/auth/reset-password-username": {
            const data = await readJsonBody(request);
            return jsonResponse(
              await requestPasswordResetByUsernameHandler({
                data,
                identityClient,
                firestoreClient,
              })
            );
          }

          // Stage A: Authentication (Authenticated + App Check + Active User)
          case "/api/v1/auth/claim-username": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              firestoreClient,
              checkRevocation: true,
              checkAccountStatus: true,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await claimUsernameHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          // Stage A: Admin Identity & Account Status
          case "/api/v1/admin/bootstrap": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            await readJsonBody(request);
            return jsonResponse(
              await bootstrapInitialAdminHandler({ auth, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/verify-access": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            await readJsonBody(request);
            return jsonResponse(
              await verifyAdminAccessHandler({ auth, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/update-role": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateAdminRoleHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/revoke-role": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await revokeAdminRoleHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/update-user-status": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateUserAccountStatusHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          // Stage B: Cloudinary Media Signing
          case "/api/v1/media/cloudinary-upload-signature": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await createCloudinaryUploadSignatureHandler({
                auth,
                data,
                config,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          case "/api/v1/media/payment-receipt-signature": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              firestoreClient,
              checkRevocation: true,
              checkAccountStatus: true,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await createPaymentReceiptUploadSignatureHandler({
                auth,
                data,
                config,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          // Stage B: Catalog Series & Chapter CRUD (Verified Single Admin)
          case "/api/v1/admin/create-series": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await createSeriesHandler({ auth, data, identityClient, firestoreClient, deps })
            );
          }

          case "/api/v1/admin/update-series": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateSeriesHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/delete-series": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await deleteSeriesHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/create-chapter": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await createChapterHandler({ auth, data, identityClient, firestoreClient, deps })
            );
          }

          case "/api/v1/admin/update-chapter": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateChapterHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/delete-chapter": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await deleteChapterHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          // Stage C: Coins, Payments & Premium Chapter Unlocking
          case "/api/v1/admin/approve-payment-order": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await approvePaymentOrderHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/reject-payment-order": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await rejectPaymentOrderHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/update-user-coins": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateUserCoinsHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/coins/unlock-chapter": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              firestoreClient,
              checkRevocation: true,
              checkAccountStatus: true,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await unlockPremiumChapterHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          // Stage D: App Settings & Coin Packages (Verified Single Admin)
          case "/api/v1/admin/update-app-settings": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await updateAppSettingsHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          case "/api/v1/admin/upsert-coin-package": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await upsertCoinPackageHandler({
                auth,
                data,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          case "/api/v1/admin/delete-coin-package": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              checkRevocation: false,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await deleteCoinPackageHandler({ auth, data, identityClient, firestoreClient })
            );
          }

          // Stage E: Resumable Cascade Content Deletion (Verified Single Admin + Revocation + Active Account)
          case "/api/v1/admin/delete-content-cascade": {
            const auth = await requireAuthenticatedUser(request, config, identityClient, {
              firestoreClient,
              checkRevocation: true,
              checkAccountStatus: true,
              fetchImpl: deps.fetchImpl,
              cryptoImpl: deps.cryptoImpl,
              nowSeconds: deps.nowSeconds,
              allowEmulatorUnsigned: deps.allowEmulatorUnsigned,
            });
            const data = await readJsonBody(request);
            return jsonResponse(
              await deleteContentCascadeHandler({
                auth,
                data,
                identityClient,
                firestoreClient,
                deps,
              })
            );
          }

          default:
            return jsonResponse(
              {
                error: {
                  code: "not-found",
                  message: `Endpoint ${path} is not registered in this stage.`,
                },
              },
              404
            );
        }
      } catch (err) {
        return toErrorResponse(err);
      }
    },
  };
}

export default createWorkerApp();
