import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { inferMediaType } from '@/lib/media-storage';
import { makeIdempotencyKey, enqueueMessage, QueueOperationError } from '@/lib/queue-service';
import { prisma } from '@/lib/prisma';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const sendSchema = z.object({
  contactId: z.number().int().positive(),
  body: z.string().trim().min(1).max(4000),
  scheduledAt: z.string().nullable().optional().refine(
    (value) => !value || Number.isFinite(Date.parse(value)),
    'Invalid schedule date'
  ),
  templateId: z.number().int().positive().nullable().optional(),
  mediaAssetId: z.number().int().positive().nullable().optional()
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsedBody = await readSendBody(request);
    if (parsedBody.response) return parsedBody.response;
    const parsed = sendSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Contact and message body are required' }, { status: 400 });
    }

    const data = parsed.data;
    const template = data.templateId
      ? await prisma.template.findUnique({ where: { id: data.templateId } })
      : null;
    if (data.templateId && !template) {
      return NextResponse.json({ error: 'Template not found' }, { status: 400 });
    }
    const mediaAssetId = data.mediaAssetId ?? template?.mediaAssetId ?? null;
    const media = mediaAssetId
      ? await prisma.mediaAsset.findFirst({
          where: {
            id: mediaAssetId,
            status: 'ready',
            ...(data.mediaAssetId ? { createdById: auth.user.id } : {})
          },
          select: { id: true, mimeType: true, storageKey: true, originalName: true }
        })
      : null;
    if (mediaAssetId && !media) {
      return NextResponse.json({ error: 'Ready media upload not found' }, { status: 400 });
    }
    const mediaType = media ? inferMediaType(media.mimeType) : null;
    if (media && !mediaType) {
      return NextResponse.json({ error: 'Stored media has an unsupported type' }, { status: 409 });
    }

    const suppliedKey = request.headers.get('idempotency-key')?.trim();
    if (suppliedKey && (suppliedKey.length > 200 || /[\r\n]/.test(suppliedKey))) {
      return NextResponse.json({ error: 'Invalid Idempotency-Key header' }, { status: 400 });
    }
    const idempotencyKey = suppliedKey
      ? makeIdempotencyKey(auth.user.id, suppliedKey)
      : undefined;

    const result = await prisma.$transaction(async (transaction) => {
      const queued = await enqueueMessage(transaction, {
        contactId: data.contactId,
        mediaAssetId: media?.id ?? null,
        messageType: 'manual',
        body: data.body,
        mediaType: mediaType || 'none',
        mediaPath: media?.storageKey ?? '',
        mediaFilename: media?.originalName ?? '',
        scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
        idempotencyKey
      });

      let activity = null;
      if (queued.queued && queued.item) {
        activity = await recordActivity(transaction, {
          level: 'info',
          category: 'queue',
          message: 'Single message queued',
          userId: auth.user.id,
          meta: { queueItemId: queued.item.id }
        });
      } else if (queued.queued) {
        throw new Error('Queue insertion did not return the created item');
      }
      return { ...queued, activity };
    });

    if (!result.queued && !result.existing) {
      return NextResponse.json({ error: result.reason }, { status: 400 });
    }
    if (!result.item) throw new Error('Queue operation did not return an item');
    if (result.activity) await publishActivityEntry(result.activity);
    await Promise.all([
      publishRealtimeEvent('queue:refresh'),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json(
      { item: result.item },
      { status: result.existing ? 200 : 201 }
    );
  } catch (error) {
    if (error instanceof QueueOperationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}

async function readSendBody(request: NextRequest): Promise<
  { data: unknown; response?: never } | { response: NextResponse; data?: never }
> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    const parsed = await parseJson(request, sendSchema);
    return 'response' in parsed ? { response: parsed.response } : { data: parsed.data };
  }

  const length = Number(request.headers.get('content-length') || 0);
  if (length > 64 * 1024) {
    return { response: NextResponse.json({ error: 'Message request is too large' }, { status: 413 }) };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { response: NextResponse.json({ error: 'Invalid multipart form data' }, { status: 400 }) };
  }
  const media = form.get('media');
  if (media instanceof File && media.size > 0) {
    return {
      response: NextResponse.json(
        { error: 'Upload attachments through the secure media upload endpoint first' },
        { status: 400 }
      )
    };
  }
  const templateId = form.get('templateId');
  const mediaAssetId = form.get('mediaAssetId');
  return {
    data: {
      contactId: Number(form.get('contactId')),
      body: form.get('body'),
      scheduledAt: form.get('scheduledAt') || null,
      templateId: typeof templateId === 'string' && templateId ? Number(templateId) : null,
      mediaAssetId: typeof mediaAssetId === 'string' && mediaAssetId ? Number(mediaAssetId) : null
    }
  };
}
