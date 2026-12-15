import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { assertTestRestoreTarget as assertSafeTestRestoreTarget } from '@/lib/backup-contract';
import { InvalidBackupError, verifyEncryptedBackupPayload } from '@/lib/backup-codec';
export { InvalidBackupError } from '@/lib/backup-codec';
import {
  createPresignedRead,
  deleteStoredMedia,
  uploadPrivateObject
} from '@/lib/media-storage';

const MAX_SNAPSHOT_ROWS = 10_000;
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const BACKUP_PREFIX = 'backups/mysql/';
const SNAPSHOT_TABLES = [
  'users', 'settings', 'contacts', 'contactGroups', 'contactGroupMembers',
  'consentEvents', 'templates', 'campaigns', 'messageQueue', 'messageHistory',
  'aiConversations', 'aiMessages', 'whatsappWebhookEvents', 'whatsappInboundEvents',
  'automationRules', 'automationCooldowns', 'safetyState', 'safetyIncidents',
  'whatsappStatusEvents', 'activityLogs', 'sessionMetadata', 'mediaAssets',
  'backupArtifacts', 'backgroundJobs', 'jobExecutions', 'authRateLimits',
  'systemState', 'migrationTracking'
] as const;

export async function listBackups() {
  const backups = await prisma.backupArtifact.findMany({
    orderBy: { id: 'desc' },
    take: 100
  });
  return backups.map((backup) => ({
    filename: backup.storageKey.slice(BACKUP_PREFIX.length),
    sizeBytes: backup.sizeBytes,
    createdAt: backup.createdAt
  }));
}

