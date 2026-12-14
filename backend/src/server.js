const http = require('node:http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server: SocketIOServer } = require('socket.io');
const jwt = require('jsonwebtoken');

const config = require('./config/env');
const { initDatabase, closeDatabase } = require('./db/database');
const { setSocketIo, logActivity } = require('./services/activityService');
const safetyService = require('./services/safetyService');
const automationService = require('./services/automationService');
const queueWorker = require('./services/queueWorker');
const backupService = require('./services/backupService');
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
  initDatabase();

  const app = express();
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: config.frontendUrl,
      credentials: true
    })
  );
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

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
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

  // Global error handler
  app.use((err, _req, res, _next) => {
    logActivity('error', 'http', err.message || 'Unhandled server error');
    res.status(err.statusCode || 400).json({ error: err.message || 'Request failed' });
  });

  return app;
}

function wireWhatsAppEvents(io) {
  const provider = getWhatsAppProvider();

  provider.on('status', (status) => {
    io.emit('whatsapp:status', status);
  });

  provider.on('auth_failure', (msg) => {
    safetyService.triggerSafetyHalt(
      'AUTH_FAILURE',
      'WhatsApp session authentication failed. Outgoing queue halted for administrator review.',
      String(msg || '')
    );
  });

  provider.on('disconnected', (reason) => {
    if (String(reason).toUpperCase() === 'LOGOUT') {
      safetyService.createSafetyIncident({
        severity: 'warning',
        code: 'SESSION_LOGGED_OUT',
        message: 'WhatsApp session was logged out. Scan QR code again to reconnect.',
        haltSystem: false
      });
    }
  });

  provider.on('inbound_message', (inbound) => {
    try {
      Promise.resolve(automationService.handleInboundMessage(inbound)).catch((err) => {
        logActivity('error', 'automation', `Inbound handler error: ${err.message}`);
      });
    } catch (err) {
      logActivity('error', 'automation', `Inbound handler error: ${err.message}`);
    }
  });

  // Auto-initialize persisted WhatsApp session on server boot if using web_js
  // Only auto-start if auth folder already has a saved session, OR let user click Connect in UI
  const fs = require('node:fs');
  const path = require('node:path');
  const sessionFolder = path.join(config.whatsappDataDir, 'session-primary-session');
  if (config.whatsappProvider === 'web_js' && fs.existsSync(sessionFolder)) {
    logActivity('info', 'whatsapp', 'Existing WhatsApp session detected; restoring connection...');
    provider.initialize().catch((err) => {
      logActivity('error', 'whatsapp', `Auto-restore failed: ${err.message}`);
    });
  }
}

if (require.main === module) {
  const app = createApp();
  const server = http.createServer(app);

  const io = new SocketIOServer(server, {
    cors: {
      origin: config.frontendUrl,
      credentials: true
    }
  });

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
    socket.emit('safety:state', safetyService.getSafetyState());
  });

  setSocketIo(io);
  wireWhatsAppEvents(io);
  queueWorker.start();
  backupService.startBackupScheduler();

  server.listen(config.port, () => {
    logActivity('info', 'server', `Backend API & Socket.IO listening on http://localhost:${config.port}`);
  });

  let shuttingDown = false;
  async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logActivity('warn', 'server', `Received ${signal}; shutting down gracefully...`);

    queueWorker.stop();
    backupService.stopBackupScheduler();

    try {
      await getWhatsAppProvider().shutdown();
    } catch {
      // ignore
    }

    server.close(() => {
      closeDatabase();
      process.exit(0);
    });

    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 5000).unref();
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

module.exports = { createApp };
