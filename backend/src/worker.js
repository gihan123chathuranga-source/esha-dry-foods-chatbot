const Redis = require('ioredis');
const { Emitter } = require('@socket.io/redis-emitter');
const config = require('./config/env');
const {
  initDatabase,
  closeDatabase,
  acquireWorkerLock
} = require('./db/postgres');
const queueWorker = require('./services/queueWorker');
const backupService = require('./services/backupService');
const { setSocketIo, logActivity } = require('./services/activityService');
const { getWhatsAppProvider } = require('./whatsapp');

async function waitForRedis(client) {
  if (client.status === 'ready') return;
  await new Promise((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', reject);
  });
}

async function startWorker() {
  config.validateRuntime();
  if (config.serviceRole !== 'worker') {
    throw new Error('Set SERVICE_ROLE=worker to start the background worker');
  }
  await initDatabase();
  let releaseWorkerLock;
  let redis;
  let provider;
  try {
    releaseWorkerLock = await acquireWorkerLock();
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    await waitForRedis(redis);

    const emitter = new Emitter(redis);
    setSocketIo(emitter);
    provider = getWhatsAppProvider();
    provider.on('status', (status) => {
      emitter.emit('whatsapp:status', status);
    });
    await provider.initialize();
    await queueWorker.start();
    backupService.startBackupScheduler();
    await logActivity('info', 'worker', 'Background worker and Cloud API provider initialized');
  } catch (error) {
    await Promise.allSettled([
      provider?.shutdown(),
      redis?.quit()
    ]);
    if (releaseWorkerLock) await Promise.allSettled([releaseWorkerLock()]);
    await Promise.allSettled([closeDatabase()]);
    throw error;
  }

  let stopping = false;
  async function stop(signal) {
    if (stopping) return;
    stopping = true;
    try {
      await queueWorker.stop();
      backupService.stopBackupScheduler();
      await logActivity('warn', 'worker', `Received ${signal}; stopping background worker`);
      await provider.shutdown();
    } finally {
      await Promise.allSettled([redis.quit(), releaseWorkerLock()]);
      await closeDatabase();
    }
  }

  process.on('SIGINT', () => stop('SIGINT').catch((error) => {
    console.error(`Worker shutdown failed: ${error.message}`);
    process.exitCode = 1;
  }));
  process.on('SIGTERM', () => stop('SIGTERM').catch((error) => {
    console.error(`Worker shutdown failed: ${error.message}`);
    process.exitCode = 1;
  }));
  return { stop };
}

if (require.main === module) {
  startWorker().catch((error) => {
    console.error(`Worker startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { startWorker };
