'use strict';

/**
 * Utilidades de resiliencia ante caídas de conexión con TiDB Cloud.
 * No importa db.js, así que se puede probar sin base de datos ni .env.
 */

// Errores de conexión transitorios: se reintenta UNA vez con otra conexión del pool.
const CODIGOS_REINTENTABLES = new Set(['ECONNRESET', 'PROTOCOL_CONNECTION_LOST', 'ETIMEDOUT']);

// Otros errores de red / del pool que indican que la base no está disponible.
const CODIGOS_NO_DISPONIBLE = new Set([
  ...CODIGOS_REINTENTABLES,
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
  'POOL_CLOSED',
  'ER_CON_COUNT_ERROR',
]);

function esErrorReintentable(err) {
  return Boolean(err && CODIGOS_REINTENTABLES.has(err.code));
}

/** ¿El error proviene de la base de datos (red, pool o servidor MySQL/TiDB)? */
function esErrorBaseDatos(err) {
  if (!err || typeof err !== 'object') return false;
  if (CODIGOS_NO_DISPONIBLE.has(err.code)) return true;
  if (err.fatal === true) return true;
  if (typeof err.code === 'string' && err.code.startsWith('ER_')) return true;
  return typeof err.sqlState === 'string';
}

/**
 * Ejecuta fn(); si falla con un error de conexión transitorio, la ejecuta una segunda vez.
 * Úsalo solo con operaciones seguras de repetir (lecturas o escrituras idempotentes).
 */
async function conReintento(fn, { alReintentar } = {}) {
  try {
    return await fn();
  } catch (err) {
    if (!esErrorReintentable(err)) throw err;
    if (alReintentar) alReintentar(err);
    return fn();
  }
}

const avisar = (err) => console.warn(`[db] ${err.code}: se reintenta la operación una vez con otra conexión.`);

/**
 * Envuelve un pool de mysql2/promise para que query/execute/getConnection reintenten una vez
 * ante ECONNRESET, PROTOCOL_CONNECTION_LOST o ETIMEDOUT. Las sentencias dentro de una
 * transacción (conexión obtenida con getConnection) NO se reintentan automáticamente.
 */
function envolverPool(pool, { alReintentar = avisar } = {}) {
  return {
    query: (...args) => conReintento(() => pool.query(...args), { alReintentar }),
    execute: (...args) => conReintento(() => pool.execute(...args), { alReintentar }),
    getConnection: () => conReintento(() => pool.getConnection(), { alReintentar }),
    end: () => pool.end(),
    original: pool,
  };
}

module.exports = {
  CODIGOS_REINTENTABLES,
  esErrorReintentable,
  esErrorBaseDatos,
  conReintento,
  envolverPool,
};
