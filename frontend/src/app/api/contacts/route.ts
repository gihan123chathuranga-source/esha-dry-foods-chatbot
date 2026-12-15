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
export const dynamic = 'force-dynamic';

const contactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(7).max(25),
  email: z.string().trim().email().or(z.literal('')).optional().default(''),
  tags: z.array(z.string().trim().max(120)).max(100).optional().default([]),
  custom_fields: z.record(z.string(), z.string()).optional().default({}),
  opt_in_status: z.enum(['opted_in', 'pending', 'opted_out']).optional().default('pending'),
  opt_in_source: z.string().trim().max(120).optional().default('manual_consent'),
  blacklisted: z.boolean().optional().default(false),
  blacklist_reason: z.string().trim().max(240).optional().default(''),
  notes: z.string().trim().max(1000).optional().default('')
}).strict();

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const searchParams = request.nextUrl.searchParams;
    const search = (searchParams.get('search') || '').trim().slice(0, 120);
    const status = searchParams.get('status') || 'all';
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 100, 1), 500);
    const offset = Math.max(Number(searchParams.get('offset')) || 0, 0);

    const where = {
      ...(search
        ? {
            OR: [
              { name: { contains: search } },
              { phone: { contains: search } },
              { email: { contains: search } }
            ]
          }
        : {}),
      ...(status === 'opted_in' || status === 'pending' || status === 'opted_out'
        ? { optInStatus: status }
        : status === 'blacklisted'
        ? { blacklisted: true }
        : {})
    };

    const [contacts, total] = await prisma.$transaction([
      prisma.contact.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: offset,
        take: limit
      }),
      prisma.contact.count({ where })
    ]);

    return NextResponse.json({ contacts: contacts.map(serializeContact), total });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const parsed = await parseJson(request, contactSchema);
    if ('response' in parsed) return parsed.response;

    const data = parsed.data;
    const phone = normalizePhone(data.phone);
    if (!phone) {
      return NextResponse.json(
        { error: 'Invalid phone number. Include country code (7-15 digits).' },
        { status: 400 }
      );
    }

    const isBlacklisted = data.blacklisted || data.opt_in_status === 'opted_out';
    const now = new Date();
    const result = await prisma.$transaction(async (transaction) => {
      const created = await transaction.contact.create({
        data: {
          name: data.name,
          phone,
          email: data.email,
          tags: data.tags,
          customFields: data.custom_fields,
          optInStatus: data.opt_in_status,
          optInSource: data.opt_in_source || 'manual',
          optInAt: data.opt_in_status === 'opted_in' && !isBlacklisted ? now : null,
          optOutAt: data.opt_in_status === 'opted_out' ? now : null,
          blacklisted: isBlacklisted,
          blacklistReason: data.blacklist_reason,
          notes: data.notes
        }
      });

      await transaction.consentEvent.create({
        data: {
          contactId: created.id,
          userId: auth.user.id,
          status: created.optInStatus,
          source: created.optInSource,
          details: { blacklisted: created.blacklisted }
        }
      });
      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'contacts',
          message: 'Contact created',
          userId: auth.user.id,
          meta: { contactId: created.id, optInStatus: created.optInStatus }
        }
      });
      return { contact: created, activity };
    });

    await Promise.all([
      publishActivityEntry(result.activity),
      publishRealtimeEvent('stats:refresh')
    ]);
    return NextResponse.json({ contact: serializeContact(result.contact) }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
