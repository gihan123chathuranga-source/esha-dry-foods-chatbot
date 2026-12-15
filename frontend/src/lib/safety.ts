import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { renderTemplate } from '@/lib/phone';

export const SAFETY_BOUNDS = {
  daily_limit: { min: 1, max: 250, default: 50 },
  hourly_limit: { min: 1, max: 40, default: 15 },
  min_interval_seconds: { min: 10, max: 300, default: 15 },
  max_campaign_size: { min: 1, max: 200, default: 50 },
  consecutive_failure_threshold: { min: 2, max: 10, default: 3 },
  dedupe_window_minutes: { min: 5, max: 1440, default: 60 }
} as const;

export type SafetyLimits = {
  daily_limit: number;
  hourly_limit: number;
  min_interval_seconds: number;
  max_campaign_size: number;
  consecutive_failure_threshold: number;
  dedupe_window_minutes: number;
  prevent_concurrent_campaigns: true;
};

type DatabaseClient = PrismaClient | Prisma.TransactionClient;

function clampLimit(
  key: keyof typeof SAFETY_BOUNDS,
  value: unknown
) {
  const bound = SAFETY_BOUNDS[key];
  const number = Number(value);
  if (!Number.isFinite(number)) return bound.default;
  return Math.min(Math.max(Math.round(number), bound.min), bound.max);
}

export async function getSettingValue<T>(
  database: DatabaseClient,
  key: string,
  fallback: T
): Promise<T> {
  const setting = await database.setting.findUnique({ where: { key }, select: { value: true } });
  if (!setting) return fallback;
  try {
    return JSON.parse(setting.value) as T;
  } catch {
    console.error('Stored setting contains invalid JSON', { key });
    return fallback;
  }
}

export async function setSettingValue(
  database: Prisma.TransactionClient,
  key: string,
  value: unknown
) {
  await database.setting.upsert({
    where: { key },
    create: { key, value: JSON.stringify(value) },
    update: { value: JSON.stringify(value) }
  });
}

export async function getSafetyLimits(database: DatabaseClient): Promise<SafetyLimits> {
  const stored = await getSettingValue<Record<string, unknown>>(database, 'safety_limits', {});
  const limits: SafetyLimits = {
    daily_limit: clampLimit('daily_limit', stored.daily_limit),
    hourly_limit: clampLimit('hourly_limit', stored.hourly_limit),
    min_interval_seconds: clampLimit('min_interval_seconds', stored.min_interval_seconds),
    max_campaign_size: clampLimit('max_campaign_size', stored.max_campaign_size),
    consecutive_failure_threshold: clampLimit(
      'consecutive_failure_threshold',
      stored.consecutive_failure_threshold
    ),
    dedupe_window_minutes: clampLimit('dedupe_window_minutes', stored.dedupe_window_minutes),
    prevent_concurrent_campaigns: true
  };
  if (limits.hourly_limit > limits.daily_limit) limits.hourly_limit = limits.daily_limit;
  return limits;
}

export async function getSafetyState(database: DatabaseClient) {
  const state = await database.safetyState.findUnique({ where: { id: 1 } });
  if (!state) throw new Error('Safety state has not been initialized');
  return state;
}

export async function checkContactConsent(
  database: DatabaseClient,
  contactId: number,
  options: { allowInboundInquiry?: boolean } = {}
) {
  const contact = await database.contact.findUnique({ where: { id: contactId } });
  if (!contact) return { allowed: false, reason: 'Contact not found in approved opt-in database', contact: null };
  if (contact.blacklisted) {
    return { allowed: false, reason: 'Contact is blacklisted', contact };
  }
  if (contact.optInStatus === 'opted_out') {
    return { allowed: false, reason: 'Contact has opted out', contact };
  }
  if (contact.optInStatus !== 'opted_in') {
    const policy = await getSettingValue<{ reply_to_unregistered_inbound?: boolean }>(
      database,
      'automation_inbound_policy',
      { reply_to_unregistered_inbound: false }
    );
    if (
      options.allowInboundInquiry &&
      policy.reply_to_unregistered_inbound &&
      contact.optInStatus === 'pending'
    ) {
      return { allowed: true, reason: 'Inbound customer inquiry auto-reply permitted', contact };
    }
    return {
      allowed: false,
      reason: `Contact opt-in status is '${contact.optInStatus}' (explicit opt-in required)`,
      contact
    };
  }
  return { allowed: true, reason: 'Explicit opt-in verified', contact };
}

export function createDedupeKey(input: {
  campaignId: number | null;
  phone: string;
  body: string;
  messageType: string;
}) {
  const normalizedPhone = input.phone.replace(/\D/g, '');
  const value = input.campaignId
    ? `campaign:${input.campaignId}:${normalizedPhone}`
    : `msg:${input.messageType || 'manual'}:${normalizedPhone}:${input.body.trim()}`;
  return createHash('sha256').update(value).digest('hex');
}

export function renderContactMessage(
  body: string,
  contact: {
    name: string;
    phone: string;
    email: string;
    customFields: Prisma.JsonValue;
  },
  variables: Record<string, unknown> = {}
) {
  const customFields =
    contact.customFields &&
    typeof contact.customFields === 'object' &&
    !Array.isArray(contact.customFields)
      ? contact.customFields as Record<string, unknown>
      : {};
  const rendered = renderTemplate(body, { ...contact, customFields }, variables);
  if (!rendered.trim() || rendered.length > 4000) {
    throw new Error('Rendered message must contain 1 to 4000 characters');
  }
  return rendered;
}

export function isDuplicateError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}
