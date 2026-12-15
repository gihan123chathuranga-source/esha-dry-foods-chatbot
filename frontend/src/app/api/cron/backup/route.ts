import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { parseBackupSchedule, isBackupScheduledNow } from '@/lib/backup-contract';
import { createEncryptedBackup } from '@/lib/backup-service';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  return runScheduledBackup(request);
}

export async function POST(request: NextRequest) {
  return runScheduledBackup(request);
}

async function runScheduledBackup(request: NextRequest) {
  const secret = process.env.BACKUP_CRON_SECRET || process.env.CRON_SECRET || '';
  const supplied = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (
    Buffer.byteLength(secret, 'utf8') < 32 ||
    Buffer.byteLength(secret, 'utf8') !== Buffer.byteLength(supplied, 'utf8') ||
    !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const setting = await prisma.setting.findUnique({
      where: { key: 'backup_config' },
      select: { value: true }
    });
    let schedule = parseBackupSchedule(null);
    if (setting) {
      try {
        schedule = parseBackupSchedule(JSON.parse(setting.value));
      } catch {
        throw new Error('Stored backup schedule is invalid JSON');
      }
    }
    const now = new Date();
    if (!schedule.enabled) return NextResponse.json({ skipped: 'Backup schedule disabled' });
    const lastBackup = await prisma.backupArtifact.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true }
    });
    if (!isBackupScheduledNow(now, schedule, lastBackup?.createdAt || null)) {
      return NextResponse.json({ skipped: 'Not due' });
    }

    const dailyKey = createHash('sha256')
      .update(`scheduled-backup:${now.toISOString().slice(0, 10)}`)
      .digest('hex');
    const claimed = await prisma.$transaction(async (transaction) => {
      const inserted = await transaction.authRateLimit.createMany({
        data: [{ bucketKey: dailyKey, hitCount: 1, windowStartedAt: now }],
        skipDuplicates: true
      });
      if (inserted.count) return true;
      await transaction.$queryRaw`SELECT bucket_key FROM auth_rate_limits WHERE bucket_key = ${dailyKey} FOR UPDATE`;
      const current = await transaction.authRateLimit.findUnique({ where: { bucketKey: dailyKey } });
      if (!current || now.getTime() - current.windowStartedAt.getTime() < 30 * 60_000) return false;
      await transaction.authRateLimit.update({
        where: { bucketKey: dailyKey },
        data: { hitCount: { increment: 1 }, windowStartedAt: now }
      });
      return true;
    });
    if (!claimed) return NextResponse.json({ skipped: 'Backup already running or completed today' });

    try {
      const admin = await prisma.user.findFirst({
        where: { role: 'admin' },
        orderBy: { id: 'asc' },
        select: { id: true }
      });
      if (!admin) throw new Error('A configured administrator is required to create scheduled backups');
      const backup = await createEncryptedBackup(admin.id);
      await prisma.$transaction((transaction) =>
        recordActivity(transaction, {
          level: 'info',
          category: 'backup',
          message: 'Scheduled encrypted MySQL backup created',
          userId: admin.id,
          meta: { filename: backup.filename, sizeBytes: backup.sizeBytes }
        })
      );
      return NextResponse.json({ backup });
    } catch (error) {
      await prisma.authRateLimit.deleteMany({ where: { bucketKey: dailyKey } });
      throw error;
    }
  } catch (error) {
    return apiError(error);
  }
}
