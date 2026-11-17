import { ApiError } from "../errors.mjs";
import { SERVER_TIMESTAMP, generateFirestoreAutoId } from "../clients/firestore-rest.mjs";
import { requireVerifiedAdmin } from "../middleware/require-admin.mjs";
import { assertValidId, writeAuditLog } from "./shared.mjs";

const DEFAULT_CHUNK_SIZE = 200;
const MAX_CHUNK_SIZE = 300;
const DEFAULT_MAX_DOCUMENTS = 1000;
const MAX_DOCUMENTS_PER_CALL = 2000;
const LEASE_DURATION_MS = 30_000;

const ALLOWED_CASCADE_REQUEST_FIELDS = new Set([
  "contentId",
  "jobId",
  "cursor",
  "chunkSize",
  "maxDocuments",
]);

export const CASCADE_STAGES = Object.freeze([
  { key: "comments", collectionId: "comments", allDescendants: false, subcollectionOfContent: false },
  { key: "reviews", collectionId: "reviews", allDescendants: false, subcollectionOfContent: false },
  { key: "library", collectionId: "library", allDescendants: true, subcollectionOfContent: false },
  { key: "history", collectionId: "history", allDescendants: true, subcollectionOfContent: false },
  {
    key: "unlockedChapters",
    collectionId: "unlockedChapters",
    allDescendants: true,
    subcollectionOfContent: false,
  },
  {
    key: "chapterBodies",
    collectionId: "chapterBodies",
    allDescendants: false,
    subcollectionOfContent: true,
  },
  { key: "chapters", collectionId: "chapters", allDescendants: false, subcollectionOfContent: true },
]);

const STAGE_KEYS = new Set(CASCADE_STAGES.map((s) => s.key));

function createEmptyDeletedCounts() {
  return {
    comments: 0,
    reviews: 0,
    library: 0,
    history: 0,
    unlockedChapters: 0,
    chapterBodies: 0,
    chapters: 0,
    parent: 0,
  };
}

function normalizeDeletedCounts(raw) {
  const base = createEmptyDeletedCounts();
  if (!raw || typeof raw !== "object") return base;
  for (const key of Object.keys(base)) {
    const val = Number(raw[key] || 0);
    base[key] = Number.isSafeInteger(val) && val >= 0 ? val : 0;
  }
  return base;
}

function encodeCursor(stage, lastDocName = "") {
  const payload = JSON.stringify({ s: stage, d: lastDocName || "" });
  const bytes = new TextEncoder().encode(payload);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `v1.${btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}`;
}

function decodeCursor(token) {
  if (typeof token !== "string" || !token.startsWith("v1.") || token.length > 1024) {
    throw new ApiError("invalid-argument", "Invalid deletion cursor format.");
  }
  const b64url = token.slice(3);
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) {
    throw new ApiError("invalid-argument", "Invalid deletion cursor characters.");
  }
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  let parsed;
  try {
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError("invalid-argument", "Malformed deletion cursor payload.");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.s !== "string" ||
    typeof parsed.d !== "string" ||
    (!STAGE_KEYS.has(parsed.s) && parsed.s !== "verify" && parsed.s !== "parent")
  ) {
    throw new ApiError("invalid-argument", "Invalid deletion cursor stage.");
  }
  return { stage: parsed.s, lastDocName: parsed.d };
}

const SAFE_DOC_SEG = "(?!\\.\\.?$)[A-Za-z0-9_.~:-]+";

function validateDocNameInContentScope(docName, stageKey, contentId) {
  if (typeof docName !== "string") return false;
  const parts = docName.split("/documents/");
  if (parts.length !== 2) return false;
  const rel = parts[1];
  switch (stageKey) {
    case "comments":
      return new RegExp(`^comments/${SAFE_DOC_SEG}$`).test(rel);
    case "reviews":
      return new RegExp(`^reviews/${SAFE_DOC_SEG}$`).test(rel);
    case "library":
      return new RegExp(`^users/${SAFE_DOC_SEG}/library/${SAFE_DOC_SEG}$`).test(rel);
    case "history":
      return new RegExp(`^users/${SAFE_DOC_SEG}/history/${SAFE_DOC_SEG}$`).test(rel);
    case "unlockedChapters":
      return new RegExp(`^users/${SAFE_DOC_SEG}/unlockedChapters/${SAFE_DOC_SEG}$`).test(rel);
    case "chapterBodies":
      return (
        rel.startsWith(`content/${contentId}/chapterBodies/`) &&
        new RegExp(`^content/${SAFE_DOC_SEG}/chapterBodies/${SAFE_DOC_SEG}$`).test(rel)
      );
    case "chapters":
      return (
        rel.startsWith(`content/${contentId}/chapters/`) &&
        new RegExp(`^content/${SAFE_DOC_SEG}/chapters/${SAFE_DOC_SEG}$`).test(rel)
      );
    default:
      return false;
  }
}

