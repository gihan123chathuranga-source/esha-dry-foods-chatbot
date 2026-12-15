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

    const groups = await prisma.contactGroup.findMany({
      include: {
        _count: { select: { members: true } },
        members: {
          where: {
            contact: { optInStatus: 'opted_in', blacklisted: false }
          },
          select: { contactId: true }
        }
      },
      orderBy: { id: 'desc' }
    });

    return NextResponse.json({
      groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        description: group.description,
        member_count: group._count.members,
        eligible_count: group.members.length,
        created_at: group.createdAt,
        updated_at: group.updatedAt
      }))
    });
  } catch (error) {
    return apiError(error);
  }
}
