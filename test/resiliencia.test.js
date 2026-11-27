'use strict';

// Resiliencia ante caídas de TiDB: reintento único, 503 genérico y proceso que no se cae.
// Sin base de datos real: pool falso y repositorio simulado.

const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');
const { conReintento, envolverPool, esErrorBaseDatos } = require('../src/resiliencia');
const { crearRepoInteracciones } = require('../src/repos/interacciones');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');

const MENSAJE_503 = 'Servicio no disponible temporalmente. Inténtalo de nuevo en unos momentos.';
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución: ninguna contraseña fija en el repositorio
const CONFIG = Object.freeze({
  jwtSecret: crypto.randomBytes(32).toString('hex'),
  jwtExpira: '2h',
  produccion: false,
  bcryptCoste: 4,
  limiteLogin: 1000,
});

/** Error con la forma que produce mysql2 al perder la conexión. */
function errorDb(code, extra = {}) {
  return Object.assign(new Error(`read ${code} (host interno tidb.ejemplo:4000)`), { code, fatal: true, ...extra });
}

const silenciar = () => {
  mock.method(console, 'error', () => {});
  mock.method(console, 'warn', () => {});
};

describe('conReintento / envolverPool', () => {
  before(silenciar);
  after(() => mock.restoreAll());

  for (const code of ['ECONNRESET', 'PROTOCOL_CONNECTION_LOST', 'ETIMEDOUT']) {
    test(`reintenta una vez ante ${code}`, async () => {
      let llamadas = 0;
      const r = await conReintento(async () => {
        llamadas++;
        if (llamadas === 1) throw errorDb(code);
        return 'ok';
      });
      assert.equal(r, 'ok');
      assert.equal(llamadas, 2);
    });
  }

  test('solo un reintento: si vuelve a fallar, propaga el error', async () => {
    let llamadas = 0;
    await assert.rejects(
      conReintento(async () => {
        llamadas++;
        throw errorDb('ECONNRESET');
      }),
      { code: 'ECONNRESET' }
    );
    assert.equal(llamadas, 2);
  });

  test('no reintenta otros errores', async () => {
    for (const err of [Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }), new TypeError('x')]) {
      let llamadas = 0;
      await assert.rejects(conReintento(async () => {
        llamadas++;
        throw err;
      }));
      assert.equal(llamadas, 1);
    }
  });

  test('envolverPool reintenta query, execute y getConnection', async () => {
    const fallos = { query: 1, execute: 1, getConnection: 1 };
    const llamadas = { query: 0, execute: 0, getConnection: 0 };
    const falso = {};
    for (const m of Object.keys(fallos)) {
      falso[m] = async () => {
        llamadas[m]++;
        if (fallos[m]-- > 0) throw errorDb('PROTOCOL_CONNECTION_LOST');
        return m;
      };
    }
    const pool = envolverPool(falso, { alReintentar: () => {} });
    assert.equal(await pool.query('SELECT 1'), 'query');
    assert.equal(await pool.execute('SELECT 1'), 'execute');
    assert.equal(await pool.getConnection(), 'getConnection');
    assert.deepEqual(llamadas, { query: 2, execute: 2, getConnection: 2 });
  });

  test('esErrorBaseDatos distingue errores de la base de los demás', () => {
    assert.ok(esErrorBaseDatos(errorDb('ECONNRESET')));
    assert.ok(esErrorBaseDatos({ code: 'ECONNREFUSED' }));
    assert.ok(esErrorBaseDatos({ code: 'ER_LOCK_WAIT_TIMEOUT', sqlState: 'HY000' }));
    assert.ok(esErrorBaseDatos({ code: 'X', fatal: true }));
    assert.ok(!esErrorBaseDatos(new TypeError('x')));
    assert.ok(!esErrorBaseDatos({ status: 400, type: 'entity.parse.failed' }));
    assert.ok(!esErrorBaseDatos(null));
  });
});

