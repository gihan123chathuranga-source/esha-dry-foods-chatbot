const EventEmitter = require('node:events');

/**
 * Modular WhatsApp provider interface.
 * Allows swapping WhatsApp Web.js (unofficial) for the official WhatsApp Business Cloud API
 * without changing queue, safety, or automation services.
 */
class WhatsAppProvider extends EventEmitter {
  constructor(name) {
    super();
    this.providerName = name;
  }

  async initialize() {
    throw new Error('initialize() not implemented');
  }

  async disconnect() {
    throw new Error('disconnect() not implemented');
  }

  async logout() {
    throw new Error('logout() not implemented');
  }

  getStatus() {
    throw new Error('getStatus() not implemented');
  }

  async sendMessage(_phone, _text) {
    throw new Error('sendMessage() not implemented');
  }

  async sendMedia(_phone, _filePath, _options) {
    throw new Error('sendMedia() not implemented');
  }

  async isRegisteredUser(_phone) {
    throw new Error('isRegisteredUser() not implemented');
  }
}

module.exports = WhatsAppProvider;
