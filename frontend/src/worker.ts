import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient, type Prisma } from '@prisma/client';
import { assertQrOnlyProvider, getWhatsAppWebStatus } from './lib/whatsapp-web.ts';
import { normalizePhone, renderTemplate } from './lib/phone.ts';
import { MEDIA_TYPES } from './lib/media-storage.ts';
import { publishRealtimeEvent } from './lib/realtime.ts';
import { toLegacySafetyIncidentEvent } from './lib/realtime-contract.ts';
import {
  AI_HISTORY_LIMIT,
  AI_REQUEST_LIMIT,
  AI_RETENTION_DAYS,
  buildBusinessSystemInstruction,
  createConversationExternalId,
  generateGeminiReply,
  retrieveBusinessKnowledge
} from './lib/ai-service.ts';
import {
  getRetryDelayMs,
  isOutsideBusinessHours,
  matchesAutomationKeyword,
  normalizeInboundCommand
} from './lib/worker-contract.ts';

const prisma = new PrismaClient({ log: ['error'] });
const WORKER_LEASE_MS = 180_000;
const MAX_INBOUND_ATTEMPTS = 5;
const PROVIDER = process.env.WHATSAPP_PROVIDER || 'web_js';
const POLL_INTERVAL_MS = parseBoundedInteger(process.env.WORKER_POLL_INTERVAL_MS, 1000, 60_000, 2000);
let stopping = false;

process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function run() {
  assertQrOnlyProvider(PROVIDER);
  const status = getWhatsAppWebStatus();
  throw new Error(status.lastError);

  console.info('MySQL message worker started', { pollIntervalMs: POLL_INTERVAL_MS });
  try {
    while (!stopping) {
      try {
        await activateScheduledCampaigns();
        await processNextInboundEvent();
        await processNextGeminiJob();
        await processNextStatusEvent();
        await processNextQueueItem();
      } catch (error) {
        console.error('Worker iteration failed', {
          errorName: error instanceof Error ? 'Error' : 'UnknownError'
        });
      }
      if (!stopping) await delay(POLL_INTERVAL_MS);
    }
  } finally {
    await prisma.$disconnect();
    console.info('MySQL message worker stopped');
  }
}

async function activateScheduledCampaigns() {
  const now = new Date();
  const result = await prisma.campaign.updateMany({
    where: { status: 'scheduled', scheduledAt: { lte: now } },
    data: { status: 'running', startedAt: now }
  });
  if (result.count > 0) {
    await publishQueueRefresh();
  }
}

