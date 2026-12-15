# Next.js + MySQL Backend Rebuild

The approved rebuild is additive. The legacy backend, its database/files, and its WhatsApp session have not been deleted or migrated. No production service or business number has been used.

## QR-only implementation status — 2026-12-15

- **Plan followed:** inspect the existing provider and frontend paths; disable Meta-specific behavior in the new app; keep the QR adapter unavailable until it can be safely implemented as a separate persistent service.
- **Files inspected:** this report; `deployment/VERCEL-MYSQL.md`; `deployment/STAGING.md`; the legacy WhatsApp provider/configuration; the Next.js worker, WhatsApp status/action/webhook routes, dashboard/connection UI, environment example, and the realtime status publisher.
- **Files changed in this implementation pass:** `frontend/src/lib/whatsapp-web.ts`; `frontend/src/worker.ts`; `frontend/src/realtime-server.ts`; `frontend/src/app/api/health/route.ts`; `frontend/src/app/api/whatsapp/status/route.ts`; `frontend/src/app/api/whatsapp/[action]/route.ts`; `frontend/src/app/api/webhooks/whatsapp/route.ts`; `frontend/src/app/page.tsx`; `frontend/src/app/connection/page.tsx`; `frontend/src/app/automations/page.tsx`; `frontend/src/app/api/safety/overview/route.ts`; `frontend/.env.local.example`; QR-only tests; and this report/deployment guide. The unused Next.js Cloud API adapter, Meta webhook-signature helper, and their tests were removed.
- **Preserved:** legacy backend and archive, legacy database/files, WhatsApp sessions, CRM/business logic, and existing realtime event contracts were not deleted or accessed. No credentials were changed or exposed.
- **QR-only status:** NOT IMPLEMENTED. The Next.js app now reports `web_js` / `service_unavailable`, disables the dashboard connect action, and refuses worker startup before connecting to MySQL or Redis. WhatsApp actions return unavailable; the former Meta webhook endpoint returns HTTP 410. No Web.js client was initialized, no QR was generated, no session path was accessed, and no message was sent.
- **Feature limitations:** see “QR-only migration map and feature limitations” below. QR generation/pairing, persistent session lifecycle, inbound/outbound bridge, media transfer, acknowledgements, and reconnection still require the separate adapter. Meta Cloud messaging is not used by the new app.
- **External blockers:** no isolated MySQL/Redis/S3 or persistent adapter host; no approval to pair a fresh test number; and no safe way to validate legacy-session compatibility by opening it. The adapter must use a distinct encrypted session volume.
- **Next recommended task:** design and implement a standalone Web.js adapter with an isolated session directory and authenticated service contract; keep QR pairing gated pending explicit approval. Test it with a fresh test account only after the user provisions/approves the account and service host.

## Final-phase feature matrix

