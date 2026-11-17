import { ApiError } from "../errors.mjs";
import {
  SERVER_TIMESTAMP,
  generateFirestoreAutoId,
  incrementValue,
} from "../clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import {
  assertBoundedString,
  assertNonNegativeInt,
  assertValidId,
  writeAuditLog,
} from "./shared.mjs";

export const ALLOWED_CONTENT_TYPES = new Set([
  "NOVEL",
  "MANGA",
  "MANHUA",
  "MANHWA",
  "LIGHT_NOVEL",
]);
export const ALLOWED_LANGUAGES = new Set(["my", "en"]);
export const ALLOWED_SERIES_STATUSES = new Set(["ONGOING", "COMPLETED"]);
export const ALLOWED_CHAPTER_TYPES = new Set(["TEXT", "IMAGE"]);

function assertOptionalHttpUrl(value, fieldName, { max = 500, defaultValue = "" } = {}) {
  const trimmed = assertBoundedString(value, fieldName, { max, defaultValue });
  if (!trimmed) {
    return "";
  }
  if (!/^https?:\/\/\S+$/i.test(trimmed)) {
    throw new ApiError("invalid-argument", `${fieldName} must be an http:// or https:// URL.`);
  }
  return trimmed;
}

export function normalizeSeriesPayload(data) {
  const title = assertBoundedString(data?.title, "title", { min: 1, max: 200 });
  const author = assertBoundedString(data?.author, "author", { min: 1, max: 150 });
  const contentType = assertBoundedString(data?.contentType || "NOVEL", "contentType", {
    min: 1,
    max: 30,
  }).toUpperCase();
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new ApiError("invalid-argument", "Unsupported contentType.");
  }

  const language = assertBoundedString(data?.language || "my", "language", {
    min: 2,
    max: 10,
  }).toLowerCase();
  if (!ALLOWED_LANGUAGES.has(language)) {
    throw new ApiError("invalid-argument", "Unsupported language.");
  }

  const status = assertBoundedString(data?.status || "ONGOING", "status", {
    min: 1,
    max: 20,
  }).toUpperCase();
  if (!ALLOWED_SERIES_STATUSES.has(status)) {
    throw new ApiError("invalid-argument", "Unsupported series status.");
  }

  if (data?.genres !== undefined && data?.genres !== null && !Array.isArray(data.genres)) {
    throw new ApiError("invalid-argument", "genres must be an array.");
  }
  const rawGenres = Array.isArray(data?.genres) ? data.genres : [];
  if (rawGenres.length > 20) {
    throw new ApiError("invalid-argument", "At most 20 genres are supported.");
  }
  const genres = rawGenres
    .filter((g) => typeof g === "string")
    .map((g) => g.trim())
    .filter(Boolean)
    .slice(0, 20);
  for (const g of genres) {
    if (g.length > 50) {
      throw new ApiError("invalid-argument", "Each genre must be at most 50 characters.");
    }
  }

  const alternativeTitle = assertBoundedString(data?.alternativeTitle, "alternativeTitle", {
    max: 200,
  });
  const description = assertBoundedString(data?.description, "description", { max: 5000 });
  const translator = assertBoundedString(data?.translator, "translator", { max: 150 });
  const coverUrl = assertOptionalHttpUrl(data?.coverUrl, "coverUrl", { max: 500 });
  const thumbnailUrl = assertOptionalHttpUrl(data?.thumbnailUrl, "thumbnailUrl", {
    max: 500,
    defaultValue: coverUrl,
  });

  return {
    title,
    alternativeTitle,
    description,
    author,
    translator,
    coverUrl,
    thumbnailUrl,
    contentType,
    genres,
    language,
    status,
    visibility: data?.visibility === undefined ? true : Boolean(data.visibility),
    published: data?.published === undefined ? true : Boolean(data.published),
    isPremium: Boolean(data?.isPremium),
    defaultCoinCost: assertNonNegativeInt(data?.defaultCoinCost, "defaultCoinCost", 0),
  };
}

