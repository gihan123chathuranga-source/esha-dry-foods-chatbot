import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { setSettingValue } from '@/lib/safety';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const settingsSchema = z.object({
  welcome: z.object({
    enabled: z.boolean(),
    message: z.string().trim().min(1).max(2000)
  }).strict().optional(),
  businessHours: z.object({
    enabled: z.boolean(),
    timezone: z.string().trim().min(1).max(60),
    start_time: z.string().regex(/^\d{2}:\d{2}$/),
    end_time: z.string().regex(/^\d{2}:\d{2}$/),
    active_days: z.array(z.number().int().min(0).max(6)).max(7),
    cooldown_minutes: z.coerce.number().int().min(15).max(1440),
    after_hours_message: z.string().trim().min(1).max(2000)
  }).strict().optional(),
  inboundPolicy: z.object({
    reply_to_unregistered_inbound: z.boolean()
  }).strict().optional(),
  ai: z.object({
    enabled: z.boolean()
  }).strict().optional()
}).strict().refine(
  (value) => value.welcome || value.businessHours || value.inboundPolicy || value.ai,
  'Provide at least one automation setting'
);

export async function PUT(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, settingsSchema);
    if ('response' in parsed) return parsed.response;

    const settings = parsed.data;
    const activity = await prisma.$transaction(async (transaction) => {
      if (settings.welcome) {
        await setSettingValue(transaction, 'automation_welcome', settings.welcome);
      }
      if (settings.businessHours) {
        await setSettingValue(transaction, 'automation_business_hours', settings.businessHours);
      }
      if (settings.inboundPolicy) {
        await setSettingValue(transaction, 'automation_inbound_policy', settings.inboundPolicy);
      }
      if (settings.ai) {
        await setSettingValue(transaction, 'automation_ai', settings.ai);
      }
      return recordActivity(transaction, {
        level: 'info',
        category: 'automation',
        message: 'Updated automation settings',
        userId: auth.user.id
      });
    });

    await Promise.all([
      publishActivityEntry(activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    const [welcome, businessHours, inboundPolicy, ai] = await Promise.all([
      transactionSetting('automation_welcome'),
      transactionSetting('automation_business_hours'),
      transactionSetting('automation_inbound_policy'),
      transactionSetting('automation_ai')
    ]);
    return NextResponse.json({ welcome, businessHours, inboundPolicy, ai });
  } catch (error) {
    return apiError(error);
  }
}

async function transactionSetting(key: string) {
  const setting = await prisma.setting.findUnique({ where: { key }, select: { value: true } });
  if (!setting) return null;
  try {
    return JSON.parse(setting.value) as unknown;
  } catch {
    throw new Error(`Stored automation setting '${key}' contains invalid JSON`);
  }
}
