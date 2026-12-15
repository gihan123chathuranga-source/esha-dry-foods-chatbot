const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Pool, types } = require('pg');
const config = require('../src/config/env');

types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
});

const TABLES = [
  'users',
  'settings',
  'contacts',
  'groups',
  'templates',
  'campaigns',
  'group_members',
  'message_queue',
  'message_history',
  'assistant_chat_messages',
  'whatsapp_webhook_events',
  'automation_rules',
  'automation_cooldowns',
  'safety_state',
  'safety_incidents',
  'activity_logs',
  'session_metadata'
];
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
const SCHEMA_PATH = path.join(__dirname, '..', 'src', 'db', 'migrations', '001_postgres_schema.sql');

function quoteIdentifier(identifier) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(identifier)) throw new Error('Invalid migration identifier');
  return `"${identifier}"`;
}

function normalizeValue(value) {
  if (typeof value === 'bigint') {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (Buffer.isBuffer(value)) return value.toString('hex');
  return value;
}

function checksumRows(rows, columns) {
  const hash = crypto.createHash('sha256');
  for (const row of rows) {
    const canonical = columns.map((column) => normalizeValue(row[column]));
    hash.update(JSON.stringify(canonical));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function readTableRows(sqlite, table) {
  const safeTable = quoteIdentifier(table);
  const columns = sqlite
    .prepare(`PRAGMA table_info(${safeTable})`)
    .all()
    .map((column) => column.name);
  if (!columns.length) throw new Error(`Required SQLite table is missing: ${table}`);
  const orderBy = tableOrder(table);
  return {
    columns,
    rows: sqlite.prepare(`SELECT * FROM ${safeTable}${orderBy}`).all()
  };
}

function tableOrder(table) {
  const order = ID_TABLES.has(table)
    ? 'id'
    : table === 'settings'
      ? 'key'
      : table === 'group_members'
        ? 'group_id, contact_id'
        : table === 'automation_cooldowns'
          ? 'rule_id, contact_phone'
          : table === 'whatsapp_webhook_events'
            ? 'event_id'
            : table === 'session_metadata'
              ? 'provider'
              : null;
  return order ? ` ORDER BY ${order}` : '';
}

async function assertEmptyTarget(pool) {
  for (const table of TABLES) {
    const result = await pool.query(`SELECT COUNT(*)::bigint AS count FROM ${quoteIdentifier(table)}`);
    const count = Number(result.rows[0].count);
    if (table === 'safety_state') {
      if (count > 1) throw new Error('Target safety_state is not an empty schema bootstrap');
      if (count === 1) {
        const row = await pool.query('SELECT id, is_halted, consecutive_failures, queue_paused FROM safety_state');
        const state = row.rows[0];
        if (
          state.id !== 1 ||
          Number(state.is_halted) !== 0 ||
          Number(state.consecutive_failures) !== 0 ||
          Number(state.queue_paused) !== 0
        ) {
          throw new Error('Target contains non-default safety_state data; migration refused');
        }
      }
      continue;
    }
    if (count !== 0) throw new Error(`Target table ${table} is not empty; migration refused`);
  }
}

async function migrateSnapshot({ sourcePath, targetPool, initializeSchema = true }) {
  const resolvedSource = path.resolve(sourcePath);
  const resolvedLive = path.resolve(config.dbPath);
  if (resolvedSource === resolvedLive) {
    throw new Error('Refusing to open DB_PATH; provide a separate immutable SQLite snapshot');
  }
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isFile()) {
    throw new Error('SQLite snapshot file does not exist');
  }

  const sqlite = new DatabaseSync(resolvedSource, { readOnly: true });
  try {
    if (initializeSchema) {
      await targetPool.query(fs.readFileSync(SCHEMA_PATH, 'utf8'));
    }
    await assertEmptyTarget(targetPool);

    const sourceTables = new Map(TABLES.map((table) => [table, readTableRows(sqlite, table)]));
    const client = await targetPool.connect();
    let report;
    try {
      await client.query('BEGIN');
      for (const table of TABLES) {
        const { columns, rows } = sourceTables.get(table);
        const quotedColumns = columns.map(quoteIdentifier).join(', ');
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        const sql = table === 'safety_state'
          ? `INSERT INTO ${quoteIdentifier(table)} (${quotedColumns}) VALUES (${placeholders})
             ON CONFLICT (id) DO UPDATE SET ${columns
               .filter((column) => column !== 'id')
               .map((column) => `${quoteIdentifier(column)} = EXCLUDED.${quoteIdentifier(column)}`)
               .join(', ')}`
          : `INSERT INTO ${quoteIdentifier(table)} (${quotedColumns}) VALUES (${placeholders})`;

        for (const row of rows) {
          await client.query(sql, columns.map((column) => normalizeValue(row[column])));
        }
      }

      for (const table of ID_TABLES) {
        await client.query(
          `SELECT setval(
             pg_get_serial_sequence('${table}', 'id'),
             COALESCE(MAX(id), 1),
             COUNT(*) > 0
           ) FROM ${quoteIdentifier(table)}`
        );
      }

      report = {};
      for (const table of TABLES) {
        const { columns, rows: sourceRows } = sourceTables.get(table);
        const targetRows = await client.query(
          `SELECT ${columns.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}${tableOrder(table)}`
        );
        const targetData = targetRows.rows.map((row) =>
          Object.fromEntries(columns.map((column) => [column, normalizeValue(row[column])]))
        );
        if (sourceRows.length !== targetData.length) {
          throw new Error(`Row count mismatch after import for table ${table}`);
        }
        const sourceChecksum = checksumRows(sourceRows, columns);
        const targetChecksum = checksumRows(targetData, columns);
        if (sourceChecksum !== targetChecksum) {
          throw new Error(`Checksum mismatch after import for table ${table}`);
        }
        report[table] = { rows: sourceRows.length, sha256: sourceChecksum };
      }
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Keep the original migration error.
      }
      throw error;
    } finally {
      client.release();
    }
    return report;
  } finally {
    sqlite.close();
  }
}

function parseArgs(argv) {
  const options = {};
  for (const arg of argv) {
    if (arg.startsWith('--source-snapshot=')) options.sourcePath = arg.slice('--source-snapshot='.length);
    if (arg === '--confirm-immutable-snapshot') options.confirmSnapshot = true;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.sourcePath || !options.confirmSnapshot) {
    throw new Error('Usage: npm run migrate:sqlite -- --source-snapshot=<immutable-copy.db> --confirm-immutable-snapshot');
  }
  if (process.env.MIGRATION_TARGET_ISOLATED !== 'true') {
    throw new Error('Set MIGRATION_TARGET_ISOLATED=true only after verifying the target is an isolated staging database');
  }
  if (!process.env.MIGRATION_TARGET_DATABASE_URL) {
    throw new Error('MIGRATION_TARGET_DATABASE_URL is required; DATABASE_URL is intentionally not used by this tool');
  }
  if (!/^[0-9a-f]{64}$/i.test(config.sessionEncryptionKey)) {
    throw new Error('Set the existing SESSION_ENCRYPTION_KEY before migrating encrypted session metadata');
  }

  const targetPool = new Pool({
    connectionString: process.env.MIGRATION_TARGET_DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
    max: 2,
    connectionTimeoutMillis: 10000
  });
  try {
    const report = await migrateSnapshot({ sourcePath: options.sourcePath, targetPool });
    console.log(JSON.stringify({ status: 'verified', tables: report }, null, 2));
  } finally {
    await targetPool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`SQLite migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  TABLES,
  checksumRows,
  migrateSnapshot
};