export function normalizeChapterPayload(data) {
  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterNumber = data?.chapterNumber;
  if (typeof chapterNumber !== "number" || !Number.isFinite(chapterNumber) || chapterNumber < 0) {
    throw new ApiError("invalid-argument", "chapterNumber must be >= 0.");
  }
  const title = assertBoundedString(data?.title, "title", { min: 1, max: 200 });
  const contentType = assertBoundedString(data?.contentType || "TEXT", "contentType", {
    min: 1,
    max: 20,
  }).toUpperCase();
  if (!ALLOWED_CHAPTER_TYPES.has(contentType)) {
    throw new ApiError("invalid-argument", "Unsupported chapter contentType.");
  }
  const textContent = assertBoundedString(data?.textContent, "textContent", { max: 200000 });

  if (data?.imageUrls !== undefined && data?.imageUrls !== null && !Array.isArray(data.imageUrls)) {
    throw new ApiError("invalid-argument", "imageUrls must be an array.");
  }
  const rawImageUrls = Array.isArray(data?.imageUrls) ? data.imageUrls : [];
  if (rawImageUrls.length > 300) {
    throw new ApiError("invalid-argument", "At most 300 pages are allowed per chapter.");
  }
  const imageUrls = [];
  for (const item of rawImageUrls) {
    if (typeof item !== "string") {
      throw new ApiError("invalid-argument", "Each page URL must be a string.");
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > 1000 || !/^https?:\/\/\S+$/i.test(trimmed)) {
      throw new ApiError("invalid-argument", "Each page URL must be a valid http:// or https:// URL.");
    }
    imageUrls.push(trimmed);
  }

  if (contentType === "TEXT" && textContent.length === 0) {
    throw new ApiError("invalid-argument", "textContent is required for TEXT chapters.");
  }
  if (contentType === "IMAGE" && imageUrls.length === 0) {
    throw new ApiError("invalid-argument", "At least one page URL is required for IMAGE chapters.");
  }

  const isPremium = Boolean(data?.isPremium);
  const coinCost = isPremium ? assertNonNegativeInt(data?.coinCost, "coinCost", 0) : 0;
  if (isPremium && coinCost <= 0) {
    throw new ApiError("invalid-argument", "Premium chapters must require at least 1 coin.");
  }

  return {
    contentId,
    chapterNumber,
    title,
    contentType,
    textContent: contentType === "TEXT" ? textContent : "",
    imageUrls: contentType === "IMAGE" ? imageUrls : [],
    published: data?.published === undefined ? true : Boolean(data.published),
    isPremium,
    coinCost,
  };
}

/**
 * POST /api/v1/admin/create-series
 */
export async function createSeriesHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const hasExplicitId =
    data?.contentId !== undefined && data?.contentId !== null && data?.contentId !== "";
  const contentId = hasExplicitId
    ? assertValidId(data.contentId, "contentId")
    : generateFirestoreAutoId(deps.cryptoImpl);
  const payload = normalizeSeriesPayload(data);

  const activeJobSnap = await firestoreClient.getDocument(`deletionJobs/content_${contentId}`);
  if (
    activeJobSnap.exists &&
    (activeJobSnap.data?.status === "IN_PROGRESS" ||
      activeJobSnap.data?.status === "FAILED_RETRYABLE")
  ) {
    throw new ApiError(
      "failed-precondition",
      "A deletion job is currently active for this contentId."
    );
  }

  try {
    await firestoreClient.setDocument(
      `content/${contentId}`,
      {
        ...payload,
        ratingAverage: 0,
        ratingCount: 0,
        publishedChapterCount: 0,
        createdAt: SERVER_TIMESTAMP,
        updatedAt: SERVER_TIMESTAMP,
      },
      { currentDocument: { exists: false } }
    );
  } catch (err) {
    if (err instanceof ApiError && err.code === "already-exists") {
      throw new ApiError("already-exists", "A series with this contentId already exists.");
    }
    throw err;
  }

  await writeAuditLog(firestoreClient, {
    action: "CREATE_SERIES",
    actorUid: actor.uid,
    targetId: contentId,
    metadata: { title: payload.title, contentType: payload.contentType },
  });

  return { created: true, contentId };
}

/**
 * POST /api/v1/admin/update-series
 */
