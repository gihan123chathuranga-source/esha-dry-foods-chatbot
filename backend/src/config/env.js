const path = require('node:path');
const dotenv = require('dotenv');

const backendRoot = path.resolve(__dirname, '../..');
const envPath = path.join(backendRoot, '.env');

if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: envPath });
}

function resolveDir(relOrAbs, fallbackRel) {
  const target = relOrAbs || fallbackRel;
  return path.isAbsolute(target) ? target : path.resolve(backendRoot, target);
}

const config = {
  backendRoot,
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  serviceRole: process.env.SERVICE_ROLE || 'api',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
  databaseUrl: process.env.DATABASE_URL || '',
  redisUrl: process.env.REDIS_URL || '',
  jwtSecret: process.env.JWT_SECRET || '',
  sessionEncryptionKey: process.env.SESSION_ENCRYPTION_KEY || '',
  apiWebhookKey: process.env.API_WEBHOOK_KEY || '',
  backupEncryptionKey: process.env.BACKUP_ENCRYPTION_KEY || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-4-neon',
  whatsappProvider: process.env.WHATSAPP_PROVIDER || 'cloud_api',
  whatsappMode: process.env.WHATSAPP_MODE || 'test',
  metaTestNumberConfirmed: process.env.META_TEST_NUMBER_CONFIRMED === 'true',
  metaAccessToken: process.env.META_ACCESS_TOKEN || '',
  metaPhoneNumberId: process.env.META_PHONE_NUMBER_ID || '',
  metaBusinessAccountId: process.env.META_BUSINESS_ACCOUNT_ID || '',
  metaApiVersion: process.env.META_API_VERSION || '',
  metaVerifyToken: process.env.META_VERIFY_TOKEN || '',
  metaAppSecret: process.env.META_APP_SECRET || '',
  metaTestRecipients: (process.env.META_TEST_RECIPIENTS || '')
    .split(',')
    .map((phone) => phone.trim())
    .filter(Boolean),
  objectStorageEndpoint: process.env.OBJECT_STORAGE_ENDPOINT || '',
  objectStorageRegion: process.env.OBJECT_STORAGE_REGION || 'auto',
  objectStorageBucket: process.env.OBJECT_STORAGE_BUCKET || '',
  objectStorageAccessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID || '',
  objectStorageSecretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY || '',
  dbPath: resolveDir(process.env.DB_PATH, './data/whatsapp_system.db'),
  uploadDir: resolveDir(process.env.UPLOAD_DIR, './data/uploads'),
  backupDir: resolveDir(process.env.BACKUP_DIR, './data/backups'),
  logDir: resolveDir(process.env.LOG_DIR, './data/logs'),
  adminSeed: {
    username: process.env.ADMIN_USERNAME || '',
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || ''
  }
};

function validateRuntime() {
  const required = [
    ['DATABASE_URL', config.databaseUrl],
    ['REDIS_URL', config.redisUrl],
    ['JWT_SECRET', config.jwtSecret],
    ['SESSION_ENCRYPTION_KEY', config.sessionEncryptionKey],
    ['API_WEBHOOK_KEY', config.apiWebhookKey],
    ['BACKUP_ENCRYPTION_KEY', config.backupEncryptionKey],
    ['OBJECT_STORAGE_ENDPOINT', config.objectStorageEndpoint],
    ['OBJECT_STORAGE_BUCKET', config.objectStorageBucket],
    ['OBJECT_STORAGE_ACCESS_KEY_ID', config.objectStorageAccessKeyId],
    ['OBJECT_STORAGE_SECRET_ACCESS_KEY', config.objectStorageSecretAccessKey],
    ['META_ACCESS_TOKEN', config.metaAccessToken],
    ['META_PHONE_NUMBER_ID', config.metaPhoneNumberId],
    ['META_API_VERSION', config.metaApiVersion],
    ['META_VERIFY_TOKEN', config.metaVerifyToken],
    ['META_APP_SECRET', config.metaAppSecret]
  ];
  const missing = required.filter(([, value]) => !value).map(([name]) => name);

  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (config.jwtSecret.length < 32 || config.apiWebhookKey.length < 32) {
    throw new Error('JWT_SECRET and API_WEBHOOK_KEY must each contain at least 32 characters');
  }
  if (!/^[0-9a-f]{64}$/i.test(config.sessionEncryptionKey)) {
    throw new Error('SESSION_ENCRYPTION_KEY must be the existing 64-character hexadecimal key');
  }
  if (!/^[0-9a-f]{64}$/i.test(config.backupEncryptionKey)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be a 64-character hexadecimal key');
  }
  if (config.whatsappProvider !== 'cloud_api' || config.whatsappMode !== 'test') {
    throw new Error('This deployment is restricted to the Meta WhatsApp Cloud API test environment');
  }
  if (!config.metaTestNumberConfirmed) {
    throw new Error("Confirm that META_PHONE_NUMBER_ID belongs to Meta's test number before starting");
  }
  if (!/^v\d+\.\d+$/.test(config.metaApiVersion)) {
    throw new Error('META_API_VERSION must be a version in the form vN.N');
  }
  if (!config.metaTestRecipients.length) {
    throw new Error('META_TEST_RECIPIENTS must contain the allowlisted Meta test recipients');
  }
  if (config.metaTestRecipients.some((phone) => !/^\+?\d{7,15}$/.test(phone))) {
    throw new Error('Every META_TEST_RECIPIENTS value must be a phone number with country code');
  }
  if (!['api', 'worker'].includes(config.serviceRole)) {
    throw new Error('SERVICE_ROLE must be either api or worker');
  }
}

config.validateRuntime = validateRuntime;

module.exports = config;
