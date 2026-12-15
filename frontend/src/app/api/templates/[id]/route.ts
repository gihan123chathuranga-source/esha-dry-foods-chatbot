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

const templateUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  category: z.enum([
    'general',
    'welcome',
    'order_confirmation',
    'appointment_reminder',
    'support',
    'after_hours'
  ]).optional(),
  content: z.string().trim().min(1).max(4000).optional(),
  mediaAssetId: z.number().int().positive().nullable().optional(),
  removeMedia: z.boolean().optional()
}).strict().refine(
  (value) => !(value.removeMedia && value.mediaAssetId !== undefined),
  'Choose either a media asset or remove media'
);

function parseId(value: string) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid template ID' }, { status: 400 });

    const parsed = await parseJson(request, templateUpdateSchema);
    if ('response' in parsed) return parsed.response;
    const existing = await prisma.template.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Template not found' }, { status: 404 });

    let media = null;
    if (parsed.data.mediaAssetId) {
      media = await prisma.mediaAsset.findFirst({
        where: {
          id: parsed.data.mediaAssetId,
          createdById: auth.user.id,
          status: 'ready'
        },
        select: { id: true, mimeType: true, storageKey: true, originalName: true }
      });
      if (!media) {
        return NextResponse.json({ error: 'Ready media upload not found' }, { status: 400 });
      }
    }
    const mediaType = media ? inferMediaType(media.mimeType) : null;
    if (media && !mediaType) {
      return NextResponse.json({ error: 'Stored media has an unsupported type' }, { status: 409 });
    }

    const removeMedia = parsed.data.removeMedia === true || parsed.data.mediaAssetId === null;
    const result = await prisma.$transaction(async (transaction) => {
      const updated = await transaction.template.update({
        where: { id },
        data: {
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
          ...(parsed.data.content !== undefined ? { content: parsed.data.content } : {}),
          ...(removeMedia
            ? {
                mediaAssetId: null,
                mediaType: 'none',
                mediaPath: '',
                mediaFilename: ''
              }
            : media
            ? {
                mediaAssetId: media.id,
                mediaType: mediaType || 'none',
                mediaPath: media.storageKey,
                mediaFilename: media.originalName
              }
            : {})
        }
      });
      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'templates',
          message: 'Template updated',
          userId: auth.user.id,
          meta: { templateId: id }
        }
      });
      return { template: updated, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ template: serializeTemplate(result.template) });
  } catch (error) {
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
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid template ID' }, { status: 400 });

    const result = await prisma.$transaction(async (transaction) => {
      const result = await transaction.template.deleteMany({ where: { id } });
      let activity = null;
      if (result.count) {
        activity = await transaction.activityLog.create({
          data: {
            level: 'warn',
            category: 'templates',
            message: 'Template deleted',
            userId: auth.user.id,
            meta: { templateId: id }
          }
        });
      }
      return { count: result.count, activity };
    });
    if (!result.count) return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    if (result.activity) await publishActivityEntry(result.activity);
    await publishRealtimeEvent('stats:refresh');
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