async function processNextInboundEvent() {
  let processedId: number | null = null;
  try {
    const result = await prisma.$transaction(async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM whatsapp_inbound_events
        WHERE status = 'pending'
        ORDER BY id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      `;
      if (!rows.length) return null;
      const event = await transaction.whatsAppInboundEvent.findUniqueOrThrow({
        where: { id: rows[0].id }
      });
      processedId = event.id;

      const phone = normalizePhone(event.phone);
      if (!phone) {
        await transaction.whatsAppInboundEvent.update({
          where: { id: event.id },
          data: { status: 'failed', attempts: { increment: 1 }, errorMessage: 'Invalid sender phone number' }
        });
        return { changed: true, safetyChanged: false };
      }

      const contact = await transaction.contact.upsert({
        where: { phone },
        create: {
          phone,
          name: event.profileName || phone,
          tags: [],
          customFields: {}
        },
        update: {}
      });
      await transaction.$queryRaw`SELECT id FROM contacts WHERE id = ${contact.id} FOR UPDATE`;
      if (event.messageHistoryId) {
        await transaction.messageHistory.update({
          where: { id: event.messageHistoryId },
          data: { contactId: contact.id, contactName: contact.name }
        });
      }

      const command = normalizeInboundCommand(event.body);
      if (command === 'opt_out') {
        const now = new Date();
        await transaction.contact.update({
          where: { id: contact.id },
          data: { optInStatus: 'opted_out', optOutAt: now }
        });
        await transaction.consentEvent.create({
          data: {
            contactId: contact.id,
            status: 'opted_out',
            source: 'whatsapp_inbound',
            details: { externalMessageId: event.externalMessageId }
          }
        });
        await transaction.messageQueue.updateMany({
          where: { contactId: contact.id, status: { in: ['pending', 'paused'] } },
          data: { status: 'cancelled', errorMessage: 'Cancelled after inbound opt-out' }
        });
      } else if (command === 'opt_in') {
        await transaction.contact.update({
          where: { id: contact.id },
          data: { optInStatus: 'opted_in', optInAt: new Date(), optOutAt: null, optInSource: 'whatsapp_inbound' }
        });
        await transaction.consentEvent.create({
          data: {
            contactId: contact.id,
            status: 'opted_in',
            source: 'whatsapp_inbound',
            details: { externalMessageId: event.externalMessageId }
          }
        });
      } else {
        await maybeQueueInboundReply(transaction, event, contact);
      }

      await transaction.whatsAppInboundEvent.update({
        where: { id: event.id },
        data: { status: 'processed', errorMessage: '' }
      });
      return { changed: true, safetyChanged: false };
    });
    if (result?.changed) {
      await publishQueueRefresh();
    }
  } catch (error) {
    if (processedId !== null) await recordInboundFailure(processedId, error);
    throw error;
  }
}

async function maybeQueueInboundReply(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  event: {
    id: number;
    externalMessageId: string;
    phone: string;
    body: string;
  },
  contact: {
    id: number;
    name: string;
    phone: string;
    email: string;
    optInStatus: string;
    blacklisted: boolean;
    welcomedAt: Date | null;
    lastAfterHoursReplyAt: Date | null;
    customFields: unknown;
  }
) {
  if (contact.blacklisted || contact.optInStatus === 'opted_out') return;
  const inboundPolicy = await readSetting(transaction, 'automation_inbound_policy', {
    reply_to_unregistered_inbound: false
  });
  const canReply = contact.optInStatus === 'opted_in' ||
    (contact.optInStatus === 'pending' && inboundPolicy.reply_to_unregistered_inbound === true);
  if (!canReply) return;

  const safety = await transaction.safetyState.findUnique({ where: { id: 1 } });
  if (!safety || safety.isHalted) return;

  const welcome = await readSetting(transaction, 'automation_welcome', {
    enabled: false,
    message: ''
  });
  if (welcome.enabled && contact.optInStatus === 'opted_in' && !contact.welcomedAt) {
    await createAutomaticReply(transaction, event, contact, welcome.message, 'welcome');
    await transaction.contact.update({ where: { id: contact.id }, data: { welcomedAt: new Date() } });
    return;
  }

  if (event.body.trim()) {
    const rules = await transaction.automationRule.findMany({
      where: { isActive: true },
      include: { template: { include: { mediaAsset: true } } },
      orderBy: { id: 'asc' }
    });
    const rule = rules.find((candidate) =>
      getKeywords(candidate.keywords).some((keyword) =>
        matchesAutomationKeyword(event.body, keyword, candidate.matchMode)
      )
    );
    if (rule) {
      const cooldown = await transaction.automationCooldown.findUnique({
        where: { ruleId_contactPhone: { ruleId: rule.id, contactPhone: contact.phone } }
      });
      const now = new Date();
      const allowedAfter = cooldown
        ? cooldown.lastTriggeredAt.getTime() + rule.cooldownMinutes * 60_000
        : 0;
      if (now.getTime() >= allowedAfter) {
        const response = rule.template?.content || rule.responseTemplate;
        if (rule.template?.mediaAssetId && !rule.template.mediaAsset) {
          throw new Error('Automation template media asset is missing');
        }
        await createAutomaticReply(
          transaction,
          event,
          contact,
          response,
          'auto_reply',
          rule.template?.mediaAsset || null
        );
        await transaction.automationCooldown.upsert({
          where: { ruleId_contactPhone: { ruleId: rule.id, contactPhone: contact.phone } },
          create: {
            ruleId: rule.id,
            contactId: contact.id,
            contactPhone: contact.phone,
            lastTriggeredAt: now
          },
          update: { contactId: contact.id, lastTriggeredAt: now }
        });
        await transaction.automationRule.update({
          where: { id: rule.id },
          data: { hitCount: { increment: 1 } }
        });
        return;
      }
    }
  }

  const businessHours = await readSetting(transaction, 'automation_business_hours', {
    enabled: false,
    timezone: 'UTC',
    start_time: '09:00',
    end_time: '18:00',
    active_days: [1, 2, 3, 4, 5],
    cooldown_minutes: 120,
    after_hours_message: ''
  });
  const now = new Date();
  const afterHoursCoolingDown = Boolean(
    contact.lastAfterHoursReplyAt &&
    contact.lastAfterHoursReplyAt.getTime() + businessHours.cooldown_minutes * 60_000 > now.getTime()
  );
  if (
    businessHours.enabled &&
    businessHours.after_hours_message &&
    isOutsideBusinessHours(now, businessHours) &&
    !afterHoursCoolingDown
  ) {
    await createAutomaticReply(transaction, event, contact, businessHours.after_hours_message, 'after_hours');
    await transaction.contact.update({
      where: { id: contact.id },
      data: { lastAfterHoursReplyAt: now }
    });
    return;
  }

  const aiSettings = await readSetting(transaction, 'automation_ai', { enabled: false });
  if (aiSettings.enabled && event.body.trim()) {
    const dedupeKey = `gemini:${createHash('sha256').update(event.externalMessageId).digest('hex')}`;
    await transaction.backgroundJob.createMany({
      data: [{
        type: 'inbound_gemini',
        status: 'pending',
        payload: { inboundEventId: event.id },
        dedupeKey,
        runAt: now,
        maxAttempts: 5
      }],
      skipDuplicates: true
    });
  }
}

async function createAutomaticReply(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  event: { externalMessageId: string; body: string },
  contact: {
    id: number;
    name: string;
    phone: string;
    email: string;
    customFields: unknown;
  },
  template: string,
  messageType: string,
  mediaAsset: {
    id: number;
    storageKey: string;
    originalName: string;
    mimeType: string;
    status: string;
  } | null = null
) {
  const body = renderTemplate(template, {
    name: contact.name,
    phone: contact.phone,
    email: contact.email,
    customFields: isRecord(contact.customFields) ? contact.customFields : {}
  }, {
    message: event.body,
    inbound_body: event.body
  });
  if ((!body.trim() && !mediaAsset) || body.length > 4000) return;
  if (mediaAsset && mediaAsset.status !== 'ready') {
    throw new Error('Automation template media asset is not ready for delivery');
  }
  const mediaInfo = mediaAsset
    ? MEDIA_TYPES[mediaAsset.mimeType as keyof typeof MEDIA_TYPES]
    : null;
  if (mediaAsset && !mediaInfo) {
    throw new Error('Automation template media MIME type is unsupported');
  }
  const idempotencyKey = createHash('sha256')
    .update(`inbound:${event.externalMessageId}:${messageType}`)
    .digest('hex');
  const prior = await transaction.messageQueue.findUnique({ where: { idempotencyKey } });
  if (prior) return;
  const dedupeKey = createHash('sha256')
    .update(`inbound:${event.externalMessageId}:${contact.phone}`)
    .digest('hex');
  await transaction.messageQueue.create({
    data: {
      contactId: contact.id,
      recipientPhone: contact.phone,
      recipientName: contact.name,
      messageType,
      body,
      mediaType: mediaInfo?.mediaType || 'none',
      mediaAssetId: mediaAsset?.id || null,
      mediaPath: mediaAsset?.storageKey || '',
      mediaFilename: mediaAsset?.originalName || '',
      dedupeKey,
      idempotencyKey,
      sourceEventId: event.externalMessageId,
      status: 'pending',
      scheduledAt: new Date()
    }
  });
}

async function processNextGeminiJob() {
  const claimed = await prisma.$transaction(async (transaction) => {
    const now = new Date();
    const rows = await transaction.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM background_jobs
      WHERE type = 'inbound_gemini'
        AND (
          (status = 'pending' AND run_at <= ${now})
          OR (status = 'processing' AND locked_until <= ${now})
        )
      ORDER BY run_at, id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `;
    if (!rows.length) return null;
    const priorExecutions = await transaction.jobExecution.findMany({
      where: { jobId: rows[0].id, status: 'running' },
      select: { id: true }
    });
    if (priorExecutions.length) {
      await transaction.jobExecution.updateMany({
        where: { id: { in: priorExecutions.map((entry) => entry.id) } },
        data: {
          status: 'abandoned',
          finishedAt: now,
          error: 'Worker lease expired before execution completed.'
        }
      });
    }
    const job = await transaction.backgroundJob.update({
      where: { id: rows[0].id },
      data: {
        status: 'processing',
        attempts: { increment: 1 },
        lockedUntil: new Date(now.getTime() + WORKER_LEASE_MS)
      }
    });
    if (job.attempts > job.maxAttempts) {
      await transaction.backgroundJob.update({
        where: { id: job.id },
        data: { status: 'failed', lockedUntil: null, lastError: 'Maximum AI job attempts exceeded.' }
      });
      return null;
    }
    const execution = await transaction.jobExecution.create({
      data: { jobId: job.id, status: 'running' }
    });
    return { job, executionId: execution.id };
  });
  if (!claimed) return;

  try {
    const payload = isRecord(claimed.job.payload) ? claimed.job.payload : {};
    const inboundEventId = Number(payload.inboundEventId);
    if (!Number.isSafeInteger(inboundEventId) || inboundEventId < 1) {
      throw new Error('Invalid inbound Gemini job payload');
    }
    const event = await prisma.whatsAppInboundEvent.findUnique({
      where: { id: inboundEventId }
    });
    if (!event || event.status !== 'processed') {
      await completeGeminiJob(claimed.job.id, claimed.executionId, {
        ignored: 'Inbound event is unavailable'
      });
      return;
    }
    const phone = normalizePhone(event.phone);
    const contact = phone ? await prisma.contact.findUnique({ where: { phone } }) : null;
    if (!contact || contact.blacklisted || contact.optInStatus === 'opted_out') {
      await completeGeminiJob(claimed.job.id, claimed.executionId, {
        ignored: 'Contact is not eligible for an AI reply'
      });
      return;
    }
    const inboundPolicy = await prisma.setting.findUnique({
      where: { key: 'automation_inbound_policy' },
      select: { value: true }
    });
    const allowPending = inboundPolicy
      ? safeJsonRecord(inboundPolicy.value).reply_to_unregistered_inbound === true
      : false;
    if (contact.optInStatus !== 'opted_in' && !(contact.optInStatus === 'pending' && allowPending)) {
      await completeGeminiJob(claimed.job.id, claimed.executionId, {
        ignored: 'Contact consent is not active'
      });
      return;
    }

    const safety = await prisma.safetyState.findUnique({ where: { id: 1 } });
    if (!safety || safety.isHalted || safety.queuePaused) {
      await completeGeminiJob(claimed.job.id, claimed.executionId, {
        ignored: 'Safety controls currently pause automatic replies'
      });
      return;
    }

    const conversationExternalId = createConversationExternalId(`whatsapp:${phone}`);
    const conversation = await prisma.aIConversation.upsert({
      where: { provider_externalId: { provider: 'whatsapp', externalId: conversationExternalId } },
      create: { provider: 'whatsapp', externalId: conversationExternalId },
      update: {}
    });
    const lockKey = createHash('sha256')
      .update(`ai-inbound-lock:${conversation.id}`)
      .digest('hex');
    if (!(await acquireAiConversationLock(lockKey))) {
      await deferGeminiJob(claimed.job.id, claimed.executionId);
      return;
    }

    try {
      if (!(await consumeAiRequestBudget(conversation.id))) {
        await completeGeminiJob(claimed.job.id, claimed.executionId, {
          ignored: 'AI reply rate limit reached'
        });
        return;
      }
      const retentionCutoff = new Date(Date.now() - AI_RETENTION_DAYS * 24 * 60 * 60 * 1000);
      await prisma.aIMessage.deleteMany({
        where: { conversationId: conversation.id, createdAt: { lt: retentionCutoff } }
      });
      const history = await prisma.aIMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { id: 'desc' },
        take: AI_HISTORY_LIMIT,
        select: { role: true, content: true }
      });
      history.reverse();
      const knowledge = await retrieveBusinessKnowledge(
        [...history.map((entry) => entry.content), event.body].join('\n')
      );
      const reply = await generateGeminiReply({
        history,
        message: event.body,
        systemInstruction: buildBusinessSystemInstruction(knowledge)
      });
      const activity = await prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT id FROM contacts WHERE id = ${contact.id} FOR UPDATE`;
        const latestContact = await transaction.contact.findUniqueOrThrow({
          where: { id: contact.id }
        });
        const latestSafety = await transaction.safetyState.findUniqueOrThrow({
          where: { id: 1 }
        });
        const latestPolicy = await readSetting(
          transaction,
          'automation_inbound_policy',
          { reply_to_unregistered_inbound: false }
        );
        const stillAllowed = !latestContact.blacklisted &&
          latestContact.optInStatus !== 'opted_out' &&
          (latestContact.optInStatus === 'opted_in' ||
            (latestContact.optInStatus === 'pending' && latestPolicy.reply_to_unregistered_inbound));
        if (!stillAllowed || latestSafety.isHalted || latestSafety.queuePaused) {
          await completeGeminiJobInTransaction(transaction, claimed.job.id, claimed.executionId, {
            ignored: 'Consent or safety state changed while generating the reply'
          });
          return null;
        }

        const userSourceId = createHash('sha256')
          .update(`${event.externalMessageId}:user`)
          .digest('hex');
        const assistantSourceId = createHash('sha256')
          .update(`${event.externalMessageId}:assistant`)
          .digest('hex');
        await transaction.aIMessage.createMany({
          data: [
            {
              conversationId: conversation.id,
              role: 'user',
              content: event.body,
              sourceEventId: userSourceId
            },
            {
              conversationId: conversation.id,
              role: 'assistant',
              content: reply,
              sourceEventId: assistantSourceId
            }
          ],
          skipDuplicates: true
        });
        const idempotencyKey = createHash('sha256')
          .update(`inbound-gemini:${event.externalMessageId}`)
          .digest('hex');
        const existingQueueItem = await transaction.messageQueue.findUnique({
          where: { idempotencyKey },
          select: { id: true }
        });
        if (!existingQueueItem) {
          await transaction.messageQueue.create({
            data: {
              contactId: latestContact.id,
              recipientPhone: latestContact.phone,
              recipientName: latestContact.name,
              messageType: 'auto_reply',
              body: reply,
              mediaType: 'none',
              idempotencyKey,
              sourceEventId: event.externalMessageId,
              status: 'pending',
              scheduledAt: new Date()
            }
          });
        }
        await transaction.aIConversation.update({
          where: { id: conversation.id },
          data: { updatedAt: new Date() }
        });
        await completeGeminiJobInTransaction(transaction, claimed.job.id, claimed.executionId, {
          replyQueued: !existingQueueItem
        });
        return createActivity(transaction, 'info', 'ai', 'Inbound Gemini reply queued', {
          inboundEventId: event.id,
          conversationId: conversation.id
        });
      });
      if (activity) await publishActivity(activity);
      await publishQueueRefresh();
    } finally {
      await prisma.authRateLimit.deleteMany({ where: { bucketKey: lockKey } });
    }
  } catch (error) {
    await failGeminiJob(claimed.job.id, claimed.executionId, claimed.job.attempts, claimed.job.maxAttempts, error);
    throw error;
  }
}

async function acquireAiConversationLock(lockKey: string) {
  return prisma.$transaction(async (transaction) => {
    const now = new Date();
    const inserted = await transaction.authRateLimit.createMany({
      data: [{ bucketKey: lockKey, hitCount: 1, windowStartedAt: now }],
      skipDuplicates: true
    });
    await transaction.$queryRaw`
      SELECT bucket_key FROM auth_rate_limits WHERE bucket_key = ${lockKey} FOR UPDATE
    `;
    const current = await transaction.authRateLimit.findUniqueOrThrow({
      where: { bucketKey: lockKey }
    });
    if (inserted.count === 0 && now.getTime() - current.windowStartedAt.getTime() < 120_000) {
      return false;
    }
    if (inserted.count === 0) {
      await transaction.authRateLimit.update({
        where: { bucketKey: lockKey },
        data: { hitCount: 1, windowStartedAt: now }
      });
    }
    return true;
  });
}

async function consumeAiRequestBudget(conversationId: number) {
  return prisma.$transaction(async (transaction) => {
    const now = new Date();
    const minuteStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
    const rateKey = createHash('sha256')
      .update(`ai-rate:whatsapp:${conversationId}:${minuteStart.toISOString()}`)
      .digest('hex');
    await transaction.$executeRaw`
      INSERT INTO auth_rate_limits (bucket_key, hit_count, window_started_at, updated_at)
      VALUES (${rateKey}, 1, ${minuteStart}, ${now})
      ON DUPLICATE KEY UPDATE hit_count = hit_count + 1, updated_at = ${now}
    `;
    const rate = await transaction.authRateLimit.findUniqueOrThrow({
      where: { bucketKey: rateKey },
      select: { hitCount: true }
    });
    return rate.hitCount <= AI_REQUEST_LIMIT;
  });
}

async function completeGeminiJob(jobId: number, executionId: number, result: Prisma.InputJsonObject) {
  await prisma.$transaction((transaction) =>
    completeGeminiJobInTransaction(transaction, jobId, executionId, result)
  );
}

async function completeGeminiJobInTransaction(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  jobId: number,
  executionId: number,
  result: Prisma.InputJsonObject
) {
  const now = new Date();
  await transaction.backgroundJob.update({
    where: { id: jobId },
    data: { status: 'completed', lockedUntil: null, lastError: '' }
  });
  await transaction.jobExecution.update({
    where: { id: executionId },
    data: { status: 'succeeded', finishedAt: now, result }
  });
}

async function deferGeminiJob(jobId: number, executionId: number) {
  const now = new Date();
  await prisma.$transaction(async (transaction) => {
    await transaction.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: 'pending',
        attempts: { decrement: 1 },
        runAt: new Date(now.getTime() + 15_000),
        lockedUntil: null
      }
    });
    await transaction.jobExecution.update({
      where: { id: executionId },
      data: { status: 'deferred', finishedAt: now, error: 'Conversation is already being processed.' }
    });
  });
}

async function failGeminiJob(
  jobId: number,
  executionId: number,
  attempts: number,
  maxAttempts: number,
  error: unknown
) {
  const now = new Date();
  const retry = attempts < maxAttempts;
  const message = 'Gemini inbound reply generation failed.';
  const result = await prisma.$transaction(async (transaction) => {
    await transaction.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: retry ? 'pending' : 'failed',
        runAt: retry ? new Date(now.getTime() + getRetryDelayMs(attempts)) : undefined,
        lockedUntil: null,
        lastError: retry ? '' : message
      }
    });
    await transaction.jobExecution.update({
      where: { id: executionId },
      data: {
        status: retry ? 'retrying' : 'failed',
        finishedAt: now,
        error: message
      }
    });
    if (!retry) {
      return createActivity(transaction, 'error', 'ai', message, {
        jobId,
        errorName: error instanceof Error ? error.name : 'UnknownError'
      });
    }
    return null;
  });
  if (result) await publishActivity(result);
}

function safeJsonRecord(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function processNextStatusEvent() {
  const processed = await prisma.$transaction(async (transaction) => {
    const rows = await transaction.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM whatsapp_status_events
      WHERE processed_at IS NULL
      ORDER BY id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `;
    if (!rows.length) return false;
    const event = await transaction.whatsAppStatusEvent.findUniqueOrThrow({
      where: { id: rows[0].id }
    });
    await transaction.messageHistory.updateMany({
      where: { direction: 'outbound', whatsappMessageId: event.whatsappMessageId },
      data: {
        status: event.status.slice(0, 32),
        errorMessage: event.status === 'failed' ? event.errorMessage : ''
      }
    });
    await transaction.whatsAppStatusEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date() }
    });
    return true;
  });
  if (processed) await publishQueueRefresh();
}

