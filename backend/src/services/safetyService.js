const { getDb, getSetting, setSetting } = require('../db/postgres');

const SAFETY_BOUNDS = {
  daily_limit: { min: 1, max: 250, default: 50 },
  hourly_limit: { min: 1, max: 40, default: 15 },
  min_interval_seconds: { min: 10, max: 300, default: 15 },
  max_campaign_size: { min: 1, max: 200, default: 50 },
  consecutive_failure_threshold: { min: 2, max: 10, default: 3 },
  dedupe_window_minutes: { min: 5, max: 1440, default: 60 }
};
const { logActivity, getSocketIo } = require('./activityService');
const { sha256, normalizePhone } = (() => ({
  sha256: require('../utils/crypto').sha256,
  normalizePhone: require('../utils/phone').normalizePhone
}))();

const OPT_OUT_KEYWORDS = new Set([
  'stop',
  'unsubscribe',
  'cancel',
  'optout',
  'opt-out',
  'opt out',
  'quit',
  'remove me'
]);

const OPT_IN_KEYWORDS = new Set(['start', 'subscribe', 'optin', 'opt-in', 'opt in']);

const RESTRICTION_PATTERNS = [
  /account.*restrict/i,
  /restrict/i,
  /banned/i,
  /temporarily blocked/i,
  /blocked.*spam/i,
  /spam/i,
  /rate.?limit/i,
  /too many/i,
  /429/,
  /not-authorized/i,
  /oauth/i,
  /access token/i,
  /permission/i,
  /logged.?out/i,
  /auth_failure/i
];

const INVALID_RECIPIENT_PATTERNS = [
  /not registered/i,
  /invalid.*number/i,
  /no lid for user/i,
  /cannot find.*user/i,
  /recipient.*not.*exist/i
];

function clampLimit(key, value) {
  const bound = SAFETY_BOUNDS[key];
  const num = Number(value);
  if (!Number.isFinite(num)) return bound.default;
  return Math.min(Math.max(Math.round(num), bound.min), bound.max);
}

async function getSafetyLimits() {
  const stored = (await getSetting('safety_limits')) || {};
  return {
    daily_limit: clampLimit('daily_limit', stored.daily_limit ?? SAFETY_BOUNDS.daily_limit.default),
    hourly_limit: clampLimit('hourly_limit', stored.hourly_limit ?? SAFETY_BOUNDS.hourly_limit.default),
    min_interval_seconds: clampLimit(
      'min_interval_seconds',
      stored.min_interval_seconds ?? SAFETY_BOUNDS.min_interval_seconds.default
    ),
    max_campaign_size: clampLimit(
      'max_campaign_size',
      stored.max_campaign_size ?? SAFETY_BOUNDS.max_campaign_size.default
    ),
    consecutive_failure_threshold: clampLimit(
      'consecutive_failure_threshold',
      stored.consecutive_failure_threshold ?? SAFETY_BOUNDS.consecutive_failure_threshold.default
    ),
    dedupe_window_minutes: clampLimit(
      'dedupe_window_minutes',
      stored.dedupe_window_minutes ?? SAFETY_BOUNDS.dedupe_window_minutes.default
    ),
    prevent_concurrent_campaigns: true // Always enforced
  };
}

async function updateSafetyLimits(input) {
  const current = await getSafetyLimits();
  const next = {
    daily_limit: input.daily_limit !== undefined ? clampLimit('daily_limit', input.daily_limit) : current.daily_limit,
    hourly_limit: input.hourly_limit !== undefined ? clampLimit('hourly_limit', input.hourly_limit) : current.hourly_limit,
    min_interval_seconds:
      input.min_interval_seconds !== undefined
        ? clampLimit('min_interval_seconds', input.min_interval_seconds)
        : current.min_interval_seconds,
    max_campaign_size:
      input.max_campaign_size !== undefined
        ? clampLimit('max_campaign_size', input.max_campaign_size)
        : current.max_campaign_size,
    consecutive_failure_threshold:
      input.consecutive_failure_threshold !== undefined
        ? clampLimit('consecutive_failure_threshold', input.consecutive_failure_threshold)
        : current.consecutive_failure_threshold,
    dedupe_window_minutes:
      input.dedupe_window_minutes !== undefined
        ? clampLimit('dedupe_window_minutes', input.dedupe_window_minutes)
        : current.dedupe_window_minutes,
    prevent_concurrent_campaigns: true
  };

  // Ensure hourly limit never exceeds daily limit
  if (next.hourly_limit > next.daily_limit) {
    next.hourly_limit = next.daily_limit;
  }

  await setSetting('safety_limits', next);
  await logActivity('safety', 'safety_limits', 'Administrator updated protective sending limits', next);
  return next;
}

