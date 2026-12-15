import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit')) || 60, 1), 200);
    const level = request.nextUrl.searchParams.get('level')?.slice(0, 16);
    const activities = await prisma.activityLog.findMany({
      where: level ? { level } : {},
      orderBy: { id: 'desc' },
      take: limit
    });
    return NextResponse.json({
      activities: activities.map((entry) => ({
        id: entry.id,
        level: entry.level,
        category: entry.category,
        message: entry.message,
        meta: entry.meta,
        user_id: entry.userId,
        created_at: entry.createdAt
      }))
    });
  } catch (error) {
    return apiError(error);
  }
}
