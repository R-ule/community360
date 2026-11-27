'use strict';

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mysql = require('mysql2/promise');
const { envolverPool } = require('./resiliencia');

const requeridas = ['TIDB_HOST', 'TIDB_USER', 'TIDB_PASSWORD', 'TIDB_DATABASE'];
const faltantes = requeridas.filter((n) => !process.env[n]);
if (faltantes.length > 0) {
  console.error(`[db] Faltan variables en .env: ${faltantes.join(', ')}`);
  process.exit(1);
}

const ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: true };
if (process.env.TIDB_CA_PATH) {
  ssl.ca = fs.readFileSync(process.env.TIDB_CA_PATH);
}

/*
 * TiDB Cloud (y sus balanceadores) cierra las conexiones inactivas. Para no reutilizar sockets muertos:
 *  - keep-alive TCP desde los 10 s de inactividad;
 *  - el pool cierra por su cuenta las conexiones libres que lleven más de 60 s sin uso
 *    (mysql2 solo ejecuta esa limpieza si maxIdle < connectionLimit);
 *  - pocas conexiones (5), de las que como mucho 2 quedan libres.
 */
const pool = mysql.createPool({
  host: process.env.TIDB_HOST,
  port: Number.parseInt(process.env.TIDB_PORT || '4000', 10),
  user: process.env.TIDB_USER,
  password: process.env.TIDB_PASSWORD,
  database: process.env.TIDB_DATABASE,
  ssl,
  waitForConnections: true,
  connectionLimit: 5,
  maxIdle: 2,
  idleTimeout: 60_000,
  queueLimit: 50,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10_000,
  connectTimeout: 10_000,
  // Las marcas de tiempo se guardan en UTC (igual que el ETL): el driver interpreta y envía fechas en UTC
  timezone: 'Z',
});

pool.pool.on('connection', (conexion) => {
  // mysql2 escucha 'error' en cada conexión del pool con once(); un segundo error en una conexión
  // inactiva (p. ej. ECONNRESET cuando TiDB la cierra) quedaría sin oyente y tumbaría el proceso.
  // Este oyente permanente evita la caída; mysql2 ya la saca del pool tras el primer error.
  conexion.on('error', (err) => {
    console.warn(`[db] Conexión descartada (${err.code || 'error'}).`);
  });

  // Cada sesión de TiDB trabaja en UTC (afecta TIMESTAMP, DATE_FORMAT, HOUR, WEEKDAY, CURRENT_TIMESTAMP).
  // Con callback: sin él, un fallo de esta consulta emitiría un 'error' sin oyente.
  conexion.query("SET time_zone = '+00:00'", (err) => {
    if (err) console.warn(`[db] No se pudo fijar time_zone (${err.code || 'error'}).`);
  });
});

// query/execute/getConnection reintentan una vez ante ECONNRESET, PROTOCOL_CONNECTION_LOST o ETIMEDOUT.
module.exports = envolverPool(pool);
