import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const params = request.nextUrl.searchParams;
    const search = (params.get('search') || '').trim().slice(0, 120);
    const direction = params.get('direction');
    const status = params.get('status');
    const limit = Math.min(Math.max(Number(params.get('limit')) || 150, 1), 500);
    const where: Prisma.MessageHistoryWhereInput = {
      ...(search
        ? {
            OR: [
              { phone: { contains: search } },
              { contactName: { contains: search } },
              { body: { contains: search } }
            ]
          }
        : {}),
      ...(direction === 'inbound' || direction === 'outbound' ? { direction } : {}),
      ...(status && status !== 'all' ? { status: status.slice(0, 32) } : {})
    };

    const history = await prisma.messageHistory.findMany({
      where,
      orderBy: { id: 'desc' },
      take: limit
    });
    return NextResponse.json({
      history: history.map((entry) => ({
        id: entry.id,
        direction: entry.direction,
        contact_id: entry.contactId,
        campaign_id: entry.campaignId,
        queue_id: entry.queueId,
        phone: entry.phone,
        contact_name: entry.contactName,
        message_type: entry.messageType,
        body: entry.body,
        media_type: entry.mediaType,
        media_asset_id: entry.mediaAssetId,
        media_filename: entry.mediaFilename,
        status: entry.status,
        error_message: entry.errorMessage,
        whatsapp_message_id: entry.whatsappMessageId,
        created_at: entry.createdAt
      }))
    });
  } catch (error) {
    return apiError(error);
  }
}
