import { ApiError } from "../errors.mjs";
import { SERVER_TIMESTAMP, generateFirestoreAutoId } from "../clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import { ALLOWED_CONTENT_TYPES, ALLOWED_LANGUAGES } from "./catalog-handlers.mjs";
import {
  assertBoundedString,
  assertNonNegativeInt,
  assertValidId,
  writeAuditLog,
} from "./shared.mjs";

const MAX_COIN_COST = 10_000;
const MAX_PACKAGE_COINS = 1_000_000;
const MAX_PACKAGE_PRICE_MMK = 100_000_000;
const MAX_SORT_ORDER = 10_000;
const MAX_PRICING_HISTORY = 25;

export const DEFAULT_APP_SETTINGS = Object.freeze({
  appName: "YouthVerse",
  appDescription: "",
  kbzPayAccountName: "",
  kbzPayPhone: "",
  kbzPayEnabled: true,
  wavePayAccountName: "",
  wavePayPhone: "",
  wavePayEnabled: true,
  paymentContactInfo: "",
  defaultChapterCoinCost: 20,
  supportedLanguages: ["my", "en"],
  enabledCategories: ["NOVEL", "MANGA", "MANHWA", "MANHUA", "LIGHT_NOVEL"],
  maintenanceMode: false,
  maintenanceMessage: "",
  minSupportedAppVersion: "1.0.0",
  minSupportedVersionCode: 1,
  coinPurchaseEnabled: true,
  coinDisplayLabel: "Coins",
  maxPagesPerChapterRead: 300,
});

const PROTECTED_SETTINGS_FIELDS = new Set([
  "role",
  "roles",
  "admin",
  "admins",
  "isadmin",
  "uid",
  "actoruid",
  "updatedby",
  "updatedat",
  "createdby",
  "createdat",
  "system",
  "bootstrapcompleted",
  "bootstraplocked",
  "apisecret",
  "cloudinaryapisecret",
  "privatekey",
  "serviceaccount",
  "credentials",
  "secret",
  "secrets",
]);

const PATH_INJECTION_FIELDS = new Set([
  "path",
  "docPath",
  "documentPath",
  "collection",
  "collectionPath",
  "settingId",
  "docId",
]);

const ALLOWED_SETTINGS_FIELDS = new Set(Object.keys(DEFAULT_APP_SETTINGS));

const PACKAGE_ALLOWED_FIELDS = new Set([
  "packageId",
  "mode",
  "createOnly",
  "isNew",
  "name",
  "coins",
  "bonusCoins",
  "priceMmk",
  "active",
  "sortOrder",
  "description",
  "badgeText",
  "highlight",
]);

function hasDisallowedControlChars(str, { allowNewlines = false } = {}) {
  if (allowNewlines) {
    return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(str);
  }
  return /[\u0000-\u001F\u007F]/.test(str);
}

function validatePhoneField(value, fieldName) {
  const trimmed = assertBoundedString(value, fieldName, { min: 0, max: 40 });
  if (!trimmed) return "";
  if (hasDisallowedControlChars(trimmed) || !/^[0-9+\-\s()]{5,30}$/.test(trimmed)) {
    throw new ApiError("invalid-argument", `${fieldName} has an invalid phone number format.`);
  }
  const digitCount = trimmed.replace(/\D/g, "").length;
  if (digitCount < 5 || digitCount > 20) {
    throw new ApiError("invalid-argument", `${fieldName} must contain between 5 and 20 digits.`);
  }
  return trimmed;
}

function validateBooleanField(value, fieldName) {
  if (typeof value !== "boolean") {
    throw new ApiError("invalid-argument", `${fieldName} must be a boolean.`);
  }
  return value;
}

function validateSafeText(value, fieldName, { min = 0, max = 300, allowNewlines = false } = {}) {
  const trimmed = assertBoundedString(value, fieldName, { min, max });
  if (trimmed && hasDisallowedControlChars(trimmed, { allowNewlines })) {
    throw new ApiError("invalid-argument", `${fieldName} contains disallowed control characters.`);
  }
  return trimmed;
}

