# Vercel + MySQL deployment architecture

This guide is for the new Next.js/Prisma application. It is separate from [`STAGING.md`](./STAGING.md), which documents the retained Express/PostgreSQL staging stack. No deployment, production migration, or cutover is authorized by this document.

## Required topology

- **Vercel:** deploy `frontend` as the project root. Next.js Route Handlers are stateless HTTP endpoints; they must not own long-running workers, WhatsApp Web.js sessions, or a Socket.IO listener.
- **MySQL:** use a dedicated MySQL 8-compatible database. A cPanel-hosted database is suitable only if the host permits remote TLS connections, supports the schema's foreign keys/indexes/transactions, and provides a stable source of inbound database connectivity.
- **Persistent Node host:** run `npm run worker` and `npm run realtime` as separately supervised Node 24 services. They need restart-on-failure, graceful shutdown, health monitoring, and private network access to MySQL and Redis. Do not run these as Vercel functions.
- **Redis:** provide a private Redis service shared by the realtime process and any event publishers.
- **Object storage:** provide a private S3-compatible bucket for media and encrypted backups. Do not make the bucket public.
- **WhatsApp Web.js:** the selected integration is QR-only and must run on a separate persistent Node host with Chromium and an encrypted, dedicated session volume. Its adapter is not yet implemented. Never point it at the legacy session directory or pair without explicit approval.
- **Gemini:** configure staging-only credentials and quota if AI integration testing is approved. No customer data should be sent to a provider during local tests.

### cPanel networking decision

Do not expose MySQL to unrestricted public ingress. Allow only the actual application egress addresses and require TLS. Vercel function egress may not be a stable allowlist unless the applicable Vercel plan/configuration provides static egress. If cPanel cannot safely allowlist Vercel, use a managed MySQL service with supported private/static networking or a separately secured connection proxy; do not weaken the MySQL firewall. Confirm connection limits and TLS behavior with the hosting provider before choosing cPanel.

Use Prisma connection limits that fit the MySQL account's limit and the maximum concurrent Vercel instances. A pooler/proxy must explicitly support MySQL and Prisma transactions; none has been validated for this project.

## Required configuration names

Configure values only in each host's secret store. Never use `NEXT_PUBLIC_` for credentials.

- Vercel/Next.js: `DATABASE_URL`, `JWT_SECRET`, `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `BACKUP_ENCRYPTION_KEY`, `BACKUP_CRON_SECRET` (or platform `CRON_SECRET`), `GEMINI_API_KEY`, `GEMINI_MODEL`, `API_WEBHOOK_KEY`, `REDIS_URL`, `NEXT_PUBLIC_REALTIME_URL`.
- Persistent worker: `DATABASE_URL`, `JWT_SECRET` if required by shared code, `REDIS_URL`, object-storage credentials, Gemini configuration if enabled, and `WORKER_POLL_INTERVAL_MS`.
- **Future Web.js adapter:** exact environment names and authenticated control/event contract are not defined yet. The worker currently exits before processing, WhatsApp actions report unavailable, and the former Meta webhook endpoint returns HTTP 410; do not treat these as a working QR integration.
- Realtime service: `REDIS_URL`, `REALTIME_PORT`, `REALTIME_ALLOWED_ORIGINS`, and the same JWT verification secret/configuration as the Next.js app.
- Local test-only utilities: `TEST_DATABASE_URL`; restore additionally requires `ALLOW_TEST_DATABASE_RESTORE=true` and an explicitly loopback, test-suffixed `DATABASE_URL`. Never enable test restore in production.

Do not configure Meta Cloud API credentials for the selected QR-only integration. `frontend/.env.local.example` selects `web_js` but is not a configuration guide for the future persistent adapter. The retained legacy staging instructions are in [`STAGING.md`](./STAGING.md); they describe a separate Express/PostgreSQL stack and must not be used to configure this Next.js/MySQL QR integration.

## Safe staging rollout

1. Provision an empty, isolated MySQL database, private Redis instance, private object bucket, and persistent Node host. Create a least-privilege MySQL user with TLS required.
2. Verify network policy and TLS with the hosting provider. Run `npm run db:check-test-connection` only with a loopback `_test` database; it is not a remote production connectivity test.
3. Set staging secrets in host secret stores. Keep production credentials and all existing WhatsApp session data outside the staging hosts.
4. From `frontend`, validate/generate Prisma and apply migrations only to the isolated database:

   ```powershell
   npm run db:generate
   npm run db:deploy
   ```

   Do not use `prisma migrate dev` against production. Seed only a disposable database; the seed creates an initial admin credential and must not be used as a production initialization procedure without review.
5. Deploy the Vercel project with the same-origin API. Deploy the worker, realtime server, and QR-only Web.js adapter as separate supervised services. The worker/API still require transport changes before this topology is usable. Pair only a newly provisioned test number after explicit approval; never connect the production account or existing session.
6. Exercise authentication, CRUD, media, campaign/queue processing, inbound webhooks, AI, Redis events, backup/verification, and restart/recovery against isolated services. A passing build alone is not an integration test.

## Backups, restore, and rollback

- Keep encrypted backups in private object storage with access separated from the application database. Protect `BACKUP_ENCRYPTION_KEY` independently and retain a tested recovery copy.
- The scheduled backup endpoint is disabled until schedule settings and a cron secret are configured. Verify a backup and test restoration only against an isolated loopback database whose name ends in `_test`; the application restore route intentionally rejects remote/non-test targets.
- Before any future production cutover, take a provider-native MySQL backup and an application backup, verify both, and run a restore drill into a separate database. A production restore requires an operator-controlled MySQL recovery procedure; the test-only route is not a production restore mechanism.
- During staging rollback, stop the worker first, redeploy the previous Vercel build, and point staging services to a separately restored compatible database. Do not restore over the old database. Preserve the old Express backend, its data, uploads, and WhatsApp session until a separately approved cutover and recovery plan exists.
- There is no production data migration or bidirectional synchronization in this rebuild. Once a new system accepts production writes, simply switching back to the legacy application would lose those writes. Keep production traffic off until a migration/cutover plan and rollback boundary are explicitly approved.

## Hosting and readiness gates

Paid or plan-dependent resources may include Vercel static egress, managed MySQL/Redis, an always-on Node host with Chromium and persistent encrypted storage, private S3-compatible storage, and Gemini usage. cPanel remote MySQL, TLS, firewall allowlisting, connection capacity, and compatibility are provider-dependent and must be confirmed before deployment. WhatsApp Web.js is unofficial and subject to account restrictions, disconnections, and policy risk.

Current readiness is **BLOCKED**: no isolated MySQL server, Redis, object storage, Gemini credentials, approved test WhatsApp account/session, or persistent worker/realtime/Web.js host was available for end-to-end tests. The Web.js adapter is not implemented and the worker intentionally fails closed. Do not deploy this rebuild to production or migrate live data based on the successful local build.

The retained backend's optional Web.js dependency chain still has 11 high and 5 moderate npm audit findings. `npm audit fix --force` proposes a breaking WhatsApp Web.js downgrade; it was not applied. Do not initialize a Web.js client or use an existing session as a workaround.
