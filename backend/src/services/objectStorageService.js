const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command
} = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const config = require('../config/env');

let client = null;
let testClient = null;

function getClient() {
  if (testClient) return testClient;
  if (!config.objectStorageEndpoint ||
      !config.objectStorageBucket ||
      !config.objectStorageAccessKeyId ||
      !config.objectStorageSecretAccessKey) {
    throw new Error('Private object storage is not configured');
  }
  if (!client) {
    client = new S3Client({
      endpoint: config.objectStorageEndpoint,
      region: config.objectStorageRegion,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.objectStorageAccessKeyId,
        secretAccessKey: config.objectStorageSecretAccessKey
      }
    });
  }
  return client;
}

function assertStorageKey(key) {
  if (typeof key !== 'string' || !key || key.includes('\\') || key.startsWith('/')) {
    throw new Error('Invalid object storage key');
  }
  const segments = key.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Invalid object storage key');
  }
}

function createUploadKey(originalName) {
  const extension = path.extname(String(originalName || ''))
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, '');
  return `uploads/${crypto.randomUUID()}${extension}`;
}

async function uploadBuffer(key, body, contentType) {
  assertStorageKey(key);
  if (!Buffer.isBuffer(body)) throw new TypeError('Object body must be a Buffer');
  await getClient().send(new PutObjectCommand({
    Bucket: config.objectStorageBucket,
    Key: key,
    Body: body,
    ContentType: contentType || 'application/octet-stream'
  }));
  return key;
}

async function uploadStream(key, body, contentType) {
  assertStorageKey(key);
  if (!body || typeof body.pipe !== 'function') throw new TypeError('Expected a readable object stream');
  await new Upload({
    client: getClient(),
    params: {
      Bucket: config.objectStorageBucket,
      Key: key,
      Body: body,
      ContentType: contentType || 'application/octet-stream'
    },
    leavePartsOnError: false
  }).done();
  return key;
}

async function storeUploadedFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    throw new TypeError('Expected an uploaded file buffer');
  }
  const key = createUploadKey(file.originalname);
  await uploadBuffer(key, file.buffer, file.mimetype);
  return key;
}

async function getObjectBuffer(key) {
  assertStorageKey(key);
  const response = await getClient().send(new GetObjectCommand({
    Bucket: config.objectStorageBucket,
    Key: key
  }));
  if (!response.Body || typeof response.Body.transformToByteArray !== 'function') {
    throw new Error('Object storage returned an unreadable object body');
  }
  return {
    body: Buffer.from(await response.Body.transformToByteArray()),
    contentType: response.ContentType || 'application/octet-stream'
  };
}

async function downloadObjectToFile(key, filePath) {
  assertStorageKey(key);
  const response = await getClient().send(new GetObjectCommand({
    Bucket: config.objectStorageBucket,
    Key: key
  }));
  if (!response.Body || typeof response.Body.pipe !== 'function') {
    throw new Error('Object storage returned an unreadable object stream');
  }
  await pipeline(response.Body, fs.createWriteStream(filePath, { flags: 'wx' }));
}

async function objectExists(key) {
  assertStorageKey(key);
  try {
    await getClient().send(new HeadObjectCommand({
      Bucket: config.objectStorageBucket,
      Key: key
    }));
    return true;
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound') return false;
    throw error;
  }
}

async function listObjects(prefix) {
  if (typeof prefix !== 'string' || prefix.includes('..') || prefix.startsWith('/')) {
    throw new Error('Invalid object storage prefix');
  }
  const objects = [];
  let token;
  do {
    const response = await getClient().send(new ListObjectsV2Command({
      Bucket: config.objectStorageBucket,
      Prefix: prefix,
      ContinuationToken: token
    }));
    objects.push(...(response.Contents || []));
    token = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (token);
  return objects;
}

async function getSignedReadUrl(key, expiresIn = 60) {
  assertStorageKey(key);
  return getSignedUrl(
    getClient(),
    new GetObjectCommand({ Bucket: config.objectStorageBucket, Key: key }),
    { expiresIn }
  );
}

async function deleteObject(key) {
  assertStorageKey(key);
  await getClient().send(new DeleteObjectCommand({
    Bucket: config.objectStorageBucket,
    Key: key
  }));
}

function setObjectStorageClientForTests(value) {
  testClient = value;
}

module.exports = {
  createUploadKey,
  uploadBuffer,
  uploadStream,
  storeUploadedFile,
  getObjectBuffer,
  downloadObjectToFile,
  objectExists,
  listObjects,
  getSignedReadUrl,
  deleteObject,
  setObjectStorageClientForTests
};
