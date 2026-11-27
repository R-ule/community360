'use strict';

/**
 * Fase 5 · Tiempo real por WebSocket (librería ws) en la ruta /ws del mismo servidor HTTP.
 *
 * - Autenticación en el upgrade: cookie c360_token -> JWT (firma, expiración, jti revocado) + cuenta activa.
 *   Sin sesión válida se responde 401 por HTTP y el socket no llega a abrirse.
 * - Solo lectura: el cliente únicamente puede mandar "ping" (o {"tipo":"ping"}); cualquier otra cosa cierra con 1008.
 * - Mensajes: { tipo, ts, datos } con tipo interaccion_creada | interaccion_modificada | interaccion_eliminada |
 *   indicadores (y "pong" como respuesta a "ping").
 * - Se engancha a src/eventos.js; no modifica las rutas REST de la Fase 4.
 */

const { WebSocketServer, WebSocket } = require('ws');
const { NOMBRE_COOKIE } = require('./auth');
const { esErrorBaseDatos } = require('./resiliencia');

const PREDETERMINADO = Object.freeze({
  ruta: '/ws',
  origenes: [], // orígenes extra permitidos (además del propio host)
  maxPorUsuario: 3,
  maxTotal: 100,
  maxPayload: 1024, // bytes; el cliente solo debería mandar "ping"
  latidoMs: 30_000, // heartbeat ping/pong
  revisionSesionMs: 5_000, // cada cuánto se comprueba si el token fue revocado (logout)
  debounceMs: 250, // agrupación de eventos en ráfaga antes de recalcular indicadores
  esperaMaximaMs: 2_000, // aunque sigan llegando eventos, se recalcula al menos con esta frecuencia
  cacheIndicadoresMs: 30_000,
  maxBuffer: 1_048_576, // cliente lento: si acumula más de 1 MB sin leer, se desconecta
});

const TIPOS = Object.freeze({
  creada: 'interaccion_creada',
  modificada: 'interaccion_modificada',
  eliminada: 'interaccion_eliminada',
});

const CIERRE = Object.freeze({
  SESION_EXPIRADA: 4001,
  SESION_CERRADA: 4002,
  SOLO_LECTURA: 1008,
  APAGADO: 1001,
});

const TEXTO_HTTP = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 500: 'Internal Server Error', 503: 'Service Unavailable' };
const MAX_TIMEOUT = 2_147_483_647;
const UN_DIA = 24 * 60 * 60 * 1000;

const mensaje = (tipo, datos) => JSON.stringify({ tipo, ts: new Date().toISOString(), datos });

