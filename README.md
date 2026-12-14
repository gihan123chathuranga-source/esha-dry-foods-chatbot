# WhatsApp Auto Message Management System

A safety-first, consent-enforced WhatsApp Auto Message Management System built with **Node.js**, **Express**, **Socket.IO**, **WhatsApp Web.js**, **Next.js**, **Tailwind CSS**, and **SQLite** (`node:sqlite`).

> **CRITICAL WHATSAPP COMPATIBILITY & SAFETY NOTICE**
> - **WhatsApp Web.js is an unofficial integration.** No sending rate, interval, or protective limit guarantees that an account will never be restricted or banned.
> - **Protective Limits:** Daily/hourly quotas, minimum intervals, and max campaign sizes are protective application controls — **NOT** WhatsApp-approved sending rates.
> - **Production Recommendation:** For official business messaging at scale, migrate to the **WhatsApp Business Platform (Cloud API)**. This codebase uses a modular `WhatsAppProvider` interface (`backend/src/whatsapp/WhatsAppProvider.js`) with a ready `CloudApiProviderStub.js` for clean migration.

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
   - Persistent SQLite-backed queue with Pause / Resume / Cancel / Retry and crash recovery.
   - Online SQLite backups via `VACUUM INTO` + manual download.

---

## Quick Windows Installation & Startup

### Prerequisites
- **Node.js 24+** (uses built-in `node:sqlite`, so no Python/C++ build tools are required!)
- **Google Chrome** or **Microsoft Edge** installed (automatically detected by Puppeteer).

### Setup & Run
1. Run `setup-windows.bat` (or run manually):
   ```powershell
   copy backend\.env.example backend\.env
   copy frontend\.env.local.example frontend\.env.local
   npm run setup
   npm run build:frontend
   ```
2. Start both services:
   ```powershell
   .\start.bat
   ```
   - Frontend Dashboard: `http://localhost:3000`
   - Backend API & Socket.IO: `http://localhost:4000`
3. Open `http://localhost:3000` in your browser:
   - Complete the **Initial Admin Setup** screen to create your administrator account.
   - Go to **QR & Connection** and click **Connect / Generate QR** to link WhatsApp.

## Gemini AI Customer Service

The authenticated **AI Customer Chat** page lets administrators test the assistant. When `GEMINI_API_KEY` is configured, eligible incoming WhatsApp inquiries are also answered by Gemini after the existing opt-out, consent, business-hours, and safety checks. If Gemini is unavailable, the existing keyword automations remain the fallback.

The assistant uses relevant active automation rules and saved templates in SQLite as its business-data source. Product prices and pack sizes currently live in those rule responses; inventory, order status, delivery charges, and other facts are not backed by a live system, so the assistant must ask the Esha team to confirm them instead of guessing. Conversation messages are kept separately per WhatsApp sender or dashboard user, limited to 20 messages, and deleted after 30 days. Gemini requests use `store: false`; the API key remains on the backend.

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

The backend exposes `GET` and `POST /api/webhooks/whatsapp`. Configure `META_VERIFY_TOKEN` and `META_APP_SECRET` in `backend\.env`, and set `WHATSAPP_PROVIDER=cloud_api`. The GET route performs Meta's `subscribe` challenge check; the POST route verifies `X-Hub-Signature-256` against the exact raw request body before accepting events. Incoming message IDs are stored with a SQLite uniqueness constraint so webhook retries do not duplicate `message_history` rows.

This receiver only records incoming message events. It does not enqueue WhatsApp replies, invoke Gemini, or implement outbound Cloud API sending. In Meta's app dashboard, use the public HTTPS callback URL `https://<your-public-domain>/api/webhooks/whatsapp` and enter the same `META_VERIFY_TOKEN`. The project has no configured public domain or HTTPS hosting, so the exact full callback URL depends on your deployment; `localhost` is not reachable by Meta.
