const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db/postgres');
const { requireAuth } = require('../middleware/auth');
const { mediaUpload, inferMediaType } = require('../middleware/upload');
const queueService = require('../services/queueService');
const safetyService = require('../services/safetyService');
const { logActivity } = require('../services/activityService');
const { storeUploadedFile } = require('../services/objectStorageService');

const router = express.Router();
router.use(requireAuth);

const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  templateId: z.coerce.number().int().positive().optional().nullable(),
  messageBody: z.string().trim().min(1).max(4000),
  targetType: z.enum(['contacts', 'group']),
  targetIds: z.array(z.coerce.number().int().positive()).min(1),
  scheduledAt: z.string().optional().nullable(),
  startImmediately: z.boolean().optional().default(true)
});

router.get('/', async (_req, res) => {
  const campaigns = (await getDb()
    .prepare('SELECT * FROM campaigns ORDER BY id DESC LIMIT 100')
    .all())
    .map((c) => {
      let targetIds = [];
      try {
        targetIds = JSON.parse(c.target_ids || '[]');
      } catch {
        targetIds = [];
      }
      return { ...c, targetIds };
    });
  res.json({ campaigns });
});

router.post('/', mediaUpload.single('media'), async (req, res) => {
  let bodyData = { ...req.body };
  if (typeof bodyData.targetIds === 'string') {
    try {
      bodyData.targetIds = JSON.parse(bodyData.targetIds);
    } catch {
      bodyData.targetIds = [];
    }
  }
  if (typeof bodyData.startImmediately === 'string') {
    bodyData.startImmediately = bodyData.startImmediately === 'true';
  }

  const parsed = campaignSchema.safeParse(bodyData);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid campaign input', details: parsed.error.flatten() });
  }

  const data = parsed.data;
  const db = getDb();

  let mediaType = 'none';
  let mediaPath = '';
  let mediaFilename = '';

  if (req.file) {
    mediaType = inferMediaType(req.file.mimetype);
    mediaPath = await storeUploadedFile(req.file);
    mediaFilename = req.file.originalname;
  } else if (data.templateId) {
    const tpl = await db.prepare('SELECT * FROM templates WHERE id = ?').get(data.templateId);
    if (tpl && tpl.media_type !== 'none') {
      mediaType = tpl.media_type;
      mediaPath = tpl.media_path;
      mediaFilename = tpl.media_filename;
    }
  }

  const normalizedSchedule = data.scheduledAt
    ? new Date(data.scheduledAt).toISOString().replace('T', ' ').slice(0, 19)
    : null;

  const info = await db
    .prepare(
      `INSERT INTO campaigns (
        name, template_id, message_body, media_type, media_path, media_filename,
        target_type, target_ids, status, scheduled_at, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
    )
    .run(
      data.name,
      data.templateId || null,
      data.messageBody,
      mediaType,
      mediaPath,
      mediaFilename,
      data.targetType,
      JSON.stringify(data.targetIds),
      normalizedSchedule,
      req.user.id
    );

  const campaignId = info.lastInsertRowid;

  if (data.startImmediately) {
    try {
      const enqueueResult = await queueService.enqueueCampaign(campaignId);
      const campaign = await db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
      return res.status(201).json({ campaign, enqueueResult });
    } catch (err) {
      await db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId);
      return res.status(err.statusCode || 400).json({ error: err.message });
    }
  }

  const campaign = await db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
  res.status(201).json({ campaign });
});

router.post('/:id/start', async (req, res) => {
  try {
    const result = await queueService.enqueueCampaign(Number(req.params.id));
    const campaign = await getDb().prepare('SELECT * FROM campaigns WHERE id = ?').get(req.params.id);
    res.json({ campaign, enqueueResult: result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.post('/:id/pause', async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  await db.prepare(`UPDATE campaigns SET status = 'paused' WHERE id = ? AND status IN ('running', 'scheduled')`).run(id);
  await db.prepare(
    `UPDATE message_queue SET status = 'paused', updated_at = datetime('now') WHERE campaign_id = ? AND status = 'pending'`
  ).run(id);
  await logActivity('warn', 'campaign', `Paused campaign #${id}`);
  queueService.notifyQueueUpdated();
  res.json({ ok: true });
});

router.post('/:id/resume', async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const state = await safetyService.getSafetyState();
  if (state.is_halted) {
    return res.status(409).json({ error: 'Cannot resume while safety halt is active. Resolve safety incident first.' });
  }

  const otherRunning = await db
    .prepare(`SELECT id, name FROM campaigns WHERE status = 'running' AND id != ? LIMIT 1`)
    .get(id);
  if (otherRunning) {
    return res.status(409).json({
      error: `Campaign "${otherRunning.name}" is currently running. Only one campaign can run at a time.`
    });
  }

  await db.prepare(`UPDATE campaigns SET status = 'running' WHERE id = ? AND status = 'paused'`).run(id);
  await db.prepare(
    `UPDATE message_queue SET status = 'pending', updated_at = datetime('now') WHERE campaign_id = ? AND status = 'paused'`
  ).run(id);
  await logActivity('info', 'campaign', `Resumed campaign #${id}`);
  queueService.notifyQueueUpdated();
  res.json({ ok: true });
});

router.post('/:id/cancel', async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  await db.prepare(
    `UPDATE campaigns SET status = 'cancelled', completed_at = datetime('now') WHERE id = ? AND status IN ('draft', 'scheduled', 'running', 'paused', 'halted_safety')`
  ).run(id);
  await db.prepare(
    `UPDATE message_queue SET status = 'cancelled', updated_at = datetime('now') WHERE campaign_id = ? AND status IN ('pending', 'paused')`
  ).run(id);
  await logActivity('warn', 'campaign', `Cancelled campaign #${id}`);
  queueService.notifyQueueUpdated();
  res.json({ ok: true });
});

module.exports = router;