function leerCookie(cabecera, nombre) {
  if (typeof cabecera !== 'string') return null;
  for (const parte of cabecera.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nombre) {
      try {
        return decodeURIComponent(parte.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Responde por HTTP y cierra el socket sin hacer el handshake de WebSocket. */
function rechazar(socket, estado, error) {
  if (!socket.writable) return socket.destroy();
  const cuerpo = JSON.stringify({ error });
  socket.once('finish', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${estado} ${TEXTO_HTTP[estado]}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: application/json; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(cuerpo)}\r\n\r\n${cuerpo}`
  );
}

/**
 * Los navegadores siempre envían Origin en un WebSocket: debe coincidir con el host del servidor
 * (o estar en la lista de orígenes permitidos). Sin Origin (Postman, scripts) se acepta: el ataque
 * que esto previene (Cross-Site WebSocket Hijacking) solo es posible desde un navegador.
 */
function origenPermitido(req, origenes) {
  const origen = req.headers.origin;
  if (origen === undefined) return true;
  if (origenes.includes(origen)) return true;
  const host = req.headers.host;
  return Boolean(host) && (origen === `http://${host}` || origen === `https://${host}`);
}

/** Regla de privacidad: sin consentimiento 'si' confirmado, no sale geografía. Falla cerrado. */
async function protegerPrivacidad(repo, interaccion, cacheConsentimiento) {
  if (!interaccion) return interaccion;
  const id = interaccion.id_usuario;
  if (!cacheConsentimiento.has(id)) {
    let valor = 'no';
    try {
      const usuario = await repo.obtenerUsuario(id);
      if (usuario) valor = usuario.consentimiento_datos;
    } catch {
      valor = 'no';
    }
    cacheConsentimiento.set(id, valor);
  }
  const copia = { ...interaccion };
  if (cacheConsentimiento.get(id) !== 'si') {
    copia.pais = null;
    copia.estado = null;
    copia.ciudad = null;
  }
  return copia;
}

const ordenar = (filas) =>
  [...filas]
    .map((f) => ({ categoria: f.categoria, total: f.total }))
    .sort((a, b) => b.total - a.total || String(a.categoria).localeCompare(String(b.categoria), 'es'));

async function calcularIndicadores(repo) {
  const hasta = new Date();
  const desde = new Date(hasta.getTime() - UN_DIA);
  const [resumen, porCanal, porTipo, recientes, metricas] = await Promise.all([
    repo.resumen(),
    repo.conteoPor('canal'),
    repo.conteoPor('tipo'),
    repo.listar({ desde: { fecha: desde, inclusivo: true } }, { pagina: 1, limite: 1 }),
    repo.metricasPorCanal(desde),
  ]);
  const redondear3 = (x) => (x === null ? null : Math.round(x * 1000) / 1000);
  // Fase 6 · filtro por canal: { canal: { total, sentimiento_promedio, ultimas_24h } } para que las tarjetas
  // EN VIVO cambien de canal sin pedir REST. (`por_canal` se conserva como estaba: arreglo para las barras.)
  const metricasPorCanal = {};
  for (const m of metricas) {
    metricasPorCanal[m.canal] = {
      total: m.total,
      sentimiento_promedio: redondear3(m.sentimiento_promedio),
      ultimas_24h: m.ultimas_24h,
    };
  }
  return {
    total_interacciones: resumen.total_interacciones,
    sentimiento_promedio: redondear3(resumen.sentimiento_promedio),
    por_canal: ordenar(porCanal),
    por_tipo: ordenar(porTipo),
    ultimas_24h: recientes.total,
    ventana_24h: { desde: desde.toISOString(), hasta: hasta.toISOString() },
    metricas_por_canal: metricasPorCanal,
  };
}

/**
 * Monta el servidor WebSocket sobre un http.Server existente.
 * @param {object} deps
 * @param {import('node:http').Server} deps.servidor
 * @param {object} deps.auth      instancia de crearAuth (la misma de la app: comparte la lista de revocados)
 * @param {object} deps.cuentas   { buscarPorNombre }
 * @param {object} deps.repo      repositorio de interacciones (real o simulado)
 * @param {import('node:events').EventEmitter} deps.eventos
 * @param {object} [deps.opciones] ver PREDETERMINADO
 */
function crearServidorTiempoReal({ servidor, auth, cuentas, repo, eventos, opciones = {} }) {
  const op = { ...PREDETERMINADO, ...opciones };
  const wss = new WebSocketServer({ noServer: true, maxPayload: op.maxPayload, perMessageDeflate: false, clientTracking: false });
  const clientes = new Set();
  const reservas = new Map(); // id_cuenta -> conexiones abiertas o en handshake
  let reservasTotal = 0;
  let cerrado = false;

  // ---------------- Envío ----------------
  function enviar(cliente, texto) {
    const { ws } = cliente;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > op.maxBuffer) return ws.terminate();
    ws.send(texto);
  }
  const difundir = (texto) => {
    for (const c of clientes) enviar(c, texto);
  };

  // ---------------- Indicadores (con debounce) ----------------
  let cache = null; // { datos, en }
  let temporizador = null;
  let primeraPendiente = 0;

  async function emitirIndicadores() {
    temporizador = null;
    cache = null;
    if (clientes.size === 0) return;
    try {
      const datos = await calcularIndicadores(repo);
      cache = { datos, en: Date.now() };
      difundir(mensaje('indicadores', datos));
    } catch (err) {
      console.error(`[ws] No se pudieron calcular los indicadores (${err.code || err.message}).`);
    }
  }

  function programarIndicadores() {
    const ahora = Date.now();
    cache = null;
    if (!temporizador) primeraPendiente = ahora;
    clearTimeout(temporizador);
    const espera = Math.min(op.debounceMs, Math.max(0, primeraPendiente + op.esperaMaximaMs - ahora));
    temporizador = setTimeout(emitirIndicadores, espera);
  }

  async function indicadoresIniciales(cliente) {
    try {
      let datos;
      if (cache && !temporizador && Date.now() - cache.en < op.cacheIndicadoresMs) datos = cache.datos;
      else {
        datos = await calcularIndicadores(repo);
        if (!temporizador) cache = { datos, en: Date.now() };
      }
      enviar(cliente, mensaje('indicadores', datos));
    } catch (err) {
      console.error(`[ws] Indicadores iniciales no disponibles (${err.code || err.message}).`);
    }
  }

  // ---------------- Eventos de la Fase 4 ----------------
  let cola = Promise.resolve(); // conserva el orden de los eventos aunque la privacidad sea asíncrona

  async function alEvento(evento) {
    try {
      const tipo = TIPOS[evento && evento.operacion];
      if (!tipo || clientes.size === 0) return;
      const consentimientos = new Map();
      const datos = { interaccion: await protegerPrivacidad(repo, evento.interaccion, consentimientos) };
      if (evento.anterior) datos.anterior = await protegerPrivacidad(repo, evento.anterior, consentimientos);
      difundir(mensaje(tipo, datos));
    } catch (err) {
      console.error(`[ws] Error al difundir un evento (${err.message}).`);
    } finally {
      programarIndicadores();
    }
  }

  const oyente = (evento) => {
    cola = cola.then(() => alEvento(evento));
  };
  eventos.on('interaccion', oyente);

  // ---------------- Conexiones ----------------
  function reservar(id, socket) {
    reservas.set(id, (reservas.get(id) || 0) + 1);
    reservasTotal++;
    socket.once('close', () => {
      const n = (reservas.get(id) || 1) - 1;
      if (n <= 0) reservas.delete(id);
      else reservas.set(id, n);
      reservasTotal--;
    });
  }

  function alConectar(ws, sesion, token) {
    const cliente = { ws, sesion, token, vivo: true, expira: null };
    clientes.add(cliente);

    ws.on('pong', () => {
      cliente.vivo = true;
    });
    ws.on('message', (datos, esBinario) => {
      if (!esBinario) {
        const texto = datos.toString('utf8').trim();
        let esPing = texto === 'ping';
        if (!esPing && texto.startsWith('{')) {
          try {
            const obj = JSON.parse(texto);
            esPing = obj && obj.tipo === 'ping' && Object.keys(obj).length === 1;
          } catch {
            esPing = false;
          }
        }
        if (esPing) {
          cliente.vivo = true;
          return enviar(cliente, mensaje('pong', null));
        }
      }
      ws.close(CIERRE.SOLO_LECTURA, 'Socket de solo lectura.');
    });
    ws.on('error', () => {}); // p. ej. maxPayload excedido: ws cierra con 1009 por su cuenta
    ws.on('close', () => {
      clientes.delete(cliente);
      clearTimeout(cliente.expira);
    });

    const restante = sesion.exp * 1000 - Date.now();
    if (restante < MAX_TIMEOUT) {
      cliente.expira = setTimeout(() => ws.close(CIERRE.SESION_EXPIRADA, 'Sesión expirada.'), Math.max(0, restante));
    }

    indicadoresIniciales(cliente);
  }

  async function alActualizar(req, socket, head) {
    socket.on('error', () => {}); // un reset durante el handshake no debe tirar el proceso
    try {
      if (cerrado) return rechazar(socket, 503, 'Servidor apagándose.');
      let ruta;
      try {
        ruta = new URL(req.url, 'http://localhost').pathname;
      } catch {
        return rechazar(socket, 400, 'Solicitud no válida.');
      }
      if (ruta !== op.ruta) return rechazar(socket, 404, 'Ruta no encontrada.');
      if (!origenPermitido(req, op.origenes)) return rechazar(socket, 403, 'Origen no permitido.');

      const token = leerCookie(req.headers.cookie, NOMBRE_COOKIE);
      const sesion = auth.verificarToken(token); // firma, expiración y jti revocado
      if (!sesion) return rechazar(socket, 401, 'Sesión no válida o expirada.');

      if (reservasTotal >= op.maxTotal) return rechazar(socket, 429, 'Demasiadas conexiones en el servidor.');
      if ((reservas.get(sesion.id) || 0) >= op.maxPorUsuario) {
        return rechazar(socket, 429, 'Demasiadas conexiones abiertas para este usuario.');
      }
      reservar(sesion.id, socket); // se libera sola cuando el socket se cierra

      const cuenta = await cuentas.buscarPorNombre(sesion.usuario);
      if (!cuenta || Number(cuenta.activo) !== 1 || Number(cuenta.id_cuenta) !== sesion.id) {
        return rechazar(socket, 401, 'Sesión no válida o expirada.');
      }
      if (socket.destroyed) return undefined;
      wss.handleUpgrade(req, socket, head, (ws) => alConectar(ws, sesion, token));
    } catch (err) {
      if (esErrorBaseDatos(err)) {
        console.error(`[ws] Upgrade rechazado: base de datos no disponible (${err.code || 'error'}).`);
        return rechazar(socket, 503, 'Servicio no disponible temporalmente.');
      }
      console.error('[ws] Error en el upgrade:', err);
      return rechazar(socket, 500, 'Error interno del servidor.');
    }
    return undefined;
  }
  servidor.on('upgrade', alActualizar);

  // ---------------- Heartbeat y revisión de sesión ----------------
  const latido = setInterval(() => {
    for (const c of clientes) {
      if (!c.vivo) {
        c.ws.terminate(); // no respondió al ping anterior: conexión muerta
        continue;
      }
      c.vivo = false;
      try {
        c.ws.ping();
      } catch {
        c.ws.terminate();
      }
    }
  }, op.latidoMs);
  latido.unref();

  const revision = setInterval(() => {
    for (const c of clientes) {
      if (auth.verificarToken(c.token)) continue;
      const expirado = c.sesion.exp * 1000 <= Date.now();
      c.ws.close(expirado ? CIERRE.SESION_EXPIRADA : CIERRE.SESION_CERRADA, expirado ? 'Sesión expirada.' : 'Sesión cerrada.');
    }
  }, op.revisionSesionMs);
  revision.unref();

  function cerrar() {
    cerrado = true;
    clearInterval(latido);
    clearInterval(revision);
    clearTimeout(temporizador);
    eventos.off('interaccion', oyente);
    servidor.off('upgrade', alActualizar);
    for (const c of clientes) c.ws.close(CIERRE.APAGADO, 'Servidor apagándose.');
    // Los que no completen el cierre a tiempo se cortan
    setTimeout(() => {
      for (const c of clientes) c.ws.terminate();
    }, 1000).unref();
    wss.close();
  }

  return {
    wss,
    cerrar,
    get conexiones() {
      return clientes.size;
    },
  };
}

module.exports = { crearServidorTiempoReal, calcularIndicadores, CIERRE, PREDETERMINADO };
