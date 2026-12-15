import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { requireAdmin, requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getSafetyLimits, SAFETY_BOUNDS, setSettingValue } from '@/lib/safety';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const limitsSchema = z.object({
  daily_limit: z.coerce.number().int().optional(),
  hourly_limit: z.coerce.number().int().optional(),
  min_interval_seconds: z.coerce.number().int().optional(),
  max_campaign_size: z.coerce.number().int().optional(),
  consecutive_failure_threshold: z.coerce.number().int().optional(),
  dedupe_window_minutes: z.coerce.number().int().optional()
}).strict();

export async function PUT(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;

    const parsed = await parseJson(request, limitsSchema);
    if ('response' in parsed) return parsed.response;
    const current = await getSafetyLimits(prisma);
    const next = { ...current };
    for (const key of Object.keys(SAFETY_BOUNDS) as Array<keyof typeof SAFETY_BOUNDS>) {
      const input = parsed.data[key];
      if (input === undefined) continue;
      const bounds = SAFETY_BOUNDS[key];
      next[key] = Math.min(Math.max(input, bounds.min), bounds.max);
    }
    if (next.hourly_limit > next.daily_limit) next.hourly_limit = next.daily_limit;
    next.prevent_concurrent_campaigns = true;

    const activity = await prisma.$transaction(async (transaction) => {
      await setSettingValue(transaction, 'safety_limits', next);
      return recordActivity(transaction, {
        level: 'safety',
        category: 'safety_limits',
        message: 'Administrator updated protective sending limits',
        userId: auth.user.id,
        meta: next
      });
      await Promise.all([
        publishActivityEntry(activity),
        publishRealtimeEvent('stats:refresh')
      ]);
    });

    return NextResponse.json({ limits: next, bounds: SAFETY_BOUNDS });
  } catch (error) {
    return apiError(error);
  }
}
