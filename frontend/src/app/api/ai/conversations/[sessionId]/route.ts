import { createConversationExternalId } from '@/lib/ai-service';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const sessionIdSchema = z.string().uuid();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const { sessionId } = await context.params;
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid conversation ID' }, { status: 400 });
    }

    const externalId = createConversationExternalId(
      `dashboard:${auth.user.id}:${parsed.data}`
    );
    const conversation = await prisma.aIConversation.findUnique({
      where: { provider_externalId: { provider: 'dashboard', externalId } }
    });
    if (!conversation || conversation.userId !== auth.user.id) {
      return NextResponse.json({ messages: [] });
    }
    const messages = await prisma.aIMessage.findMany({
      where: {
        conversationId: conversation.id,
        createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) }
      },
      orderBy: { id: 'asc' },
      take: 200,
      select: { role: true, content: true }
    });
    return NextResponse.json({
      messages: messages
        .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
        .map((entry) => ({ role: entry.role, content: entry.content }))
    });
  } catch (error) {
    return apiError(error);
  }
}
