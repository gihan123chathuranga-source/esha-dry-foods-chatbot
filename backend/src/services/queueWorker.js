const { getDb, runTransaction } = require('../db/postgres');
const safetyService = require('./safetyService');
const queueService = require('./queueService');
const automationService = require('./automationService');
const { getWhatsAppProvider } = require('../whatsapp');
const { logActivity, emitStatsUpdate, getSocketIo } = require('./activityService');

class QueueWorker {
  constructor({ providerFactory = getWhatsAppProvider } = {}) {
    this.timer = null;
    this.isProcessing = false;
    this.isRunning = false;
    this.lastQuotaNoticeCode = null;
    this.providerFactory = providerFactory;
  }

  async start() {
    if (this.isRunning) return;
    this.isRunning = true;
    await this.recoverInterruptedWork();
    this.timer = setInterval(() => {
      this.tick().catch((error) => {
        logActivity('error', 'queue', `Worker tick error: ${error.message}`);
      });
    }, 1000);
    await logActivity('info', 'queue', 'Persistent PostgreSQL queue worker started');
  }

  async recoverInterruptedWork() {
    const db = getDb();
    const interrupted = await db
      .prepare(
        `UPDATE message_queue
         SET status = 'failed',
             error_message = 'Delivery outcome unknown after worker restart; manual review required.',
             updated_at = datetime('now')
         WHERE status = 'processing'
         RETURNING id, campaign_id`
      )
      .all();

    const interruptedInbound = await db
      .prepare(
        `UPDATE whatsapp_inbound_events
         SET status = 'failed',
             error_message = 'Inbound handling was interrupted; automatic replay was withheld to prevent duplicate actions.',
             updated_at = datetime('now')
         WHERE status = 'processing'
         RETURNING event_id`
      )
      .all();

    for (const item of interrupted) {
      await queueService.syncCampaignCompletion(item.campaign_id);
    }

    if (interrupted.length) {
      await safetyService.triggerSafetyHalt(
        'UNCERTAIN_DELIVERY_AFTER_WORKER_RESTART',
        'One or more outbound messages had an uncertain delivery outcome after a worker restart. Review the failed items before resuming.',
        `Queue item IDs: ${interrupted.map((item) => item.id).join(', ')}`
      );
    }
    if (interruptedInbound.length) {
      await logActivity(
        'error',
        'webhook',
        `${interruptedInbound.length} inbound event(s) require review after worker interruption`
      );
    }
  }

