const crypto = require('node:crypto');
const { getDb, runTransaction } = require('../db/database');
const { normalizePhone } = require('../utils/phone');

function extractMessageText(message) {
  if (message.type === 'text') return message.text?.body || '';
  if (message.type === 'button') return message.button?.text || message.button?.payload || '';
  if (message.type === 'interactive') {
    const interactive = message.interactive || {};
    return interactive.button_reply?.title || interactive.list_reply?.title || '';
  }
  if (message.type === 'image' || message.type === 'video' || message.type === 'document') {
    return message[message.type]?.caption || '';
  }
  return '';
}

function mediaTypeForMessage(message) {
  return ['image', 'video', 'audio', 'document', 'sticker'].includes(message.type)
    ? message.type
    : 'none';
}

function processWebhookPayload(payload, rawBody) {
  const result = { processed: 0, duplicates: 0, ignored: 0 };
  if (!Buffer.isBuffer(rawBody)) {
    throw new Error('Webhook request body is unavailable');
  }
  if (
    !payload ||
    payload.object !== 'whatsapp_business_account' ||
    !Array.isArray(payload.entry)
  ) {
    return { ...result, ignored: 1 };
  }

  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const messages = [];
  for (const entry of payload.entry) {
    if (!Array.isArray(entry?.changes)) {
      result.ignored += 1;
      continue;
    }
    for (const change of entry.changes) {
      if (change?.field !== 'messages') continue;
      const value = change.value || {};
      const profileNames = new Map(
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
          result.ignored += 1;
          continue;
        }
        messages.push({
          eventId,
          phone,
          type: type.slice(0, 40),
          body: String(extractMessageText(message) || '').slice(0, 4000),
          mediaType: mediaTypeForMessage(message),
          mediaFilename: String(message?.document?.filename || '').slice(0, 255),
          profileName: profileNames.get(phone) || ''
        });
      }

      if (!Array.isArray(value.messages)) result.ignored += 1;
    }
  }

  if (messages.length === 0) return result;

  const db = getDb();
  runTransaction(() => {
    const insertEvent = db.prepare(
      `INSERT OR IGNORE INTO whatsapp_webhook_events (event_id, event_type, payload_hash)
       VALUES (?, ?, ?)`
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

    for (const message of messages) {
      const event = insertEvent.run(message.eventId, message.type, payloadHash);
      if (event.changes === 0) {
        result.duplicates += 1;
        continue;
      }

      if (findPreviousMessage.get(message.eventId)) {
        result.duplicates += 1;
        continue;
      }

      const contact = findContact.get(message.phone);
      insertMessage.run(
        contact?.id || null,
        message.phone,
        contact?.name || message.profileName,
        message.body,
        message.mediaType,
        message.mediaFilename,
        message.eventId
      );
      result.processed += 1;
    }
  });

  return result;
}

module.exports = {
  processWebhookPayload
};
