const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const config = require('../config/env');
const logger = require('../utils/logger');

let db;

/**
 * Hard safety boundaries that administrators cannot exceed.
 * These are protective application controls and NOT guaranteed WhatsApp limits.
 */
const SAFETY_BOUNDS = {
  daily_limit: { min: 1, max: 250, default: 50 },
  hourly_limit: { min: 1, max: 40, default: 15 },
  min_interval_seconds: { min: 10, max: 300, default: 15 },
  max_campaign_size: { min: 1, max: 200, default: 50 },
  consecutive_failure_threshold: { min: 2, max: 10, default: 3 },
  dedupe_window_minutes: { min: 5, max: 1440, default: 60 }
};

const DEFAULT_SETTINGS = {
  safety_limits: {
    daily_limit: SAFETY_BOUNDS.daily_limit.default,
    hourly_limit: SAFETY_BOUNDS.hourly_limit.default,
    min_interval_seconds: SAFETY_BOUNDS.min_interval_seconds.default,
    max_campaign_size: SAFETY_BOUNDS.max_campaign_size.default,
    consecutive_failure_threshold: SAFETY_BOUNDS.consecutive_failure_threshold.default,
    dedupe_window_minutes: SAFETY_BOUNDS.dedupe_window_minutes.default,
    prevent_concurrent_campaigns: true
  },
  automation_welcome: {
    enabled: false,
    message: 'Hello {{name}}, welcome! Thank you for opting in to updates from us. Reply STOP anytime to opt out.'
  },
  automation_business_hours: {
    enabled: false,
    timezone: 'UTC',
    start_time: '09:00',
    end_time: '18:00',
    active_days: [1, 2, 3, 4, 5],
    cooldown_minutes: 120,
    after_hours_message: 'Hi {{name}}, thanks for reaching out! Our team is currently offline. Our business hours are 09:00-18:00 (Mon-Fri). We will reply as soon as we return.'
  },
  automation_inbound_policy: {
    reply_to_unregistered_inbound: false
  },
  backup_config: {
    auto_backup_enabled: true,
    retention_count: 10
  }
};

function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

