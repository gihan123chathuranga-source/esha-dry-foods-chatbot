import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { checkContactConsent, getSafetyState } from '@/lib/safety';
import { QueueOperationError } from '@/lib/queue-service';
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
      return NextResponse.json({ error: 'Invalid queue item ID' }, { status: 400 });
    }
    if (!['pause', 'resume', 'cancel', 'retry'].includes(action)) {
      return NextResponse.json({ error: 'Unsupported queue action' }, { status: 404 });
    }

    if (action === 'retry') {
      const activity = await prisma.$transaction(async (transaction) => {
        const item = await transaction.messageQueue.findUnique({ where: { id } });
        if (!item || item.status !== 'failed') {
          throw new QueueOperationError('Only failed messages can be retried.', 409);
        }
        const state = await getSafetyState(transaction);
        if (state.isHalted) {
          throw new QueueOperationError('Cannot retry while safety halt is active.', 409);
        }
        if (!item.contactId) {
          throw new QueueOperationError('Message cannot be retried without a linked contact.', 409);
        }
        const consent = await checkContactConsent(transaction, item.contactId);
        if (!consent.allowed) {
          throw new QueueOperationError(`Cannot retry: ${consent.reason}`, 409);
        }
        await transaction.messageQueue.update({
          where: { id },
          data: { status: 'pending', errorMessage: '', scheduledAt: new Date() }
        });
        return recordActivity(transaction, {
          level: 'info',
          category: 'queue',
          message: 'Failed message queued for retry',
          userId: auth.user.id,
          meta: { queueItemId: id }
        });
      });
      await publishActivityEntry(activity);
      await Promise.all([
        publishRealtimeEvent('queue:refresh'),
        publishRealtimeEvent('stats:refresh')
      ]);
      return NextResponse.json({ ok: true });
    }

    const status = action === 'pause' ? 'paused' : action === 'resume' ? 'pending' : 'cancelled';
    const activity = await prisma.$transaction(async (transaction) => {
      await transaction.messageQueue.updateMany({
        where: {
          id,
          ...(action === 'pause'
            ? { status: 'pending' }
            : action === 'resume'
              ? { status: 'paused' }
              : { status: { in: ['pending', 'paused'] } })
        },
        data: { status }
      });
      const actionLabel = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'resumed';
      return recordActivity(transaction, {
        level: action === 'cancel' ? 'warn' : 'info',
        category: 'queue',
        message: `Queue item ${actionLabel}`,
        userId: auth.user.id,
        meta: { queueItemId: id }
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
