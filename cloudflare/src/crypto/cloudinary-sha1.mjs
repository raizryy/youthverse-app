import { bytesToHex, utf8ToBytes } from "./base64url.mjs";

export const ALLOWED_FOLDERS = new Set(["youthverse/covers", "youthverse/chapters"]);
export const PAYMENT_RECEIPT_FOLDER = "youthverse/payments";
const PUBLIC_ID_REGEX = /^[A-Za-z0-9_-]{8,80}$/;

async function sha1Hex(input, cryptoImpl = globalThis.crypto) {
  const digest = await cryptoImpl.subtle.digest("SHA-1", utf8ToBytes(input));
  return bytesToHex(digest);
}

export async function createCloudinarySignature(
  { folder, publicId, timestamp, apiSecret },
  cryptoImpl = globalThis.crypto
) {
  if (!ALLOWED_FOLDERS.has(folder)) {
    throw new Error("Unsupported upload folder");
  }
  if (!PUBLIC_ID_REGEX.test(publicId)) {
    throw new Error("Invalid public ID");
  }
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error("Invalid timestamp");
  }
  if (typeof apiSecret !== "string" || apiSecret.length < 8) {
    throw new Error("Cloudinary secret is not configured");
  }
  const canonical = [`folder=${folder}`, `public_id=${publicId}`, `timestamp=${timestamp}`]
    .sort()
    .join("&");
  return sha1Hex(canonical + apiSecret, cryptoImpl);
}

export async function createPaymentReceiptSignature(
  { publicId, timestamp, apiSecret },
  cryptoImpl = globalThis.crypto
) {
  if (!PUBLIC_ID_REGEX.test(publicId)) {
    throw new Error("Invalid public ID");
  }
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error("Invalid timestamp");
  }
  if (typeof apiSecret !== "string" || apiSecret.length < 8) {
    throw new Error("Cloudinary secret is not configured");
  }
  const canonical = [
    `folder=${PAYMENT_RECEIPT_FOLDER}`,
    `public_id=${publicId}`,
    `timestamp=${timestamp}`,
  ]
    .sort()
    .join("&");
  return sha1Hex(canonical + apiSecret, cryptoImpl);
}
