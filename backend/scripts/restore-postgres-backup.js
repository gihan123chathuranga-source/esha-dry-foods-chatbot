const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Pool } = require('pg');
const config = require('../src/config/env');
const backupService = require('../src/services/backupService');

const MAGIC = Buffer.from('ESHA-PG1');
const HEADER_SIZE = MAGIC.length + 12;
const TAG_SIZE = 16;

function parseArgs(args) {
  const options = {};
  for (const arg of args) {
    if (arg.startsWith('--backup=')) options.filename = arg.slice('--backup='.length);
    if (arg === '--confirm-isolated-target') options.confirmIsolatedTarget = true;
  }
  return options;
}

async function restoreBackup({ filename, targetUrl }) {
  if (!/^[0-9a-f]{64}$/i.test(config.backupEncryptionKey)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be configured before restoring backups');
  }
  if (!targetUrl) throw new Error('RESTORE_TARGET_DATABASE_URL is required');

  const pool = new Pool({ connectionString: targetUrl, max: 1, connectionTimeoutMillis: 10000 });
  try {
    const tables = await pool.query(
      `SELECT COUNT(*)::integer AS count FROM pg_tables
       WHERE schemaname = 'public' AND tablename NOT LIKE 'pg_%'`
    );
    if (Number(tables.rows[0].count) !== 0) {
      throw new Error('Restore target is not empty; restore refused without changing it');
    }

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'esha-pg-restore-'));
    const encryptedPath = path.join(tempDir, 'backup.dump.enc');
    try {
      await backupService.downloadBackupToFile(filename, encryptedPath);
      const stats = await fs.promises.stat(encryptedPath);
      if (stats.size <= HEADER_SIZE + TAG_SIZE) throw new Error('Encrypted backup is truncated');

      const handle = await fs.promises.open(encryptedPath, 'r');
      let header;
      let tag;
      try {
        header = Buffer.alloc(HEADER_SIZE);
        tag = Buffer.alloc(TAG_SIZE);
        await handle.read(header, 0, HEADER_SIZE, 0);
        await handle.read(tag, 0, TAG_SIZE, stats.size - TAG_SIZE);
      } finally {
        await handle.close();
      }
      if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
        throw new Error('Backup format is not recognized');
      }

      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        Buffer.from(config.backupEncryptionKey, 'hex'),
        header.subarray(MAGIC.length)
      );
      decipher.setAuthTag(tag);

      const child = spawn(
        'pg_restore',
        ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction'],
        {
          env: {
            ...process.env,
            PGDATABASE: targetUrl,
            PGSSLMODE: process.env.PGSSLMODE || 'verify-full'
          },
          stdio: ['pipe', 'ignore', 'pipe']
        }
      );
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
      });

      const processDone = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code) => {
          if (code === 0) return resolve();
          reject(new Error(`pg_restore failed with exit code ${code}${stderr ? `: ${stderr.trim()}` : ''}`));
        });
      });
      const decryptDone = pipeline(
        fs.createReadStream(encryptedPath, { start: HEADER_SIZE, end: stats.size - TAG_SIZE - 1 }),
        decipher,
        child.stdin
      );
      try {
        await Promise.all([processDone, decryptDone]);
      } catch (error) {
        child.kill();
        throw error;
      }
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  } finally {
    await pool.end();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.filename || !options.confirmIsolatedTarget) {
    throw new Error(
      'Usage: node scripts/restore-postgres-backup.js --backup=<filename> --confirm-isolated-target'
    );
  }
  if (process.env.RESTORE_TARGET_ISOLATED !== 'true') {
    throw new Error('Set RESTORE_TARGET_ISOLATED=true only after verifying a separate, empty restore database');
  }
  await restoreBackup({
    filename: options.filename,
    targetUrl: process.env.RESTORE_TARGET_DATABASE_URL
  });
  console.log(JSON.stringify({ status: 'restored', filename: options.filename }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`PostgreSQL restore failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, restoreBackup, MAGIC, HEADER_SIZE, TAG_SIZE };