async function processNextQueueItem() {
  const claimed = await claimQueueItem();
  if (!claimed) return;
  let sendResult: { messageId: string };
  try {
    sendResult = await deliverQueueItem(claimed.item);
  } catch (error) {
    if (error instanceof PreflightPauseError) {
      await finishQueueItem(claimed.item, claimed.token, { kind: 'deferred' });
      return;
    }
    if (error instanceof PreflightSkipError) {
      await finishQueueItem(claimed.item, claimed.token, {
        kind: 'skipped',
        errorMessage: error.message
      });
      return;
    }
    const errorDetails = isRecord(error) ? error : {};
    const uncertain = !(error instanceof PermanentDeliveryError) &&
      errorDetails.deliveryOutcome !== 'rejected';
    const retryable = !uncertain && !(error instanceof PermanentDeliveryError) &&
      errorDetails.retryable === true;
    const errorMessage = error instanceof PermanentDeliveryError
      ? error.message
      : 'WhatsApp delivery failed; check the Web.js service logs.';
    console.error('Queue delivery failed', {
      queueItemId: claimed.item.id,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      outcome: uncertain ? 'uncertain' : 'known_failure'
    });
    await finishQueueItem(claimed.item, claimed.token, {
      kind: 'failed',
      errorMessage,
      retryable: retryable && claimed.item.attempts < claimed.item.maxAttempts
    });
    return;
  }
  await finishQueueItem(claimed.item, claimed.token, { kind: 'sent', messageId: sendResult.messageId });
}

