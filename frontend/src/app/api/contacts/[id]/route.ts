import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { serializeContact } from '@/lib/contact-contract';
import { requireUser } from '@/lib/auth';
import { normalizePhone } from '@/lib/phone';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const contactUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().min(7).max(25).optional(),
  email: z.string().trim().email().or(z.literal('')).optional(),
  tags: z.array(z.string().trim().max(120)).max(100).optional(),
  custom_fields: z.record(z.string(), z.string()).optional(),
  opt_in_status: z.enum(['opted_in', 'pending', 'opted_out']).optional(),
  opt_in_source: z.string().trim().max(120).optional(),
  blacklisted: z.boolean().optional(),
  blacklist_reason: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(1000).optional()
}).strict();

function parseId(value: string) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid contact ID' }, { status: 400 });

    const parsed = await parseJson(request, contactUpdateSchema);
    if ('response' in parsed) return parsed.response;

    const existing = await prisma.contact.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });

    const phone = parsed.data.phone ? normalizePhone(parsed.data.phone) : existing.phone;
    if (!phone) return NextResponse.json({ error: 'Invalid phone number' }, { status: 400 });

    const status = parsed.data.opt_in_status ?? existing.optInStatus;
    const blacklisted =
      parsed.data.blacklisted !== undefined
        ? parsed.data.blacklisted
        : status === 'opted_out' || existing.blacklisted;
    const changedConsent = status !== existing.optInStatus;
    const now = new Date();

    const result = await prisma.$transaction(async (transaction) => {
      const contact = await transaction.contact.update({
        where: { id },
        data: {
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          phone,
          ...(parsed.data.email !== undefined ? { email: parsed.data.email } : {}),
          ...(parsed.data.tags !== undefined ? { tags: parsed.data.tags } : {}),
          ...(parsed.data.custom_fields !== undefined
            ? { customFields: parsed.data.custom_fields }
            : {}),
          optInStatus: status,
          ...(parsed.data.opt_in_source !== undefined
            ? { optInSource: parsed.data.opt_in_source }
            : {}),
          ...(status === 'opted_in' && !existing.optInAt ? { optInAt: now } : {}),
          ...(status === 'opted_out' && !existing.optOutAt ? { optOutAt: now } : {}),
          blacklisted,
          ...(parsed.data.blacklist_reason !== undefined
            ? { blacklistReason: parsed.data.blacklist_reason }
            : {}),
          ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {})
        }
      });

      if (changedConsent) {
        await transaction.consentEvent.create({
          data: {
            contactId: id,
            userId: auth.user.id,
            status,
            source: contact.optInSource,
            details: { blacklisted: contact.blacklisted }
          }
        });
      }

      if (contact.blacklisted || contact.optInStatus === 'opted_out') {
        await transaction.messageQueue.updateMany({
          where: { contactId: id, status: { in: ['pending', 'paused'] } },
          data: {
            status: 'cancelled',
            errorMessage: 'Contact opted out or blacklisted'
          }
        });
      }

      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'contacts',
          message: 'Contact updated',
          userId: auth.user.id,
          meta: { contactId: id, optInStatus: status, blacklisted: contact.blacklisted }
        }
      });
      return { contact, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh'),
      publishRealtimeEvent('queue:refresh')
    ]);
    return NextResponse.json({ contact: serializeContact(result.contact) });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: 'Invalid contact ID' }, { status: 400 });

    const result = await prisma.$transaction(async (transaction) => {
      const result = await transaction.contact.deleteMany({ where: { id } });
      let activity = null;
      if (result.count) {
        activity = await transaction.activityLog.create({
          data: {
            level: 'warn',
            category: 'contacts',
            message: 'Contact deleted',
            userId: auth.user.id,
            meta: { contactId: id }
          }
        });
      }
      return { count: result.count, activity };
    });
    if (!result.count) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    if (result.activity) await publishActivityEntry(result.activity);
    await Promise.all([
      publishRealtimeEvent('stats:refresh'),
      publishRealtimeEvent('queue:refresh')
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
