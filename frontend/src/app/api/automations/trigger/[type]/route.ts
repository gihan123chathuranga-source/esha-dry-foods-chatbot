import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import { normalizePhone } from '@/lib/phone';
import { prisma } from '@/lib/prisma';
import { inferMediaType } from '@/lib/media-storage';
import { enqueueMessage, QueueOperationError } from '@/lib/queue-service';

export const runtime = 'nodejs';

const triggerSchema = z.object({
  contactId: z.coerce.number().int().positive().optional(),
  phone: z.string().trim().min(1).max(64).optional(),
  templateId: z.coerce.number().int().positive().optional(),
  customBody: z.string().trim().max(4000).optional(),
  scheduledAt: z.string().nullable().optional().refine(
    (value) => !value || Number.isFinite(Date.parse(value)),
    'Invalid schedule date'
  ),
  variables: z.record(z.string(), z.union([z.string().max(1000), z.number()])).optional().default({})
}).strict();

const triggerTypes = {
  order_confirmation: 'order_confirmation',
  appointment_reminder: 'appointment_reminder',
  support: 'support'
} as const;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ type: string }> }
) {
  try {
    const { type } = await context.params;
    if (!Object.hasOwn(triggerTypes, type)) {
      return NextResponse.json({ error: 'Unsupported transactional trigger type' }, { status: 400 });
    }
    const webhookKey = process.env.API_WEBHOOK_KEY || '';
    const suppliedKey = request.headers.get('x-api-key') || '';
    const apiKeyAuthenticated = secureEqual(suppliedKey, webhookKey);
    let userId: number | null = null;
    if (!apiKeyAuthenticated) {
      const auth = await requireUser(request);
      if (auth.response) return auth.response;
      userId = auth.user.id;
    }

    const parsed = await parseJson(request, triggerSchema);
    if ('response' in parsed || (!parsed.data.contactId && !parsed.data.phone)) {
      return NextResponse.json(
        { error: 'Provide contactId or phone for an opted-in contact' },
        { status: 400 }
      );
    }
    const input = parsed.data;
    const phone = input.phone ? normalizePhone(input.phone) : null;
    if (input.phone && !phone) {
      return NextResponse.json({ error: 'Invalid recipient phone number' }, { status: 400 });
    }
    const contact = input.contactId
      ? await prisma.contact.findUnique({ where: { id: input.contactId } })
      : await prisma.contact.findUnique({ where: { phone: phone! } });
    if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 400 });
    if (input.contactId && phone && contact.phone !== phone) {
      return NextResponse.json({ error: 'contactId and phone do not match' }, { status: 400 });
    }

    const category = triggerTypes[type as keyof typeof triggerTypes];
    let template = input.templateId
      ? await prisma.template.findUnique({ where: { id: input.templateId } })
      : null;
    if (input.templateId && !template) {
      return NextResponse.json({ error: 'Template not found' }, { status: 400 });
    }
    if (!template && !input.customBody) {
      template = await prisma.template.findFirst({
        where: { category },
        orderBy: { id: 'asc' }
      });
    }
    const body = template?.content || input.customBody || '';
    if (!body.trim()) {
      return NextResponse.json({ error: 'Message body or template is required' }, { status: 400 });
    }
    const media = template?.mediaAssetId
      ? await prisma.mediaAsset.findFirst({
          where: { id: template.mediaAssetId, status: 'ready' },
          select: { id: true, mimeType: true, storageKey: true, originalName: true }
        })
      : null;
    if (template?.mediaAssetId && !media) {
      return NextResponse.json({ error: 'Template attachment is no longer available' }, { status: 409 });
    }
    const mediaType = media ? inferMediaType(media.mimeType) : null;
    if (media && !mediaType) {
      return NextResponse.json({ error: 'Template attachment type is unsupported' }, { status: 409 });
    }

    const result = await prisma.$transaction(async (transaction) => {
      const queued = await enqueueMessage(transaction, {
        contactId: contact.id,
        mediaAssetId: media?.id ?? null,
        messageType: type,
        body,
        mediaType: mediaType || 'none',
        mediaPath: media?.storageKey ?? '',
        mediaFilename: media?.originalName ?? '',
        scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
        variables: input.variables
      });
      if (queued.queued && queued.item) {
        await recordActivity(transaction, {
          level: 'info',
          category: 'automation',
          message: `Transactional ${type.replaceAll('_', ' ')} message queued`,
          userId,
          meta: { queueItemId: queued.item.id, contactId: contact.id }
        });
      }
      return queued;
    });

    if (!result.queued) {
      return NextResponse.json({ error: result.reason }, { status: 400 });
    }
    return NextResponse.json({ queuedItem: result.item }, { status: 201 });
  } catch (error) {
    if (error instanceof QueueOperationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}

function secureEqual(actual: string, expected: string) {
  if (!actual || !expected) return false;
  const actualHash = createHash('sha256').update(actual).digest();
  const expectedHash = createHash('sha256').update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash) && actual.length === expected.length;
}
