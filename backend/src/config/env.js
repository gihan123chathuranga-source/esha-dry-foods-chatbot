const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const dotenv = require('dotenv');

const backendRoot = path.resolve(__dirname, '../..');
const envPath = path.join(backendRoot, '.env');

if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

function resolveDir(relOrAbs, fallbackRel) {
  const target = relOrAbs || fallbackRel;
  return path.isAbsolute(target) ? target : path.resolve(backendRoot, target);
}

// Generate ephemeral fallback secrets ONLY in development if .env wasn't created yet,
// or persist auto-generated secrets into .env on first run so sessions survive restarts.
function ensureEnvSecrets() {
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    let updated = raw;
    let changed = false;

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change_me')) {
      const secret = crypto.randomBytes(32).toString('hex');
      process.env.JWT_SECRET = secret;
      updated = updated.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`);
      changed = true;
    }

    if (!process.env.SESSION_ENCRYPTION_KEY || process.env.SESSION_ENCRYPTION_KEY.startsWith('change_me')) {
      const key = crypto.randomBytes(32).toString('hex');
      process.env.SESSION_ENCRYPTION_KEY = key;
      updated = updated.replace(/^SESSION_ENCRYPTION_KEY=.*$/m, `SESSION_ENCRYPTION_KEY=${key}`);
      changed = true;
    }

    if (!process.env.API_WEBHOOK_KEY || process.env.API_WEBHOOK_KEY.startsWith('change_me')) {
      const apiKey = crypto.randomBytes(24).toString('hex');
      process.env.API_WEBHOOK_KEY = apiKey;
      updated = updated.replace(/^API_WEBHOOK_KEY=.*$/m, `API_WEBHOOK_KEY=${apiKey}`);
      changed = true;
    }

    if (changed) {
      fs.writeFileSync(envPath, updated, 'utf8');
    }
  } else {
    const jwtSecret = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
    const sessionKey = process.env.SESSION_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
    const apiKey = process.env.API_WEBHOOK_KEY || crypto.randomBytes(24).toString('hex');
    process.env.JWT_SECRET = jwtSecret;
    process.env.SESSION_ENCRYPTION_KEY = sessionKey;
    process.env.API_WEBHOOK_KEY = apiKey;

    const template = [
      `PORT=${process.env.PORT || 4000}`,
      `NODE_ENV=${process.env.NODE_ENV || 'development'}`,
      `FRONTEND_URL=${process.env.FRONTEND_URL || 'http://localhost:3000'}`,
      `JWT_SECRET=${jwtSecret}`,
      `SESSION_ENCRYPTION_KEY=${sessionKey}`,
      `API_WEBHOOK_KEY=${apiKey}`,
      `GEMINI_API_KEY=${process.env.GEMINI_API_KEY || ''}`,
      `GEMINI_MODEL=${process.env.GEMINI_MODEL || 'gemini-4-neon'}`,
      `META_VERIFY_TOKEN=${process.env.META_VERIFY_TOKEN || ''}`,
      `META_APP_SECRET=${process.env.META_APP_SECRET || ''}`,
      `WHATSAPP_PROVIDER=${process.env.WHATSAPP_PROVIDER || 'web_js'}`,
      `WHATSAPP_DATA_DIR=./data/whatsapp-auth`,
      `PUPPETEER_EXECUTABLE_PATH=${process.env.PUPPETEER_EXECUTABLE_PATH || ''}`,
      `DB_PATH=./data/whatsapp_system.db`,
      `BACKUP_DIR=./data/backups`,
      `UPLOAD_DIR=./data/uploads`,
      `LOG_DIR=./data/logs`,
      ''
    ].join('\n');
    fs.writeFileSync(envPath, template, 'utf8');
  }
}

ensureEnvSecrets();

const config = {
  backendRoot,
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
  jwtSecret: process.env.JWT_SECRET,
  sessionEncryptionKey: process.env.SESSION_ENCRYPTION_KEY,
  apiWebhookKey: process.env.API_WEBHOOK_KEY,
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-4-neon',
  metaVerifyToken: process.env.META_VERIFY_TOKEN || '',
  metaAppSecret: process.env.META_APP_SECRET || '',
  whatsappProvider: process.env.WHATSAPP_PROVIDER || 'web_js',
  whatsappDataDir: resolveDir(process.env.WHATSAPP_DATA_DIR, './data/whatsapp-auth'),
  puppeteerExecutablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '',
  dbPath: resolveDir(process.env.DB_PATH, './data/whatsapp_system.db'),
  backupDir: resolveDir(process.env.BACKUP_DIR, './data/backups'),
  uploadDir: resolveDir(process.env.UPLOAD_DIR, './data/uploads'),
  logDir: resolveDir(process.env.LOG_DIR, './data/logs'),
  adminSeed: {
    username: process.env.ADMIN_USERNAME || '',
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || ''
  }
};

for (const dir of [
  path.dirname(config.dbPath),
  config.whatsappDataDir,
  config.backupDir,
  config.uploadDir,
  config.logDir
]) {
  fs.mkdirSync(dir, { recursive: true });
}

module.exports = config;
