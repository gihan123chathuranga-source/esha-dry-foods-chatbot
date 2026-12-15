const express = require('express');
const { z } = require('zod');
const { parse } = require('csv-parse/sync');
const { getDb, runTransaction, getSetting, setSetting } = require('../db/postgres');
const { requireAuth, requireAuthOrApiKey } = require('../middleware/auth');
const { csvUpload } = require('../middleware/upload');
const automationService = require('../services/automationService');
const { logActivity } = require('../services/activityService');

const router = express.Router();

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  trigger_type: z.enum(['keyword', 'order_inquiry', 'support', 'appointment']).default('keyword'),
  keywords: z.array(z.string().trim().min(1)).min(1),
  match_mode: z.enum(['contains', 'exact', 'starts_with']).default('contains'),
  response_template: z.string().trim().min(1).max(3000),
  template_id: z.number().int().positive().nullable().optional(),
  cooldown_minutes: z.coerce.number().int().min(1).max(1440).default(30),
  is_active: z.boolean().default(true)
});

router.get('/', requireAuth, async (_req, res) => {
  const db = getDb();
  const rules = (await db
    .prepare('SELECT * FROM automation_rules ORDER BY id DESC')
    .all())
    .map((r) => {
      let keywords = [];
      try {
        keywords = JSON.parse(r.keywords || '[]');
      } catch {
        keywords = [];
      }
      return { ...r, keywords, is_active: Boolean(r.is_active) };
    });

  res.json({
    welcome: await getSetting('automation_welcome'),
    businessHours: await getSetting('automation_business_hours'),
    inboundPolicy: await getSetting('automation_inbound_policy'),
    rules
  });
});

router.put('/settings', requireAuth, async (req, res) => {
  const schema = z.object({
    welcome: z
      .object({
        enabled: z.boolean(),
        message: z.string().trim().min(1).max(2000)
      })
      .optional(),
    businessHours: z
      .object({
        enabled: z.boolean(),
        timezone: z.string().trim().min(1).max(60),
        start_time: z.string().regex(/^\d{2}:\d{2}$/),
        end_time: z.string().regex(/^\d{2}:\d{2}$/),
        active_days: z.array(z.number().int().min(0).max(6)),
        cooldown_minutes: z.coerce.number().int().min(15).max(1440),
        after_hours_message: z.string().trim().min(1).max(2000)
      })
      .optional(),
    inboundPolicy: z
      .object({
        reply_to_unregistered_inbound: z.boolean()
      })
      .optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid automation settings', details: parsed.error.flatten() });
  }

  if (parsed.data.welcome) {
    await setSetting('automation_welcome', parsed.data.welcome);
  }
  if (parsed.data.businessHours) {
    await setSetting('automation_business_hours', parsed.data.businessHours);
  }
  if (parsed.data.inboundPolicy) {
    await setSetting('automation_inbound_policy', parsed.data.inboundPolicy);
  }

  await logActivity('info', 'automation', 'Updated welcome / business-hours / inbound-reply settings');
  res.json({
    welcome: await getSetting('automation_welcome'),
    businessHours: await getSetting('automation_business_hours'),
    inboundPolicy: await getSetting('automation_inbound_policy')
  });
});

router.post('/rules', requireAuth, async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid rule payload', details: parsed.error.flatten() });
  }

  const d = parsed.data;
  const db = getDb();
  const info = await db
    .prepare(
      `INSERT INTO automation_rules (
        name, trigger_type, keywords, match_mode, response_template, template_id, cooldown_minutes, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.name,
      d.trigger_type,
      JSON.stringify(d.keywords),
      d.match_mode,
      d.response_template,
      d.template_id || null,
      d.cooldown_minutes,
      d.is_active ? 1 : 0
    );

  const rule = await db.prepare('SELECT * FROM automation_rules WHERE id = ?').get(info.lastInsertRowid);
  rule.keywords = JSON.parse(rule.keywords);
  rule.is_active = Boolean(rule.is_active);
  res.status(201).json({ rule });
});

router.post('/rules/import-csv', requireAuth, csvUpload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'CSV file is required' });
  }

  let records;
  try {
    records = parse(req.file.buffer.toString('utf8'), {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true
    });
  } catch (err) {
    return res.status(400).json({ error: `Failed to parse CSV: ${err.message}` });
  }

  const db = getDb();
  let imported = 0;
  let skippedInvalid = 0;

  await runTransaction(async () => {
    const stmt = db.prepare(
      `INSERT INTO automation_rules (
        name, trigger_type, keywords, match_mode, response_template, cooldown_minutes, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    for (const row of records) {
      const rawName = row.name || row.Name || row.rule_name || '';
      const rawKeywords = row.keywords || row.Keywords || row.keyword || '';
      const rawResponse = row.response_template || row.response || row.reply || row.Reply || '';
      const rawTrigger = (row.trigger_type || 'keyword').trim().toLowerCase();
      const rawMode = (row.match_mode || 'contains').trim().toLowerCase();
      const rawCooldown = row.cooldown_minutes || 30;
      const rawActive = String(row.is_active ?? 'true').trim().toLowerCase();

      const keywords = String(rawKeywords)
        .split(/[;|,]/)
        .map((k) => k.trim())
        .filter(Boolean);

      const parsed = ruleSchema.safeParse({
        name: rawName,
        trigger_type: ['keyword', 'order_inquiry', 'support', 'appointment'].includes(rawTrigger)
          ? rawTrigger
          : 'keyword',
        keywords,
        match_mode: ['contains', 'exact', 'starts_with'].includes(rawMode) ? rawMode : 'contains',
        response_template: rawResponse,
        cooldown_minutes: rawCooldown,
        is_active: !['false', '0', 'no', 'off'].includes(rawActive)
      });

      if (!parsed.success) {
        skippedInvalid += 1;
        continue;
      }

      const d = parsed.data;
      await stmt.run(
        d.name,
        d.trigger_type,
        JSON.stringify(d.keywords),
        d.match_mode,
        d.response_template,
        d.cooldown_minutes,
        d.is_active ? 1 : 0
      );
      imported += 1;
    }
  });

  await logActivity('info', 'automation', `Imported ${imported} automation rule(s) via CSV (${skippedInvalid} invalid skipped)`);
  res.json({ imported, skippedInvalid, totalRows: records.length });
});

