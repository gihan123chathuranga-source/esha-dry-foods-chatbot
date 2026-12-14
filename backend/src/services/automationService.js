const { getDb, getSetting } = require('../db/database');
const { normalizePhone } = require('../utils/phone');
const safetyService = require('./safetyService');
const queueService = require('./queueService');
const { logActivity, emitStatsUpdate } = require('./activityService');
const config = require('../config/env');
const aiChatService = require('./aiChatService');

function isWithinBusinessHours(cfg, now = new Date()) {
  if (!cfg || !cfg.enabled) return true;

  const tz = cfg.timezone || 'UTC';
  let localParts;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    localParts = formatter.formatToParts(now);
  } catch {
    return true;
  }

  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const weekdayStr = localParts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const dayNum = weekdayMap[weekdayStr] ?? 1;
  const hour = Number(localParts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(localParts.find((p) => p.type === 'minute')?.value || 0);

  const activeDays = Array.isArray(cfg.active_days) ? cfg.active_days : [1, 2, 3, 4, 5];
  if (!activeDays.includes(dayNum)) return false;

  const [startH, startM] = String(cfg.start_time || '09:00').split(':').map(Number);
  const [endH, endM] = String(cfg.end_time || '18:00').split(':').map(Number);
  const currentMins = hour * 60 + minute;
  const startMins = startH * 60 + startM;
  const endMins = endH * 60 + endM;

  return currentMins >= startMins && currentMins <= endMins;
}

function matchesRule(rule, text) {
  const normalizedText = String(text || '').trim().toLowerCase();
  if (!normalizedText) return false;

  let keywords = [];
  try {
    keywords = JSON.parse(rule.keywords || '[]');
  } catch {
    keywords = [];
  }

  return keywords.some((kw) => {
    const k = String(kw || '').trim().toLowerCase();
    if (!k) return false;
    if (rule.match_mode === 'exact') return normalizedText === k;
    if (rule.match_mode === 'starts_with') return normalizedText.startsWith(k);
    return normalizedText.includes(k);
  });
}

/**
 * Processes an incoming direct WhatsApp message safely:
 * 1) Records inbound message history
 * 2) Processes STOP/UNSUBSCRIBE or START/SUBSCRIBE keywords immediately
 * 3) Only replies automatically if contact is explicitly opted-in & not blacklisted
 * 4) Applies welcome, business-hours, and keyword auto-reply rules with cooldowns
 */
function handleInboundMessage(inbound) {
  const phone = normalizePhone(inbound.from);
  if (!phone) return;

  const db = getDb();
  const body = String(inbound.body || '').trim();
  const contact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);

  db.prepare(
    `INSERT INTO message_history (
      direction, contact_id, phone, contact_name, message_type, body, status, whatsapp_message_id
    ) VALUES ('inbound', ?, ?, ?, 'inbound', ?, 'received', ?)`
  ).run(contact?.id || null, phone, contact?.name || '', body, inbound.id || '');

  emitStatsUpdate();

  // 1. Handle opt-out / opt-in compliance keywords first
  const optResult = safetyService.handleInboundOptKeywords(phone, body);
  if (optResult.action === 'opted_out') {
    return;
  }

  // Re-fetch contact after possible opt-in
  let updatedContact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
  const inboundPolicy = getSetting('automation_inbound_policy');

  // If admin enabled inbound customer inquiry auto-reply, register unknown senders as 'pending'
  // (eligible ONLY for inbound support auto-replies, NOT for outbound marketing campaigns)
  if (!updatedContact && inboundPolicy?.reply_to_unregistered_inbound) {
    db.prepare(
      `INSERT OR IGNORE INTO contacts (name, phone, opt_in_status, opt_in_source)
       VALUES (?, ?, 'pending', 'inbound_inquiry')`
    ).run(`Customer ${phone.slice(-4)}`, phone);
    updatedContact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
  }

  const consent = safetyService.checkContactConsent(updatedContact || phone, {
    allowInboundInquiry: true
  });
  if (!consent.allowed) {
    logActivity('info', 'automation', `Skipped auto-reply for ${phone}: ${consent.reason}`);
    return;
  }

  const safetyState = safetyService.getSafetyState();
  if (safetyState.is_halted) {
    return;
  }

  // 2. Welcome message (first time only for opted-in contact)
  const welcomeCfg = getSetting('automation_welcome');
  if (welcomeCfg?.enabled && !updatedContact.welcomed_at && welcomeCfg.message) {
    const res = queueService.enqueueMessage({
      contactId: updatedContact.id,
      phone: updatedContact.phone,
      messageType: 'welcome',
      body: welcomeCfg.message
    });
    if (res.queued) {
      db.prepare(`UPDATE contacts SET welcomed_at = datetime('now') WHERE id = ?`).run(updatedContact.id);
      logActivity('info', 'automation', `Queued welcome message for ${updatedContact.phone}`);
    }
  }

  // 3. Business-hours check
  const bhCfg = getSetting('automation_business_hours');
  if (bhCfg?.enabled && !isWithinBusinessHours(bhCfg)) {
    const cooldownMins = Math.max(Number(bhCfg.cooldown_minutes) || 120, 15);
    const lastAfterHours = updatedContact.last_after_hours_reply_at
      ? Date.parse(updatedContact.last_after_hours_reply_at.replace(' ', 'T') + 'Z')
      : 0;
    const elapsedMins = (Date.now() - lastAfterHours) / 60000;

    if (!lastAfterHours || elapsedMins >= cooldownMins) {
      const res = queueService.enqueueMessage({
        contactId: updatedContact.id,
        phone: updatedContact.phone,
        messageType: 'after_hours',
        body: bhCfg.after_hours_message,
        skipDuplicateCheck: true
      });
      if (res.queued) {
        db.prepare(`UPDATE contacts SET last_after_hours_reply_at = datetime('now') WHERE id = ?`).run(
          updatedContact.id
        );
        logActivity('info', 'automation', `Queued business-hours auto-reply for ${updatedContact.phone}`);
      }
    }
    return;
  }

  if (config.geminiApiKey) {
    return aiChatService
      .generateReply({ ownerKey: `whatsapp:${phone}`, message: body })
      .then(({ reply }) => {
        const result = queueService.enqueueMessage({
          contactId: updatedContact.id,
          phone: updatedContact.phone,
          messageType: 'auto_reply',
          body: reply,
          skipDuplicateCheck: true
        });
        if (result.queued) {
          logActivity('info', 'automation', 'Queued AI customer service reply');
        }
        return result;
      })
      .catch(() => {
        logActivity('error', 'ai', 'AI reply failed; existing keyword automation will be used');
        return enqueueMatchingAutomationReply(db, updatedContact, body);
      });
  }

  return enqueueMatchingAutomationReply(db, updatedContact, body);
}

