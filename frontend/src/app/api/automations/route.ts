import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { getSettingValue } from '@/lib/safety';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_WELCOME = {
  enabled: false,
  message: 'Hello {{name}}, welcome! Thank you for opting in to updates from us. Reply STOP anytime to opt out.'
};
const DEFAULT_BUSINESS_HOURS = {
  enabled: false,
  timezone: 'UTC',
  start_time: '09:00',
  end_time: '18:00',
  active_days: [1, 2, 3, 4, 5],
  cooldown_minutes: 120,
  after_hours_message: 'Hi {{name}}, thanks for reaching out! Our team is currently offline. We will reply as soon as we return.'
};
const DEFAULT_INBOUND_POLICY = { reply_to_unregistered_inbound: false };
const DEFAULT_AI_SETTINGS = { enabled: false };

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const [welcome, businessHours, inboundPolicy, ai, rules] = await Promise.all([
      getSettingValue(prisma, 'automation_welcome', DEFAULT_WELCOME),
      getSettingValue(prisma, 'automation_business_hours', DEFAULT_BUSINESS_HOURS),
      getSettingValue(prisma, 'automation_inbound_policy', DEFAULT_INBOUND_POLICY),
      getSettingValue(prisma, 'automation_ai', DEFAULT_AI_SETTINGS),
      prisma.automationRule.findMany({ orderBy: { id: 'desc' } })
    ]);

    return NextResponse.json({
      welcome,
      businessHours,
      inboundPolicy,
      ai,
      rules: rules.map((rule) => ({
        id: rule.id,
        name: rule.name,
        trigger_type: rule.triggerType,
        keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
        match_mode: rule.matchMode,
        response_template: rule.responseTemplate,
        template_id: rule.templateId,
        cooldown_minutes: rule.cooldownMinutes,
        is_active: rule.isActive,
        hit_count: rule.hitCount,
        created_at: rule.createdAt,
        updated_at: rule.updatedAt
      }))
    });
  } catch (error) {
    return apiError(error);
  }
}
