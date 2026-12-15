import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getSafetyState } from '@/lib/safety';
import { QueueOperationError } from '@/lib/queue-service';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const activity = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
      const state = await getSafetyState(transaction);
      if (state.isHalted) {
        throw new QueueOperationError('Cannot resume queue while safety halt is active.', 409);
      }

      const activeCampaign = await transaction.campaign.findFirst({
        where: { status: 'running' },
        select: { name: true }
      });
      const pausedCampaigns = await transaction.campaign.count({ where: { status: 'paused' } });
      if (activeCampaign && pausedCampaigns > 0) {
        throw new QueueOperationError(
          `Campaign "${activeCampaign.name}" is already running. Pause it before resuming the queue.`,
          409
        );
      }
      if (pausedCampaigns > 1) {
        throw new QueueOperationError(
          'Multiple campaigns are paused. Resume campaigns individually to preserve the single-campaign safety limit.',
          409
        );
      }

      await transaction.safetyState.update({
        where: { id: 1 },
        data: { queuePaused: false }
      });
      await transaction.messageQueue.updateMany({
        where: { status: 'paused' },
        data: { status: 'pending' }
      });
      await transaction.campaign.updateMany({
        where: { status: 'paused' },
        data: { status: 'running', startedAt: new Date() }
      });
      return recordActivity(transaction, {
        level: 'info',
        category: 'queue',
        message: 'Message queue resumed',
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
    if (error instanceof QueueOperationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}
