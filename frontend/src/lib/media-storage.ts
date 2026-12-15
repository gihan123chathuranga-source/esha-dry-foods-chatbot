import { randomUUID, createHash } from 'node:crypto';
import {
  DeleteObjectCommand,
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
export const MEDIA_TYPES = {
  'image/jpeg': { mediaType: 'image', extension: '.jpg' },
  'image/png': { mediaType: 'image', extension: '.png' },
  'image/webp': { mediaType: 'image', extension: '.webp' },
  'application/pdf': { mediaType: 'pdf', extension: '.pdf' },
  'application/msword': { mediaType: 'document', extension: '.doc' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    mediaType: 'document',
    extension: '.docx'
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    mediaType: 'document',
    extension: '.xlsx'
  },
  'text/plain': { mediaType: 'document', extension: '.txt' }
} as const;
export const INBOUND_MEDIA_TYPES = {
  ...MEDIA_TYPES,
  'audio/aac': { mediaType: 'audio', extension: '.aac' },
  'audio/amr': { mediaType: 'audio', extension: '.amr' },
  'audio/mpeg': { mediaType: 'audio', extension: '.mp3' },
  'audio/mp4': { mediaType: 'audio', extension: '.m4a' },
  'audio/ogg': { mediaType: 'audio', extension: '.ogg' },
  'video/3gpp': { mediaType: 'video', extension: '.3gp' },
  'video/mp4': { mediaType: 'video', extension: '.mp4' }
} as const;

let client: S3Client | null = null;

function getBucket() {
  const bucket = process.env.OBJECT_STORAGE_BUCKET;
  const endpoint = process.env.OBJECT_STORAGE_ENDPOINT;
  const accessKeyId = process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('Private object storage is not configured');
  }
  return { bucket, endpoint, accessKeyId, secretAccessKey };
}

function getClient() {
  if (client) return client;
  const config = getBucket();
  client = new S3Client({
    endpoint: config.endpoint,
    region: process.env.OBJECT_STORAGE_REGION || 'auto',
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey
    }
  });
  return client;
}

export function sanitizeOriginalName(value: string) {
  const name = value.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 255);
  return name || 'upload';
}

export function createMediaStorageKey(mimeType: keyof typeof MEDIA_TYPES) {
  const fileId = randomUUID();
  const extension = MEDIA_TYPES[mimeType].extension;
  return {
    uploadKey: `pending/${fileId}${extension}`,
    storageKey: `uploads/${fileId}${extension}`
  };
}

export function inferMediaType(mimeType: string) {
  const entry = Object.entries(MEDIA_TYPES).find(([supported]) => supported === mimeType);
  return entry?.[1].mediaType ?? null;
}

export function validateMediaContent(mimeType: string, bytes: Uint8Array) {
  const startsWith = (...signature: number[]) =>
    signature.every((byte, index) => bytes[index] === byte);

  switch (mimeType) {
    case 'image/jpeg':
      return startsWith(0xff, 0xd8, 0xff);
    case 'image/png':
      return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case 'image/webp':
      return (
        bytes.length >= 12 &&
        Buffer.from(bytes.slice(0, 4)).toString('ascii') === 'RIFF' &&
        Buffer.from(bytes.slice(8, 12)).toString('ascii') === 'WEBP'
      );
    case 'application/pdf':
      return Buffer.from(bytes.slice(0, 5)).toString('ascii') === '%PDF-';
    case 'application/msword':
      return startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
      if (!startsWith(0x50, 0x4b, 0x03, 0x04)) return false;
      const archive = Buffer.from(bytes).toString('latin1');
      if (!archive.includes('[Content_Types].xml')) return false;
      return mimeType.endsWith('.wordprocessingml.document')
        ? archive.includes('word/document.xml')
        : archive.includes('xl/workbook.xml');
    }
    case 'text/plain':
      if (!bytes.length || bytes.includes(0) || hasUnsupportedControls(bytes)) return false;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return true;
      } catch {
        return false;
      }
    case 'audio/ogg':
      return Buffer.from(bytes.slice(0, 4)).toString('ascii') === 'OggS';
    case 'audio/amr':
      return ['#!AMR\n', '#!AMR-WB\n'].some((signature) =>
        Buffer.from(bytes.slice(0, signature.length)).toString('ascii') === signature
      );
    case 'audio/mpeg':
      return (
        Buffer.from(bytes.slice(0, 3)).toString('ascii') === 'ID3' ||
        (bytes.length > 1 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
      );
    case 'audio/aac':
      return bytes.length > 1 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
    case 'audio/mp4':
    case 'video/3gpp':
    case 'video/mp4':
      return bytes.length >= 12 &&
        Buffer.from(bytes.slice(4, 8)).toString('ascii') === 'ftyp';
    default:
      return false;
  }
}

