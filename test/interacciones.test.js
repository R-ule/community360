'use strict';

// Pruebas de la Fase 4 (API de interacciones y estadísticas) con repositorio simulado en memoria.
// No se conecta a TiDB ni lee .env.

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');

const COSTE = 4;
const CONFIG = Object.freeze({
  jwtSecret: crypto.randomBytes(32).toString('hex'),
  jwtExpira: '2h',
  produccion: false,
  bcryptCoste: COSTE,
  limiteLogin: 1000,
});
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución: ninguna contraseña fija en el repositorio

// ---------------- Datos simulados ----------------
const USUARIOS = [
  { id_usuario: 'U000001', consentimiento_datos: 'si' },
  { id_usuario: 'U000002', consentimiento_datos: 'si' },
  { id_usuario: 'U000004', consentimiento_datos: 'no' },
];
const TEMAS = ['musica', 'arte_comisiones', 'videojuegos'];
const CANALES = ['Telegram', 'Facebook'];
const SENT = [0.5, -0.6, 0, 0.04, -0.05, 0.05, 0.9, -0.9, 0.2, -0.2, 0.01, 0.7];
const DIAS_OFFSET = [0, 0, 2, 2, 3, 5, 5, 6, 7, 7, 8, 9]; // desde el 2026-10-10 (sábado), con huecos
const PAISES = ['México', null, 'Colombia'];

function semilla() {
  return SENT.map((s, i) => {
    const t = new Date(Date.UTC(2026, 9, 10 + DIAS_OFFSET[i], (i * 5) % 24, 15, 0));
    return {
      id_interaccion: `I${String(i + 1).padStart(7, '0')}`,
      id_usuario: USUARIOS[i % 2].id_usuario,
      timestamp: t.toISOString().replace('.000Z', 'Z'),
      canal: CANALES[i % 2],
      tipo: i % 3 === 0 ? 'comentario' : 'mensaje',
      texto: `texto ${i + 1}`,
      tema: TEMAS[i % 3],
      sentimiento: s,
      idioma: 'es',
      pais: PAISES[i % 3],
      estado: null,
      ciudad: null,
      dispositivo: 'Android',
      longitud_texto: `texto ${i + 1}`.length,
      reacciones_recibidas: i,
      etiquetas: i % 2 === 0 ? ['arte'] : ['aviso', 'reglas'],
    };
  });
}

const VALIDA = Object.freeze({
  id_usuario: 'U000001',
  canal: 'Discord',
  tipo: 'mensaje',
  tema: 'fursuits',
  idioma: 'es',
  dispositivo: 'Web',
  texto: 'hola 🦊',
  sentimiento: 0.4567,
  timestamp: '2026-11-20T10:30:00-06:00',
  etiquetas: ['Arte', ' nueva-etiqueta ', 'arte'],
  pais: 'México',
  estado: 'Jalisco',
  ciudad: 'Guadalajara',
});

// ---------------- Utilidades HTTP ----------------
function levantar(app) {
  return new Promise((resolve) => {
    const servidor = app.listen(0, '127.0.0.1', () => {
      resolve({ servidor, base: `http://127.0.0.1:${servidor.address().port}` });
    });
  });
}

async function cuentasSimuladas() {
  const filas = [
    { id_cuenta: 1, nombre_usuario: 'admin', password_hash: await bcrypt.hash(PASS, COSTE), rol: 'admin', activo: 1 },
    { id_cuenta: 2, nombre_usuario: 'analista', password_hash: await bcrypt.hash(PASS, COSTE), rol: 'analista', activo: 1 },
  ];
  return {
    buscarPorNombre: async (n) => filas.find((f) => f.nombre_usuario === n) || null,
    registrarAcceso: async () => {},
  };
}

function crearCliente(base) {
  async function pedir(metodo, ruta, { cookie, cuerpo, crudo } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    let body;
    if (crudo !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = crudo;
    } else if (cuerpo !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(cuerpo);
    }
    const r = await fetch(`${base}${ruta}`, { method: metodo, headers, body, redirect: 'manual' });
    const texto = await r.text();
    let json = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      /* no JSON */
    }
    return { status: r.status, headers: r.headers, json };
  }
  async function login(usuario) {
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password: PASS }),
    });
    assert.equal(r.status, 200);
    return r.headers.getSetCookie().find((c) => c.startsWith('c360_token=')).split(';')[0];
  }
  return { pedir, login };
}

