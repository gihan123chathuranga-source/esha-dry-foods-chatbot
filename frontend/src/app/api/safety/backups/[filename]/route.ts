import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireAdmin, requireUser } from '@/lib/auth';
import { getBackupDownload } from '@/lib/backup-service';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const denied = requireAdmin(auth.user);
    if (denied) return denied;
    const { filename } = await context.params;
    const downloadUrl = await getBackupDownload(filename);
    if (!downloadUrl) return NextResponse.json({ error: 'Backup not found' }, { status: 404 });
    return NextResponse.redirect(downloadUrl, 302);
  } catch (error) {
    return apiError(error);
  }
}
