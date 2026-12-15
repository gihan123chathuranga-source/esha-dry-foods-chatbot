import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { serializeContact } from '@/lib/contact-contract';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const membersSchema = z.object({
  contactIds: z.array(z.number().int().positive()).max(5000)
}).strict();

function parseId(value: string) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid group ID' }, { status: 400 });

    const members = await prisma.contact.findMany({
      where: { groups: { some: { groupId: id } } },
      orderBy: { name: 'asc' }
    });
    return NextResponse.json({ members: members.map(serializeContact) });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid group ID' }, { status: 400 });
    const parsed = await parseJson(request, membersSchema);
    if ('response' in parsed) return parsed.response;

    const contactIds = [...new Set(parsed.data.contactIds)];
    const activity = await prisma.$transaction(async (transaction) => {
      const group = await transaction.contactGroup.findUnique({ where: { id }, select: { id: true } });
      if (!group) throw new GroupNotFoundError();

      if (contactIds.length) {
        const found = await transaction.contact.count({ where: { id: { in: contactIds } } });
        if (found !== contactIds.length) throw new GroupMembersNotFoundError();
      }

      await transaction.contactGroupMember.deleteMany({ where: { groupId: id } });
      if (contactIds.length) {
        await transaction.contactGroupMember.createMany({
          data: contactIds.map((contactId) => ({ groupId: id, contactId }))
        });
      }
      return transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'contacts',
          message: 'Contact group membership updated',
          userId: auth.user.id,
          meta: { groupId: id, memberCount: contactIds.length }
        }
      });
    });
    await Promise.all([
      publishActivityEntry(activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof GroupNotFoundError) {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 });
    }
    if (error instanceof GroupMembersNotFoundError) {
      return NextResponse.json({ error: 'One or more contacts were not found' }, { status: 400 });
    }
    return apiError(error);
  }
}

class GroupNotFoundError extends Error {}
class GroupMembersNotFoundError extends Error {}
