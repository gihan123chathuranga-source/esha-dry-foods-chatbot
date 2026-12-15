import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getSafetyState } from '@/lib/safety';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const activity = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
      await transaction.safetyState.update({
        where: { id: 1 },
        data: { queuePaused: true }
      });
      await transaction.messageQueue.updateMany({
        where: { status: 'pending' },
        data: { status: 'paused' }
      });
      await transaction.campaign.updateMany({
        where: { status: 'running' },
        data: { status: 'paused' }
      });
      return recordActivity(transaction, {
        level: 'warn',
        category: 'queue',
        message: 'Message queue paused',
        userId: auth.user.id
      });
    });

    const state = await getSafetyState(prisma);
    await Promise.all([
      publishActivityEntry(activity),
      publishRealtimeEvent('safety:state', {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        halted_at: state.haltedAt,
        consecutive_failures: state.consecutiveFailures,
        queue_paused: state.queuePaused ? 1 : 0,
        last_sent_at: state.lastSentAt
      }),
      publishRealtimeEvent('queue:refresh'),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