async function getSafetyState() {
  const db = getDb();
  return db.prepare('SELECT * FROM safety_state WHERE id = 1').get();
}

async function getQuotaUsage() {
  const db = getDb();
  const limits = await getSafetyLimits();

  const sentToday = (await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM message_history
       WHERE direction = 'outbound' AND status = 'sent'
         AND created_at >= datetime('now', 'start of day')`
    )
    .get()).cnt;

  const sentLastHour = (await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM message_history
       WHERE direction = 'outbound' AND status = 'sent'
         AND created_at >= datetime('now', '-1 hour')`
    )
    .get()).cnt;

  return {
    sent_today: sentToday,
    daily_limit: limits.daily_limit,
    daily_remaining: Math.max(0, limits.daily_limit - sentToday),
    sent_last_hour: sentLastHour,
    hourly_limit: limits.hourly_limit,
    hourly_remaining: Math.max(0, limits.hourly_limit - sentLastHour),
    min_interval_seconds: limits.min_interval_seconds,
    max_campaign_size: limits.max_campaign_size
  };
}

/**
 * Checks if a contact is explicitly opted in and NOT blacklisted.
 * When allowInboundInquiry is true (for customer-initiated support auto-replies only)
 * and the admin enabled automation_inbound_policy.reply_to_unregistered_inbound,
 * 'pending' inbound contacts may receive a single auto-reply while still remaining
 * ineligible for outbound campaigns.
 */
async function checkContactConsent(contactOrPhone, { allowInboundInquiry = false } = {}) {
  const db = getDb();
  let contact = null;
  if (typeof contactOrPhone === 'number' && Number.isInteger(contactOrPhone) && contactOrPhone > 0) {
    contact = await db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactOrPhone);
  } else if (typeof contactOrPhone === 'object' && contactOrPhone !== null && contactOrPhone.id) {
    contact = await db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactOrPhone.id);
  } else {
    const phone = normalizePhone(
      typeof contactOrPhone === 'object' ? contactOrPhone?.phone : contactOrPhone
    );
    if (phone) {
      contact = await db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
    }
  }

  if (!contact) {
    return { allowed: false, reason: 'Contact not found in approved opt-in database', contact: null };
  }
  if (contact.blacklisted === 1) {
    return {
      allowed: false,
      reason: `Contact is blacklisted (${contact.blacklist_reason || 'opt-out/protection'})`,
      contact
    };
  }
  if (contact.opt_in_status === 'opted_out') {
    return {
      allowed: false,
      reason: `Contact has opted out`,
      contact
    };
  }
  if (contact.opt_in_status !== 'opted_in') {
    const inboundPolicy = await getSetting('automation_inbound_policy');
    if (allowInboundInquiry && inboundPolicy?.reply_to_unregistered_inbound && contact.opt_in_status === 'pending') {
      return { allowed: true, reason: 'Inbound customer inquiry auto-reply permitted', contact };
    }
    return {
      allowed: false,
      reason: `Contact opt-in status is '${contact.opt_in_status}' (explicit opt-in required)`,
      contact
    };
  }
  return { allowed: true, reason: 'Explicit opt-in verified', contact };
}

function buildDedupeKey({ campaignId, phone, body, messageType }) {
  const normalized = normalizePhone(phone) || phone;
  if (campaignId) {
    return sha256(`campaign:${campaignId}:${normalized}`);
  }
  // Window bucket based on current UTC hour/day so same payload isn't double-queued rapidly
  return sha256(`msg:${messageType || 'manual'}:${normalized}:${String(body || '').trim()}`);
}

