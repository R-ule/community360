'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Ejecuta las sentencias de un archivo .sql de sql/ (solo CREATE TABLE IF NOT EXISTS: es idempotente). */
async function ejecutarSql(pool, archivo) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', archivo), 'utf8');
  const sentencias = sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of sentencias) await pool.query(s);
}

/** Crea la tabla de la bitácora si no existe (sin ella, las escrituras con registro fallarían). */
const asegurarBitacora = (pool) => ejecutarSql(pool, 'schema_bitacora.sql');

module.exports = { ejecutarSql, asegurarBitacora };
