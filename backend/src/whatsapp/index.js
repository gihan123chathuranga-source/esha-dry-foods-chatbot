const config = require('../config/env');
const WhatsAppWebProvider = require('./WhatsAppWebProvider');
const CloudApiProviderStub = require('./CloudApiProviderStub');

let instance = null;

function getWhatsAppProvider() {
  if (!instance) {
    instance =
      config.whatsappProvider === 'cloud_api'
        ? new CloudApiProviderStub()
        : new WhatsAppWebProvider();
  }
  return instance;
}

module.exports = {
  getWhatsAppProvider
};
