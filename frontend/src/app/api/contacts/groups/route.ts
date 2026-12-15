import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const groupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional().default(''),
  contactIds: z.array(z.number().int().positive()).max(5000).optional().default([])
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, groupSchema);
    if ('response' in parsed) return parsed.response;
    const contactIds = [...new Set(parsed.data.contactIds)];

    const result = await prisma.$transaction(async (transaction) => {
      if (contactIds.length) {
        const found = await transaction.contact.count({ where: { id: { in: contactIds } } });
        if (found !== contactIds.length) {
          throw new GroupMembersNotFoundError();
        }
      }

      const created = await transaction.contactGroup.create({
        data: {
          name: parsed.data.name,
          description: parsed.data.description,
          ...(contactIds.length
            ? {
                members: {
                  createMany: { data: contactIds.map((contactId) => ({ contactId })) }
                }
              }
            : {})
        }
      });
      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'contacts',
          message: 'Contact group created',
          userId: auth.user.id,
          meta: { groupId: created.id, memberCount: contactIds.length }
        }
      });
      return { group: created, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json(
      {
        group: {
          id: result.group.id,
          name: result.group.name,
          description: result.group.description,
          created_at: result.group.createdAt,
          updated_at: result.group.updatedAt
        }
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof GroupMembersNotFoundError) {
      return NextResponse.json({ error: 'One or more contacts were not found' }, { status: 400 });
    }
    return apiError(error);
  }
}

class GroupMembersNotFoundError extends Error {}