describe('repositorio real sobre un pool falso (sin base de datos)', () => {
  before(silenciar);
  after(() => mock.restoreAll());

  const FILA = {
    id_interaccion: 'I0000001',
    id_usuario: 'U000001',
    timestamp: new Date('2026-10-10T00:15:00Z'),
    canal: 'Telegram',
    tipo: 'mensaje',
    texto: 'hola',
    tema: 'musica',
    sentimiento: '0.500',
    idioma: 'es',
    pais: null,
    estado: null,
    ciudad: null,
    dispositivo: 'Android',
    longitud_texto: 4,
    reacciones_recibidas: 0,
  };

  function conexionFalsa({ fallaBegin = false, fallaDelete = false } = {}) {
    const c = { destruida: false, liberada: false, confirmada: false, deshecha: false };
    Object.assign(c, {
      async beginTransaction() {
        if (fallaBegin) throw errorDb('ECONNRESET');
      },
      async execute(sql) {
        if (sql.startsWith('SELECT')) return [[{ ...FILA }]];
        if (fallaDelete && sql.startsWith('DELETE FROM interacciones')) throw errorDb('ECONNRESET');
        return [{ affectedRows: 1 }];
      },
      async query() {
        return [[]];
      },
      async commit() {
        c.confirmada = true;
      },
      async rollback() {
        c.deshecha = true;
      },
      release() {
        c.liberada = true;
      },
      destroy() {
        c.destruida = true;
      },
    });
    return c;
  }

  test('lectura: un ECONNRESET se reintenta y la consulta responde', async () => {
    let llamadas = 0;
    const pool = envolverPool(
      {
        async execute() {
          llamadas++;
          if (llamadas === 1) throw errorDb('ECONNRESET');
          return [[{ id_usuario: 'U000001', consentimiento_datos: 'si' }]];
        },
      },
      { alReintentar: () => {} }
    );
    const repo = crearRepoInteracciones(pool);
    assert.deepEqual(await repo.obtenerUsuario('U000001'), { id_usuario: 'U000001', consentimiento_datos: 'si' });
    assert.equal(llamadas, 2);
  });

  test('transacción: conexión muerta al iniciar se descarta y se usa otra', async () => {
    const conexiones = [conexionFalsa({ fallaBegin: true }), conexionFalsa()];
    let i = 0;
    const repo = crearRepoInteracciones(envolverPool({ getConnection: async () => conexiones[i++] }));
    const eliminada = await repo.eliminar('I0000001');
    assert.equal(eliminada.id_interaccion, 'I0000001');
    assert.equal(conexiones[0].destruida, true, 'la conexión muerta no vuelve al pool');
    assert.equal(conexiones[0].liberada, false);
    assert.equal(conexiones[1].confirmada, true);
    assert.equal(conexiones[1].liberada, true);
  });

  test('transacción: caída a mitad NO se reintenta (no duplica escrituras) y la conexión se descarta', async () => {
    const conexiones = [conexionFalsa({ fallaDelete: true }), conexionFalsa()];
    let i = 0;
    const repo = crearRepoInteracciones(envolverPool({ getConnection: async () => conexiones[i++] }));
    await assert.rejects(repo.eliminar('I0000001'), { code: 'ECONNRESET' });
    assert.equal(i, 1, 'no pidió una segunda conexión');
    assert.equal(conexiones[0].confirmada, false);
    assert.equal(conexiones[0].destruida, true);
    assert.equal(conexiones[0].liberada, false);
  });
});

