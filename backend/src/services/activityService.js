const { getDb } = require('../db/postgres');
const logger = require('../utils/logger');

let ioInstance = null;

function setSocketIo(io) {
  ioInstance = io;
}

function getSocketIo() {
  return ioInstance;
}

async function logActivity(level, category, message, meta = {}) {
  const safeLevel = ['info', 'warn', 'error', 'safety'].includes(level) ? level : 'info';
  logger[safeLevel](category, message, meta);

  try {
    const db = getDb();
    const res = await db
      .prepare('INSERT INTO activity_logs (level, category, message, meta) VALUES (?, ?, ?, ?)')
      .run(safeLevel, category, message, JSON.stringify(meta || {}));

    const entry = await db
      .prepare('SELECT id, level, category, message, meta, created_at FROM activity_logs WHERE id = ?')
      .get(res.lastInsertRowid);

    if (entry) {
      try {
        entry.meta = JSON.parse(entry.meta);
      } catch {
        entry.meta = {};
      }
      if (ioInstance) ioInstance.emit('activity:new', entry);
    }
    return entry;
  } catch (error) {
    logger.error('activity', `Failed to persist activity: ${error.message}`);
    return null;
  }
}

async function getRecentActivities(limit = 50, level = null) {
  const db = getDb();
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = level
    ? await db
        .prepare(
          'SELECT id, level, category, message, meta, created_at FROM activity_logs WHERE level = ? ORDER BY id DESC LIMIT ?'
        )
        .all(level, safeLimit)
    : await db
        .prepare(
          'SELECT id, level, category, message, meta, created_at FROM activity_logs ORDER BY id DESC LIMIT ?'
        )
        .all(safeLimit);

  return rows.map((row) => {
    try {
      row.meta = JSON.parse(row.meta);
    } catch {
      row.meta = {};
    }
    return row;
  });
}

function emitStatsUpdate() {
  if (ioInstance) ioInstance.emit('stats:refresh');
}

module.exports = {
  setSocketIo,
  getSocketIo,
  logActivity,
  getRecentActivities,
  emitStatsUpdate
};
