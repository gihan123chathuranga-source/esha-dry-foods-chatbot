const { PGlite } = require('@electric-sql/pglite');
const postgres = require('../../src/db/postgres');

async function createPostgresTestDatabase() {
  const instance = new PGlite();
  const connection = {
    async query(sql, params) {
      if (params && params.length) {
        const result = await instance.query(sql, params);
        return { ...result, rowCount: result.affectedRows ?? result.rows.length };
      }
      const results = await instance.exec(sql);
      const result = Array.isArray(results) ? results[results.length - 1] : results;
      return {
        ...result,
        rows: result?.rows || [],
        rowCount: result?.affectedRows ?? result?.rows?.length ?? 0
      };
    },
    release() {}
  };
  const pool = {
    async query(sql, params) {
      return connection.query(sql, params);
    },
    async connect() {
      return connection;
    },
    async end() {
      await instance.close();
    }
  };
  await postgres.initDatabase(pool);
  return { instance, pool, db: postgres.getDb(), close: postgres.closeDatabase };
}

module.exports = { createPostgresTestDatabase };
