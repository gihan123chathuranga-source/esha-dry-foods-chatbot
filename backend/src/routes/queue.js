const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db/postgres');
const { requireAuth } = require('../middleware/auth');
const { mediaUpload, inferMediaType } = require('../middleware/upload');
const queueService = require('../services/queueService');
const safetyService = require('../services/safetyService');
const { storeUploadedFile } = require('../services/objectStorageService');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const db = getDb();
  const { status = 'all', limit = '100' } = req.query;
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 300);

  const items =
    status !== 'all'
      ? await db
          .prepare('SELECT * FROM message_queue WHERE status = ? ORDER BY id DESC LIMIT ?')
          .all(status, safeLimit)
      : await db.prepare('SELECT * FROM message_queue ORDER BY id DESC LIMIT ?').all(safeLimit);

  const counts = await db
    .prepare(
      `SELECT
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
        SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused,
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
       FROM message_queue`
    )
    .get();

  res.json({
    items,
    counts,
    safetyState: await safetyService.getSafetyState()
  });
});

router.get('/history', async (req, res) => {
  const db = getDb();
  const { search = '', direction = 'all', status = 'all', limit = '150' } = req.query;
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push('(phone ILIKE ? OR contact_name ILIKE ? OR body ILIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (direction === 'inbound' || direction === 'outbound') {
    conditions.push('direction = ?');
    params.push(direction);
  }
  if (status !== 'all') {
    conditions.push('status = ?');
    params.push(status);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 150, 1), 500);

  const history = await db
    .prepare(`SELECT * FROM message_history ${where} ORDER BY id DESC LIMIT ?`)
    .all(...params, safeLimit);

  res.json({ history });
});

router.post('/send-single', mediaUpload.single('media'), async (req, res) => {
  const schema = z.object({
    contactId: z.coerce.number().int().positive(),
    body: z.string().trim().min(1).max(4000),
    scheduledAt: z.string().optional().nullable(),
    templateId: z.coerce.number().int().positive().optional().nullable()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Contact and message body are required' });
  }

  const state = await safetyService.getSafetyState();
  if (state.is_halted) {
    return res.status(409).json({ error: 'Sending is halted pending administrator safety review.' });
  }

  const db = getDb();
  let mediaType = 'none';
  let mediaPath = '';
  let mediaFilename = '';

  if (req.file) {
    mediaType = inferMediaType(req.file.mimetype);
    mediaPath = await storeUploadedFile(req.file);
    mediaFilename = req.file.originalname;
  } else if (parsed.data.templateId) {
    const tpl = await db.prepare('SELECT * FROM templates WHERE id = ?').get(parsed.data.templateId);
    if (tpl && tpl.media_type !== 'none') {
      mediaType = tpl.media_type;
      mediaPath = tpl.media_path;
      mediaFilename = tpl.media_filename;
    }
  }

  const sched = parsed.data.scheduledAt
    ? new Date(parsed.data.scheduledAt).toISOString().replace('T', ' ').slice(0, 19)
    : null;

  const result = await queueService.enqueueMessage({
    contactId: parsed.data.contactId,
    messageType: 'manual',
    body: parsed.data.body,
    mediaType,
    mediaPath,
    mediaFilename,
    scheduledAt: sched
  });

  if (!result.queued) {
    return res.status(400).json({ error: result.reason });
  }

  res.status(201).json({ item: result.item });
});

router.post('/pause-all', async (_req, res) => {
  await queueService.pauseAllQueue();
  res.json({ ok: true });
});

router.post('/resume-all', async (_req, res) => {
  try {
    await queueService.resumeAllQueue();
    res.json({ ok: true });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.post('/:id/pause', async (req, res) => {
  await queueService.pauseQueueItem(Number(req.params.id));
  res.json({ ok: true });
});

router.post('/:id/resume', async (req, res) => {
  try {
    await queueService.resumeQueueItem(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/:id/cancel', async (req, res) => {
  await queueService.cancelQueueItem(Number(req.params.id));
  res.json({ ok: true });
});

router.post('/:id/retry', async (req, res) => {
  try {
    await queueService.retryQueueItem(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
