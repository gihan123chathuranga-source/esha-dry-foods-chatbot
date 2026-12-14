const WhatsAppProvider = require('./WhatsAppProvider');
const metaWebhookService = require('../services/metaWebhookService');

/**
 * Cloud API inbound webhook adapter. Outbound Cloud API messaging is not implemented yet.
 */
class CloudApiProviderStub extends WhatsAppProvider {
  constructor() {
    super('cloud_api');
    this.status = 'not_configured';
  }

  async initialize() {
    this.status = 'not_configured';
    this.emit('status', this.getStatus());
    return this.getStatus();
  }

  async disconnect() {
    return this.getStatus();
  }

  async logout() {
    return this.getStatus();
  }

  async shutdown() {
    return;
  }

  processWebhook(payload, rawBody) {
    return metaWebhookService.processWebhookPayload(payload, rawBody);
  }

  getStatus() {
    return {
      provider: 'cloud_api',
      isUnofficial: false,
      status: 'not_configured',
      qrDataUrl: null,
      account: null,
      lastError: 'Cloud API inbound webhooks are supported; outbound messaging is not configured.',
      reconnectAttempts: 0,
      compatibilityNotice:
        'Official WhatsApp Business Platform (Cloud API) webhook receiver is enabled; outbound messaging is not implemented.'
    };
  }

  async isRegisteredUser() {
    throw new Error('Cloud API adapter is a migration stub.');
  }

  async sendMessage() {
    throw new Error('Cloud API adapter is a migration stub.');
  }

  async sendMedia() {
    throw new Error('Cloud API adapter is a migration stub.');
  }
}

module.exports = CloudApiProviderStub;