| Feature | Implementation status | Test status / remaining blocker |
|---|---|---|
| Prisma/MySQL schema and migrations | IMPLEMENTED | Prisma validation and client generation pass. BLOCKED: no isolated MySQL server was available to apply migrations or test relations, indexes, transactions, or CRUD. |
| Authentication and authorization | IMPLEMENTED | BLOCKED: Next.js route/auth flows have not been exercised against MySQL. |
| Dashboard, contacts, CRM/groups, CSV import, templates, campaigns, queue, automations, settings, activity, safety | IMPLEMENTED | Route handlers and frontend integrations exist; BLOCKED: database-backed API and browser end-to-end coverage requires isolated MySQL. |
| Media uploads/downloads | IMPLEMENTED | Signature validation and authenticated media routes are present. BLOCKED: private S3 integration and Web.js inbound/outbound media bridge. |
| New WhatsApp integration (QR-only Web.js) | NOT IMPLEMENTED | Status/UI fail closed, worker exits before processing, and webhook returns 410. No adapter connects MySQL APIs/worker to Web.js. Requires a separate persistent service, isolated encrypted session directory, dependency risk review, and explicit approval for a fresh test-number pairing. |
| Meta Cloud API in the new Next.js app | REMOVED / NOT SELECTED | Cloud sender, inbound media downloader, Meta signature helper, and their tests were removed. The former webhook endpoint returns 410. The retained legacy Express backend is separate and unchanged by this QR-only choice. |
| Gemini chat and inbound automatic replies | IMPLEMENTED | Legacy backend mocked Gemini tests pass. BLOCKED: the new Next.js inbound-job path has not run with isolated MySQL and Gemini credentials. |
| Consent, opt-out, blacklist, safety and idempotency | IMPLEMENTED | Legacy safety/queue unit tests pass; new MySQL worker paths remain BLOCKED on database integration. |
| Persistent worker and scheduled jobs | IMPLEMENTED | Source and pure retry/contract tests pass. BLOCKED: no persistent staging host or MySQL/Redis integration. |
| Redis/Socket.IO | IMPLEMENTED | All six legacy event names and safety-incident payload shape are unit-tested. BLOCKED: no Redis or Socket.IO handshake/fanout integration. |
| Encrypted backups, schedule, verification and test-only restore | IMPLEMENTED | Codec, integrity/tampering, schedule, and unsafe-target guards are tested. BLOCKED: no object-storage backup or MySQL restore was run. |
| Legacy feature/API parity | IMPLEMENTED at route/source level | Legacy routes were compared with the Next.js route set, and `/api/health` was added. BLOCKED: full request/response, authorization, and workflow parity needs database-backed integration tests. |
| Deployment architecture | DOCUMENTED | See [`VERCEL-MYSQL.md`](../deployment/VERCEL-MYSQL.md). cPanel networking, TLS, connection limits, and stable Vercel egress need provider confirmation. |
| Security dependency audit | PARTIAL | Frontend `npm audit`: 0 findings. A compatible `unzipper` patch removed one high finding from the retained backend; 16 findings remain (11 high, 5 moderate) in the optional WhatsApp Web.js/Puppeteer chain. |
| Production readiness | BLOCKED | No production deployment, data migration, business-recipient messaging, or legacy-backend removal is authorized or performed. |

## Completed implementation

- **Phase 1 — Preserve the existing backend:** created `archives/legacy-backend-20261215-074852.zip`. It excludes environment files, `backend/data` (database, backups, logs, uploads, and WhatsApp authentication), `.wwebjs_cache`, and `node_modules`; the archive contents were checked for those exclusions.
- **Phase 2 — Prisma/MySQL schema:** added 28 relational models and migrations for users, settings, contacts/consent, groups, templates/media, campaigns/queue/history, AI conversations, WhatsApp webhook/inbound/status events, automations/cooldowns, safety/incidents, activity, session metadata, backups, background jobs/executions, auth throttles, and migration state. Follow-up migrations cover the persistent delivery lease, AI inbound idempotency, and inbound media relations. Prisma format, validation, and client generation pass; migrations have not been applied to MySQL.
- **Authentication:** Next Route Handlers implement setup, login, session lookup, password changes, database-backed auth throttling, password hashing, JWT verification, and admin checks.
- **Contacts/CRM:** handlers cover contacts, consent history, opt-out/blacklist queue cancellation, groups/membership, and consent-confirmed CSV imports.
- **Templates/media:** template CRUD uses private S3-compatible media IDs. Presigned uploads are content-signature checked and finalized from staging keys. Template and campaign sends reference private assets; keyword automation templates now enqueue their media assets. Authenticated media download endpoints are present; S3 and WhatsApp media transfer are unverified.
- **Campaigns/queue:** handlers cover campaign creation/actions, recipient resolution, idempotent single-message enqueue, consent checks, queue/history listing, pause/resume/cancel/retry, and safety limits. The worker's queue implementation is present but sending is disabled until a QR adapter exists.
- **Automations:** settings, rules CRUD, CSV import, and transactional trigger handlers are implemented.
- **AI:** Gemini status/chat/history handlers store per-admin conversations, enforce database-backed per-conversation request limits, retrieve business rules/templates, and keep the API key server-side. Inbound Gemini replies are configurable and disabled by default; durable jobs re-check contact consent, blacklist, safety state, concurrency/rate limits, and idempotency before queueing. This source behavior has not been tested with MySQL or Gemini credentials.
- **Safety/logs/backups:** dashboard statistics, limits, overview, incident-resolution, and activity routes are implemented. Encrypted MySQL backups can be manually or daily-scheduled to private object storage; scheduling is disabled by default and invoked by an hourly Vercel Cron route. Backups have an authenticated integrity/decompression/schema verifier. Restore is available only when explicitly enabled for a loopback MySQL database with a test-suffixed name, requires an explicit confirmation, validates foreign-key references, and creates a pre-restore backup first. No restore was executed.
- **WhatsApp/realtime:** the Next.js app is QR-only in configuration and fails closed: status reports unavailable, the dashboard connection action is disabled, worker startup exits before database processing, and the old Meta webhook endpoint responds 410. No Web.js adapter exists. Redis publishing and a standalone JWT-authenticated Socket.IO service preserve the six legacy event names; no Redis instance or socket handshake integration test was available.
- **MySQL persistent worker source:** added `frontend/src/worker.ts` and `npm run worker` as a separately supervised Node process. Its queue and automation logic is present, but worker startup currently exits before database processing and queue delivery explicitly fails closed until the QR adapter exists. It must not be presented as an operational sender. The database lease/recovery and automation paths remain unverified against MySQL.

