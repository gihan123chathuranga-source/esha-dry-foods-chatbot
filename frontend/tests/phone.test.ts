import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePhone, renderTemplate } from '../src/lib/phone.ts';

test('normalizes international numbers and WhatsApp JIDs', () => {
  assert.equal(normalizePhone('+1 (555) 123-4567'), '15551234567');
  assert.equal(normalizePhone('0015551234567'), '15551234567');
  assert.equal(normalizePhone('15551234567@c.us'), '15551234567');
});

test('rejects numbers outside the accepted international length', () => {
  assert.equal(normalizePhone('123456'), null);
  assert.equal(normalizePhone('1234567890123456'), null);
});

test('renders custom fields and replaces unknown variables with empty text', () => {
  assert.equal(
    renderTemplate('Hi {{ name }}, order {{order_id}} {{missing}}', {
      name: 'Asha',
      customFields: { order_id: 'ED-42' }
    }),
    'Hi Asha, order ED-42 '
  );
});
