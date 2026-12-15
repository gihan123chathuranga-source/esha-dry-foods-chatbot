import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import { createPresignedRead } from '@/lib/media-storage';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const id = Number((await context.params).id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ error: 'Invalid media ID' }, { status: 400 });
    }

    const visibility = auth.user.role === 'admin'
      ? {
          OR: [
            { createdById: auth.user.id },
            { messageHistory: { some: { direction: 'inbound' } } }
          ]
        }
      : { createdById: auth.user.id };
    const asset = await prisma.mediaAsset.findFirst({
      where: { id, status: 'ready', ...visibility },
      select: { storageKey: true, originalName: true, mimeType: true }
    });
    if (!asset) return NextResponse.json({ error: 'Media not found' }, { status: 404 });

    const url = await createPresignedRead(asset.storageKey, asset.originalName, asset.mimeType);
    return NextResponse.redirect(url, { status: 302 });
  } catch (error) {
    return apiError(error);
  }
}
