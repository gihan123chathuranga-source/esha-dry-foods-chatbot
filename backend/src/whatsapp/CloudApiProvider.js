const WhatsAppProvider = require('./WhatsAppProvider');
const config = require('../config/env');
const metaWebhookService = require('../services/metaWebhookService');
const objectStorageService = require('../services/objectStorageService');
const { normalizePhone } = require('../utils/phone');

class CloudApiProvider extends WhatsAppProvider {
  constructor({ fetchImpl = globalThis.fetch } = {}) {
    super('cloud_api');
    this.fetchImpl = fetchImpl;
    this.status = 'ready';
  }

  async initialize() {
    if (config.whatsappProvider !== 'cloud_api' || config.whatsappMode !== 'test') {
      throw new Error('WhatsApp Cloud API is restricted to the configured test environment');
    }
    this.status = 'ready';
    this.emit('status', this.getStatus());
    return this.getStatus();
  }

  async disconnect() {
    return this.getStatus();
  }

  async logout() {
    return this.getStatus();
  }

  async shutdown() {}

  processWebhook(payload, rawBody) {
    return metaWebhookService.processWebhookPayload(payload, rawBody);
  }

  getStatus() {
    const configured = Boolean(
      config.metaAccessToken &&
      config.metaPhoneNumberId &&
      config.metaApiVersion &&
      config.metaTestNumberConfirmed &&
      config.metaTestRecipients.length
    );
    return {
      provider: 'cloud_api',
      isUnofficial: false,
      status: configured ? this.status : 'not_configured',
      qrDataUrl: null,
      account: configured ? { platform: 'Meta WhatsApp Cloud API test number' } : null,
      lastError: configured ? '' : 'Meta WhatsApp Cloud API test credentials are not configured.',
      reconnectAttempts: 0,
      compatibilityNotice: 'Using the official Meta WhatsApp Cloud API test number. The existing WhatsApp Web session is not connected.'
    };
  }

  _assertAllowedTestRecipient(phone) {
    if (
      config.whatsappMode !== 'test' ||
      config.whatsappProvider !== 'cloud_api' ||
      !config.metaTestNumberConfirmed
    ) {
      throw new Error('Outbound WhatsApp is disabled outside the Meta test-number environment');
    }
    const normalized = normalizePhone(phone);
    const allowlist = config.metaTestRecipients.map(normalizePhone).filter(Boolean);
    if (!normalized || !allowlist.includes(normalized)) {
      throw new Error('Recipient is not on the configured Meta test-recipient allowlist');
    }
    if (!config.metaAccessToken || !config.metaPhoneNumberId || !config.metaApiVersion) {
      throw new Error('Meta WhatsApp Cloud API test credentials are not configured');
    }
    return normalized;
  }

  _endpoint(resource) {
    const version = config.metaApiVersion;
    if (!/^v\d+\.\d+$/.test(version)) {
      throw new Error('META_API_VERSION must be configured as a version in the form vN.N');
    }
    return `https://graph.facebook.com/${version}/${resource}`;
  }

  async _request(url, options) {
    const response = await this.fetchImpl(url, {
      ...options,
      signal: options.signal || AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${config.metaAccessToken}`,
        ...(options.headers || {})
      }
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const message = payload?.error?.message || `Meta Graph API request failed (${response.status})`;
      const error = new Error(message);
      error.statusCode = response.status;
      error.metaErrorCode = payload?.error?.code;
      error.deliveryOutcome = response.status >= 500 ? 'uncertain' : 'rejected';
      throw error;
    }
    return payload;
  }

  async sendMessage(phone, text) {
    const recipient = this._assertAllowedTestRecipient(phone);
    const response = await this._request(this._endpoint(`${config.metaPhoneNumberId}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: { preview_url: false, body: String(text || '') }
      })
    });
    const messageId = response?.messages?.[0]?.id;
    if (typeof messageId !== 'string' || !messageId) {
      throw new Error('Meta accepted the request without returning a message ID');
    }
    return { messageId, timestamp: new Date().toISOString() };
  }

  async sendMedia(phone, objectKey, { caption = '', filename = '', mediaType = 'document' } = {}) {
    const recipient = this._assertAllowedTestRecipient(phone);
    const stored = await objectStorageService.getObjectBuffer(objectKey);
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', stored.contentType);
    form.set('file', new Blob([stored.body], { type: stored.contentType }), filename || 'attachment');
    const uploaded = await this._request(this._endpoint(`${config.metaPhoneNumberId}/media`), {
      method: 'POST',
      body: form
    });
    if (typeof uploaded?.id !== 'string' || !uploaded.id) {
      throw new Error('Meta media upload did not return a media ID');
    }

    const type = mediaType === 'image' ? 'image' : 'document';
    const attachment = { id: uploaded.id };
    if (caption) attachment.caption = String(caption);
    if (type === 'document' && filename) attachment.filename = filename;
    const response = await this._request(this._endpoint(`${config.metaPhoneNumberId}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type,
        [type]: attachment
      })
    });
    const messageId = response?.messages?.[0]?.id;
    if (typeof messageId !== 'string' || !messageId) {
      throw new Error('Meta accepted the media request without returning a message ID');
    }
    return { messageId, timestamp: new Date().toISOString() };
  }

  async isRegisteredUser(phone) {
    const normalized = normalizePhone(phone);
    return Boolean(normalized && config.metaTestRecipients.map(normalizePhone).includes(normalized));
  }
}

module.exports = CloudApiProvider;
