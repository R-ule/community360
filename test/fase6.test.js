'use strict';

// Fase 6 · endpoints "Para decidir" y dashboard final (sin base de datos: repositorio simulado).

const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');
const { crearRepoInteracciones } = require('../src/repos/interacciones');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');

const RAIZ = path.join(__dirname, '..');
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución: ninguna contraseña fija en el repositorio
const UN_DIA = 24 * 60 * 60 * 1000;
const MENSAJE_503 = 'Servicio no disponible temporalmente. Inténtalo de nuevo en unos momentos.';

// ---------------- Datos simulados ----------------
const USUARIOS = [
  { id_usuario: 'U000001', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000002', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000003', consentimiento_datos: 'si', pais: 'México', estado: 'Jalisco' },
  { id_usuario: 'U000004', consentimiento_datos: 'no', pais: null, estado: null },
  { id_usuario: 'U000005', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000006', consentimiento_datos: 'si', pais: 'Chile', estado: 'Santiago' },
  { id_usuario: 'U000007', consentimiento_datos: 'no', pais: 'Perú', estado: 'Lima' }, // dato heredado: NO debe contarse
  { id_usuario: 'U000008', consentimiento_datos: 'si', pais: 'Colombia', estado: 'Antioquia' },
  { id_usuario: 'U000009', consentimiento_datos: 'si', pais: 'Colombia', estado: 'Antioquia' },
  { id_usuario: 'U000010', consentimiento_datos: 'si', pais: 'Colombia', estado: 'Antioquia' },
  { id_usuario: 'U000011', consentimiento_datos: 'si', pais: 'México', estado: null }, // sin estado: no cuenta
];
// Última interacción de cada usuario activo (días atrás). U000005…U000011 nunca han interactuado.
const ULTIMA = { U000001: 5, U000002: 40, U000003: 31, U000004: 2 };
const ACTIVOS = Object.keys(ULTIMA);
const TEMAS = [
  ['arte_comisiones', [-0.5, -0.4, -0.3, -0.2, -0.1, 0.1, 0.2, 0.3, 0.4, 0.5]], // 5/10 = 50 %
  ['videojuegos', [-0.5, -0.2, -0.06, -0.05, 0.3, 0.1]], // −0.05 NO es negativa: 3/6 = 50 %
  ['musica', [-0.9, -0.9, 0.1, 0.2, 0.3]], // 2/5 = 40 %
  ['memes_humor', [-0.9, -0.8, -0.7, -0.6]], // 4 interacciones: se ignora (< 5)
];

function semilla() {
  const ahora = Date.now();
  const filas = [];
  let n = 0;
  for (const [tema, sentimientos] of TEMAS) {
    for (const s of sentimientos) {
      const usuario = ACTIVOS[n % ACTIVOS.length];
      n++;
      filas.push({
        id_interaccion: `I${String(n).padStart(7, '0')}`,
        id_usuario: usuario,
        timestamp: new Date(ahora - ULTIMA[usuario] * UN_DIA).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        canal: 'Telegram', tipo: 'mensaje', texto: 'x', tema, sentimiento: s, idioma: 'es',
        pais: null, estado: null, ciudad: null, dispositivo: 'Web', longitud_texto: 1, reacciones_recibidas: 0, etiquetas: [],
      });
    }
  }
  return filas;
}

const ENDPOINTS = ['/api/estadisticas/usuarios-en-riesgo', '/api/estadisticas/temas-criticos', '/api/estadisticas/por-estado'];
const METODO_REPO = {
  '/api/estadisticas/usuarios-en-riesgo': 'usuariosEnRiesgo',
  '/api/estadisticas/temas-criticos': 'temasCriticos',
  '/api/estadisticas/por-estado': 'porEstado',
};

describe('Fase 6 · endpoints "Para decidir"', () => {
  let servidor;
  let base;
  let admin;
  let analista;
  const fallo = { metodo: null };

  before(async () => {
    mock.method(console, 'error', () => {});
    const simulado = crearRepoSimulado({ usuarios: USUARIOS, interacciones: semilla() });
    const repo = {};
    for (const [nombre, fn] of Object.entries(simulado)) {
      if (typeof fn !== 'function') continue;
      repo[nombre] = async (...args) => {
        if (fallo.metodo === nombre) throw Object.assign(new Error('read ECONNRESET (tidb interno)'), { code: 'ECONNRESET', fatal: true });
        return fn(...args);
      };
    }
    const hash = await bcrypt.hash(PASS, 4);
    const filas = [
      { id_cuenta: 1, nombre_usuario: 'admin', password_hash: hash, rol: 'admin', activo: 1 },
      { id_cuenta: 2, nombre_usuario: 'analista', password_hash: hash, rol: 'analista', activo: 1 },
    ];
    const cuentas = { buscarPorNombre: async (n) => filas.find((f) => f.nombre_usuario === n) || null, registrarAcceso: async () => {} };
    const config = { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: 4, limiteLogin: 1000 };
    const app = crearApp({ config, cuentas, interacciones: repo, eventos: new EventEmitter() });
    await new Promise((r) => {
      servidor = app.listen(0, '127.0.0.1', r);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
    const login = async (usuario) => {
      const r = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, password: PASS }),
      });
      return r.headers.getSetCookie()[0].split(';')[0];
    };
    admin = await login('admin');
    analista = await login('analista');
  });

  after(async () => {
    await new Promise((r) => servidor.close(r));
    mock.restoreAll();
  });

  const get = async (ruta, cookie, metodo = 'GET') => {
    const r = await fetch(`${base}${ruta}`, { method: metodo, headers: cookie ? { Cookie: cookie } : {} });
    const texto = await r.text();
    const esJson = /json/.test(r.headers.get('content-type') || '');
    return { status: r.status, headers: r.headers, texto, json: esJson && texto ? JSON.parse(texto) : null };
  };

  test('401 sin sesión en los tres endpoints', async () => {
    for (const ruta of ENDPOINTS) {
      const r = await get(ruta);
      assert.equal(r.status, 401, ruta);
      assert.ok(r.json.error);
    }
  });

  test('admin y analista leen (200); no hay operaciones de escritura sobre ellos', async () => {
    for (const ruta of ENDPOINTS) {
      for (const cookie of [admin, analista]) {
        const r = await get(ruta, cookie);
        assert.equal(r.status, 200, ruta);
        assert.equal(r.headers.get('cache-control'), 'no-store');
      }
      assert.equal((await get(ruta, admin, 'POST')).status, 404, `${ruta} no acepta POST`);
    }
    // Contraste con una ruta de escritura: el analista sí recibe 403 allí
    const r = await fetch(`${base}/api/interacciones/I0000001`, { method: 'DELETE', headers: { Cookie: analista } });
    assert.equal(r.status, 403);
  });

  test('usuarios-en-riesgo: forma, 30 días por defecto y nunca_activos aparte', async () => {
    const { json: d } = await get('/api/estadisticas/usuarios-en-riesgo', analista);
    // Los campos originales se mantienen; `activos` y `tramos` se añadieron para el panel de detalle
    assert.deepEqual(Object.keys(d).sort(), [
      'activos', 'con_actividad', 'dias', 'en_riesgo', 'indicador', 'limite', 'nunca_activos', 'porcentaje_en_riesgo', 'referencia',
      'total_usuarios', 'tramos',
    ]);
    assert.equal(d.activos, 2, 'U000001 (5 d) y U000004 (2 d)');
    assert.deepEqual(d.tramos, [
      { desde_dias: 30, hasta_dias: 45, usuarios: 2 },
      { desde_dias: 45, hasta_dias: 60, usuarios: 0 },
      { desde_dias: 60, hasta_dias: null, usuarios: 0 },
    ]);
    assert.equal(d.tramos.reduce((s, t) => s + t.usuarios, 0), d.en_riesgo, 'los tramos suman en_riesgo');
    assert.equal(d.dias, 30);
    assert.equal(d.con_actividad, 4);
    assert.equal(d.en_riesgo, 2, 'U000002 (40 d) y U000003 (31 d)');
    assert.equal(d.porcentaje_en_riesgo, 50);
    assert.equal(d.nunca_activos, 7);
    assert.equal(d.total_usuarios, 11);
    assert.ok(Math.abs(Date.parse(d.referencia) - Date.parse(d.limite) - 30 * UN_DIA) < 1000);

    const casos = { 1: 4, 35: 1, 365: 0 };
    for (const [dias, esperado] of Object.entries(casos)) {
      const r = await get(`/api/estadisticas/usuarios-en-riesgo?dias=${dias}`, analista);
      assert.equal(r.json.dias, Number(dias));
      assert.equal(r.json.en_riesgo, esperado, `dias=${dias}`);
    }
    assert.equal((await get('/api/estadisticas/usuarios-en-riesgo?dias=', analista)).json.dias, 30, 'vacío = por defecto');

    // dias=20 -> cortes 20, 30 y 40: U000003 (31 d) cae en [30, 40) y U000002 (40 d) en ≥ 40
    const r20 = (await get('/api/estadisticas/usuarios-en-riesgo?dias=20', analista)).json;
    assert.deepEqual(r20.tramos.map((t) => [t.desde_dias, t.hasta_dias, t.usuarios]), [[20, 30, 0], [30, 40, 1], [40, null, 1]]);
    assert.equal(r20.activos + r20.en_riesgo, r20.con_actividad);
  });

  test('usuarios-en-riesgo: 400 si dias no es un entero entre 1 y 365', async () => {
    for (const q of ['0', '366', '-1', 'abc', '1.5', '1e2', '%20', '30&dias=40']) {
      const r = await get(`/api/estadisticas/usuarios-en-riesgo?dias=${q}`, admin);
      assert.equal(r.status, 400, `dias=${q}`);
      assert.equal(r.json.detalles[0].campo, 'dias');
    }
  });

  test('temas-criticos: % de negativas (< −0.05), ignora temas con < 5 y ordena por % y total', async () => {
    const { json: d } = await get('/api/estadisticas/temas-criticos', analista);
    assert.equal(d.umbral, 'sentimiento < -0.05');
    assert.equal(d.minimo_interacciones, 5);
    assert.deepEqual(d.datos, [
      { tema: 'arte_comisiones', total: 10, negativas: 5, porcentaje_negativas: 50 },
      { tema: 'videojuegos', total: 6, negativas: 3, porcentaje_negativas: 50 },
      { tema: 'musica', total: 5, negativas: 2, porcentaje_negativas: 40 },
    ]);
  });

  test('por-estado: cuenta USUARIOS con consentimiento y ubicación, agrupa grupos pequeños', async () => {
    const { json: d } = await get('/api/estadisticas/por-estado', analista);
    assert.equal(d.unidad, 'usuarios');
    assert.equal(d.total_con_ubicacion, 8, 'excluye consentimiento "no" y estado nulo');
    assert.equal(d.nota, 'Solo cuenta a quienes aceptaron compartir su ubicación.');
    assert.deepEqual(d.datos, [
      { pais: 'Colombia', estado: 'Antioquia', usuarios: 3, porcentaje: 37.5 },
      { pais: 'México', estado: 'CDMX', usuarios: 3, porcentaje: 37.5 },
      { pais: 'Otros', estado: null, usuarios: 2, porcentaje: 25 },
    ]);
    assert.ok(!d.datos.some((f) => f.pais === 'Perú'), 'el usuario sin consentimiento no aparece');
  });

  test('privacidad: ninguna respuesta expone ids ni datos personales', async () => {
    for (const ruta of ENDPOINTS) {
      const { texto } = await get(ruta, admin);
      assert.doesNotMatch(texto, /U0000\d\d|I0000\d\d\d/, `${ruta} sin ids`);
      assert.doesNotMatch(texto, /id_usuario|id_interaccion|alias|ciudad|latitud|longitud/, `${ruta} sin campos personales`);
    }
  });

  test('503 genérico si falla la base (sin filtrar detalles)', async () => {
    for (const ruta of ENDPOINTS) {
      fallo.metodo = METODO_REPO[ruta];
      const r = await get(ruta, admin);
      assert.equal(r.status, 503, ruta);
      assert.deepEqual(r.json, { error: MENSAJE_503 });
      assert.doesNotMatch(r.texto, /ECONNRESET|tidb/);
    }
    fallo.metodo = null;
    assert.equal((await get(ENDPOINTS[0], admin)).status, 200, 'se recupera');
  });

  test('sirve Chart.js local (con licencia), la hoja del panel y los módulos JS', async () => {
    const chart = await get('/vendor/chart.umd.min.js');
    assert.equal(chart.status, 200);
    assert.match(chart.headers.get('content-type'), /javascript/);
    assert.ok(fs.existsSync(path.join(RAIZ, 'public', 'vendor', 'chart.js.LICENSE.md')));
    assert.equal((await get('/css/dashboard.css')).status, 200);
    for (const js of ['dashboard.js', 'util.js', 'tiempo_real.js', 'historico.js', 'detalle.js']) {
      const r = await get(`/js/${js}`);
      assert.equal(r.status, 200, js);
      assert.match(r.headers.get('content-type'), /javascript/, `${js} con MIME de JS (requisito de los módulos ES)`);
    }
  });
});