// ---------------- Pruebas ----------------
describe('Fase 4 · API de interacciones', () => {
  let servidor;
  let api;
  let repo;
  let eventos;
  let recibidos;
  let admin;
  let analista;

  before(async () => {
    repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte', 'aviso', 'reglas'], interacciones: semilla() });
    eventos = new EventEmitter();
    recibidos = [];
    eventos.on('interaccion', (e) => recibidos.push(e));
    const app = crearApp({ config: CONFIG, cuentas: await cuentasSimuladas(), interacciones: repo, eventos });
    let base;
    ({ servidor, base } = await levantar(app));
    api = crearCliente(base);
    admin = await api.login('admin');
    analista = await api.login('analista');
  });

  after(() => new Promise((r) => servidor.close(r)));
  beforeEach(() => {
    recibidos.length = 0;
  });

  test('401 sin sesión en todas las rutas', async () => {
    const casos = [
      ['GET', '/api/interacciones'],
      ['GET', '/api/interacciones/I0000001'],
      ['GET', '/api/etiquetas'],
      ['POST', '/api/interacciones'],
      ['PUT', '/api/interacciones/I0000001'],
      ['DELETE', '/api/interacciones/I0000001'],
      ['GET', '/api/estadisticas/resumen'],
      ['GET', '/api/estadisticas/mapa-calor'],
    ];
    for (const [m, ruta] of casos) {
      const r = await api.pedir(m, ruta, { cuerpo: m === 'POST' || m === 'PUT' ? VALIDA : undefined });
      assert.equal(r.status, 401, `${m} ${ruta}`);
      assert.ok(r.json.error);
    }
    assert.equal(recibidos.length, 0);
  });

  test('analista: lee (200) pero no escribe (403)', async () => {
    assert.equal((await api.pedir('GET', '/api/interacciones', { cookie: analista })).status, 200);
    assert.equal((await api.pedir('GET', '/api/interacciones/I0000001', { cookie: analista })).status, 200);
    assert.equal((await api.pedir('GET', '/api/etiquetas', { cookie: analista })).status, 200);
    assert.equal((await api.pedir('GET', '/api/estadisticas/resumen', { cookie: analista })).status, 200);

    const antes = repo.tabla.size;
    const post = await api.pedir('POST', '/api/interacciones', { cookie: analista, cuerpo: VALIDA });
    const put = await api.pedir('PUT', '/api/interacciones/I0000001', { cookie: analista, cuerpo: VALIDA });
    const del = await api.pedir('DELETE', '/api/interacciones/I0000001', { cookie: analista });
    for (const r of [post, put, del]) {
      assert.equal(r.status, 403);
      assert.ok(r.json.error);
    }
    assert.equal(repo.tabla.size, antes);
    assert.equal(repo.tabla.get('I0000001').tema, 'musica');
    assert.equal(recibidos.length, 0);
  });

  test('POST 201: Location, id consecutivo, campos calculados, etiquetas nuevas y evento', async () => {
    const r = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: VALIDA });
    assert.equal(r.status, 201);
    const x = r.json;
    assert.match(x.id_interaccion, /^I\d{7}$/);
    assert.equal(x.id_interaccion, 'I0000013');
    assert.equal(r.headers.get('location'), `/api/interacciones/${x.id_interaccion}`);
    assert.equal(x.timestamp, '2026-11-20T16:30:00Z', 'convertido a UTC');
    assert.equal(x.longitud_texto, 6, 'longitud en caracteres (el emoji cuenta 1)');
    assert.equal(x.sentimiento, 0.457, 'redondeado a 3 decimales');
    assert.equal(x.reacciones_recibidas, 0, 'por defecto 0');
    assert.deepEqual(x.etiquetas, ['arte', 'nueva-etiqueta'], 'normalizadas y sin duplicados');
    assert.equal(x.pais, 'México');

    const cat = await api.pedir('GET', '/api/etiquetas', { cookie: admin });
    assert.ok(cat.json.datos.some((e) => e.nombre === 'nueva-etiqueta'), 'etiqueta creada en el catálogo');

    const leido = await api.pedir('GET', `/api/interacciones/${x.id_interaccion}`, { cookie: admin });
    assert.deepEqual(leido.json, x);

    assert.equal(recibidos.length, 1);
    assert.equal(recibidos[0].operacion, 'creada');
    assert.deepEqual(recibidos[0].interaccion, x);
  });

  test('POST sin timestamp usa ahora (UTC) y sin texto deja longitud 0', async () => {
    const { timestamp, texto, ...resto } = VALIDA;
    const antes = Date.now();
    const r = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: resto });
    assert.equal(r.status, 201);
    assert.ok(Math.abs(Date.parse(r.json.timestamp) - antes) < 5000);
    assert.match(r.json.timestamp, /Z$/);
    assert.equal(r.json.texto, null);
    assert.equal(r.json.longitud_texto, 0);
  });

  test('POST concurrentes generan ids únicos', async () => {
    const respuestas = await Promise.all(
      Array.from({ length: 5 }, () => api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: VALIDA }))
    );
    const ids = respuestas.map((r) => {
      assert.equal(r.status, 201);
      return r.json.id_interaccion;
    });
    assert.equal(new Set(ids).size, 5);
    assert.equal(recibidos.length, 5);
  });

  test('PUT 200 reemplaza todo, recalcula y emite evento con el estado anterior', async () => {
    const creada = (await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: VALIDA })).json;
    recibidos.length = 0;
    const nuevo = {
      id_usuario: 'U000002',
      canal: 'Telegram',
      tipo: 'comentario',
      tema: 'musica',
      idioma: 'es',
      dispositivo: 'iOS',
      texto: 'otro texto',
      sentimiento: -0.3,
      reacciones_recibidas: 7,
      timestamp: '2026-11-21T00:00:00Z',
      etiquetas: ['aviso'],
    };
    const r = await api.pedir('PUT', `/api/interacciones/${creada.id_interaccion}`, { cookie: admin, cuerpo: nuevo });
    assert.equal(r.status, 200);
    assert.equal(r.json.id_interaccion, creada.id_interaccion);
    assert.equal(r.json.tema, 'musica');
    assert.equal(r.json.longitud_texto, 10);
    assert.equal(r.json.pais, null, 'reemplazo completo: lo omitido queda en null');
    assert.deepEqual(r.json.etiquetas, ['aviso']);

    assert.equal(recibidos.length, 1);
    assert.equal(recibidos[0].operacion, 'modificada');
    assert.deepEqual(recibidos[0].interaccion, r.json);
    assert.equal(recibidos[0].anterior.tema, 'fursuits');
  });

  test('DELETE 204, luego 404, y evento con los datos de la eliminada', async () => {
    const creada = (await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: VALIDA })).json;
    recibidos.length = 0;
    const r = await api.pedir('DELETE', `/api/interacciones/${creada.id_interaccion}`, { cookie: admin });
    assert.equal(r.status, 204);
    assert.equal(r.json, null);
    assert.equal((await api.pedir('GET', `/api/interacciones/${creada.id_interaccion}`, { cookie: admin })).status, 404);
    assert.equal((await api.pedir('DELETE', `/api/interacciones/${creada.id_interaccion}`, { cookie: admin })).status, 404);

    assert.equal(recibidos.length, 1);
    const e = recibidos[0];
    assert.equal(e.operacion, 'eliminada');
    assert.equal(e.interaccion.id_interaccion, creada.id_interaccion);
    for (const campo of ['id_usuario', 'timestamp', 'canal', 'tipo', 'tema', 'sentimiento', 'pais', 'reacciones_recibidas', 'etiquetas']) {
      assert.ok(campo in e.interaccion, `el evento incluye ${campo}`);
    }
  });

  test('404 para id con formato válido que no existe', async () => {
    for (const [m, cuerpo] of [['GET'], ['PUT', VALIDA], ['DELETE']]) {
      const r = await api.pedir(m, '/api/interacciones/I9999999', { cookie: admin, cuerpo });
      assert.equal(r.status, 404, m);
      assert.equal(r.json.error, 'Interacción no encontrada.');
    }
  });

  test('400 para id con formato raro', async () => {
    for (const id of ['abc', 'I12a', 'i0000001', 'I', '1234567', "I1'OR'1", `I${'1'.repeat(25)}`]) {
      for (const [m, cuerpo] of [['GET'], ['PUT', VALIDA], ['DELETE']]) {
        const r = await api.pedir(m, `/api/interacciones/${encodeURIComponent(id)}`, { cookie: admin, cuerpo });
        assert.equal(r.status, 400, `${m} ${id}`);
        assert.ok(r.json.detalles);
      }
    }
  });

  test('400 por JSON mal formado o tipos incorrectos', async () => {
    const antes = repo.tabla.size;
    const mal = await api.pedir('POST', '/api/interacciones', { cookie: admin, crudo: '{"id_usuario":' });
    assert.equal(mal.status, 400);
    assert.equal(mal.json.error, 'JSON mal formado.');

    const casos = [
      [1, 2, 3],
      { ...VALIDA, sentimiento: '0.5' },
      { ...VALIDA, canal: 123 },
      { ...VALIDA, canal: undefined },
      { ...VALIDA, etiquetas: 'arte' },
      { ...VALIDA, etiquetas: ['ok', 5] },
      { ...VALIDA, reacciones_recibidas: '3' },
      { ...VALIDA, timestamp: 1700000000 },
      { ...VALIDA, pais: 52 },
      { ...VALIDA, campo_extra: 1 },
    ];
    for (const cuerpo of casos) {
      const r = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo });
      assert.equal(r.status, 400, JSON.stringify(cuerpo).slice(0, 80));
      assert.ok(r.json.error);
    }
    const conDetalles = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: { ...VALIDA, sentimiento: 'x' } });
    assert.deepEqual(conDetalles.json.detalles, [{ campo: 'sentimiento', mensaje: 'Debe ser un número.' }]);
    assert.equal(repo.tabla.size, antes);
    assert.equal(recibidos.length, 0);
  });

  test('422 por valores fuera de regla o usuario inexistente', async () => {
    const antes = repo.tabla.size;
    const casos = [
      { ...VALIDA, sentimiento: 1.5 },
      { ...VALIDA, sentimiento: -1.01 },
      { ...VALIDA, id_usuario: 'U999999' },
      { ...VALIDA, canal: '   ' },
      { ...VALIDA, canal: 'x'.repeat(31) },
      { ...VALIDA, tema: 'x'.repeat(61) },
      { ...VALIDA, idioma: 'x'.repeat(11) },
      { ...VALIDA, ciudad: 'x'.repeat(81) },
      { ...VALIDA, texto: 'x'.repeat(5001) },
      { ...VALIDA, reacciones_recibidas: -1 },
      { ...VALIDA, reacciones_recibidas: 2.5 },
      { ...VALIDA, timestamp: '2026-02-30T10:00:00Z' },
      { ...VALIDA, timestamp: '2026-11-20 10:00:00' },
      { ...VALIDA, timestamp: '2026-11-20T10:00:00' },
      { ...VALIDA, timestamp: '2040-01-01T00:00:00Z' },
      { ...VALIDA, etiquetas: [''] },
      { ...VALIDA, etiquetas: ['x'.repeat(51)] },
      { ...VALIDA, etiquetas: Array.from({ length: 21 }, (_, i) => `e${i}`) },
    ];
    for (const cuerpo of casos) {
      const r = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo });
      assert.equal(r.status, 422, JSON.stringify(cuerpo).slice(0, 100));
      assert.ok(Array.isArray(r.json.detalles));
    }
    const put = await api.pedir('PUT', '/api/interacciones/I0000001', { cookie: admin, cuerpo: { ...VALIDA, id_usuario: 'U999999' } });
    assert.equal(put.status, 422);
    assert.equal(put.json.error, 'El usuario no existe.');
    assert.equal(repo.tabla.size, antes);
    assert.equal(recibidos.length, 0);
  });

  test("privacidad: consentimiento 'no' fuerza pais/estado/ciudad a NULL (POST y PUT)", async () => {
    const r = await api.pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: { ...VALIDA, id_usuario: 'U000004' } });
    assert.equal(r.status, 201);
    assert.equal(r.json.pais, null);
    assert.equal(r.json.estado, null);
    assert.equal(r.json.ciudad, null);
    const guardada = repo.tabla.get(r.json.id_interaccion);
    assert.equal(guardada.pais, null);

    // Usuario con consentimiento 'si' -> se conserva
    const si = await api.pedir('PUT', `/api/interacciones/${r.json.id_interaccion}`, { cookie: admin, cuerpo: VALIDA });
    assert.equal(si.json.ciudad, 'Guadalajara');
    // De vuelta a un usuario sin consentimiento -> NULL otra vez
    const no = await api.pedir('PUT', `/api/interacciones/${r.json.id_interaccion}`, { cookie: admin, cuerpo: { ...VALIDA, id_usuario: 'U000004' } });
    assert.equal(no.status, 200);
    assert.deepEqual([no.json.pais, no.json.estado, no.json.ciudad], [null, null, null]);
    assert.equal(recibidos.at(-1).interaccion.pais, null, 'el evento tampoco lleva geografía');
  });

  test('rutas /api desconocidas siguen dando 404 JSON', async () => {
    const r = await api.pedir('GET', '/api/no-existe', { cookie: admin });
    assert.equal(r.status, 404);
    assert.ok(r.json.error);
    assert.equal((await api.pedir('GET', '/api/estadisticas/inventado', { cookie: admin })).status, 404);
  });
});

