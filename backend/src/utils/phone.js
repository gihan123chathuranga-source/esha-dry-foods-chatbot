/**
 * Normalizes a phone number to digits-only international format (without '+' or '@c.us').
 * Rejects clearly invalid numbers.
 */
function normalizePhone(rawPhone) {
  if (!rawPhone) return null;
  const cleaned = String(rawPhone).trim();
  // Strip WhatsApp JID suffix if present
  const withoutJid = cleaned.replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
  let digits = withoutJid.replace(/[^\d]/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length < 7 || digits.length > 15) {
    return null;
  }
  return digits;
}

function toWhatsAppId(phone) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return `${normalized}@c.us`;
}

/**
 * Replaces {{variable}} placeholders safely using contact fields and extra payload variables.
 */
function renderTemplate(templateText, contact = {}, extraVars = {}) {
  if (!templateText) return '';
  let customFields = {};
  if (contact.custom_fields) {
    if (typeof contact.custom_fields === 'string') {
      try {
        customFields = JSON.parse(contact.custom_fields);
      } catch {
        customFields = {};
      }
    } else if (typeof contact.custom_fields === 'object') {
      customFields = contact.custom_fields;
    }
  }

  const vars = {
    name: contact.name || 'Customer',
    phone: contact.phone || '',
    email: contact.email || '',
    ...customFields,
    ...extraVars
  };

  return String(templateText).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key) => {
    const val = vars[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

module.exports = {
  normalizePhone,
  toWhatsAppId,
  renderTemplate
};