export async function createEncryptedBackup(createdById: number) {
  const encryptionKey = getEncryptionKey();
  const backupId = randomBytes(16).toString('hex');
  const createdAt = new Date();
  const filename = `esha-mysql-${createdAt.toISOString().replace(/[-:.]/g, '').replace('T', '-')}-${backupId}.json.gz.enc`;
  const storageKey = `${BACKUP_PREFIX}${filename}`;
  let uploaded = false;
  let artifactCreated = false;

  try {
    const snapshot = await prisma.$transaction(
      async (transaction) => {
        const counts = await Promise.all(
          [
            transaction.user.count(),
            transaction.setting.count(),
            transaction.contact.count(),
            transaction.contactGroup.count(),
            transaction.contactGroupMember.count(),
            transaction.consentEvent.count(),
            transaction.template.count(),
            transaction.campaign.count(),
            transaction.messageQueue.count(),
            transaction.messageHistory.count(),
            transaction.aIConversation.count(),
            transaction.aIMessage.count(),
            transaction.whatsAppWebhookEvent.count(),
            transaction.whatsAppInboundEvent.count(),
            transaction.automationRule.count(),
            transaction.automationCooldown.count(),
            transaction.safetyState.count(),
            transaction.safetyIncident.count(),
            transaction.whatsAppStatusEvent.count(),
            transaction.activityLog.count(),
            transaction.sessionMetadata.count(),
            transaction.mediaAsset.count(),
            transaction.backupArtifact.count(),
            transaction.backgroundJob.count(),
            transaction.jobExecution.count(),
            transaction.authRateLimit.count(),
            transaction.systemState.count(),
            transaction.migrationTracking.count()
          ]
        );
        const rowCount = counts.reduce((total, count) => total + count, 0);
        if (rowCount > MAX_SNAPSHOT_ROWS) throw new BackupSizeLimitError();
        return {
          format: 'esha-mysql-backup',
          formatVersion: 1,
          createdAt: createdAt.toISOString(),
          rowCount,
          tables: {
            users: await transaction.user.findMany(),
            settings: await transaction.setting.findMany(),
            contacts: await transaction.contact.findMany(),
            contactGroups: await transaction.contactGroup.findMany(),
            contactGroupMembers: await transaction.contactGroupMember.findMany(),
            consentEvents: await transaction.consentEvent.findMany(),
            templates: await transaction.template.findMany(),
            campaigns: await transaction.campaign.findMany(),
            messageQueue: await transaction.messageQueue.findMany(),
            messageHistory: await transaction.messageHistory.findMany(),
            aiConversations: await transaction.aIConversation.findMany(),
            aiMessages: await transaction.aIMessage.findMany(),
            whatsappWebhookEvents: await transaction.whatsAppWebhookEvent.findMany(),
            whatsappInboundEvents: await transaction.whatsAppInboundEvent.findMany(),
            automationRules: await transaction.automationRule.findMany(),
            automationCooldowns: await transaction.automationCooldown.findMany(),
            safetyState: await transaction.safetyState.findMany(),
            safetyIncidents: await transaction.safetyIncident.findMany(),
            whatsappStatusEvents: await transaction.whatsAppStatusEvent.findMany(),
            activityLogs: await transaction.activityLog.findMany(),
            sessionMetadata: await transaction.sessionMetadata.findMany(),
            mediaAssets: await transaction.mediaAsset.findMany(),
            backupArtifacts: await transaction.backupArtifact.findMany(),
            backgroundJobs: await transaction.backgroundJob.findMany(),
            jobExecutions: await transaction.jobExecution.findMany(),
            authRateLimits: await transaction.authRateLimit.findMany(),
            systemState: await transaction.systemState.findMany(),
            migrationTracking: await transaction.migrationTracking.findMany()
          }
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 120_000 }
    );

    const compressed = gzipSync(Buffer.from(JSON.stringify(snapshot)), { level: 9 });
    if (compressed.byteLength > MAX_COMPRESSED_BYTES) throw new BackupSizeLimitError();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([Buffer.from('ESHABK01'), iv, tag, encrypted]);
    const sha256 = createHash('sha256').update(payload).digest('hex');

    await uploadPrivateObject(storageKey, payload, 'application/octet-stream');
    uploaded = true;
    const artifact = await prisma.backupArtifact.create({
      data: {
        storageKey,
        format: 'mysql-json-gzip',
        encryption: 'aes-256-gcm',
        sizeBytes: payload.byteLength,
        sha256,
        createdById
      }
    });
    artifactCreated = true;
    try {
      await pruneBackups();
    } catch (error) {
      console.error('Unable to prune expired backups', {
        errorName: error instanceof Error ? error.name : 'UnknownError'
      });
    }
    return {
      filename,
      sizeBytes: artifact.sizeBytes,
      createdAt: artifact.createdAt
    };
  } catch (error) {
    if (uploaded && !artifactCreated) {
      try {
        await deleteStoredMedia(storageKey);
      } catch {
        console.error('Unable to remove incomplete backup object', { storageKey });
      }
    }
    throw error;
  }
}

export async function getBackupDownload(filename: string) {
  if (!/^esha-mysql-\d{8}-\d{9}Z-[a-f0-9]{32}\.json\.gz\.enc$/i.test(filename)) return null;
  const storageKey = `${BACKUP_PREFIX}${filename}`;
  const backup = await prisma.backupArtifact.findUnique({ where: { storageKey } });
  if (!backup) return null;
  return createPresignedRead(storageKey, filename, 'application/octet-stream');
}

export async function verifyBackup(filename: string): Promise<{
  rowCount: number;
  createdAt: string;
  tableCounts: Record<string, number>;
}> {
  if (!/^esha-mysql-\d{8}-\d{9}Z-[a-f0-9]{32}\.json\.gz\.enc$/i.test(filename)) {
    throw new Error('Invalid backup filename');
  }
  const storageKey = `${BACKUP_PREFIX}${filename}`;
  const artifact = await prisma.backupArtifact.findUnique({ where: { storageKey } });
  if (!artifact) throw new BackupNotFoundError();
  const { getPrivateObjectBuffer } = await import('@/lib/media-storage');
  const stored = await getPrivateObjectBuffer(storageKey, MAX_COMPRESSED_BYTES + 36);
  const snapshot = verifyEncryptedBackupPayload(stored.body, getEncryptionKey(), artifact.sha256);
  const tableCounts = Object.fromEntries(
    SNAPSHOT_TABLES.map((table) => [table, snapshot.tables[table].length])
  );
  return {
    rowCount: snapshot.rowCount,
    createdAt: snapshot.createdAt,
    tableCounts
  };
}

export async function restoreBackupToTestDatabase(filename: string, restoredById: number) {
  assertTestRestoreTarget();
  if (!/^esha-mysql-\d{8}-\d{9}Z-[a-f0-9]{32}\.json\.gz\.enc$/i.test(filename)) {
    throw new Error('Invalid backup filename');
  }
  const storageKey = `${BACKUP_PREFIX}${filename}`;
  const artifact = await prisma.backupArtifact.findUnique({ where: { storageKey } });
  if (!artifact) throw new BackupNotFoundError();
  const { getPrivateObjectBuffer } = await import('@/lib/media-storage');
  const stored = await getPrivateObjectBuffer(storageKey, MAX_COMPRESSED_BYTES + 36);
  const snapshot = verifyEncryptedBackupPayload(stored.body, getEncryptionKey(), artifact.sha256);
  const preRestoreBackup = await createEncryptedBackup(restoredById);

  const models = [
    ['user', 'users'], ['setting', 'settings'], ['contact', 'contacts'],
    ['contactGroup', 'contactGroups'], ['contactGroupMember', 'contactGroupMembers'],
    ['consentEvent', 'consentEvents'], ['template', 'templates'], ['campaign', 'campaigns'],
    ['messageQueue', 'messageQueue'], ['messageHistory', 'messageHistory'],
    ['aIConversation', 'aiConversations'], ['aIMessage', 'aiMessages'],
    ['whatsAppWebhookEvent', 'whatsappWebhookEvents'],
    ['whatsAppInboundEvent', 'whatsappInboundEvents'], ['automationRule', 'automationRules'],
    ['automationCooldown', 'automationCooldowns'], ['safetyState', 'safetyState'],
    ['safetyIncident', 'safetyIncidents'], ['whatsAppStatusEvent', 'whatsappStatusEvents'],
    ['activityLog', 'activityLogs'], ['sessionMetadata', 'sessionMetadata'],
    ['mediaAsset', 'mediaAssets'], ['backgroundJob', 'backgroundJobs'],
    ['jobExecution', 'jobExecutions'], ['authRateLimit', 'authRateLimits'],
    ['systemState', 'systemState'], ['migrationTracking', 'migrationTracking']
  ] as const;
  const tablesToClear = [
    'job_executions', 'background_jobs', 'ai_messages', 'ai_conversations',
    'message_history', 'message_queue', 'automation_cooldowns', 'automation_rules',
    'whatsapp_inbound_events', 'whatsapp_status_events', 'whatsapp_webhook_events',
    'consent_events', 'group_members', 'contact_groups', 'campaigns', 'templates',
    'contacts', 'media_assets', 'safety_incidents', 'safety_state', 'activity_logs',
    'settings', 'session_metadata', 'auth_rate_limits', 'system_state',
    'migration_tracking', 'users'
  ];

  await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`SET FOREIGN_KEY_CHECKS = 0`;
    try {
      await transaction.$executeRaw`UPDATE backup_artifacts SET created_by = NULL`;
      for (const table of tablesToClear) {
        await transaction.$executeRawUnsafe(`DELETE FROM \`${table}\``);
      }
      const transactionModels = transaction as unknown as Record<string, unknown>;
      for (const [delegateName, snapshotName] of models) {
        const model = transactionModels[delegateName] as {
          createMany(args: { data: Record<string, unknown>[] }): Promise<unknown>;
        };
        const rows = snapshot.tables[snapshotName].map((row) => normalizeRestoreRow(row));
        for (let offset = 0; offset < rows.length; offset += 500) {
          await model.createMany({ data: rows.slice(offset, offset + 500) });
        }
      }
      await assertRestoredForeignKeys(transaction);
    } finally {
      await transaction.$executeRaw`SET FOREIGN_KEY_CHECKS = 1`;
    }
  }, { timeout: 120_000, maxWait: 10_000 });

  await prisma.activityLog.create({
    data: {
      level: 'warning',
      category: 'backup',
      message: 'Test database restored from encrypted backup',
      userId: null,
      meta: { filename, preRestoreBackup: preRestoreBackup.filename }
    }
  });
  return { preRestoreBackup: preRestoreBackup.filename, restoredRowCount: snapshot.rowCount };
}

