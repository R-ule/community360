'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

function fallar(mensaje) {
  console.error(`[config] ${mensaje}`);
  process.exit(1);
}

const jwtSecret = process.env.JWT_SECRET || '';
if (jwtSecret.length < 32) {
  fallar(
    'JWT_SECRET falta o tiene menos de 32 caracteres. Defínelo en .env; puedes generarlo con:\n' +
      '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
  );
}

const nodeEnv = process.env.NODE_ENV || 'development';
const port = Number.parseInt(process.env.PORT || '3000', 10);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  fallar('PORT no es un número de puerto válido.');
}

module.exports = Object.freeze({
  port,
  nodeEnv,
  produccion: nodeEnv === 'production',
  jwtSecret,
  jwtExpira: process.env.JWT_EXPIRA || '2h',
});