describe('la app responde 503 genérico y sigue viva cuando falla la base', () => {
  let servidor;
  let base;
  let estado;
  let recibidos;
  let cookie;

  before(async () => {
    silenciar();
    estado = { cuentasFalla: false, fallo: null };
    const hash = await bcrypt.hash(PASS, 4);
    const cuentas = {
      async buscarPorNombre(n) {
        if (estado.cuentasFalla) throw errorDb('ECONNRESET');
        return n === 'admin' ? { id_cuenta: 1, nombre_usuario: 'admin', password_hash: hash, rol: 'admin', activo: 1 } : null;
      },
      async registrarAcceso() {},
    };

    // Repositorio simulado al que se le puede inyectar un fallo por método
    const simulado = crearRepoSimulado({
      usuarios: [{ id_usuario: 'U000001', consentimiento_datos: 'si' }],
      interacciones: [],
    });
    const repo = {};
    for (const [nombre, fn] of Object.entries(simulado)) {
      if (typeof fn !== 'function') continue;
      repo[nombre] = async (...args) => {
        if (estado.fallo && estado.fallo.metodo === nombre) throw estado.fallo.error;
        return fn(...args);
      };
    }

    const eventos = new EventEmitter();
    recibidos = [];
    eventos.on('interaccion', (e) => recibidos.push(e));
    const app = crearApp({ config: CONFIG, cuentas, interacciones: repo, eventos });
    await new Promise((r) => {
      servidor = app.listen(0, '127.0.0.1', r);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;

    const r = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: 'admin', password: PASS }),
    });
    cookie = r.headers.getSetCookie()[0].split(';')[0];
  });

  after(async () => {
    await new Promise((r) => servidor.close(r));
    mock.restoreAll();
  });

  async function comprobar503(r) {
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '5');
    const texto = await r.text();
    assert.deepEqual(JSON.parse(texto), { error: MENSAJE_503 });
    for (const fuga of ['ECONNRESET', 'PROTOCOL', 'ETIMEDOUT', 'tidb', 'host', 'stack', 'ER_']) {
      assert.ok(!texto.includes(fuga), `la respuesta no debe contener "${fuga}"`);
    }
  }

  test('login con ECONNRESET (fatal) -> 503 genérico; el proceso sigue y el siguiente login funciona', async () => {
    estado.cuentasFalla = true;
    const login = () =>
      fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: 'admin', password: PASS }),
      });
    await comprobar503(await login());
    estado.cuentasFalla = false;
    assert.equal((await login()).status, 200);
    assert.equal((await fetch(`${base}/login`)).status, 200);
  });

  test('consultas y estadísticas con la base caída -> 503', async () => {
    const casos = [
      ['listar', '/api/interacciones', errorDb('PROTOCOL_CONNECTION_LOST')],
      ['obtener', '/api/interacciones/I0000001', errorDb('ETIMEDOUT')],
      ['listarEtiquetas', '/api/etiquetas', errorDb('ECONNREFUSED')],
      ['resumen', '/api/estadisticas/resumen', errorDb('ECONNRESET')],
      ['mapaCalor', '/api/estadisticas/mapa-calor', Object.assign(new Error('Lock wait timeout'), { code: 'ER_LOCK_WAIT_TIMEOUT', sqlState: 'HY000', sqlMessage: 'detalle interno' })],
    ];
    for (const [metodo, ruta, error] of casos) {
      estado.fallo = { metodo, error };
      await comprobar503(await fetch(`${base}${ruta}`, { headers: { Cookie: cookie } }));
    }
    estado.fallo = null;
    assert.equal((await fetch(`${base}/api/interacciones`, { headers: { Cookie: cookie } })).status, 200);
  });

  test('escritura con la base caída -> 503 y no se emite evento', async () => {
    estado.fallo = { metodo: 'crear', error: errorDb('ECONNRESET') };
    const r = await fetch(`${base}/api/interacciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        id_usuario: 'U000001', canal: 'Discord', tipo: 'mensaje', tema: 'musica',
        idioma: 'es', dispositivo: 'Web', sentimiento: 0.1,
      }),
    });
    await comprobar503(r);
    assert.equal(recibidos.length, 0);
    estado.fallo = null;
  });

  test('un error que no es de base de datos sigue siendo 500 genérico', async () => {
    estado.fallo = { metodo: 'obtener', error: new TypeError('fallo de programación con detalle') };
    const r = await fetch(`${base}/api/interacciones/I0000001`, { headers: { Cookie: cookie } });
    assert.equal(r.status, 500);
    const texto = await r.text();
    assert.deepEqual(JSON.parse(texto), { error: 'Error interno del servidor.' });
    assert.ok(!texto.includes('detalle'));
    estado.fallo = null;
  });
});
