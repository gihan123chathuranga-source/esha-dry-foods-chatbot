const express = require('express');
const { z } = require('zod');
const { getDb } = require('../db/postgres');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const safetyService = require('../services/safetyService');
const backupService = require('../services/backupService');
const { getRecentActivities } = require('../services/activityService');
const { getWhatsAppProvider } = require('../whatsapp');

const router = express.Router();
router.use(requireAuth);

router.get('/dashboard-stats', async (_req, res) => {
  const db = getDb();

  const contactStats = await db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN opt_in_status = 'opted_in' AND blacklisted = 0 THEN 1 ELSE 0 END) AS opted_in,
        SUM(CASE WHEN opt_in_status = 'opted_out' OR blacklisted = 1 THEN 1 ELSE 0 END) AS opted_out,
        SUM(CASE WHEN opt_in_status = 'pending' AND blacklisted = 0 THEN 1 ELSE 0 END) AS pending
       FROM contacts`
    )
    .get();

  const messageStats = await db
    .prepare(
      `SELECT
        SUM(CASE WHEN direction = 'outbound' AND status = 'sent' THEN 1 ELSE 0 END) AS total_sent,
        SUM(CASE WHEN direction = 'outbound' AND status = 'failed' THEN 1 ELSE 0 END) AS total_failed,
        SUM(CASE WHEN direction = 'inbound' THEN 1 ELSE 0 END) AS total_inbound
       FROM message_history`
    )
    .get();

  const queueStats = await db
    .prepare(
      `SELECT
        SUM(CASE WHEN status IN ('pending', 'processing', 'paused') THEN 1 ELSE 0 END) AS pending_queue
       FROM message_queue`
    )
    .get();

  res.json({
    contacts: contactStats,
    messages: messageStats,
    pendingQueue: queueStats.pending_queue || 0,
    quota: await safetyService.getQuotaUsage(),
    safety: await safetyService.getSafetyState(),
    whatsapp: getWhatsAppProvider().getStatus()
  });
});

router.get('/overview', async (_req, res) => {
  res.json(await safetyService.getSafetyOverview());
});

router.put('/limits', requireAdmin, async (req, res) => {
  const schema = z.object({
    daily_limit: z.coerce.number().int().optional(),
    hourly_limit: z.coerce.number().int().optional(),
    min_interval_seconds: z.coerce.number().int().optional(),
    max_campaign_size: z.coerce.number().int().optional(),
    consecutive_failure_threshold: z.coerce.number().int().optional(),
    dedupe_window_minutes: z.coerce.number().int().optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid safety limit values' });
  }

  const updated = await safetyService.updateSafetyLimits(parsed.data);
  res.json({ limits: updated, bounds: safetyService.SAFETY_BOUNDS });
});

router.post('/resolve', requireAdmin, async (req, res) => {
  const schema = z.object({
    resolutionNotes: z.string().trim().min(5, 'Provide at least 5 characters explaining review outcome'),
    resumeQueue: z.boolean().optional().default(false)
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review payload' });
  }

  try {
    const state = await safetyService.resolveSafetyHalt(
      req.user.id,
      parsed.data.resolutionNotes,
      parsed.data.resumeQueue
    );
    res.json({ state });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/activities', async (req, res) => {
  const { limit = '60', level = '' } = req.query;
  res.json({
    activities: await getRecentActivities(limit, level || null)
  });
});

router.get('/backups', requireAdmin, async (_req, res) => {
  res.json({ backups: await backupService.listBackups() });
});

router.post('/backups', requireAdmin, async (_req, res) => {
  try {
    const backup = await backupService.createBackup('manual');
    res.status(201).json({ backup, backups: await backupService.listBackups() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/backups/:filename', requireAdmin, async (req, res) => {
  const backup = await backupService.getBackupDownload(req.params.filename);
  if (!backup) return res.status(404).json({ error: 'Backup not found' });
  res.redirect(302, backup.url);
});

module.exports = router;
