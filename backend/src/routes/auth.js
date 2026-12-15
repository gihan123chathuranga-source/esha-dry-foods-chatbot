const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { getDb, runTransaction } = require('../db/postgres');
const { signToken, requireAuth } = require('../middleware/auth');
const { logActivity } = require('../services/activityService');

const router = express.Router();

const setupSchema = z.object({
  username: z.string().trim().min(3).max(40),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128)
});

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1)
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128)
});

router.get('/status', async (_req, res) => {
  const count = (await getDb().prepare('SELECT COUNT(*) AS cnt FROM users').get()).cnt;
  res.json({
    needsSetup: count === 0
  });
});

router.post('/setup', async (req, res) => {
  const db = getDb();
  const parsed = setupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }

  const { username, email, password } = parsed.data;
  const hash = bcrypt.hashSync(password, 12);
  let user;

  try {
    user = await runTransaction(async () => {
      await db.exec('LOCK TABLE users IN EXCLUSIVE MODE');
      const count = (await db.prepare('SELECT COUNT(*) AS cnt FROM users').get()).cnt;
      if (count > 0) return null;

      const info = await db
        .prepare('INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)')
        .run(username, email, hash, 'admin');
      return db
        .prepare('SELECT id, username, email, role, created_at FROM users WHERE id = ?')
        .get(info.lastInsertRowid);
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'An administrator with that username or email already exists.' });
    }
    throw error;
  }

  if (!user) {
    return res.status(409).json({ error: 'Initial administrator already exists. Please sign in.' });
  }

  const token = signToken(user);
  await logActivity('info', 'auth', `Initial administrator "${username}" created`);
  res.status(201).json({ user, token });
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const db = getDb();
  const { username, password } = parsed.data;
  const userRow = await db
    .prepare('SELECT * FROM users WHERE username = ? OR email = ?')
    .get(username, username);

  if (!userRow || !bcrypt.compareSync(password, userRow.password_hash)) {
    await logActivity('warn', 'auth', `Failed login attempt for "${username}"`);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  await db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userRow.id);
  const user = {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email,
    role: userRow.role
  };
  const token = signToken(user);
  await logActivity('info', 'auth', `User "${user.username}" logged in`);
  res.json({ user, token });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

router.post('/change-password', requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid password format (minimum 8 characters)' });
  }

  const db = getDb();
  const userRow = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(parsed.data.currentPassword, userRow.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  const newHash = bcrypt.hashSync(parsed.data.newPassword, 12);
  await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
  await logActivity('info', 'auth', `User "${req.user.username}" updated password`);
  res.json({ ok: true });
});

module.exports = router;
