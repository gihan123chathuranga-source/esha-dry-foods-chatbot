const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const config = require('../src/config/env');
const CloudApiProvider = require('../src/whatsapp/CloudApiProvider');

describe('Meta WhatsApp Cloud API test-number provider', () => {
  it('sends only to an allowlisted test recipient through the configured test phone ID', async () => {
    const previous = {
      provider: config.whatsappProvider,
      mode: config.whatsappMode,
      confirmed: config.metaTestNumberConfirmed,
      recipients: config.metaTestRecipients,
      accessToken: config.metaAccessToken,
      phoneId: config.metaPhoneNumberId,
      version: config.metaApiVersion
    };
    const requests = [];
    try {
      config.whatsappProvider = 'cloud_api';
      config.whatsappMode = 'test';
      config.metaTestNumberConfirmed = true;
      config.metaTestRecipients = ['94770000197'];
      config.metaAccessToken = 'test-only-token';
      config.metaPhoneNumberId = 'test-phone-number-id';
      config.metaApiVersion = 'v99.0';

      const provider = new CloudApiProvider({
        fetchImpl: async (url, options) => {
          requests.push({ url, options });
          return {
            ok: true,
            status: 200,
            json: async () => ({ messages: [{ id: 'wamid.test-only' }] })
          };
        }
      });

      const result = await provider.sendMessage('94770000197', 'Isolated test message');
      assert.equal(result.messageId, 'wamid.test-only');
      assert.equal(requests.length, 1);
      assert.match(requests[0].url, /\/v99\.0\/test-phone-number-id\/messages$/);
      assert.equal(JSON.parse(requests[0].options.body).to, '94770000197');
      assert.equal(provider.getStatus().account.phone, undefined);
    } finally {
      config.whatsappProvider = previous.provider;
      config.whatsappMode = previous.mode;
      config.metaTestNumberConfirmed = previous.confirmed;
      config.metaTestRecipients = previous.recipients;
      config.metaAccessToken = previous.accessToken;
      config.metaPhoneNumberId = previous.phoneId;
      config.metaApiVersion = previous.version;
    }
  });

  it('rejects unallowlisted recipients without making an HTTP request', async () => {
    const previous = {
      provider: config.whatsappProvider,
      mode: config.whatsappMode,
      confirmed: config.metaTestNumberConfirmed,
      recipients: config.metaTestRecipients,
      accessToken: config.metaAccessToken,
      phoneId: config.metaPhoneNumberId,
      version: config.metaApiVersion
    };
    let requests = 0;
    try {
      config.whatsappProvider = 'cloud_api';
      config.whatsappMode = 'test';
      config.metaTestNumberConfirmed = true;
      config.metaTestRecipients = ['94770000197'];
      config.metaAccessToken = 'test-only-token';
      config.metaPhoneNumberId = 'test-phone-number-id';
      config.metaApiVersion = 'v99.0';
      const provider = new CloudApiProvider({
        fetchImpl: async () => {
          requests += 1;
          throw new Error('Unexpected request');
        }
      });

      await assert.rejects(
        provider.sendMessage('15550000000', 'Must not leave the test allowlist'),
        /not on the configured Meta test-recipient allowlist/
      );
      assert.equal(requests, 0);
    } finally {
      config.whatsappProvider = previous.provider;
      config.whatsappMode = previous.mode;
      config.metaTestNumberConfirmed = previous.confirmed;
      config.metaTestRecipients = previous.recipients;
      config.metaAccessToken = previous.accessToken;
      config.metaPhoneNumberId = previous.phoneId;
      config.metaApiVersion = previous.version;
    }
  });
});
