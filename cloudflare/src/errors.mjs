export const ERROR_HTTP_STATUS = Object.freeze({
  "invalid-argument": 400,
  unauthenticated: 401,
  "permission-denied": 403,
  "not-found": 404,
  "already-exists": 409,
  "failed-precondition": 412,
  "resource-exhausted": 429,
  internal: 500,
  unavailable: 503,
});

export class ApiError extends Error {
  constructor(code, message, status = ERROR_HTTP_STATUS[code] ?? 500, details = null) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details && typeof details === "object" ? details : null;
  }
}

export function toErrorResponse(err) {
  const apiErr =
    err instanceof ApiError
      ? err
      : new ApiError("internal", err?.message || "Unexpected server error.", 500);

  return new Response(
    JSON.stringify({
      ...(apiErr.details || {}),
      error: {
        code: apiErr.code,
        message: apiErr.message,
      },
    }),
    {
      status: apiErr.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }
  );
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
