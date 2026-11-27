'use strict';

// Pruebas de autenticación con una base simulada en memoria.
// No se conecta a TiDB ni lee .env.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { crearApp } = require('../src/app');
const { crearAuth } = require('../src/auth');

const COSTE = 4; // coste bajo solo para acelerar las pruebas
const CONFIG = Object.freeze({
  jwtSecret: crypto.randomBytes(32).toString('hex'),
  jwtExpira: '2h',
  produccion: false,
  bcryptCoste: COSTE,
});

const PASS_ADMIN = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución
const PASS_ANALISTA = `Bb2#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución

function crearCuentasSimuladas() {
  const filas = [
    { id_cuenta: 1, nombre_usuario: 'admin', password_hash: bcrypt.hashSync(PASS_ADMIN, COSTE), rol: 'admin', activo: 1 },
    { id_cuenta: 2, nombre_usuario: 'analista', password_hash: bcrypt.hashSync(PASS_ANALISTA, COSTE), rol: 'analista', activo: 1 },
    { id_cuenta: 3, nombre_usuario: 'inactivo', password_hash: bcrypt.hashSync(PASS_ANALISTA, COSTE), rol: 'analista', activo: 0 },
  ];
  const accesos = [];
  return {
    accesos,
    async buscarPorNombre(nombre) {
      return filas.find((f) => f.nombre_usuario === nombre) || null;
    },
    async registrarAcceso(id) {
      accesos.push(id);
    },
  };
}

async function levantar(app) {
  return new Promise((resolve) => {
    const servidor = app.listen(0, '127.0.0.1', () => {
      const { port } = servidor.address();
      resolve({ servidor, base: `http://127.0.0.1:${port}` });
    });
  });
}

function login(base, usuario, password) {
  return fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario, password }),
  });
}

/** Devuelve "c360_token=..." a partir de la respuesta, o null. */
function cookieDe(resp) {
  const sc = resp.headers.getSetCookie().find((c) => c.startsWith('c360_token='));
  return sc ? sc.split(';')[0] : null;
}

function tokenDe(cookie) {
  return cookie.slice('c360_token='.length);
}

