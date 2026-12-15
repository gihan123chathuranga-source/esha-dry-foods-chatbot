const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';

const config = require('../src/config/env');
const CloudApiProvider = require('../src/whatsapp/CloudApiProvider');

function createTestProvider(fetchImpl) {
  const previous = {
    provider: config.whatsappProvider,
    mode: config.whatsappMode,
    confirmed: config.metaTestNumberConfirmed,
    recipients: config.metaTestRecipients,
    accessToken: config.metaAccessToken,
    phoneId: config.metaPhoneNumberId,
    version: config.metaApiVersion
  };
  config.whatsappProvider = 'cloud_api';
  config.whatsappMode = 'test';
  config.metaTestNumberConfirmed = true;
  config.metaTestRecipients = ['15550000000'];
  config.metaAccessToken = 'test-only-token';
  config.metaPhoneNumberId = 'test-phone-number-id';
  config.metaApiVersion = 'v99.0';

  return {
    provider: new CloudApiProvider({ fetchImpl }),
    restore() {
      config.whatsappProvider = previous.provider;
      config.whatsappMode = previous.mode;
      config.metaTestNumberConfirmed = previous.confirmed;
      config.metaTestRecipients = previous.recipients;
      config.metaAccessToken = previous.accessToken;
      config.metaPhoneNumberId = previous.phoneId;
      config.metaApiVersion = previous.version;
    }
  };
}

describe('Meta Cloud API delivery outcome classification', () => {
  it('marks server failures as uncertain so the worker will not retry a possibly delivered message', async () => {
    const testContext = createTestProvider(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'Temporary provider failure' } })
    }));

    try {
      await assert.rejects(
        testContext.provider.sendMessage('15550000000', 'Isolated test message'),
        (error) => {
          assert.equal(error.deliveryOutcome, 'uncertain');
          return true;
        }
      );
    } finally {
      testContext.restore();
    }
  });

  it('marks client rejections as definitive instead of retrying them', async () => {
    const testContext = createTestProvider(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'Invalid test request' } })
    }));

    try {
      await assert.rejects(
        testContext.provider.sendMessage('15550000000', 'Isolated test message'),
        (error) => {
          assert.equal(error.deliveryOutcome, 'rejected');
          return true;
        }
      );
    } finally {
      testContext.restore();
    }
  });
});
