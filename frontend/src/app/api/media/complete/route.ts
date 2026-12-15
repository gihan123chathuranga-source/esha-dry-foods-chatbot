import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, parseJson } from '@/lib/api-errors';
import { requireUser } from '@/lib/auth';
import {
  deleteStoredMedia,
  finalizeStoredMedia,
  inspectStoredMedia,
  InvalidMediaObjectError,
  MediaObjectNotFoundError
} from '@/lib/media-storage';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const completeSchema = z.object({ assetId: z.number().int().positive() }).strict();

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (auth.response) return auth.response;
    const parsed = await parseJson(request, completeSchema);
    if ('response' in parsed) return parsed.response;

    const asset = await prisma.mediaAsset.findFirst({
      where: { id: parsed.data.assetId, createdById: auth.user.id }
    });
    if (!asset) return NextResponse.json({ error: 'Media upload not found' }, { status: 404 });
    if (asset.status === 'ready') {
      return NextResponse.json({ asset: serializeAsset(asset) });
    }
    if (asset.status !== 'pending' || !asset.expiresAt || asset.expiresAt <= new Date()) {
      return NextResponse.json({ error: 'Media upload has expired' }, { status: 410 });
    }
    if (!asset.uploadKey) {
      return NextResponse.json({ error: 'Media upload has an invalid state' }, { status: 409 });
    }

    let uploaded;
    try {
      uploaded = await inspectStoredMedia(asset.uploadKey);
    } catch (error) {
      if (error instanceof MediaObjectNotFoundError) {
        return NextResponse.json({ error: 'Upload has not completed' }, { status: 409 });
      }
      if (error instanceof InvalidMediaObjectError) {
        await deleteStoredMedia(asset.uploadKey);
        await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'failed' } });
        return NextResponse.json({ error: 'Uploaded file is invalid' }, { status: 415 });
      }
      throw error;
    }

    if (
      uploaded.byteLength !== asset.sizeBytes ||
      uploaded.contentType !== asset.mimeType ||
      !uploaded.signatureValid ||
      !uploaded.etag
    ) {
      await deleteStoredMedia(asset.uploadKey);
      await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'failed' } });
      return NextResponse.json({ error: 'Uploaded file type or size did not match the request' }, { status: 415 });
    }

    await finalizeStoredMedia(asset.uploadKey, asset.storageKey, uploaded.etag, asset.mimeType);
    const completed = await prisma.$transaction(async (transaction) => {
      const result = await transaction.mediaAsset.updateMany({
        where: {
          id: asset.id,
          createdById: auth.user.id,
          status: 'pending',
          expiresAt: { gt: new Date() }
        },
        data: { status: 'ready', sha256: uploaded.sha256, expiresAt: null }
      });
      if (result.count !== 1) {
        const current = await transaction.mediaAsset.findUnique({ where: { id: asset.id } });
        if (current?.status === 'ready') return current;
        throw new MediaUploadStateError();
      }
      await transaction.activityLog.create({
        data: {
          level: 'info',
          category: 'media',
          message: 'Media upload completed',
          userId: auth.user.id,
          meta: { assetId: asset.id, sizeBytes: uploaded.byteLength }
        }
      });
      return transaction.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    });

    return NextResponse.json({ asset: serializeAsset(completed) });
  } catch (error) {
    if (error instanceof MediaUploadStateError) {
      return NextResponse.json({ error: 'Media upload is no longer pending' }, { status: 409 });
    }
    return apiError(error);
  }
}

function serializeAsset(asset: {
  id: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
}) {
  return {
    id: asset.id,
    filename: asset.originalName,
    mime_type: asset.mimeType,
    size_bytes: asset.sizeBytes,
    status: asset.status
  };
}

class MediaUploadStateError extends Error {}