function hasUnsupportedControls(bytes: Uint8Array) {
  return bytes.some((byte) => byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
}

export async function createPresignedUpload(key: string, mimeType: string) {
  const { bucket } = getBucket();
  return getSignedUrl(
    getClient(),
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: mimeType }),
    { expiresIn: 300 }
  );
}

export async function inspectStoredMedia(key: string) {
  const { bucket } = getBucket();
  let head;
  try {
    head = await getClient().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      '$metadata' in error &&
      typeof error.$metadata === 'object' &&
      error.$metadata !== null &&
      'httpStatusCode' in error.$metadata &&
      error.$metadata.httpStatusCode === 404
    ) {
      throw new MediaObjectNotFoundError();
    }
    throw error;
  }

  if (!head.ContentLength || head.ContentLength > MAX_MEDIA_BYTES) {
    throw new InvalidMediaObjectError();
  }
  const response = await getClient().send(
    new GetObjectCommand({ Bucket: bucket, Key: key })
  );
  if (!response.Body) throw new InvalidMediaObjectError();

  const bytes = Buffer.from(await response.Body.transformToByteArray());
  return {
    byteLength: head.ContentLength,
    contentType: head.ContentType || '',
    etag: head.ETag || '',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    signatureValid: validateMediaContent(head.ContentType || '', bytes)
  };
}

export async function finalizeStoredMedia(
  uploadKey: string,
  storageKey: string,
  etag: string,
  mimeType: string
) {
  const { bucket } = getBucket();
  const copySource = `${bucket}/${uploadKey.split('/').map(encodeURIComponent).join('/')}`;
  await getClient().send(
    new CopyObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      CopySource: copySource,
      CopySourceIfMatch: etag,
      ContentType: mimeType,
      MetadataDirective: 'REPLACE'
    })
  );
  await deleteStoredMedia(uploadKey);
}

export async function createPresignedRead(key: string, filename: string, mimeType: string) {
  const { bucket } = getBucket();
  const safeName = sanitizeOriginalName(filename).replace(/[";]/g, '_');
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: mimeType,
      ResponseContentDisposition: `attachment; filename="${safeName}"`
    }),
    { expiresIn: 60 }
  );
}

export async function getPrivateObjectBuffer(key: string, maximumBytes = MAX_MEDIA_BYTES) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
    throw new Error('Maximum object size must be a positive safe integer');
  }
  const { bucket } = getBucket();
  const response = await getClient().send(
    new GetObjectCommand({ Bucket: bucket, Key: key })
  );
  if (!response.Body) throw new InvalidMediaObjectError();
  if (!response.ContentLength || response.ContentLength > maximumBytes) {
    throw new InvalidMediaObjectError();
  }
  const body = Buffer.from(await response.Body.transformToByteArray());
  if (body.length > maximumBytes) throw new InvalidMediaObjectError();
  return {
    body,
    contentType: response.ContentType || 'application/octet-stream'
  };
}

export async function uploadPrivateObject(key: string, body: Buffer, contentType: string) {
  const { bucket } = getBucket();
  await getClient().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType
    })
  );
}

export async function deleteStoredMedia(key: string) {
  const { bucket } = getBucket();
  await getClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export class InvalidMediaObjectError extends Error {}
export class MediaObjectNotFoundError extends Error {}
