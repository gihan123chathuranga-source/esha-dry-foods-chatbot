import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireAdmin, requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getSafetyState } from '@/lib/safety';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const resolveSchema = z.object({
  resolutionNotes: z.string().trim().min(5, 'Provide at least 5 characters explaining review outcome').max(2048),
  resumeQueue: z.boolean().optional().default(false)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;

    const parsed = await parseJson(request, resolveSchema);
    if ('response' in parsed) return parsed.response;
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
      const current = await getSafetyState(transaction);
      if (!current.isHalted) {
        throw new SafetyResolutionError('Safety system is not halted.', 409);
      }

      const now = new Date();
      await transaction.safetyIncident.updateMany({
        where: { resolved: false },
        data: {
          resolved: true,
          resolvedById: auth.user.id,
          resolutionNotes: parsed.data.resolutionNotes,
          resolvedAt: now
        }
      });
      const updated = await transaction.safetyState.update({
        where: { id: 1 },
        data: {
          isHalted: false,
          haltReason: '',
          haltedAt: null,
          consecutiveFailures: 0,
          queuePaused: !parsed.data.resumeQueue,
          reviewedById: auth.user.id,
          reviewedAt: now
        }
      });

      if (parsed.data.resumeQueue) {
        await transaction.messageQueue.updateMany({
          where: { status: 'paused' },
          data: { status: 'pending', errorMessage: '' }
        });
        await transaction.campaign.updateMany({
          where: { status: 'halted_safety' },
          data: { status: 'running', startedAt: now }
        });
      }
      const activity = await recordActivity(transaction, {
        level: 'safety',
        category: 'safety_resolved',
        message: 'Administrator reviewed and cleared safety halt',
        userId: auth.user.id,
        meta: { resumeQueue: parsed.data.resumeQueue }
      });
      return { state: updated, activity };
    });
    const state = result.state;
    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('safety:state', {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        halted_at: state.haltedAt,
        consecutive_failures: state.consecutiveFailures,
        queue_paused: state.queuePaused ? 1 : 0
      }),
      publishRealtimeEvent('queue:refresh'),
      publishRealtimeEvent('stats:refresh')
    ]);

    return NextResponse.json({
      state: {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        halted_at: state.haltedAt,
        consecutive_failures: state.consecutiveFailures,
        queue_paused: state.queuePaused ? 1 : 0
      }
    });
  } catch (error) {
    if (error instanceof SafetyResolutionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}

class SafetyResolutionError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}
