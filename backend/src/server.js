require('express-async-errors');

const http = require('node:http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server: SocketIOServer } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const Redis = require('ioredis');
const jwt = require('jsonwebtoken');

const config = require('./config/env');
const { initDatabase, closeDatabase, getDb } = require('./db/postgres');
const { setSocketIo, logActivity } = require('./services/activityService');
const safetyService = require('./services/safetyService');
const { getWhatsAppProvider } = require('./whatsapp');

const authRoutes = require('./routes/auth');
const whatsappRoutes = require('./routes/whatsapp');
const contactsRoutes = require('./routes/contacts');
const templatesRoutes = require('./routes/templates');
const campaignsRoutes = require('./routes/campaigns');
const queueRoutes = require('./routes/queue');
const automationsRoutes = require('./routes/automations');
const safetyRoutes = require('./routes/safety');
const aiRoutes = require('./routes/ai');
const metaWebhookRoutes = require('./routes/metaWebhook');

function createApp() {
  const app = express();
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.frontendUrl, credentials: true }));
  app.use(
    '/api/webhooks/whatsapp',
    express.raw({ type: 'application/json', limit: '2mb', inflate: false }),
    metaWebhookRoutes
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false
  });

  app.get('/api/health', async (_req, res) => {
    await getDb().prepare('SELECT 1 AS connected').get();
    res.json({
      status: 'ok',
      database: 'connected',
      provider: config.whatsappProvider,
      timestamp: new Date().toISOString()
    });
  });

  app.use('/api/auth', authLimiter, authRoutes);
  app.use('/api/whatsapp', whatsappRoutes);
  app.use('/api/contacts', contactsRoutes);
  app.use('/api/templates', templatesRoutes);
  app.use('/api/campaigns', campaignsRoutes);
  app.use('/api/queue', queueRoutes);
  app.use('/api/automations', automationsRoutes);
  app.use('/api/safety', safetyRoutes);
  app.use('/api/ai', aiRoutes);

  app.use((err, _req, res, _next) => {
    logActivity('error', 'http', err.message || 'Unhandled server error');
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Request failed' });
  });

  return app;
}

function waitForRedis(client) {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', reject);
  });
}

async function startServer() {
  config.validateRuntime();
  await initDatabase();

  const redisPublisher = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const redisSubscriber = redisPublisher.duplicate();
  try {
    await Promise.all([waitForRedis(redisPublisher), waitForRedis(redisSubscriber)]);
  } catch (error) {
    await Promise.allSettled([redisPublisher.quit(), redisSubscriber.quit(), closeDatabase()]);
    throw error;
  }

  const app = createApp();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: { origin: config.frontendUrl, credentials: true }
  });
  io.adapter(createAdapter(redisPublisher, redisSubscriber));

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || '';
    if (!token) return next(new Error('Unauthorized'));
    try {
      socket.user = jwt.verify(token, config.jwtSecret);
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    socket.emit('whatsapp:status', getWhatsAppProvider().getStatus());
    Promise.all([safetyService.getSafetyState(), safetyService.getSafetyOverview()])
      .then(([state]) => socket.emit('safety:state', state))
      .catch((error) => logActivity('error', 'socket', `Failed to load initial safety state: ${error.message}`));
  });

  setSocketIo(io);
  server.listen(config.port, () => {
    logActivity('info', 'server', `Backend API & Socket.IO listening on port ${config.port}`);
  });

  let shuttingDown = false;
  async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    await logActivity('warn', 'server', `Received ${signal}; shutting down gracefully...`);
    io.close(async () => {
      await Promise.allSettled([
        redisPublisher.quit(),
        redisSubscriber.quit(),
        closeDatabase()
      ]);
      process.exit(0);
    });

    setTimeout(async () => {
      await Promise.allSettled([
        redisPublisher.disconnect(),
        redisSubscriber.disconnect(),
        closeDatabase()
      ]);
      process.exit(1);
    }, 10000).unref();
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  return { app, server, io };
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`Backend startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createApp, startServer };
