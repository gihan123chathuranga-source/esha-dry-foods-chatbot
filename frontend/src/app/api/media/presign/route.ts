import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import {
  createMediaStorageKey,
  createPresignedUpload,
  MAX_MEDIA_BYTES,
  MEDIA_TYPES,
  sanitizeOriginalName
} from '@/lib/media-storage';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const mimeTypes = Object.keys(MEDIA_TYPES) as [keyof typeof MEDIA_TYPES, ...(keyof typeof MEDIA_TYPES)[]];
const uploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.enum(mimeTypes),
  sizeBytes: z.number().int().positive().max(MAX_MEDIA_BYTES)
}).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, uploadSchema);
    if ('response' in parsed) return parsed.response;

    const mimeType = parsed.data.mimeType;
    const { uploadKey, storageKey } = createMediaStorageKey(mimeType);
    const uploadUrl = await createPresignedUpload(uploadKey, mimeType);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const asset = await prisma.mediaAsset.create({
      data: {
        storageKey,
        uploadKey,
        originalName: sanitizeOriginalName(parsed.data.filename),
        mimeType,
        sizeBytes: parsed.data.sizeBytes,
        status: 'pending',
        expiresAt,
        createdById: auth.user.id
      },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, expiresAt: true }
    });

    return NextResponse.json({
      asset: {
        id: asset.id,
        filename: asset.originalName,
        mime_type: asset.mimeType,
        size_bytes: asset.sizeBytes,
        expires_at: asset.expiresAt
      },
      uploadUrl,
      headers: { 'Content-Type': mimeType }
    }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