async function isDuplicateRecentMessage(dedupeKey, campaignId = null) {
  const db = getDb();
  const limits = await getSafetyLimits();

  if (campaignId) {
    const existing = await db
      .prepare(
        `SELECT id FROM message_queue
         WHERE dedupe_key = ? AND status IN ('pending', 'processing', 'sent')
         LIMIT 1`
      )
      .get(dedupeKey);
    return Boolean(existing);
  }

  const windowExpr = `-${limits.dedupe_window_minutes} minutes`;
  const existing = await db
    .prepare(
      `SELECT id FROM message_queue
       WHERE dedupe_key = ?
         AND status IN ('pending', 'processing', 'sent')
         AND created_at >= datetime('now', ?)
       LIMIT 1`
    )
    .get(dedupeKey, windowExpr);
  return Boolean(existing);
}

async function createSafetyIncident({ severity = 'warning', code, message, details = '', haltSystem = false }) {
  const db = getDb();
  const res = await db
    .prepare(
      `INSERT INTO safety_incidents (severity, code, message, details)
       VALUES (?, ?, ?, ?)`
    )
    .run(severity, code, message, details);

  const incident = await db.prepare('SELECT * FROM safety_incidents WHERE id = ?').get(res.lastInsertRowid);

  if (haltSystem) {
    await db.prepare(
      `UPDATE safety_state
       SET is_halted = 1,
           halt_reason = ?,
           halted_at = datetime('now'),
           queue_paused = 1,
           last_incident_id = ?
       WHERE id = 1`
    ).run(message, incident.id);

    // Pause any running campaigns for administrator review
    await db.prepare(
      `UPDATE campaigns SET status = 'halted_safety' WHERE status = 'running'`
    ).run();

    // Pause pending queue items
    await db.prepare(
      `UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE status = 'pending'`
    ).run();
  }

  await logActivity('safety', 'safety_incident', `[${code}] ${message}`, {
    incidentId: incident.id,
    severity,
    haltSystem
  });

  const io = getSocketIo();
  if (io) {
    io.emit('safety:incident', { incident, halted: haltSystem });
    io.emit('safety:state', await getSafetyState());
    io.emit('queue:refresh');
  }

  return incident;
}

async function triggerSafetyHalt(code, message, details = '') {
  return createSafetyIncident({
    severity: 'critical',
    code,
    message,
    details,
    haltSystem: true
  });
}

async function resolveSafetyHalt(adminUserId, resolutionNotes, resumeQueue = false) {
  const db = getDb();
  if (!resolutionNotes || String(resolutionNotes).trim().length < 5) {
    throw new Error('Administrator review notes (minimum 5 characters) are required before resuming.');
  }

  await db.prepare(
    `UPDATE safety_incidents
     SET resolved = 1,
         resolved_by = ?,
         resolution_notes = ?,
         resolved_at = datetime('now')
     WHERE resolved = 0`
  ).run(adminUserId, String(resolutionNotes).trim());

  await db.prepare(
    `UPDATE safety_state
     SET is_halted = 0,
         halt_reason = '',
         consecutive_failures = 0,
         queue_paused = ?,
         reviewed_by = ?,
         reviewed_at = datetime('now')
     WHERE id = 1`
  ).run(resumeQueue ? 0 : 1, adminUserId);

  if (resumeQueue) {
    await db.prepare(
      `UPDATE message_queue
       SET status = 'pending', updated_at = datetime('now')
       WHERE status = 'paused'`
    ).run();
    await db.prepare(
      `UPDATE campaigns SET status = 'running' WHERE status = 'halted_safety'`
    ).run();
  }

  await logActivity('safety', 'safety_resolved', 'Administrator reviewed and cleared safety halt', {
    adminUserId,
    resumeQueue
  });

  const io = getSocketIo();
  if (io) {
    io.emit('safety:state', await getSafetyState());
    io.emit('queue:refresh');
  }

  return getSafetyState();
}

