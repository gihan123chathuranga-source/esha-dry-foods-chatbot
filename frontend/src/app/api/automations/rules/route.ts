import { NextRequest, NextResponse } from 'next/server';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { automationRuleSchema, serializeAutomationRule } from '@/lib/automation-contract';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, automationRuleSchema);
    if ('response' in parsed) return parsed.response;
    if (parsed.data.template_id) {
      const template = await prisma.template.findUnique({
        where: { id: parsed.data.template_id },
        select: { id: true }
      });
      if (!template) return NextResponse.json({ error: 'Template not found' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (transaction) => {
      const created = await transaction.automationRule.create({
        data: {
          name: parsed.data.name,
          triggerType: parsed.data.trigger_type,
          keywords: parsed.data.keywords,
          matchMode: parsed.data.match_mode,
          responseTemplate: parsed.data.response_template,
          templateId: parsed.data.template_id ?? null,
          cooldownMinutes: parsed.data.cooldown_minutes,
          isActive: parsed.data.is_active
        }
      });
      const activity = await recordActivity(transaction, {
        level: 'info',
        category: 'automation',
        message: 'Automation rule created',
        userId: auth.user.id,
        meta: { ruleId: created.id }
      });
      return { rule: created, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ rule: serializeAutomationRule(result.rule) }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
