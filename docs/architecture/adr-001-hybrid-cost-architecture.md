# ADR-001: Cost-conscious Firebase + Cloudflare architecture

- Status: Proposed; implementation gated by billing and endpoint inventory
- Date: 2026-12-08
- Scope: YouthVerse Android app and backend in this repository

## Decision

Keep Firebase as the system of record for identity and application data. Use the repository's Firebase-backed Cloudflare Worker (`youthverse-api`) only for server-side operations that require privileged access or cannot safely be performed by the Android client. Keep ordinary client-authorized reads and writes on the Firebase SDK path protected by Firestore Security Rules and App Check.

Do not use the currently deployed `youthverse-gateway` as the YouthVerse API. Its deployed source is Supabase-backed and is not compatible with this repository's Firebase-backed Worker. Do not overwrite, rename, delete, or route production traffic to it as part of this plan.

Keep Cloudinary as the media storage and delivery provider. Generate short-lived upload signatures on the trusted server side; do not expose Cloudinary API secrets in the Android app.

## Why this is the cost-first hybrid

The repository contains two overlapping privileged API implementations:
- Firebase callable functions in `functions/index.mjs` (authentication, admin operations, payments, catalog, media signing, and content deletion).
- Firebase-backed Worker handlers in `cloudflare/src/` with corresponding Android Retrofit endpoints.

Maintaining both as independently deployable implementations creates duplicated business logic, more release paths, and the risk of inconsistent authorization or payment behavior.

Firebase Cloud Functions require the Blaze billing plan. If the Firebase project must remain on Spark, Cloud Functions cannot be deployed; in that case the Worker can provide the privileged API while Firebase Auth and Firestore remain the identity and data services. Cloudflare Workers Free currently includes 100,000 requests per day, subject to CPU and other platform limits. Actual cost must be checked against measured traffic and Firestore usage before production rollout.

## Target responsibility map

| Component | Responsibility | Not responsible for |
| --- | --- | --- |
| Android + Firebase SDK | Sign-in state, App Check token, ordinary user-scoped Firestore reads/writes | Privileged admin writes or server secrets |
| Firebase Authentication | User identity and ID tokens | Application business logic |
| Cloud Firestore | Canonical app data and Security Rules | Duplicate copies of the same business records |
| Cloudflare Worker `youthverse-api` | Small, explicit set of privileged API operations; validate Firebase ID token and App Check; enforce request limits | Becoming a second database or a second source of truth |
| Cloudinary | Image/media storage and delivery | User identity or authorization |
| Firebase Functions | Disabled for production only if Spark is confirmed and all required callables have been safely migrated to the Worker; otherwise remain the sole privileged API on Blaze | Running in parallel with equivalent Worker handlers |

## Billing decision gate

Before implementation, confirm the live Firebase billing plan:
- **Spark:** Do not plan new Cloud Functions deployments. Inventory every callable currently used by Android, prove Worker parity, migrate callers behind a controlled feature flag, then retire the duplicate Functions deployment path.
- **Blaze:** Compare actual expected Cloud Functions costs against Worker costs. Prefer one privileged API implementation. If Functions are retained, use them as the sole business-logic layer and reduce the Worker to a thin edge/proxy only where a concrete requirement justifies its extra request and operational complexity.

Do not infer the live billing plan from the Worker health response. Its `firebasePlan` value is application code/configuration, not proof of the Firebase Console billing state.

## Cloudflare deployment boundary

- Repository Worker name: `youthverse-api`.
- Connected account currently contains `youthverse-gateway`, which is Supabase-backed.
- Keep the names separate. Do not deploy repository source over `youthverse-gateway`.
- Keep Android's Cloudflare backend flag off in release builds until the exact Worker URL, Firebase project, App Check audience, secrets, routes, and rollback procedure are verified.
- Do not add a paid Cloudflare plan, paid WAF feature, Workers Paid subscription, or custom domain solely for this migration without a cost/benefit review.
- Free WAF custom rules and rate limiting have plan-specific field and rule limits. WAF only protects traffic that actually traverses a proxied Cloudflare zone; it does not automatically protect direct Firebase SDK traffic.

## Migration plan