async function recordSendSuccess() {
  const db = getDb();
  await db.prepare(
    `UPDATE safety_state
     SET consecutive_failures = 0,
         last_sent_at = datetime('now')
     WHERE id = 1`
  ).run();
}

function classifyError(errorMessage) {
  const msg = String(errorMessage || '');
  const isRestriction = RESTRICTION_PATTERNS.some((re) => re.test(msg));
  const isInvalidRecipient = INVALID_RECIPIENT_PATTERNS.some((re) => re.test(msg));
  return { isRestriction, isInvalidRecipient };
}

async function recordSendFailure(errorMessage) {
  const db = getDb();
  const limits = await getSafetyLimits();
  const { isRestriction, isInvalidRecipient } = classifyError(errorMessage);

  if (isRestriction) {
    await triggerSafetyHalt(
      'ACCOUNT_RESTRICTION_DETECTED',
      'Potential WhatsApp restriction or authorization error detected. All outgoing queues have been halted.',
      String(errorMessage)
    );
    return { halted: true, isRestriction, isInvalidRecipient };
  }

  await db.prepare(
    `UPDATE safety_state SET consecutive_failures = consecutive_failures + 1 WHERE id = 1`
  ).run();
  const state = await getSafetyState();

  if (state.consecutive_failures >= limits.consecutive_failure_threshold) {
    await triggerSafetyHalt(
      'CONSECUTIVE_FAILURES',
      `Stopped sending automatically after ${state.consecutive_failures} consecutive delivery failures. Administrator review required.`,
      `Last error: ${errorMessage}`
    );
    return { halted: true, isRestriction, isInvalidRecipient };
  }

  return { halted: false, isRestriction, isInvalidRecipient, consecutiveFailures: state.consecutive_failures };
}

/**
 * Evaluates whether the worker may send a single message right now.
 */
async function canSendNow(queueItem, whatsappStatus) {
  const state = await getSafetyState();
  if (state.is_halted) {
    return { allowed: false, reason: 'System is halted pending administrator safety review', code: 'SAFETY_HALTED' };
  }
  if (state.queue_paused) {
    return { allowed: false, reason: 'Message queue is paused', code: 'QUEUE_PAUSED' };
  }
  if (!whatsappStatus || whatsappStatus.status !== 'ready') {
    return { allowed: false, reason: 'WhatsApp session is not connected/ready', code: 'SESSION_DISCONNECTED' };
  }

  const quota = await getQuotaUsage();
  if (quota.daily_remaining <= 0) {
    return { allowed: false, reason: 'Daily protective sending quota reached', code: 'DAILY_LIMIT_REACHED' };
  }
  if (quota.hourly_remaining <= 0) {
    return { allowed: false, reason: 'Hourly protective sending quota reached', code: 'HOURLY_LIMIT_REACHED' };
  }

  // Enforce minimum interval between outgoing messages
  if (state.last_sent_at) {
    const lastMs = Date.parse(state.last_sent_at.replace(' ', 'T') + 'Z');
    const minMs = quota.min_interval_seconds * 1000;
    const elapsed = Date.now() - lastMs;
    if (Number.isFinite(lastMs) && elapsed < minMs) {
      return {
        allowed: false,
        reason: `Waiting minimum safety interval (${Math.ceil((minMs - elapsed) / 1000)}s remaining)`,
        code: 'MIN_INTERVAL_WAIT',
        waitMs: minMs - elapsed
      };
    }
  }

  // Always verify consent right before sending (inbound auto-replies respect inbound policy toggle)
  const isInboundReply = ['welcome', 'after_hours', 'auto_reply'].includes(queueItem.message_type);
  const consent = await checkContactConsent(queueItem.contact_id || queueItem.recipient_phone, {
    allowInboundInquiry: isInboundReply
  });
  if (!consent.allowed) {
    return { allowed: false, reason: consent.reason, code: 'CONSENT_DENIED', skipItem: true };
  }

  return { allowed: true, contact: consent.contact };
}