  async stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.isProcessing) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await logActivity('info', 'queue', 'Persistent queue worker stopped');
  }

  async tick() {
    if (!this.isRunning || this.isProcessing) return;
    this.isProcessing = true;
    try {
      if (await this.processInboundEvent()) return;
      if (await this.processStatusEvent()) return;
      await this.processOutboundMessage();
    } finally {
      this.isProcessing = false;
    }
  }

  async processInboundEvent() {
    const db = getDb();
    const event = await runTransaction(async () => {
      const next = await db
        .prepare(
          `SELECT * FROM whatsapp_inbound_events
           WHERE status = 'pending'
           ORDER BY created_at ASC, event_id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`
        )
        .get();
      if (!next) return null;
      await db
        .prepare(
          `UPDATE whatsapp_inbound_events
           SET status = 'processing', attempts = attempts + 1, updated_at = datetime('now')
           WHERE event_id = ?`
        )
        .run(next.event_id);
      return next;
    });
    if (!event) return false;

    try {
      await automationService.handleInboundMessage({
        id: event.event_id,
        from: event.phone,
        body: event.body,
        alreadyRecorded: true
      });
      await db
        .prepare(
          `UPDATE whatsapp_inbound_events
           SET status = 'processed', error_message = '', updated_at = datetime('now')
           WHERE event_id = ? AND status = 'processing'`
        )
        .run(event.event_id);
    } catch (error) {
      if (error?.code === '23505') {
        await db
          .prepare(
            `UPDATE whatsapp_inbound_events
             SET status = 'processed', error_message = '', updated_at = datetime('now')
             WHERE event_id = ? AND status = 'processing'`
          )
          .run(event.event_id);
        await logActivity('info', 'webhook', `Inbound event ${event.event_id} was already applied`);
        return true;
      }
      await db
        .prepare(
          `UPDATE whatsapp_inbound_events
           SET status = 'failed', error_message = ?, updated_at = datetime('now')
           WHERE event_id = ? AND status = 'processing'`
        )
        .run(String(error.message || 'Inbound processing failed').slice(0, 1000), event.event_id);
      await logActivity('error', 'webhook', `Inbound event ${event.event_id} failed: ${error.message}`);
    }
    return true;
  }

  async processStatusEvent() {
    const db = getDb();
    const event = await runTransaction(async () => {
      const next = await db
        .prepare(
          `SELECT * FROM whatsapp_status_events
           WHERE processed_at IS NULL
           ORDER BY created_at ASC, event_id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`
        )
        .get();
      if (!next) return null;
      const newStatus = next.status === 'failed' ? 'failed' : next.status;
      await db
        .prepare(
          `UPDATE message_history
           SET status = ?, error_message = CASE WHEN ? = '' THEN error_message ELSE ? END
           WHERE direction = 'outbound' AND whatsapp_message_id = ?`
        )
        .run(newStatus, next.error_message || '', next.error_message || '', next.message_id);
      await db
        .prepare('UPDATE whatsapp_status_events SET processed_at = datetime(\'now\') WHERE event_id = ?')
        .run(next.event_id);
      return next;
    });
    return Boolean(event);
  }

  async promoteScheduledCampaign() {
    const db = getDb();
    const due = await db
      .prepare(
        `SELECT id FROM campaigns
         WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= datetime('now')
         ORDER BY scheduled_at ASC LIMIT 1`
      )
      .get();
    if (!due) return;
    const active = await db.prepare(`SELECT id FROM campaigns WHERE status = 'running' LIMIT 1`).get();
    if (!active) {
      await db
        .prepare(
          `UPDATE campaigns SET status = 'running', started_at = COALESCE(started_at, datetime('now')) WHERE id = ?`
        )
        .run(due.id);
    }
  }

  async claimNextMessage() {
    const db = getDb();
    return runTransaction(async () => {
      const item = await db
        .prepare(
          `SELECT * FROM message_queue
           WHERE status = 'pending' AND scheduled_at <= datetime('now')
           ORDER BY scheduled_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1`
        )
        .get();
      if (!item) return null;
      const claimed = await db
        .prepare(
          `UPDATE message_queue
           SET status = 'processing', attempts = attempts + 1, updated_at = datetime('now')
           WHERE id = ? AND status = 'pending'
           RETURNING *`
        )
        .get(item.id);
      return claimed || null;
    });
  }

  async processOutboundMessage() {
    const db = getDb();
    await this.promoteScheduledCampaign();
    const item = await this.claimNextMessage();
    if (!item) {
      this.lastQuotaNoticeCode = null;
      return;
    }

    const provider = this.providerFactory();
    const gate = await safetyService.canSendNow(item, provider.getStatus());
    if (!gate.allowed) {
      await this.releaseOrSkipItem(item, gate);
      return;
    }

    let sendResult;
    try {
      sendResult = item.media_type && item.media_type !== 'none' && item.media_path
        ? await provider.sendMedia(item.recipient_phone, item.media_path, {
            caption: item.body,
            filename: item.media_filename,
            mediaType: item.media_type
          })
        : await provider.sendMessage(item.recipient_phone, item.body);
    } catch (sendError) {
      await this.handleSendFailure(item, sendError);
      this.emitUpdates();
      return;
    }

    try {
      await runTransaction(async () => {
        await db
          .prepare(
            `UPDATE message_queue
             SET status = 'sent', sent_at = datetime('now'), whatsapp_message_id = ?,
                 error_message = '', updated_at = datetime('now')
             WHERE id = ? AND status = 'processing'`
          )
          .run(sendResult.messageId || '', item.id);
        await db
          .prepare(
            `INSERT INTO message_history (
              direction, contact_id, campaign_id, queue_id, phone, contact_name,
              message_type, body, media_type, media_filename, status, whatsapp_message_id
            ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?)`
          )
          .run(
            item.contact_id,
            item.campaign_id,
            item.id,
            item.recipient_phone,
            item.recipient_name,
            item.message_type,
            item.body,
            item.media_type,
            item.media_filename,
            sendResult.messageId || ''
          );
        await safetyService.recordSendSuccess();
        await queueService.syncCampaignCompletion(item.campaign_id);
      });

      await logActivity('info', 'message', `Sent ${item.message_type} message to ${item.recipient_phone}`, {
        queueId: item.id,
        campaignId: item.campaign_id
      });
    } catch (persistenceError) {
      await logActivity(
        'error',
        'message',
        `Provider accepted queue item ${item.id}, but PostgreSQL could not persist the outcome. It will require manual review.`
      );
      await safetyService.triggerSafetyHalt(
        'OUTBOUND_RESULT_PERSISTENCE_FAILURE',
        'An outbound message may have been accepted but its result was not persisted. Review the processing item before resuming.',
        `Queue item ID: ${item.id}; persistence error: ${persistenceError.message}`
      );
      throw persistenceError;
    } finally {
      await this.emitUpdates();
    }
  }

  async handleSendFailure(item, sendError) {
    const errorMessage = String(sendError?.message || 'Unknown delivery error').slice(0, 1000);
    const failure = await safetyService.recordSendFailure(errorMessage);
    const uncertain = sendError?.deliveryOutcome !== 'rejected';
    const shouldRetry =
      !uncertain &&
      !failure.halted &&
      !failure.isInvalidRecipient &&
      item.attempts < item.max_attempts;

    if (shouldRetry) {
      await getDb()
        .prepare(
          `UPDATE message_queue
           SET status = 'pending', error_message = ?,
               scheduled_at = datetime('now', '+60 seconds'), updated_at = datetime('now')
           WHERE id = ? AND status = 'processing'`
        )
        .run(errorMessage, item.id);
    } else {
      await runTransaction(async () => {
        const db = getDb();
        await db
          .prepare(
            `UPDATE message_queue SET status = 'failed', error_message = ?, updated_at = datetime('now')
             WHERE id = ? AND status = 'processing'`
          )
          .run(errorMessage, item.id);
        await db
          .prepare(
            `INSERT INTO message_history (
              direction, contact_id, campaign_id, queue_id, phone, contact_name,
              message_type, body, media_type, media_filename, status, error_message
            ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?)`
          )
          .run(
            item.contact_id,
            item.campaign_id,
            item.id,
            item.recipient_phone,
            item.recipient_name,
            item.message_type,
            item.body,
            item.media_type,
            item.media_filename,
            errorMessage
          );
        await queueService.syncCampaignCompletion(item.campaign_id);
      });
      if (uncertain && !failure.halted) {
        await safetyService.triggerSafetyHalt(
          'UNCERTAIN_CLOUD_API_DELIVERY',
          'The Cloud API delivery outcome is uncertain. Automatic retry was withheld to prevent duplicate messages.',
          `Queue item ID: ${item.id}; error: ${errorMessage}`
        );
      }
    }

    await logActivity('error', 'message', `Failed sending to ${item.recipient_phone}: ${errorMessage}`, {
      queueId: item.id,
      halted: failure.halted || uncertain
    });
  }

  async emitUpdates() {
    queueService.notifyQueueUpdated();
    const io = getSocketIo();
    if (io) io.emit('safety:state', await safetyService.getSafetyState());
    emitStatsUpdate();
  }

  async releaseOrSkipItem(item, gate) {
    const db = getDb();
    if (gate.skipItem) {
      await db
        .prepare(
          `UPDATE message_queue SET status = 'skipped', error_message = ?, updated_at = datetime('now')
           WHERE id = ? AND status = 'processing'`
        )
        .run(gate.reason, item.id);
      await db
        .prepare(
          `INSERT INTO message_history (
            direction, contact_id, campaign_id, queue_id, phone, contact_name,
            message_type, body, media_type, media_filename, status, error_message
          ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped', ?)`
        )
        .run(
          item.contact_id,
          item.campaign_id,
          item.id,
          item.recipient_phone,
          item.recipient_name,
          item.message_type,
          item.body,
          item.media_type,
          item.media_filename,
          gate.reason
        );
    } else if (gate.code === 'DAILY_LIMIT_REACHED' || gate.code === 'HOURLY_LIMIT_REACHED') {
      if (this.lastQuotaNoticeCode !== gate.code) {
        this.lastQuotaNoticeCode = gate.code;
        await db.prepare(`UPDATE safety_state SET queue_paused = 1 WHERE id = 1`).run();
        await db
          .prepare(
            `UPDATE message_queue SET status = 'paused', updated_at = datetime('now')
             WHERE status = 'pending' OR id = ?`
          )
          .run(item.id);
        await db.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'running'`).run();
        await safetyService.createSafetyIncident({
          severity: 'warning',
          code: gate.code,
          message: `${gate.reason}. Queue paused automatically to protect account safety.`,
          haltSystem: false
        });
      } else {
        await db
          .prepare(`UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE id = ?`)
          .run(item.id);
      }
    } else {
      await db
        .prepare(
          `UPDATE message_queue SET status = 'pending', updated_at = datetime('now')
           WHERE id = ? AND status = 'processing'`
        )
        .run(item.id);
    }
    queueService.notifyQueueUpdated();
  }
}

module.exports = new QueueWorker();
module.exports.QueueWorker = QueueWorker;
