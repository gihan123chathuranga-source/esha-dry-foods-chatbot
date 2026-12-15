const crypto = require('node:crypto');
const express = require('express');
const config = require('../config/env');
const { getWhatsAppProvider } = require('../whatsapp');
const { logActivity } = require('../services/activityService');

const router = express.Router();

function timingSafeStringEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actualBytes = Buffer.from(actual, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  return actualBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function hasValidSignature(rawBody, signatureHeader) {
  if (!Buffer.isBuffer(rawBody) || typeof signatureHeader !== 'string') return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signatureHeader);
  if (!match) return false;
  const received = Buffer.from(match[1], 'hex');
  const expected = crypto.createHmac('sha256', config.metaAppSecret).update(rawBody).digest();
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

router.get('/', (req, res) => {
  if (!config.metaVerifyToken) {
    return res.status(503).type('text/plain').send('Webhook verification is not configured');
  }

  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (
    mode !== 'subscribe' ||
    typeof challenge !== 'string' ||
    !timingSafeStringEqual(token, config.metaVerifyToken)
  ) {
    return res.status(403).type('text/plain').send('Webhook verification failed');
  }

  return res.status(200).type('text/plain').send(challenge);
});

router.post('/', async (req, res) => {
  if (!config.metaAppSecret) {
    return res.status(503).json({ error: 'Webhook signature verification is not configured' });
  }
  if (!Buffer.isBuffer(req.body)) {
    return res.status(400).json({ error: 'Expected an application/json webhook body' });
  }
  if (!hasValidSignature(req.body, req.get('x-hub-signature-256'))) {
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid webhook JSON' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ error: 'Invalid webhook payload' });
  }

  const provider = getWhatsAppProvider();
  if (provider.providerName !== 'cloud_api') {
    return res.status(503).json({ error: 'Select the Cloud API provider before receiving Meta webhooks' });
  }

  try {
    const result = await provider.processWebhook(payload, req.body);
    return res.status(200).json({ received: true, ...result });
  } catch {
    await logActivity('error', 'meta_webhook', 'Failed to process a verified WhatsApp webhook');
    return res.status(500).json({ error: 'Failed to process webhook event' });
  }
});

module.exports = router;
