'use strict';

// Cuenta del docente (lizandro.reyes) creada por el seed, con contraseña tomada de SEED_DOCENTE_PASSWORD.
// Sin base de datos: se usan las cuentas que generaría el seed sobre una tabla simulada.
// IMPORTANTE: ninguna aserción incluye el valor de la contraseña (para que no aparezca en la salida).

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');
const { crearApp } = require('../src/app');
const { cuentasSemilla, ErrorSemilla, CUENTAS } = require('../scripts/cuentas_seed');

const RAIZ = path.join(__dirname, '..');
const USUARIO = 'lizandro.reyes';

/**
 * Contraseña del docente: 1) variable de entorno del proceso; 2) la misma variable en .env (solo esa,
 * sin imprimirla); 3) si no está definida, una aleatoria que incluye `$`, `#` y puntos.
 */
function passwordDocente() {
  if (process.env.SEED_DOCENTE_PASSWORD) return { valor: process.env.SEED_DOCENTE_PASSWORD, origen: 'entorno' };
  const archivo = path.join(RAIZ, '.env');
  if (fs.existsSync(archivo)) {
    const valor = dotenv.parse(fs.readFileSync(archivo)).SEED_DOCENTE_PASSWORD;
    if (valor) return { valor, origen: '.env' };
  }
  return { valor: `Doc$HOME.${crypto.randomBytes(6).toString('hex')}#$x`, origen: 'aleatoria (variable no definida)' };
}

const DOCENTE = passwordDocente();
const ENV_BASE = Object.freeze({
  SEED_ADMIN_PASSWORD: `Adm$${crypto.randomBytes(6).toString('hex')}`,
  SEED_ANALISTA_PASSWORD: `Ana$${crypto.randomBytes(6).toString('hex')}`,
  SEED_DOCENTE_PASSWORD: DOCENTE.valor,
});

describe('seed · cuenta del docente', () => {
  test('el seed define lizandro.reyes como admin activo con la contraseña de SEED_DOCENTE_PASSWORD', (t) => {
    t.diagnostic(`contraseña del docente tomada de: ${DOCENTE.origen}`);
    const def = CUENTAS.find((c) => c.nombre === USUARIO);
    assert.ok(def, 'existe en la definición del seed');
    assert.equal(def.rol, 'admin');
    assert.equal(def.activo, 1);
    assert.equal(def.variable, 'SEED_DOCENTE_PASSWORD');

    const cuenta = cuentasSemilla(ENV_BASE).find((c) => c.nombre === USUARIO);
    assert.ok(cuenta.password === DOCENTE.valor, 'usa exactamente el valor de la variable');
    assert.deepEqual(cuentasSemilla(ENV_BASE).map((c) => c.nombre), ['admin', 'analista', USUARIO, 'inactivo']);
  });

  test('sin SEED_DOCENTE_PASSWORD, o si es corta, el seed se detiene sin mostrar valores', () => {
    const { SEED_DOCENTE_PASSWORD, ...sinDocente } = ENV_BASE;
    assert.throws(() => cuentasSemilla(sinDocente), (err) => err instanceof ErrorSemilla && /SEED_DOCENTE_PASSWORD/.test(err.message));
    for (const corta of ['', 'a$b.c']) {
      assert.throws(
        () => cuentasSemilla({ ...ENV_BASE, SEED_DOCENTE_PASSWORD: corta }),
        (err) => err instanceof ErrorSemilla && !err.message.includes('a$b.c') && !err.message.includes(ENV_BASE.SEED_ADMIN_PASSWORD)
      );
    }
    assert.throws(() => cuentasSemilla({ ...ENV_BASE, SEED_DOCENTE_PASSWORD: 'ñ'.repeat(37) }), /72 bytes/);
  });

  test('un $ (y un # entre comillas) en .env llega literal: no se interpreta como variable', () => {
    const casos = {
      "SEED_DOCENTE_PASSWORD='Pa$HOME.x#1'": 'Pa$HOME.x#1',
      'SEED_DOCENTE_PASSWORD="Pa${USER}.x$"': 'Pa${USER}.x$',
      'SEED_DOCENTE_PASSWORD=Pa$$PATH.$1': 'Pa$$PATH.$1',
    };
    for (const [linea, esperado] of Object.entries(casos)) {
      const valor = dotenv.parse(linea).SEED_DOCENTE_PASSWORD;
      assert.equal(valor, esperado, linea);
      const cuenta = cuentasSemilla({ ...ENV_BASE, SEED_DOCENTE_PASSWORD: valor }).find((c) => c.nombre === USUARIO);
      assert.equal(cuenta.password, esperado);
      assert.ok(bcrypt.compareSync(esperado, bcrypt.hashSync(cuenta.password, 4)));
    }
    // Sin comillas, # inicia un comentario: por eso se recomiendan comillas simples
    assert.equal(dotenv.parse('SEED_DOCENTE_PASSWORD=Pa$x#1').SEED_DOCENTE_PASSWORD, 'Pa$x');
  });

  test('el seed sigue actualizando el hash de cuentas existentes (ON DUPLICATE KEY UPDATE)', () => {
    const fuente = fs.readFileSync(path.join(RAIZ, 'scripts', 'crear_cuentas.js'), 'utf8');
    assert.match(fuente, /ON DUPLICATE KEY UPDATE password_hash = VALUES\(password_hash\), rol = VALUES\(rol\), activo = VALUES\(activo\)/);
  });

  test('ninguna contraseña está escrita en el código del seed ni en .env.example', () => {
    const fuentes = ['scripts/crear_cuentas.js', 'scripts/cuentas_seed.js'].map((f) => fs.readFileSync(path.join(RAIZ, f), 'utf8'));
    for (const f of fuentes) assert.ok(!f.includes(DOCENTE.valor), 'la contraseña no aparece en el código');
    const ejemplo = fs.readFileSync(path.join(RAIZ, '.env.example'), 'utf8');
    assert.match(ejemplo, /^SEED_DOCENTE_PASSWORD=$/m, '.env.example la lista vacía');
  });
});

