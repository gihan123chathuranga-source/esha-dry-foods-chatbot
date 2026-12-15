import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireAdmin, requireUser } from '@/lib/auth';
import {
  BackupNotFoundError,
  InvalidBackupError,
  restoreBackupToTestDatabase
} from '@/lib/backup-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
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
      (body as Record<string, unknown>).confirmation !== 'REPLACE_DISPOSABLE_TEST_DATABASE'
    ) {
      return NextResponse.json({ error: 'Explicit test-database restore confirmation is required' }, { status: 400 });
    }

    const { filename } = await context.params;
    const restored = await restoreBackupToTestDatabase(filename, auth.user.id);
    return NextResponse.json({ restored: true, ...restored });
  } catch (error) {
    if (error instanceof BackupNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof InvalidBackupError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    if (error instanceof Error && error.message.includes('restricted to an explicitly enabled')) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    return apiError(error);
  }
}
