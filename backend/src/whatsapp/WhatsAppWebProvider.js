const fs = require('node:fs');
const path = require('node:path');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const WhatsAppProvider = require('./WhatsAppProvider');
const config = require('../config/env');
const { getDb } = require('../db/database');
const { encryptText, decryptText } = require('../utils/crypto');
const { toWhatsAppId, normalizePhone } = require('../utils/phone');
const { logActivity } = require('../services/activityService');

function detectBrowserExecutable() {
  if (config.puppeteerExecutablePath && fs.existsSync(config.puppeteerExecutablePath)) {
    return config.puppeteerExecutablePath;
  }
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

class WhatsAppWebProvider extends WhatsAppProvider {
  constructor() {
    super('web_js');
    this.client = null;
    this.status = 'disconnected'; // disconnected | initializing | qr_required | authenticated | ready | error
    this.qrRaw = null;
    this.qrDataUrl = null;
    this.accountInfo = null;
    this.lastError = '';
    this.manualDisconnect = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.isShuttingDown = false;
  }

  _persistEncryptedSessionInfo(info) {
    try {
      const encrypted = encryptText(JSON.stringify(info || {}));
      getDb()
        .prepare(
          `INSERT INTO session_metadata (provider, encrypted_payload, updated_at)
           VALUES ('web_js', ?, datetime('now'))
           ON CONFLICT(provider) DO UPDATE SET encrypted_payload = excluded.encrypted_payload, updated_at = datetime('now')`
        )
        .run(encrypted);
    } catch {
      // non-fatal
    }
  }

  _readEncryptedSessionInfo() {
    try {
      const row = getDb()
        .prepare('SELECT encrypted_payload FROM session_metadata WHERE provider = ?')
        .get('web_js');
      if (!row?.encrypted_payload) return null;
      const json = decryptText(row.encrypted_payload);
      return json ? JSON.parse(json) : null;
    } catch {
      return null;
    }
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this._authWatchdog) {
      clearTimeout(this._authWatchdog);
      this._authWatchdog = null;
    }
  }

  _emitState() {
    this.emit('status', this.getStatus());
  }

  _scheduleReconnect(reason) {
    if (this.manualDisconnect || this.isShuttingDown) return;
    if (this.reconnectTimer) return;

    this.reconnectAttempts += 1;
    const delaySec = Math.min(5 * Math.pow(2, this.reconnectAttempts - 1), 120);
    logActivity('warn', 'whatsapp', `Scheduling auto-reconnect in ${delaySec}s (${reason})`, {
      attempt: this.reconnectAttempts
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect && !this.isShuttingDown) {
        this.initialize().catch((err) => {
          logActivity('error', 'whatsapp', `Reconnect failed: ${err.message}`);
        });
      }
    }, delaySec * 1000);
  }

  async initialize() {
    if (this.client && ['initializing', 'qr_required', 'authenticated', 'ready'].includes(this.status)) {
      return this.getStatus();
    }

    this._clearReconnectTimer();
    this.manualDisconnect = false;
    this.status = 'initializing';
    this.lastError = '';
    this.qrRaw = null;
    this.qrDataUrl = null;
    this._emitState();

    const executablePath = detectBrowserExecutable();
    const puppeteerOptions = {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run'
      ]
    };
    if (executablePath) {
      puppeteerOptions.executablePath = executablePath;
    }

    this.client = new Client({
      authStrategy: new LocalAuth({
        clientId: 'primary-session',
        dataPath: config.whatsappDataDir
      }),
      puppeteer: puppeteerOptions
    });

    this.client.on('qr', async (qr) => {
      this.status = 'qr_required';
      this.qrRaw = qr;
      try {
        this.qrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
      } catch {
        this.qrDataUrl = null;
      }
      logActivity('info', 'whatsapp', 'QR Code generated; waiting for user scan');
      this._emitState();
    });

    this.client.on('authenticated', () => {
      this.status = 'authenticated';
      this.qrRaw = null;
      this.qrDataUrl = null;
      this.reconnectAttempts = 0;
      logActivity('info', 'whatsapp', 'WhatsApp session authenticated');
      this._emitState();

      // Watchdog: if WhatsApp Web hangs in 'authenticated' without firing 'ready', recover automatically
      if (this._authWatchdog) clearTimeout(this._authWatchdog);
      this._authWatchdog = setTimeout(async () => {
        if (this.status === 'authenticated' && !this.isShuttingDown) {
          logActivity('warn', 'whatsapp', 'WhatsApp session stayed in authenticated state too long; restarting client...');
          try {
            await this.client?.destroy();
          } catch {
            // ignore
          }
          this.client = null;
          this.status = 'disconnected';
          this._emitState();
          this._scheduleReconnect('auth_ready_timeout');
        }
      }, 35000);
    });

    this.client.on('auth_failure', (msg) => {
      this.status = 'error';
      this.lastError = `Authentication failure: ${msg}`;
      this.qrRaw = null;
      this.qrDataUrl = null;
      logActivity('safety', 'whatsapp', `WhatsApp auth_failure: ${msg}`);
      this.emit('auth_failure', msg);
      this._emitState();
    });

    this.client.on('ready', async () => {
      if (this._authWatchdog) {
        clearTimeout(this._authWatchdog);
        this._authWatchdog = null;
      }
      this.status = 'ready';
      this.qrRaw = null;
      this.qrDataUrl = null;
      this.reconnectAttempts = 0;
      this.lastError = '';
      this.readyAtEpoch = Math.floor(Date.now() / 1000) - 5;

      const info = this.client?.info || {};
      this.accountInfo = {
        pushname: info.pushname || 'WhatsApp User',
        phone: normalizePhone(info.wid?.user || '') || '',
        platform: info.platform || 'web'
      };
      this._persistEncryptedSessionInfo({
        phone: this.accountInfo.phone,
        pushname: this.accountInfo.pushname,
        lastReadyAt: new Date().toISOString()
      });

      logActivity('info', 'whatsapp', `WhatsApp connected and ready (${this.accountInfo.pushname})`, {
        phone: this.accountInfo.phone
      });
      this._emitState();
    });

    this.client.on('disconnected', async (reason) => {
      const reasonStr = String(reason || 'UNKNOWN');
      this.status = 'disconnected';
      this.qrRaw = null;
      this.qrDataUrl = null;
      this.lastError = `Disconnected: ${reasonStr}`;
      logActivity('warn', 'whatsapp', `WhatsApp disconnected: ${reasonStr}`);

      try {
        await this.client?.destroy();
      } catch {
        // ignore cleanup error
      }
      this.client = null;
      this._emitState();
      this.emit('disconnected', reasonStr);

      if (reasonStr.toUpperCase() !== 'LOGOUT') {
        this._scheduleReconnect(reasonStr);
      }
    });

    this.client.on('message_create', async (msg) => {
      // Allow testing via "Message Yourself" (from === to), while ignoring normal outbound messages you send to others
      const isSelfChat = Boolean(msg.from && msg.to && msg.from === msg.to);
      if (msg.fromMe && !isSelfChat) {
        return;
      }
      if (!msg.from || msg.from.endsWith('@g.us') || msg.from === 'status@broadcast') {
        return;
      }
      if (!msg.body || !String(msg.body).trim()) {
        return;
      }
      if (msg.timestamp && this.readyAtEpoch && msg.timestamp < this.readyAtEpoch) {
        return;
      }

      const msgId = msg.id?._serialized || '';
      if (msgId) {
        try {
          const alreadySentBySystem = getDb()
            .prepare(`SELECT id FROM message_history WHERE whatsapp_message_id = ? LIMIT 1`)
            .get(msgId);
          if (alreadySentBySystem) {
            return;
          }
        } catch {
          // ignore
        }
      }

      let resolvedPhone = normalizePhone(msg.from);
      if (msg.from.endsWith('@lid')) {
        try {
          const mapped = await this.client.getContactLidAndPhone([msg.from]);
          const pn = mapped?.[0]?.pn;
          if (pn) {
            resolvedPhone = normalizePhone(pn) || resolvedPhone;
          }
        } catch {
          // fallback below
        }
        if (!resolvedPhone || msg.from.startsWith(resolvedPhone)) {
          try {
            const c = await msg.getContact();
            if (c?.number) {
              resolvedPhone = normalizePhone(c.number) || resolvedPhone;
            }
          } catch {
            // keep fallback
          }
        }
      }

      this.emit('inbound_message', {
        id: msgId,
        from: resolvedPhone,
        body: msg.body || '',
        hasMedia: Boolean(msg.hasMedia),
        timestamp: msg.timestamp ? new Date(msg.timestamp * 1000).toISOString() : new Date().toISOString()
      });
    });

    try {
      await this.client.initialize();
    } catch (err) {
      this.status = 'error';
      this.lastError = err.message || 'Failed to initialize WhatsApp Web client';
      logActivity('error', 'whatsapp', `WhatsApp initialization error: ${this.lastError}`);
      this.client = null;
      this._emitState();
      this._scheduleReconnect('init_error');
    }

    return this.getStatus();
  }

  async disconnect() {
    this.manualDisconnect = true;
    this._clearReconnectTimer();
    if (this.client) {
      try {
        await this.client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.status = 'disconnected';
    this.qrRaw = null;
    this.qrDataUrl = null;
    logActivity('info', 'whatsapp', 'WhatsApp disconnected manually by administrator');
    this._emitState();
    return this.getStatus();
  }

  async logout() {
    this.manualDisconnect = true;
    this._clearReconnectTimer();
    if (this.client) {
      try {
        await this.client.logout();
      } catch {
        // ignore
      }
      try {
        await this.client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.status = 'disconnected';
    this.accountInfo = null;
    this.qrRaw = null;
    this.qrDataUrl = null;
    logActivity('warn', 'whatsapp', 'WhatsApp session logged out');
    this._emitState();
    return this.getStatus();
  }

  async shutdown() {
    this.isShuttingDown = true;
    this.manualDisconnect = true;
    this._clearReconnectTimer();
    if (this.client) {
      try {
        await this.client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.status = 'disconnected';
  }

  getStatus() {
    const saved = this._readEncryptedSessionInfo();
    // Never expose raw session credentials or LocalAuth tokens
    return {
      provider: this.providerName,
      isUnofficial: true,
      status: this.status,
      qrDataUrl: this.status === 'qr_required' ? this.qrDataUrl : null,
      account: this.accountInfo || (saved ? { pushname: saved.pushname, phone: saved.phone, cached: true } : null),
      lastError: this.lastError,
      reconnectAttempts: this.reconnectAttempts,
      compatibilityNotice:
        'Using WhatsApp Web.js (unofficial). For production business messaging, migrate to the official WhatsApp Business Cloud API.'
    };
  }

  async isRegisteredUser(phone) {
    if (!this.client || this.status !== 'ready') {
      throw new Error('WhatsApp client is not ready');
    }
    const waId = toWhatsAppId(phone);
    if (!waId) return false;
    return Boolean(await this.client.isRegisteredUser(waId));
  }

  async sendMessage(phone, text) {
    if (!this.client || this.status !== 'ready') {
      throw new Error('WhatsApp client is not connected/ready');
    }
    const waId = toWhatsAppId(phone);
    if (!waId) {
      throw new Error('Invalid recipient phone number');
    }

    const registered = await this.client.isRegisteredUser(waId);
    if (!registered) {
      throw new Error(`Recipient ${phone} is not registered on WhatsApp`);
    }

    const sent = await this.client.sendMessage(waId, text);
    return {
      messageId: sent?.id?._serialized || '',
      timestamp: new Date().toISOString()
    };
  }

  async sendMedia(phone, filePath, { caption = '', filename = '' } = {}) {
    if (!this.client || this.status !== 'ready') {
      throw new Error('WhatsApp client is not connected/ready');
    }
    const waId = toWhatsAppId(phone);
    if (!waId) {
      throw new Error('Invalid recipient phone number');
    }
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('Attachment file not found on server');
    }

    const registered = await this.client.isRegisteredUser(waId);
    if (!registered) {
      throw new Error(`Recipient ${phone} is not registered on WhatsApp`);
    }

    const media = MessageMedia.fromFilePath(filePath);
    if (filename) {
      media.filename = filename;
    }

    const sent = await this.client.sendMessage(waId, media, {
      caption: caption || undefined
    });
    return {
      messageId: sent?.id?._serialized || '',
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = WhatsAppWebProvider;