async function claimQueueItem() {
  const token = randomUUID();
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
    const safety = await transaction.safetyState.findUnique({ where: { id: 1 } });
    if (!safety) throw new Error('Safety state has not been initialized');
    const now = new Date();
    if (safety.isHalted || safety.queuePaused) return null;

    if (safety.deliveryLockUntil && safety.deliveryLockUntil > now) return null;
    const stale = await transaction.messageQueue.findFirst({
      where: { status: 'processing', updatedAt: { lt: new Date(now.getTime() - WORKER_LEASE_MS) } },
      orderBy: { id: 'asc' }
    });
    if (stale) {
      const incident = await raiseSafetyIncident(transaction, {
        code: 'delivery_outcome_unknown',
        message: 'A worker lease expired during message delivery. The outcome is unknown; automatic retry was prevented.',
        details: { queueItemId: stale.id }
      });
      await transaction.messageQueue.update({
        where: { id: stale.id },
        data: {
          status: 'failed',
          errorMessage: 'Delivery outcome unknown after worker lease expiry; manual review required.'
        }
      });
      await transaction.messageHistory.create({
        data: {
          direction: 'outbound',
          contactId: stale.contactId,
          campaignId: stale.campaignId,
          queueId: stale.id,
          phone: stale.recipientPhone,
          contactName: stale.recipientName,
          messageType: stale.messageType,
          body: stale.body,
          mediaType: stale.mediaType,
          mediaFilename: stale.mediaFilename,
          status: 'failed',
          errorMessage: 'Delivery outcome unknown after worker lease expiry; manual review required.'
        }
      });
      if (stale.campaignId) {
        await transaction.campaign.update({
          where: { id: stale.campaignId },
          data: { failedCount: { increment: 1 } }
        });
      }
      await transaction.safetyState.update({
        where: { id: 1 },
        data: {
          deliveryLockToken: '',
          deliveryLockUntil: null,
          isHalted: true,
          queuePaused: true,
          haltReason: incident.message,
          haltedAt: now,
          consecutiveFailures: { increment: 1 },
          lastIncidentId: incident.id
        }
      });
      await pauseQueueForSafety(transaction);
      const activity = await createActivity(transaction, 'safety', 'safety', incident.message, {
        incidentId: incident.id,
        queueItemId: stale.id
      });
      return { safetyChanged: true, item: null, activity };
    }

    if (safety.deliveryLockToken && safety.deliveryLockUntil && safety.deliveryLockUntil <= now) {
      await transaction.safetyState.update({
        where: { id: 1 },
        data: { deliveryLockToken: '', deliveryLockUntil: null }
      });
    }

    const limits = await getSafetyLimits(transaction);
    if (safety.lastSentAt && safety.lastSentAt.getTime() + limits.min_interval_seconds * 1000 > now.getTime()) {
      return null;
    }
    const [dailyCount, hourlyCount] = await Promise.all([
      transaction.messageHistory.count({
        where: {
          direction: 'outbound',
          status: { in: ['sent', 'delivered', 'read', 'failed'] },
          whatsappMessageId: { not: '' },
          createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) }
        }
      }),
      transaction.messageHistory.count({
        where: {
          direction: 'outbound',
          status: { in: ['sent', 'delivered', 'read', 'failed'] },
          whatsappMessageId: { not: '' },
          createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) }
        }
      })
    ]);
    if (dailyCount >= limits.daily_limit || hourlyCount >= limits.hourly_limit) return null;

    const item = await transaction.messageQueue.findFirst({
      where: {
        status: 'pending',
        scheduledAt: { lte: now },
        OR: [{ campaignId: null }, { campaign: { status: 'running' } }]
      },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }]
    });
    if (!item) return null;

    const candidateContact = item.contactId
      ? await transaction.contact.findUnique({ where: { id: item.contactId } })
      : null;
    const allowedInboundReply = ['welcome', 'after_hours', 'auto_reply'].includes(item.messageType);
    const inboundPolicy = allowedInboundReply
      ? await readSetting(transaction, 'automation_inbound_policy', { reply_to_unregistered_inbound: false })
      : { reply_to_unregistered_inbound: false };
    const consentAllowed = candidateContact &&
      !candidateContact.blacklisted &&
      candidateContact.optInStatus !== 'opted_out' &&
      (candidateContact.optInStatus === 'opted_in' ||
        (allowedInboundReply && candidateContact.optInStatus === 'pending' && inboundPolicy.reply_to_unregistered_inbound));
    if (!consentAllowed) {
      await transaction.messageQueue.update({
        where: { id: item.id },
        data: { status: 'skipped', errorMessage: candidateContact ? 'Explicit consent is not active' : 'Contact no longer exists' }
      });
      await transaction.messageHistory.create({
        data: {
          direction: 'outbound',
          contactId: item.contactId,
          campaignId: item.campaignId,
          queueId: item.id,
          phone: item.recipientPhone,
          contactName: item.recipientName,
          messageType: item.messageType,
          body: item.body,
          mediaType: item.mediaType,
          mediaFilename: item.mediaFilename,
          status: 'skipped',
          errorMessage: candidateContact ? 'Explicit consent is not active' : 'Contact no longer exists'
        }
      });
      if (item.campaignId) {
        await transaction.campaign.update({
          where: { id: item.campaignId },
          data: { skippedCount: { increment: 1 } }
        });
        await completeCampaignIfDrained(transaction, item.campaignId);
      }
      return { safetyChanged: false, item: null };
    }

    const updated = await transaction.messageQueue.update({
      where: { id: item.id },
      data: { status: 'processing', attempts: { increment: 1 } }
    });
    await transaction.safetyState.update({
      where: { id: 1 },
      data: { deliveryLockToken: token, deliveryLockUntil: new Date(now.getTime() + WORKER_LEASE_MS) }
    });
    return { safetyChanged: false, item: updated, token };
  }).then(async (result) => {
    if (result?.safetyChanged) {
      await publishSafetyState();
      const activity = 'activity' in result ? result.activity : null;
      await publishSafetyIncidentFromActivity(activity ?? null);
    }
    if (result && 'activity' in result && result.activity) await publishActivity(result.activity);
    if (result?.item === null) {
      await publishQueueRefresh();
      return null;
    }
    return result?.item && 'token' in result ? { item: result.item, token: result.token } : null;
  });
}

