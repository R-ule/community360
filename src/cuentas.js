'use strict';

const pool = require('./db');

/** Devuelve la cuenta con ese nombre de usuario o null. */
async function buscarPorNombre(nombre) {
  const [filas] = await pool.execute(
    'SELECT id_cuenta, nombre_usuario, password_hash, rol, activo FROM cuentas WHERE nombre_usuario = ? LIMIT 1',
    [nombre]
  );
  return filas[0] || null;
}

/** Marca la fecha/hora del último acceso de la cuenta. */
async function registrarAcceso(id) {
  await pool.execute('UPDATE cuentas SET ultimo_acceso = CURRENT_TIMESTAMP WHERE id_cuenta = ?', [id]);
}

module.exports = { buscarPorNombre, registrarAcceso };
