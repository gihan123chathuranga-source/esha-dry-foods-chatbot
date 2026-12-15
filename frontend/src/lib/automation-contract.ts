import { z } from 'zod';

export const automationRuleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  trigger_type: z.enum(['keyword', 'order_inquiry', 'support', 'appointment']).default('keyword'),
  keywords: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  match_mode: z.enum(['contains', 'exact', 'starts_with']).default('contains'),
  response_template: z.string().trim().min(1).max(3000),
  template_id: z.number().int().positive().nullable().optional(),
  cooldown_minutes: z.coerce.number().int().min(1).max(1440).default(30),
  is_active: z.boolean().default(true)
}).strict();

export function serializeAutomationRule(rule: {
  id: number;
  name: string;
  triggerType: string;
  keywords: unknown;
  matchMode: string;
  responseTemplate: string;
  templateId: number | null;
  cooldownMinutes: number;
  isActive: boolean;
  hitCount: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: rule.id,
    name: rule.name,
    trigger_type: rule.triggerType,
    keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
    match_mode: rule.matchMode,
    response_template: rule.responseTemplate,
    template_id: rule.templateId,
    cooldown_minutes: rule.cooldownMinutes,
    is_active: rule.isActive,
    hit_count: rule.hitCount,
    created_at: rule.createdAt,
    updated_at: rule.updatedAt
  };
}