export async function updateSeriesHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const contentId = assertValidId(data?.contentId, "contentId");
  const payload = normalizeSeriesPayload(data);

  const docPath = `content/${contentId}`;
  const snap = await firestoreClient.getDocument(docPath);
  if (!snap.exists) {
    throw new ApiError("not-found", "Series was not found.");
  }
  if (snap.data?.deleting === true) {
    throw new ApiError(
      "failed-precondition",
      "Series cannot be updated while cascade deletion is in progress."
    );
  }

  await firestoreClient.updateDocument(
    docPath,
    {
      ...payload,
      updatedAt: SERVER_TIMESTAMP,
    },
    { currentDocument: { exists: true } }
  );

  await writeAuditLog(firestoreClient, {
    action: "UPDATE_SERIES",
    actorUid: actor.uid,
    targetId: contentId,
    metadata: { title: payload.title },
  });

  return { updated: true, contentId };
}

async function queryDocNames({ firestoreClient, parentDocPath = "", collectionId, allDescendants = false, contentId, limit = 300 }) {
  const docs = await firestoreClient.runQuery({
    parentDocPath,
    structuredQuery: {
      select: { fields: [] },
      from: [{ collectionId, allDescendants }],
      where: {
        fieldFilter: {
          field: { fieldPath: "contentId" },
          op: "EQUAL",
          value: { stringValue: contentId },
        },
      },
      limit,
    },
  });
  return docs.map((d) => d.name);
}

async function querySubcollectionNames({ firestoreClient, parentDocPath, collectionId, limit = 300 }) {
  const docs = await firestoreClient.runQuery({
    parentDocPath,
    structuredQuery: {
      select: { fields: [] },
      from: [{ collectionId }],
      limit,
    },
  });
  return docs.map((d) => d.name);
}

/**
 * Shared cascade deletion routine preserving legacy deleteSeries / deleteContentCascade semantics.
 * Deletes child subcollections & content-specific references BEFORE removing content/{contentId},
 * so retries remain idempotent and resumable on transient failure without touching unrelated user data.
 */
export async function deleteSeriesCascade({
  actorUid,
  contentId,
  firestoreClient,
  auditAction = "DELETE_SERIES",
  maxRounds = 4,
}) {
  const contentPath = `content/${contentId}`;
  const contentSnap = await firestoreClient.getDocument(contentPath);
  if (!contentSnap.exists) {
    throw new ApiError("not-found", "Content was not found.");
  }

  let deletedRefsCount = 0;
  let remaining = false;
  const BATCH_LIMIT = 300;

  for (let round = 0; round < maxRounds; round++) {
    const [
      commentsNames,
      reviewsNames,
      libraryNames,
      historyNames,
      unlockedNames,
      chapterNames,
      bodyNames,
    ] = await Promise.all([
      queryDocNames({ firestoreClient, collectionId: "comments", contentId, limit: BATCH_LIMIT }),
      queryDocNames({ firestoreClient, collectionId: "reviews", contentId, limit: BATCH_LIMIT }),
      queryDocNames({
        firestoreClient,
        collectionId: "library",
        allDescendants: true,
        contentId,
        limit: BATCH_LIMIT,
      }),
      queryDocNames({
        firestoreClient,
        collectionId: "history",
        allDescendants: true,
        contentId,
        limit: BATCH_LIMIT,
      }),
      queryDocNames({
        firestoreClient,
        collectionId: "unlockedChapters",
        allDescendants: true,
        contentId,
        limit: BATCH_LIMIT,
      }),
      querySubcollectionNames({
        firestoreClient,
        parentDocPath: contentPath,
        collectionId: "chapters",
        limit: BATCH_LIMIT,
      }),
      querySubcollectionNames({
        firestoreClient,
        parentDocPath: contentPath,
        collectionId: "chapterBodies",
        limit: BATCH_LIMIT,
      }),
    ]);

    const allNames = [
      ...commentsNames,
      ...reviewsNames,
      ...libraryNames,
      ...historyNames,
      ...unlockedNames,
      ...bodyNames,
      ...chapterNames,
    ];

    if (allNames.length === 0) {
      remaining = false;
      break;
    }

    deletedRefsCount += await firestoreClient.batchDeleteDocumentNames(allNames);

    const anyHitLimit =
      commentsNames.length >= BATCH_LIMIT ||
      reviewsNames.length >= BATCH_LIMIT ||
      libraryNames.length >= BATCH_LIMIT ||
      historyNames.length >= BATCH_LIMIT ||
      unlockedNames.length >= BATCH_LIMIT ||
      chapterNames.length >= BATCH_LIMIT ||
      bodyNames.length >= BATCH_LIMIT;

    if (!anyHitLimit) {
      remaining = false;
      break;
    }
    remaining = true;
  }

  if (remaining) {
    throw new ApiError(
      "unavailable",
      "Partial cascade cleanup completed; retry delete to remove remaining child records."
    );
  }

  await firestoreClient.deleteDocument(contentPath);

  await writeAuditLog(firestoreClient, {
    action: auditAction,
    actorUid,
    targetId: contentId,
    metadata: { deletedRefsCount },
  });

  return { deleted: true, contentId, deletedRefsCount };
}