async function deliverQueueItem(item: {
  id: number;
  recipientPhone: string;
  body: string;
  mediaType: string;
  mediaPath: string;
  mediaFilename: string;
  mediaAssetId: number | null;
  contactId: number | null;
  campaignId: number | null;
  messageType: string;
  attempts: number;
  maxAttempts: number;
}): Promise<{ messageId: string }> {
  const [safety, currentItem] = await Promise.all([
    prisma.safetyState.findUnique({ where: { id: 1 } }),
    prisma.messageQueue.findUnique({
      where: { id: item.id },
      include: { contact: true, mediaAsset: true, campaign: true }
    })
  ]);
  if (!safety || safety.isHalted || safety.queuePaused) throw new PreflightPauseError();
  if (!currentItem || currentItem.status !== 'processing') throw new PreflightPauseError();
  if (
    !currentItem.contact ||
    currentItem.contact.blacklisted ||
    currentItem.contact.optInStatus === 'opted_out' ||
    (currentItem.contact.optInStatus !== 'opted_in' &&
      !(['welcome', 'after_hours', 'auto_reply'].includes(item.messageType) &&
        currentItem.contact.optInStatus === 'pending' &&
        await inboundRepliesAllowed()))
  ) {
    throw new PreflightSkipError('Contact consent changed before delivery.');
  }
  if (currentItem.campaign && currentItem.campaign.status !== 'running') {
    throw new PreflightPauseError();
  }
  if (item.mediaType !== 'none') {
    const asset = currentItem.mediaAsset;
    if (!asset || asset.status !== 'ready' || asset.storageKey !== item.mediaPath) {
      throw new PermanentDeliveryError('Message attachment is no longer available.');
    }
    if (!['image', 'document', 'pdf'].includes(item.mediaType)) {
      throw new PermanentDeliveryError('Unsupported WhatsApp media type.');
    }
  }
  throw new PermanentDeliveryError(
    'The QR-only Web.js adapter is not configured; no message was sent.'
  );
}