function parseSettingsPatch(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("invalid-argument", "Settings payload must be a JSON object.");
  }

  const keys = Object.keys(data);
  if (keys.length === 0) {
    throw new ApiError("invalid-argument", "At least one settings field must be provided.");
  }

  for (const key of keys) {
    const lower = key.toLowerCase();
    if (
      PROTECTED_SETTINGS_FIELDS.has(lower) ||
      lower.includes("secret") ||
      lower.includes("privatekey") ||
      lower.includes("credential")
    ) {
      throw new ApiError(
        "permission-denied",
        `Protected field '${key}' cannot be modified via settings.`
      );
    }
    if (PATH_INJECTION_FIELDS.has(key)) {
      throw new ApiError("invalid-argument", "Arbitrary Firestore document paths are not allowed.");
    }
    if (!ALLOWED_SETTINGS_FIELDS.has(key)) {
      throw new ApiError("invalid-argument", `Unsupported settings field: '${key}'.`);
    }
  }

  const patch = {};
  for (const key of keys) {
    const val = data[key];
    if (val === undefined) continue;

    switch (key) {
      case "appName":
        patch.appName = validateSafeText(val, "appName", { min: 1, max: 80 });
        break;
      case "appDescription":
        patch.appDescription = validateSafeText(val, "appDescription", {
          min: 0,
          max: 500,
          allowNewlines: true,
        });
        break;
      case "kbzPayAccountName":
        patch.kbzPayAccountName = validateSafeText(val, "kbzPayAccountName", { min: 0, max: 100 });
        break;
      case "kbzPayPhone":
        patch.kbzPayPhone = validatePhoneField(val, "kbzPayPhone");
        break;
      case "kbzPayEnabled":
        patch.kbzPayEnabled = validateBooleanField(val, "kbzPayEnabled");
        break;
      case "wavePayAccountName":
        patch.wavePayAccountName = validateSafeText(val, "wavePayAccountName", { min: 0, max: 100 });
        break;
      case "wavePayPhone":
        patch.wavePayPhone = validatePhoneField(val, "wavePayPhone");
        break;
      case "wavePayEnabled":
        patch.wavePayEnabled = validateBooleanField(val, "wavePayEnabled");
        break;
      case "paymentContactInfo":
        patch.paymentContactInfo = validateSafeText(val, "paymentContactInfo", {
          min: 0,
          max: 300,
          allowNewlines: true,
        });
        break;
      case "defaultChapterCoinCost":
        if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 1 || val > MAX_COIN_COST) {
          throw new ApiError(
            "invalid-argument",
            `defaultChapterCoinCost must be an integer between 1 and ${MAX_COIN_COST}.`
          );
        }
        patch.defaultChapterCoinCost = val;
        break;
      case "supportedLanguages": {
        if (!Array.isArray(val) || val.length === 0 || val.length > 10) {
          throw new ApiError(
            "invalid-argument",
            "supportedLanguages must be a non-empty array of supported language codes."
          );
        }
        const normalized = [];
        for (const item of val) {
          if (typeof item !== "string") {
            throw new ApiError("invalid-argument", "supportedLanguages entries must be strings.");
          }
          const code = item.trim().toLowerCase();
          if (!ALLOWED_LANGUAGES.has(code)) {
            throw new ApiError("invalid-argument", `Unsupported language code: '${item}'.`);
          }
          if (!normalized.includes(code)) normalized.push(code);
        }
        patch.supportedLanguages = normalized;
        break;
      }
      case "enabledCategories": {
        if (!Array.isArray(val) || val.length === 0 || val.length > 10) {
          throw new ApiError(
            "invalid-argument",
            "enabledCategories must be a non-empty array of valid categories."
          );
        }
        const normalized = [];
        for (const item of val) {
          if (typeof item !== "string") {
            throw new ApiError("invalid-argument", "enabledCategories entries must be strings.");
          }
          const cat = item.trim().toUpperCase();
          if (!ALLOWED_CONTENT_TYPES.has(cat)) {
            throw new ApiError("invalid-argument", `Unsupported category: '${item}'.`);
          }
          if (!normalized.includes(cat)) normalized.push(cat);
        }
        patch.enabledCategories = normalized;
        break;
      }
      case "maintenanceMode":
        patch.maintenanceMode = validateBooleanField(val, "maintenanceMode");
        break;
      case "maintenanceMessage":
        patch.maintenanceMessage = validateSafeText(val, "maintenanceMessage", {
          min: 0,
          max: 300,
          allowNewlines: true,
        });
        break;
      case "minSupportedAppVersion": {
        const ver = validateSafeText(val, "minSupportedAppVersion", { min: 1, max: 30 });
        if (!/^[0-9]+(\.[0-9]+){0,3}([-+][A-Za-z0-9.]+)?$/.test(ver)) {
          throw new ApiError(
            "invalid-argument",
            "minSupportedAppVersion must be a valid semantic version (e.g. 1.2.0)."
          );
        }
        patch.minSupportedAppVersion = ver;
        break;
      }
      case "minSupportedVersionCode":
        if (
          typeof val !== "number" ||
          !Number.isSafeInteger(val) ||
          val < 0 ||
          val > 1_000_000_000
        ) {
          throw new ApiError(
            "invalid-argument",
            "minSupportedVersionCode must be a non-negative integer."
          );
        }
        patch.minSupportedVersionCode = val;
        break;
      case "coinPurchaseEnabled":
        patch.coinPurchaseEnabled = validateBooleanField(val, "coinPurchaseEnabled");
        break;
      case "coinDisplayLabel":
        patch.coinDisplayLabel = validateSafeText(val, "coinDisplayLabel", { min: 1, max: 40 });
        break;
      case "maxPagesPerChapterRead":
        if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 1 || val > 1000) {
          throw new ApiError(
            "invalid-argument",
            "maxPagesPerChapterRead must be an integer between 1 and 1000."
          );
        }
        patch.maxPagesPerChapterRead = val;
        break;
      default:
        throw new ApiError("invalid-argument", `Unsupported settings field: '${key}'.`);
    }
  }

  if (Object.keys(patch).length === 0) {
    throw new ApiError("invalid-argument", "At least one settings field must be provided.");
  }

  return patch;
}

