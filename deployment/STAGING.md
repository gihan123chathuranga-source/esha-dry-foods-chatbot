# Staging deployment preparation

This repository is prepared for a Vercel Next.js frontend and separate Render API and worker services. No cloud accounts, settings, databases, phone numbers, or integrations are changed by these instructions.

## Required staging resources

- Vercel project rooted at `frontend`.
- Render web service and background worker built from `render.yaml`.
- Isolated managed PostgreSQL database and Redis instance, private to the Render services.
- Private Cloudflare R2 bucket and scoped service credentials.
- A Meta developer app with WhatsApp Cloud API's **Meta-provided test number**, a test WABA, and test recipients only.
- Gemini API key with staging-only quota/billing.

Do not use the existing business number or its WhatsApp Web session. Set `META_TEST_NUMBER_CONFIRMED=true` only after independently checking that `META_PHONE_NUMBER_ID` identifies Meta's test number. `META_TEST_RECIPIENTS` must contain only explicitly approved Meta test recipients.

The Render image omits optional dependencies, including WhatsApp Web.js/Puppeteer. The existing provider source and local install remain available, but the deployed services can only load Cloud API mode; environment validation refuses `web_js`.

## Build and configure

1. Link the repository to Vercel with root directory `frontend`. Set `NEXT_PUBLIC_API_URL` to the Render API's HTTPS origin. Vercel environment variables are public to browser code if prefixed `NEXT_PUBLIC_`; do not put credentials there.
2. Create isolated PostgreSQL and Redis instances. Set the same staging `DATABASE_URL` and `REDIS_URL` on both Render services.
3. Use the Render Blueprint in `render.yaml` to create the API and worker. Supply each `sync: false` value via Render's secret environment UI. The API must have `SERVICE_ROLE=api`; the worker must have `SERVICE_ROLE=worker`. Keep `WHATSAPP_PROVIDER=cloud_api`, `WHATSAPP_MODE=test`, and `META_TEST_NUMBER_CONFIRMED=false` until the test-number identity is checked.
4. Set API `FRONTEND_URL` to the exact Vercel origin. Configure the Meta callback URL as `https://<render-api-host>/api/webhooks/whatsapp`, using the webhook verify token from the Render secret store. Subscribe the Meta app to the `messages` webhook field only after staging credentials are configured.
5. Set the full environment variable names listed in `backend/.env.example`. `GEMINI_API_KEY` may be empty to keep the existing keyword rules as the response path. `DATABASE_URL`, `REDIS_URL`, and Meta/R2 credentials are required by the backend runtime.
6. On Render, run health checks against `/api/health`. Confirm Socket.IO connectivity from the Vercel frontend, and verify that the worker holds its PostgreSQL advisory lock.

## Database snapshot migration

The importer never uses `DB_PATH` as a source and never writes to SQLite. Prepare a separate, immutable SQLite snapshot using SQLite's online backup facility while the source remains under its existing owner. Do not copy only a live WAL-mode `.db` file while it is active. Store the snapshot outside Git and verify that it is not the application `DB_PATH`.

Provision a new, empty staging PostgreSQL database. Set `MIGRATION_TARGET_DATABASE_URL` and `MIGRATION_TARGET_ISOLATED=true` only in the one-off migration process, then run:

```powershell
npm run migrate:sqlite -- --source-snapshot="D:\staging-snapshots\esha-snapshot.db" --confirm-immutable-snapshot
```

The importer creates PostgreSQL tables but does not insert default business records or seed admin, template, or automation rows. It imports the existing records, including contacts' consent/opt-out state, campaigns, queue/history, templates, settings, safety state, webhook IDs, and encrypted session metadata. It executes one PostgreSQL transaction, updates identity sequences, and verifies per-table row counts and SHA-256 checksums before commit. Any mismatch rolls back. The migration CLI requires `SESSION_ENCRYPTION_KEY` in its existing 64-hex format; do not generate or replace the original key.

After the relational import is verified, prepare a separate immutable copy of the upload directory. Set the same isolated `MIGRATION_TARGET_DATABASE_URL`, `MIGRATION_TARGET_ISOLATED=true`, and private R2 credentials, then run:

```powershell
npm run migrate:media -- --source-snapshot="D:\staging-snapshots\esha-snapshot.db" --source-upload-root="D:\staging-snapshots\uploads" --confirm-immutable-snapshot
```

The media migration resolves each legacy filename only inside the copied upload root, uploads bytes to private content-addressed R2 keys, downloads each object to verify its SHA-256 checksum, and updates media references in templates, campaigns, queue entries, and message history within one PostgreSQL transaction. Missing or out-of-snapshot files abort before DB changes. Re-running uses deterministic object keys and verifies target references. Keep both original SQLite and uploads untouched until a separately approved cutover.

## Operations, backups, rollback

- The API and worker are separate persistent Render processes. PostgreSQL stores the durable outbound queue and webhook inbox; the worker uses row locks/`SKIP LOCKED` and a database advisory lock. Inbound webhook IDs are uniquely recorded before acknowledging Meta.
- Socket.IO remains on the API process and uses the configured Redis adapter to fan out events.
- Uploads and media use private R2 object keys. Never grant public bucket access; only short-lived signed URLs may be used for protected downloads.
- PostgreSQL backups are encrypted with AES-256-GCM using `BACKUP_ENCRYPTION_KEY`, generated with `pg_dump`, and placed in the private object bucket. Test restore with `scripts/restore-postgres-backup.js` only into a separate empty database using `RESTORE_TARGET_DATABASE_URL` and `RESTORE_TARGET_ISOLATED=true`.
- To create an operator-triggered backup from the backend image, run `node scripts/backup-postgres.js`. To restore a named backup into a new isolated empty database, set the restore target variables and run `node scripts/restore-postgres-backup.js --backup=esha_pg_<timestamp>.dump.enc --confirm-isolated-target`.
- Keep provider native point-in-time recovery enabled if available, retain encrypted object backups in a separate account/region where practical, and perform scheduled restore drills. `pg_dump` must be compatible with the PostgreSQL server major version.
- To roll back staging, stop the staging worker/API and restore a verified backup to a new isolated PostgreSQL database, then point staging services to it. Do not run reverse migration against or overwrite the SQLite source. Production cutover and any business-number migration require separate approval.

## Environment variable names

See `backend/.env.example`. Names only: `NODE_ENV`, `PORT`, `SERVICE_ROLE`, `FRONTEND_URL`, `DATABASE_URL`, `REDIS_URL`, `MIGRATION_TARGET_DATABASE_URL`, `MIGRATION_TARGET_ISOLATED`, `JWT_SECRET`, `SESSION_ENCRYPTION_KEY`, `API_WEBHOOK_KEY`, `BACKUP_ENCRYPTION_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `WHATSAPP_PROVIDER`, `WHATSAPP_MODE`, `META_TEST_NUMBER_CONFIRMED`, `META_ACCESS_TOKEN`, `META_PHONE_NUMBER_ID`, `META_BUSINESS_ACCOUNT_ID`, `META_API_VERSION`, `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_TEST_RECIPIENTS`, `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `DB_PATH`, `UPLOAD_DIR`, `BACKUP_DIR`, `LOG_DIR`, `WHATSAPP_DATA_DIR`, `DATABASE_POOL_MAX`, `PGSSLMODE`, `RESTORE_TARGET_DATABASE_URL`, `RESTORE_TARGET_ISOLATED`.
