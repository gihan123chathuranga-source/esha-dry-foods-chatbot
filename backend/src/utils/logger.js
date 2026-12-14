const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/env');

const logFile = path.join(config.logDir, 'app.log');
const errorLogFile = path.join(config.logDir, 'error.log');

function formatLine(level, category, message, meta) {
  const ts = new Date().toISOString();
  const metaStr = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
  return `[${ts}] [${level.toUpperCase()}] [${category}] ${message}${metaStr}\n`;
}

function writeLog(level, category, message, meta = {}) {
  const line = formatLine(level, category, message, meta);
  try {
    fs.appendFileSync(logFile, line, 'utf8');
    if (level === 'error' || level === 'safety') {
      fs.appendFileSync(errorLogFile, line, 'utf8');
    }
  } catch {
    // Fallback silently if disk write fails
  }
  if (config.nodeEnv !== 'test') {
    if (level === 'error') {
      console.error(line.trim());
    } else {
      console.log(line.trim());
    }
  }
}

module.exports = {
  info: (category, message, meta) => writeLog('info', category, message, meta),
  warn: (category, message, meta) => writeLog('warn', category, message, meta),
  error: (category, message, meta) => writeLog('error', category, message, meta),
  safety: (category, message, meta) => writeLog('safety', category, message, meta)
};
