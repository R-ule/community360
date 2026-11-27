'use strict';

// Página «Interacciones»: lista, detalle y eliminación con confirmación. Pruebas estáticas del HTML/CSS/JS
// y de la ruta protegida con una base simulada (sin TiDB, sin .env).

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');

const RAIZ = path.join(__dirname, '..');
const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');
const html = leer('private', 'interacciones.html');
const js = leer('public', 'js', 'interacciones.js');
const css = leer('public', 'css', 'interacciones.css');

describe('página Interacciones · HTML, CSS y JS', () => {
  test('sin scripts ni estilos incrustados, sin style= ni on*=, sin recursos externos', () => {
    for (const [, attrs, cuerpo] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(attrs, /\bsrc="\/js\//);
      assert.equal(cuerpo.trim(), '');
    }
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /(src|href)\s*=\s*"(https?:)?\/\//i);
  });

  test('cada id que usa el JS existe en el HTML y el JS no usa innerHTML ni eval', () => {
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(id), `#${id} existe`);
    assert.doesNotMatch(js, /\.innerHTML\b|\beval\(|new Function\(|insertAdjacentHTML/);
  });

  test('ningún color suelto: la hoja solo usa var(--…) y color-mix con variables', () => {
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });

  test('eliminar: solo con rol admin, confirmación con los datos, foco en Cancelar y DELETE solo desde ahí', () => {
    assert.match(js, /estado\.esAdmin = yo\.rol === 'admin'/);
    assert.match(js, /if \(estado\.esAdmin\) \{\s*acciones\.append\(boton\('Eliminar'/);
    assert.match(js, /if \(!estado\.esAdmin\) return;/);
    assert.match(js, /\$\('confirmar-cancelar'\)\.focus\(\)/);
    assert.equal([...js.matchAll(/method: 'DELETE'/g)].length, 1, 'un único DELETE, dentro de eliminar()');
    assert.doesNotMatch(js, /method: '(POST|PUT)'\s*,\s*credentials[^}]*interacciones/);
    for (const texto of ['¿Eliminar esta interacción?', 'no se puede deshacer', 'Eliminar definitivamente', 'Cancelar']) {
      assert.ok(html.includes(texto), texto);
    }
    // la confirmación muestra lo leído del servidor (ID, usuario, canal, tema, fecha, sentimiento, texto)
    for (const campo of ["'ID'", "'Usuario'", "'Canal'", "'Tema'", "'Fecha'", "'Sentimiento'"]) assert.ok(js.includes(campo), campo);
  });

  test('filtros: canal, tema, sentimiento con los umbrales ±0.05, usuario y fechas; paginación de 20', () => {
    for (const id of ['f-canal', 'f-tema', 'f-sentimiento', 'f-usuario', 'f-desde', 'f-hasta']) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(js, /sentimiento_min', '0\.05'/);
    assert.match(js, /sentimiento_max', '-0\.05'/);
    assert.match(js, /const LIMITE = 20;/);
    assert.match(js, /AbortController/);
  });

  test('accesibilidad: tabla con caption y th scope, diálogos nativos con título, regiones con aria-live', () => {
    assert.match(html, /<caption class="solo-lector">/);
    assert.ok((html.match(/<th scope="col">/g) || []).length >= 8);
    assert.equal((html.match(/<dialog\b[^>]*aria-labelledby=/g) || []).length, 2);
    assert.match(html, /id="resumen"[^>]*aria-live="polite"/);
  });

  test('el dashboard y esta página se enlazan entre sí', () => {
    assert.match(leer('private', 'dashboard.html'), /<a href="\/interacciones">Interacciones<\/a>/);
    assert.match(html, /<a href="\/dashboard">Panel<\/a>/);
    assert.match(html, /aria-current="page">Interacciones/);
  });
});

describe('página Interacciones · ruta protegida', () => {
  const COSTE = 4;
  const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`;
  const cuentas = {
    async buscarPorNombre(n) {
      return n === 'analista'
        ? { id_cuenta: 2, nombre_usuario: 'analista', password_hash: bcrypt.hashSync(PASS, COSTE), rol: 'analista', activo: 1 }
        : null;
    },
    async registrarAcceso() {},
  };
  let servidor;
  let base;

  before(async () => {
    const app = crearApp({ config: { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: COSTE }, cuentas });
    await new Promise((resolve) => {
      servidor = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
  });
  after(() => new Promise((resolve) => servidor.close(resolve)));

  test('sin sesión redirige a /login; con sesión sirve la página sin caché; el HTML no es público', async () => {
    const sin = await fetch(`${base}/interacciones`, { redirect: 'manual' });
    assert.equal(sin.status, 302);
    assert.equal(sin.headers.get('location'), '/login');

    const l = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: 'analista', password: PASS }),
    });
    assert.equal(l.status, 200);
    const cookie = l.headers.getSetCookie().find((c) => c.startsWith('c360_token=')).split(';')[0];
    const con = await fetch(`${base}/interacciones`, { headers: { Cookie: cookie } });
    assert.equal(con.status, 200);
    assert.equal(con.headers.get('cache-control'), 'no-store');
    assert.match(await con.text(), /Community360 · Interacciones/);

    for (const ruta of ['/interacciones.html', '/private/interacciones.html', '/css/../../private/interacciones.html']) {
      assert.equal((await fetch(`${base}${ruta}`, { redirect: 'manual' })).status, 404, ruta);
    }
    assert.equal((await fetch(`${base}/js/interacciones.js`)).status, 200);
    assert.equal((await fetch(`${base}/css/interacciones.css`)).status, 200);
  });
});
