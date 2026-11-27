'use strict';

// Fase 5 · WebSocket en /ws con un cliente ws real y el repositorio simulado (sin base de datos).

const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { WebSocket } = require('ws');
const { crearApp } = require('../src/app');
const { crearServidorTiempoReal, CIERRE } = require('../src/ws');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');

const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución: ninguna contraseña fija en el repositorio
const BASE_CONFIG = {
  jwtSecret: crypto.randomBytes(32).toString('hex'),
  jwtExpira: '2h',
  produccion: false,
  bcryptCoste: 4,
  limiteLogin: 1000,
};
const OPCIONES_RAPIDAS = { debounceMs: 30, esperaMaximaMs: 200, revisionSesionMs: 50, latidoMs: 30_000, maxPorUsuario: 3 };

const USUARIOS = [
  { id_usuario: 'U000001', consentimiento_datos: 'si' },
  { id_usuario: 'U000004', consentimiento_datos: 'no' },
];

// I0000002 es un dato histórico de un usuario SIN consentimiento que aún conserva geografía:
// el WebSocket no debe difundirla aunque esté en el repositorio.
function semilla() {
  const base = {
    timestamp: '2026-10-10T10:00:00Z', tipo: 'mensaje', texto: 'hola', tema: 'musica', idioma: 'es',
    estado: null, ciudad: null, dispositivo: 'Android', longitud_texto: 4, reacciones_recibidas: 1, etiquetas: [],
  };
  return [
    { ...base, id_interaccion: 'I0000001', id_usuario: 'U000001', canal: 'Telegram', sentimiento: 0.5, pais: 'México' },
    { ...base, id_interaccion: 'I0000002', id_usuario: 'U000004', canal: 'Discord', sentimiento: -0.5, pais: 'México', estado: 'Jalisco', ciudad: 'Guadalajara' },
  ];
}

const NUEVA = Object.freeze({
  id_usuario: 'U000001', canal: 'Discord', tipo: 'comentario', tema: 'fursuits', idioma: 'es',
  dispositivo: 'Web', texto: 'nueva', sentimiento: 0.3, pais: 'Chile',
});

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function esperar(cond, ms = 3000, descripcion = 'condición') {
  const fin = Date.now() + ms;
  for (;;) {
    const r = cond();
    if (r) return r;
    if (Date.now() > fin) throw new Error(`Tiempo agotado esperando ${descripcion}`);
    await dormir(10);
  }
}

/** Abre un WebSocket; resuelve { ok, ws, mensajes } o { ok:false, estado, cuerpo }. */
function abrir(base, { cookie, origin, ruta = '/ws', opciones = {} } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const ws = new WebSocket(base.replace(/^http/, 'ws') + ruta, { headers, ...opciones });
    const mensajes = [];
    ws.on('message', (d) => mensajes.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ok: true, ws, mensajes }));
    ws.on('unexpected-response', (req, res) => {
      let cuerpo = '';
      res.on('data', (c) => {
        cuerpo += c;
      });
      res.on('end', () => resolve({ ok: false, estado: res.statusCode, cuerpo }));
    });
    ws.on('error', (error) => resolve({ ok: false, error }));
  });
}

const cierre = (ws) =>
  new Promise((r) => {
    if (ws.readyState === WebSocket.CLOSED) return r({ code: null });
    ws.once('close', (code, motivo) => r({ code, motivo: motivo.toString() }));
  });

