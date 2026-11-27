'use strict';

// Bitácora de cambios y «deshacer»: lógica pura, rutas con repositorio simulado y páginas. Sin TiDB ni .env.

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');
const { planDeshacer, diferencias, resumirEntrada, OPERACIONES } = require('../src/bitacora_logica');

const RAIZ = path.join(__dirname, '..');
const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');

const COSTE = 4;
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`;
const USUARIOS = [{ id_usuario: 'U000001', consentimiento_datos: 'si' }];
const BASE = {
  id_interaccion: 'I0000001', id_usuario: 'U000001', timestamp: '2026-11-01T10:00:00Z', canal: 'Telegram', tipo: 'mensaje',
  texto: 'hola', tema: 'musica', sentimiento: 0.5, idioma: 'es', pais: 'México', estado: null, ciudad: null,
  dispositivo: 'Android', longitud_texto: 4, reacciones_recibidas: 1, etiquetas: ['arte'],
};
const NUEVA = {
  id_usuario: 'U000001', canal: 'Discord', tipo: 'mensaje', tema: 'fursuits', idioma: 'es', dispositivo: 'Web',
  texto: 'nueva', sentimiento: 0.4, timestamp: '2026-11-20T10:30:00Z', etiquetas: ['evento'], pais: 'México', estado: 'Jalisco', ciudad: 'Guadalajara',
};

describe('bitácora · lógica pura (planDeshacer)', () => {
  const snap = { ...BASE };
  test('eliminada: se restaura solo si el ID no existe', () => {
    const e = { operacion: 'eliminada', id_interaccion: 'I0000001', antes: snap, despues: null, deshecho_por: null };
    assert.deepEqual({ ...planDeshacer(e, null), datos: undefined }, { accion: 'restaurar', operacion: 'restaurada', datos: undefined });
    assert.equal(planDeshacer(e, { ...snap }).error, 'CONFLICTO');
  });
  test('creada: se anula solo si no cambió después', () => {
    const e = { operacion: 'creada', id_interaccion: 'I0000001', antes: null, despues: snap, deshecho_por: null };
    assert.equal(planDeshacer(e, { ...snap }).accion, 'eliminar');
    assert.equal(planDeshacer(e, { ...snap, canal: 'Facebook' }).error, 'CONFLICTO');
    assert.equal(planDeshacer(e, null).error, 'CONFLICTO');
  });
  test('modificada: se revierte solo si sigue como la dejó esa modificación', () => {
    const despues = { ...snap, canal: 'Facebook' };
    const e = { operacion: 'modificada', id_interaccion: 'I0000001', antes: snap, despues, deshecho_por: null };
    assert.equal(planDeshacer(e, { ...despues }).accion, 'reemplazar');
    assert.equal(planDeshacer(e, { ...despues, texto: 'otra vez' }).error, 'CONFLICTO');
    assert.equal(planDeshacer(e, { ...despues, etiquetas: ['b', 'a'] }).error, 'CONFLICTO');
  });
  test('ya deshecho, entradas de deshacer y entradas inexistentes', () => {
    assert.equal(planDeshacer({ operacion: 'eliminada', id_interaccion: 'I1', antes: snap, deshecho_por: 7 }, null).error, 'YA_DESHECHO');
    assert.equal(planDeshacer({ operacion: 'restaurada', id_interaccion: 'I1', deshecho_por: null }, null).error, 'NO_DESHACIBLE');
    assert.equal(planDeshacer(null, null).error, 'NO_ENCONTRADA');
  });
  test('resumen y diferencias', () => {
    const d = diferencias(snap, { ...snap, canal: 'Facebook', etiquetas: ['arte', 'x'] });
    assert.deepEqual(d.map((c) => c.campo), ['canal', 'etiquetas']);
    assert.equal(resumirEntrada({ operacion: 'eliminada', antes: snap, despues: null }).canal, 'Telegram');
    assert.equal(OPERACIONES.length, 6);
  });
});

describe('bitácora · API', () => {
  let servidor;
  let base;
  let repo;
  let eventos;
  let emitidos;
  let admin;
  let analista;

  async function pedir(metodo, ruta, { cookie, cuerpo } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    let body;
    if (cuerpo !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(cuerpo);
    }
    const r = await fetch(`${base}${ruta}`, { method: metodo, headers, body, redirect: 'manual' });
    const t = await r.text();
    let json = null;
    try {
      json = t ? JSON.parse(t) : null;
    } catch {
      /* sin JSON */
    }
    return { status: r.status, json };
  }
  async function login(usuario) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, password: PASS }) });
    assert.equal(r.status, 200);
    return r.headers.getSetCookie().find((c) => c.startsWith('c360_token=')).split(';')[0];
  }

  before(async () => {
    const filas = [
      { id_cuenta: 1, nombre_usuario: 'admin', password_hash: await bcrypt.hash(PASS, COSTE), rol: 'admin', activo: 1 },
      { id_cuenta: 2, nombre_usuario: 'analista', password_hash: await bcrypt.hash(PASS, COSTE), rol: 'analista', activo: 1 },
    ];
    const cuentas = { buscarPorNombre: async (n) => filas.find((f) => f.nombre_usuario === n) || null, registrarAcceso: async () => {} };
    eventos = new EventEmitter();
    emitidos = [];
    eventos.on('interaccion', (e) => emitidos.push(e));
    repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte'], interacciones: [BASE] });
    const app = crearApp({ config: { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: COSTE, limiteLogin: 1000 }, cuentas, interacciones: repo, eventos });
    await new Promise((resolve) => {
      servidor = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
    admin = await login('admin');
    analista = await login('analista');
  });
  after(() => new Promise((resolve) => servidor.close(resolve)));
  beforeEach(() => {
    emitidos.length = 0;
  });

  test('401 sin sesión en los tres endpoints', async () => {
    assert.equal((await pedir('GET', '/api/bitacora')).status, 401);
    assert.equal((await pedir('GET', '/api/bitacora/1')).status, 401);
    assert.equal((await pedir('POST', '/api/bitacora/1/deshacer')).status, 401);
  });

  test('crear, editar y eliminar quedan registrados con quién los hizo y los datos de antes y después', async () => {
    const antes = repo.bitacora.length;
    const c = await pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: NUEVA });
    assert.equal(c.status, 201);
    const id = c.json.id_interaccion;
    assert.equal((await pedir('PUT', `/api/interacciones/${id}`, { cookie: admin, cuerpo: { ...NUEVA, canal: 'Facebook' } })).status, 200);
    assert.equal((await pedir('DELETE', `/api/interacciones/${id}`, { cookie: admin })).status, 204);
    const nuevas = repo.bitacora.slice(antes);
    assert.deepEqual(nuevas.map((e) => e.operacion), ['creada', 'modificada', 'eliminada']);
    assert.ok(nuevas.every((e) => e.usuario === 'admin' && e.id_cuenta === 1 && e.id_interaccion === id));
    assert.equal(nuevas[0].antes, null);
    assert.equal(nuevas[1].antes.canal, 'Discord');
    assert.equal(nuevas[1].despues.canal, 'Facebook');
    assert.equal(nuevas[2].despues, null);
    assert.equal(nuevas[2].antes.canal, 'Facebook');
  });

  test('una escritura rechazada (422/403) no deja entrada en la bitácora', async () => {
    const antes = repo.bitacora.length;
    assert.equal((await pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: { ...NUEVA, id_usuario: 'U999999' } })).status, 422);
    assert.equal((await pedir('POST', '/api/interacciones', { cookie: analista, cuerpo: NUEVA })).status, 403);
    assert.equal((await pedir('DELETE', '/api/interacciones/I9999999', { cookie: admin })).status, 404);
    assert.equal(repo.bitacora.length, antes);
  });

  test('listar: admin y analista leen; filtros por operación e ID; 400 por parámetros inválidos', async () => {
    for (const cookie of [admin, analista]) {
      const r = await pedir('GET', '/api/bitacora', { cookie });
      assert.equal(r.status, 200);
      assert.ok(r.json.total >= 3 && r.json.datos[0].id_cambio > r.json.datos.at(-1).id_cambio, 'más reciente primero');
      assert.ok(!('antes' in r.json.datos[0]), 'la lista no trae las instantáneas completas');
    }
    const e = await pedir('GET', '/api/bitacora?operacion=eliminada', { cookie: analista });
    assert.ok(e.json.datos.length >= 1 && e.json.datos.every((x) => x.operacion === 'eliminada'));
    for (const q of ['operacion=borrada', 'id_interaccion=xx', 'pagina=0', 'limite=500']) {
      assert.equal((await pedir('GET', `/api/bitacora?${q}`, { cookie: admin })).status, 400, q);
    }
    const d = await pedir('GET', `/api/bitacora/${e.json.datos[0].id_cambio}`, { cookie: analista });
    assert.equal(d.status, 200);
    assert.ok(d.json.antes && 'despues' in d.json);
    assert.equal((await pedir('GET', '/api/bitacora/99999', { cookie: admin })).status, 404);
    assert.equal((await pedir('GET', '/api/bitacora/abc', { cookie: admin })).status, 400);
  });

  test('analista no puede deshacer (403)', async () => {
    const lista = await pedir('GET', '/api/bitacora?operacion=eliminada', { cookie: analista });
    const r = await pedir('POST', `/api/bitacora/${lista.json.datos[0].id_cambio}/deshacer`, { cookie: analista });
    assert.equal(r.status, 403);
  });

  test('deshacer una eliminación restaura la interacción con su ID, registra la acción y avisa al panel', async () => {
    const c = await pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: NUEVA });
    const id = c.json.id_interaccion;
    await pedir('DELETE', `/api/interacciones/${id}`, { cookie: admin });
    assert.equal(repo.tabla.has(id), false);
    const entrada = [...repo.bitacora].reverse().find((e) => e.operacion === 'eliminada' && e.id_interaccion === id);
    emitidos.length = 0;

    const r = await pedir('POST', `/api/bitacora/${entrada.id_cambio}/deshacer`, { cookie: admin });
    assert.equal(r.status, 200);
    assert.equal(r.json.operacion, 'restaurada');
    assert.equal(repo.tabla.get(id).canal, 'Discord');
    assert.deepEqual(repo.tabla.get(id).etiquetas, ['evento']);
    const nueva = repo.bitacora.at(-1);
    assert.equal(nueva.operacion, 'restaurada');
    assert.equal(nueva.deshace, entrada.id_cambio);
    assert.equal(nueva.usuario, 'admin');
    assert.equal(entrada.deshecho_por, nueva.id_cambio);
    assert.deepEqual(emitidos.map((e) => e.operacion), ['creada']);

    // ya deshecho: 409; y la entrada de deshacer no se puede deshacer: 422
    assert.equal((await pedir('POST', `/api/bitacora/${entrada.id_cambio}/deshacer`, { cookie: admin })).status, 409);
    assert.equal((await pedir('POST', `/api/bitacora/${nueva.id_cambio}/deshacer`, { cookie: admin })).status, 422);
  });

  test('deshacer una modificación revierte los valores; deshacer una creación la elimina; conflictos dan 409 con motivo', async () => {
    const c = await pedir('POST', '/api/interacciones', { cookie: admin, cuerpo: NUEVA });
    const id = c.json.id_interaccion;
    const entradaCreada = repo.bitacora.at(-1);
    await pedir('PUT', `/api/interacciones/${id}`, { cookie: admin, cuerpo: { ...NUEVA, texto: 'editada', canal: 'Facebook' } });
    const entradaMod = repo.bitacora.at(-1);

    // no se puede anular la creación mientras exista la modificación posterior
    const conflicto = await pedir('POST', `/api/bitacora/${entradaCreada.id_cambio}/deshacer`, { cookie: admin });
    assert.equal(conflicto.status, 409);
    assert.match(conflicto.json.error, /se modificó después de crearse/);

    emitidos.length = 0;
    const rev = await pedir('POST', `/api/bitacora/${entradaMod.id_cambio}/deshacer`, { cookie: admin });
    assert.equal(rev.status, 200);
    assert.equal(rev.json.operacion, 'revertida');
    assert.equal(repo.tabla.get(id).texto, 'nueva');
    assert.equal(repo.tabla.get(id).canal, 'Discord');
    assert.equal(emitidos[0].operacion, 'modificada');
    assert.equal(emitidos[0].anterior.canal, 'Facebook');

    emitidos.length = 0;
    const anul = await pedir('POST', `/api/bitacora/${entradaCreada.id_cambio}/deshacer`, { cookie: admin });
    assert.equal(anul.status, 200);
    assert.equal(anul.json.operacion, 'anulada');
    assert.equal(repo.tabla.has(id), false);
    assert.deepEqual(emitidos.map((e) => e.operacion), ['eliminada']);
    assert.equal((await pedir('POST', '/api/bitacora/99999/deshacer', { cookie: admin })).status, 404);
  });
});

describe('bitácora · páginas', () => {
  const html = leer('private', 'bitacora.html');
  const js = leer('public', 'js', 'bitacora.js');

  test('HTML sin código ni estilos incrustados, sin recursos externos y con los ids que usa el JS', () => {
    for (const [, attrs, cuerpo] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(attrs, /\bsrc="\/js\//);
      assert.equal(cuerpo.trim(), '');
    }
    assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son[a-z]+\s*=|(src|href)\s*=\s*"(https?:)?\/\//i);
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(id), `#${id}`);
    assert.doesNotMatch(js, /\.innerHTML\b|\beval\(|new Function\(|insertAdjacentHTML/);
  });

  test('deshacer: solo admin, con confirmación que explica el efecto, foco en Cancelar y un único POST', () => {
    assert.match(js, /estado\.esAdmin = yo\.rol === 'admin'/);
    assert.match(js, /if \(estado\.esAdmin && e\.deshacible\)/);
    assert.match(js, /if \(!estado\.esAdmin\) return;/);
    assert.match(js, /\$\('confirmar-cancelar'\)\.focus\(\)/);
    assert.equal([...js.matchAll(/method: 'POST'/g)].length, 2, 'cerrar sesión y deshacer');
    for (const t of ['¿Deshacer este cambio?', 'Deshacer cambio', 'Cancelar']) assert.ok(html.includes(t), t);
    assert.match(js, /409/);
  });

  test('las tres páginas tienen la misma navegación', () => {
    for (const f of ['dashboard.html', 'interacciones.html', 'bitacora.html']) {
      const h = leer('private', f);
      for (const enlace of ['href="/dashboard"', 'href="/interacciones"', 'href="/bitacora"']) assert.ok(h.includes(enlace), `${f}: ${enlace}`);
    }
  });

  test('esquema SQL de la bitácora y rutas de página protegidas', () => {
    const sql = leer('sql', 'schema_bitacora.sql');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS bitacora_cambios/);
    for (const col of ['id_cambio', 'usuario', 'operacion', 'id_interaccion', 'antes', 'despues', 'deshace', 'deshecho_por']) assert.ok(sql.includes(col), col);
    assert.match(leer('src', 'app.js'), /app\.get\('\/bitacora', auth\.exigirSesionPagina/);
  });
});
