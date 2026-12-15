import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { getWhatsAppWebStatus } from '@/lib/whatsapp-web';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await prisma.$queryRaw<Array<{ connected: number }>>`SELECT 1 AS connected`;
    return NextResponse.json({
      status: 'ok',
      database: 'connected',
      provider: getWhatsAppWebStatus().provider,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    return apiError(error);
  }
}