describe('login · cuenta del docente', () => {
  let servidor;
  let base;
  const accesos = [];

  before(async () => {
    // "Tabla" cuentas tal como la dejaría el seed (coste bajo solo para acelerar la prueba)
    const filas = cuentasSemilla(ENV_BASE).map((c, i) => ({
      id_cuenta: i + 1,
      nombre_usuario: c.nombre,
      password_hash: bcrypt.hashSync(c.password, 4),
      rol: c.rol,
      activo: c.activo,
    }));
    const cuentas = {
      buscarPorNombre: async (n) => filas.find((f) => f.nombre_usuario === n) || null,
      registrarAcceso: async (id) => accesos.push(id),
    };
    const config = { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: 4 };
    const app = crearApp({ config, cuentas });
    await new Promise((r) => {
      servidor = app.listen(0, '127.0.0.1', r);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
  });

  after(() => new Promise((r) => servidor.close(r)));

  const login = (usuario, password) =>
    fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password }),
    });

  test('lizandro.reyes inicia sesión (el punto en el usuario es válido) y obtiene rol admin', async () => {
    const r = await login(USUARIO, DOCENTE.valor);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { usuario: USUARIO, rol: 'admin' });
    assert.deepEqual(accesos, [3], 'registra el acceso de su cuenta');

    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.deepEqual(await me.json(), { id: 3, usuario: USUARIO, rol: 'admin' });
  });

  test('también entra con su correo institucional (usuario + @utmetropolitana.edu.mx), sin importar mayúsculas del dominio', async () => {
    for (const entrada of [`${USUARIO}@utmetropolitana.edu.mx`, ` ${USUARIO}@UTMetropolitana.edu.mx `]) {
      const r = await login(entrada, DOCENTE.valor);
      assert.equal(r.status, 200, entrada);
      assert.deepEqual(await r.json(), { usuario: USUARIO, rol: 'admin' });
    }
    // Otro dominio no equivale al usuario
    assert.equal((await login(`${USUARIO}@gmail.com`, DOCENTE.valor)).status, 401);
    assert.equal((await login(`${USUARIO}@utmetropolitana.edu.mx`, `${DOCENTE.valor}x`)).status, 401);
  });

  test('con contraseña incorrecta recibe el 401 genérico', async () => {
    const r = await login(USUARIO, `${DOCENTE.valor}x`);
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { error: 'Usuario o contraseña incorrectos.' });
  });

  test('la validación del campo usuario acepta puntos (hasta 50 caracteres)', async () => {
    for (const usuario of ['a.b', 'nombre.apellido.segundo', `${'x.'.repeat(25)}`]) {
      const r = await login(usuario, 'cualquiera123');
      assert.equal(r.status, 401, `${usuario} pasa la validación (401 por credenciales, no 400)`);
    }
    assert.equal((await login(`${'x.'.repeat(25)}y`, 'cualquiera123')).status, 400, 'más de 50 caracteres sí es 400');
  });
});
