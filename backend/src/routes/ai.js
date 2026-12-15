const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');
const aiChatService = require('../services/aiChatService');
const { logActivity } = require('../services/activityService');

const router = express.Router();
const sessionIdSchema = z.string().uuid();
const messageSchema = z.object({
  sessionId: sessionIdSchema,
  message: z.string().trim().min(1).max(2000)
});
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many chat requests. Please wait a moment and try again.' }
});

router.use(requireAuth);

router.get('/status', (_req, res) => {
  res.json({ configured: Boolean(config.geminiApiKey), model: config.geminiModel });
});

router.get('/conversations/:sessionId', async (req, res) => {
  const parsed = sessionIdSchema.safeParse(req.params.sessionId);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid conversation ID' });
  }
  const ownerKey = `dashboard:${req.user.id}:${parsed.data}`;
  res.json({ messages: await aiChatService.getConversationHistory(ownerKey) });
});

router.post('/chat', chatLimiter, async (req, res) => {
  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid chat request. Provide a conversation ID and a message up to 2000 characters.' });
  }

  try {
    const ownerKey = `dashboard:${req.user.id}:${parsed.data.sessionId}`;
    const result = await aiChatService.generateReply({
      ownerKey,
      message: parsed.data.message
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode === 502) {
      await logActivity('error', 'ai', 'Gemini chat request failed');
    }
    const statusCode = error.statusCode || 500;
    const safeMessage = statusCode === 500
      ? 'The AI assistant could not respond right now.'
      : error.message;
    res.status(statusCode).json({ error: safeMessage });
  }
});

module.exports = router;