/**
 * POST /api/v1/admin/delete-series
 */
export async function deleteSeriesHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const contentId = assertValidId(data?.contentId, "contentId");
  const activeJobSnap = await firestoreClient.getDocument(`deletionJobs/content_${contentId}`);
  if (
    activeJobSnap.exists &&
    activeJobSnap.data?.status === "IN_PROGRESS" &&
    Number(activeJobSnap.data?.leaseExpiresAtMs || 0) > Date.now()
  ) {
    throw new ApiError(
      "already-exists",
      "A content deletion job is already running for this series.",
      409
    );
  }
  return deleteSeriesCascade({
    actorUid: actor.uid,
    contentId,
    firestoreClient,
    auditAction: "DELETE_SERIES",
  });
}

/**
 * POST /api/v1/admin/create-chapter
 */
export async function createChapterHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const payload = normalizeChapterPayload(data);
  const hasExplicitChapterId =
    data?.chapterId !== undefined && data?.chapterId !== null && data?.chapterId !== "";
  const chapterId = hasExplicitChapterId
    ? assertValidId(data.chapterId, "chapterId")
    : generateFirestoreAutoId(deps.cryptoImpl);

  const parentPath = `content/${payload.contentId}`;
  const chapterPath = `${parentPath}/chapters/${chapterId}`;
  const bodyPath = `${parentPath}/chapterBodies/${chapterId}`;

  await firestoreClient.runTransaction(async (tx) => {
    const [parentSnap, existingChapterSnap] = await tx.getAll([parentPath, chapterPath]);
    if (!parentSnap.exists) {
      throw new ApiError("not-found", "Parent series was not found.");
    }
    if (parentSnap.data?.deleting === true) {
      throw new ApiError(
        "failed-precondition",
        "Cannot create chapters while parent content deletion is in progress."
      );
    }
    if (existingChapterSnap.exists) {
      throw new ApiError("already-exists", "A chapter with this chapterId already exists.");
    }

    const storeProtectedBody = payload.isPremium && payload.coinCost > 0;
    tx.set(
      chapterPath,
      {
        contentId: payload.contentId,
        chapterNumber: payload.chapterNumber,
        title: payload.title,
        contentType: payload.contentType,
        textContent: storeProtectedBody ? "" : payload.textContent,
        imageUrls: storeProtectedBody ? [] : payload.imageUrls,
        published: payload.published,
        isPremium: payload.isPremium,
        coinCost: payload.coinCost,
        createdAt: SERVER_TIMESTAMP,
        updatedAt: SERVER_TIMESTAMP,
      },
      { currentDocument: { exists: false } }
    );

    if (storeProtectedBody) {
      tx.set(
        bodyPath,
        {
          contentId: payload.contentId,
          chapterId,
          textContent: payload.textContent,
          imageUrls: payload.imageUrls,
          updatedAt: SERVER_TIMESTAMP,
        },
        { currentDocument: { exists: false } }
      );
    }

    if (payload.published) {
      tx.update(parentPath, {
        publishedChapterCount: incrementValue(1),
        updatedAt: SERVER_TIMESTAMP,
      });
    } else {
      tx.update(parentPath, {
        updatedAt: SERVER_TIMESTAMP,
      });
    }
  });

  await writeAuditLog(firestoreClient, {
    action: "CREATE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterId,
    metadata: {
      contentId: payload.contentId,
      chapterNumber: payload.chapterNumber,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
    },
  });

  return { created: true, contentId: payload.contentId, chapterId };
}

/**
 * POST /api/v1/admin/update-chapter
 */