/**
 * POST /api/v1/admin/update-app-settings
 * Transactionally merges allowlisted configuration updates into appSettings/config
 * without overwriting unspecified fields or permitting protected field mutation.
 */
export async function updateAppSettingsHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const patch = parseSettingsPatch(data);
  const updatedFields = Object.keys(patch);
  const settingsPath = "appSettings/config";

  const finalSettings = await firestoreClient.runTransaction(
    async (tx) => {
      const existingSnap = await tx.get(settingsPath);
      const existing = existingSnap.exists ? existingSnap.data || {} : {};
      const merged = {
        ...DEFAULT_APP_SETTINGS,
        ...existing,
        ...patch,
      };

      if (existingSnap.exists) {
        tx.update(settingsPath, {
          ...patch,
          updatedBy: actor.uid,
          updatedAt: SERVER_TIMESTAMP,
        });
      } else {
        tx.set(
          settingsPath,
          {
            ...merged,
            createdAt: SERVER_TIMESTAMP,
            updatedBy: actor.uid,
            updatedAt: SERVER_TIMESTAMP,
          },
          { currentDocument: { exists: false } }
        );
      }

      return {
        appName: merged.appName,
        appDescription: merged.appDescription,
        kbzPayAccountName: merged.kbzPayAccountName,
        kbzPayPhone: merged.kbzPayPhone,
        kbzPayEnabled: merged.kbzPayEnabled,
        wavePayAccountName: merged.wavePayAccountName,
        wavePayPhone: merged.wavePayPhone,
        wavePayEnabled: merged.wavePayEnabled,
        paymentContactInfo: merged.paymentContactInfo,
        defaultChapterCoinCost: merged.defaultChapterCoinCost,
        supportedLanguages: merged.supportedLanguages,
        enabledCategories: merged.enabledCategories,
        maintenanceMode: merged.maintenanceMode,
        maintenanceMessage: merged.maintenanceMessage,
        minSupportedAppVersion: merged.minSupportedAppVersion,
        minSupportedVersionCode: merged.minSupportedVersionCode,
        coinPurchaseEnabled: merged.coinPurchaseEnabled,
        coinDisplayLabel: merged.coinDisplayLabel,
        maxPagesPerChapterRead: merged.maxPagesPerChapterRead,
      };
    },
    { maxAttempts: 5 }
  );

  await writeAuditLog(firestoreClient, {
    action: "UPDATE_APP_SETTINGS",
    actorUid: actor.uid,
    targetId: "config",
    metadata: {
      documentPath: settingsPath,
      updatedFields,
      maintenanceMode: finalSettings.maintenanceMode,
      kbzPayEnabled: finalSettings.kbzPayEnabled,
      wavePayEnabled: finalSettings.wavePayEnabled,
      defaultChapterCoinCost: finalSettings.defaultChapterCoinCost,
      minSupportedAppVersion: finalSettings.minSupportedAppVersion,
    },
  });

  return {
    updated: true,
    documentPath: settingsPath,
    updatedFields,
    settings: finalSettings,
  };
}

function parsePackagePayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("invalid-argument", "Coin package payload must be a JSON object.");
  }

  for (const key of Object.keys(data)) {
    if (!PACKAGE_ALLOWED_FIELDS.has(key)) {
      throw new ApiError("invalid-argument", `Unsupported coin package field: '${key}'.`);
    }
  }

  const rawMode =
    data.mode === undefined || data.mode === null
      ? "upsert"
      : assertBoundedString(data.mode, "mode", { min: 1, max: 20 }).toLowerCase();
  if (!["upsert", "create", "update"].includes(rawMode)) {
    throw new ApiError("invalid-argument", "mode must be 'upsert', 'create', or 'update'.");
  }
  const createOnly =
    rawMode === "create" || Boolean(data.createOnly === true || data.isNew === true);

  let packageId = null;
  if (data.packageId !== undefined && data.packageId !== null && data.packageId !== "") {
    packageId = assertValidId(data.packageId, "packageId");
  } else if (rawMode === "update") {
    throw new ApiError("invalid-argument", "packageId is required when mode is 'update'.");
  }

  const name = validateSafeText(data.name, "name", { min: 1, max: 100 });
  const coins = assertNonNegativeInt(data.coins, "coins", -1);
  if (coins <= 0 || coins > MAX_PACKAGE_COINS) {
    throw new ApiError(
      "invalid-argument",
      `coins must be an integer between 1 and ${MAX_PACKAGE_COINS}.`
    );
  }

  const bonusCoins = assertNonNegativeInt(data.bonusCoins, "bonusCoins", 0);
  if (bonusCoins > MAX_PACKAGE_COINS) {
    throw new ApiError(
      "invalid-argument",
      `bonusCoins must be an integer between 0 and ${MAX_PACKAGE_COINS}.`
    );
  }

  const priceMmk = assertNonNegativeInt(data.priceMmk, "priceMmk", -1);
  if (priceMmk <= 0 || priceMmk > MAX_PACKAGE_PRICE_MMK) {
    throw new ApiError(
      "invalid-argument",
      `priceMmk must be an integer between 1 and ${MAX_PACKAGE_PRICE_MMK}.`
    );
  }

  const sortOrder = assertNonNegativeInt(data.sortOrder, "sortOrder", 0);
  if (sortOrder > MAX_SORT_ORDER) {
    throw new ApiError(
      "invalid-argument",
      `sortOrder must be an integer between 0 and ${MAX_SORT_ORDER}.`
    );
  }

  let active = undefined;
  if (data.active !== undefined && data.active !== null) {
    active = validateBooleanField(data.active, "active");
  }

  const optionalMeta = {};
  if (data.description !== undefined && data.description !== null) {
    optionalMeta.description = validateSafeText(data.description, "description", {
      min: 0,
      max: 300,
      allowNewlines: true,
    });
  }
  if (data.badgeText !== undefined && data.badgeText !== null) {
    optionalMeta.badgeText = validateSafeText(data.badgeText, "badgeText", { min: 0, max: 40 });
  }
  if (data.highlight !== undefined && data.highlight !== null) {
    optionalMeta.highlight = validateBooleanField(data.highlight, "highlight");
  }

  return {
    packageId,
    mode: rawMode,
    createOnly,
    name,
    coins,
    bonusCoins,
    priceMmk,
    sortOrder,
    active,
    optionalMeta,
  };
}

async function queryOrdersForPackage(firestoreClient, packageId) {
  const docs = await firestoreClient.runQuery({
    structuredQuery: {
      from: [{ collectionId: "orders" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "packageId" },
          op: "EQUAL",
          value: { stringValue: packageId },
        },
      },
      limit: 500,
    },
  });

  let pendingCount = 0;
  let historicalCount = 0;
  for (const doc of docs) {
    const st = String(doc.data?.status || "").toUpperCase();
    if (st === "PENDING") pendingCount += 1;
    else historicalCount += 1;
  }
  return { pendingCount, historicalCount, totalReferenced: docs.length };
}