function assertTestRestoreTarget() {
  assertSafeTestRestoreTarget(
    process.env.DATABASE_URL || '',
    process.env.NODE_ENV,
    process.env.ALLOW_TEST_DATABASE_RESTORE
  );
}

function normalizeRestoreRow(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidBackupError();
  }
  const row: Record<string, unknown> = {};
  for (const [key, fieldValue] of Object.entries(value)) {
    if (key.endsWith('At') && typeof fieldValue === 'string') {
      const date = new Date(fieldValue);
      if (Number.isNaN(date.getTime())) throw new InvalidBackupError();
      row[key] = date;
    } else {
      row[key] = fieldValue;
    }
  }
  return row;
}

async function assertRestoredForeignKeys(transaction: Prisma.TransactionClient) {
  const checks = [
    'SELECT COUNT(*) AS count FROM group_members x LEFT JOIN contact_groups p ON p.id=x.group_id LEFT JOIN contacts c ON c.id=x.contact_id WHERE p.id IS NULL OR c.id IS NULL',
    'SELECT COUNT(*) AS count FROM consent_events x LEFT JOIN contacts c ON c.id=x.contact_id LEFT JOIN users u ON u.id=x.user_id WHERE c.id IS NULL OR (x.user_id IS NOT NULL AND u.id IS NULL)',
    'SELECT COUNT(*) AS count FROM templates x LEFT JOIN media_assets m ON m.id=x.media_asset_id WHERE x.media_asset_id IS NOT NULL AND m.id IS NULL',
    'SELECT COUNT(*) AS count FROM campaigns x LEFT JOIN templates t ON t.id=x.template_id LEFT JOIN media_assets m ON m.id=x.media_asset_id LEFT JOIN users u ON u.id=x.created_by WHERE (x.template_id IS NOT NULL AND t.id IS NULL) OR (x.media_asset_id IS NOT NULL AND m.id IS NULL) OR (x.created_by IS NOT NULL AND u.id IS NULL)',
    'SELECT COUNT(*) AS count FROM message_queue x LEFT JOIN campaigns c ON c.id=x.campaign_id LEFT JOIN contacts p ON p.id=x.contact_id LEFT JOIN media_assets m ON m.id=x.media_asset_id WHERE (x.campaign_id IS NOT NULL AND c.id IS NULL) OR (x.contact_id IS NOT NULL AND p.id IS NULL) OR (x.media_asset_id IS NOT NULL AND m.id IS NULL)',
    'SELECT COUNT(*) AS count FROM message_history x LEFT JOIN contacts c ON c.id=x.contact_id LEFT JOIN campaigns p ON p.id=x.campaign_id LEFT JOIN message_queue q ON q.id=x.queue_id LEFT JOIN media_assets m ON m.id=x.media_asset_id WHERE (x.contact_id IS NOT NULL AND c.id IS NULL) OR (x.campaign_id IS NOT NULL AND p.id IS NULL) OR (x.queue_id IS NOT NULL AND q.id IS NULL) OR (x.media_asset_id IS NOT NULL AND m.id IS NULL)',
    'SELECT COUNT(*) AS count FROM ai_conversations x LEFT JOIN users u ON u.id=x.user_id WHERE x.user_id IS NOT NULL AND u.id IS NULL',
    'SELECT COUNT(*) AS count FROM ai_messages x LEFT JOIN ai_conversations c ON c.id=x.conversation_id WHERE c.id IS NULL',
    'SELECT COUNT(*) AS count FROM whatsapp_inbound_events x LEFT JOIN whatsapp_webhook_events w ON w.id=x.webhook_event_id LEFT JOIN message_history h ON h.id=x.message_history_id LEFT JOIN media_assets m ON m.id=x.media_asset_id WHERE (x.webhook_event_id IS NOT NULL AND w.id IS NULL) OR (x.message_history_id IS NOT NULL AND h.id IS NULL) OR (x.media_asset_id IS NOT NULL AND m.id IS NULL)',
    'SELECT COUNT(*) AS count FROM automation_rules x LEFT JOIN templates t ON t.id=x.template_id WHERE x.template_id IS NOT NULL AND t.id IS NULL',
    'SELECT COUNT(*) AS count FROM automation_cooldowns x LEFT JOIN automation_rules r ON r.id=x.rule_id LEFT JOIN contacts c ON c.id=x.contact_id WHERE r.id IS NULL OR (x.contact_id IS NOT NULL AND c.id IS NULL)',
    'SELECT COUNT(*) AS count FROM safety_state x LEFT JOIN users u ON u.id=x.reviewed_by WHERE x.reviewed_by IS NOT NULL AND u.id IS NULL',
    'SELECT COUNT(*) AS count FROM safety_incidents x LEFT JOIN users u ON u.id=x.resolved_by WHERE x.resolved_by IS NOT NULL AND u.id IS NULL',
    'SELECT COUNT(*) AS count FROM whatsapp_status_events x LEFT JOIN whatsapp_webhook_events w ON w.id=x.webhook_event_id WHERE x.webhook_event_id IS NOT NULL AND w.id IS NULL',
    'SELECT COUNT(*) AS count FROM activity_logs x LEFT JOIN users u ON u.id=x.user_id WHERE x.user_id IS NOT NULL AND u.id IS NULL',
    'SELECT COUNT(*) AS count FROM media_assets x LEFT JOIN users u ON u.id=x.created_by WHERE x.created_by IS NOT NULL AND u.id IS NULL',
    'SELECT COUNT(*) AS count FROM job_executions x LEFT JOIN background_jobs j ON j.id=x.job_id WHERE j.id IS NULL'
  ];
  for (const query of checks) {
    const result = await transaction.$queryRawUnsafe<Array<{ count: bigint }>>(query);
    if (Number(result[0]?.count || 0) > 0) {
      throw new InvalidBackupError();
    }
  }
}

async function pruneBackups() {
  const setting = await prisma.setting.findUnique({
    where: { key: 'backup_config' },
    select: { value: true }
  });
  let retention = 10;
  if (setting) {
    try {
      const config = JSON.parse(setting.value) as { retention_count?: unknown };
      const value = Number(config.retention_count);
      if (Number.isInteger(value)) retention = Math.min(Math.max(value, 1), 100);
    } catch {
      console.error('Stored backup configuration contains invalid JSON');
    }
  }

  const backups = await prisma.backupArtifact.findMany({
    orderBy: { id: 'desc' },
    skip: retention
  });
  for (const backup of backups) {
    await deleteStoredMedia(backup.storageKey);
    await prisma.backupArtifact.delete({ where: { id: backup.id } });
  }
}

function getEncryptionKey() {
  const configured = process.env.BACKUP_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(configured)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be configured as 64 hexadecimal characters');
  }
  return Buffer.from(configured, 'hex');
}

export class BackupSizeLimitError extends Error {
  constructor() {
    super('Backup exceeds the serverless size limit. Use a persistent backup worker for this database.');
  }
}

export class BackupNotFoundError extends Error {
  constructor() {
    super('Backup not found');
  }
}