export async function updateChapterHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const chapterId = assertValidId(data?.chapterId, "chapterId");
  const payload = normalizeChapterPayload(data);

  const parentPath = `content/${payload.contentId}`;
  const chapterPath = `${parentPath}/chapters/${chapterId}`;
  const bodyPath = `${parentPath}/chapterBodies/${chapterId}`;

  await firestoreClient.runTransaction(async (tx) => {
    const [parentSnap, existingSnap] = await tx.getAll([parentPath, chapterPath]);
    if (!parentSnap.exists) {
      throw new ApiError("not-found", "Parent series was not found.");
    }
    if (parentSnap.data?.deleting === true) {
      throw new ApiError(
        "failed-precondition",
        "Cannot update chapters while parent content deletion is in progress."
      );
    }
    if (!existingSnap.exists) {
      throw new ApiError("not-found", "Chapter was not found.");
    }

    const wasPublished = existingSnap.data?.published === true;
    const currentPublishedCount = Number(parentSnap.data?.publishedChapterCount || 0);
    const storeProtectedBody = payload.isPremium && payload.coinCost > 0;

    tx.update(chapterPath, {
      chapterNumber: payload.chapterNumber,
      title: payload.title,
      contentType: payload.contentType,
      textContent: storeProtectedBody ? "" : payload.textContent,
      imageUrls: storeProtectedBody ? [] : payload.imageUrls,
      published: payload.published,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
      updatedAt: SERVER_TIMESTAMP,
    });

    if (storeProtectedBody) {
      tx.set(bodyPath, {
        contentId: payload.contentId,
        chapterId,
        textContent: payload.textContent,
        imageUrls: payload.imageUrls,
        updatedAt: SERVER_TIMESTAMP,
      });
    } else {
      tx.delete(bodyPath);
    }

    if (wasPublished !== payload.published) {
      if (payload.published) {
        tx.update(parentPath, {
          publishedChapterCount: incrementValue(1),
          updatedAt: SERVER_TIMESTAMP,
        });
      } else if (currentPublishedCount > 0) {
        tx.update(parentPath, {
          publishedChapterCount: incrementValue(-1),
          updatedAt: SERVER_TIMESTAMP,
        });
      } else {
        tx.update(parentPath, {
          publishedChapterCount: 0,
          updatedAt: SERVER_TIMESTAMP,
        });
      }
    } else {
      tx.update(parentPath, { updatedAt: SERVER_TIMESTAMP });
    }
  });

  await writeAuditLog(firestoreClient, {
    action: "UPDATE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterId,
    metadata: {
      contentId: payload.contentId,
      isPremium: payload.isPremium,
      coinCost: payload.coinCost,
    },
  });

  return { updated: true, contentId: payload.contentId, chapterId };
}

/**
 * POST /api/v1/admin/delete-chapter
 */
export async function deleteChapterHandler({ auth, data, identityClient, firestoreClient }) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const contentId = assertValidId(data?.contentId, "contentId");
  const chapterId = assertValidId(data?.chapterId, "chapterId");

  const parentPath = `content/${contentId}`;
  const chapterPath = `${parentPath}/chapters/${chapterId}`;
  const bodyPath = `${parentPath}/chapterBodies/${chapterId}`;

  await firestoreClient.runTransaction(async (tx) => {
    const [parentSnap, existingSnap] = await tx.getAll([parentPath, chapterPath]);
    if (!parentSnap.exists) {
      throw new ApiError("not-found", "Parent series was not found.");
    }
    if (parentSnap.data?.deleting === true) {
      throw new ApiError(
        "failed-precondition",
        "Cannot delete individual chapters while parent content cascade deletion is in progress."
      );
    }
    if (!existingSnap.exists) {
      throw new ApiError("not-found", "Chapter was not found.");
    }

    const wasPublished = existingSnap.data?.published === true;
    const currentPublishedCount = Number(parentSnap.data?.publishedChapterCount || 0);

    tx.delete(chapterPath);
    tx.delete(bodyPath);

    if (wasPublished) {
      if (currentPublishedCount > 0) {
        tx.update(parentPath, {
          publishedChapterCount: incrementValue(-1),
          updatedAt: SERVER_TIMESTAMP,
        });
      } else {
        tx.update(parentPath, {
          publishedChapterCount: 0,
          updatedAt: SERVER_TIMESTAMP,
        });
      }
    } else {
      tx.update(parentPath, {
        updatedAt: SERVER_TIMESTAMP,
      });
    }
  });

  await writeAuditLog(firestoreClient, {
    action: "DELETE_CHAPTER",
    actorUid: actor.uid,
    targetId: chapterId,
    metadata: { contentId },
  });

  return { deleted: true, contentId, chapterId };
}
