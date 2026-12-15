import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getRetryDelayMs,
  isOutsideBusinessHours,
  matchesAutomationKeyword,
  normalizeInboundCommand
} from '../src/lib/worker-contract.ts';

test('inbound consent commands require an exact command message', () => {
  assert.equal(normalizeInboundCommand(' STOP '), 'opt_out');
  assert.equal(normalizeInboundCommand('unsubscribe'), 'opt_out');
  assert.equal(normalizeInboundCommand('opt out'), 'opt_out');
  assert.equal(normalizeInboundCommand('start'), 'opt_in');
  assert.equal(normalizeInboundCommand('please start my order'), null);
});

test('automation keyword modes match normalized input', () => {
  assert.equal(matchesAutomationKeyword('  I NEED HELP  ', 'help', 'contains'), true);
  assert.equal(matchesAutomationKeyword('help please', 'help', 'exact'), false);
  assert.equal(matchesAutomationKeyword('order status', 'order', 'starts_with'), true);
  assert.equal(matchesAutomationKeyword('order status', 'status', 'starts_with'), false);
});

test('business-hour checks honor timezone and active days', () => {
  const settings = {
    timezone: 'UTC',
    start_time: '09:00',
    end_time: '17:00',
    active_days: [1, 2, 3, 4, 5]
  };
  assert.equal(isOutsideBusinessHours(new Date('2026-12-14T10:00:00Z'), settings), false);
  assert.equal(isOutsideBusinessHours(new Date('2026-12-14T08:00:00Z'), settings), true);
  assert.equal(isOutsideBusinessHours(new Date('2026-12-13T10:00:00Z'), settings), true);
  assert.equal(
    isOutsideBusinessHours(new Date('2026-12-14T10:00:00Z'), { ...settings, timezone: 'invalid-zone' }),
    false
  );
});

test('retry delays are exponential and capped', () => {
  assert.equal(getRetryDelayMs(1), 10_000);
  assert.equal(getRetryDelayMs(2), 20_000);
  assert.equal(getRetryDelayMs(10), 5 * 60_000);
});
