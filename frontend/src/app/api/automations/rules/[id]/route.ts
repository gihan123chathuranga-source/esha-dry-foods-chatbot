import { NextRequest, NextResponse } from 'next/server';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { automationRuleSchema, serializeAutomationRule } from '@/lib/automation-contract';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = Number((await context.params).id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ error: 'Invalid automation rule ID' }, { status: 400 });
    }

    const parsed = await parseJson(request, automationRuleSchema.partial().strict());
    if ('response' in parsed) return parsed.response;
    if (!Object.keys(parsed.data).length) {
      return NextResponse.json({ error: 'Provide at least one rule field to update' }, { status: 400 });
    }
    if (parsed.data.template_id) {
      const template = await prisma.template.findUnique({
        where: { id: parsed.data.template_id },
        select: { id: true }
      });
      if (!template) return NextResponse.json({ error: 'Template not found' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.automationRule.findUnique({ where: { id } });
      if (!existing) throw new RuleNotFoundError();
      const updated = await transaction.automationRule.update({
        where: { id },
        data: {
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(parsed.data.trigger_type !== undefined ? { triggerType: parsed.data.trigger_type } : {}),
          ...(parsed.data.keywords !== undefined ? { keywords: parsed.data.keywords } : {}),
          ...(parsed.data.match_mode !== undefined ? { matchMode: parsed.data.match_mode } : {}),
          ...(parsed.data.response_template !== undefined
            ? { responseTemplate: parsed.data.response_template }
            : {}),
          ...(parsed.data.template_id !== undefined ? { templateId: parsed.data.template_id } : {}),
          ...(parsed.data.cooldown_minutes !== undefined
            ? { cooldownMinutes: parsed.data.cooldown_minutes }
            : {}),
          ...(parsed.data.is_active !== undefined ? { isActive: parsed.data.is_active } : {})
        }
      });
      const activity = await recordActivity(transaction, {
        level: 'info',
        category: 'automation',
        message: 'Automation rule updated',
        userId: auth.user.id,
        meta: { ruleId: id }
      });
      return { rule: updated, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ rule: serializeAutomationRule(result.rule) });
  } catch (error) {
    if (error instanceof RuleNotFoundError) {
      return NextResponse.json({ error: 'Automation rule not found' }, { status: 404 });
    }
    return apiError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = Number((await context.params).id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ error: 'Invalid automation rule ID' }, { status: 400 });
    }
    const result = await prisma.$transaction(async (transaction) => {
      const result = await transaction.automationRule.deleteMany({ where: { id } });
      let activity = null;
      if (result.count) {
        activity = await recordActivity(transaction, {
          level: 'warn',
          category: 'automation',
          message: 'Automation rule deleted',
          userId: auth.user.id,
          meta: { ruleId: id }
        });
      }
      return { removed: result.count > 0, activity };
    });
    if (!result.removed) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    if (result.activity) await publishActivityEntry(result.activity);
    await publishRealtimeEvent('stats:refresh');
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}

class RuleNotFoundError extends Error {}
