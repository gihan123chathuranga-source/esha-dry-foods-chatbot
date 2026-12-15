const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const config = require('../config/env');
const { getSetting } = require('../db/postgres');
const objectStorage = require('./objectStorageService');
const { logActivity } = require('./activityService');

const BACKUP_PREFIX = 'backups/postgres/';
const BACKUP_MAGIC = Buffer.from('ESHA-PG1');
let backupTimer = null;

function runPgDump(outputPath) {
  return new Promise((resolve, reject) => {
    const iv = crypto.randomBytes(12);
    const key = Buffer.from(config.backupEncryptionKey, 'hex');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const output = fs.createWriteStream(outputPath);
    output.write(Buffer.concat([BACKUP_MAGIC, iv]));
    const child = spawn(
      'pg_dump',
      ['--format=custom', '--no-owner', '--no-privileges'],
      {
        env: {
          ...process.env,
          PGDATABASE: config.databaseUrl,
          PGSSLMODE: process.env.PGSSLMODE || 'verify-full'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    const streamDone = pipeline(child.stdout, cipher, output);
    const processDone = new Promise((processResolve, processReject) => {
      child.once('error', processReject);
      child.once('close', (code) => {
        if (code === 0) return processResolve();
        processReject(new Error(`pg_dump failed with exit code ${code}${stderr ? `: ${stderr.trim()}` : ''}`));
      });
    });

    Promise.all([streamDone, processDone])
      .then(async () => {
        try {
          await fs.promises.appendFile(outputPath, cipher.getAuthTag());
          resolve();
        } catch (error) {
          reject(error);
        }
      })
      .catch(reject);
  });
}

async function createBackup(trigger = 'manual') {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required for PostgreSQL backups');
  if (!/^[0-9a-f]{64}$/i.test(config.backupEncryptionKey)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be configured before creating backups');
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `esha_pg_${stamp}.dump.enc`;
  const objectKey = `${BACKUP_PREFIX}${filename}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esha-pg-backup-'));
  const dumpPath = path.join(tempDir, filename);

  try {
    await runPgDump(dumpPath);
    const stats = await fs.promises.stat(dumpPath);
    await objectStorage.uploadStream(objectKey, fs.createReadStream(dumpPath), 'application/octet-stream');
    await pruneBackups();
    await logActivity('info', 'backup', `PostgreSQL backup created (${trigger}): ${filename}`, {
      filename,
      sizeBytes: stats.size
    });
    return {
      filename,
      sizeBytes: stats.size,
      createdAt: stats.mtime.toISOString()
    };
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

async function pruneBackups() {
  const backupConfig = await getSetting('backup_config');
  const retention = Math.min(Math.max(Number(backupConfig?.retention_count) || 10, 1), 100);
  const objects = (await objectStorage.listObjects(BACKUP_PREFIX))
    .filter((object) => typeof object.Key === 'string' && object.Key.endsWith('.dump.enc'))
    .sort((a, b) => new Date(b.LastModified || 0) - new Date(a.LastModified || 0));
  for (const object of objects.slice(retention)) {
    await objectStorage.deleteObject(object.Key);
  }
}

async function listBackups() {
  const objects = await objectStorage.listObjects(BACKUP_PREFIX);
  return objects
    .filter((object) =>
      typeof object.Key === 'string' &&
      object.Key.startsWith(BACKUP_PREFIX) &&
      object.Key.endsWith('.dump.enc')
    )
    .map((object) => ({
      filename: object.Key.slice(BACKUP_PREFIX.length),
      sizeBytes: Number(object.Size || 0),
      createdAt: object.LastModified ? new Date(object.LastModified).toISOString() : ''
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function getBackupDownload(filename) {
  if (typeof filename !== 'string' || !/^esha_pg_[A-Za-z0-9T_-]+\.dump\.enc$/.test(filename)) {
    return null;
  }
  const key = `${BACKUP_PREFIX}${filename}`;
  if (!(await objectStorage.objectExists(key))) return null;
  return {
    filename,
    url: await objectStorage.getSignedReadUrl(key, 60)
  };
}

async function downloadBackupToFile(filename, filePath) {
  if (typeof filename !== 'string' || !/^esha_pg_[A-Za-z0-9T_-]+\.dump\.enc$/.test(filename)) {
    throw new Error('Invalid PostgreSQL backup filename');
  }
  await objectStorage.downloadObjectToFile(`${BACKUP_PREFIX}${filename}`, filePath);
}

function startBackupScheduler() {
  if (backupTimer) return;
  backupTimer = setInterval(() => {
    (async () => {
      const backupConfig = await getSetting('backup_config');
      if (backupConfig?.auto_backup_enabled === false) return;
      await createBackup('scheduled');
    })().catch((error) => {
      logActivity('error', 'backup', `Scheduled PostgreSQL backup failed: ${error.message}`);
    });
  }, 24 * 60 * 60 * 1000);
  if (typeof backupTimer.unref === 'function') backupTimer.unref();
}

function stopBackupScheduler() {
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
}

module.exports = {
  createBackup,
  pruneBackups,
  listBackups,
  getBackupDownload,
  downloadBackupToFile,
  startBackupScheduler,
  stopBackupScheduler
};