describe('Fase 6 · repositorio real (consultas parametrizadas, pool falso)', () => {
  test('usuariosEnRiesgo envía el límite como parámetro y convierte a números', async () => {
    const llamadas = [];
    const pool = {
      query: async (sql, params) => {
        llamadas.push({ sql, params });
        return [[{ total_usuarios: '11', nunca_activos: '7', con_actividad: 4, en_riesgo: '2', tramo_1: '1', tramo_2: 0, tramo_3: '1' }]];
      },
    };
    const repo = crearRepoInteracciones(pool);
    const r = await repo.usuariosEnRiesgo(new Date('2026-10-27T22:00:00Z'), {
      medio: new Date('2026-10-12T22:00:00Z'),
      doble: new Date('2026-09-27T22:00:00Z'),
    });
    assert.deepEqual(r, { total_usuarios: 11, nunca_activos: 7, con_actividad: 4, en_riesgo: 2, tramos: [1, 0, 1] });
    assert.deepEqual(llamadas[0].params, [
      '2026-10-27 22:00:00', '2026-10-27 22:00:00', '2026-10-12 22:00:00', '2026-10-12 22:00:00', '2026-09-27 22:00:00', '2026-09-27 22:00:00',
    ]);
    assert.match(llamadas[0].sql, /u\.ultima < \?/);
  });

  test('porEstado filtra consentimiento y geografía en SQL', async () => {
    let sql = '';
    const repo = crearRepoInteracciones({ query: async (s) => { sql = s; return [[{ pais: 'México', estado: 'CDMX', total: '3' }]]; } });
    assert.deepEqual(await repo.porEstado(), [{ pais: 'México', estado: 'CDMX', total: 3 }]);
    assert.match(sql, /consentimiento_datos = 'si' AND pais IS NOT NULL AND estado IS NOT NULL/);
  });
});

