import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { recordActivity } from '@/lib/activity';
import { requireAdmin, requireUser } from '@/lib/auth';
import { BackupSizeLimitError, createEncryptedBackup, listBackups } from '@/lib/backup-service';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    return NextResponse.json({ backups: await listBackups() });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;

    const backup = await createEncryptedBackup(auth.user.id);
    await prisma.$transaction((transaction) =>
      recordActivity(transaction, {
        level: 'info',
        category: 'backup',
        message: 'Encrypted MySQL backup created',
        userId: auth.user.id,
        meta: { filename: backup.filename, sizeBytes: backup.sizeBytes }
      })
    );
    return NextResponse.json({ backup, backups: await listBackups() }, { status: 201 });
  } catch (error) {
    if (error instanceof BackupSizeLimitError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    return apiError(error);
  }
}
