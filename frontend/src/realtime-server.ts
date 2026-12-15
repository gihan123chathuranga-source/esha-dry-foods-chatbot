import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { jwtVerify } from 'jose';
import { PrismaClient } from '@prisma/client';
import { getWhatsAppWebStatus } from './lib/whatsapp-web.ts';

const prisma = new PrismaClient({ log: ['error'] });
const redisUrl = process.env.REDIS_URL || '';
const jwtSecret = process.env.JWT_SECRET || '';
const port = parsePort(process.env.REALTIME_PORT);
const allowedOrigins = (process.env.REALTIME_ALLOWED_ORIGINS || process.env.FRONTEND_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

async function startRealtimeServer() {
  if (!redisUrl) throw new Error('REDIS_URL is required for the Socket.IO service');
  if (Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 bytes');
  }
  if (!allowedOrigins.length || allowedOrigins.includes('*')) {
    throw new Error('Configure explicit REALTIME_ALLOWED_ORIGINS; wildcard CORS is not allowed');
  }

  const publisher = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const subscriber = publisher.duplicate();
  const server = createServer();
  const io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      methods: ['GET', 'POST'],
      credentials: true
    }
  });
  io.adapter(createAdapter(publisher, subscriber));
  io.use(async (socket, next) => {
    const token = typeof socket.handshake.auth?.token === 'string'
      ? socket.handshake.auth.token
      : '';
    if (!token) return next(new Error('Unauthorized'));
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(jwtSecret), {
        algorithms: ['HS256']
      });
      if (!payload.sub || !Number.isSafeInteger(Number(payload.sub)) || Number(payload.sub) < 1) {
        return next(new Error('Unauthorized'));
      }
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    socket.emit('whatsapp:status', getWhatsAppWebStatus());
    prisma.safetyState.findUnique({ where: { id: 1 } })
      .then((state) => {
        if (!state || !socket.connected) return;
        socket.emit('safety:state', {
          is_halted: Number(state.isHalted),
          halt_reason: state.haltReason,
          halted_at: state.haltedAt?.toISOString() || null,
          consecutive_failures: state.consecutiveFailures,
          queue_paused: Number(state.queuePaused),
          last_sent_at: state.lastSentAt?.toISOString() || null
        });
      })
      .catch((error) => {
        console.error('Unable to load initial Socket.IO safety state', {
          errorName: error instanceof Error ? error.name : 'UnknownError'
        });
      });
  });

  await Promise.all([waitForRedis(publisher), waitForRedis(subscriber)]);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  console.info('MySQL Socket.IO service listening', { port });

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info('Stopping Socket.IO service', { signal });
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await Promise.allSettled([publisher.quit(), subscriber.quit(), prisma.$disconnect()]);
  };
  process.once('SIGINT', () => { void stop('SIGINT'); });
  process.once('SIGTERM', () => { void stop('SIGTERM'); });
}

function waitForRedis(client: Redis) {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', reject);
  });
}

function parsePort(value: string | undefined) {
  const port = Number(value || 4010);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('REALTIME_PORT must be a valid TCP port');
  }
  return port;
}

startRealtimeServer().catch(async (error) => {
  console.error('Socket.IO service failed to start', {
    errorName: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : 'Unknown startup error'
  });
  await prisma.$disconnect();
  process.exitCode = 1;
});