describe('autenticación Community360', () => {
  let servidor;
  let base;
  let cuentas;

  before(async () => {
    cuentas = crearCuentasSimuladas();
    // Límite alto aquí para no interferir; el límite real (10) se prueba en su propio bloque.
    const config = { ...CONFIG, limiteLogin: 1000 };
    ({ servidor, base } = await levantar(crearApp({ config, cuentas })));
  });

  after(() => new Promise((r) => servidor.close(r)));

  test('login correcto: cookie HttpOnly + SameSite=Strict y registra acceso', async () => {
    const resp = await login(base, 'admin', PASS_ADMIN);
    assert.equal(resp.status, 200);
    assert.deepEqual(await resp.json(), { usuario: 'admin', rol: 'admin' });

    const setCookie = resp.headers.getSetCookie().find((c) => c.startsWith('c360_token='));
    assert.ok(setCookie, 'debe emitir la cookie c360_token');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.doesNotMatch(setCookie, /Secure/i, 'en desarrollo no lleva Secure');
    assert.ok(cuentas.accesos.includes(1), 'debe registrar el acceso de la cuenta 1');

    const payload = jwt.verify(tokenDe(cookieDe(resp)), CONFIG.jwtSecret, { algorithms: ['HS256'] });
    assert.equal(payload.sub, '1');
    assert.equal(payload.usr, 'admin');
    assert.equal(payload.rol, 'admin');
    assert.ok(payload.jti);
    assert.ok(payload.exp - payload.iat === 2 * 60 * 60);
  });

  test('401 idéntico para contraseña mala, usuario inexistente y cuenta inactiva', async () => {
    const respuestas = await Promise.all([
      login(base, 'admin', 'contraseña-mala'),
      login(base, 'no_existe', 'loquesea123'),
      login(base, 'inactivo', PASS_ANALISTA),
    ]);
    const cuerpos = [];
    for (const r of respuestas) {
      assert.equal(r.status, 401);
      assert.equal(cookieDe(r), null, 'no debe emitir cookie');
      cuerpos.push(await r.text());
    }
    assert.equal(cuerpos[0], cuerpos[1]);
    assert.equal(cuerpos[1], cuerpos[2]);
    assert.deepEqual(JSON.parse(cuerpos[0]), { error: 'Usuario o contraseña incorrectos.' });
    assert.ok(!cuentas.accesos.includes(3), 'no registra acceso de la cuenta inactiva');
  });

  test('400 por entradas inválidas', async () => {
    const casos = [
      {},
      { usuario: 'admin' },
      { password: PASS_ADMIN },
      { usuario: '', password: PASS_ADMIN },
      { usuario: '   ', password: PASS_ADMIN },
      { usuario: 'admin', password: '' },
      { usuario: 123, password: PASS_ADMIN },
      { usuario: 'admin', password: ['x'] },
      { usuario: 'a'.repeat(51), password: PASS_ADMIN },
      { usuario: 'admin', password: 'x'.repeat(73) },
    ];
    for (const cuerpo of casos) {
      const r = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
      });
      assert.equal(r.status, 400, `esperaba 400 para ${JSON.stringify(cuerpo).slice(0, 60)}`);
    }
    // JSON mal formado
    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"usuario":',
    });
    assert.equal(r.status, 400);
    assert.match(r.headers.get('content-type'), /json/);
  });

  test('rutas protegidas: 401 / redirección sin sesión, 200 con sesión', async () => {
    const me = await fetch(`${base}/api/auth/me`);
    assert.equal(me.status, 401);
    assert.match(me.headers.get('content-type'), /json/);

    const dash = await fetch(`${base}/dashboard`, { redirect: 'manual' });
    assert.equal(dash.status, 302);
    assert.equal(dash.headers.get('location'), '/login');

    const raiz = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(raiz.headers.get('location'), '/login');

    const pagLogin = await fetch(`${base}/login`);
    assert.equal(pagLogin.status, 200);
    assert.match(await pagLogin.text(), /Entrar/);

    const cookie = cookieDe(await login(base, 'analista', PASS_ANALISTA));
    const conSesion = { headers: { Cookie: cookie }, redirect: 'manual' };

    const me2 = await fetch(`${base}/api/auth/me`, conSesion);
    assert.equal(me2.status, 200);
    assert.deepEqual(await me2.json(), { id: 2, usuario: 'analista', rol: 'analista' });

    const dash2 = await fetch(`${base}/dashboard`, conSesion);
    assert.equal(dash2.status, 200);
    assert.match(dash2.headers.get('cache-control'), /no-store/);
    assert.match(await dash2.text(), /Cerrar sesión/);

    const login2 = await fetch(`${base}/login`, conSesion);
    assert.equal(login2.status, 302);
    assert.equal(login2.headers.get('location'), '/dashboard');

    const raiz2 = await fetch(`${base}/`, conSesion);
    assert.equal(raiz2.headers.get('location'), '/dashboard');
  });

  test('no se sirven archivos privados ni sensibles', async () => {
    const cookie = cookieDe(await login(base, 'admin', PASS_ADMIN));
    const rutas = [
      '/dashboard.html',
      '/private/dashboard.html',
      '/.env',
      '/js/../../.env',
      '/css/../../private/dashboard.html',
      '/login.html',
      '/package.json',
      '/src/app.js',
    ];
    for (const ruta of rutas) {
      for (const headers of [{}, { Cookie: cookie }]) {
        const r = await fetch(`${base}${ruta}`, { headers, redirect: 'manual' });
        assert.equal(r.status, 404, `${ruta} no debe servirse`);
      }
    }
    // Los estáticos permitidos sí se sirven
    assert.equal((await fetch(`${base}/css/estilo.css`)).status, 200);
    assert.equal((await fetch(`${base}/js/login.js`)).status, 200);
    assert.equal((await fetch(`${base}/js/dashboard.js`)).status, 200);
  });

  test('rutas /api desconocidas devuelven 404 JSON', async () => {
    const r = await fetch(`${base}/api/no-existe`);
    assert.equal(r.status, 404);
    assert.match(r.headers.get('content-type'), /json/);
  });

  test('cabeceras de seguridad de helmet (CSP sin inline)', async () => {
    const r = await fetch(`${base}/login`);
    const csp = r.headers.get('content-security-policy');
    assert.ok(csp);
    assert.match(csp, /script-src 'self'/);
    assert.equal(r.headers.get('x-powered-by'), null);
  });

  test('logout invalida el token y borra la cookie', async () => {
    const cookie = cookieDe(await login(base, 'analista', PASS_ANALISTA));
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } })).status, 200);

    const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(out.status, 200);
    const borrada = out.headers.getSetCookie().find((c) => c.startsWith('c360_token='));
    assert.ok(borrada);
    assert.match(borrada, /Expires=Thu, 01 Jan 1970/i);

    // Reutilizar el mismo token tras el logout debe fallar
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } })).status, 401);
    const dash = await fetch(`${base}/dashboard`, { headers: { Cookie: cookie }, redirect: 'manual' });
    assert.equal(dash.status, 302);
  });

  test('token alterado o firmado con otro secreto es rechazado', async () => {
    const token = tokenDe(cookieDe(await login(base, 'analista', PASS_ANALISTA)));
    const [h, p, s] = token.split('.');

    // Escalar rol sin re-firmar
    const datos = JSON.parse(Buffer.from(p, 'base64url').toString());
    datos.rol = 'admin';
    const pAlterado = Buffer.from(JSON.stringify(datos)).toString('base64url');
    const alterado = `${h}.${pAlterado}.${s}`;
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: `c360_token=${alterado}` } })).status, 401);

    // Firmado con otro secreto
    const otro = jwt.sign({ usr: 'admin', rol: 'admin' }, 'otro-secreto-'.repeat(4), {
      algorithm: 'HS256', subject: '1', jwtid: crypto.randomUUID(), expiresIn: '1h',
    });
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: `c360_token=${otro}` } })).status, 401);

    // alg "none"
    const none = jwt.sign({ usr: 'admin', rol: 'admin', sub: '1', jti: 'x' }, '', { algorithm: 'none' });
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: `c360_token=${none}` } })).status, 401);

    // Token caducado
    const caducado = jwt.sign({ usr: 'admin', rol: 'admin', exp: Math.floor(Date.now() / 1000) - 10 }, CONFIG.jwtSecret, {
      algorithm: 'HS256', subject: '1', jwtid: crypto.randomUUID(),
    });
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: `c360_token=${caducado}` } })).status, 401);

    // Basura
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { Cookie: 'c360_token=abc.def.ghi' } })).status, 401);
  });
});