function parseCascadeRequest(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError("invalid-argument", "Request body must be a JSON object.");
  }
  for (const key of Object.keys(data)) {
    if (!ALLOWED_CASCADE_REQUEST_FIELDS.has(key)) {
      throw new ApiError(
        "invalid-argument",
        `Unsupported or disallowed field '${key}' in deleteContentCascade request.`
      );
    }
  }

  const contentId = assertValidId(data.contentId, "contentId");
  const expectedJobId = `del_content_${contentId}`;

  if (data.jobId !== undefined && data.jobId !== null && data.jobId !== "") {
    const providedJobId = assertValidId(data.jobId, "jobId");
    if (providedJobId !== expectedJobId) {
      throw new ApiError(
        "invalid-argument",
        "Provided jobId does not match the target content deletion job."
      );
    }
  }

  let providedCursor = null;
  if (data.cursor !== undefined && data.cursor !== null && data.cursor !== "") {
    decodeCursor(data.cursor);
    providedCursor = data.cursor;
  }

  let chunkSize = DEFAULT_CHUNK_SIZE;
  if (data.chunkSize !== undefined && data.chunkSize !== null) {
    if (
      typeof data.chunkSize !== "number" ||
      !Number.isSafeInteger(data.chunkSize) ||
      data.chunkSize < 1 ||
      data.chunkSize > MAX_CHUNK_SIZE
    ) {
      throw new ApiError(
        "invalid-argument",
        `chunkSize must be an integer between 1 and ${MAX_CHUNK_SIZE}.`
      );
    }
    chunkSize = data.chunkSize;
  }

  let maxDocuments = DEFAULT_MAX_DOCUMENTS;
  if (data.maxDocuments !== undefined && data.maxDocuments !== null) {
    if (
      typeof data.maxDocuments !== "number" ||
      !Number.isSafeInteger(data.maxDocuments) ||
      data.maxDocuments < 1 ||
      data.maxDocuments > MAX_DOCUMENTS_PER_CALL
    ) {
      throw new ApiError(
        "invalid-argument",
        `maxDocuments must be an integer between 1 and ${MAX_DOCUMENTS_PER_CALL}.`
      );
    }
    maxDocuments = data.maxDocuments;
  }

  return { contentId, expectedJobId, providedCursor, chunkSize, maxDocuments };
}

async function queryStageChunk({
  firestoreClient,
  stageSpec,
  contentId,
  limit,
  startAfterDocName = "",
}) {
  const parentDocPath = stageSpec.subcollectionOfContent ? `content/${contentId}` : "";
  const structuredQuery = {
    select: { fields: [] },
    from: [{ collectionId: stageSpec.collectionId, allDescendants: stageSpec.allDescendants }],
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    limit,
  };
  if (!stageSpec.subcollectionOfContent) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: "contentId" },
        op: "EQUAL",
        value: { stringValue: contentId },
      },
    };
  }
  if (startAfterDocName) {
    structuredQuery.startAt = {
      values: [{ referenceValue: startAfterDocName }],
      before: false,
    };
  }

  const docs = await firestoreClient.runQuery({ parentDocPath, structuredQuery });
  const names = [];
  for (const doc of docs) {
    if (!validateDocNameInContentScope(doc.name, stageSpec.key, contentId)) {
      throw new ApiError(
        "failed-precondition",
        `Query returned out-of-scope document during ${stageSpec.key} cleanup.`
      );
    }
    names.push(doc.name);
  }
  return names;
}

/**
 * POST /api/v1/admin/delete-content-cascade
 * Bounded, cursor-paginated, lease-locked, resumable & idempotent cascade deletion.
 * Deletes dependent comments, reviews, user library/history/unlockedChapters,
 * nested chapterBodies & chapters, verifies zero orphans remain, then removes
 * parent content/{contentId} and marks the job COMPLETED.
 */
