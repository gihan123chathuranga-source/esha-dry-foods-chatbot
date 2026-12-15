import { NextRequest, NextResponse } from 'next/server';
import { parse as parseCsv } from 'csv-parse/sync';
import { apiError } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { automationRuleSchema } from '@/lib/automation-contract';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 10_000;

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_FILE_BYTES + 64 * 1024) {
      return NextResponse.json({ error: 'CSV file exceeds the 5 MB limit' }, { status: 413 });
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Invalid multipart form data' }, { status: 400 });
    }
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: 'CSV file is required' }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: 'CSV file exceeds the 5 MB limit' }, { status: 413 });
    }

    let records: Record<string, string>[];
    try {
      records = parseCsv(Buffer.from(await file.arrayBuffer()), {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
        max_record_size: 64 * 1024,
        relax_column_count: false
      }) as Record<string, string>[];
    } catch {
      return NextResponse.json({ error: 'Failed to parse CSV' }, { status: 400 });
    }
    if (records.length > MAX_ROWS) {
      return NextResponse.json({ error: 'CSV exceeds the 10,000 row limit' }, { status: 413 });
    }

    let imported = 0;
    let skippedInvalid = 0;
    const validRules: Array<{
      name: string;
      triggerType: string;
      keywords: string[];
      matchMode: string;
      responseTemplate: string;
      cooldownMinutes: number;
      isActive: boolean;
    }> = [];
    for (const row of records) {
      const rawName = row.name || row.Name || row.rule_name || '';
      const rawKeywords = row.keywords || row.Keywords || row.keyword || '';
      const rawResponse = row.response_template || row.response || row.reply || row.Reply || '';
      const rawTrigger = (row.trigger_type || 'keyword').trim().toLowerCase();
      const rawMode = (row.match_mode || 'contains').trim().toLowerCase();
      const rawActive = String(row.is_active ?? 'true').trim().toLowerCase();
      const keywords = String(rawKeywords).split(/[;|,]/).map((value) => value.trim()).filter(Boolean);

      const parsed = automationRuleSchema.safeParse({
        name: rawName,
        trigger_type: ['keyword', 'order_inquiry', 'support', 'appointment'].includes(rawTrigger)
          ? rawTrigger
          : 'keyword',
        keywords,
        match_mode: ['contains', 'exact', 'starts_with'].includes(rawMode) ? rawMode : 'contains',
        response_template: rawResponse,
        cooldown_minutes: row.cooldown_minutes || 30,
        is_active: !['false', '0', 'no', 'off'].includes(rawActive)
      });
      if (!parsed.success) {
        skippedInvalid += 1;
        continue;
      }
      validRules.push({
        name: parsed.data.name,
        triggerType: parsed.data.trigger_type,
        keywords: parsed.data.keywords,
        matchMode: parsed.data.match_mode,
        responseTemplate: parsed.data.response_template,
        cooldownMinutes: parsed.data.cooldown_minutes,
        isActive: parsed.data.is_active
      });
    }

    const activity = await prisma.$transaction(async (transaction) => {
      for (let offset = 0; offset < validRules.length; offset += 500) {
        const batch = validRules.slice(offset, offset + 500);
        const result = await transaction.automationRule.createMany({ data: batch });
        imported += result.count;
      }
      return recordActivity(transaction, {
        level: 'info',
        category: 'automation',
        message: `Imported ${imported} automation rule(s) via CSV (${skippedInvalid} invalid skipped)`,
        userId: auth.user.id,
        meta: { imported, skippedInvalid, totalRows: records.length }
      });
    });

    await Promise.all([
      publishActivityEntry(activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ imported, skippedInvalid, totalRows: records.length });
  } catch (error) {
    return apiError(error);
  }
}
