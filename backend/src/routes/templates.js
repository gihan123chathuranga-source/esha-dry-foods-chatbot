const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db/postgres');
const { requireAuth } = require('../middleware/auth');
const { mediaUpload, inferMediaType } = require('../middleware/upload');
const { storeUploadedFile } = require('../services/objectStorageService');

const router = express.Router();
router.use(requireAuth);

const templateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  category: z
    .enum(['general', 'welcome', 'order_confirmation', 'appointment_reminder', 'support', 'after_hours'])
    .optional()
    .default('general'),
  content: z.string().trim().min(1).max(4000)
});

router.get('/', async (_req, res) => {
  const templates = await getDb().prepare('SELECT * FROM templates ORDER BY id DESC').all();
  res.json({ templates });
});

router.post('/', mediaUpload.single('media'), async (req, res) => {
  const parsed = templateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid template data', details: parsed.error.flatten() });
  }

  const db = getDb();
  const mediaType = req.file ? inferMediaType(req.file.mimetype) : 'none';
  const mediaPath = req.file ? await storeUploadedFile(req.file) : '';
  const mediaFilename = req.file ? req.file.originalname : '';

  try {
    const info = await db
      .prepare(
        `INSERT INTO templates (name, category, content, media_type, media_path, media_filename)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        parsed.data.name,
        parsed.data.category,
        parsed.data.content,
        mediaType,
        mediaPath,
        mediaFilename
      );
    const template = await db.prepare('SELECT * FROM templates WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ template });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Template name already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', mediaUpload.single('media'), async (req, res) => {
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Template not found' });

  const parsed = templateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid template data' });
  }

  let mediaType = existing.media_type;
  let mediaPath = existing.media_path;
  let mediaFilename = existing.media_filename;

  if (req.body.removeMedia === 'true') {
    mediaType = 'none';
    mediaPath = '';
    mediaFilename = '';
  } else if (req.file) {
    mediaType = inferMediaType(req.file.mimetype);
    mediaPath = await storeUploadedFile(req.file);
    mediaFilename = req.file.originalname;
  }

  await db.prepare(
    `UPDATE templates
     SET name = ?, category = ?, content = ?, media_type = ?, media_path = ?, media_filename = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    parsed.data.name ?? existing.name,
    parsed.data.category ?? existing.category,
    parsed.data.content ?? existing.content,
    mediaType,
    mediaPath,
    mediaFilename,
    existing.id
  );

  const template = await db.prepare('SELECT * FROM templates WHERE id = ?').get(existing.id);
  res.json({ template });
});

router.delete('/:id', async (req, res) => {
  const info = await getDb().prepare('DELETE FROM templates WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Template not found' });
  res.json({ ok: true });
});

module.exports = router;
