import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { verifyEncryptedBackupPayload } from '../src/lib/backup-codec.ts';

const tableNames = [
  'users', 'settings', 'contacts', 'contactGroups', 'contactGroupMembers',
  'consentEvents', 'templates', 'campaigns', 'messageQueue', 'messageHistory',
  'aiConversations', 'aiMessages', 'whatsappWebhookEvents', 'whatsappInboundEvents',
  'automationRules', 'automationCooldowns', 'safetyState', 'safetyIncidents',
  'whatsappStatusEvents', 'activityLogs', 'sessionMetadata', 'mediaAssets',
  'backupArtifacts', 'backgroundJobs', 'jobExecutions', 'authRateLimits',
  'systemState', 'migrationTracking'
];

function createPayload(snapshot: unknown, key: Buffer) {
  const compressed = gzipSync(Buffer.from(JSON.stringify(snapshot)));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const payload = Buffer.concat([
    Buffer.from('ESHABK01'),
    iv,
    cipher.getAuthTag(),
    encrypted
  ]);
  return { payload, sha256: createHash('sha256').update(payload).digest('hex') };
}

test('encrypted backups are authenticated and verify row counts', () => {
  const tables = Object.fromEntries(tableNames.map((name) => [name, [] as unknown[]]));
  tables.users.push({ id: 1 });
  const snapshot = {
    format: 'esha-mysql-backup',
    formatVersion: 1,
    createdAt: '2026-07-12T02:00:00.000Z',
    rowCount: 1,
    tables
  };
  const key = randomBytes(32);
  const encrypted = createPayload(snapshot, key);
  const verified = verifyEncryptedBackupPayload(encrypted.payload, key, encrypted.sha256);
  assert.equal(verified.rowCount, 1);
  assert.equal(verified.tables.users.length, 1);
});

test('backup verification rejects tampered hashes and inconsistent snapshots', () => {
  const tables = Object.fromEntries(tableNames.map((name) => [name, [] as unknown[]]));
  const invalid = createPayload({
    format: 'esha-mysql-backup',
    formatVersion: 1,
    createdAt: '2026-07-12T02:00:00.000Z',
    rowCount: 2,
    tables
  }, randomBytes(32));
  assert.throws(() =>
    verifyEncryptedBackupPayload(invalid.payload, randomBytes(32), invalid.sha256)
  );
  const key = randomBytes(32);
  const encrypted = createPayload({
    format: 'esha-mysql-backup',
    formatVersion: 1,
    createdAt: '2026-07-12T02:00:00.000Z',
    rowCount: 2,
    tables
  }, key);
  assert.throws(() =>
    verifyEncryptedBackupPayload(encrypted.payload, key, encrypted.sha256)
  );
});