export async function deleteContentCascadeHandler({
  auth,
  data,
  identityClient,
  firestoreClient,
  deps = {},
}) {
  const actor = await requireVerifiedAdmin({ auth, identityClient, firestoreClient });
  const { contentId, expectedJobId, providedCursor, chunkSize, maxDocuments } =
    parseCascadeRequest(data);

  const nowMs = typeof deps.nowMs === "number" ? deps.nowMs : Date.now();
  const contentPath = `content/${contentId}`;
  const jobPath = `deletionJobs/content_${contentId}`;
  const leaseToken = generateFirestoreAutoId(deps.cryptoImpl);

  const acquisition = await firestoreClient.runTransaction(
    async (tx) => {
      const [contentSnap, jobSnap] = await tx.getAll([contentPath, jobPath]);

      if (jobSnap.exists && jobSnap.data?.status === "COMPLETED") {
        if (providedCursor) {
          throw new ApiError(
            "invalid-argument",
            "Invalid or stale deletion cursor for an already completed job."
          );
        }
        return { mode: "ALREADY_COMPLETED", job: jobSnap.data };
      }

      if (!jobSnap.exists && !contentSnap.exists) {
        throw new ApiError("not-found", "Content was not found.");
      }

      if (!jobSnap.exists && providedCursor) {
        throw new ApiError("invalid-argument", "Invalid or unknown deletion cursor.");
      }

      const prevJob = jobSnap.exists ? jobSnap.data || {} : null;
      if (prevJob && prevJob.status === "IN_PROGRESS") {
        const leaseExpiresAtMs = Number(prevJob.leaseExpiresAtMs || 0);
        if (leaseExpiresAtMs > nowMs) {
          throw new ApiError(
            "already-exists",
            "A deletion job is already in progress for this content. Retry once the current batch completes.",
            409
          );
        }
      }

      if (providedCursor) {
        if (!prevJob?.cursor || providedCursor !== prevJob.cursor) {
          throw new ApiError(
            "invalid-argument",
            "Deletion cursor does not match the current server checkpoint."
          );
        }
      }

      const initialStage =
        prevJob && (STAGE_KEYS.has(prevJob.stage) || prevJob.stage === "verify" || prevJob.stage === "parent")
          ? prevJob.stage
          : CASCADE_STAGES[0].key;
      const initialCursor = prevJob?.cursor || encodeCursor(initialStage, "");
      const decoded = decodeCursor(initialCursor);
      const deletedCounts = normalizeDeletedCounts(prevJob?.deletedCounts);
      const totalDeletedCount = Number(prevJob?.totalDeletedCount || 0);
      const chunkCount = Number(prevJob?.chunkCount || 0);

      if (contentSnap.exists) {
        tx.update(contentPath, {
          deleting: true,
          published: false,
          visibility: false,
          deletionJobId: expectedJobId,
          updatedAt: SERVER_TIMESTAMP,
        });
      }

      if (!jobSnap.exists) {
        tx.set(
          jobPath,
          {
            jobId: expectedJobId,
            contentId,
            status: "IN_PROGRESS",
            stage: initialStage,
            cursor: initialCursor,
            deletedCounts,
            totalDeletedCount: 0,
            chunkCount: 0,
            lastError: "",
            leaseOwnerToken: leaseToken,
            leaseExpiresAtMs: nowMs + LEASE_DURATION_MS,
            initiatedBy: actor.uid,
            updatedBy: actor.uid,
            createdAt: SERVER_TIMESTAMP,
            updatedAt: SERVER_TIMESTAMP,
          },
          { currentDocument: { exists: false } }
        );
      } else {
        tx.update(jobPath, {
          status: "IN_PROGRESS",
          stage: decoded.stage,
          cursor: initialCursor,
          lastError: "",
          leaseOwnerToken: leaseToken,
          leaseExpiresAtMs: nowMs + LEASE_DURATION_MS,
          updatedBy: actor.uid,
          updatedAt: SERVER_TIMESTAMP,
        });
      }

      return {
        mode: jobSnap.exists ? "RESUMED" : "CREATED",
        stage: decoded.stage,
        lastDocName: decoded.lastDocName,
        cursor: initialCursor,
        deletedCounts,
        totalDeletedCount,
        chunkCount,
      };
    },
    { maxAttempts: 5 }
  );

  if (acquisition.mode === "ALREADY_COMPLETED") {
    const counts = normalizeDeletedCounts(acquisition.job.deletedCounts);
    return {
      deleted: true,
      completed: true,
      alreadyCompleted: true,
      status: "COMPLETED",
      contentId,
      jobId: acquisition.job.jobId || expectedJobId,
      stage: "completed",
      cursor: null,
      hasMore: false,
      deletedCounts: counts,
      totalDeletedCount: Number(acquisition.job.totalDeletedCount || 0),
    };
  }

  if (acquisition.mode === "CREATED") {
    await writeAuditLog(firestoreClient, {
      action: "DELETE_CONTENT_CASCADE_STARTED",
      actorUid: actor.uid,
      targetId: contentId,
      metadata: {
        jobId: expectedJobId,
        status: "IN_PROGRESS",
      },
    });
  }

  let currentStage = acquisition.stage;
  let currentLastDocName = acquisition.lastDocName;
  let currentCursor = acquisition.cursor;
  const deletedCounts = { ...acquisition.deletedCounts };
  let totalDeletedCount = acquisition.totalDeletedCount;
  let chunkCount = acquisition.chunkCount;
  let processedThisCall = 0;

  async function saveCheckpoint({
    nextStage,
    nextLastDocName = "",
    status = "IN_PROGRESS",
    lastError = "",
    clearLease = false,
  }) {
    const nextCursor = nextStage === "completed" ? null : encodeCursor(nextStage, nextLastDocName);
    await firestoreClient.updateDocument(jobPath, {
      status,
      stage: nextStage,
      cursor: nextCursor,
      deletedCounts,
      totalDeletedCount,
      chunkCount,
      lastError,
      leaseOwnerToken: clearLease ? "" : leaseToken,
      leaseExpiresAtMs: clearLease ? 0 : (typeof deps.nowMs === "number" ? deps.nowMs : Date.now()) + LEASE_DURATION_MS,
      updatedBy: actor.uid,
      updatedAt: SERVER_TIMESTAMP,
      ...(status === "COMPLETED" ? { completedAt: SERVER_TIMESTAMP } : {}),
    });
    currentStage = nextStage;
    currentLastDocName = nextLastDocName;
    currentCursor = nextCursor;
  }

  try {
    // Phase 1: Bounded cursor-paginated child & reference cleanup
    let stageIdx = CASCADE_STAGES.findIndex((s) => s.key === currentStage);
    if (stageIdx >= 0) {
      while (stageIdx < CASCADE_STAGES.length && processedThisCall < maxDocuments) {
        const stageSpec = CASCADE_STAGES[stageIdx];
        const takeLimit = Math.min(chunkSize, maxDocuments - processedThisCall);

        const names = await queryStageChunk({
          firestoreClient,
          stageSpec,
          contentId,
          limit: takeLimit,
          startAfterDocName: currentLastDocName,
        });

        if (names.length === 0) {
          stageIdx += 1;
          const nextStage =
            stageIdx < CASCADE_STAGES.length ? CASCADE_STAGES[stageIdx].key : "verify";
          await saveCheckpoint({ nextStage, nextLastDocName: "" });
          continue;
        }

        const deletedNow = await firestoreClient.batchDeleteDocumentNames(names);
        deletedCounts[stageSpec.key] += deletedNow;
        totalDeletedCount += deletedNow;
        chunkCount += 1;
        processedThisCall += deletedNow;

        if (names.length < takeLimit) {
          stageIdx += 1;
          const nextStage =
            stageIdx < CASCADE_STAGES.length ? CASCADE_STAGES[stageIdx].key : "verify";
          await saveCheckpoint({ nextStage, nextLastDocName: "" });
        } else {
          // Hit chunk/budget limit; persist cursor at last successfully deleted doc
          await saveCheckpoint({
            nextStage: stageSpec.key,
            nextLastDocName: names[names.length - 1],
          });
        }
      }
    }

    // If budget was exhausted before reaching verify/parent, pause safely as IN_PROGRESS
    if (currentStage !== "verify" && currentStage !== "parent") {
      await saveCheckpoint({
        nextStage: currentStage,
        nextLastDocName: currentLastDocName,
        status: "IN_PROGRESS",
        clearLease: true,
      });
      return {
        deleted: false,
        completed: false,
        status: "IN_PROGRESS",
        contentId,
        jobId: expectedJobId,
        stage: currentStage,
        cursor: currentCursor,
        hasMore: true,
        deletedCounts,
        totalDeletedCount,
      };
    }

    // Phase 2: Full orphan verification pass BEFORE deleting parent content/{contentId}
    if (currentStage === "verify") {
      for (const stageSpec of CASCADE_STAGES) {
        const leftovers = await queryStageChunk({
          firestoreClient,
          stageSpec,
          contentId,
          limit: chunkSize,
          startAfterDocName: "",
        });
        if (leftovers.length > 0) {
          if (processedThisCall >= maxDocuments) {
            await saveCheckpoint({
              nextStage: stageSpec.key,
              nextLastDocName: "",
              status: "IN_PROGRESS",
              clearLease: true,
            });
            return {
              deleted: false,
              completed: false,
              status: "IN_PROGRESS",
              contentId,
              jobId: expectedJobId,
              stage: stageSpec.key,
              cursor: currentCursor,
              hasMore: true,
              deletedCounts,
              totalDeletedCount,
            };
          }
          const deletedNow = await firestoreClient.batchDeleteDocumentNames(leftovers);
          deletedCounts[stageSpec.key] += deletedNow;
          totalDeletedCount += deletedNow;
          chunkCount += 1;
          processedThisCall += deletedNow;

          // Rewind back to this stage until completely clean
          await saveCheckpoint({
            nextStage: stageSpec.key,
            nextLastDocName: "",
            status: "IN_PROGRESS",
            clearLease: true,
          });
          return {
            deleted: false,
            completed: false,
            status: "IN_PROGRESS",
            contentId,
            jobId: expectedJobId,
            stage: stageSpec.key,
            cursor: currentCursor,
            hasMore: true,
            deletedCounts,
            totalDeletedCount,
          };
        }
      }

      await saveCheckpoint({ nextStage: "parent", nextLastDocName: "" });
    }

    // Phase 3: Delete parent content/{contentId} ONLY after all dependent records are verified gone
    if (currentStage === "parent") {
      const parentDeleted = await firestoreClient.runTransaction(
        async (tx) => {
          const snap = await tx.get(contentPath);
          if (!snap.exists) return 0;
          tx.delete(contentPath, { currentDocument: { exists: true } });
          return 1;
        },
        { maxAttempts: 5 }
      );
      deletedCounts.parent += parentDeleted;
      totalDeletedCount += parentDeleted;
      await saveCheckpoint({
        nextStage: "completed",
        nextLastDocName: "",
        status: "COMPLETED",
        clearLease: true,
      });
    }

    await writeAuditLog(firestoreClient, {
      action: "DELETE_CONTENT_CASCADE_COMPLETED",
      actorUid: actor.uid,
      targetId: contentId,
      metadata: {
        jobId: expectedJobId,
        status: "COMPLETED",
        deletedCounts,
        totalDeletedCount,
        chunkCount,
      },
    });

    return {
      deleted: true,
      completed: true,
      alreadyCompleted: false,
      status: "COMPLETED",
      contentId,
      jobId: expectedJobId,
      stage: "completed",
      cursor: null,
      hasMore: false,
      deletedCounts,
      totalDeletedCount,
    };
  } catch (err) {
    const safeErrMsg = String(err?.message || "Cascade deletion interrupted.").slice(0, 300);
    await saveCheckpoint({
      nextStage: currentStage,
      nextLastDocName: currentLastDocName,
      status: "FAILED_RETRYABLE",
      lastError: safeErrMsg,
      clearLease: true,
    }).catch(() => {});

    throw new ApiError(
      err instanceof ApiError && err.code === "failed-precondition"
        ? "failed-precondition"
        : "unavailable",
      `Content deletion paused safely (${safeErrMsg}). Retry to resume from last checkpoint.`,
      err instanceof ApiError && err.code === "failed-precondition" ? 412 : 503,
      {
        deleted: false,
        completed: false,
        status: "FAILED_RETRYABLE",
        retryable: true,
        contentId,
        jobId: expectedJobId,
        stage: currentStage,
        cursor: currentCursor,
        deletedCounts,
        totalDeletedCount,
      }
    );
  }
}