async function handleInboundOptKeywords(phone, body) {
  const normalizedBody = String(body || '').trim().toLowerCase();
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone || !normalizedBody) return { action: null };

  const db = getDb();

  if (OPT_OUT_KEYWORDS.has(normalizedBody)) {
    const contact = await db.prepare('SELECT * FROM contacts WHERE phone = ?').get(normalizedPhone);
    if (contact) {
      await db.prepare(
        `UPDATE contacts
         SET opt_in_status = 'opted_out',
             blacklisted = 1,
             blacklist_reason = 'User replied with opt-out keyword',
             opt_out_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(contact.id);

      // Cancel any pending/paused queue items for this contact immediately
      await db.prepare(
        `UPDATE message_queue
         SET status = 'cancelled',
             error_message = 'Cancelled: recipient opted out',
             updated_at = datetime('now')
         WHERE (contact_id = ? OR recipient_phone = ?)
           AND status IN ('pending', 'paused')`
      ).run(contact.id, normalizedPhone);
    } else {
      await db.prepare(
        `INSERT INTO contacts (name, phone, opt_in_status, blacklisted, blacklist_reason, opt_out_at)
         VALUES (?, ?, 'opted_out', 1, 'Inbound opt-out keyword', datetime('now'))`
      ).run(`User ${normalizedPhone.slice(-4)}`, normalizedPhone);
    }

    await logActivity('safety', 'opt_out', `Contact ${normalizedPhone} opted out via "${normalizedBody}" and was blacklisted`, {
      phone: normalizedPhone
    });
    return { action: 'opted_out', phone: normalizedPhone };
  }

  if (OPT_IN_KEYWORDS.has(normalizedBody)) {
    const contact = await db.prepare('SELECT * FROM contacts WHERE phone = ?').get(normalizedPhone);
    if (contact && contact.blacklisted === 0) {
      await db.prepare(
        `UPDATE contacts
         SET opt_in_status = 'opted_in',
             opt_in_source = 'whatsapp_inbound_keyword',
             opt_in_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(contact.id);
      await logActivity('info', 'opt_in', `Contact ${normalizedPhone} confirmed opt-in via WhatsApp`, {
        phone: normalizedPhone
      });
      return { action: 'opted_in', phone: normalizedPhone };
    }
    if (!contact) {
      await db.prepare(
        `INSERT INTO contacts (name, phone, opt_in_status, opt_in_source, opt_in_at)
         VALUES (?, ?, 'opted_in', 'whatsapp_inbound_keyword', datetime('now'))`
      ).run(`Customer ${normalizedPhone.slice(-4)}`, normalizedPhone);
      await logActivity('info', 'opt_in', `New contact ${normalizedPhone} opted in via START/SUBSCRIBE keyword`, {
        phone: normalizedPhone
      });
      return { action: 'opted_in', phone: normalizedPhone };
    }
  }

  return { action: null };
}

async function getSafetyOverview() {
  const db = getDb();
  const state = await getSafetyState();
  const limits = await getSafetyLimits();
  const quota = await getQuotaUsage();
  const incidents = await db
    .prepare('SELECT * FROM safety_incidents ORDER BY id DESC LIMIT 30')
    .all();

  return {
    state,
    limits,
    bounds: SAFETY_BOUNDS,
    quota,
    incidents,
    notice:
      'Protective application limits reduce risk but are NOT guaranteed WhatsApp-approved rates. WhatsApp Web.js is an unofficial integration; for production business messaging, use the official WhatsApp Business Platform (Cloud API).'
  };
}

module.exports = {
  OPT_OUT_KEYWORDS,
  SAFETY_BOUNDS,
  getSafetyLimits,
  updateSafetyLimits,
  getSafetyState,
  getQuotaUsage,
  checkContactConsent,
  buildDedupeKey,
  isDuplicateRecentMessage,
  createSafetyIncident,
  triggerSafetyHalt,
  resolveSafetyHalt,
  recordSendSuccess,
  recordSendFailure,
  classifyError,
  canSendNow,
  handleInboundOptKeywords,
  getSafetyOverview
};