## Persistent services and current blockers

Next.js/Vercel Route Handlers do not run persistent processes; the MySQL worker, Socket.IO service, and future Web.js adapter require separately supervised Node services. The worker currently publishes unavailable status and exits before processing because the QR adapter is absent. MySQL transactions, `SKIP LOCKED` claims, lease recovery, Web.js delivery, Gemini API calls, Redis event fanout, and authenticated route/worker flows have not been integration-tested. Do not start these services against production.

The Web.js service and its session lifecycle are **not implemented**. The legacy provider already has QR generation, reconnect handling, inbound text, text/media sends, and status events, but it is coupled to the legacy SQLite database and uses `LocalAuth` with `clientId: 'primary-session'`. Its client initialization, disconnect, and logout lifecycle can write or remove session state. It must not be started or reused by the MySQL app. Existing session files were neither read nor changed. The new service needs a separate encrypted session directory; compatibility with the legacy session must not be claimed until it can be verified without opening or modifying that session.

### QR-only migration map and feature limitations

| Existing Meta-specific behavior | QR/Web.js replacement | Parity limitation |
|---|---|---|
| Graph API text/media sending from the MySQL worker | Worker calls a separately hosted Web.js adapter; adapter uses `client.sendMessage` and `MessageMedia`. Consent, opt-out, blacklist, limits, and idempotency must remain enforced by the MySQL worker before the call. | Adapter and authenticated transport are not implemented. |
| Signed Meta webhook receives inbound text/media | Persistent Web.js service listens for inbound `message` events and posts authenticated, deduplicated events into the MySQL inbox. | No callback/API contract or service-to-service authentication has been implemented. |
| Meta delivery-status webhook | Web.js `message_ack` can be mapped to internal best-effort sent/delivered/read states. | These are not equivalent to Meta's official delivery webhooks and may be incomplete or unavailable. |
| Graph media ID lookup/download | Web.js `downloadMedia`, followed by the existing size/type/signature checks and private object storage. Outbound storage assets must be streamed to the adapter. | Download/upload bridge and supported media limits have not been tested. |
| Meta verification token, app signature, phone/WABA IDs | No public Meta webhook; use private service authentication between Vercel APIs, worker, and the Web.js service. | New secret/configuration contract is not yet defined. |
| Official WhatsApp Business message templates and Cloud API account features | Templates can remain internal message content where the connected account and WhatsApp rules permit ordinary sends. | Web.js cannot provide official Cloud API template delivery, billing/window guarantees, or official business-account capabilities. Campaign parity is not identical; policy/eligibility restrictions must be enforced and documented. |
| Cloud connection status | Adapter reports QR-required, authenticated, ready, disconnected, or error; frontend receives existing `whatsapp:status` events. | Current UI reports service unavailable; QR pairing and live status transitions are not implemented. |

CRM, consent, scheduling, safety, Gemini, audit logs, backups, and Socket.IO are transport-independent in design, but their delivery paths cannot be called complete until the Web.js bridge and isolated MySQL/Redis tests exist. The unofficial Web.js client also carries account-policy, availability, and ban risk not present in the official Cloud API.

## Verification

