import { parse } from 'csv-parse/sync';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { normalizePhone } from '@/lib/phone';
import { prisma } from '@/lib/prisma';
import { publishActivityEntry } from '@/lib/activity';
import { publishRealtimeEvent } from '@/lib/realtime';

export const runtime = 'nodejs';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_ROWS = 10000;

interface CsvContact {
  name: string;
  phone: string;
  email: string;
  tags: string[];
  customFields: Record<string, string>;
  optInStatus: 'opted_in' | 'pending' | 'opted_out';
  phoneNumber: string;
}

function formString(data: FormData, key: string) {
  const value = data.get(key);
  return typeof value === 'string' ? value : '';
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;

    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_FILE_SIZE + 128 * 1024) {
      return NextResponse.json({ error: 'CSV upload exceeds the 5 MB limit' }, { status: 413 });
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Invalid multipart form data' }, { status: 400 });
    }

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'CSV file is required' }, { status: 400 });
    }
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'CSV upload exceeds the 5 MB limit' }, { status: 413 });
    }
    const isCsv = file.name.toLowerCase().endsWith('.csv') ||
      ['text/csv', 'application/vnd.ms-excel', 'text/plain'].includes(file.type);
    if (!isCsv) return NextResponse.json({ error: 'Only CSV files are allowed' }, { status: 415 });

    const consentConfirmed = formString(formData, 'consentConfirmed') === 'true';
    if (!consentConfirmed) {
      return NextResponse.json(
        {
          error:
            'You must confirm that these contacts have explicitly opted in and were not purchased or scraped.'
        },
        { status: 400 }
      );
    }

    const groupIdText = formString(formData, 'groupId');
    const groupId = groupIdText ? Number(groupIdText) : null;
    if (groupId !== null && (!Number.isSafeInteger(groupId) || groupId < 1)) {
      return NextResponse.json({ error: 'Invalid group ID' }, { status: 400 });
    }

    let rows: Record<string, string>[];
    try {
      rows = parse(Buffer.from(await file.arrayBuffer()).toString('utf8'), {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
        max_record_size: 16384
      });
    } catch {
      return NextResponse.json({ error: 'Failed to parse CSV file' }, { status: 400 });
    }
    if (rows.length > MAX_ROWS) {
      return NextResponse.json({ error: `CSV may contain at most ${MAX_ROWS} rows` }, { status: 413 });
    }

    const defaultOptInStatus =
      formString(formData, 'defaultOptInStatus') === 'opted_in' ? 'opted_in' : 'pending';
    const optInSource = (formString(formData, 'optInSource') || 'csv_import_opted_in').slice(0, 100);
    const reserved = new Set([
      'name', 'Name', 'full_name', 'FullName', 'phone', 'Phone', 'mobile', 'Mobile',
      'whatsapp', 'email', 'Email', 'tags', 'Tags', 'opt_in_status'
    ]);
    let skippedInvalid = 0;
    let skippedDuplicate = 0;
    const seenPhones = new Set<string>();
    const validRows: CsvContact[] = [];

    for (const row of rows) {
      const rawPhone = row.phone || row.Phone || row.mobile || row.Mobile || row.whatsapp || '';
      const rawName = row.name || row.Name || row.full_name || row.FullName || '';
      const phoneNumber = normalizePhone(rawPhone);
      if (!phoneNumber || !rawName.trim()) {
        skippedInvalid += 1;
        continue;
      }
      if (seenPhones.has(phoneNumber)) {
        skippedDuplicate += 1;
        continue;
      }
      seenPhones.add(phoneNumber);
      const status = row.opt_in_status === 'opted_out'
        ? 'opted_out'
        : row.opt_in_status === 'opted_in'
        ? 'opted_in'
        : defaultOptInStatus;

      const customFields = Object.fromEntries(
        Object.entries(row)
          .filter(([key, value]) => !reserved.has(key) && value !== undefined && value !== '')
          .map(([key, value]) => [key, String(value)])
      );
      validRows.push({
        name: rawName.trim().slice(0, 120),
        phone: phoneNumber,
        email: (row.email || row.Email || '').slice(0, 150),
        tags: (row.tags || row.Tags || '')
          .split(/[;|,]/)
          .map((tag) => tag.trim())
          .filter(Boolean)
          .slice(0, 100),
        customFields,
        optInStatus: status,
        phoneNumber
      });
    }

    const result = await prisma.$transaction(async (transaction) => {
      if (groupId !== null) {
        const group = await transaction.contactGroup.findUnique({ where: { id: groupId } });
        if (!group) throw new CsvGroupNotFoundError();
      }

      const existing = validRows.length
        ? await transaction.contact.findMany({
            where: { phone: { in: validRows.map((row) => row.phoneNumber) } },
            select: { id: true, phone: true }
          })
        : [];
      const existingPhones = new Set(existing.map((contact) => contact.phone));
      const toInsert = validRows.filter((row) => !existingPhones.has(row.phoneNumber));
      skippedDuplicate += validRows.length - toInsert.length;
      const now = new Date();

      let imported = 0;
      if (toInsert.length) {
        const inserted = await transaction.contact.createMany({
          data: toInsert.map((row) => ({
            name: row.name,
            phone: row.phoneNumber,
            email: row.email,
            tags: row.tags,
            customFields: row.customFields,
            optInStatus: row.optInStatus,
            optInSource,
            optInAt: row.optInStatus === 'opted_in' ? now : null,
            optOutAt: row.optInStatus === 'opted_out' ? now : null,
            blacklisted: row.optInStatus === 'opted_out'
          }))
        });
        imported = inserted.count;
      }

      const insertedAndExisting = groupId !== null
        ? await transaction.contact.findMany({
            where: { phone: { in: validRows.map((row) => row.phoneNumber) } },
            select: { id: true, phone: true }
          })
        : [];
      if (groupId !== null && insertedAndExisting.length) {
        await transaction.contactGroupMember.createMany({
          data: insertedAndExisting.map((contact) => ({ groupId, contactId: contact.id })),
          skipDuplicates: true
        });
      }

      if (imported) {
        const importedContacts = await transaction.contact.findMany({
          where: { phone: { in: toInsert.map((row) => row.phoneNumber) } },
          select: { id: true, optInStatus: true, optInSource: true, blacklisted: true }
        });
        await transaction.consentEvent.createMany({
          data: importedContacts.map((contact) => ({
            contactId: contact.id,
            userId: auth.user.id,
            status: contact.optInStatus,
            source: contact.optInSource,
            details: { blacklisted: contact.blacklisted }
          }))
        });
      }

      const activity = await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'contacts',
          message: 'CSV contact import completed',
          userId: auth.user.id,
          meta: { imported, skippedDuplicate, skippedInvalid, totalRows: rows.length }
        }
      });

      return {
        imported,
        skippedDuplicate,
        skippedInvalid,
        totalRows: rows.length,
        activity
      };
    });

    await publishActivityEntry(result.activity);
    await Promise.all([
      publishRealtimeEvent('stats:refresh'),
      ...(result.imported ? [publishRealtimeEvent('queue:refresh')] : [])
    ]);
    return NextResponse.json({
      imported: result.imported,
      skippedDuplicate: result.skippedDuplicate,
      skippedInvalid: result.skippedInvalid,
      totalRows: result.totalRows
    });
  } catch (error) {
    if (error instanceof CsvGroupNotFoundError) {
      return NextResponse.json({ error: 'Group not found' }, { status: 404 });
    }
    return apiError(error);
  }
}

class CsvGroupNotFoundError extends Error {}
