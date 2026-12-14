const jwt = require('jsonwebtoken');
const config = require('../config/env');
const { getDb } = require('../db/database');

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      role: user.role
    },
    config.jwtSecret,
    { expiresIn: '24h' }
  );
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = getDb()
      .prepare('SELECT id, username, email, role, created_at, last_login_at FROM users WHERE id = ?')
      .get(payload.sub);

    if (!user) {
      return res.status(401).json({ error: 'User account no longer exists' });
    }
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator privileges required' });
  }
  next();
}

/**
 * Allows either an authenticated JWT user OR a valid API_WEBHOOK_KEY header (x-api-key)
 * for external order/appointment automation triggers.
 */
function requireAuthOrApiKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (apiKey && config.apiWebhookKey && apiKey === config.apiWebhookKey) {
    req.user = { id: null, username: 'api-webhook', role: 'admin' };
    return next();
  }
  return requireAuth(req, res, next);
}

module.exports = {
  signToken,
  requireAuth,
  requireAdmin,
  requireAuthOrApiKey
};
