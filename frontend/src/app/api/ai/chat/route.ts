import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth';
import {
  AIChatError,
  AI_HISTORY_LIMIT,
  AI_REQUEST_LIMIT,
  AI_RETENTION_DAYS,
  buildBusinessSystemInstruction,
  createConversationExternalId,
  generateGeminiReply,
  retrieveBusinessKnowledge
} from '@/lib/ai-service';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const messageSchema = z.object({
  sessionId: z.string().uuid(),
  message: z.string().trim().min(1).max(2000)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, messageSchema);
    if ('response' in parsed) return parsed.response;

    const externalId = createConversationExternalId(
      `dashboard:${auth.user.id}:${parsed.data.sessionId}`
    );
    const conversation = await prisma.aIConversation.upsert({
      where: { provider_externalId: { provider: 'dashboard', externalId } },
      create: { provider: 'dashboard', externalId, userId: auth.user.id },
      update: {}
    });
    if (conversation.userId !== auth.user.id) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const lockKey = createHash('sha256').update(`ai-lock:${conversation.id}`).digest('hex');
    const now = new Date();
    try {
      await prisma.$transaction(async (transaction) => {
        const lock = await transaction.authRateLimit.findUnique({ where: { bucketKey: lockKey } });
        if (lock && now.getTime() - lock.windowStartedAt.getTime() < 120_000) {
          throw new AIChatError('A reply for this conversation is already in progress.', 409);
        }
        if (lock) {
          await transaction.authRateLimit.update({
            where: { bucketKey: lockKey },
            data: { hitCount: 1, windowStartedAt: now }
          });
        } else {
          await transaction.authRateLimit.create({
            data: { bucketKey: lockKey, hitCount: 1, windowStartedAt: now }
          });
        }

        const minuteStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
        const rateKey = createHash('sha256')
          .update(`ai-rate:${conversation.id}:${minuteStart.toISOString()}`)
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
        if (rate.hitCount > AI_REQUEST_LIMIT) {
          throw new AIChatError(
            'Too many chat requests. Please wait a moment and try again.',
            429
          );
        }
      });
    } catch (error) {
      if (error instanceof AIChatError) throw error;
      if (isUniqueConstraintError(error)) {
        throw new AIChatError('A reply for this conversation is already in progress.', 409);
      }
      throw error;
    }

    try {
      const cutoff = new Date(Date.now() - AI_RETENTION_DAYS * 24 * 60 * 60 * 1000);
      await prisma.aIMessage.deleteMany({
        where: { conversationId: conversation.id, createdAt: { lt: cutoff } }
      });
      const history = await prisma.aIMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { id: 'desc' },
        take: AI_HISTORY_LIMIT,
        select: { role: true, content: true }
      });
      history.reverse();
      const records = await retrieveBusinessKnowledge(
        [...history.map((entry) => entry.content), parsed.data.message].join('\n')
      );
      const reply = await generateGeminiReply({
        history,
        message: parsed.data.message,
        systemInstruction: buildBusinessSystemInstruction(records)
      });

      await prisma.$transaction(async (transaction) => {
        await transaction.aIMessage.createMany({
          data: [
            { conversationId: conversation.id, role: 'user', content: parsed.data.message },
            { conversationId: conversation.id, role: 'assistant', content: reply }
          ]
        });
        const retained = await transaction.aIMessage.findMany({
          where: { conversationId: conversation.id },
          orderBy: { id: 'desc' },
          take: AI_HISTORY_LIMIT,
          select: { id: true }
        });
        await transaction.aIMessage.deleteMany({
          where: { conversationId: conversation.id, id: { notIn: retained.map((item) => item.id) } }
        });
        await transaction.aIConversation.update({
          where: { id: conversation.id },
          data: { updatedAt: new Date() }
        });
        await recordActivity(transaction, {
          level: 'info',
          category: 'ai',
          message: 'AI chat response generated',
          userId: auth.user.id,
          meta: { conversationId: conversation.id }
        });
      });
      return NextResponse.json({ reply });
    } catch (error) {
      if (error instanceof AIChatError) {
        if (error.statusCode === 502) {
          await prisma.$transaction((transaction) =>
            recordActivity(transaction, {
              level: 'error',
              category: 'ai',
              message: 'Gemini chat request failed',
              userId: auth.user.id
            })
          );
        }
        throw error;
      }
      throw error;
    } finally {
      await prisma.authRateLimit.deleteMany({
        where: { bucketKey: lockKey, windowStartedAt: now }
      });
    }
  } catch (error) {
    if (error instanceof AIChatError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return apiError(error);
  }
}

function isUniqueConstraintError(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}
