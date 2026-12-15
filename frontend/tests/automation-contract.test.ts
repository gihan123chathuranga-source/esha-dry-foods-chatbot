import assert from 'node:assert/strict';
import test from 'node:test';
import { automationRuleSchema } from '../src/lib/automation-contract.ts';

test('automation rules trim content and apply compatible defaults', () => {
  const parsed = automationRuleSchema.parse({
    name: '  Order help  ',
    keywords: ['  order status  '],
    response_template: '  Hi {{name}}  '
  });

  assert.equal(parsed.name, 'Order help');
  assert.deepEqual(parsed.keywords, ['order status']);
  assert.equal(parsed.trigger_type, 'keyword');
  assert.equal(parsed.match_mode, 'contains');
  assert.equal(parsed.cooldown_minutes, 30);
  assert.equal(parsed.is_active, true);
});

test('automation rules reject missing keywords and oversized response templates', () => {
  const base = {
    name: 'Support',
    keywords: ['help'],
    response_template: 'Reply'
  };
  assert.equal(automationRuleSchema.safeParse({ ...base, keywords: [] }).success, false);
  assert.equal(
    automationRuleSchema.safeParse({ ...base, response_template: 'x'.repeat(3001) }).success,
    false
  );
});