/**
 * POST /api/v1/admin/upsert-coin-package
 * Creates or updates a coin package atomically while appending prior active pricing
 * snapshots to pricingHistory so pending payment orders retain original pricing.
 */
export async function upsertCoinPackageHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const parsed = parsePackagePayload(data);
  const targetPackageId = parsed.packageId || generateFirestoreAutoId(deps.cryptoImpl);
  const pkgPath = `coinPackages/${targetPackageId}`;

  const outcome = await firestoreClient.runTransaction(
    async (tx) => {
      const existingSnap = await tx.get(pkgPath);
      if (parsed.createOnly && existingSnap.exists) {
        throw new ApiError(
          "already-exists",
          `Coin package '${targetPackageId}' already exists.`
        );
      }
      if (parsed.mode === "update" && !existingSnap.exists) {
        throw new ApiError("not-found", `Coin package '${targetPackageId}' was not found.`);
      }

      if (!existingSnap.exists) {
        const activeVal = parsed.active === undefined ? true : parsed.active;
        tx.set(
          pkgPath,
          {
            name: parsed.name,
            coins: parsed.coins,
            bonusCoins: parsed.bonusCoins,
            priceMmk: parsed.priceMmk,
            active: activeVal,
            sortOrder: parsed.sortOrder,
            ...parsed.optionalMeta,
            archived: false,
            packageVersion: 1,
            pricingHistory: [],
            createdBy: actor.uid,
            createdAt: SERVER_TIMESTAMP,
            updatedBy: actor.uid,
            updatedAt: SERVER_TIMESTAMP,
          },
          { currentDocument: { exists: false } }
        );
        return {
          saved: true,
          created: true,
          updated: false,
          packageId: targetPackageId,
          active: activeVal,
          priceChanged: false,
          packageVersion: 1,
        };
      }

      const prev = existingSnap.data || {};
      const prevCoins = Number(prev.coins || 0);
      const prevBonus = Number(prev.bonusCoins || 0);
      const prevPrice = Number(prev.priceMmk || 0);
      const prevActive = prev.active !== false;
      const nextActive = parsed.active === undefined ? prevActive : parsed.active;

      const termsChanged =
        prevPrice !== parsed.priceMmk ||
        prevCoins !== parsed.coins ||
        prevBonus !== parsed.bonusCoins ||
        prevActive !== nextActive;

      const history = Array.isArray(prev.pricingHistory) ? [...prev.pricingHistory] : [];
      if (termsChanged && prevActive && prevPrice > 0 && prevCoins > 0) {
        history.push({
          priceMmk: prevPrice,
          coins: prevCoins,
          bonusCoins: prevBonus,
          totalCoins: prevCoins + prevBonus,
          active: true,
          effectiveUntilMs: Date.now(),
        });
      }
      const trimmedHistory = history.slice(-MAX_PRICING_HISTORY);
      const nextVersion = Number(prev.packageVersion || 1) + (termsChanged ? 1 : 0);

      const updateFields = {
        name: parsed.name,
        coins: parsed.coins,
        bonusCoins: parsed.bonusCoins,
        priceMmk: parsed.priceMmk,
        active: nextActive,
        sortOrder: parsed.sortOrder,
        ...parsed.optionalMeta,
        packageVersion: nextVersion,
        pricingHistory: trimmedHistory,
        updatedBy: actor.uid,
        updatedAt: SERVER_TIMESTAMP,
      };
      if (nextActive) {
        updateFields.archived = false;
      }

      tx.update(pkgPath, updateFields);
      return {
        saved: true,
        created: false,
        updated: true,
        packageId: targetPackageId,
        active: nextActive,
        priceChanged: prevPrice !== parsed.priceMmk || prevCoins !== parsed.coins || prevBonus !== parsed.bonusCoins,
        packageVersion: nextVersion,
      };
    },
    { maxAttempts: 5 }
  );

  const orderRefs = outcome.updated
    ? await queryOrdersForPackage(firestoreClient, targetPackageId)
    : { pendingCount: 0, historicalCount: 0, totalReferenced: 0 };

  await writeAuditLog(firestoreClient, {
    action: outcome.created ? "CREATE_COIN_PACKAGE" : "UPDATE_COIN_PACKAGE",
    actorUid: actor.uid,
    targetId: targetPackageId,
    metadata: {
      name: parsed.name,
      coins: parsed.coins,
      bonusCoins: parsed.bonusCoins,
      priceMmk: parsed.priceMmk,
      active: outcome.active,
      sortOrder: parsed.sortOrder,
      packageVersion: outcome.packageVersion,
      priceChanged: outcome.priceChanged,
      pendingOrdersRetained: orderRefs.pendingCount,
    },
  });

  return {
    saved: true,
    created: outcome.created,
    updated: outcome.updated,
    packageId: targetPackageId,
    name: parsed.name,
    coins: parsed.coins,
    bonusCoins: parsed.bonusCoins,
    priceMmk: parsed.priceMmk,
    active: outcome.active,
    sortOrder: parsed.sortOrder,
    packageVersion: outcome.packageVersion,
    pendingOrdersRetained: orderRefs.pendingCount,
  };
}

