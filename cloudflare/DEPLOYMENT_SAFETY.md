# Cloudflare deployment safety

## Important: repository Worker and connected production Worker are different backends

The Worker source in this repository (`cloudflare/src/index.mjs`) is the Firebase-backed YouthVerse API. Its Wrangler configuration names the script `youthverse-api` and expects Firebase Admin credentials plus Cloudinary credentials.

During the 2026-12-07 infrastructure audit, the connected Cloudflare account exposed a deployed Worker named `youthverse-gateway`. Its deployed source was a Supabase-backed gateway and its bindings included a Supabase publishable key and Cloudinary credentials. It did not expose the Firebase Admin secret bindings expected by this repository Worker.

These are not interchangeable deployments. **Do not deploy this repository's Worker over `youthverse-gateway`** unless the Supabase-backed service is intentionally being retired and a migration/rollback plan has been approved.

## Safe deployment procedure

1. Confirm which backend the Android app is intended to use: Firebase-only, the repository's Firebase-backed Cloudflare Worker, or the existing Supabase-backed gateway.
2. Keep the repository Worker under a separate script name (the current `wrangler.toml` name is `youthverse-api`) until the production routing plan is explicitly approved.
3. Provision Firebase Admin and Cloudinary secrets with Wrangler secrets. Never put secret values in `wrangler.toml`, source files, GitHub commits, or build logs.
4. Configure the Android release base URL with `YOUTHVERSE_PROD_API_BASE_URL` and enable `YOUTHVERSE_USE_CLOUDFLARE_BACKEND=true` only after the matching Worker is deployed and its health/auth/App Check checks pass.
5. Verify the deployed Worker name, bindings, compatibility date, routes, and health response before directing app traffic to it.
6. Keep the previous Worker and route available for rollback until a production smoke test succeeds.

## Current Android defaults

The repository's Android build defaults to Firebase backend mode (`YOUTHVERSE_USE_CLOUDFLARE_BACKEND=false`). Its release API base URL defaults to empty. Do not enable Cloudflare mode in a release build until the production Worker URL and Firebase/App Check configuration have been verified.

## Cloudinary asset safety

Content cascade deletion in the app's backend does not currently prove that corresponding Cloudinary assets are deleted. Do not bulk-delete assets based only on folder names or age. Build an explicit inventory of referenced Cloudinary public IDs from the database, compare it with Cloudinary assets, and review the proposed orphan list before deleting anything.
