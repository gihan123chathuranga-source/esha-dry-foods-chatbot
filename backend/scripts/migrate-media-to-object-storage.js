const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');
const config = require('../src/config/env');
const objectStorage = require('../src/services/objectStorageService');

const MEDIA_TABLES = ['templates', 'campaigns', 'message_queue', 'message_history'];
const CONTENT_TYPES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.txt', 'text/plain']
]);

function assertContained(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Media files must be inside the immutable upload snapshot');
  }
}

async function resolveSnapshotFile(uploadRoot, legacyPath) {
  const candidate = path.join(uploadRoot, path.basename(legacyPath));
  const realPath = await fs.promises.realpath(candidate).catch(() => {
    throw new Error(`Referenced media file is missing from the upload snapshot: ${path.basename(legacyPath)}`);
  });
  assertContained(uploadRoot, realPath);
  const stats = await fs.promises.stat(realPath);
  if (!stats.isFile()) throw new Error(`Referenced media is not a regular file: ${path.basename(legacyPath)}`);
  if (stats.size > 64 * 1024 * 1024) {
    throw new Error(`Referenced media exceeds the 64 MB migration limit: ${path.basename(legacyPath)}`);
  }
  return realPath;
}

function readMediaReferences(sqlite) {
  const references = [];
  for (const table of MEDIA_TABLES) {
    const columns = sqlite.prepare(`PRAGMA table_info("${table}")`).all().map((column) => column.name);
    if (!columns.includes('media_path')) continue;
    const rows = sqlite.prepare(
      `SELECT id, media_path, media_type FROM "${table}"
       WHERE media_path IS NOT NULL AND media_path <> '' AND media_type <> 'none'
       ORDER BY id`
    ).all();
    for (const row of rows) {
      references.push({ table, id: row.id, mediaPath: row.media_path });
    }
  }
  return references;
}

async function migrateMedia({ sourcePath, uploadRoot, targetPool, storage = objectStorage }) {
  const resolvedSource = path.resolve(sourcePath);
  const resolvedLiveDatabase = path.resolve(config.dbPath);
  const resolvedUploadRoot = await fs.promises.realpath(uploadRoot);
  const resolvedLiveUploads = path.resolve(config.uploadDir);
  if (resolvedSource === resolvedLiveDatabase) {
    throw new Error('Refusing to open DB_PATH; provide a separate immutable SQLite snapshot');
  }
  if (resolvedUploadRoot === resolvedLiveUploads) {
    throw new Error('Refusing to read UPLOAD_DIR; provide a separate immutable upload snapshot');
  }
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isFile()) {
    throw new Error('SQLite snapshot file does not exist');
  }

  const sqlite = new DatabaseSync(resolvedSource, { readOnly: true });
  const uploaded = new Map();
  const references = readMediaReferences(sqlite);
  try {
    for (const reference of references) {
      if (uploaded.has(reference.mediaPath)) continue;
      const filePath = await resolveSnapshotFile(resolvedUploadRoot, reference.mediaPath);
      const body = await fs.promises.readFile(filePath);
      const extension = path.extname(filePath).toLowerCase().replace(/[^a-z0-9.]/g, '');
      const digest = crypto.createHash('sha256').update(body).digest('hex');
      const objectKey = `uploads/migrated/${digest}${extension}`;
      await storage.uploadBuffer(
        objectKey,
        body,
        CONTENT_TYPES.get(extension) || 'application/octet-stream'
      );
      const verified = await storage.getObjectBuffer(objectKey);
      const verifiedDigest = crypto.createHash('sha256').update(verified.body).digest('hex');
      if (verifiedDigest !== digest) {
        throw new Error(`Object storage checksum verification failed for ${path.basename(filePath)}`);
      }
      uploaded.set(reference.mediaPath, objectKey);
    }
  } finally {
    sqlite.close();
  }

  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');
    let updated = 0;
    for (const reference of references) {
      const objectKey = uploaded.get(reference.mediaPath);
      const result = await client.query(
        `UPDATE "${reference.table}" SET media_path = $1 WHERE id = $2 AND media_path = $3`,
        [objectKey, reference.id, reference.mediaPath]
      );
      if (result.rowCount === 0) {
        const current = await client.query(
          `SELECT media_path FROM "${reference.table}" WHERE id = $1`,
          [reference.id]
        );
        if (current.rows[0]?.media_path !== objectKey) {
          throw new Error(`Target media reference changed unexpectedly: ${reference.table} id ${reference.id}`);
        }
      } else {
        updated += 1;
      }
    }
    await client.query('COMMIT');
    return {
      references: references.length,
      updated,
      uniqueFiles: uploaded.size,
      objectKeys: [...uploaded.values()]
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  } finally {
    client.release();
  }
}

function parseArgs(args) {
  const options = {};
  for (const arg of args) {
    if (arg.startsWith('--source-snapshot=')) options.sourcePath = arg.slice('--source-snapshot='.length);
    if (arg.startsWith('--source-upload-root=')) options.uploadRoot = arg.slice('--source-upload-root='.length);
    if (arg === '--confirm-immutable-snapshot') options.confirmSnapshot = true;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.sourcePath || !options.uploadRoot || !options.confirmSnapshot) {
    throw new Error(
      'Usage: node scripts/migrate-media-to-object-storage.js --source-snapshot=<immutable-snapshot.db> --source-upload-root=<immutable-upload-copy> --confirm-immutable-snapshot'
    );
  }
  if (process.env.MIGRATION_TARGET_ISOLATED !== 'true' || !process.env.MIGRATION_TARGET_DATABASE_URL) {
    throw new Error('Set MIGRATION_TARGET_ISOLATED=true and MIGRATION_TARGET_DATABASE_URL for the isolated target');
  }
  const targetPool = new Pool({
    connectionString: process.env.MIGRATION_TARGET_DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
    max: 2,
    connectionTimeoutMillis: 10000
  });
  try {
    const report = await migrateMedia({
      sourcePath: options.sourcePath,
      uploadRoot: options.uploadRoot,
      targetPool
    });
    console.log(JSON.stringify({ status: 'verified', ...report }, null, 2));
  } finally {
    await targetPool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Media migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  migrateMedia,
  parseArgs,
  resolveSnapshotFile
};
