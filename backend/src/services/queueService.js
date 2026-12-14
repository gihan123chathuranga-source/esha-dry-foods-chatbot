const { getDb, runTransaction } = require('../db/database');
const { renderTemplate, normalizePhone } = require('../utils/phone');
const safetyService = require('./safetyService');
const { logActivity, emitStatsUpdate, getSocketIo } = require('./activityService');

function notifyQueueUpdated() {
  const io = getSocketIo();
  if (io) {
    io.emit('queue:refresh');
  }
  emitStatsUpdate();
}

/**
 * Enqueues a single message after verifying explicit opt-in consent and duplicate prevention.
 */
function enqueueMessage({
  campaignId = null,
  contactId = null,
  phone,
  recipientName = '',
  messageType = 'manual',
  body,
  mediaType = 'none',
  mediaPath = '',
  mediaFilename = '',
  scheduledAt = null,
  extraVars = {},
  skipDuplicateCheck = false
}) {
  const db = getDb();
  const normalizedPhone = normalizePhone(phone);
  const isInboundReply = ['welcome', 'after_hours', 'auto_reply'].includes(messageType);
  const consent = safetyService.checkContactConsent(contactId || normalizedPhone, {
    allowInboundInquiry: isInboundReply
  });

  if (!consent.allowed) {
    return { queued: false, skipped: true, reason: consent.reason };
  }

  const contact = consent.contact;
  const renderedBody = renderTemplate(body, contact, extraVars);
  const dedupeKey = safetyService.buildDedupeKey({
    campaignId,
    phone: contact.phone,
    body: renderedBody,
    messageType
  });

  if (!skipDuplicateCheck && safetyService.isDuplicateRecentMessage(dedupeKey, campaignId)) {
    return { queued: false, skipped: true, reason: 'Duplicate message prevented by safety engine' };
  }

  const sched = scheduledAt || new Date().toISOString().replace('T', ' ').slice(0, 19);

  const res = db
    .prepare(
      `INSERT INTO message_queue (
        campaign_id, contact_id, recipient_phone, recipient_name, message_type,
        body, media_type, media_path, media_filename, dedupe_key, status, scheduled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      campaignId,
      contact.id,
      contact.phone,
      recipientName || contact.name,
      messageType,
      renderedBody,
      mediaType || 'none',
      mediaPath || '',
      mediaFilename || '',
      dedupeKey,
      sched
    );

  const item = db.prepare('SELECT * FROM message_queue WHERE id = ?').get(res.lastInsertRowid);
  notifyQueueUpdated();
  return { queued: true, skipped: false, item };
}

/**
 * Enqueues a campaign safely within max campaign size, single-active-campaign lock,
 * explicit opt-in verification, and duplicate prevention.
 */
function enqueueCampaign(campaignId) {
  const db = getDb();
  const limits = safetyService.getSafetyLimits();
  const safetyState = safetyService.getSafetyState();

  if (safetyState.is_halted) {
    throw new Error('Cannot start campaign while safety system is halted. Administrator review required.');
  }

  // Enforce single active campaign at a time
  const activeCampaign = db
    .prepare(`SELECT id, name FROM campaigns WHERE status = 'running' AND id != ? LIMIT 1`)
    .get(campaignId);
  if (activeCampaign) {
    const err = new Error(
      `Another campaign ("${activeCampaign.name}") is already running. Concurrent campaigns are disabled for account safety.`
    );
    err.statusCode = 409;
    throw err;
  }

  const campaign = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
  if (!campaign) {
    const err = new Error('Campaign not found');
    err.statusCode = 404;
    throw err;
  }

  let targetIds = [];
  try {
    targetIds = JSON.parse(campaign.target_ids || '[]');
  } catch {
    targetIds = [];
  }

  let contacts = [];
  if (campaign.target_type === 'group') {
    if (targetIds.length === 0) {
      throw new Error('Select at least one group for this campaign');
    }
    const placeholders = targetIds.map(() => '?').join(',');
    contacts = db
      .prepare(
        `SELECT DISTINCT c.* FROM contacts c
         INNER JOIN group_members gm ON gm.contact_id = c.id
         WHERE gm.group_id IN (${placeholders})`
      )
      .all(...targetIds);
  } else {
    if (targetIds.length === 0) {
      throw new Error('Select at least one contact for this campaign');
    }
    const placeholders = targetIds.map(() => '?').join(',');
    contacts = db
      .prepare(`SELECT * FROM contacts WHERE id IN (${placeholders})`)
      .all(...targetIds);
  }

  // Deduplicate contacts by phone
  const uniqueMap = new Map();
  for (const c of contacts) {
    if (!uniqueMap.has(c.phone)) {
      uniqueMap.set(c.phone, c);
    }
  }
  const uniqueContacts = Array.from(uniqueMap.values());

  if (uniqueContacts.length > limits.max_campaign_size) {
    const err = new Error(
      `Campaign has ${uniqueContacts.length} recipients, exceeding the safety maximum of ${limits.max_campaign_size} recipients per campaign.`
    );
    err.statusCode = 400;
    throw err;
  }

  let queuedCount = 0;
  let skippedCount = 0;
  const skippedReasons = [];

  runTransaction(() => {
    const sched = campaign.scheduled_at || new Date().toISOString().replace('T', ' ').slice(0, 19);

    for (const contact of uniqueContacts) {
      const result = enqueueMessage({
        campaignId: campaign.id,
        contactId: contact.id,
        phone: contact.phone,
        recipientName: contact.name,
        messageType: 'campaign',
        body: campaign.message_body,
        mediaType: campaign.media_type,
        mediaPath: campaign.media_path,
        mediaFilename: campaign.media_filename,
        scheduledAt: sched
      });
      if (result.queued) {
        queuedCount += 1;
      } else {
        skippedCount += 1;
        skippedReasons.push({ phone: contact.phone, reason: result.reason });
      }
    }

    if (queuedCount === 0) {
      db.prepare(
        `UPDATE campaigns
         SET status = 'cancelled',
             total_recipients = ?,
             skipped_count = ?,
             completed_at = datetime('now')
         WHERE id = ?`
      ).run(uniqueContacts.length, skippedCount, campaign.id);
    } else {
      const nextStatus = campaign.scheduled_at && Date.parse(campaign.scheduled_at) > Date.now()
        ? 'scheduled'
        : 'running';

      db.prepare(
        `UPDATE campaigns
         SET status = ?,
             total_recipients = ?,
             skipped_count = ?,
             started_at = CASE WHEN ? = 'running' THEN datetime('now') ELSE started_at END
         WHERE id = ?`
      ).run(nextStatus, uniqueContacts.length, skippedCount, nextStatus, campaign.id);
    }
  });

  logActivity('info', 'campaign', `Campaign "${campaign.name}" processed: ${queuedCount} queued, ${skippedCount} skipped`, {
    campaignId: campaign.id,
    queuedCount,
    skippedCount
  });

  notifyQueueUpdated();
  return {
    campaignId: campaign.id,
    totalRecipients: uniqueContacts.length,
    queuedCount,
    skippedCount,
    skippedReasons: skippedReasons.slice(0, 20)
  };
}

function pauseAllQueue() {
  const db = getDb();
  db.prepare(`UPDATE safety_state SET queue_paused = 1 WHERE id = 1`).run();
  db.prepare(
    `UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE status = 'pending'`
  ).run();
  db.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'running'`).run();
  logActivity('warn', 'queue', 'Message queue paused by administrator');
  notifyQueueUpdated();
}

