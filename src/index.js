'use strict';

const config = require('./config');
const cuentas = require('./cuentas');
const pool = require('./db');
const { crearApp } = require('./app');
const { crearRepoInteracciones } = require('./repos/interacciones');
const eventos = require('./eventos');
const { esErrorBaseDatos } = require('./resiliencia');

const { crearServidorTiempoReal } = require('./ws');

// La bitácora de cambios necesita su tabla; CREATE TABLE IF NOT EXISTS es idempotente. Si falla, se avisa claro
// (sin ella, crear/editar/eliminar con registro fallarían con 503).
require('./esquema')
  .asegurarBitacora(pool)
  .catch((err) => console.error(`[bitacora] No se pudo asegurar la tabla bitacora_cambios (${err.code || err.message}). Ejecuta npm run seed.`));

const repo = crearRepoInteracciones(pool);
const app = crearApp({ config, cuentas, interacciones: repo, eventos });

const servidor = app.listen(config.port, () => {
  console.log(`Community360 escuchando en http://localhost:${config.port} (${config.nodeEnv})`);
  console.log(`WebSocket en ws://localhost:${config.port}/ws`);
});

// Fase 5: WebSocket en /ws sobre el mismo servidor HTTP. Usa la misma instancia de auth que la app
// (comparte la lista de jti revocados) y el mismo bus de eventos que las rutas REST.
// WS_ORIGENES (opcional): orígenes extra permitidos, separados por comas (p. ej. https://midominio.com).
const tiempoReal = crearServidorTiempoReal({
  servidor,
  auth: app.locals.auth,
  cuentas,
  repo,
  eventos,
  opciones: {
    origenes: (process.env.WS_ORIGENES || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
});

function apagar() {
  tiempoReal.cerrar();
  servidor.close(() => {
    pool.end().finally(() => process.exit(0));
  });
}
process.on('SIGINT', apagar);
process.on('SIGTERM', apagar);

// Última red de seguridad: un error de base de datos que escape (p. ej. un socket que TiDB cierra
// mientras la conexión está libre) se registra y el servidor sigue atendiendo; el pool lo reemplaza.
// Cualquier otro error inesperado sí detiene el proceso, porque su estado ya no es confiable.
process.on('uncaughtException', (err) => {
  if (esErrorBaseDatos(err)) {
    console.error(`[db] Error de conexión no capturado (${err.code || 'desconocido'}); el servidor continúa.`);
    return;
  }
  console.error('[fatal]', err);
  process.exit(1);
});
process.on('unhandledRejection', (motivo) => {
  if (esErrorBaseDatos(motivo)) {
    console.error(`[db] Promesa rechazada por la base de datos (${motivo.code || 'desconocido'}); el servidor continúa.`);
    return;
  }
  console.error('[fatal] Promesa rechazada sin manejar:', motivo);
  process.exit(1);
});