function runTransaction(fn) {
  const database = getDb();
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(database);
    database.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

function initDatabase(customDbPath) {
  if (db) return db;

  const targetPath = customDbPath || config.dbPath;
  db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      email TEXT DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      custom_fields TEXT NOT NULL DEFAULT '{}',
      opt_in_status TEXT NOT NULL DEFAULT 'pending' CHECK (opt_in_status IN ('opted_in', 'pending', 'opted_out')),
      opt_in_source TEXT DEFAULT '',
      opt_in_at TEXT,
      opt_out_at TEXT,
      blacklisted INTEGER NOT NULL DEFAULT 0,
      blacklist_reason TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      welcomed_at TEXT,
      last_after_hours_reply_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_contacts_phone ON contacts(phone);
    CREATE INDEX IF NOT EXISTS idx_contacts_opt_in ON contacts(opt_in_status, blacklisted);

    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, contact_id)
    );

    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL DEFAULT 'general',
      content TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'none' CHECK (media_type IN ('none', 'image', 'pdf', 'document')),
      media_path TEXT DEFAULT '',
      media_filename TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
      message_body TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'none' CHECK (media_type IN ('none', 'image', 'pdf', 'document')),
      media_path TEXT DEFAULT '',
      media_filename TEXT DEFAULT '',
      target_type TEXT NOT NULL DEFAULT 'contacts' CHECK (target_type IN ('contacts', 'group')),
      target_ids TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'halted_safety')),
      scheduled_at TEXT,
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS message_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      recipient_phone TEXT NOT NULL,
      recipient_name TEXT DEFAULT '',
      message_type TEXT NOT NULL DEFAULT 'manual',
      body TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'none' CHECK (media_type IN ('none', 'image', 'pdf', 'document')),
      media_path TEXT DEFAULT '',
      media_filename TEXT DEFAULT '',
      dedupe_key TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'paused', 'cancelled', 'skipped')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 2,
      scheduled_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT,
      error_message TEXT DEFAULT '',
      whatsapp_message_id TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_queue_status_sched ON message_queue(status, scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_queue_campaign ON message_queue(campaign_id, status);
    CREATE INDEX IF NOT EXISTS idx_queue_dedupe ON message_queue(dedupe_key);

    CREATE TABLE IF NOT EXISTS message_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
      queue_id INTEGER REFERENCES message_queue(id) ON DELETE SET NULL,
      phone TEXT NOT NULL,
      contact_name TEXT DEFAULT '',
      message_type TEXT NOT NULL DEFAULT 'manual',
      body TEXT NOT NULL DEFAULT '',
      media_type TEXT NOT NULL DEFAULT 'none',
      media_filename TEXT DEFAULT '',
      status TEXT NOT NULL,
      error_message TEXT DEFAULT '',
      whatsapp_message_id TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_history_created ON message_history(created_at);
    CREATE INDEX IF NOT EXISTS idx_history_phone ON message_history(phone);

    CREATE TABLE IF NOT EXISTS assistant_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_key TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_assistant_chat_conversation
      ON assistant_chat_messages(conversation_key, id);
    CREATE INDEX IF NOT EXISTS idx_assistant_chat_retention
      ON assistant_chat_messages(created_at);

    CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_whatsapp_webhook_events_received
      ON whatsapp_webhook_events(received_at);

    CREATE TABLE IF NOT EXISTS automation_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'keyword' CHECK (trigger_type IN ('keyword', 'order_inquiry', 'support', 'appointment')),
      keywords TEXT NOT NULL DEFAULT '[]',
      match_mode TEXT NOT NULL DEFAULT 'contains' CHECK (match_mode IN ('contains', 'exact', 'starts_with')),
      response_template TEXT NOT NULL,
      template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
      cooldown_minutes INTEGER NOT NULL DEFAULT 30,
      is_active INTEGER NOT NULL DEFAULT 1,
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS automation_cooldowns (
      rule_id INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
      contact_phone TEXT NOT NULL,
      last_triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (rule_id, contact_phone)
    );

    CREATE TABLE IF NOT EXISTS safety_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      is_halted INTEGER NOT NULL DEFAULT 0,
      halt_reason TEXT DEFAULT '',
      halted_at TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      queue_paused INTEGER NOT NULL DEFAULT 0,
      last_sent_at TEXT,
      last_incident_id INTEGER,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT
    );

    INSERT OR IGNORE INTO safety_state (id, is_halted, consecutive_failures, queue_paused)
    VALUES (1, 0, 0, 0);

    CREATE TABLE IF NOT EXISTS safety_incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
      code TEXT NOT NULL,
      message TEXT NOT NULL,
      details TEXT DEFAULT '',
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      resolution_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error', 'safety')),
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS session_metadata (
      provider TEXT PRIMARY KEY,
      encrypted_payload TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Seed default settings if not present
  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(key, JSON.stringify(value));
  }

  // Seed default templates & automation rules on clean DB
  const templateCount = db.prepare('SELECT COUNT(*) AS cnt FROM templates').get().cnt;
  if (templateCount === 0) {
    const insertTemplate = db.prepare(
      'INSERT INTO templates (name, category, content) VALUES (?, ?, ?)'
    );
    insertTemplate.run(
      'Welcome Greeting',
      'welcome',
      'Hello {{name}}, welcome! Thank you for subscribing to our updates. Reply STOP anytime to unsubscribe.'
    );
    insertTemplate.run(
      'Order Confirmation',
      'order_confirmation',
      'Hi {{name}}, your order #{{order_id}} has been confirmed! Amount: {{amount}}. Status: {{status}}. Thank you for choosing us.'
    );
    insertTemplate.run(
      'Appointment Reminder',
      'appointment_reminder',
      'Hello {{name}}, friendly reminder about your appointment on {{date}} at {{time}}. Reply CONFIRM or contact support if you need to reschedule.'
    );
    insertTemplate.run(
      'Support Ticket Update',
      'support',
      'Hi {{name}}, regarding your support inquiry #{{ticket_id}}: {{summary}}. Reply here if you need further assistance.'
    );
  }

  const ruleCount = db.prepare('SELECT COUNT(*) AS cnt FROM automation_rules').get().cnt;
  if (ruleCount === 0) {
    const insertRule = db.prepare(
      'INSERT INTO automation_rules (name, trigger_type, keywords, match_mode, response_template, cooldown_minutes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertRule.run(
      'Support Help Keyword',
      'support',
      JSON.stringify(['help', 'support', 'agent', 'issue']),
      'contains',
      'Hi {{name}}, our support team received your message. Please share your order or ticket number and an agent will respond shortly.',
      30,
      1
    );
    insertRule.run(
      'Order Status Inquiry',
      'order_inquiry',
      JSON.stringify(['order status', 'track order', 'where is my order']),
      'contains',
      'Hello {{name}}, to check your order status please reply with your Order ID (e.g. ORD-1024) and our team will update you.',
      30,
      1
    );
  }

  // Optional headless admin seeding via env variables
  if (config.adminSeed.username && config.adminSeed.email && config.adminSeed.password) {
    const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    if (userCount === 0) {
      const hash = bcrypt.hashSync(config.adminSeed.password, 12);
      db.prepare(
        'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)'
      ).run(config.adminSeed.username, config.adminSeed.email, hash, 'admin');
      logger.info('db', 'Seeded initial admin user from environment variables');
    }
  }

  logger.info('db', `SQLite database initialized at ${targetPath}`);
  return db;
}

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return DEFAULT_SETTINGS[key] || null;
  try {
    return JSON.parse(row.value);
  } catch {
    return DEFAULT_SETTINGS[key] || null;
  }
}

function setSetting(key, value) {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .run(key, JSON.stringify(value));
  return value;
}

function closeDatabase() {
  if (db) {
    try {
      db.close();
    } catch {
      // ignore
    }
    db = null;
  }
}

module.exports = {
  SAFETY_BOUNDS,
  DEFAULT_SETTINGS,
  initDatabase,
  getDb,
  runTransaction,
  getSetting,
  setSetting,
  closeDatabase
};