describe('Fase 4 · paginación y filtros', () => {
  let servidor;
  let api;
  let cookie;

  before(async () => {
    const repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte', 'aviso', 'reglas'], interacciones: semilla() });
    const app = crearApp({ config: CONFIG, cuentas: await cuentasSimuladas(), interacciones: repo, eventos: new EventEmitter() });
    let base;
    ({ servidor, base } = await levantar(app));
    api = crearCliente(base);
    cookie = await api.login('analista');
  });

  after(() => new Promise((r) => servidor.close(r)));

  const get = (q) => api.pedir('GET', `/api/interacciones${q}`, { cookie });

  test('valores por defecto, forma de la respuesta y orden descendente', async () => {
    const r = await get('');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['datos', 'limite', 'pagina', 'total']);
    assert.equal(r.json.pagina, 1);
    assert.equal(r.json.limite, 20);
    assert.equal(r.json.total, 12);
    const ts = r.json.datos.map((x) => x.timestamp);
    assert.deepEqual(ts, [...ts].sort().reverse());
    for (const x of r.json.datos) assert.ok(Array.isArray(x.etiquetas));
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('paginación', async () => {
    const p1 = await get('?limite=5&pagina=1');
    const p3 = await get('?limite=5&pagina=3');
    const p4 = await get('?limite=5&pagina=4');
    assert.equal(p1.json.datos.length, 5);
    assert.equal(p3.json.datos.length, 2);
    assert.equal(p4.json.datos.length, 0);
    assert.equal(p3.json.total, 12);
    const todos = [...p1.json.datos, ...(await get('?limite=5&pagina=2')).json.datos, ...p3.json.datos];
    assert.equal(new Set(todos.map((x) => x.id_interaccion)).size, 12);
    assert.equal((await get('?limite=100')).status, 200);
  });

  test('filtros por categoría, usuario, fechas y sentimiento', async () => {
    const tema = await get('?tema=musica');
    assert.equal(tema.json.total, 4);
    assert.ok(tema.json.datos.every((x) => x.tema === 'musica'));

    const combinado = await get('?tema=musica&canal=Telegram');
    assert.ok(combinado.json.datos.every((x) => x.tema === 'musica' && x.canal === 'Telegram'));

    const usuario = await get('?id_usuario=U000002');
    assert.equal(usuario.json.total, 6);

    const tipo = await get('?tipo=comentario');
    assert.equal(tipo.json.total, 4);

    // 'hasta' con solo fecha incluye todo ese día
    const dia = await get('?desde=2026-10-10&hasta=2026-10-10');
    assert.equal(dia.json.total, 2);
    const rango = await get('?desde=2026-10-12T00:00:00Z&hasta=2026-10-15');
    assert.equal(rango.json.total, 5);

    const sent = await get('?sentimiento_min=0.05&sentimiento_max=1');
    assert.ok(sent.json.datos.every((x) => x.sentimiento >= 0.05));
    assert.equal(sent.json.total, 5);

    // parámetros vacíos se ignoran
    const vacios = await get('?pagina=1&limite=20&tema=&canal=&tipo=&id_usuario=&desde=&hasta=&sentimiento_min=&sentimiento_max=');
    assert.equal(vacios.status, 200);
    assert.equal(vacios.json.total, 12);
  });

  test('400 por parámetros inválidos', async () => {
    for (const q of [
      '?limite=101',
      '?limite=0',
      '?limite=abc',
      '?pagina=0',
      '?pagina=-1',
      '?pagina=1.5',
      '?desde=ayer',
      '?hasta=2026-13-01',
      '?desde=2026-10-20&hasta=2026-10-10',
      '?sentimiento_min=2',
      '?sentimiento_max=x',
      '?sentimiento_min=0.5&sentimiento_max=0.1',
      '?tema=a&tema=b',
    ]) {
      const r = await get(q);
      assert.equal(r.status, 400, q);
      assert.ok(Array.isArray(r.json.detalles), q);
    }
  });
});

describe('Fase 4 · estadísticas', () => {
  let servidor;
  let api;
  let cookie;

  before(async () => {
    const repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte', 'aviso', 'reglas', 'sin-uso'], interacciones: semilla() });
    const app = crearApp({ config: CONFIG, cuentas: await cuentasSimuladas(), interacciones: repo, eventos: new EventEmitter() });
    let base;
    ({ servidor, base } = await levantar(app));
    api = crearCliente(base);
    cookie = await api.login('analista');
  });

  after(() => new Promise((r) => servidor.close(r)));

  const get = async (ind) => {
    const r = await api.pedir('GET', `/api/estadisticas/${ind}`, { cookie });
    assert.equal(r.status, 200, ind);
    return r.json;
  };

  const sumaPorcentajes = (datos) => datos.reduce((s, d) => s + d.porcentaje, 0);

  test('resumen', async () => {
    const r = await get('resumen');
    assert.deepEqual(Object.keys(r).sort(), ['sentimiento_promedio', 'total_interacciones', 'total_reacciones', 'usuarios_distintos']);
    assert.equal(r.total_interacciones, 12);
    assert.equal(r.usuarios_distintos, 2);
    assert.equal(r.total_reacciones, 66);
    const prom = SENT.reduce((a, b) => a + b, 0) / SENT.length;
    assert.equal(r.sentimiento_promedio, Math.round(prom * 1000) / 1000);
  });

  test('distribuciones por tema, canal, tipo, etiqueta y país', async () => {
    for (const ind of ['por-tema', 'por-canal', 'por-tipo', 'por-etiqueta', 'por-pais']) {
      const r = await get(ind);
      assert.equal(r.indicador, ind);
      assert.ok(Array.isArray(r.datos));
      for (const d of r.datos) {
        assert.deepEqual(Object.keys(d).sort(), ['categoria', 'porcentaje', 'total']);
        assert.equal(typeof d.total, 'number');
      }
      assert.equal(r.total, r.datos.reduce((s, d) => s + d.total, 0));
      assert.ok(Math.abs(sumaPorcentajes(r.datos) - 100) < 0.1, ind);
      const totales = r.datos.map((d) => d.total);
      assert.deepEqual(totales, [...totales].sort((a, b) => b - a), `${ind} ordenado desc`);
    }
    const tema = await get('por-tema');
    assert.deepEqual(tema.datos.map((d) => d.total), [4, 4, 4]);

    const pais = await get('por-pais');
    assert.ok(pais.datos.every((d) => d.categoria !== null), 'ignora NULL');
    assert.equal(pais.total, 8);

    const et = await get('por-etiqueta');
    assert.equal(et.datos.find((d) => d.categoria === 'sin-uso').total, 0, 'incluye etiquetas sin uso');
  });

  test('por-sentimiento con umbrales documentados', async () => {
    const r = await get('por-sentimiento');
    assert.deepEqual(r.datos.map((d) => d.categoria), ['negativo', 'neutro', 'positivo']);
    // SENT: <= -0.05 -> -0.6, -0.05, -0.9, -0.2 ; >= 0.05 -> 0.5, 0.05, 0.9, 0.2, 0.7 ; resto 0, 0.04, 0.01
    assert.deepEqual(r.datos.map((d) => d.total), [4, 3, 5]);
    assert.ok(r.umbrales.negativo && r.umbrales.neutro && r.umbrales.positivo);
    assert.equal(r.total, 12);
  });

  test('por-dia: serie continua con ceros en los huecos', async () => {
    const r = await get('por-dia');
    assert.equal(r.zona_horaria, 'UTC');
    assert.equal(r.datos.length, 10, 'del 10 al 19 de octubre');
    assert.equal(r.datos[0].fecha, '2026-10-10');
    assert.equal(r.datos.at(-1).fecha, '2026-10-19');
    assert.equal(r.datos.find((d) => d.fecha === '2026-10-11').total, 0);
    assert.equal(r.datos[0].total, 2);
    assert.equal(r.total, 12);
    for (const d of r.datos) assert.match(d.fecha, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('mapa-calor: matriz 7 x 24 en UTC', async () => {
    const r = await get('mapa-calor');
    assert.equal(r.zona_horaria, 'UTC');
    assert.equal(r.dias.length, 7);
    assert.equal(r.dias[0], 'lunes');
    assert.equal(r.horas.length, 24);
    assert.equal(r.matriz.length, 7);
    for (const fila of r.matriz) assert.equal(fila.length, 24);
    assert.equal(r.total, 12);
    // I0000001: 2026-10-10 (sábado = índice 5) a las 00:15 UTC
    assert.ok(r.matriz[5][0] >= 1);
    assert.equal(r.maximo, Math.max(...r.matriz.flat()));
  });
});
