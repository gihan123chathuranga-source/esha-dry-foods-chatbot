import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const BACKUP_MAGIC = Buffer.from('ESHABK01');
const SNAPSHOT_TABLES = [
  'users', 'settings', 'contacts', 'contactGroups', 'contactGroupMembers',
  'consentEvents', 'templates', 'campaigns', 'messageQueue', 'messageHistory',
  'aiConversations', 'aiMessages', 'whatsappWebhookEvents', 'whatsappInboundEvents',
  'automationRules', 'automationCooldowns', 'safetyState', 'safetyIncidents',
  'whatsappStatusEvents', 'activityLogs', 'sessionMetadata', 'mediaAssets',
  'backupArtifacts', 'backgroundJobs', 'jobExecutions', 'authRateLimits',
  'systemState', 'migrationTracking'
] as const;

export interface VerifiedBackup {
  createdAt: string;
  rowCount: number;
  tables: Record<(typeof SNAPSHOT_TABLES)[number], unknown[]>;
}

export function verifyEncryptedBackupPayload(
  payload: Buffer,
  encryptionKey: Buffer,
  expectedSha256: string
): VerifiedBackup {
  if (
    encryptionKey.length !== 32 ||
    payload.length <= 36 ||
    payload.length > MAX_COMPRESSED_BYTES + 36 ||
    !/^[a-f0-9]{64}$/i.test(expectedSha256)
  ) {
    throw new InvalidBackupError();
  }
  const digest = createHash('sha256').update(payload).digest();
  const expectedDigest = Buffer.from(expectedSha256, 'hex');
  if (!timingSafeEqual(digest, expectedDigest) || !payload.subarray(0, 8).equals(BACKUP_MAGIC)) {
    throw new InvalidBackupError();
  }

  try {
    const iv = payload.subarray(8, 20);
    const tag = payload.subarray(20, 36);
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAuthTag(tag);
    const compressed = Buffer.concat([
      decipher.update(payload.subarray(36)),
      decipher.final()
    ]);
    if (compressed.length > MAX_COMPRESSED_BYTES) throw new InvalidBackupError();
    const json = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString('utf8');
    return validateBackupSnapshot(JSON.parse(json) as unknown);
  } catch (error) {
    if (error instanceof InvalidBackupError) throw error;
    throw new InvalidBackupError();
  }
}

function validateBackupSnapshot(value: unknown): VerifiedBackup {
  if (!isRecord(value) || value.format !== 'esha-mysql-backup' || value.formatVersion !== 1) {
    throw new InvalidBackupError();
  }
  if (
    typeof value.createdAt !== 'string' ||
    !Number.isSafeInteger(value.rowCount) ||
    Number(value.rowCount) < 0 ||
    !isRecord(value.tables)
  ) {
    throw new InvalidBackupError();
  }
  const tables = value.tables;
  const verifiedTables = {} as VerifiedBackup['tables'];
  let actualRowCount = 0;
  for (const table of SNAPSHOT_TABLES) {
    const rows = tables[table];
    if (!Array.isArray(rows)) throw new InvalidBackupError();
    actualRowCount += rows.length;
    verifiedTables[table] = rows;
  }
  if (actualRowCount !== value.rowCount) throw new InvalidBackupError();
  return {
    createdAt: value.createdAt,
    rowCount: Number(value.rowCount),
    tables: verifiedTables
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class InvalidBackupError extends Error {
  constructor() {
    super('Backup integrity or format verification failed');
  }
}
