const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const { createPostgresTestDatabase } = require('./helpers/postgres');
const { getDb, closeDatabase } = require('../src/db/postgres');
const { QueueWorker } = require('../src/services/queueWorker');

describe('Persistent queue worker recovery and delivery handling', () => {
  before(async () => {
    await createPostgresTestDatabase();
    await getDb()
      .prepare(`INSERT INTO contacts (name, phone, opt_in_status) VALUES ('Worker test', '94770000198', 'opted_in')`)
      .run();
  });

  after(async () => {
    await closeDatabase();
  });

  it('fails interrupted sends and halts instead of replaying uncertain deliveries', async () => {
    await getDb()
      .prepare(
        `INSERT INTO message_queue (recipient_phone, body, status, attempts)
         VALUES ('94770000198', 'uncertain delivery', 'processing', 1)`
      )
      .run();

    const worker = new QueueWorker({ providerFactory: () => ({}) });
    await worker.recoverInterruptedWork();

    const queueItem = await getDb()
      .prepare('SELECT status, error_message FROM message_queue WHERE recipient_phone = ?')
      .get('94770000198');
    assert.equal(queueItem.status, 'failed');
    assert.match(queueItem.error_message, /outcome unknown/i);

    const safety = await getDb().prepare('SELECT is_halted FROM safety_state WHERE id = 1').get();
    assert.equal(safety.is_halted, 1);
    assert.equal(
      (await getDb().prepare(`SELECT COUNT(*) AS count FROM message_queue WHERE status = 'pending'`).get()).count,
      0
    );
  });

  it('does not retry a provider request with an uncertain delivery outcome', async () => {
    let calls = 0;
    const provider = {
      getStatus: () => ({ status: 'ready' }),
      sendMessage: async () => {
        calls += 1;
        const error = new Error('Connection lost after request');
        error.deliveryOutcome = 'uncertain';
        throw error;
      }
    };
    const worker = new QueueWorker({ providerFactory: () => provider });
    await getDb()
      .prepare(`UPDATE safety_state SET is_halted = 0, queue_paused = 0, consecutive_failures = 0 WHERE id = 1`)
      .run();
    await getDb()
      .prepare(
        `INSERT INTO message_queue (recipient_phone, body, status, attempts, max_attempts)
         VALUES ('94770000198', 'test uncertain send', 'pending', 0, 3)`
      )
      .run();

    await worker.processOutboundMessage();

    assert.equal(calls, 1);
    const queueItem = await getDb()
      .prepare(`SELECT status, attempts FROM message_queue WHERE body = 'test uncertain send'`)
      .get();
    assert.equal(queueItem.status, 'failed');
    assert.equal(queueItem.attempts, 1);
    assert.equal((await getDb().prepare('SELECT is_halted FROM safety_state WHERE id = 1').get()).is_halted, 1);
  });
});
