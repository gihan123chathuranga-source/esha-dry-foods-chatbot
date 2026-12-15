import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { serializeCampaign } from '@/lib/campaign-contract';
import { publishActivityEntry, recordActivity } from '@/lib/activity';
import { inferMediaType } from '@/lib/media-storage';
import { enqueueCampaign, QueueOperationError } from '@/lib/queue-service';
import { prisma } from '@/lib/prisma';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  templateId: z.number().int().positive().nullable().optional(),
  mediaAssetId: z.number().int().positive().nullable().optional(),
  messageBody: z.string().trim().min(1).max(4000),
  targetType: z.enum(['contacts', 'group']),
  targetIds: z.array(z.number().int().positive()).min(1).max(5000),
  scheduledAt: z.string().nullable().optional().refine(
    (value) => !value || Number.isFinite(Date.parse(value)),
    'Invalid schedule date'
  ),
  startImmediately: z.boolean().optional().default(true)
}).strict();

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const campaigns = await prisma.campaign.findMany({
      orderBy: { id: 'desc' },
      take: 100
    });
    return NextResponse.json({ campaigns: campaigns.map(serializeCampaign) });
  } catch (error) {
    if (error instanceof QueueOperationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const parsedBody = await readCampaignBody(request);
    if (parsedBody.response) return parsedBody.response;
    const parsed = campaignSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid campaign input', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const template = data.templateId
      ? await prisma.template.findUnique({ where: { id: data.templateId } })
      : null;
    if (data.templateId && !template) {
      return NextResponse.json({ error: 'Template not found' }, { status: 400 });
    }

    const selectedMediaId = data.mediaAssetId ?? template?.mediaAssetId ?? null;
    const media = selectedMediaId
      ? await prisma.mediaAsset.findFirst({
          where: {
            id: selectedMediaId,
            status: 'ready',
            ...(data.mediaAssetId ? { createdById: auth.user.id } : {})
          },
          select: { id: true, mimeType: true, storageKey: true, originalName: true }
        })
      : null;
    if (selectedMediaId && !media) {
      return NextResponse.json({ error: 'Ready media upload not found' }, { status: 400 });
    }

    const mediaType = media ? inferMediaType(media.mimeType) : null;
    if (media && !mediaType) {
      return NextResponse.json({ error: 'Stored media has an unsupported type' }, { status: 409 });
    }
    const result = await prisma.$transaction(async (transaction) => {
      const campaign = await transaction.campaign.create({
        data: {
          name: data.name,
          templateId: data.templateId ?? null,
          mediaAssetId: media?.id ?? null,
          messageBody: data.messageBody,
          mediaType: mediaType || 'none',
          mediaPath: media?.storageKey ?? '',
          mediaFilename: media?.originalName ?? '',
          targetType: data.targetType,
          targetIds: [...new Set(data.targetIds)],
          status: 'draft',
          scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
          createdById: auth.user.id
        }
      });

      if (!data.startImmediately) {
        const activity = await recordActivity(transaction, {
          level: 'info',
          category: 'campaign',
          message: 'Campaign draft created',
          userId: auth.user.id,
          meta: { campaignId: campaign.id }
        });
        return { campaign, enqueueResult: undefined, activity };
      }

      const enqueueResult = await enqueueCampaign(transaction, campaign.id, auth.user.id);
      const updatedCampaign = await transaction.campaign.findUniqueOrThrow({
        where: { id: campaign.id }
      });
      const { activity, ...enqueueSummary } = enqueueResult;
      return { campaign: updatedCampaign, enqueueResult: enqueueSummary, activity };
    });

    if (result.activity) await publishActivityEntry(result.activity);
    if (result.enqueueResult) {
      await Promise.all([
        publishRealtimeEvent('queue:refresh'),
        publishRealtimeEvent('stats:refresh')
      ]);
    } else {
      await publishRealtimeEvent('stats:refresh');
    }
    return NextResponse.json(
      {
        campaign: serializeCampaign(result.campaign),
        ...(result.enqueueResult ? { enqueueResult: result.enqueueResult } : {})
      },
      { status: 201 }
    );
  } catch (error) {
    return apiError(error);
  }
}

async function readCampaignBody(request: NextRequest): Promise<
  { data: unknown; response?: never } | { response: NextResponse; data?: never }
> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    const parsed = await parseJson(request, campaignSchema);
    return 'response' in parsed ? { response: parsed.response } : { data: parsed.data };
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 64 * 1024) {
    return { response: NextResponse.json({ error: 'Campaign request is too large' }, { status: 413 }) };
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

  const targetIdsValue = form.get('targetIds');
  let targetIds: unknown = [];
  try {
    targetIds = typeof targetIdsValue === 'string' ? JSON.parse(targetIdsValue) : [];
  } catch {
    return { response: NextResponse.json({ error: 'Invalid campaign target IDs' }, { status: 400 }) };
  }
  const templateId = form.get('templateId');
  const mediaAssetId = form.get('mediaAssetId');
  const startImmediately = form.get('startImmediately');
  return {
    data: {
      name: form.get('name'),
      templateId: typeof templateId === 'string' && templateId ? Number(templateId) : null,
      mediaAssetId: typeof mediaAssetId === 'string' && mediaAssetId ? Number(mediaAssetId) : null,
      messageBody: form.get('messageBody'),
      targetType: form.get('targetType'),
      targetIds,
      scheduledAt: form.get('scheduledAt') || null,
      startImmediately: startImmediately !== 'false'
    }
  };
}
