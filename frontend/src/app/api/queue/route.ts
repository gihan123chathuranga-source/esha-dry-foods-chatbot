import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { serializeQueueItem } from '@/lib/queue-service';
import { getSafetyState } from '@/lib/safety';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const QUEUE_STATUSES = ['pending', 'processing', 'paused', 'sent', 'failed', 'cancelled', 'skipped'];

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const requestedStatus = request.nextUrl.searchParams.get('status') || 'all';
    const status = QUEUE_STATUSES.includes(requestedStatus) ? requestedStatus : 'all';
    const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit')) || 100, 1), 300);
    const where = status === 'all' ? {} : { status };

    const [items, grouped, state] = await Promise.all([
      prisma.messageQueue.findMany({
        where,
        orderBy: { id: 'desc' },
        take: limit
      }),
      prisma.messageQueue.groupBy({ by: ['status'], _count: { _all: true } }),
      getSafetyState(prisma)
    ]);

    const counts: Record<string, number> = Object.fromEntries(
      QUEUE_STATUSES.map((queueStatus) => [queueStatus, 0])
    );
    for (const group of grouped) counts[group.status] = group._count._all;

    return NextResponse.json({
      items: items.map(serializeQueueItem),
      counts,
      safetyState: {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        queue_paused: state.queuePaused ? 1 : 0
      }
    });
  } catch (error) {
    return apiError(error);
  }
}