function resumeAllQueue() {
  const db = getDb();
  const state = safetyService.getSafetyState();
  if (state.is_halted) {
    const err = new Error('Cannot resume queue while safety halt is active. Resolve safety incident first.');
    err.statusCode = 409;
    throw err;
  }
  db.prepare(`UPDATE safety_state SET queue_paused = 0 WHERE id = 1`).run();
  db.prepare(
    `UPDATE message_queue SET status = 'pending', updated_at = datetime('now') WHERE status = 'paused'`
  ).run();
  db.prepare(`UPDATE campaigns SET status = 'running' WHERE status = 'paused'`).run();
  logActivity('info', 'queue', 'Message queue resumed by administrator');
  notifyQueueUpdated();
}

function pauseQueueItem(id) {
  const db = getDb();
  db.prepare(
    `UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE id = ? AND status = 'pending'`
  ).run(id);
  notifyQueueUpdated();
}

function resumeQueueItem(id) {
  const db = getDb();
  const state = safetyService.getSafetyState();
  if (state.is_halted) {
    throw new Error('Cannot resume item while safety halt is active.');
  }
  db.prepare(
    `UPDATE message_queue SET status = 'pending', updated_at = datetime('now') WHERE id = ? AND status = 'paused'`
  ).run(id);
  notifyQueueUpdated();
}

function cancelQueueItem(id) {
  const db = getDb();
  db.prepare(
    `UPDATE message_queue SET status = 'cancelled', updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'paused')`
  ).run(id);
  notifyQueueUpdated();
}

function retryQueueItem(id) {
  const db = getDb();
  const state = safetyService.getSafetyState();
  if (state.is_halted) {
    throw new Error('Cannot retry while safety halt is active.');
  }
  const item = db.prepare('SELECT * FROM message_queue WHERE id = ?').get(id);
  if (!item) throw new Error('Queue item not found');
  const consent = safetyService.checkContactConsent(item.contact_id || item.recipient_phone);
  if (!consent.allowed) {
    throw new Error(`Cannot retry: ${consent.reason}`);
  }
  db.prepare(
    `UPDATE message_queue
     SET status = 'pending', error_message = '', scheduled_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND status = 'failed'`
  ).run(id);
  notifyQueueUpdated();
}

function syncCampaignCompletion(campaignId) {
  if (!campaignId) return;
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_cnt,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped_cnt,
        SUM(CASE WHEN status IN ('pending', 'processing', 'paused') THEN 1 ELSE 0 END) AS open_cnt
       FROM message_queue WHERE campaign_id = ?`
    )
    .get(campaignId);

  if (!counts) return;

  db.prepare(
    `UPDATE campaigns
     SET sent_count = ?, failed_count = ?
     WHERE id = ?`
  ).run(counts.sent_cnt || 0, counts.failed_cnt || 0, campaignId);

  if ((counts.open_cnt || 0) === 0) {
    db.prepare(
      `UPDATE campaigns
       SET status = CASE WHEN status IN ('running', 'scheduled') THEN 'completed' ELSE status END,
           completed_at = COALESCE(completed_at, datetime('now'))
       WHERE id = ?`
    ).run(campaignId);
  }
}

module.exports = {
  enqueueMessage,
  enqueueCampaign,
  pauseAllQueue,
  resumeAllQueue,
  pauseQueueItem,
  resumeQueueItem,
  cancelQueueItem,
  retryQueueItem,
  syncCampaignCompletion,
  notifyQueueUpdated
};
