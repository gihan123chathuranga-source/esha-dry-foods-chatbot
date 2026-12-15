import assert from 'node:assert/strict';
import test from 'node:test';
import { REALTIME_EVENTS } from '../src/lib/realtime.ts';
import { toLegacySafetyIncidentEvent } from '../src/lib/realtime-contract.ts';

test('real-time event contract retains all six legacy event names', () => {
  assert.deepEqual(REALTIME_EVENTS, [
    'whatsapp:status',
    'safety:state',
    'safety:incident',
    'activity:new',
    'queue:refresh',
    'stats:refresh'
  ]);
});

test('safety incident event retains the legacy payload field names and values', () => {
  const createdAt = new Date('2026-12-15T00:00:00.000Z');
  const payload = toLegacySafetyIncidentEvent({
    id: 8,
    severity: 'critical',
    code: 'delivery_failure',
    message: 'Delivery halted',
    details: { queueItemId: 12 },
    resolved: false,
    resolvedById: null,
    resolutionNotes: '',
    createdAt,
    resolvedAt: null
  });
  assert.deepEqual(payload, {
    incident: {
      id: 8,
      severity: 'critical',
      code: 'delivery_failure',
      message: 'Delivery halted',
      details: '{"queueItemId":12}',
      resolved: 0,
      resolved_by: null,
      resolution_notes: '',
      created_at: '2026-12-15T00:00:00.000Z',
      resolved_at: null
    },
    halted: true
  });
});
