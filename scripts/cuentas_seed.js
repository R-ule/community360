'use strict';

/**
 * Definición de las cuentas que crea `npm run seed`. Módulo puro (sin base de datos) para poder probarlo.
 * Las contraseñas SOLO salen de variables de entorno; aquí no hay ninguna escrita.
 *
 * Nota sobre `$`: el valor de la variable se usa tal cual (dotenv no expande `$VAR` ni `${VAR}`,
 * y aquí no se pasa por ninguna shell). En .env conviene escribirla entre comillas simples para que
 * un `#` no se tome como comentario.
 */

const crypto = require('node:crypto');

const MIN_PASSWORD = 8;
const MAX_PASSWORD_BYTES = 72; // límite de bcrypt
const MAX_USUARIO = 50; // VARCHAR(50) en sql/schema_auth.sql

const CUENTAS = Object.freeze([
  { nombre: 'admin', rol: 'admin', activo: 1, variable: 'SEED_ADMIN_PASSWORD' },
  { nombre: 'analista', rol: 'analista', activo: 1, variable: 'SEED_ANALISTA_PASSWORD' },
  { nombre: 'lizandro.reyes', rol: 'admin', activo: 1, variable: 'SEED_DOCENTE_PASSWORD' }, // cuenta del docente: puede leer y escribir
  { nombre: 'inactivo', rol: 'analista', activo: 0, variable: null }, // contraseña aleatoria
]);

class ErrorSemilla extends Error {}

/** Valida la contraseña de una variable sin incluir nunca su valor en el mensaje. */
function leerPassword(env, variable) {
  const valor = env[variable];
  if (typeof valor !== 'string' || valor.length < MIN_PASSWORD) {
    throw new ErrorSemilla(`${variable} falta o tiene menos de ${MIN_PASSWORD} caracteres. Defínela en .env.`);
  }
  if (Buffer.byteLength(valor, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new ErrorSemilla(`${variable} supera ${MAX_PASSWORD_BYTES} bytes (límite de bcrypt).`);
  }
  return valor;
}

/**
 * Devuelve [{ nombre, rol, activo, password }] leyendo las contraseñas de `env`.
 * Lanza ErrorSemilla (con el nombre de la variable, nunca el valor) si alguna no es válida.
 */
function cuentasSemilla(env = process.env) {
  return CUENTAS.map((c) => {
    if (c.nombre.length > MAX_USUARIO) throw new ErrorSemilla(`Usuario demasiado largo: ${c.nombre}`);
    const password = c.variable ? leerPassword(env, c.variable) : crypto.randomBytes(24).toString('base64url');
    return { nombre: c.nombre, rol: c.rol, activo: c.activo, password };
  });
}

module.exports = { CUENTAS, ErrorSemilla, cuentasSemilla, MIN_PASSWORD, MAX_PASSWORD_BYTES };
