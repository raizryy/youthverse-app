import { ApiError } from "../errors.mjs";
import { getGoogleAccessToken } from "../crypto/service-account.mjs";

export const SERVER_TIMESTAMP = Object.freeze({ __yvSentinel: "SERVER_TIMESTAMP" });

export function incrementValue(delta) {
  if (typeof delta !== "number" || !Number.isFinite(delta)) {
    throw new Error("Increment delta must be a finite number.");
  }
  return Object.freeze({ __yvSentinel: "INCREMENT", delta });
}

export function isServerTimestamp(val) {
  return Boolean(val && typeof val === "object" && val.__yvSentinel === "SERVER_TIMESTAMP");
}

export function isIncrement(val) {
  return Boolean(val && typeof val === "object" && val.__yvSentinel === "INCREMENT");
}

export function encodeFirestoreValue(val) {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === "boolean") {
    return { booleanValue: val };
  }
  if (typeof val === "number") {
    if (Number.isSafeInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === "string") {
    return { stringValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined && !isServerTimestamp(v) && !isIncrement(v)) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  throw new Error(`Unsupported Firestore value type: ${typeof val}`);
}

export function decodeFirestoreValue(fv) {
  if (!fv || typeof fv !== "object") return null;
  if ("nullValue" in fv) return null;
  if ("booleanValue" in fv) return Boolean(fv.booleanValue);
  if ("integerValue" in fv) return Number(fv.integerValue);
  if ("doubleValue" in fv) return Number(fv.doubleValue);
  if ("stringValue" in fv) return String(fv.stringValue);
  if ("timestampValue" in fv) return new Date(fv.timestampValue);
  if ("referenceValue" in fv) return String(fv.referenceValue);
  if ("arrayValue" in fv) {
    const values = Array.isArray(fv.arrayValue?.values) ? fv.arrayValue.values : [];
    return values.map((v) => decodeFirestoreValue(v));
  }
  if ("mapValue" in fv) {
    return decodeFirestoreFields(fv.mapValue?.fields || {});
  }
  return null;
}

export function decodeFirestoreFields(fields = {}) {
  const result = {};
  for (const [key, val] of Object.entries(fields)) {
    result[key] = decodeFirestoreValue(val);
  }
  return result;
}

export function splitDataAndTransforms(payload, prefix = "") {
  const fields = {};
  const fieldTransforms = [];

  for (const [key, val] of Object.entries(payload || {})) {
    if (val === undefined) continue;
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    if (isServerTimestamp(val)) {
      fieldTransforms.push({ fieldPath, setToServerValue: "REQUEST_TIME" });
    } else if (isIncrement(val)) {
      fieldTransforms.push({
        fieldPath,
        increment: Number.isSafeInteger(val.delta)
          ? { integerValue: String(val.delta) }
          : { doubleValue: val.delta },
      });
    } else if (
      val !== null &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      !(val instanceof Date)
    ) {
      const nested = splitDataAndTransforms(val, fieldPath);
      fields[key] = { mapValue: { fields: nested.fields } };
      fieldTransforms.push(...nested.fieldTransforms);
    } else {
      fields[key] = encodeFirestoreValue(val);
    }
  }

  return { fields, fieldTransforms };
}

export function extractDocId(resourceName) {
  const parts = String(resourceName || "").split("/");
  return parts[parts.length - 1] || "";
}

const AUTO_ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function generateFirestoreAutoId(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(20);
  cryptoImpl.getRandomValues(bytes);
  let id = "";
  for (let i = 0; i < bytes.length; i++) {
    id += AUTO_ID_ALPHABET[bytes[i] % AUTO_ID_ALPHABET.length];
  }
  return id;
}

export class FirestoreRestClient {
  constructor(config, { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto } = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.cryptoImpl = cryptoImpl;
  }

  get apiRoot() {
    if (this.config.firestoreEmulatorHost) {
      return `http://${this.config.firestoreEmulatorHost}/v1`;
    }
    return "https://firestore.googleapis.com/v1";
  }

  get databasePath() {
    return `projects/${this.config.projectId}/databases/${this.config.firestoreDatabaseId}`;
  }

  get documentsBaseUrl() {
    return `${this.apiRoot}/${this.databasePath}/documents`;
  }

  docName(docPath) {
    const clean = String(docPath).replace(/^\/+/, "");
    return `${this.databasePath}/documents/${clean}`;
  }

  async headers() {
    const token = this.config.firestoreEmulatorHost
      ? "owner"
      : await getGoogleAccessToken(this.config, {
          fetchImpl: this.fetchImpl,
          cryptoImpl: this.cryptoImpl,
        });
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }

  async getDocument(docPath, { transaction = null } = {}) {
    const clean = String(docPath).replace(/^\/+/, "");
    if (transaction) {
      const results = await this.batchGetDocuments([clean], { transaction });
      return results[0];
    }
    const url = `${this.documentsBaseUrl}/${clean}`;
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: await this.headers(),
    });
    if (response.status === 404) {
      return { exists: false, id: extractDocId(clean), path: clean, data: null, updateTime: null };
    }
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ApiError("internal", json?.error?.message || `Firestore get failed (${response.status}).`);
    }
    return {
      exists: true,
      id: extractDocId(json.name),
      path: clean,
      name: json.name,
      updateTime: json.updateTime || null,
      data: decodeFirestoreFields(json.fields || {}),
    };
  }

  async batchGetDocuments(docPaths, { transaction = null } = {}) {
    if (!Array.isArray(docPaths) || docPaths.length === 0) {
      return [];
    }
    const cleanPaths = docPaths.map((p) => String(p).replace(/^\/+/, ""));
    const documents = cleanPaths.map((p) => this.docName(p));
    const url = `${this.documentsBaseUrl}:batchGet`;
    const body = { documents };
    if (transaction) {
      body.transaction = transaction;
    }

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => []);
    if (!response.ok) {
      const msg = Array.isArray(json) ? "" : json?.error?.message;
      throw new ApiError("internal", msg || `Firestore batchGet failed (${response.status}).`);
    }

    const byName = new Map();
    for (const entry of Array.isArray(json) ? json : []) {
      if (entry?.found?.name) {
        byName.set(entry.found.name, {
          exists: true,
          id: extractDocId(entry.found.name),
          name: entry.found.name,
          updateTime: entry.found.updateTime || null,
          data: decodeFirestoreFields(entry.found.fields || {}),
        });
      } else if (entry?.missing) {
        byName.set(entry.missing, {
          exists: false,
          id: extractDocId(entry.missing),
          name: entry.missing,
          updateTime: null,
          data: null,
        });
      }
    }

    return cleanPaths.map((clean, idx) => {
      const fullName = documents[idx];
      const hit = byName.get(fullName);
      if (hit) {
        return { ...hit, path: clean };
      }
      return { exists: false, id: extractDocId(clean), path: clean, updateTime: null, data: null };
    });
  }

  async runQuery({ structuredQuery, parentDocPath = "", transaction = null }) {
    const parentUrl = parentDocPath
      ? `${this.documentsBaseUrl}/${String(parentDocPath).replace(/^\/+/, "")}:runQuery`
      : `${this.documentsBaseUrl}:runQuery`;
    const body = { structuredQuery };
    if (transaction) body.transaction = transaction;

    const response = await this.fetchImpl(parentUrl, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => []);
    if (!response.ok) {
      throw new ApiError("internal", json?.error?.message || `Firestore query failed (${response.status}).`);
    }
    if (!Array.isArray(json)) return [];
    const docs = [];
    for (const row of json) {
      if (row && row.document) {
        docs.push({
          name: row.document.name,
          id: extractDocId(row.document.name),
          updateTime: row.document.updateTime || null,
          data: decodeFirestoreFields(row.document.fields || {}),
        });
      }
    }
    return docs;
  }

  buildSetWrite(docPath, data, { currentDocument = undefined } = {}) {
    const name = this.docName(docPath);
    const { fields, fieldTransforms } = splitDataAndTransforms(data);
    const write = {
      update: { name, fields },
    };
    if (currentDocument) write.currentDocument = currentDocument;
    if (fieldTransforms.length > 0) write.updateTransforms = fieldTransforms;
    return write;
  }

  buildUpdateWrite(docPath, data, { currentDocument = { exists: true } } = {}) {
    const name = this.docName(docPath);
    const { fields, fieldTransforms } = splitDataAndTransforms(data);
    const fieldPaths = Object.keys(fields);
    const write = {
      update: { name, fields },
      updateMask: { fieldPaths },
    };
    if (currentDocument) write.currentDocument = currentDocument;
    if (fieldTransforms.length > 0) write.updateTransforms = fieldTransforms;
    return write;
  }

  buildDeleteWrite(docPath, { currentDocument = undefined } = {}) {
    const write = { delete: this.docName(docPath) };
    if (currentDocument) write.currentDocument = currentDocument;
    return write;
  }

  async beginTransaction({ readOnly = false } = {}) {
    const url = `${this.documentsBaseUrl}:beginTransaction`;
    const options = readOnly ? { readOnly: {} } : { readWrite: {} };
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify({ options }),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.transaction) {
      throw new ApiError(
        "internal",
        json?.error?.message || `Firestore beginTransaction failed (${response.status}).`
      );
    }
    return json.transaction;
  }

  async commit({ writes = [], transaction = null } = {}) {
    const url = `${this.documentsBaseUrl}:commit`;
    const body = { writes };
    if (transaction) body.transaction = transaction;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const msg = String(json?.error?.message || "");
      const status = json?.error?.status || "";
      if (status === "NOT_FOUND" || response.status === 404) {
        throw new ApiError("not-found", msg || "Target document was not found.");
      }
      if (status === "ALREADY_EXISTS") {
        throw new ApiError("already-exists", msg || "Document already exists.");
      }
      if (status === "ABORTED" || response.status === 409) {
        const err = new ApiError("failed-precondition", msg || "Transaction contention detected.", 409);
        err.isAborted = true;
        throw err;
      }
      if (status === "FAILED_PRECONDITION" || response.status === 400) {
        const err = new ApiError("failed-precondition", msg || "Document precondition failed.", 412);
        err.isPreconditionFailed = true;
        throw err;
      }
      throw new ApiError("internal", msg || `Firestore commit failed (${response.status}).`);
    }
    return json;
  }

  async rollbackTransaction(transaction) {
    if (!transaction) return;
    const url = `${this.documentsBaseUrl}:rollback`;
    await this.fetchImpl(url, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify({ transaction }),
    }).catch(() => {});
  }

  async setDocument(docPath, data, { currentDocument = undefined } = {}) {
    return this.commit({
      writes: [this.buildSetWrite(docPath, data, { currentDocument })],
    });
  }

  async updateDocument(docPath, data, { currentDocument = { exists: true } } = {}) {
    return this.commit({
      writes: [this.buildUpdateWrite(docPath, data, { currentDocument })],
    });
  }

  async deleteDocument(docPath, { currentDocument = undefined } = {}) {
    return this.commit({
      writes: [this.buildDeleteWrite(docPath, { currentDocument })],
    });
  }

  async batchDeleteDocumentNames(docNames = []) {
    if (!Array.isArray(docNames) || docNames.length === 0) {
      return 0;
    }
    let deletedCount = 0;
    for (let i = 0; i < docNames.length; i += 400) {
      const chunk = docNames.slice(i, i + 400);
      await this.commit({
        writes: chunk.map((name) => ({ delete: name })),
      });
      deletedCount += chunk.length;
    }
    return deletedCount;
  }

  async addDocument(collectionPath, data) {
    const cleanCollection = String(collectionPath).replace(/^\/+|\/+$/g, "");
    const id = generateFirestoreAutoId(this.cryptoImpl);
    const docPath = `${cleanCollection}/${id}`;
    await this.commit({
      writes: [this.buildSetWrite(docPath, data, { currentDocument: { exists: false } })],
    });
    return { id, path: docPath };
  }

  async runTransaction(fn, { maxAttempts = 3 } = {}) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const txId = await this.beginTransaction();
      const writes = [];
      const tx = {
        id: txId,
        get: (docPath) => this.getDocument(docPath, { transaction: txId }),
        getAll: (docPaths) => this.batchGetDocuments(docPaths, { transaction: txId }),
        set: (docPath, data, opts) => writes.push(this.buildSetWrite(docPath, data, opts)),
        update: (docPath, data, opts) => writes.push(this.buildUpdateWrite(docPath, data, opts)),
        delete: (docPath, opts) => writes.push(this.buildDeleteWrite(docPath, opts)),
      };
      try {
        const result = await fn(tx);
        await this.commit({ writes, transaction: txId });
        return result;
      } catch (err) {
        await this.rollbackTransaction(txId);
        if (err?.isAborted && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }
    throw new ApiError("failed-precondition", "Transaction failed after maximum retries.");
  }
}
