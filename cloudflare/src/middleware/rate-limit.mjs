import { ApiError } from "../errors.mjs";

const isolateBuckets = new Map();

/**
 * Zero-cost per-isolate sliding window burst limiter.
 * Complemented in production by Cloudflare WAF rate-limiting rules on /api/v1/auth/*.
 */
export function enforceRateLimit(
  key,
  { limit = 20, windowMs = 60_000, nowMs = Date.now() } = {}
) {
  if (!key) return;
  const entry = isolateBuckets.get(key);
  if (!entry || entry.resetAtMs <= nowMs) {
    if (isolateBuckets.size > 5000) {
      for (const [k, v] of isolateBuckets.entries()) {
        if (v.resetAtMs <= nowMs) isolateBuckets.delete(k);
      }
    }
    isolateBuckets.set(key, { count: 1, resetAtMs: nowMs + windowMs });
    return;
  }

  entry.count += 1;
  if (entry.count > limit) {
    throw new ApiError(
      "resource-exhausted",
      "Too many requests. Please wait a moment and try again."
    );
  }
}

export function clearRateLimitBucketsForTest() {
  isolateBuckets.clear();
}