- Prisma schema validation: passed using a dummy test URL; no database connection occurred. Migrations were not applied.
- `npx tsc --noEmit`: passed. Optimized Next.js production build: passed. Next warns that the repository root and `frontend` both contain lockfiles; the warning did not block the build.
- Frontend tests: 22/22 passed, including QR-only provider rejection, unavailable status, and disabled Meta webhook tests. Legacy backend tests: 25/25 passed, including mocked Gemini, safety, queue, and retained legacy-provider cases. These do not represent live external integration or a new MySQL test.
- Frontend `npm audit`: 0 findings. Legacy backend `npm audit`: 16 findings (11 high, 5 moderate). A compatible `unzipper` patch is already applied; remaining findings are in the optional WhatsApp Web.js/Puppeteer dependency chain. `npm audit fix --force` proposes the breaking `whatsapp-web.js@1.34.2` downgrade; it was not applied.
- Next.js 16 lint is configured with ESLint 10.17.0 and `eslint-config-next` 16.5.1 using flat config. `npm run lint` completes with 0 errors and 58 warnings. Existing `any` usages and synchronous state updates in UI effects remain warnings.
- The guarded MySQL check used only `127.0.0.1:3306/esha_dry_foods_test` and issued a read-only `SELECT 1`; it failed because no server is listening. A remote production-shaped URL was rejected before network access in the earlier check. Therefore no successful MySQL connection, migration, seed, Prisma query, restore, or database-backed API integration test exists. Redis, S3, Gemini, Meta and persistent worker/realtime services were not started. `frontend/.env.local` was not edited.
- Final `git diff --check`: passed. The Next build still prints a non-blocking warning about root and frontend lockfiles.

## Deployment decision

**BLOCKED — not deployment-ready.** Local compilation, lint execution, and unit suites pass, but required MySQL and external service integrations are unverified, the Web.js adapter is absent, and the retained backend dependency audit still has 11 high-severity findings. No live traffic or production data should be routed to the rebuild. Hosting and rollback requirements are documented in [`VERCEL-MYSQL.md`](../deployment/VERCEL-MYSQL.md).

## New Next.js environment variables

Set these privately in the Next.js runtime, not in `NEXT_PUBLIC_*` variables:

- `DATABASE_URL` — dedicated MySQL database.
- `JWT_SECRET` — at least 32 bytes of unpredictable secret material.
- `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY` — private S3-compatible storage for media/backups.
- `BACKUP_ENCRYPTION_KEY` — 64 hexadecimal characters for AES-256-GCM backup encryption.
- `GEMINI_API_KEY` and optional `GEMINI_MODEL` — server-side Gemini access.
- `API_WEBHOOK_KEY` — optional key for transactional automation webhooks.
- Legacy `META_*` variables, if present in `backend/.env.example`, belong to the separate legacy backend and are not read by this Next.js app. They are **not** configuration for the selected QR-only design. The future Web.js service's exact service URL, authentication, and session-directory variables have not been implemented or finalized.
- `REDIS_URL` — Redis shared with the separately hosted Socket.IO service.
- `REALTIME_PORT` and `REALTIME_ALLOWED_ORIGINS` — standalone Socket.IO listener and explicit browser-origin allowlist.
- `WORKER_POLL_INTERVAL_MS` — optional persistent-worker polling interval (1,000–60,000 ms; default 2,000).
- `BACKUP_CRON_SECRET` (or Vercel `CRON_SECRET`) — at least 32 bytes, protects the scheduled backup endpoint. Daily schedule and retention are configured by administrators; disabled by default.
- `TEST_DATABASE_URL` — optional read-only local MySQL connection test target; must be loopback and have a test-suffixed database name.
- `ALLOW_TEST_DATABASE_RESTORE=true` — development/test only, enables destructive restore only for `DATABASE_URL` on loopback with a test-suffixed database. Never enable in production.
- `NEXT_PUBLIC_REALTIME_URL` — public origin for Socket.IO only. `NEXT_PUBLIC_API_URL` remains a deprecated realtime-origin fallback; browser HTTP APIs use same-origin Next routes.

The existing backend's environment remains documented separately in `backend/.env.example`. The new handlers do not read or overwrite that environment file.

## Safe local database commands

Run Prisma from `frontend` against a disposable local MySQL database only. Apply the delivery-lease migration before starting the worker:

```powershell
npm run db:generate
npm run db:migrate
npm run db:seed
```

The database connection probe is read-only and requires `TEST_DATABASE_URL` to point to a dedicated loopback `_test` database:

```powershell
npm run db:check-test-connection
```

The current worker deliberately exits because the QR-only adapter is not configured; it is not an operational queue sender. Once a separate adapter and isolated MySQL tests exist, run it only with the approved test service and a fresh test session; no QR pairing is authorized yet.

Do not migrate production data, deploy, pair a production account, modify legacy session files, or remove the legacy backend without separate approval and successful database/API/worker integration testing.
