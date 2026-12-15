const config = require('../config/env');

let instance = null;

function getWhatsAppProvider() {
  if (!instance) {
    if (config.whatsappProvider === 'cloud_api') {
      const CloudApiProvider = require('./CloudApiProvider');
      instance = new CloudApiProvider();
    } else if (config.whatsappProvider === 'web_js') {
      const WhatsAppWebProvider = require('./WhatsAppWebProvider');
      instance = new WhatsAppWebProvider();
    } else {
      throw new Error(`Unsupported WhatsApp provider: ${config.whatsappProvider}`);
    }
  }
  return instance;
}

module.exports = {
  getWhatsAppProvider
};
