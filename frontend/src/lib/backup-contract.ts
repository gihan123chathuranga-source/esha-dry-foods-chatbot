export interface BackupSchedule {
  enabled: boolean;
  hour_utc: number;
  retention_count: number;
}

export function parseBackupSchedule(value: unknown): BackupSchedule {
  if (!isRecord(value)) {
    return { enabled: false, hour_utc: 2, retention_count: 10 };
  }
  const hour = value.hour_utc;
  const retention = value.retention_count;
  const validHour = typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23;
  const validRetention = typeof retention === 'number' &&
    Number.isInteger(retention) && retention >= 1 && retention <= 100;
  return {
    enabled: value.enabled === true && validHour && validRetention,
    hour_utc: validHour ? hour : 2,
    retention_count: validRetention ? retention : 10
  };
}

export function isBackupScheduledNow(
  now: Date,
  schedule: BackupSchedule,
  lastBackupAt: Date | null
) {
  if (!schedule.enabled || now.getUTCHours() !== schedule.hour_utc) return false;
  if (!lastBackupAt) return true;
  return lastBackupAt.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10);
}

export function assertTestRestoreTarget(
  configuredUrl: string,
  nodeEnvironment: string | undefined,
  enabled: string | undefined
) {
  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error('Test restore requires a valid MySQL DATABASE_URL');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  const allowed =
    nodeEnvironment !== 'production' &&
    enabled === 'true' &&
    url.protocol === 'mysql:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) &&
    /(?:^|[_-])test(?:$|[_-])/i.test(database);
  if (!allowed) {
    throw new Error('Restore is restricted to an explicitly enabled loopback MySQL test database');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
