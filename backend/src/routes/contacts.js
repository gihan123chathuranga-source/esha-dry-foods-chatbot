const express = require('express');
const { z } = require('zod');
const { parse } = require('csv-parse/sync');
const { getDb, runTransaction } = require('../db/postgres');
const { requireAuth } = require('../middleware/auth');
const { csvUpload } = require('../middleware/upload');
const { normalizePhone } = require('../utils/phone');
const { logActivity, emitStatsUpdate } = require('../services/activityService');

const router = express.Router();
router.use(requireAuth);

const contactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(7).max(25),
  email: z.string().trim().email().or(z.literal('')).optional().default(''),
  tags: z.array(z.string().trim()).optional().default([]),
  custom_fields: z.record(z.string(), z.string()).optional().default({}),
  opt_in_status: z.enum(['opted_in', 'pending', 'opted_out']).optional().default('pending'),
  opt_in_source: z.string().trim().max(120).optional().default('manual_consent'),
  blacklisted: z.boolean().optional().default(false),
  blacklist_reason: z.string().trim().max(240).optional().default(''),
  notes: z.string().trim().max(1000).optional().default('')
});

function parseContactRow(row) {
  if (!row) return null;
  let tags = [];
  let customFields = {};
  try {
    tags = JSON.parse(row.tags || '[]');
  } catch {
    tags = [];
  }
  try {
    customFields = JSON.parse(row.custom_fields || '{}');
  } catch {
    customFields = {};
  }
  return {
    ...row,
    blacklisted: Boolean(row.blacklisted),
    tags,
    custom_fields: customFields
  };
}

// --- Contacts CRUD ---

