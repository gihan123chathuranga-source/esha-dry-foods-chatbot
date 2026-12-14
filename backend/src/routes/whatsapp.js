const express = require('express');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { getWhatsAppProvider } = require('../whatsapp');

const router = express.Router();

router.use(requireAuth);

router.get('/status', (_req, res) => {
  res.json(getWhatsAppProvider().getStatus());
});

router.post('/connect', requireAdmin, async (_req, res) => {
  try {
    const provider = getWhatsAppProvider();
    // Kick off initialize asynchronously if not already active so HTTP responds fast
    provider.initialize().catch(() => {});
    res.json(provider.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/disconnect', requireAdmin, async (_req, res) => {
  try {
    const status = await getWhatsAppProvider().disconnect();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/logout', requireAdmin, async (_req, res) => {
  try {
    const status = await getWhatsAppProvider().logout();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
