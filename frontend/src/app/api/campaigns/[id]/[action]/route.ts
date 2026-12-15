import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { enqueueCampaign, QueueOperationError } from '@/lib/queue-service';
import { getSafetyState } from '@/lib/safety';
import { prisma } from '@/lib/prisma';
import { serializeCampaign } from '@/lib/campaign-contract';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; action: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const { id: rawId, action } = await context.params;
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ error: 'Invalid campaign ID' }, { status: 400 });
    }
    if (!['start', 'pause', 'resume', 'cancel'].includes(action)) {
      return NextResponse.json({ error: 'Unsupported campaign action' }, { status: 404 });
    }

    if (action === 'start') {
      const result = await prisma.$transaction(async (transaction) => {
        const enqueueResult = await enqueueCampaign(transaction, id, auth.user.id);
        const campaign = await transaction.campaign.findUniqueOrThrow({ where: { id } });
        const { activity, ...enqueueSummary } = enqueueResult;
        return { campaign, enqueueResult: enqueueSummary, activity };
      });
      if (result.activity) await publishActivityEntry(result.activity);
      await Promise.all([
        publishRealtimeEvent('queue:refresh'),
        publishRealtimeEvent('stats:refresh')
      ]);
      return NextResponse.json({
        campaign: serializeCampaign(result.campaign),
        enqueueResult: result.enqueueResult
      });
    }

    if (action === 'pause') {
      const activity = await prisma.$transaction(async (transaction) => {
        await transaction.campaign.updateMany({
          where: { id, status: { in: ['running', 'scheduled'] } },
          data: { status: 'paused' }
        });
        await transaction.messageQueue.updateMany({
          where: { campaignId: id, status: 'pending' },
          data: { status: 'paused' }
        });
        return recordActivity(transaction, {
          level: 'warn',
          category: 'campaign',
          message: 'Campaign paused',
          userId: auth.user.id,
          meta: { campaignId: id }
        });
      });
      await publishActivityEntry(activity);
      await Promise.all([
        publishRealtimeEvent('queue:refresh'),
        publishRealtimeEvent('stats:refresh')
      ]);
      return NextResponse.json({ ok: true });
    }

    if (action === 'resume') {
      const activity = await prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
        const state = await getSafetyState(transaction);
        if (state.isHalted) {
          throw new QueueOperationError(
            'Cannot resume while safety halt is active. Resolve safety incident first.',
            409
          );
        }
        const otherCampaign = await transaction.campaign.findFirst({
          where: { id: { not: id }, status: 'running' },
          select: { name: true }
        });
        if (otherCampaign) {
          throw new QueueOperationError(
            `Campaign "${otherCampaign.name}" is currently running. Only one campaign can run at a time.`,
            409
          );
        }
        await transaction.campaign.updateMany({
          where: { id, status: 'paused' },
          data: { status: 'running', startedAt: new Date() }
        });
        await transaction.messageQueue.updateMany({
          where: { campaignId: id, status: 'paused' },
          data: { status: 'pending' }
        });
        return recordActivity(transaction, {
          level: 'info',
          category: 'campaign',
          message: 'Campaign resumed',
          userId: auth.user.id,
          meta: { campaignId: id }
        });
      });
      await publishActivityEntry(activity);
      await Promise.all([
        publishRealtimeEvent('queue:refresh'),
        publishRealtimeEvent('stats:refresh')
      ]);
      return NextResponse.json({ ok: true });
    }

    const activity = await prisma.$transaction(async (transaction) => {
      await transaction.campaign.updateMany({
        where: {
          id,
          status: { in: ['draft', 'scheduled', 'running', 'paused', 'halted_safety'] }
        },
        data: { status: 'cancelled', completedAt: new Date() }
      });
      await transaction.messageQueue.updateMany({
        where: { campaignId: id, status: { in: ['pending', 'paused'] } },
        data: { status: 'cancelled' }
      });
      return recordActivity(transaction, {
        level: 'warn',
        category: 'campaign',
        message: 'Campaign cancelled',
        userId: auth.user.id,
        meta: { campaignId: id }
      });
    });
    await publishActivityEntry(activity);
    await Promise.all([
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
