const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool, types } = require('pg');
const config = require('../config/env');

types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
});

const transactionContext = new AsyncLocalStorage();
const ID_TABLES = new Set([
  'users',
  'contacts',
  'groups',
  'templates',
  'campaigns',
  'message_queue',
  'message_history',
  'assistant_chat_messages',
  'automation_rules',
  'safety_incidents',
  'activity_logs'
]);

const DEFAULT_SETTINGS = {
  safety_limits: {
    daily_limit: 50,
    hourly_limit: 15,
    min_interval_seconds: 15,
    max_campaign_size: 50,
    consecutive_failure_threshold: 3,
    dedupe_window_minutes: 60,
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

let pool = null;

function convertSql(sql) {
  let index = 0;
  let converted = sql.replace(/\?/g, () => `$${++index}`);
  const ignoreConflicts = /\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(converted);
  converted = converted.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');

  converted = converted.replace(
    /datetime\(\s*'now'\s*,\s*'start of day'\s*\)/gi,
    "to_char(date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), 'YYYY-MM-DD HH24:MI:SS')"
  );
  converted = converted.replace(
    /datetime\(\s*'now'\s*,\s*'([^']+)'\s*\)/gi,
    "to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '$1', 'YYYY-MM-DD HH24:MI:SS')"
  );
  converted = converted.replace(
    /datetime\(\s*'now'\s*,\s*(\$\d+)\s*\)/gi,
    "to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + ($1)::interval, 'YYYY-MM-DD HH24:MI:SS')"
  );
  converted = converted.replace(
    /datetime\(\s*'now'\s*\)/gi,
    "to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"
  );

  if (ignoreConflicts && !/\bON\s+CONFLICT\b/i.test(converted)) {
    converted = `${converted.trim().replace(/;$/, '')} ON CONFLICT DO NOTHING`;
  }
  return converted;
}

function statement(sql) {
  const isInsert = /^\s*INSERT\s+INTO\s+([a-z_]+)/i.exec(sql);
  const table = isInsert?.[1]?.toLowerCase();
  const hasReturning = /\bRETURNING\b/i.test(sql);
  const query = isInsert && ID_TABLES.has(table) && !hasReturning
    ? `${sql.trim().replace(/;$/, '')} RETURNING id`
    : sql;

  return {
    async get(...params) {
      const result = await execute(query, params);
      return result.rows[0];
    },
    async all(...params) {
      const result = await execute(query, params);
      return result.rows;
    },
    async run(...params) {
      const result = await execute(query, params);
      return {
        changes: result.rowCount,
        lastInsertRowid: result.rows[0]?.id ?? null,
        rows: result.rows
      };
    }
  };
}

async function execute(sql, params = []) {
  if (!pool) {
    throw new Error('PostgreSQL database not initialized. Call initDatabase() first.');
  }
  const client = transactionContext.getStore() || pool;
  return client.query(convertSql(sql), params);
}

const database = {
  prepare: statement,
  async exec(sql) {
    return execute(sql);
  }
};

function getDb() {
  if (!pool) {
    throw new Error('PostgreSQL database not initialized. Call initDatabase() first.');
  }
  return database;
}

async function initDatabase(poolOverride = null) {
  if (pool) return pool;
  if (!poolOverride && !config.databaseUrl) {
    throw new Error('DATABASE_URL is required to initialize PostgreSQL');
  }

  const candidatePool = poolOverride || new Pool({
    connectionString: config.databaseUrl,
    ssl: config.nodeEnv === 'production' ? { rejectUnauthorized: true } : undefined,
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });

  const schemaPath = path.join(__dirname, 'migrations', '001_postgres_schema.sql');
  try {
    await candidatePool.query(fs.readFileSync(schemaPath, 'utf8'));
  } catch (error) {
    if (!poolOverride) await candidatePool.end();
    throw error;
  }
  pool = candidatePool;
  return pool;
}

async function runTransaction(fn) {
  if (!pool) {
    throw new Error('PostgreSQL database not initialized. Call initDatabase() first.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await transactionContext.run(client, () => fn(database));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  } finally {
    client.release();
  }
}

async function getSetting(key) {
  const row = await getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return DEFAULT_SETTINGS[key] || null;
  try {
    return JSON.parse(row.value);
  } catch {
    return DEFAULT_SETTINGS[key] || null;
  }
}

async function setSetting(key, value) {
  await getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = datetime('now')`
    )
    .run(key, JSON.stringify(value));
  return value;
}

async function closeDatabase() {
  if (pool) {
    const activePool = pool;
    pool = null;
    await activePool.end();
  }
}

async function acquireWorkerLock() {
  if (!pool) {
    throw new Error('PostgreSQL database not initialized. Call initDatabase() first.');
  }
  const client = await pool.connect();
  try {
    const result = await client.query('SELECT pg_try_advisory_lock(104455, 1) AS acquired');
    if (!result.rows[0]?.acquired) {
      throw new Error('Another background worker already holds the worker lease');
    }
    return async () => {
      try {
        await client.query('SELECT pg_advisory_unlock(104455, 1)');
      } finally {
        client.release();
      }
    };
  } catch (error) {
    client.release();
    throw error;
  }
}

module.exports = {
  DEFAULT_SETTINGS,
  getDb,
  initDatabase,
  runTransaction,
  getSetting,
  setSetting,
  acquireWorkerLock,
  closeDatabase
};