async function montar({ config = BASE_CONFIG, opciones = OPCIONES_RAPIDAS } = {}) {
  const hash = await bcrypt.hash(PASS, 4);
  const filas = [
    { id_cuenta: 1, nombre_usuario: 'admin', password_hash: hash, rol: 'admin', activo: 1 },
    { id_cuenta: 2, nombre_usuario: 'analista', password_hash: hash, rol: 'analista', activo: 1 },
    { id_cuenta: 3, nombre_usuario: 'baja', password_hash: hash, rol: 'analista', activo: 1 },
  ];
  const cuentas = {
    buscarPorNombre: async (n) => filas.find((f) => f.nombre_usuario === n) || null,
    registrarAcceso: async () => {},
  };
  const repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: [], interacciones: semilla() });
  const eventos = new EventEmitter();
  const app = crearApp({ config, cuentas, interacciones: repo, eventos });
  const servidor = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const tiempoReal = crearServidorTiempoReal({ servidor, auth: app.locals.auth, cuentas, repo, eventos, opciones });

  async function login(usuario) {
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password: PASS }),
    });
    assert.equal(r.status, 200);
    return r.headers.getSetCookie()[0].split(';')[0];
  }
  async function pedir(metodo, ruta, cookie, cuerpo) {
    const r = await fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { Cookie: cookie, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    const texto = await r.text();
    return { status: r.status, json: texto ? JSON.parse(texto) : null };
  }
  async function apagar() {
    tiempoReal.cerrar();
    servidor.closeAllConnections();
    await new Promise((r) => servidor.close(r));
  }
  return { base, repo, filas, tiempoReal, login, pedir, apagar };
}

