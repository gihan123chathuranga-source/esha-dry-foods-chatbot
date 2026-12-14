const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
process.env.LOG_DIR = path.join(tmpDir, 'logs');
process.env.WHATSAPP_DATA_DIR = path.join(tmpDir, 'wa-auth');

const { initDatabase, getDb, closeDatabase } = require('../src/db/database');
const config = require('../src/config/env');
config.geminiApiKey = '';
const safetyService = require('../src/services/safetyService');
const queueService = require('../src/services/queueService');
const automationService = require('../src/services/automationService');
const backupService = require('../src/services/backupService');

describe('Safety Engine, Queue & Automations', () => {
  before(() => {
    initDatabase(process.env.DB_PATH);
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces hard safety bounds on limits', () => {
    const updated = safetyService.updateSafetyLimits({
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

  it('requires explicit opt-in consent and blocks blacklisted/pending contacts', () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Alice OptedIn', '15551234567', 'opted_in', 0);
    db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Bob Pending', '15551234568', 'pending', 0);
    db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, ?, ?)`
    ).run('Charlie Blacklisted', '15551234569', 'opted_in', 1);

    const r1 = queueService.enqueueMessage({ phone: '15551234567', body: 'Hello {{name}}' });
    assert.equal(r1.queued, true);
    assert.equal(r1.item.body, 'Hello Alice OptedIn');

    const r2 = queueService.enqueueMessage({ phone: '15551234568', body: 'Hello {{name}}' });
    assert.equal(r2.queued, false);
    assert.equal(r2.skipped, true);

    const r3 = queueService.enqueueMessage({ phone: '15551234569', body: 'Hello {{name}}' });
    assert.equal(r3.queued, false);
    assert.equal(r3.skipped, true);
  });

  it('prevents duplicate messages within dedupe window', () => {
    const dup = queueService.enqueueMessage({ phone: '15551234567', body: 'Hello {{name}}' });
    assert.equal(dup.queued, false);
    assert.match(dup.reason, /Duplicate/i);
  });

  it('handles inbound STOP keyword by blacklisting and cancelling pending queue items', () => {
    const res = safetyService.handleInboundOptKeywords('15551234567', 'STOP');
    assert.equal(res.action, 'opted_out');

    const contact = getDb().prepare('SELECT * FROM contacts WHERE phone = ?').get('15551234567');
    assert.equal(contact.opt_in_status, 'opted_out');
    assert.equal(contact.blacklisted, 1);

    const pending = getDb()
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '15551234567' AND status = 'pending'`)
      .get().cnt;
    assert.equal(pending, 0);
  });

  it('triggers safety halt on restriction errors and requires admin resolution notes', () => {
    const res = safetyService.recordSendFailure('WhatsApp account temporarily blocked / spam');
    assert.equal(res.halted, true);

    const state = safetyService.getSafetyState();
    assert.equal(state.is_halted, 1);

    assert.throws(() => safetyService.resolveSafetyHalt(null, 'ok', true), /minimum 5 characters/i);

    const resolved = safetyService.resolveSafetyHalt(null, 'Reviewed incident and confirmed template compliance', false);
    assert.equal(resolved.is_halted, 0);
  });

  it('triggers transactional order confirmation for opted-in contact', () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted) VALUES (?, ?, 'opted_in', 0)`
    ).run('Diana Buyer', '15559876543');

    const res = automationService.triggerTransactionalMessage({
      phone: '15559876543',
      type: 'order_confirmation',
      variables: { order_id: 'ORD-77', amount: '$49.00', status: 'Confirmed' }
    });
    assert.equal(res.queued, true);
    assert.match(res.item.body, /Diana Buyer/);
    assert.match(res.item.body, /ORD-77/);
  });

  it('creates SQLite backup snapshot cleanly', () => {
    const backup = backupService.createBackup('test');
    assert.ok(backup.filename.endsWith('.db'));
    assert.ok(backup.sizeBytes > 0);
  });

  it('allows inbound inquiry auto-reply only when toggle enabled, while keeping outbound campaigns blocked', () => {
    const { setSetting } = require('../src/db/database');
    const db = getDb();

    // Default: unregistered inbound contact is skipped
    automationService.handleInboundMessage({ id: 'in-1', from: '94711112222', body: 'help' });
    let pendingCnt = db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222'`)
      .get().cnt;
    assert.equal(pendingCnt, 0);

    // Enable inbound inquiry auto-reply toggle
    setSetting('automation_inbound_policy', { reply_to_unregistered_inbound: true });
    automationService.handleInboundMessage({ id: 'in-2', from: '94711112222', body: 'help' });

    const contact = db.prepare(`SELECT * FROM contacts WHERE phone = '94711112222'`).get();
    assert.equal(contact.opt_in_status, 'pending');

    pendingCnt = db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222' AND message_type = 'auto_reply'`)
      .get().cnt;
    assert.equal(pendingCnt, 1);

    // Outbound manual/campaign send MUST still block this 'pending' contact
    const manualRes = queueService.enqueueMessage({ phone: '94711112222', messageType: 'manual', body: 'Promo' });
    assert.equal(manualRes.queued, false);
    assert.equal(manualRes.skipped, true);

    // Opt-out STOP still blocks everything immediately
    safetyService.handleInboundOptKeywords('94711112222', 'STOP');
    automationService.handleInboundMessage({ id: 'in-3', from: '94711112222', body: 'help' });
    const afterStopPending = db
      .prepare(`SELECT COUNT(*) AS cnt FROM message_queue WHERE recipient_phone = '94711112222' AND status = 'pending'`)
      .get().cnt;
    assert.equal(afterStopPending, 0);
  });
});
