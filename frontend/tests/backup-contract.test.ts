import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertTestRestoreTarget,
  isBackupScheduledNow,
  parseBackupSchedule
} from '../src/lib/backup-contract.ts';

test('backup schedule defaults safely and bounds configured values', () => {
  assert.deepEqual(parseBackupSchedule(null), {
    enabled: false,
    hour_utc: 2,
    retention_count: 10
  });
  assert.deepEqual(parseBackupSchedule({
    enabled: true,
    hour_utc: 25,
    retention_count: 101
  }), {
    enabled: false,
    hour_utc: 2,
    retention_count: 10
  });
});

test('scheduled backup only runs during its UTC hour and at most once per day', () => {
  const schedule = parseBackupSchedule({ enabled: true, hour_utc: 2, retention_count: 8 });
  const now = new Date('2026-07-12T02:00:00.000Z');
  assert.equal(isBackupScheduledNow(now, schedule, null), true);
  assert.equal(isBackupScheduledNow(now, schedule, new Date('2026-07-12T01:00:00.000Z')), false);
  assert.equal(isBackupScheduledNow(new Date('2026-07-12T03:00:00Z'), schedule, null), false);
});

test('test restore refuses production, remote hosts, and databases without a test suffix', () => {
  assert.doesNotThrow(() =>
    assertTestRestoreTarget(
      'mysql://test:test@127.0.0.1:3306/esha_dry_foods_test',
      'development',
      'true'
    )
  );
  assert.throws(() =>
    assertTestRestoreTarget(
      'mysql://test:test@127.0.0.1:3306/esha_dry_foods_test',
      'production',
      'true'
    )
  );
  assert.throws(() =>
    assertTestRestoreTarget(
      'mysql://test:test@db.example.com:3306/esha_dry_foods_test',
      'development',
      'true'
    )
  );
  assert.throws(() =>
    assertTestRestoreTarget(
      'mysql://test:test@127.0.0.1:3306/esha_dry_foods',
      'development',
      'true'
    )
  );
});
