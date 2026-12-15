const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const { createPostgresTestDatabase } = require('./helpers/postgres');
const { getDb, closeDatabase } = require('../src/db/postgres');
const config = require('../src/config/env');
config.geminiApiKey = '';
const safetyService = require('../src/services/safetyService');
const queueService = require('../src/services/queueService');
const automationService = require('../src/services/automationService');
const backupService = require('../src/services/backupService');

describe('Safety Engine, Queue & Automations', () => {
  before(async () => {
    await createPostgresTestDatabase();
    await getDb()
      .prepare(
        `INSERT INTO templates (name, category, content)
         VALUES ('Order Confirmation Test', 'order_confirmation', 'Hi {{name}}, order {{order_id}} confirmed.')`
      )
      .run();
    await getDb()
      .prepare(
        `INSERT INTO automation_rules
         (name, trigger_type, keywords, response_template, is_active)
         VALUES ('Test support rule', 'support', '["help","support"]', 'Support received.', 1)`
      )
      .run();
  });

  after(async () => {
    await closeDatabase();
  });

  it('enforces hard safety bounds on limits', async () => {
    const updated = await safetyService.updateSafetyLimits({
      daily_limit: 999999,
      hourly_limit: 500,
      min_interval_seconds: 0,
      max_campaign_size: 10000
    });
    assert.equal(updated.daily_limit, 250);
    assert.equal(updated.hourly_limit, 40);
    assert.equal(updated.min_interval_seconds, 10);
    assert.equal(updated.max_campaign_size, 200);
  });

  it('requires explicit opt-in consent and blocks blacklisted/pending contacts', async () => {
    const db = getDb();
    await db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Alice OptedIn', '15551234567', 'opted_in', 0);
    await db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Bob Pending', '15551234568', 'pending', 0);
    await db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Charlie Blacklisted', '15551234569', 'opted_in', 1);

    const r1 = await queueService.enqueueMessage({ phone: '15551234567', body: 'Hello {{name}}' });
    assert.equal(r1.queued, true);
    assert.equal(r1.item.body, 'Hello Alice OptedIn');

    const r2 = await queueService.enqueueMessage({ phone: '15551234568', body: 'Hello {{name}}' });
    assert.equal(r2.queued, false);
    assert.equal(r2.skipped, true);

    const r3 = await queueService.enqueueMessage({ phone: '15551234569', body: 'Hello {{name}}' });
    assert.equal(r3.queued, false);
    assert.equal(r3.skipped, true);
  });

  it('prevents duplicate messages within dedupe window', async () => {
    const dup = await queueService.enqueueMessage({ phone: '15551234567', body: 'Hello {{name}}' });
    assert.equal(dup.queued, false);
    assert.match(dup.reason, /Duplicate/i);
  });

  it('handles inbound STOP keyword by blacklisting and cancelling pending queue items', async () => {
    const res = await safetyService.handleInboundOptKeywords('15551234567', 'STOP');
    assert.equal(res.action, 'opted_out');

    const contact = await getDb().prepare('SELECT * FROM contacts WHERE phone = ?').get('15551234567');
    assert.equal(contact.opt_in_status, 'opted_out');
    assert.equal(contact.blacklisted, 1);

    const pending = await getDb()
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '15551234567' AND status = 'pending'`)
      .get();
    assert.equal(pending.cnt, 0);
  });

  it('triggers safety halt on restriction errors and requires admin resolution notes', async () => {
    const res = await safetyService.recordSendFailure('WhatsApp account temporarily blocked / spam');
    assert.equal(res.halted, true);

    const state = await safetyService.getSafetyState();
    assert.equal(state.is_halted, 1);

    await assert.rejects(() => safetyService.resolveSafetyHalt(null, 'ok', true), /minimum 5 characters/i);

    const resolved = await safetyService.resolveSafetyHalt(null, 'Reviewed incident and confirmed template compliance', false);
    assert.equal(resolved.is_halted, 0);
  });

  it('triggers transactional order confirmation for opted-in contact', async () => {
    const db = getDb();
    await db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, 'opted_in', 0)`
    ).run('Diana Buyer', '15559876543');

    const res = await automationService.triggerTransactionalMessage({
      phone: '15559876543',
      type: 'order_confirmation',
      variables: { order_id: 'ORD-77', amount: '$49.00', status: 'Confirmed' }
    });
    assert.equal(res.queued, true);
    assert.match(res.item.body, /Diana Buyer/);
    assert.match(res.item.body, /ORD-77/);
  });

  it('refuses to create a backup without PostgreSQL connection configuration', async () => {
    await assert.rejects(() => backupService.createBackup('test'), /DATABASE_URL is required/);
  });

  it('allows inbound inquiry auto-reply only when toggle enabled, while keeping outbound campaigns blocked', async () => {
    const { setSetting } = require('../src/db/postgres');
    const db = getDb();

    // Default: unregistered inbound contact is skipped
    await automationService.handleInboundMessage({ id: 'in-1', from: '94711112222', body: 'help' });
    let pendingCnt = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222'`)
      .get();
    assert.equal(pendingCnt.cnt, 0);

    // Enable inbound inquiry auto-reply toggle
    await setSetting('automation_inbound_policy', { reply_to_unregistered_inbound: true });
    await automationService.handleInboundMessage({ id: 'in-2', from: '94711112222', body: 'help' });

    const contact = await db.prepare(`SELECT * FROM contacts WHERE phone = '94711112222'`).get();
    assert.equal(contact.opt_in_status, 'pending');

    pendingCnt = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222' AND message_type = 'auto_reply'`)
      .get();
    assert.equal(pendingCnt.cnt, 1);

    // Outbound manual/campaign send MUST still block this 'pending' contact
    const manualRes = await queueService.enqueueMessage({ phone: '94711112222', messageType: 'manual', body: 'Promo' });
    assert.equal(manualRes.queued, false);
    assert.equal(manualRes.skipped, true);

    // Opt-out STOP still blocks everything immediately
    await safetyService.handleInboundOptKeywords('94711112222', 'STOP');
    await automationService.handleInboundMessage({ id: 'in-3', from: '94711112222', body: 'help' });
    const afterStopPending = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222' AND status = 'pending'`)
      .get();
    assert.equal(afterStopPending.cnt, 0);
  });
});
