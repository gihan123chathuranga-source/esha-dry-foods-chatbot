const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-ai-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
process.env.LOG_DIR = path.join(tmpDir, 'logs');
process.env.WHATSAPP_DATA_DIR = path.join(tmpDir, 'wa-auth');

const config = require('../src/config/env');
config.geminiApiKey = '';
const { initDatabase, getDb, closeDatabase } = require('../src/db/database');
const aiChatService = require('../src/services/aiChatService');

describe('Gemini customer service chat', () => {
  before(() => {
    initDatabase(process.env.DB_PATH);
    getDb().prepare(
      `INSERT INTO automation_rules
       (name, trigger_type, keywords, response_template, is_active)
       VALUES (?, 'keyword', ?, ?, 1)`
    ).run(
      'Dried Mango Prices',
      JSON.stringify(['dried mango', 'mango']),
      'Dried mango prices: 50g Rs. 450, 100g Rs. 650, 200g Rs. 1,350.'
    );
  });

  after(() => {
    aiChatService.setGeminiClientForTests(null);
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('retrieves relevant existing prices without returning unrelated business records', () => {
    const records = aiChatService.retrieveBusinessKnowledge('I want dried mango');
    assert.ok(records.some((record) => record.name === 'Dried Mango Prices'));
    assert.ok(records.every((record) => !record.content.includes('Order Confirmation')));
    assert.deepEqual(aiChatService.retrieveBusinessKnowledge('What is the price?'), []);
  });

  it('keeps bounded conversational context isolated by conversation owner', async () => {
    const requests = [];
    let replyNumber = 0;
    aiChatService.setGeminiClientForTests({
      interactions: {
        create: async (request) => {
          requests.push(request);
          replyNumber += 1;
          return { output_text: replyNumber === 1 ? 'Which pack size would you like?' : 'The 50g pack is Rs. 450.' };
        }
      }
    });

    await aiChatService.generateReply({
      ownerKey: 'whatsapp:customer-one',
      message: 'I need dried mango.'
    });
    const second = await aiChatService.generateReply({
      ownerKey: 'whatsapp:customer-one',
      message: 'What is the price?'
    });
    await aiChatService.generateReply({
      ownerKey: 'whatsapp:customer-two',
      message: 'What is the price?'
    });

    assert.equal(second.reply, 'The 50g pack is Rs. 450.');
    assert.match(requests[1].input, /I need dried mango/);
    assert.match(requests[1].system_instruction, /Dried Mango Prices/);
    assert.doesNotMatch(requests[2].input, /I need dried mango/);
    assert.equal(aiChatService.getConversationHistory('whatsapp:customer-one').length, 4);
    assert.equal(aiChatService.getConversationHistory('whatsapp:customer-two').length, 2);
    assert.equal(requests[0].store, false);
  });

  it('surfaces provider failures without saving a false assistant reply', async () => {
    aiChatService.setGeminiClientForTests({
      interactions: { create: async () => { throw new Error('provider failure'); } }
    });

    await assert.rejects(
      aiChatService.generateReply({
        ownerKey: 'dashboard:test-failure',
        message: 'Is this available?'
      }),
      (error) => error.statusCode === 502
    );
    assert.deepEqual(aiChatService.getConversationHistory('dashboard:test-failure'), []);
  });

  it('uses the AI assistant for consented WhatsApp inquiries without changing opt-out safeguards', async () => {
    const db = getDb();
    const phone = '94770000111';
    db.prepare(
      `INSERT INTO contacts (name, phone, opt_in_status, blacklisted)
       VALUES ('AI Test Customer', ?, 'opted_in', 0)`
    ).run(phone);
    config.geminiApiKey = 'test-key';
    aiChatService.setGeminiClientForTests({
      interactions: {
        create: async () => ({ output_text: 'The 50g dried mango pack is Rs. 450.' })
      }
    });

    try {
      await require('../src/services/automationService').handleInboundMessage({
        id: 'ai-inbound-test',
        from: phone,
        body: 'How much is dried mango?'
      });
    } finally {
      config.geminiApiKey = '';
    }

    const queued = db.prepare(
      `SELECT body FROM message_queue WHERE recipient_phone = ? AND message_type = 'auto_reply'`
    ).get(phone);
    assert.equal(queued.body, 'The 50g dried mango pack is Rs. 450.');
    assert.equal(aiChatService.getConversationHistory(`whatsapp:${phone}`).length, 2);

    db.prepare(
      `UPDATE contacts SET opt_in_status = 'opted_out', blacklisted = 1 WHERE phone = ?`
    ).run(phone);
    const before = db.prepare(
      `SELECT COUNT(*) AS count FROM message_queue WHERE recipient_phone = ?`
    ).get(phone).count;
    require('../src/services/automationService').handleInboundMessage({
      id: 'ai-inbound-opt-out-test',
      from: phone,
      body: 'How much is dried mango?'
    });
    const after = db.prepare(
      `SELECT COUNT(*) AS count FROM message_queue WHERE recipient_phone = ?`
    ).get(phone).count;
    assert.equal(after, before);
  });

  it('protects the AI endpoint and rejects invalid conversation IDs and payloads', async () => {
    const app = require('../src/server').createApp();
    const server = app.listen(0);
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const unauthorized = await fetch(`${baseUrl}/api/ai/status`);
      assert.equal(unauthorized.status, 401);

      getDb().prepare(
        'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)'
      ).run('ai-test-admin', 'ai-test@example.com', 'not-used', 'admin');
      const user = getDb().prepare('SELECT id, username, role FROM users WHERE username = ?').get('ai-test-admin');
      const { signToken } = require('../src/middleware/auth');
      const headers = {
        Authorization: `Bearer ${signToken(user)}`,
        'Content-Type': 'application/json'
      };

      const invalid = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId: 'not-a-uuid', message: 'hello' })
      });
      assert.equal(invalid.status, 400);

      const invalidHistory = await fetch(`${baseUrl}/api/ai/conversations/not-a-uuid`, { headers });
      assert.equal(invalidHistory.status, 400);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