describe('exigirRol', () => {
  let servidor;
  let base;
  let auth;

  before(async () => {
    auth = crearAuth(CONFIG);
    const app = express();
    app.use(cookieParser());
    app.get('/solo-admin', auth.exigirSesion, auth.exigirRol('admin'), (req, res) => res.json({ ok: true }));
    app.get('/ambos', auth.exigirSesion, auth.exigirRol('admin', 'analista'), (req, res) => res.json({ ok: true }));
    ({ servidor, base } = await levantar(app));
  });

  after(() => new Promise((r) => servidor.close(r)));

  test('403 para rol no permitido, 200 para rol permitido, 401 sin sesión', async () => {
    const tAnalista = auth.firmarToken({ id_cuenta: 2, nombre_usuario: 'analista', rol: 'analista' });
    const tAdmin = auth.firmarToken({ id_cuenta: 1, nombre_usuario: 'admin', rol: 'admin' });

    const r1 = await fetch(`${base}/solo-admin`, { headers: { Cookie: `c360_token=${tAnalista}` } });
    assert.equal(r1.status, 403);
    const r2 = await fetch(`${base}/solo-admin`, { headers: { Cookie: `c360_token=${tAdmin}` } });
    assert.equal(r2.status, 200);
    const r3 = await fetch(`${base}/ambos`, { headers: { Cookie: `c360_token=${tAnalista}` } });
    assert.equal(r3.status, 200);
    const r4 = await fetch(`${base}/solo-admin`);
    assert.equal(r4.status, 401);
  });
});

describe('límite de intentos de login', () => {
  let servidor;
  let base;

  before(async () => {
    ({ servidor, base } = await levantar(crearApp({ config: CONFIG, cuentas: crearCuentasSimuladas() })));
  });

  after(() => new Promise((r) => servidor.close(r)));

  test('el intento 11 dentro de la ventana devuelve 429', async () => {
    for (let i = 1; i <= 10; i++) {
      const r = await login(base, 'admin', `mala-${i}`);
      assert.equal(r.status, 401, `intento ${i}`);
    }
    const bloqueado = await login(base, 'admin', PASS_ADMIN);
    assert.equal(bloqueado.status, 429);
    assert.match((await bloqueado.json()).error, /Demasiados intentos/);
    assert.equal(cookieDe(bloqueado), null);
  });
});

describe('modo producción', () => {
  let servidor;
  let base;

  before(async () => {
    const config = { ...CONFIG, produccion: true };
    ({ servidor, base } = await levantar(crearApp({ config, cuentas: crearCuentasSimuladas() })));
  });

  after(() => new Promise((r) => servidor.close(r)));

  test('la cookie lleva Secure en producción', async () => {
    const r = await login(base, 'admin', PASS_ADMIN);
    const sc = r.headers.getSetCookie().find((c) => c.startsWith('c360_token='));
    assert.match(sc, /;\s*Secure/i);
  });
});
