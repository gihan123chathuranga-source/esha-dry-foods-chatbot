export function normalizePhone(value: string) {
  const withoutJid = value.trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
  let digits = withoutJid.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

export function renderTemplate(
  template: string,
  contact: {
    name?: string;
    phone?: string;
    email?: string;
    customFields?: Record<string, unknown> | null;
  },
  variables: Record<string, unknown> = {}
) {
  const values: Record<string, unknown> = {
    name: contact.name || 'Customer',
    phone: contact.phone || '',
    email: contact.email || '',
    ...(contact.customFields || {}),
    ...variables
  };

  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key];
    return value === undefined || value === null ? '' : String(value);
  });
}
