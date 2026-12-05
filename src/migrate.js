const fs = require('fs');
const path = require('path');

async function migrate() {
  const { pool } = require('./db');
  const dir = path.join(__dirname, 'migrations');
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      nombre TEXT PRIMARY KEY, aplicada_en TIMESTAMPTZ NOT NULL DEFAULT now())`);
    // Evita que dos instancias migren a la vez
    await client.query('SELECT pg_advisory_lock(727274)');
    const hechas = new Set((await client.query('SELECT nombre FROM schema_migrations')).rows.map((r) => r.nombre));
    const archivos = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of archivos) {
      if (hechas.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (nombre) VALUES ($1)', [f]);
        await client.query('COMMIT');
        console.log(`Migración aplicada: ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Error en migración ${f}: ${e.message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
    client.release();
  }
}

module.exports = { migrate };

if (require.main === module) {
  require('dotenv').config({ quiet: true });
  migrate()
    .then(() => { console.log('Migraciones al día.'); process.exit(0); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
