import assert from 'node:assert/strict';
import test from 'node:test';
import { assertQrOnlyProvider, getWhatsAppWebStatus } from '../src/lib/whatsapp-web.ts';
import { GET, POST } from '../src/app/api/webhooks/whatsapp/route.ts';

test('QR-only runtime rejects Meta Cloud API provider selection', () => {
  assert.throws(() => assertQrOnlyProvider('cloud_api'), /QR-only/);
  assert.doesNotThrow(() => assertQrOnlyProvider('web_js'));
});

test('Web.js status fails closed until its persistent adapter is configured', () => {
  const status = getWhatsAppWebStatus();
  assert.equal(status.provider, 'web_js');
  assert.equal(status.status, 'service_unavailable');
  assert.equal(status.qrDataUrl, null);
  assert.match(status.lastError, /sending and receiving are disabled/);
});

test('Meta webhook endpoints reject challenge and event requests', async () => {
  const challenge = GET();
  const event = POST();
  assert.equal(challenge.status, 410);
  assert.equal(event.status, 410);
  assert.equal((await event.json()).error, 'Meta Cloud API webhooks are disabled; the QR-only Web.js adapter is not configured.');
});