router.get('/', async (req, res) => {
  const db = getDb();
  const { search = '', status = 'all', limit = '100', offset = '0' } = req.query;

  const conditions = [];
  const params = [];

  if (search) {
    conditions.push('(name ILIKE ? OR phone ILIKE ? OR email ILIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (status === 'opted_in' || status === 'pending' || status === 'opted_out') {
    conditions.push('opt_in_status = ?');
    params.push(status);
  } else if (status === 'blacklisted') {
    conditions.push('blacklisted = 1');
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const rows = await db
    .prepare(`SELECT * FROM contacts ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, safeLimit, safeOffset);

  const total = (await db
    .prepare(`SELECT COUNT(*) AS cnt FROM contacts ${where}`)
    .get(...params)).cnt;

  res.json({
    contacts: rows.map(parseContactRow),
    total
  });
});

router.post('/', async (req, res) => {
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid contact payload', details: parsed.error.flatten() });
  }

  const data = parsed.data;
  const phone = normalizePhone(data.phone);
  if (!phone) {
    return res.status(400).json({ error: 'Invalid phone number. Include country code (7-15 digits).' });
  }

  const db = getDb();
  const existing = await db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
  if (existing) {
    return res.status(409).json({ error: `Contact with phone ${phone} already exists` });
  }

  const isBlacklisted = data.blacklisted || data.opt_in_status === 'opted_out' ? 1 : 0;
  const optInAt = data.opt_in_status === 'opted_in' && !isBlacklisted ? new Date().toISOString() : null;
  const optOutAt = data.opt_in_status === 'opted_out' ? new Date().toISOString() : null;

  const info = await db
    .prepare(
      `INSERT INTO contacts (
        name, phone, email, tags, custom_fields, opt_in_status, opt_in_source,
        opt_in_at, opt_out_at, blacklisted, blacklist_reason, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      data.name,
      phone,
      data.email || '',
      JSON.stringify(data.tags),
      JSON.stringify(data.custom_fields),
      data.opt_in_status,
      data.opt_in_source || 'manual',
      optInAt,
      optOutAt,
      isBlacklisted,
      data.blacklist_reason || '',
      data.notes || ''
    );

  const created = await db.prepare('SELECT * FROM contacts WHERE id = ?').get(info.lastInsertRowid);
  await logActivity('info', 'contacts', `Added contact ${data.name} (${phone}) [${data.opt_in_status}]`);
  emitStatsUpdate();
  res.status(201).json({ contact: parseContactRow(created) });
});

router.put('/:id', async (req, res) => {
  const db = getDb();
  const existing = await db.prepare('SELECT * FROM contacts WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Contact not found' });

  const parsed = contactSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid contact payload', details: parsed.error.flatten() });
  }

  const d = parsed.data;
  const phone = d.phone ? normalizePhone(d.phone) : existing.phone;
  if (!phone) return res.status(400).json({ error: 'Invalid phone number' });

  const optStatus = d.opt_in_status || existing.opt_in_status;
  const blacklisted =
    d.blacklisted !== undefined
      ? d.blacklisted
        ? 1
        : 0
      : optStatus === 'opted_out'
      ? 1
      : existing.blacklisted;

  const optInAt =
    optStatus === 'opted_in' && !existing.opt_in_at ? new Date().toISOString() : existing.opt_in_at;
  const optOutAt =
    optStatus === 'opted_out' && !existing.opt_out_at ? new Date().toISOString() : existing.opt_out_at;

  await db.prepare(
    `UPDATE contacts
     SET name = ?,
         phone = ?,
         email = ?,
         tags = ?,
         custom_fields = ?,
         opt_in_status = ?,
         opt_in_source = ?,
         opt_in_at = ?,
         opt_out_at = ?,
         blacklisted = ?,
         blacklist_reason = ?,
         notes = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    d.name ?? existing.name,
    phone,
    d.email ?? existing.email,
    d.tags ? JSON.stringify(d.tags) : existing.tags,
    d.custom_fields ? JSON.stringify(d.custom_fields) : existing.custom_fields,
    optStatus,
    d.opt_in_source ?? existing.opt_in_source,
    optInAt,
    optOutAt,
    blacklisted,
    d.blacklist_reason ?? existing.blacklist_reason,
    d.notes ?? existing.notes,
    existing.id
  );

  // If newly blacklisted or opted_out, cancel pending queue messages immediately
  if (blacklisted === 1 || optStatus === 'opted_out') {
    await db.prepare(
      `UPDATE message_queue
       SET status = 'cancelled', error_message = 'Contact opted out or blacklisted', updated_at = datetime('now')
       WHERE contact_id = ? AND status IN ('pending', 'paused')`
    ).run(existing.id);
  }

  const updated = await db.prepare('SELECT * FROM contacts WHERE id = ?').get(existing.id);
  emitStatsUpdate();
  res.json({ contact: parseContactRow(updated) });
});

router.delete('/:id', async (req, res) => {
  const db = getDb();
  const info = await db.prepare('DELETE FROM contacts WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Contact not found' });
  emitStatsUpdate();
  res.json({ ok: true });
});

router.post('/import-csv', csvUpload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'CSV file is required' });
  }

  const consentConfirmed = req.body.consentConfirmed === 'true' || req.body.consentConfirmed === true;
  if (!consentConfirmed) {
    return res.status(400).json({
      error:
        'You must confirm that these contacts have explicitly opted in and were not purchased or scraped.'
    });
  }

  const defaultOptInStatus =
    req.body.defaultOptInStatus === 'opted_in' ? 'opted_in' : 'pending';
  const optInSource = String(req.body.optInSource || 'csv_import_opted_in').slice(0, 100);
  const groupId = req.body.groupId ? Number(req.body.groupId) : null;

  let records;
  try {
    records = parse(req.file.buffer.toString('utf8'), {
      columns: true,
      skip_empty_lines: true,
      trim: true
    });
  } catch (err) {
    return res.status(400).json({ error: `Failed to parse CSV: ${err.message}` });
  }

  const db = getDb();
  let imported = 0;
  let skippedDuplicate = 0;
  let skippedInvalid = 0;

  await runTransaction(async () => {
    const insertStmt = db.prepare(
      `INSERT INTO contacts (
        name, phone, email, tags, custom_fields, opt_in_status, opt_in_source, opt_in_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const addGroupStmt = db.prepare(
      'INSERT OR IGNORE INTO group_members (group_id, contact_id) VALUES (?, ?)'
    );

    for (const row of records) {
      const rawPhone = row.phone || row.Phone || row.mobile || row.Mobile || row.whatsapp || '';
      const rawName = row.name || row.Name || row.full_name || row.FullName || '';
      const rawEmail = row.email || row.Email || '';
      const rawTags = row.tags || row.Tags || '';

      const phone = normalizePhone(rawPhone);
      if (!phone || !rawName) {
        skippedInvalid += 1;
        continue;
      }

      const existing = await db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
      if (existing) {
        skippedDuplicate += 1;
        if (groupId) await addGroupStmt.run(groupId, existing.id);
        continue;
      }

      // Preserve extra CSV columns as custom_fields for {{variable}} personalization
      const reserved = new Set([
        'name',
        'Name',
        'full_name',
        'FullName',
        'phone',
        'Phone',
        'mobile',
        'Mobile',
        'whatsapp',
        'email',
        'Email',
        'tags',
        'Tags',
        'opt_in_status'
      ]);
      const customFields = {};
      for (const [k, v] of Object.entries(row)) {
        if (!reserved.has(k) && v !== undefined && v !== '') {
          customFields[k] = String(v);
        }
      }

      const tags = rawTags
        ? String(rawTags)
            .split(/[;|,]/)
            .map((t) => t.trim())
            .filter(Boolean)
        : [];

      const rowStatus =
        row.opt_in_status === 'opted_out'
          ? 'opted_out'
          : row.opt_in_status === 'opted_in'
          ? 'opted_in'
          : defaultOptInStatus;

      const optInAt = rowStatus === 'opted_in' ? new Date().toISOString() : null;

      const info = await insertStmt.run(
        String(rawName).slice(0, 120),
        phone,
        String(rawEmail || '').slice(0, 150),
        JSON.stringify(tags),
        JSON.stringify(customFields),
        rowStatus,
        optInSource,
        optInAt
      );

      if (groupId) {
        await addGroupStmt.run(groupId, info.lastInsertRowid);
      }
      imported += 1;
    }
  });

  await logActivity('info', 'contacts', `CSV import finished: ${imported} imported, ${skippedDuplicate} duplicate, ${skippedInvalid} invalid`);
  emitStatsUpdate();
  res.json({ imported, skippedDuplicate, skippedInvalid, totalRows: records.length });
});

// --- Contact Groups (CRM groups only; NO WhatsApp group member extraction) ---

router.get('/groups/list', async (_req, res) => {
  const db = getDb();
  const groups = await db
    .prepare(
      `SELECT g.*,
        COUNT(gm.contact_id) AS member_count,
        SUM(CASE WHEN c.opt_in_status = 'opted_in' AND c.blacklisted = 0 THEN 1 ELSE 0 END) AS eligible_count
       FROM groups g
       LEFT JOIN group_members gm ON gm.group_id = g.id
       LEFT JOIN contacts c ON c.id = gm.contact_id
       GROUP BY g.id
       ORDER BY g.id DESC`
    )
    .all();
  res.json({ groups });
});

router.post('/groups', async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(300).optional().default(''),
    contactIds: z.array(z.number().int().positive()).optional().default([])
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid group payload' });
  }

  const db = getDb();
  try {
    let groupId;
    await runTransaction(async () => {
      const info = await db
        .prepare('INSERT INTO groups (name, description) VALUES (?, ?)')
        .run(parsed.data.name, parsed.data.description);
      groupId = info.lastInsertRowid;

      const addStmt = db.prepare('INSERT OR IGNORE INTO group_members (group_id, contact_id) VALUES (?, ?)');
      for (const cid of parsed.data.contactIds) {
        await addStmt.run(groupId, cid);
      }
    });
    const group = await db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
    res.status(201).json({ group });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A group with that name already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

router.get('/groups/:id/members', async (req, res) => {
  const db = getDb();
  const members = await db
    .prepare(
      `SELECT c.* FROM contacts c
       INNER JOIN group_members gm ON gm.contact_id = c.id
       WHERE gm.group_id = ?
       ORDER BY c.name ASC`
    )
    .all(req.params.id);
  res.json({ members: members.map(parseContactRow) });
});

router.put('/groups/:id/members', async (req, res) => {
  const schema = z.object({
    contactIds: z.array(z.number().int().positive())
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid contactIds' });

  const db = getDb();
  await runTransaction(async () => {
    await db.prepare('DELETE FROM group_members WHERE group_id = ?').run(req.params.id);
    const ins = db.prepare('INSERT OR IGNORE INTO group_members (group_id, contact_id) VALUES (?, ?)');
    for (const cid of parsed.data.contactIds) {
      await ins.run(req.params.id, cid);
    }
  });
  res.json({ ok: true });
});

router.delete('/groups/:id', async (req, res) => {
  const info = await getDb().prepare('DELETE FROM groups WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Group not found' });
  res.json({ ok: true });
});

module.exports = router;