### Phase 0 — Baseline and safety (read-only)
1. Confirm Firebase billing plan, Firestore usage, Cloud Functions deployment state, and current production API callers.
2. Inventory Android call sites for Firebase callable functions, direct Firestore access, and the optional Cloudflare Retrofit client.
3. Compare every callable operation with its Worker counterpart, including authorization checks, App Check, validation, idempotency, transaction boundaries, and error mapping.
4. Record current Cloudflare Worker metadata, routes, bindings, and versions without changing them.
5. Record Cloudinary public IDs referenced by Firestore; never delete media during this migration.

### Phase 1 — Define one privileged API
1. Select exactly one production owner for each privileged operation: Firebase Functions or `youthverse-api`.
2. If Spark is confirmed, use `youthverse-api` as the privileged API and keep Firebase Auth/Firestore as identity/data services.
3. If Blaze is retained, keep Firebase Functions as the privileged API unless measured requirements justify a Worker proxy.
4. Keep ordinary user reads/writes on Firebase SDK + Security Rules where safe, avoiding unnecessary Worker invocations and Firestore REST round trips.
5. Keep payment approval, coin balance changes, premium unlocks, role changes, and cascade deletes server-authoritative and idempotent.

### Phase 2 — Refactor and parity tests
1. Extract shared validation and authorization expectations into documented contracts; do not attempt a risky cross-runtime code-sharing rewrite in the first migration.
2. Add contract tests for each privileged endpoint and negative tests for missing/expired ID tokens, invalid App Check, non-admin users, duplicate payment actions, and retries.
3. Add explicit tests that a client cannot bypass the selected API using Firestore Security Rules.
4. Add emulator integration tests for Firestore transactions, payment idempotency, and deletion batches.
5. Remove the unused duplicate implementation only after all Android call sites and production traffic have been migrated and verified.

### Phase 3 — Staged rollout
1. Deploy only to a new Worker script name `youthverse-api`; never reuse `youthverse-gateway`.
2. Keep the production Android flag off by default; use a debug/internal build first.
3. Run health, authentication, App Check, admin authorization, payment idempotency, media-signing, and rollback smoke tests.
4. Shift a small internal cohort, compare errors and Firestore operation counts, then expand only if metrics are healthy.
5. Keep the previous API implementation available for rollback through the agreed observation window.

### Phase 4 — Cost controls and cleanup
1. Track Worker requests/day, CPU time, subrequests, Firestore reads/writes/deletes, Cloud Functions invocations (if Blaze), Cloudinary transformations/storage/bandwidth.
2. Configure budget alerts and spending limits where supported; do not assume free quotas prevent every charge.
3. Remove duplicate API code and deployment configuration only after the rollback window closes.
4. Review rate limiting and caching only for endpoints whose semantics permit them. Never cache authenticated or personalized responses by default.

## Acceptance criteria

- No production route or deployed Worker is changed by the documentation/assessment work.
- There is exactly one authoritative privileged API implementation for each operation.
- Firebase ID token and App Check are both verified server-side where required.
- Firestore Security Rules remain the enforcement layer for direct client access.
- Payment and coin operations remain transactional/idempotent; retries cannot duplicate value.
- Media deletion is not performed without a verified Firestore-reference inventory.
- Android release builds cannot enable an unverified Worker URL.
- CI passes Android unit tests, Firebase Rules/emulator tests, Functions tests (if retained), and Worker tests.
- Cost baseline and expected monthly spend are reviewed before enabling production traffic.

## Open questions / implementation gates

1. Is the live Firebase project on Spark or Blaze today?
2. Is `youthverse-gateway` used by another live app or admin tool? This plan assumes it must be preserved.
3. Which Android operations currently call Firebase Functions directly, and which are behind `CloudflareBackendProvider`?
4. Is there already a Cloudflare-managed custom domain for YouthVerse? If not, do not add one just to enable WAF in this phase.

## Explicit non-goals

- No Firebase project migration or database schema migration.
- No Supabase-to-Firebase data migration.
- No changes to the deployed `youthverse-gateway`.
- No Cloudflare production deployment or DNS/routing changes.
- No Cloudinary asset deletion or bulk movement.
- No secrets, API keys, service-account keys, or payment records committed to Git.
