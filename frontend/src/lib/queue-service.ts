import { randomUUID, createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { recordActivity } from '@/lib/activity';
import { normalizePhone } from '@/lib/phone';
import { checkContactConsent, createDedupeKey, getSafetyLimits, getSafetyState, renderContactMessage } from '@/lib/safety';

export class QueueOperationError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export function makeIdempotencyKey(userId: number, input: string) {
  return createHash('sha256').update(`${userId}\0${input}`).digest('hex');
}

export function serializeQueueItem(item: {
  id: number;
  campaignId: number | null;
  contactId: number | null;
  recipientPhone: string;
  recipientName: string;
  messageType: string;
  body: string;
  mediaType: string;
  mediaPath: string;
  mediaFilename: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  scheduledAt: Date;
  sentAt: Date | null;
  errorMessage: string;
  whatsappMessageId: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: item.id,
    campaign_id: item.campaignId,
    contact_id: item.contactId,
    recipient_phone: item.recipientPhone,
    recipient_name: item.recipientName,
    message_type: item.messageType,
    body: item.body,
    media_type: item.mediaType,
    media_path: item.mediaPath,
    media_filename: item.mediaFilename,
    status: item.status,
    attempts: item.attempts,
    max_attempts: item.maxAttempts,
    scheduled_at: item.scheduledAt,
    sent_at: item.sentAt,
    error_message: item.errorMessage,
    whatsapp_message_id: item.whatsappMessageId,
    created_at: item.createdAt,
    updated_at: item.updatedAt
  };
}

export async function enqueueMessage(
  transaction: Prisma.TransactionClient,
  input: {
    campaignId?: number | null;
    contactId: number;
    mediaAssetId?: number | null;
    messageType: string;
    body: string;
    mediaType?: string;
    mediaPath?: string;
    mediaFilename?: string;
    scheduledAt?: Date | null;
    sourceEventId?: string | null;
    idempotencyKey?: string;
    variables?: Record<string, unknown>;
  }
) {
  const key = input.idempotencyKey || randomUUID();
  const prior = await transaction.messageQueue.findUnique({
    where: { idempotencyKey: key }
  });
  if (prior) return { queued: false, skipped: true, existing: true, reason: 'Request already queued', item: serializeQueueItem(prior) };

  const safetyState = await getSafetyState(transaction);
  if (safetyState.isHalted) {
    throw new QueueOperationError('Sending is halted pending administrator safety review.', 409);
  }

  const allowInboundInquiry = ['welcome', 'after_hours', 'auto_reply'].includes(input.messageType);
  const consent = await checkContactConsent(transaction, input.contactId, { allowInboundInquiry });
  if (!consent.allowed || !consent.contact) {
    return { queued: false, skipped: true, existing: false, reason: consent.reason, item: null };
  }

  const contact = consent.contact;
  const phone = normalizePhone(contact.phone);
  if (!phone) {
    return { queued: false, skipped: true, existing: false, reason: 'Contact phone number is invalid', item: null };
  }
  const body = renderContactMessage(input.body, contact, input.variables);
  const dedupeKey = createDedupeKey({
    campaignId: input.campaignId ?? null,
    phone,
    body,
    messageType: input.messageType
  });

  const limits = await getSafetyLimits(transaction);
  const duplicate = await transaction.messageQueue.findFirst({
    where: {
      dedupeKey,
      status: { in: ['pending', 'processing', 'sent'] },
      ...(input.campaignId
        ? {}
        : { createdAt: { gte: new Date(Date.now() - limits.dedupe_window_minutes * 60_000) } })
    },
    select: { id: true }
  });
  if (duplicate) {
    return {
      queued: false,
      skipped: true,
      existing: false,
      reason: 'Duplicate message prevented by safety engine',
      item: null
    };
  }

  const created = await transaction.messageQueue.create({
    data: {
      campaignId: input.campaignId ?? null,
      contactId: contact.id,
      mediaAssetId: input.mediaAssetId ?? null,
      recipientPhone: phone,
      recipientName: contact.name,
      messageType: input.messageType,
      body,
      mediaType: input.mediaType || 'none',
      mediaPath: input.mediaPath || '',
      mediaFilename: input.mediaFilename || '',
      dedupeKey,
      idempotencyKey: key,
      sourceEventId: input.sourceEventId ?? null,
      status: 'pending',
      scheduledAt: input.scheduledAt ?? new Date()
    }
  });
  return { queued: true, skipped: false, existing: false, item: serializeQueueItem(created) };
}

export async function enqueueCampaign(
  transaction: Prisma.TransactionClient,
  campaignId: number,
  userId: number
) {
  await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
  const state = await getSafetyState(transaction);
  if (state.isHalted) {
    throw new QueueOperationError(
      'Cannot start campaign while safety system is halted. Administrator review required.',
      409
    );
  }

  const campaign = await transaction.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) throw new QueueOperationError('Campaign not found', 404);
  if (['cancelled', 'completed', 'halted_safety'].includes(campaign.status)) {
    throw new QueueOperationError(`Cannot start a ${campaign.status} campaign`);
  }

  const previousCount = await transaction.messageQueue.count({ where: { campaignId } });
  if (previousCount && campaign.status !== 'draft') {
    const groups = await transaction.messageQueue.groupBy({
      by: ['status'],
      where: { campaignId },
      _count: { _all: true }
    });
    const queueCounts = Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
    return {
      campaignId,
      totalRecipients: campaign.totalRecipients,
      queuedCount: queueCounts.pending || 0,
      skippedCount: campaign.skippedCount,
      skippedReasons: [],
      activity: null
    };
  }

  const activeCampaign = await transaction.campaign.findFirst({
    where: { status: 'running', id: { not: campaignId } },
    select: { id: true, name: true }
  });
  if (activeCampaign) {
    throw new QueueOperationError(
      `Another campaign ("${activeCampaign.name}") is already running. Concurrent campaigns are disabled for account safety.`,
      409
    );
  }

  const targetIds = parseTargetIds(campaign.targetIds);
  if (!targetIds.length) {
    throw new QueueOperationError(
      campaign.targetType === 'group'
        ? 'Select at least one group for this campaign'
        : 'Select at least one contact for this campaign'
    );
  }

  const contacts =
    campaign.targetType === 'group'
      ? await transaction.contact.findMany({
          where: { groups: { some: { groupId: { in: targetIds } } } }
        })
      : await transaction.contact.findMany({ where: { id: { in: targetIds } } });
  const uniqueContacts = [...new Map(contacts.map((contact) => [contact.phone, contact])).values()];
  const limits = await getSafetyLimits(transaction);
  if (uniqueContacts.length > limits.max_campaign_size) {
    throw new QueueOperationError(
      `Campaign has ${uniqueContacts.length} recipients, exceeding the safety maximum of ${limits.max_campaign_size} recipients per campaign.`
    );
  }

  let queuedCount = 0;
  let skippedCount = 0;
  const skippedReasons: Array<{ phone: string; reason: string }> = [];
  const scheduledAt = campaign.scheduledAt ?? new Date();

  for (const contact of uniqueContacts) {
    const result = await enqueueMessage(transaction, {
      campaignId: campaign.id,
      contactId: contact.id,
      mediaAssetId: campaign.mediaAssetId,
      messageType: 'campaign',
      body: campaign.messageBody,
      mediaType: campaign.mediaType,
      mediaPath: campaign.mediaPath,
      mediaFilename: campaign.mediaFilename,
      scheduledAt,
      idempotencyKey: makeIdempotencyKey(
        campaign.createdById ?? 0,
        `campaign:${campaign.id}:contact:${contact.id}`
      )
    });
    if (result.queued) {
      queuedCount += 1;
    } else {
      skippedCount += 1;
      skippedReasons.push({
        phone: contact.phone,
        reason: result.reason || 'Message was not queued'
      });
    }
  }

  const now = new Date();
  const status =
    queuedCount === 0
      ? 'cancelled'
      : campaign.scheduledAt && campaign.scheduledAt > now
      ? 'scheduled'
      : 'running';
  await transaction.campaign.update({
    where: { id: campaign.id },
    data: {
      status,
      totalRecipients: uniqueContacts.length,
      skippedCount,
      ...(status === 'running' ? { startedAt: campaign.startedAt ?? now } : {}),
      ...(status === 'cancelled' ? { completedAt: now } : {})
    }
  });

  const activity = await recordActivity(transaction, {
    level: 'info',
    category: 'campaign',
    message: 'Campaign queued',
    userId,
    meta: {
      campaignId: campaign.id,
      queuedCount,
      skippedCount,
      totalRecipients: uniqueContacts.length
    }
  });

  return {
    campaignId: campaign.id,
    totalRecipients: uniqueContacts.length,
    queuedCount,
    skippedCount,
    skippedReasons: skippedReasons.slice(0, 20),
    activity
  };
}

function parseTargetIds(value: Prisma.JsonValue): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))];
}


