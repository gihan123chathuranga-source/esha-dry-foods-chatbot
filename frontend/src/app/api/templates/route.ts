import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { inferMediaType } from '@/lib/media-storage';
import { serializeTemplate } from '@/lib/template-contract';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const templateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  category: z.enum([
    'general',
    'welcome',
    'order_confirmation',
    'appointment_reminder',
    'support',
    'after_hours'
  ]).optional().default('general'),
  content: z.string().trim().min(1).max(4000),
  mediaAssetId: z.number().int().positive().nullable().optional()
}).strict();

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const templates = await prisma.template.findMany({ orderBy: { id: 'desc' } });
    return NextResponse.json({ templates: templates.map(serializeTemplate) });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, templateSchema);
    if ('response' in parsed) return parsed.response;

    const media = parsed.data.mediaAssetId
      ? await getOwnedReadyMedia(parsed.data.mediaAssetId, auth.user.id)
      : null;
    if (parsed.data.mediaAssetId && !media) {
      return NextResponse.json({ error: 'Ready media upload not found' }, { status: 400 });
    }
    const mediaType = media ? inferMediaType(media.mimeType) : null;
    if (media && !mediaType) {
      return NextResponse.json({ error: 'Stored media has an unsupported type' }, { status: 409 });
    }

    const result = await prisma.$transaction(async (transaction) => {
      const created = await transaction.template.create({
        data: {
          name: parsed.data.name,
          category: parsed.data.category,
          content: parsed.data.content,
          mediaAssetId: media?.id ?? null,
          mediaType: mediaType || 'none',
          mediaPath: media?.storageKey ?? '',
          mediaFilename: media?.originalName ?? ''
        }
      });
      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'templates',
          message: 'Template created',
          userId: auth.user.id,
          meta: { templateId: created.id, hasMedia: Boolean(media) }
        }
      });
      return { template: created, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ template: serializeTemplate(result.template) }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}

async function getOwnedReadyMedia(id: number, userId: number) {
  return prisma.mediaAsset.findFirst({
    where: { id, createdById: userId, status: 'ready' },
    select: { id: true, mimeType: true, storageKey: true, originalName: true }
  });
}