describe('Fase 6 · dashboard sin scripts ni estilos incrustados (CSP)', () => {
  const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');
  const dashboard = leer('private', 'dashboard.html');
  const login = leer('public', 'login.html');
  const jsArchivos = fs.readdirSync(path.join(RAIZ, 'public', 'js')).filter((f) => f.endsWith('.js'));

  for (const [nombre, html] of [['dashboard.html', dashboard], ['login.html', login]]) {
    test(`${nombre}: sin <script> ni <style> incrustados, sin style= ni on*=, sin recursos externos`, () => {
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      assert.ok(scripts.length > 0);
      for (const [, attrs, cuerpo] of scripts) {
        assert.match(attrs, /\bsrc="\/(js|vendor)\//, 'todo script viene de /js o /vendor');
        assert.equal(cuerpo.trim(), '', 'sin código dentro de <script>');
      }
      assert.doesNotMatch(html, /<style\b/i);
      assert.doesNotMatch(html, /\sstyle\s*=/i);
      assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
      assert.doesNotMatch(html, /(src|href)\s*=\s*"(https?:)?\/\//i, 'sin CDN ni recursos de otros dominios');
      assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/i);
    });
  }

  test('dashboard: solo lectura (sin formularios ni campos de edición) y en español', () => {
    assert.doesNotMatch(dashboard, /<form\b|<input\b|<textarea\b|<select\b/i);
    assert.match(dashboard, /<html lang="es">/);
    for (const texto of ['Ahora', 'EN VIVO', 'Para decidir', 'HISTÓRICO', 'Historial', 'Cerrar sesión', 'Actualizar datos',
      '¿A quién podemos perder?', '¿Qué tema necesita moderación?', '¿Dónde hacemos un evento?',
      'Solo cuenta a quienes aceptaron compartir su ubicación.', 'Horas en UTC (la hora del centro de México es UTC − 6).',
      'Actividad por día · últimos 30 días', 'Ver por hora', 'Ver detalle', 'Menos', 'Más']) {
      assert.ok(dashboard.includes(texto), `incluye «${texto}»`);
    }
  });

  test('cada gráfica tiene role="img" y aria-label', () => {
    for (const id of ['g-temas', 'g-sentimiento', 'g-dias', 'calor', 'kpi-escala']) {
      const m = new RegExp(`id="${id}"[^>]*`).exec(dashboard);
      assert.ok(m, id);
      assert.match(m[0], /role="img"/, `${id} con role="img"`);
      assert.match(m[0], /aria-label="/, `${id} con aria-label`);
    }
    // Las barras de canal son botones (filtro): grupo etiquetado, no imagen
    const canales = new RegExp('id="canales"[^>]*').exec(dashboard)[0];
    assert.match(canales, /role="group"/);
    assert.match(canales, /aria-label="/);
  });

  test('cada id que usa el JS existe en el HTML, y el JS no usa innerHTML ni eval', () => {
    const ids = new Set([...dashboard.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const f of ['dashboard.js', 'util.js', 'tiempo_real.js', 'historico.js', 'detalle.js']) {
      const js = leer('public', 'js', f);
      for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(id), `${f}: #${id} existe en dashboard.html`);
    }
    for (const f of jsArchivos) {
      const js = leer('public', 'js', f);
      assert.doesNotMatch(js, /\.innerHTML\b|\beval\(|new Function\(/, `${f}`);
    }
    for (const seccion of ['riesgo', 'moderacion', 'evento', 'temas', 'sentimiento', 'dias', 'calor']) {
      assert.match(dashboard, new RegExp(`data-seccion="${seccion}"`), seccion);
    }
  });
});

describe('Fase 6 · ajustes de diseño del dashboard', () => {
  const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');
  const dashboard = leer('private', 'dashboard.html');
  const css = leer('public', 'css', 'dashboard.css');
  const historico = leer('public', 'js', 'historico.js');
  const detalle = leer('public', 'js', 'detalle.js');
  /** Etiqueta de apertura del elemento con ese id (o null). */
  const etiqueta = (id) => {
    const m = new RegExp(`<([a-z0-9]+)\\b[^>]*\\sid="${id}"[^>]*>`, 'i').exec(dashboard);
    return m ? { nombre: m[1].toLowerCase(), html: m[0] } : null;
  };

  test('el bloque <details> «Cómo se calcula cada métrica» ya no está (ni su CSS)', () => {
    assert.doesNotMatch(dashboard, /<details\b|<summary\b|Cómo se calcula/i);
    assert.doesNotMatch(css, /metodologia/);
    for (const nota of ['Positivo ≥ +0.05', 'interacciones con sentimiento menor a −0.05']) {
      assert.ok(dashboard.includes(nota) || historico.includes(nota), `se conserva la nota «${nota}»`);
    }
  });

  test('ya no hay tarjeta independiente del mapa de calor: va dentro de la tarjeta de actividad', () => {
    const tarjetaActividad = /<article\b[^>]*aria-labelledby="titulo-actividad"[\s\S]*?<\/article>/.exec(dashboard);
    assert.ok(tarjetaActividad, 'existe la tarjeta de actividad');
    for (const id of ['vista-dia', 'vista-hora', 'g-dias', 'calor', 'btn-vista']) {
      assert.match(tarjetaActividad[0], new RegExp(`id="${id}"`), `#${id} está dentro de la tarjeta de actividad`);
    }
    assert.equal((dashboard.match(/id="calor"/g) || []).length, 1);
  });

  test('botón de vista: <button> con texto, chevron SVG aria-hidden y aria-controls a los dos paneles', () => {
    const b = etiqueta('btn-vista');
    assert.equal(b.nombre, 'button');
    assert.match(b.html, /type="button"/);
    assert.match(b.html, /aria-controls="vista-dia vista-hora"/);
    assert.match(b.html, /class="[^"]*\bboton\b/, 'usa .boton (min-height 44px)');
    assert.match(css, /\.boton \{[^}]*min-height: 44px/);
    assert.equal(etiqueta('btn-vista-texto').html.includes('span'), true);
    assert.match(dashboard, /<span id="btn-vista-texto">Ver por hora<\/span>/);
    for (const id of ['chevron-der', 'chevron-izq']) {
      const svg = etiqueta(id);
      assert.equal(svg.nombre, 'svg', id);
      assert.match(svg.html, /aria-hidden="true"/, `${id} aria-hidden`);
    }
    assert.match(etiqueta('chevron-izq').html, /\shidden\b/, 'en la vista A solo se ve el chevron derecho');
    assert.match(dashboard, /class="puntos-vista" aria-hidden="true"/);
    assert.match(css, /\.punto-vista\.activo \{[^}]*border: 2px/, 'el punto activo no depende solo del color');
  });

  test('dos paneles: vista A visible por defecto y vista B con `hidden`; misma altura mínima', () => {
    assert.doesNotMatch(etiqueta('vista-dia').html, /\shidden\b/);
    assert.match(etiqueta('vista-hora').html, /\shidden\b/);
    assert.match(etiqueta('vista-dia').html, /data-seccion="dias"/);
    assert.match(etiqueta('vista-hora').html, /data-seccion="calor"/);
    assert.match(css, /\.vista \{[^}]*min-height: \d+px/);
    // JS: alterna `hidden`, llama a resize() al volver a la línea y usa sessionStorage dentro de try/catch
    assert.match(historico, /\$\('vista-dia'\)\.hidden = !esDia/);
    assert.match(historico, /\$\('vista-hora'\)\.hidden = esDia/);
    assert.match(historico, /graficas\.dias\.resize\(\)/);
    assert.match(historico, /try \{\s*const v = window\.sessionStorage\.getItem/);
    assert.match(historico, /try \{\s*window\.sessionStorage\.setItem/);
  });

  test('Historial: temas y sentimiento en auto-fit minmax(340px) y la actividad a todo el ancho', () => {
    assert.match(css, /\.rejilla-historial \{ grid-template-columns: repeat\(auto-fit, minmax\(min\(340px, 100%\), 1fr\)\)/);
    assert.match(css, /\.tarjeta-ancha \{ grid-column: 1 \/ -1; \}/);
    const fila1 = /<div class="rejilla rejilla-historial">([\s\S]*?)<\/div>\s*\n\s*<!-- Actividad/.exec(dashboard);
    assert.ok(fila1, 'la primera fila es una rejilla propia');
    assert.match(fila1[1], /data-seccion="temas"/);
    assert.match(fila1[1], /data-seccion="sentimiento"/);
    assert.doesNotMatch(fila1[1], /data-seccion="dias"/);
    assert.match(css, /\.calor-scroll \{ overflow-x: auto;/, 'en pantallas angostas el mapa se desplaza dentro de su contenedor');
    assert.match(historico, /\['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'\]/);
  });

  test('la línea de actividad usa tension <= 0.2', () => {
    const tensiones = [...historico.matchAll(/tension:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    assert.ok(tensiones.length > 0);
    for (const t of tensiones) assert.ok(t <= 0.2, `tension ${t}`);
  });

  test('tarjetas «Para decidir»: <button> con aria-expanded/aria-controls, chevron «Ver detalle» y panel oculto', () => {
    for (const s of ['riesgo', 'moderacion', 'evento']) {
      const b = etiqueta(`btn-${s}`);
      assert.equal(b.nombre, 'button', s);
      assert.match(b.html, /aria-expanded="false"/);
      assert.match(b.html, new RegExp(`aria-controls="panel-${s}"`));
      const p = etiqueta(`panel-${s}`);
      assert.ok(p, `panel-${s}`);
      assert.match(p.html, /\shidden\b/);
      assert.match(p.html, /role="region"/);
      assert.match(p.html, new RegExp(`aria-labelledby="btn-${s}"`));
    }
    assert.equal((dashboard.match(/class="ver-detalle">Ver detalle/g) || []).length, 3);
    // Sin botones dentro de botones (el Reintentar va fuera de la tarjeta-botón)
    for (const [, contenido] of dashboard.matchAll(/<button\b[^>]*class="tarjeta tarjeta-boton"[^>]*>([\s\S]*?)<\/button>/g)) {
      assert.doesNotMatch(contenido, /<button\b|<div\b|<p\b|<h\d\b/, 'solo contenido en línea dentro del <button>');
    }
    assert.match(css, /\.panel-detalle \{[^}]*position: absolute;[^}]*z-index: \d+;[^}]*max-height: \d+px;[^}]*overflow-y: auto;/);
  });

  test('paneles: se cierran con clic fuera, Esc (foco a la tarjeta) y al abrir otro; sin peticiones extra', () => {
    assert.match(detalle, /document\.addEventListener\('click'/);
    assert.match(detalle, /ev\.key === 'Escape'[\s\S]*?cerrar\(true\)/);
    assert.match(detalle, /if \(devolverFoco\) boton\.focus\(\)/);
    assert.match(detalle, /function abrir\(boton\) \{\s*cerrar\(false\);/, 'abrir uno cierra el anterior');
    assert.doesNotMatch(detalle, /fetch\(|obtenerJson/, 'el panel no hace peticiones al abrirse');
    // El contenido de los paneles se llena en las mismas cargas REST
    for (const id of ['riesgo-tramos', 'riesgo-resumen', 'moderacion-top', 'evento-top', 'evento-total']) {
      assert.match(historico, new RegExp(`\\$\\('${id}'\\)`), id);
    }
  });

  test('«Actualizar datos»: existe y el JS lo conecta a la recarga de TODAS las secciones', () => {
    const b = etiqueta('btn-actualizar');
    assert.equal(b.nombre, 'button');
    assert.match(b.html, /type="button"/);
    assert.match(historico, /const boton = \$\('btn-actualizar'\);/);
    assert.match(historico, /boton\.addEventListener\('click', \(\) => \{\s*clearTimeout\(temporizador\);\s*cargarTodo\(\);/);
    assert.match(historico, /Promise\.all\(Object\.keys\(SECCIONES\)\.map\(\(n\) => cargarSeccion\(n, miControl\.signal\)\)\)/, 'recarga todas las secciones');
    for (const s of ['riesgo', 'moderacion', 'evento', 'temas', 'sentimiento', 'dias', 'calor']) {
      assert.match(historico, new RegExp(`\\b${s}: cargar`), `SECCIONES incluye ${s}`);
    }
    assert.match(historico, /boton\.disabled = true;\s*boton\.setAttribute\('aria-busy', 'true'\);\s*boton\.textContent = 'Actualizando…';/);
    assert.match(historico, /ponerEstado\(t, teniaDatos \? 'desactualizado' : 'error'/, 'si falla, conserva los datos anteriores');
  });
});