function enqueueMatchingAutomationReply(db, updatedContact, body) {
  // Keyword / inquiry / support automation rules
  const rules = db
    .prepare(
      `SELECT r.*, t.media_type, t.media_path, t.media_filename
       FROM automation_rules r
       LEFT JOIN templates t ON t.id = r.template_id
       WHERE r.is_active = 1
       ORDER BY r.id ASC`
    )
    .all();

  for (const rule of rules) {
    if (!matchesRule(rule, body)) continue;

    // Check per-rule cooldown for this phone
    const cooldownRow = db
      .prepare('SELECT last_triggered_at FROM automation_cooldowns WHERE rule_id = ? AND contact_phone = ?')
      .get(rule.id, updatedContact.phone);

    if (cooldownRow) {
      const lastMs = Date.parse(cooldownRow.last_triggered_at.replace(' ', 'T') + 'Z');
      const minsSince = (Date.now() - lastMs) / 60000;
      if (minsSince < (rule.cooldown_minutes || 30)) {
        continue;
      }
    }

    const res = queueService.enqueueMessage({
      contactId: updatedContact.id,
      phone: updatedContact.phone,
      messageType: 'auto_reply',
      body: rule.response_template,
      mediaType: rule.media_type || 'none',
      mediaPath: rule.media_path || '',
      mediaFilename: rule.media_filename || '',
      skipDuplicateCheck: true
    });

    if (res.queued) {
      db.prepare(
        `INSERT INTO automation_cooldowns (rule_id, contact_phone, last_triggered_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(rule_id, contact_phone) DO UPDATE SET last_triggered_at = datetime('now')`
      ).run(rule.id, updatedContact.phone);

      db.prepare('UPDATE automation_rules SET hit_count = hit_count + 1 WHERE id = ?').run(rule.id);
      logActivity('info', 'automation', `Triggered rule "${rule.name}" for ${updatedContact.phone}`);
    }
    break; // One auto-reply per inbound message to avoid spam
  }
}

/**
 * Triggers a transactional automation notification (Order Confirmation, Appointment Reminder, Support Update)
 * strictly for explicitly opted-in contacts.
 */
function triggerTransactionalMessage({
  contactId = null,
  phone,
  type,
  templateId = null,
  customBody = '',
  variables = {},
  scheduledAt = null
}) {
  const db = getDb();
  let body = customBody;
  let mediaType = 'none';
  let mediaPath = '';
  let mediaFilename = '';

  if (templateId) {
    const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId);
    if (!tpl) throw new Error('Template not found');
    body = tpl.content;
    mediaType = tpl.media_type;
    mediaPath = tpl.media_path;
    mediaFilename = tpl.media_filename;
  } else if (!body) {
    const categoryMap = {
      order_confirmation: 'order_confirmation',
      appointment_reminder: 'appointment_reminder',
      support: 'support'
    };
    const tpl = db
      .prepare('SELECT * FROM templates WHERE category = ? ORDER BY id ASC LIMIT 1')
      .get(categoryMap[type] || 'general');
    if (tpl) {
      body = tpl.content;
      mediaType = tpl.media_type;
      mediaPath = tpl.media_path;
      mediaFilename = tpl.media_filename;
    }
  }

  if (!body) {
    throw new Error('Message body or template is required');
  }

  return queueService.enqueueMessage({
    contactId,
    phone,
    messageType: type,
    body,
    mediaType,
    mediaPath,
    mediaFilename,
    scheduledAt,
    extraVars: variables
  });
}

module.exports = {
  isWithinBusinessHours,
  handleInboundMessage,
  triggerTransactionalMessage
};
