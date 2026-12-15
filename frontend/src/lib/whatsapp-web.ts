export interface WhatsAppWebStatus {
  provider: 'web_js';
  isUnofficial: true;
  status: 'service_unavailable';
  qrDataUrl: null;
  account: null;
  lastError: string;
  reconnectAttempts: 0;
  compatibilityNotice: string;
}

export function assertQrOnlyProvider(provider = process.env.WHATSAPP_PROVIDER || 'web_js') {
  if (provider !== 'web_js') {
    throw new Error('This deployment is QR-only; non-Web.js WhatsApp providers are disabled.');
  }
}

export function getWhatsAppWebStatus(): WhatsAppWebStatus {
  return {
    provider: 'web_js',
    isUnofficial: true,
    status: 'service_unavailable',
    qrDataUrl: null,
    account: null,
    lastError: 'The QR-only WhatsApp Web.js service is not configured; sending and receiving are disabled.',
    reconnectAttempts: 0,
    compatibilityNotice: 'No WhatsApp client was initialized. Existing session files remain untouched.'
  };
}