/**
 * POST /api/v1/admin/delete-coin-package
 * Protects unresolved PENDING payment orders from broken package references,
 * soft-deactivates packages referenced by historical APPROVED/REJECTED orders,
 * and hard-deletes unused packages with zero order references.
 */
export async function deleteCoinPackageHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const packageId = assertValidId(data?.packageId, "packageId");
  const deactivateOnly =
    data?.deactivateOnly === undefined || data?.deactivateOnly === null
      ? false
      : validateBooleanField(data.deactivateOnly, "deactivateOnly");

  const pkgPath = `coinPackages/${packageId}`;
  const preCheckSnap = await firestoreClient.getDocument(pkgPath);
  if (!preCheckSnap.exists) {
    throw new ApiError("not-found", `Coin package '${packageId}' was not found.`);
  }

  const orderRefs = await queryOrdersForPackage(firestoreClient, packageId);
  if (orderRefs.pendingCount > 0 && !deactivateOnly) {
    throw new ApiError(
      "failed-precondition",
      `Cannot delete coin package '${packageId}' while ${orderRefs.pendingCount} pending payment order(s) reference it.`
    );
  }

  const outcome = await firestoreClient.runTransaction(
    async (tx) => {
      const pkgSnap = await tx.get(pkgPath);
      if (!pkgSnap.exists) {
        throw new ApiError("not-found", `Coin package '${packageId}' was not found.`);
      }

      const prev = pkgSnap.data || {};
      const shouldSoftDeactivate = deactivateOnly || orderRefs.historicalCount > 0;

      if (shouldSoftDeactivate) {
        const prevCoins = Number(prev.coins || 0);
        const prevBonus = Number(prev.bonusCoins || 0);
        const prevPrice = Number(prev.priceMmk || 0);
        const history = Array.isArray(prev.pricingHistory) ? [...prev.pricingHistory] : [];
        if (prev.active !== false && prevPrice > 0 && prevCoins > 0) {
          history.push({
            priceMmk: prevPrice,
            coins: prevCoins,
            bonusCoins: prevBonus,
            totalCoins: prevCoins + prevBonus,
            active: true,
            effectiveUntilMs: Date.now(),
          });
        }
        tx.update(pkgPath, {
          active: false,
          archived: true,
          pricingHistory: history.slice(-MAX_PRICING_HISTORY),
          deletedBy: actor.uid,
          deletedAt: SERVER_TIMESTAMP,
          updatedBy: actor.uid,
          updatedAt: SERVER_TIMESTAMP,
        });
        return {
          deleted: true,
          softDeleted: true,
          deactivated: true,
          packageId,
          historicalOrdersPreserved: orderRefs.historicalCount,
        };
      }

      tx.delete(pkgPath, { currentDocument: { exists: true } });
      return {
        deleted: true,
        softDeleted: false,
        deactivated: false,
        packageId,
        historicalOrdersPreserved: 0,
      };
    },
    { maxAttempts: 5 }
  );

  await writeAuditLog(firestoreClient, {
    action: outcome.softDeleted ? "DEACTIVATE_COIN_PACKAGE" : "DELETE_COIN_PACKAGE",
    actorUid: actor.uid,
    targetId: packageId,
    metadata: {
      softDeleted: outcome.softDeleted,
      deactivated: outcome.deactivated,
      historicalOrdersPreserved: outcome.historicalOrdersPreserved,
      pendingOrdersCount: orderRefs.pendingCount,
    },
  });

  return outcome;
}