describe('Fase 5 · WebSocket /ws', () => {
  let s;
  let admin;
  let analista;
  const abiertos = [];
  const conectar = async (opts) => {
    const c = await abrir(s.base, opts);
    if (c.ok) abiertos.push(c.ws);
    return c;
  };

  before(async () => {
    mock.method(console, 'error', () => {});
    s = await montar();
    admin = await s.login('admin');
    analista = await s.login('analista');
  });

  after(async () => {
    for (const ws of abiertos) ws.terminate();
    await s.apagar();
    mock.restoreAll();
  });

  test('rechaza sin cookie (401) y no abre el socket', async () => {
    const c = await conectar({});
    assert.equal(c.ok, false);
    assert.equal(c.estado, 401);
    assert.deepEqual(JSON.parse(c.cuerpo), { error: 'Sesión no válida o expirada.' });
    assert.equal(s.tiempoReal.conexiones, 0);
  });

  test('rechaza token alterado, firmado con otro secreto o basura (401)', async () => {
    const token = admin.split('=')[1];
    const [h, p, f] = token.split('.');
    const datos = JSON.parse(Buffer.from(p, 'base64url').toString());
    datos.rol = 'otro';
    const alterado = `${h}.${Buffer.from(JSON.stringify(datos)).toString('base64url')}.${f}`;
    for (const cookie of [`c360_token=${alterado}`, 'c360_token=abc.def.ghi', 'otra_cookie=1']) {
      const c = await conectar({ cookie });
      assert.equal(c.estado, 401, cookie.slice(0, 30));
    }
  });

  test('rechaza un token revocado por logout (401)', async () => {
    const cookie = await s.login('admin');
    assert.equal((await s.pedir('POST', '/api/auth/logout', cookie)).status, 200);
    const c = await conectar({ cookie });
    assert.equal(c.ok, false);
    assert.equal(c.estado, 401);
  });

  test('rechaza si la cuenta ya no está activa (401)', async () => {
    const cookie = await s.login('baja');
    s.filas.find((f) => f.nombre_usuario === 'baja').activo = 0;
    const c = await conectar({ cookie });
    assert.equal(c.estado, 401);
  });

  test('valida Origin (403 si es de otro sitio) y la ruta (404)', async () => {
    const malo = await conectar({ cookie: admin, origin: 'https://sitio-malicioso.example' });
    assert.equal(malo.estado, 403);
    const ruta = await conectar({ cookie: admin, ruta: '/otra' });
    assert.equal(ruta.estado, 404);
    const bueno = await conectar({ cookie: admin, origin: s.base });
    assert.equal(bueno.ok, true, 'mismo origen que el servidor');
    bueno.ws.close();
    await cierre(bueno.ws);
  });

  test('al conectar recibe un snapshot de indicadores con la forma {tipo, ts, datos}', async () => {
    const c = await conectar({ cookie: analista });
    assert.equal(c.ok, true, 'analista también puede escuchar');
    const m = await esperar(() => c.mensajes[0], 2000, 'snapshot');
    assert.deepEqual(Object.keys(m).sort(), ['datos', 'tipo', 'ts']);
    assert.equal(m.tipo, 'indicadores');
    assert.ok(!Number.isNaN(Date.parse(m.ts)));
    const d = m.datos;
    assert.equal(d.total_interacciones, 2);
    assert.equal(d.sentimiento_promedio, 0);
    assert.deepEqual(d.por_canal, [{ categoria: 'Discord', total: 1 }, { categoria: 'Telegram', total: 1 }]);
    assert.deepEqual(d.por_tipo, [{ categoria: 'mensaje', total: 2 }]);
    assert.equal(typeof d.ultimas_24h, 'number');
    assert.ok(d.ventana_24h.desde && d.ventana_24h.hasta);
    c.ws.close();
    await cierre(c.ws);
  });

  test('recibe cada evento tras POST, PUT y DELETE, seguido de indicadores actualizados', async () => {
    const c = await conectar({ cookie: analista });
    await esperar(() => c.mensajes.length >= 1, 2000, 'snapshot');
    const total0 = c.mensajes[0].datos.total_interacciones;
    const desde = () => c.mensajes.length;

    // POST
    let i = desde();
    const creada = await s.pedir('POST', '/api/interacciones', admin, NUEVA);
    assert.equal(creada.status, 201);
    const mC = await esperar(() => c.mensajes.slice(i).find((m) => m.tipo === 'interaccion_creada'), 2000, 'creada');
    assert.deepEqual(mC.datos.interaccion, creada.json);
    // Los indicadores llegan después del evento (debounce). Se busca el que ya refleja el cambio,
    // porque bajo carga puede colarse antes uno calculado por un evento anterior.
    const trasC = c.mensajes.indexOf(mC);
    const indC = await esperar(
      () => c.mensajes.slice(trasC + 1).find((m) => m.tipo === 'indicadores' && m.datos.total_interacciones === total0 + 1),
      2000,
      'indicadores tras POST'
    );
    assert.equal(indC.datos.ultimas_24h >= 1, true, 'la nueva (fecha = ahora) cuenta en las últimas 24 h');

    // PUT
    i = desde();
    const id = creada.json.id_interaccion;
    const mod = await s.pedir('PUT', `/api/interacciones/${id}`, admin, { ...NUEVA, tema: 'musica', sentimiento: -0.9 });
    assert.equal(mod.status, 200);
    const mM = await esperar(() => c.mensajes.slice(i).find((m) => m.tipo === 'interaccion_modificada'), 2000, 'modificada');
    assert.equal(mM.datos.interaccion.tema, 'musica');
    assert.equal(mM.datos.anterior.tema, 'fursuits');

    // DELETE
    i = desde();
    assert.equal((await s.pedir('DELETE', `/api/interacciones/${id}`, admin)).status, 204);
    const mE = await esperar(() => c.mensajes.slice(i).find((m) => m.tipo === 'interaccion_eliminada'), 2000, 'eliminada');
    assert.equal(mE.datos.interaccion.id_interaccion, id);
    assert.equal(mE.datos.interaccion.sentimiento, -0.9, 'incluye los campos para recalcular');
    const trasE = c.mensajes.indexOf(mE);
    const indE = await esperar(
      () => c.mensajes.slice(trasE + 1).find((m) => m.tipo === 'indicadores' && m.datos.total_interacciones === total0),
      2000,
      'indicadores tras DELETE'
    );
    assert.equal(indE.datos.total_interacciones, total0);

    for (const m of c.mensajes) assert.deepEqual(Object.keys(m).sort(), ['datos', 'tipo', 'ts']);
    c.ws.close();
    await cierre(c.ws);
  });

  test('privacidad: no difunde geografía de usuarios sin consentimiento (ni en "anterior")', async () => {
    const c = await conectar({ cookie: analista });
    await esperar(() => c.mensajes.length >= 1);
    const i = c.mensajes.length;
    // I0000002 (U000004, consentimiento 'no') tiene geografía histórica en el repositorio
    const r = await s.pedir('PUT', '/api/interacciones/I0000002', admin, { ...NUEVA, id_usuario: 'U000004', pais: 'Perú' });
    assert.equal(r.status, 200);
    const m = await esperar(() => c.mensajes.slice(i).find((x) => x.tipo === 'interaccion_modificada'));
    for (const x of [m.datos.interaccion, m.datos.anterior]) {
      assert.deepEqual([x.pais, x.estado, x.ciudad], [null, null, null]);
    }
    // Un usuario con consentimiento sí conserva su geografía
    const j = c.mensajes.length;
    const otro = await s.pedir('POST', '/api/interacciones', admin, NUEVA);
    const m2 = await esperar(() => c.mensajes.slice(j).find((x) => x.tipo === 'interaccion_creada'));
    assert.equal(m2.datos.interaccion.pais, 'Chile');
    await s.pedir('DELETE', `/api/interacciones/${otro.json.id_interaccion}`, admin);
    c.ws.close();
    await cierre(c.ws);
  });

  test('ráfaga de cambios: los indicadores se agrupan (debounce) y quedan correctos', async () => {
    const c = await conectar({ cookie: analista });
    await esperar(() => c.mensajes.length >= 1);
    const total0 = c.mensajes[0].datos.total_interacciones;
    const i = c.mensajes.length;
    const respuestas = await Promise.all(Array.from({ length: 6 }, () => s.pedir('POST', '/api/interacciones', admin, NUEVA)));
    respuestas.forEach((r) => assert.equal(r.status, 201));
    await esperar(() => c.mensajes.slice(i).filter((m) => m.tipo === 'interaccion_creada').length === 6);
    await esperar(() => {
      const ind = c.mensajes.slice(i).filter((m) => m.tipo === 'indicadores');
      return ind.length && ind.at(-1).datos.total_interacciones === total0 + 6;
    }, 2000, 'indicadores finales');
    await dormir(100);
    const ind = c.mensajes.slice(i).filter((m) => m.tipo === 'indicadores');
    assert.ok(ind.length < 6, `se esperaban menos recálculos que eventos (hubo ${ind.length})`);
    for (const r of respuestas) await s.pedir('DELETE', `/api/interacciones/${r.json.id_interaccion}`, admin);
    c.ws.close();
    await cierre(c.ws);
  });

  test('el cliente no puede escribir: responde a "ping" y cierra (1008) ante cualquier otro mensaje', async () => {
    const c = await conectar({ cookie: admin });
    await esperar(() => c.mensajes.length >= 1);
    const antes = s.repo.tabla.size;

    c.ws.send('ping');
    const pong = await esperar(() => c.mensajes.find((m) => m.tipo === 'pong'));
    assert.equal(pong.datos, null);
    c.ws.send(JSON.stringify({ tipo: 'ping' }));
    await esperar(() => c.mensajes.filter((m) => m.tipo === 'pong').length === 2);

    const cerrado = cierre(c.ws);
    c.ws.send(JSON.stringify({ tipo: 'crear', datos: NUEVA }));
    const { code, motivo } = await cerrado;
    assert.equal(code, CIERRE.SOLO_LECTURA);
    assert.equal(motivo, 'Socket de solo lectura.');
    assert.equal(s.repo.tabla.size, antes, 'no se creó nada');

    // binario también se rechaza
    const b = await conectar({ cookie: admin });
    const cb = cierre(b.ws);
    b.ws.send(Buffer.from([1, 2, 3]));
    assert.equal((await cb).code, CIERRE.SOLO_LECTURA);
  });

  test('maxPayload pequeño: un mensaje grande cierra la conexión (1009)', async () => {
    const c = await conectar({ cookie: admin });
    const cerrado = cierre(c.ws);
    c.ws.send('x'.repeat(4096));
    assert.equal((await cerrado).code, 1009);
  });

  test('limita conexiones por usuario (429)', async () => {
    await esperar(() => s.tiempoReal.conexiones === 0, 2000, 'que se cierren las anteriores');
    const cookie = await s.login('analista');
    const abiertas = [];
    for (let k = 0; k < OPCIONES_RAPIDAS.maxPorUsuario; k++) {
      const c = await conectar({ cookie });
      assert.equal(c.ok, true);
      abiertas.push(c.ws);
    }
    const extra = await conectar({ cookie });
    assert.equal(extra.estado, 429);
    // Otro usuario no se ve afectado
    const otro = await conectar({ cookie: admin });
    assert.equal(otro.ok, true);
    otro.ws.close();
    // Al cerrar una, se libera el cupo
    abiertas[0].close();
    await cierre(abiertas[0]);
    await esperar(() => s.tiempoReal.conexiones <= OPCIONES_RAPIDAS.maxPorUsuario, 2000);
    await dormir(50);
    const denuevo = await conectar({ cookie });
    assert.equal(denuevo.ok, true);
    for (const ws of [...abiertas, denuevo.ws]) ws.close();
  });

  test('logout cierra el socket abierto (4002)', async () => {
    const cookie = await s.login('admin');
    const c = await conectar({ cookie });
    assert.equal(c.ok, true);
    const cerrado = cierre(c.ws);
    await s.pedir('POST', '/api/auth/logout', cookie);
    const { code } = await cerrado;
    assert.equal(code, CIERRE.SESION_CERRADA);
  });
});

