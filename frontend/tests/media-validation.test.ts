import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeOriginalName, validateMediaContent } from '../src/lib/media-storage.ts';

test('accepts supported binary signatures and matching MIME types', () => {
  assert.equal(validateMediaContent('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(
    validateMediaContent('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    true
  );
  assert.equal(validateMediaContent('application/pdf', Buffer.from('%PDF-1.7')), true);
  assert.equal(validateMediaContent('image/png', Buffer.from('%PDF-1.7')), false);
});

test('rejects generic ZIP files disguised as Office documents', () => {
  assert.equal(
    validateMediaContent(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      Buffer.from('PK\x03\x04 arbitrary zip contents')
    ),
    false
  );
});

test('accepts UTF-8 text and sanitizes display filenames', () => {
  assert.equal(validateMediaContent('text/plain', Buffer.from('Esha product list\n')), true);
  assert.equal(validateMediaContent('text/plain', Buffer.from([0x45, 0x00, 0x53])), false);
  assert.equal(sanitizeOriginalName('..\\private\nname.txt'), '.._private_name.txt');
});
