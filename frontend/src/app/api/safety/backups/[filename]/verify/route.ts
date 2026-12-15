import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireAdmin, requireUser } from '@/lib/auth';
import { BackupNotFoundError, InvalidBackupError, verifyBackup } from '@/lib/backup-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    const { filename } = await context.params;
    const verification = await verifyBackup(filename);
    return NextResponse.json({ valid: true, verification });
  } catch (error) {
    if (error instanceof BackupNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof InvalidBackupError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    return apiError(error);
  }
}
