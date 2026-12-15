import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireAdmin, requireUser } from '@/lib/auth';
import { parseBackupSchedule } from '@/lib/backup-contract';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

async function readSchedule() {
  const setting = await prisma.setting.findUnique({
    where: { key: 'backup_config' },
    select: { value: true }
  });
  if (!setting) return parseBackupSchedule(null);
  try {
    return parseBackupSchedule(JSON.parse(setting.value));
  } catch {
    throw new Error('Stored backup schedule is invalid JSON');
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    return NextResponse.json({ schedule: await readSchedule() });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    const body: unknown = await request.json();
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      typeof (body as Record<string, unknown>).enabled !== 'boolean'
    ) {
      return NextResponse.json({ error: 'Invalid backup schedule' }, { status: 400 });
    }
    const values = body as Record<string, unknown>;
    const hour = values.hour_utc;
    const retention = values.retention_count;
    if (
      typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      typeof retention !== 'number' || !Number.isInteger(retention) || retention < 1 || retention > 100
    ) {
      return NextResponse.json({ error: 'Backup hour or retention is outside allowed bounds' }, { status: 400 });
    }
    const schedule = { enabled: values.enabled, hour_utc: hour, retention_count: retention };
    await prisma.setting.upsert({
      where: { key: 'backup_config' },
      create: { key: 'backup_config', value: JSON.stringify(schedule) },
      update: { value: JSON.stringify(schedule) }
    });
    return NextResponse.json({ schedule });
  } catch (error) {
    return apiError(error);
  }
}
