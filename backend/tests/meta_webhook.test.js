const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-webhook-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
process.env.LOG_DIR = path.join(tmpDir, 'logs');
process.env.WHATSAPP_DATA_DIR = path.join(tmpDir, 'wa-auth');

const config = require('../src/config/env');
config.metaVerifyToken = 'test-verify-token';
config.metaAppSecret = 'test-meta-app-secret';
config.whatsappProvider = 'cloud_api';
config.geminiApiKey = '';
const { initDatabase, getDb, closeDatabase } = require('../src/db/database');

describe('Meta WhatsApp Cloud API webhooks', () => {
  let server;
  let baseUrl;

  before(async () => {
    initDatabase(process.env.DB_PATH);
    server = require('../src/server').createApp().listen(0);
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('verifies Meta subscriptions with the configured token and returns the challenge', async () => {
    const accepted = await fetch(
      `${baseUrl}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=challenge-123`
    );
    assert.equal(accepted.status, 200);
    assert.equal(await accepted.text(), 'challenge-123');

    const rejected = await fetch(
      `${baseUrl}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge-123`
    );
    assert.equal(rejected.status, 403);
  });

  it('fails closed when Meta verification credentials are missing', async () => {
    const verifyToken = config.metaVerifyToken;
    const appSecret = config.metaAppSecret;
    try {
      config.metaVerifyToken = '';
      const verification = await fetch(
        `${baseUrl}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=challenge-123`
      );
      assert.equal(verification.status, 503);

      config.metaAppSecret = '';
      const event = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] })
      });
      assert.equal(event.status, 503);
    } finally {
      config.metaVerifyToken = verifyToken;
      config.metaAppSecret = appSecret;
    }
  });

  it('rejects invalid signatures without storing webhook messages', async () => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const response = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) },
      body
    });
    assert.equal(response.status, 401);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS count FROM whatsapp_webhook_events').get().count, 0);
  });

  it('records each inbound message once and does not enqueue automated replies', async () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: 'test-waba',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            contacts: [{ wa_id: '94770000123', profile: { name: 'Webhook Customer' } }],
            messages: [{
              from: '94770000123',
              id: 'wamid.test-message-001',
              timestamp: '1797250000',
              type: 'text',
              text: { body: 'Hello from Meta' }
            }]
          }
        }]
      }]
    };
    const body = JSON.stringify(payload);
    const signature = `sha256=${crypto.createHmac('sha256', config.metaAppSecret).update(body).digest('hex')}`;

    const sendWebhook = () => fetch(`${baseUrl}/api/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
      body
    });

    const first = await sendWebhook();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).processed, 1);
    const duplicate = await sendWebhook();
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicates, 1);

    const history = getDb().prepare(
      `SELECT phone, contact_name, body, whatsapp_message_id
       FROM message_history WHERE whatsapp_message_id = ?`
    ).all('wamid.test-message-001');
    assert.equal(history.length, 1);
    assert.equal(history[0].phone, '94770000123');
    assert.equal(history[0].contact_name, 'Webhook Customer');
    assert.equal(history[0].body, 'Hello from Meta');
    assert.equal(
      getDb().prepare('SELECT COUNT(*) AS count FROM message_queue').get().count,
      0
    );
  });
});
