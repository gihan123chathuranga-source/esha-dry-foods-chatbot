const { getDb } = require('../db/database');
const safetyService = require('./safetyService');
const queueService = require('./queueService');
const { getWhatsAppProvider } = require('../whatsapp');
const { logActivity, emitStatsUpdate, getSocketIo } = require('./activityService');

class QueueWorker {
  constructor() {
    this.timer = null;
    this.isProcessing = false; // In-process mutex preventing concurrent workers
    this.isRunning = false;
    this.lastQuotaNoticeCode = null;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;

    // Recover any stale 'processing' items left from an unexpected crash
    try {
      const db = getDb();
      const res = db
        .prepare(
          `UPDATE message_queue
           SET status = 'pending', updated_at = datetime('now')
           WHERE status = 'processing'`
        )
        .run();
      if (res.changes > 0) {
        logActivity('warn', 'queue', `Recovered ${res.changes} interrupted queue item(s) back to pending`);
      }
    } catch (err) {
      logActivity('error', 'queue', `Queue recovery error: ${err.message}`);
    }

    // Activate scheduled campaigns whose scheduled_at has arrived
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        logActivity('error', 'queue', `Worker tick error: ${err.message}`);
      });
    }, 2000);

    logActivity('info', 'queue', 'Persistent queue worker started');
  }

  stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logActivity('info', 'queue', 'Persistent queue worker stopped');
  }

  async tick() {
    if (!this.isRunning || this.isProcessing) return;
    this.isProcessing = true;

    try {
      const db = getDb();

      // Promote scheduled campaigns that are due (only if no other campaign is running)
      const dueCampaign = db
        .prepare(
          `SELECT id FROM campaigns
           WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= datetime('now')
           ORDER BY scheduled_at ASC LIMIT 1`
        )
        .get();
      if (dueCampaign) {
        const running = db.prepare(`SELECT id FROM campaigns WHERE status = 'running' LIMIT 1`).get();
        if (!running) {
          db.prepare(
            `UPDATE campaigns SET status = 'running', started_at = COALESCE(started_at, datetime('now')) WHERE id = ?`
          ).run(dueCampaign.id);
        }
      }

      // Fetch next due pending item
      const item = db
        .prepare(
          `SELECT * FROM message_queue
           WHERE status = 'pending'
             AND scheduled_at <= datetime('now')
           ORDER BY scheduled_at ASC, id ASC
           LIMIT 1`
        )
        .get();

      if (!item) {
        this.lastQuotaNoticeCode = null;
        return;
      }

      const provider = getWhatsAppProvider();
      const waStatus = provider.getStatus();
      const gate = safetyService.canSendNow(item, waStatus);

      if (!gate.allowed) {
        if (gate.skipItem) {
          db.prepare(
            `UPDATE message_queue
             SET status = 'skipped', error_message = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(gate.reason, item.id);
          db.prepare(
            `INSERT INTO message_history (
              direction, contact_id, campaign_id, queue_id, phone, contact_name,
              message_type, body, media_type, media_filename, status, error_message
            ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped', ?)`
          ).run(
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
          queueService.syncCampaignCompletion(item.campaign_id);
          queueService.notifyQueueUpdated();
          return;
        }

        // Auto-pause when daily or hourly safety limits are reached
        if (gate.code === 'DAILY_LIMIT_REACHED' || gate.code === 'HOURLY_LIMIT_REACHED') {
          if (this.lastQuotaNoticeCode !== gate.code) {
            this.lastQuotaNoticeCode = gate.code;
            db.prepare(`UPDATE safety_state SET queue_paused = 1 WHERE id = 1`).run();
            db.prepare(
              `UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE status = 'pending'`
            ).run();
            db.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'running'`).run();

            safetyService.createSafetyIncident({
              severity: 'warning',
              code: gate.code,
              message: `${gate.reason}. Queue paused automatically to protect account safety.`,
              haltSystem: false
            });
            queueService.notifyQueueUpdated();
          }
        }
        return;
      }

      this.lastQuotaNoticeCode = null;

      // Claim item atomically
      const claim = db
        .prepare(
          `UPDATE message_queue
           SET status = 'processing', attempts = attempts + 1, updated_at = datetime('now')
           WHERE id = ? AND status = 'pending'`
        )
        .run(item.id);
      if (claim.changes === 0) return;

      try {
        let sendResult;
        if (item.media_type && item.media_type !== 'none' && item.media_path) {
          sendResult = await provider.sendMedia(item.recipient_phone, item.media_path, {
            caption: item.body,
            filename: item.media_filename
          });
        } else {
          sendResult = await provider.sendMessage(item.recipient_phone, item.body);
        }

        db.prepare(
          `UPDATE message_queue
           SET status = 'sent',
               sent_at = datetime('now'),
               whatsapp_message_id = ?,
               error_message = '',
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(sendResult.messageId || '', item.id);

        db.prepare(
          `INSERT INTO message_history (
            direction, contact_id, campaign_id, queue_id, phone, contact_name,
            message_type, body, media_type, media_filename, status, whatsapp_message_id
          ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?)`
        ).run(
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

        safetyService.recordSendSuccess();
        queueService.syncCampaignCompletion(item.campaign_id);
        logActivity('info', 'message', `Sent ${item.message_type} message to ${item.recipient_phone}`, {
          queueId: item.id,
          campaignId: item.campaign_id
        });
      } catch (sendErr) {
        const errMsg = sendErr?.message || 'Unknown delivery error';
        const failureResult = safetyService.recordSendFailure(errMsg);

        // Do not retry invalid numbers or restriction failures
        const shouldRetry =
          !failureResult.halted &&
          !failureResult.isInvalidRecipient &&
          item.attempts + 1 < item.max_attempts;

        if (shouldRetry) {
          db.prepare(
            `UPDATE message_queue
             SET status = 'pending',
                 error_message = ?,
                 scheduled_at = datetime('now', '+60 seconds'),
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(errMsg, item.id);
        } else {
          db.prepare(
            `UPDATE message_queue
             SET status = 'failed',
                 error_message = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(errMsg, item.id);

          db.prepare(
            `INSERT INTO message_history (
              direction, contact_id, campaign_id, queue_id, phone, contact_name,
              message_type, body, media_type, media_filename, status, error_message
            ) VALUES ('outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?)`
          ).run(
            item.contact_id,
            item.campaign_id,
            item.id,
            item.recipient_phone,
            item.recipient_name,
            item.message_type,
            item.body,
            item.media_type,
            item.media_filename,
            errMsg
          );
        }

        queueService.syncCampaignCompletion(item.campaign_id);
        logActivity('error', 'message', `Failed sending to ${item.recipient_phone}: ${errMsg}`, {
          queueId: item.id,
          halted: failureResult.halted
        });
      } finally {
        queueService.notifyQueueUpdated();
        const io = getSocketIo();
        if (io) {
          io.emit('safety:state', safetyService.getSafetyState());
        }
        emitStatsUpdate();
      }
    } finally {
      this.isProcessing = false;
    }
  }
}

module.exports = new QueueWorker();
