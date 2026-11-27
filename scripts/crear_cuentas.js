'use strict';

/**
 * Crea la tabla `cuentas` (sql/schema_auth.sql) y hace upsert de las cuentas de scripts/cuentas_seed.js:
 *   admin           -> rol admin,    SEED_ADMIN_PASSWORD
 *   analista        -> rol analista, SEED_ANALISTA_PASSWORD
 *   lizandro.reyes  -> rol admin,    SEED_DOCENTE_PASSWORD (cuenta del docente)
 *   inactivo        -> rol analista, activo = 0, contraseña aleatoria
 * Si la cuenta ya existe, se actualizan su hash, rol y estado (ON DUPLICATE KEY UPDATE).
 * Nunca imprime contraseñas ni hashes.
 */

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const bcrypt = require('bcryptjs');
const { cuentasSemilla, ErrorSemilla } = require('./cuentas_seed');

const COSTE = 12;

// Se validan TODAS las contraseñas antes de conectar a la base.
let cuentas;
try {
  cuentas = cuentasSemilla(process.env);
} catch (err) {
  if (err instanceof ErrorSemilla) {
    console.error(`[seed] ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const pool = require('../src/db');

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema_auth.sql'), 'utf8');
  const sentencias = sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of sentencias) await pool.query(s);
  console.log('[seed] Tabla cuentas lista.');
  await require('../src/esquema').asegurarBitacora(pool);
  console.log('[seed] Tabla bitacora_cambios lista.');

  for (const c of cuentas) {
    const hash = await bcrypt.hash(c.password, COSTE);
    await pool.execute(
      `INSERT INTO cuentas (nombre_usuario, password_hash, rol, activo)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), rol = VALUES(rol), activo = VALUES(activo)`,
      [c.nombre, hash, c.rol, c.activo]
    );
    console.log(`[seed] Cuenta lista: ${c.nombre}`);
  }
}

main()
  .catch((err) => {
    console.error('[seed] Error:', err.code || err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
