# WhatsApp Auto Message Management System

A safety-first, consent-enforced WhatsApp Auto Message Management System built with **Node.js**, **Express**, **Socket.IO**, **WhatsApp Web.js or Meta WhatsApp Cloud API**, **Next.js**, **Tailwind CSS**, and **SQLite for the existing local deployment**. Staging deployment uses **PostgreSQL**, **Redis**, and private S3-compatible object storage.

## Next.js + MySQL backend rebuild

The approved backend migration is underway. The new MySQL Prisma schema and Next.js Route Handlers cover authentication, CRM, templates/media, campaigns/queue APIs, automations, Gemini chat, safety, encrypted backups, and Meta webhook intake. A separate Node worker source handles scheduled queue delivery, verified inbound events, consent commands, keyword/business-hours/Gemini replies, media materialization, and delivery-status reconciliation; it must not run inside Vercel functions. A separately hosted Redis-backed Socket.IO service preserves all six legacy event names. Both persistent services are source-implemented but have not been integration-tested against MySQL, Redis, or Meta.

Daily encrypted backups are configurable and disabled by default; backup verification is available, while restore is deliberately restricted to an explicitly enabled loopback MySQL test database and creates a pre-restore backup first. The isolated MySQL connection checker is read-only and refuses remote/non-test targets. The separate WhatsApp Web.js adapter is still not implemented: it requires a fresh, isolated encrypted persistent volume and test pairing, and will not open or modify the preserved legacy session. The existing Express backend, runtime data, and WhatsApp session remain preserved. No live data migration or deployment is performed. See [the rebuild progress report](./docs/backend-rebuild-progress.md) for tested and unverified items.

> **CRITICAL WHATSAPP COMPATIBILITY & SAFETY NOTICE**
> - **WhatsApp Web.js is an unofficial integration.** No sending rate, interval, or protective limit guarantees that an account will never be restricted or banned.
> - **Protective Limits:** Daily/hourly quotas, minimum intervals, and max campaign sizes are protective application controls — **NOT** WhatsApp-approved sending rates.
> - **Cloud API staging:** The official provider is separate from WhatsApp Web.js and is restricted to Meta's test number and an explicit test-recipient allowlist.

---

## Key Features

1. **WhatsApp Session & Connection**
   - QR Code scanning screen with live Socket.IO updates.
   - Persistent `LocalAuth` sessions + AES-256-GCM encrypted session metadata.
   - Automatic exponential-backoff reconnection on unexpected disconnects.
   - Real-time connection status across the dashboard.

2. **Anti-Spam & Account Safety Engine**
   - **Strict Consent Gate:** Only contacts with `opt_in_status = 'opted_in'` and `blacklisted = 0` can be queued or sent to. Checked both at enqueue time and right before sending.
   - **Opt-Out Compliance:** Inbound `STOP`, `UNSUBSCRIBE`, `CANCEL`, `OPT OUT`, `QUIT` immediately opt out & blacklist the contact and cancel any pending queued messages for them.
   - **Duplicate Prevention:** SHA-256 deduplication keys per campaign and configurable time-window.
   - **Hard-Bounded Quotas:** Daily limit (max 250, default 50), hourly limit (max 40, default 15), minimum interval (min 10s, default 15s), max campaign size (max 200, default 50), single active campaign lock.
   - **Automatic Safety Halt:** Automatically halts all outgoing queues when restriction/auth errors or consecutive delivery failures exceed threshold; requires explicit administrator review notes before resuming. Never switches accounts or bypasses restrictions.

3. **Automation Features**
   - Automatic Welcome Message (first inbound message from opted-in contacts).
   - Business-Hours Auto-Response (timezone, active days, start/end times, per-contact cooldown).
   - Keyword-Based Auto-Replies & Customer Support Rules.
   - Transactional Notifications (Order Confirmation, Appointment Reminder, Support Update) via Dashboard or authenticated webhook (`POST /api/automations/trigger/:type` with `x-api-key` or JWT).

4. **Media, Contacts, Templates & Queue**
   - Supports text, images (`JPG/PNG/WEBP`), PDFs, and documents (`DOC/DOCX/XLSX/TXT`).
   - CSV contact import with mandatory explicit opt-in confirmation checkbox.
   - Personalized `{{variable}}` templates (`{{name}}`, `{{order_id}}`, `{{date}}`, etc.).
   - Persistent PostgreSQL-backed deployment queue with Pause / Resume / Cancel / Retry and conservative crash recovery.
   - Encrypted PostgreSQL backups in private object storage.

---

## Staging deployment

The staging backend requires an isolated PostgreSQL database and Redis instance, private object storage, and Meta's test-number credentials. The existing local SQLite database and WhatsApp Web.js session are not used or modified by the staging runtime. Do not copy production credentials or activate the existing business number.

See [deployment/STAGING.md](./deployment/STAGING.md) for hosting configuration, database and media snapshot migration, tests, backup/restore, and rollback instructions. Staging and production deployment are separate actions; this repository change does not deploy or connect any service.

## Gemini AI Customer Service

The authenticated **AI Customer Chat** page lets administrators test the assistant. Inbound Gemini replies require `GEMINI_API_KEY` and the separate, disabled-by-default inbound-AI automation setting to be enabled; eligible inquiries then pass consent, blacklist, and safety checks before a durable reply is queued. If Gemini is unavailable, keyword automations remain available.

The assistant uses relevant active automation rules and saved templates in the application database as its business-data source. Product prices and pack sizes currently live in those rule responses; inventory, order status, delivery charges, and other facts are not backed by a live system, so the assistant must ask the Esha team to confirm them instead of guessing. Conversation messages are kept separately per WhatsApp sender or dashboard user, limited to 20 messages, and deleted after 30 days. Gemini requests use `store: false`; the API key remains on the backend.

After copying `backend\.env.example` to `backend\.env`, set:

```env
GEMINI_API_KEY=your_google_ai_studio_api_key
GEMINI_MODEL=gemini-4-neon
```

Install the backend SDK dependency and run the existing app:

```powershell
npm install --prefix backend
npm run dev:backend
npm run dev:frontend
```

The AI test page is available at `http://localhost:3000/ai` after signing in. Without a configured key, existing WhatsApp keyword automations continue to work, but Gemini chat is unavailable.

## Meta WhatsApp Cloud API Webhooks

The backend exposes `GET` and `POST /api/webhooks/whatsapp`. Configure `META_VERIFY_TOKEN` and `META_APP_SECRET` in the backend secret manager, and keep `WHATSAPP_PROVIDER=cloud_api`, `WHATSAPP_MODE=test`, and `META_TEST_NUMBER_CONFIRMED=false` until the configured phone ID is verified as Meta's test number. The GET route performs Meta's `subscribe` challenge check; the POST route verifies `X-Hub-Signature-256` against the exact raw request body before accepting events. Incoming message IDs are durably deduplicated in PostgreSQL before the API acknowledges Meta.

The deployment implementation includes durable Cloud API webhook deduplication, a persistent PostgreSQL worker, test-recipient-restricted outbound sending, and the existing consent/opt-out/safety checks. The current local SQLite/WhatsApp Web.js deployment remains separate and unchanged. See [the staging deployment guide](./deployment/STAGING.md) for staging-only setup, migration and verification steps. No services are deployed or connected by this repository change.