router.put('/rules/:id', requireAuth, async (req, res) => {
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM automation_rules WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Automation rule not found' });

  const parsed = ruleSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid rule update' });

  const d = parsed.data;
  await db.prepare(
    `UPDATE automation_rules
     SET name = ?,
         trigger_type = ?,
         keywords = ?,
         match_mode = ?,
         response_template = ?,
         template_id = ?,
         cooldown_minutes = ?,
         is_active = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    d.name ?? existing.name,
    d.trigger_type ?? existing.trigger_type,
    d.keywords ? JSON.stringify(d.keywords) : existing.keywords,
    d.match_mode ?? existing.match_mode,
    d.response_template ?? existing.response_template,
    d.template_id !== undefined ? d.template_id : existing.template_id,
    d.cooldown_minutes ?? existing.cooldown_minutes,
    d.is_active !== undefined ? (d.is_active ? 1 : 0) : existing.is_active,
    existing.id
  );

  const rule = await db.prepare('SELECT * FROM automation_rules WHERE id = ?').get(existing.id);
  rule.keywords = JSON.parse(rule.keywords);
  rule.is_active = Boolean(rule.is_active);
  res.json({ rule });
});

router.delete('/rules/:id', requireAuth, async (req, res) => {
  const info = await getDb().prepare('DELETE FROM automation_rules WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Rule not found' });
  res.json({ ok: true });
});

// Transactional automation triggers (Order Confirmation, Appointment Reminder, Support Reply)
// Can be called from Dashboard OR authenticated webhook with x-api-key
router.post('/trigger/:type', requireAuthOrApiKey, async (req, res) => {
  const allowedTypes = ['order_confirmation', 'appointment_reminder', 'support'];
  const type = req.params.type;
  if (!allowedTypes.includes(type)) {
    return res.status(400).json({ error: 'Unsupported transactional trigger type' });
  }

  const schema = z.object({
    contactId: z.coerce.number().int().positive().optional(),
    phone: z.string().trim().optional(),
    templateId: z.coerce.number().int().positive().optional(),
    customBody: z.string().trim().optional(),
    scheduledAt: z.string().optional().nullable(),
    variables: z.record(z.string(), z.union([z.string(), z.number()])).optional().default({})
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.contactId && !parsed.data.phone)) {
    return res.status(400).json({ error: 'Provide contactId or phone for an opted-in contact' });
  }

  try {
    const sched = parsed.data.scheduledAt
      ? new Date(parsed.data.scheduledAt).toISOString().replace('T', ' ').slice(0, 19)
      : null;

    const result = await automationService.triggerTransactionalMessage({
      contactId: parsed.data.contactId,
      phone: parsed.data.phone,
      type,
      templateId: parsed.data.templateId,
      customBody: parsed.data.customBody,
      variables: parsed.data.variables,
      scheduledAt: sched
    });

    if (!result.queued) {
      return res.status(400).json({ error: result.reason });
    }
    res.status(201).json({ queuedItem: result.item });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
