const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPostgresTestDatabase } = require('./helpers/postgres');
const sqliteDatabase = require('../src/db/database');
const migration = require('../scripts/migrate-sqlite-to-postgres');
const { migrateMedia } = require('../scripts/migrate-media-to-object-storage');

describe('SQLite snapshot migration', () => {
  it('imports a disposable SQLite database and verifies every migrated table', async () => {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'esha-migration-test-'));
    const sourcePath = path.join(directory, 'snapshot.db');
    const uploadRoot = path.join(directory, 'uploads');
    let target;
    try {
      await fs.promises.mkdir(uploadRoot);
      await fs.promises.writeFile(path.join(uploadRoot, 'promo.png'), Buffer.from('isolated test image'));
      sqliteDatabase.initDatabase(sourcePath);
      const source = sqliteDatabase.getDb();
      source.prepare(
        `INSERT INTO contacts (name, phone, opt_in_status, blacklisted, notes)
         VALUES (?, ?, ?, ?, ?)`
      ).run('Migration Test', '94770000199', 'opted_out', 1, 'Preserve consent and notes');
      source.prepare(
        `INSERT INTO message_history (direction, phone, contact_name, message_type, body, status)
         VALUES ('outbound', ?, ?, 'campaign', ?, 'sent')`
      ).run('94770000199', 'Migration Test', 'Existing message content');
      source.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run('custom_migration_test', JSON.stringify({ preserve: true }));
      source.prepare(
        `INSERT INTO templates (name, category, content, media_type, media_path, media_filename)
         VALUES (?, 'general', ?, 'image', ?, ?)`
      ).run('Media migration test', 'Preserve template content', path.join(uploadRoot, 'promo.png'), 'promo.png');
      sqliteDatabase.closeDatabase();

      target = await createPostgresTestDatabase();
      const report = await migration.migrateSnapshot({
        sourcePath,
        targetPool: target.pool,
        initializeSchema: false
      });

      assert.equal(report.contacts.rows, 1);
      assert.equal(report.message_history.rows, 1);
      assert.ok(report.contacts.sha256);
      assert.deepEqual(
        await target.db.prepare('SELECT name, opt_in_status, blacklisted, notes FROM contacts').all(),
        [{
          name: 'Migration Test',
          opt_in_status: 'opted_out',
          blacklisted: 1,
          notes: 'Preserve consent and notes'
        }]
      );
      assert.deepEqual(
        await target.db.prepare('SELECT body, status FROM message_history').all(),
        [{ body: 'Existing message content', status: 'sent' }]
      );
      assert.equal(
        (await target.db.prepare('SELECT value FROM settings WHERE key = ?').get('custom_migration_test')).value,
        JSON.stringify({ preserve: true })
      );

      const transferred = [];
      const storedObjects = new Map();
      const mediaReport = await migrateMedia({
        sourcePath,
        uploadRoot,
        targetPool: target.pool,
        storage: {
          async uploadBuffer(key, body, contentType) {
            transferred.push({ key, body: Buffer.from(body), contentType });
            storedObjects.set(key, Buffer.from(body));
            return key;
          },
          async getObjectBuffer(key) {
            return { body: storedObjects.get(key), contentType: 'image/png' };
          }
        }
      });
      assert.deepEqual(
        {
          references: mediaReport.references,
          updated: mediaReport.updated,
          uniqueFiles: mediaReport.uniqueFiles
        },
        { references: 1, updated: 1, uniqueFiles: 1 }
      );
      assert.equal(transferred[0].body.toString(), 'isolated test image');
      assert.equal(transferred[0].contentType, 'image/png');
      assert.equal(
        (await target.db.prepare('SELECT media_path FROM templates WHERE name = ?').get('Media migration test')).media_path,
        transferred[0].key
      );
    } finally {
      sqliteDatabase.closeDatabase();
      if (target) await target.close();
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects the configured live SQLite database path before opening it', async () => {
    const target = await createPostgresTestDatabase();
    try {
      await assert.rejects(
        migration.migrateSnapshot({ sourcePath: require('../src/config/env').dbPath, targetPool: target.pool }),
        /Refusing to open DB_PATH/
      );
    } finally {
      await target.close();
    }
  });
});
