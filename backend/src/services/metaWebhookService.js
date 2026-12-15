const crypto = require('node:crypto');
const { getDb, runTransaction } = require('../db/postgres');
const { normalizePhone } = require('../utils/phone');

function extractMessageText(message) {
  if (message.type === 'text') return message.text?.body || '';
  if (message.type === 'button') return message.button?.text || message.button?.payload || '';
  if (message.type === 'interactive') {
    const interactive = message.interactive || {};
    return interactive.button_reply?.title || interactive.list_reply?.title || '';
  }
  if (['image', 'video', 'document'].includes(message.type)) {
    return message[message.type]?.caption || '';
  }
  return '';
}

function mediaTypeForMessage(message) {
  return ['image', 'video', 'audio', 'document', 'sticker'].includes(message.type)
    ? message.type
    : 'none';
}

function collectEvents(payload) {
  const messages = [];
  const statuses = [];
  let ignored = 0;
  if (
    !payload ||
    payload.object !== 'whatsapp_business_account' ||
    !Array.isArray(payload.entry)
  ) {
    return { messages, statuses, ignored: 1 };
  }

  for (const entry of payload.entry) {
    if (!Array.isArray(entry?.changes)) {
      ignored += 1;
      continue;
    }
    for (const change of entry.changes) {
      if (change?.field !== 'messages') continue;
      const value = change.value || {};
      const names = new Map(
        (Array.isArray(value.contacts) ? value.contacts : [])
          .map((contact) => [
            normalizePhone(contact?.wa_id),
            String(contact?.profile?.name || '').slice(0, 120)
          ])
          .filter(([phone]) => phone)
      );

      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        const eventId = typeof message?.id === 'string' ? message.id.trim() : '';
        const phone = normalizePhone(message?.from);
        const type = typeof message?.type === 'string' ? message.type : '';
        if (!eventId || eventId.length > 255 || !phone || !type) {
          ignored += 1;
          continue;
        }
        messages.push({
          eventId,
          phone,
          type: type.slice(0, 40),
          body: String(extractMessageText(message) || '').slice(0, 4000),
          mediaType: mediaTypeForMessage(message),
          mediaFilename: String(message?.document?.filename || '').slice(0, 255),
          profileName: names.get(phone) || ''
        });
      }

      for (const status of Array.isArray(value.statuses) ? value.statuses : []) {
        const messageId = typeof status?.id === 'string' ? status.id.trim() : '';
        const statusName = typeof status?.status === 'string' ? status.status.trim() : '';
        const timestamp = typeof status?.timestamp === 'string' ? status.timestamp : '';
        if (!messageId || !statusName || !timestamp) {
          ignored += 1;
          continue;
        }
        statuses.push({
          eventId: `status:${messageId}:${statusName}:${timestamp}`,
          messageId,
          status: statusName.slice(0, 40),
          error: String(status?.errors?.[0]?.title || status?.errors?.[0]?.message || '').slice(0, 1000)
        });
      }
    }
  }
  return { messages, statuses, ignored };
}

async function processWebhookPayload(payload, rawBody) {
  if (!Buffer.isBuffer(rawBody)) {
    throw new Error('Webhook request body is unavailable');
  }
  const events = collectEvents(payload);
  const result = { processed: 0, duplicates: 0, ignored: events.ignored };
  if (events.messages.length === 0 && events.statuses.length === 0) return result;

  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  await runTransaction(async () => {
    const db = getDb();
    const insertEvent = db.prepare(
      `INSERT INTO whatsapp_webhook_events (event_id, event_type, payload_hash)
       VALUES (?, ?, ?)
       ON CONFLICT (event_id) DO NOTHING`
    );
    const findPreviousMessage = db.prepare(
      'SELECT id FROM message_history WHERE whatsapp_message_id = ? LIMIT 1'
    );
    const findContact = db.prepare('SELECT id, name FROM contacts WHERE phone = ?');
    const insertMessage = db.prepare(
      `INSERT INTO message_history (
        direction, contact_id, phone, contact_name, message_type, body, media_type,
        media_filename, status, whatsapp_message_id
      ) VALUES ('inbound', ?, ?, ?, 'inbound', ?, ?, ?, 'received', ?)`
    );
    const insertInbound = db.prepare(
      `INSERT INTO whatsapp_inbound_events (
        event_id, phone, body, media_type, media_filename, profile_name, message_history_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertStatus = db.prepare(
      `INSERT INTO whatsapp_status_events (event_id, message_id, status, error_message)
       VALUES (?, ?, ?, ?)`
    );

    for (const message of events.messages) {
      const event = await insertEvent.run(message.eventId, message.type, payloadHash);
      if (event.changes === 0) {
        result.duplicates += 1;
        continue;
      }
      if (await findPreviousMessage.get(message.eventId)) {
        result.duplicates += 1;
        continue;
      }

      const contact = await findContact.get(message.phone);
      const history = await insertMessage.run(
        contact?.id || null,
        message.phone,
        contact?.name || message.profileName,
        message.body,
        message.mediaType,
        message.mediaFilename,
        message.eventId
      );
      await insertInbound.run(
        message.eventId,
        message.phone,
        message.body,
        message.mediaType,
        message.mediaFilename,
        message.profileName,
        history.lastInsertRowid
      );
      result.processed += 1;
    }

    for (const status of events.statuses) {
      const event = await insertEvent.run(status.eventId, `status:${status.status}`, payloadHash);
      if (event.changes === 0) {
        result.duplicates += 1;
        continue;
      }
      await insertStatus.run(status.eventId, status.messageId, status.status, status.error);
      result.processed += 1;
    }
  });

  return result;
}

module.exports = {
  collectEvents,
  processWebhookPayload
};
