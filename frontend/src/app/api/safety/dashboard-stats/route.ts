import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { getSafetyLimits, getSafetyState } from '@/lib/safety';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const now = new Date();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const hourStart = new Date(now.getTime() - 60 * 60 * 1000);
    const [contacts, history, pendingQueue, state, limits, sentToday, sentLastHour] =
      await Promise.all([
        prisma.contact.groupBy({ by: ['optInStatus', 'blacklisted'], _count: { _all: true } }),
        prisma.messageHistory.groupBy({ by: ['direction', 'status'], _count: { _all: true } }),
        prisma.messageQueue.count({ where: { status: { in: ['pending', 'processing', 'paused'] } } }),
        getSafetyState(prisma),
        getSafetyLimits(prisma),
        prisma.messageHistory.count({
          where: { direction: 'outbound', status: 'sent', createdAt: { gte: dayStart } }
        }),
        prisma.messageHistory.count({
          where: { direction: 'outbound', status: 'sent', createdAt: { gte: hourStart } }
        })
      ]);

    const contactStats = { total: 0, opted_in: 0, opted_out: 0, pending: 0 };
    for (const group of contacts) {
      const count = group._count._all;
      contactStats.total += count;
      if (group.optInStatus === 'opted_in' && !group.blacklisted) contactStats.opted_in += count;
      if (group.optInStatus === 'opted_out' || group.blacklisted) contactStats.opted_out += count;
      if (group.optInStatus === 'pending' && !group.blacklisted) contactStats.pending += count;
    }

    const messages = { total_sent: 0, total_failed: 0, total_inbound: 0 };
    for (const group of history) {
      if (group.direction === 'inbound') messages.total_inbound += group._count._all;
      if (group.direction === 'outbound' && group.status === 'sent') {
        messages.total_sent += group._count._all;
      }
      if (group.direction === 'outbound' && group.status === 'failed') {
        messages.total_failed += group._count._all;
      }
    }

    return NextResponse.json({
      contacts: contactStats,
      messages,
      pendingQueue,
      quota: {
        sent_today: sentToday,
        daily_limit: limits.daily_limit,
        daily_remaining: Math.max(0, limits.daily_limit - sentToday),
        sent_last_hour: sentLastHour,
        hourly_limit: limits.hourly_limit,
        hourly_remaining: Math.max(0, limits.hourly_limit - sentLastHour),
        min_interval_seconds: limits.min_interval_seconds,
        max_campaign_size: limits.max_campaign_size
      },
      safety: {
        is_halted: state.isHalted ? 1 : 0,
        halt_reason: state.haltReason,
        consecutive_failures: state.consecutiveFailures,
        queue_paused: state.queuePaused ? 1 : 0
      }
    });
  } catch (error) {
    return apiError(error);
  }
}
