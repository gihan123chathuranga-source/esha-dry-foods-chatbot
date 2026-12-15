import type { Prisma } from '@prisma/client';
import { publishRealtimeEvent } from '@/lib/realtime';

type ActivityWriter = Pick<Prisma.TransactionClient, 'activityLog'>;

export async function recordActivity(
  transaction: ActivityWriter,
  input: {
    level: 'info' | 'warn' | 'error' | 'safety';
    category: string;
    message: string;
    userId?: number | null;
    meta?: Prisma.InputJsonObject;
  }
) {
  return transaction.activityLog.create({
    data: {
      level: input.level,
      category: input.category,
      message: input.message,
      userId: input.userId ?? null,
      meta: input.meta ?? {}
    }
  });
}

export async function publishActivityEntry(entry: {
  id: number;
  level: string;
  category: string;
  message: string;
  meta: Prisma.JsonValue;
  createdAt: Date;
}) {
  await publishRealtimeEvent('activity:new', {
    id: entry.id,
    level: entry.level,
    category: entry.category,
    message: entry.message,
    meta: entry.meta,
    created_at: entry.createdAt
  });
}
