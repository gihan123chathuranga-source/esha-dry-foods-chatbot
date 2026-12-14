const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/env');
const { getDb, getSetting } = require('../db/database');
const { logActivity } = require('./activityService');

let backupTimer = null;

function createBackup(trigger = 'manual') {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `whatsapp_backup_${stamp}.db`;
  const destPath = path.join(config.backupDir, filename);

  // SQLite VACUUM INTO creates a clean, consistent online snapshot even under WAL mode
  const escaped = destPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);

  pruneOldBackups();

  const stats = fs.statSync(destPath);
  logActivity('info', 'backup', `Database backup created (${trigger}): ${filename}`, {
    filename,
    sizeBytes: stats.size
  });

  return {
    filename,
    sizeBytes: stats.size,
    createdAt: stats.birthtime.toISOString()
  };
}

function listBackups() {
  if (!fs.existsSync(config.backupDir)) return [];
  const files = fs
    .readdirSync(config.backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const fullPath = path.join(config.backupDir, filename);
      const st = fs.statSync(fullPath);
      return {
        filename,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString()
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return files;
}

function getBackupFilePath(filename) {
  const safeName = path.basename(filename);
  if (!safeName.endsWith('.db')) return null;
  const fullPath = path.join(config.backupDir, safeName);
  if (!fs.existsSync(fullPath)) return null;
  return fullPath;
}

function pruneOldBackups() {
  const cfg = getSetting('backup_config') || { retention_count: 10 };
  const retention = Math.max(Number(cfg.retention_count) || 10, 2);
  const backups = listBackups();
  if (backups.length <= retention) return;

  for (const old of backups.slice(retention)) {
    try {
      fs.unlinkSync(path.join(config.backupDir, old.filename));
    } catch {
      // ignore cleanup errors
    }
  }
}

function startBackupScheduler() {
  if (backupTimer) return;
  const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;
  backupTimer = setInterval(() => {
    try {
      const cfg = getSetting('backup_config') || { auto_backup_enabled: true };
      if (cfg.auto_backup_enabled) {
        createBackup('scheduled');
      }
    } catch (err) {
      logActivity('error', 'backup', `Scheduled backup failed: ${err.message}`);
    }
  }, TWENTY_FOUR_HOURS);
  if (typeof backupTimer.unref === 'function') {
    backupTimer.unref();
  }
}

function stopBackupScheduler() {
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
}

module.exports = {
  createBackup,
  listBackups,
  getBackupFilePath,
  startBackupScheduler,
  stopBackupScheduler
};
