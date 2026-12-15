import Redis from 'ioredis';
import { Emitter } from '@socket.io/redis-emitter';

export type RealtimeEvent =
  typeof REALTIME_EVENTS[number];

export const REALTIME_EVENTS = [
  'whatsapp:status',
  'safety:state',
  'safety:incident',
  'activity:new',
  'queue:refresh',
  'stats:refresh'
] as const;

let redisClient: Redis | null = null;
let socketEmitter: Emitter | null = null;
let warningLogged = false;

export async function publishRealtimeEvent(
  event: RealtimeEvent,
  payload?: unknown
): Promise<boolean> {
  const url = process.env.REDIS_URL;
  if (!url) {
    if (!warningLogged) {
      console.warn('Real-time events are disabled because REDIS_URL is not configured');
      warningLogged = true;
    }
    return false;
  }

  try {
    if (!redisClient || !socketEmitter) {
      const client = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        retryStrategy: () => null
      });
      client.on('error', (error) => {
        console.error('Realtime Redis connection failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError'
        });
      });
      await client.connect();
      redisClient = client;
      socketEmitter = new Emitter(client);
    }
    if (payload === undefined) socketEmitter.emit(event);
    else socketEmitter.emit(event, payload);
    return true;
  } catch (error) {
    console.error('Unable to publish real-time event', {
      event,
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    if (redisClient?.status === 'end' || redisClient?.status === 'close') {
      redisClient = null;
      socketEmitter = null;
    }
    return false;
  }
}
