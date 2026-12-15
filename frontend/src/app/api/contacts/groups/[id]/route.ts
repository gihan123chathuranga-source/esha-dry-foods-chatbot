import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = Number((await context.params).id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ error: 'Invalid group ID' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (transaction) => {
      const result = await transaction.contactGroup.deleteMany({ where: { id } });
      let activity = null;
      if (result.count) {
        activity = await transaction.activityLog.create({
          data: {
            level: 'warn',
            category: 'contacts',
            message: 'Contact group deleted',
            userId: auth.user.id,
            meta: { groupId: id }
          }
        });
      }
      return { count: result.count, activity };
    });
    if (!result.count) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
    if (result.activity) await publishActivityEntry(result.activity);
    await publishRealtimeEvent('stats:refresh');
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