describe('Fase 5 · expiración, latido y límite total', () => {
  before(() => mock.method(console, 'error', () => {}));
  after(() => mock.restoreAll());

  test('cierra el socket cuando el token expira (4001)', async () => {
    const s = await montar({ config: { ...BASE_CONFIG, jwtExpira: '1s' } });
    try {
      const c = await abrir(s.base, { cookie: await s.login('admin') });
      assert.equal(c.ok, true);
      const { code } = await cierre(c.ws);
      assert.equal(code, CIERRE.SESION_EXPIRADA);
    } finally {
      await s.apagar();
    }
  });

  test('heartbeat: termina conexiones que no responden al ping', async () => {
    const s = await montar({ opciones: { ...OPCIONES_RAPIDAS, latidoMs: 60 } });
    try {
      const cookie = await s.login('admin');
      const sana = await abrir(s.base, { cookie });
      const muerta = await abrir(s.base, { cookie, opciones: { autoPong: false } });
      assert.equal(muerta.ok, true);
      const { code } = await cierre(muerta.ws);
      assert.equal(code, 1006, 'terminada sin handshake de cierre');
      await dormir(150);
      assert.equal(sana.ws.readyState, WebSocket.OPEN, 'la que responde pong sigue viva');
      sana.ws.close();
    } finally {
      await s.apagar();
    }
  });

  test('limita el total de conexiones del servidor (429)', async () => {
    const s = await montar({ opciones: { ...OPCIONES_RAPIDAS, maxTotal: 2 } });
    try {
      const a = await abrir(s.base, { cookie: await s.login('admin') });
      const b = await abrir(s.base, { cookie: await s.login('analista') });
      assert.ok(a.ok && b.ok);
      const c = await abrir(s.base, { cookie: await s.login('admin') });
      assert.equal(c.estado, 429);
      a.ws.close();
      b.ws.close();
    } finally {
      await s.apagar();
    }
  });
});