async function inboundRepliesAllowed() {
  const setting = await prisma.setting.findUnique({
    where: { key: 'automation_inbound_policy' },
    select: { value: true }
  });
  if (!setting) return false;
  try {
    return JSON.parse(setting.value).reply_to_unregistered_inbound === true;
  } catch {
    return false;
  }
}

async function finishQueueItem(
  item: { id: number; campaignId: number | null; contactId: number | null; recipientPhone: string; recipientName: string; messageType: string; body: string; mediaType: string; mediaFilename: string },
  token: string,
  outcome:
    | { kind: 'sent'; messageId: string }
    | { kind: 'failed'; errorMessage: string; retryable: boolean }
    | { kind: 'skipped'; errorMessage: string }
    | { kind: 'deferred' }
) {
  const activity = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM safety_state WHERE id = 1 FOR UPDATE`;
    const state = await transaction.safetyState.findUniqueOrThrow({ where: { id: 1 } });
    if (state.deliveryLockToken !== token) return null;
    const now = new Date();
    if (outcome.kind === 'deferred') {
      const campaign = item.campaignId
        ? await transaction.campaign.findUnique({ where: { id: item.campaignId }, select: { status: true } })
        : null;
      const status = campaign?.status === 'cancelled'
        ? 'cancelled'
        : state.isHalted || state.queuePaused || campaign?.status === 'paused'
          ? 'paused'
          : 'pending';
      await transaction.messageQueue.update({
        where: { id: item.id },
        data: {
          status,
          attempts: { decrement: 1 },
          errorMessage: ''
        }
      });
      await transaction.safetyState.update({
        where: { id: 1 },
        data: { deliveryLockToken: '', deliveryLockUntil: null }
      });
      return null;
    }
    if (outcome.kind === 'skipped') {
      await transaction.messageQueue.update({
        where: { id: item.id },
        data: { status: 'skipped', errorMessage: outcome.errorMessage }
      });
      await transaction.messageHistory.create({
        data: {
          direction: 'outbound',
          contactId: item.contactId,
          campaignId: item.campaignId,
          queueId: item.id,
          phone: item.recipientPhone,
          contactName: item.recipientName,
          messageType: item.messageType,
          body: item.body,
          mediaType: item.mediaType,
          mediaFilename: item.mediaFilename,
          status: 'skipped',
          errorMessage: outcome.errorMessage
        }
      });
      await transaction.safetyState.update({
        where: { id: 1 },
        data: { deliveryLockToken: '', deliveryLockUntil: null }
      });
      if (item.campaignId) {
        await transaction.campaign.update({
          where: { id: item.campaignId },
          data: { skippedCount: { increment: 1 } }
        });
        await completeCampaignIfDrained(transaction, item.campaignId);
      }
      return createActivity(transaction, 'warn', 'queue', outcome.errorMessage, {
        queueItemId: item.id,
        skipped: true
      });
    }
    if (outcome.kind === 'sent') {
      await transaction.messageQueue.update({
        where: { id: item.id },
        data: { status: 'sent', sentAt: now, whatsappMessageId: outcome.messageId, errorMessage: '' }
      });
      await transaction.messageHistory.create({
        data: {
          direction: 'outbound',
          contactId: item.contactId,
          campaignId: item.campaignId,
          queueId: item.id,
          phone: item.recipientPhone,
          contactName: item.recipientName,
          messageType: item.messageType,
          body: item.body,
          mediaType: item.mediaType,
          mediaFilename: item.mediaFilename,
          status: 'sent',
          whatsappMessageId: outcome.messageId
        }
      });
      if (item.campaignId) {
        await transaction.campaign.update({
          where: { id: item.campaignId },
          data: { sentCount: { increment: 1 } }
        });
      }
      await transaction.safetyState.update({
        where: { id: 1 },
        data: { consecutiveFailures: 0, lastSentAt: now, deliveryLockToken: '', deliveryLockUntil: null }
      });
      await completeCampaignIfDrained(transaction, item.campaignId);
      return createActivity(transaction, 'info', 'queue', 'WhatsApp message sent', { queueItemId: item.id });
    }

    const retry = outcome.retryable;
    const retryCount = await getAttempts(transaction, item.id);
    const status = retry ? 'pending' : 'failed';
    await transaction.messageQueue.update({
      where: { id: item.id },
      data: {
        status,
        scheduledAt: retry ? new Date(now.getTime() + getRetryDelayMs(retryCount)) : undefined,
        errorMessage: outcome.errorMessage.slice(0, 2048)
      }
    });
    const updatedState = await transaction.safetyState.update({
      where: { id: 1 },
      data: {
        consecutiveFailures: { increment: 1 },
        deliveryLockToken: '',
        deliveryLockUntil: null
      }
    });
    if (!retry) {
      await transaction.messageHistory.create({
        data: {
          direction: 'outbound',
          contactId: item.contactId,
          campaignId: item.campaignId,
          queueId: item.id,
          phone: item.recipientPhone,
          contactName: item.recipientName,
          messageType: item.messageType,
          body: item.body,
          mediaType: item.mediaType,
          mediaFilename: item.mediaFilename,
          status: 'failed',
          errorMessage: outcome.errorMessage.slice(0, 2048)
        }
      });
      if (item.campaignId) {
        await transaction.campaign.update({
          where: { id: item.campaignId },
          data: { failedCount: { increment: 1 } }
        });
        await completeCampaignIfDrained(transaction, item.campaignId);
      }
    }

    const limits = await getSafetyLimits(transaction);
    if (updatedState.consecutiveFailures >= limits.consecutive_failure_threshold) {
      const incident = await raiseSafetyIncident(transaction, {
        code: 'consecutive_delivery_failures',
        message: 'Message delivery paused after repeated consecutive failures.',
        details: { queueItemId: item.id, failures: updatedState.consecutiveFailures }
      });
      await transaction.safetyState.update({
        where: { id: 1 },
        data: {
          isHalted: true,
          queuePaused: true,
          haltReason: incident.message,
          haltedAt: now,
          lastIncidentId: incident.id
        }
      });
      await pauseQueueForSafety(transaction);
      return createActivity(transaction, 'safety', 'safety', incident.message, {
        incidentId: incident.id,
        queueItemId: item.id
      });
    }
    return createActivity(transaction, retry ? 'warn' : 'error', 'queue', outcome.errorMessage, {
      queueItemId: item.id,
      retryScheduled: retry
    });
  });
  if (activity) await publishActivity(activity);
  await publishQueueRefresh();
  await publishSafetyState();
  if (activity?.level === 'safety') await publishSafetyIncidentFromActivity(activity);
}

async function completeCampaignIfDrained(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  campaignId: number | null
) {
  if (!campaignId) return;
  const remaining = await transaction.messageQueue.count({
    where: { campaignId, status: { in: ['pending', 'processing', 'paused'] } }
  });
  if (remaining === 0) {
    await transaction.campaign.updateMany({
      where: { id: campaignId, status: 'running' },
      data: { status: 'completed', completedAt: new Date() }
    });
  }
}

async function getAttempts(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  id: number
) {
  const item = await transaction.messageQueue.findUnique({ where: { id }, select: { attempts: true } });
  return item?.attempts ?? 1;
}

async function raiseSafetyIncident(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  input: { code: string; message: string; details: Prisma.InputJsonObject }
) {
  return transaction.safetyIncident.create({
    data: {
      severity: 'critical',
      code: input.code,
      message: input.message,
      details: input.details
    }
  });
}

async function pauseQueueForSafety(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]
) {
  await transaction.messageQueue.updateMany({
    where: { status: 'pending' },
    data: { status: 'paused', errorMessage: 'Paused by the safety system' }
  });
  await transaction.campaign.updateMany({
    where: { status: { in: ['running', 'scheduled'] } },
    data: { status: 'halted_safety' }
  });
}

async function createActivity(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  level: string,
  category: string,
  message: string,
  meta: Prisma.InputJsonObject
) {
  return transaction.activityLog.create({
    data: { level, category, message: message.slice(0, 1000), meta }
  });
}

async function publishActivity(activity: {
  id: number;
  level: string;
  category: string;
  message: string;
  meta: unknown;
  createdAt: Date;
}) {
  await publishRealtimeEvent('activity:new', {
    id: activity.id,
    level: activity.level,
    category: activity.category,
    message: activity.message,
    meta: activity.meta,
    created_at: activity.createdAt
  });
}

async function publishQueueRefresh() {
  await Promise.all([
    publishRealtimeEvent('queue:refresh'),
    publishRealtimeEvent('stats:refresh')
  ]);
}

async function publishSafetyState() {
  const state = await prisma.safetyState.findUnique({ where: { id: 1 } });
  if (!state) return;
  await publishRealtimeEvent('safety:state', {
    is_halted: Number(state.isHalted),
    halt_reason: state.haltReason,
    halted_at: state.haltedAt?.toISOString() || null,
    consecutive_failures: state.consecutiveFailures,
    queue_paused: Number(state.queuePaused),
    last_sent_at: state.lastSentAt?.toISOString() || null
  });
}

async function publishSafetyIncidentFromActivity(activity: { meta: unknown } | null) {
  if (!activity || !isRecord(activity.meta)) return;
  const incidentId = Number(activity.meta.incidentId);
  if (!Number.isSafeInteger(incidentId) || incidentId < 1) return;
  const incident = await prisma.safetyIncident.findUnique({ where: { id: incidentId } });
  if (!incident) return;
  await publishRealtimeEvent('safety:incident', toLegacySafetyIncidentEvent(incident));
}

async function recordInboundFailure(id: number, error: unknown) {
  const message = 'Inbound event processing failed.';
  const result = await prisma.$transaction(async (transaction) => {
    const event = await transaction.whatsAppInboundEvent.findUnique({ where: { id } });
    if (!event || event.status !== 'pending') return null;
    const attempts = event.attempts + 1;
    const failed = attempts >= MAX_INBOUND_ATTEMPTS;
    await transaction.whatsAppInboundEvent.update({
      where: { id },
      data: {
        attempts,
        status: failed ? 'failed' : 'pending',
        errorMessage: failed ? message : ''
      }
    });
    if (failed) {
      return createActivity(transaction, 'error', 'meta_webhook', message, {
        inboundEventId: id,
        attempts,
        errorName: error instanceof Error ? error.name : 'UnknownError'
      });
    }
    return null;
  });
  if (result) await publishActivity(result);
}

async function readSetting<T>(
  transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  key: string,
  fallback: T
): Promise<T> {
  const row = await transaction.setting.findUnique({ where: { key }, select: { value: true } });
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    console.error('Stored worker setting is invalid JSON', { key });
    return fallback;
  }
}

function getSafetyLimits(transaction: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) {
  return transaction.setting.findUnique({
    where: { key: 'safety_limits' },
    select: { value: true }
  }).then((row) => {
    const defaults = {
      daily_limit: 50,
      hourly_limit: 15,
      min_interval_seconds: 15,
      consecutive_failure_threshold: 3
    };
    if (!row) return defaults;
    try {
      const value = JSON.parse(row.value) as Record<string, unknown>;
        const dailyLimit = clamp(value.daily_limit, 1, 250, defaults.daily_limit);
        return {
          daily_limit: dailyLimit,
          hourly_limit: Math.min(
            dailyLimit,
            clamp(value.hourly_limit, 1, 40, defaults.hourly_limit)
          ),
          min_interval_seconds: clamp(value.min_interval_seconds, 10, 300, defaults.min_interval_seconds),
          consecutive_failure_threshold: clamp(
            value.consecutive_failure_threshold,
            2,
            10,
            defaults.consecutive_failure_threshold
          )
        };
    } catch {
      return defaults;
    }
  });
}

function getKeywords(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value: unknown, min: number, max: number, fallback: number) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

function parseBoundedInteger(value: string | undefined, min: number, max: number, fallback: number) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

class PermanentDeliveryError extends Error {
  readonly statusCode = 400;
}

class PreflightPauseError extends Error {}
class PreflightSkipError extends Error {}

run().catch(async (error) => {
  console.error('Message worker stopped during startup', {
    errorName: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : 'Unknown startup error'
  });
  await prisma.$disconnect();
  process.exitCode = 1;
});
