'use strict';

// Filtro global por canal (?canal=) en /api/estadisticas/*, `metricas_por_canal` del WebSocket,
// regla de muestra mínima de privacidad y tema claro del dashboard. Sin base de datos (repositorio simulado).

const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const bcrypt = require('bcryptjs');
const { WebSocket } = require('ws');
const { crearApp } = require('../src/app');
const { crearServidorTiempoReal, calcularIndicadores } = require('../src/ws');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');

const RAIZ = path.join(__dirname, '..');
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`; // aleatoria en cada ejecución: ninguna contraseña fija en el repositorio
const UN_DIA = 24 * 60 * 60 * 1000;

// ---------------- Datos simulados ----------------
const USUARIOS = [
  { id_usuario: 'U000001', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000002', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000003', consentimiento_datos: 'si', pais: 'México', estado: 'CDMX' },
  { id_usuario: 'U000004', consentimiento_datos: 'si', pais: 'México', estado: 'Jalisco' },
  { id_usuario: 'U000005', consentimiento_datos: 'si', pais: 'Colombia', estado: 'Antioquia' },
  { id_usuario: 'U000006', consentimiento_datos: 'no', pais: null, estado: null },
  { id_usuario: 'U000007', consentimiento_datos: 'si', pais: 'Chile', estado: 'Santiago' },
];

function semilla() {
  const ahora = Date.now();
  const filas = [];
  const agregar = (usuario, canal, diasAtras, tema, sentimiento, extra = {}) => {
    filas.push({
      id_interaccion: `I${String(filas.length + 1).padStart(7, '0')}`,
      id_usuario: usuario,
      timestamp: new Date(ahora - diasAtras * UN_DIA).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      canal, tipo: 'mensaje', texto: 'x', tema, sentimiento, idioma: 'es',
      pais: null, estado: null, ciudad: null, dispositivo: 'Web', longitud_texto: 1, reacciones_recibidas: 1, etiquetas: [],
      ...extra,
    });
  };
  // Telegram: 9 interacciones de videojuegos (3 negativas < −0.05; −0.05 no cuenta)
  const sTelegram = [-0.5, -0.3, 0.2, 0.1, -0.06, 0.4, 0.0, -0.05];
  const usuariosTelegram = [['U000001', 2], ['U000002', 40], ['U000003', 31], ['U000004', 5]];
  sTelegram.forEach((s, i) => {
    const [u, d] = usuariosTelegram[i % 4];
    agregar(u, 'Telegram', d, 'videojuegos', s, { pais: 'México', etiquetas: ['arte'] });
  });
  agregar('U000005', 'Telegram', 40, 'videojuegos', 0.3, { pais: 'Colombia', etiquetas: ['arte'] });
  // Facebook: 6 de música de U000005 (reciente en Facebook, viejo en Telegram), 3 negativas
  [-0.9, -0.6, -0.2, 0.3, 0.5, 0.1].forEach((s) => agregar('U000005', 'Facebook', 10, 'musica', s, { etiquetas: ['aviso'] }));
  // Discord: 2 (tema con menos de 5: no cuenta para temas críticos)
  agregar('U000006', 'Discord', 50, 'memes_humor', -0.4);
  agregar('U000007', 'Discord', 0.5, 'memes_humor', 0.2);
  return filas;
}

const ENDPOINTS = [
  'resumen', 'por-tema', 'por-canal', 'por-tipo', 'por-sentimiento', 'por-etiqueta', 'por-pais', 'por-dia', 'mapa-calor',
  'usuarios-en-riesgo', 'temas-criticos', 'por-estado',
].map((e) => `/api/estadisticas/${e}`);

describe('?canal= en /api/estadisticas/*', () => {
  let servidor;
  let base;
  let admin;
  let analista;
  let repo;
  const fallo = { activo: false };

  before(async () => {
    mock.method(console, 'error', () => {});
    const simulado = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte', 'aviso'], interacciones: semilla() });
    repo = {};
    for (const [n, fn] of Object.entries(simulado)) {
      if (typeof fn !== 'function') continue;
      repo[n] = async (...a) => {
        if (fallo.activo && n === 'canales') throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', fatal: true });
        return fn(...a);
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

  const get = async (ruta, cookie = analista) => {
    const r = await fetch(`${base}${ruta}`, { headers: cookie ? { Cookie: cookie } : {} });
    const texto = await r.text();
    return { status: r.status, json: texto ? JSON.parse(texto) : null, texto };
  };
  const q = (ruta, canal) => `${ruta}?canal=${encodeURIComponent(canal)}`;

  test('canal válido: los 12 endpoints responden 200 e indican el canal', async () => {
    for (const ruta of ENDPOINTS) {
      for (const canal of ['Telegram', 'Facebook', 'Discord']) {
        const r = await get(q(ruta, canal));
        assert.equal(r.status, 200, `${ruta} ${canal}`);
        assert.equal(r.json.canal, canal, `${ruta} indica el canal`);
      }
    }
  });

  test('canal inválido (desconocido, repetido, demasiado largo): 400 con detalle en "canal"', async () => {
    for (const ruta of ENDPOINTS) {
      for (const sufijo of ['?canal=MySpace', '?canal=telegram', '?canal=Telegram&canal=Facebook', `?canal=${'x'.repeat(31)}`]) {
        const r = await get(`${ruta}${sufijo}`);
        assert.equal(r.status, 400, `${ruta}${sufijo}`);
        assert.equal(r.json.detalles[0].campo, 'canal');
      }
    }
    // Se combina con las otras validaciones: dias inválido sigue dando 400
    assert.equal((await get('/api/estadisticas/usuarios-en-riesgo?canal=Telegram&dias=0')).status, 400);
  });

  test('canal ausente (o vacío): la respuesta no cambia y no lleva el campo "canal"', async () => {
    for (const ruta of ENDPOINTS) {
      const sin = await get(ruta);
      const vacio = await get(`${ruta}?canal=`);
      assert.equal(sin.status, 200, ruta);
      assert.ok(!('canal' in sin.json), `${ruta} sin campo canal`);
      const limpiar = (j) => JSON.stringify(j, (k, v) => (k === 'referencia' || k === 'limite' ? undefined : v));
      assert.equal(limpiar(vacio.json), limpiar(sin.json), `${ruta}: ?canal= vacío equivale a sin filtro`);
    }
    assert.equal((await get('/api/estadisticas/resumen')).json.total_interacciones, 17);
  });

  test('métricas generales recalculadas sobre el canal', async () => {
    const tg = (await get(q('/api/estadisticas/resumen', 'Telegram'))).json;
    assert.equal(tg.total_interacciones, 9);
    assert.equal(tg.usuarios_distintos, 5);
    assert.deepEqual((await get(q('/api/estadisticas/por-canal', 'Facebook'))).json.datos, [{ categoria: 'Facebook', total: 6, porcentaje: 100 }]);
    const sent = (await get(q('/api/estadisticas/por-sentimiento', 'Facebook'))).json;
    assert.equal(sent.total, 6);
    assert.deepEqual(sent.datos.map((d) => d.total), [3, 0, 3]);
    const et = (await get(q('/api/estadisticas/por-etiqueta', 'Facebook'))).json.datos;
    assert.deepEqual(Object.fromEntries(et.map((d) => [d.categoria, d.total])), { aviso: 6, arte: 0 });
    assert.equal((await get(q('/api/estadisticas/por-pais', 'Facebook'))).json.total, 0, 'Facebook no tiene país en sus interacciones');
    assert.equal((await get(q('/api/estadisticas/por-dia', 'Discord'))).json.total, 2);
    assert.equal((await get(q('/api/estadisticas/mapa-calor', 'Telegram'))).json.total, 9);
    const temas = (await get(q('/api/estadisticas/por-tema', 'Discord'))).json;
    assert.deepEqual(temas.datos.map((d) => [d.categoria, d.porcentaje]), [['memes_humor', 100]], 'proporciones sobre el canal');
  });

  test('usuarios en riesgo con canal: actividad y última interacción EN ese canal', async () => {
    const tg = (await get(q('/api/estadisticas/usuarios-en-riesgo', 'Telegram'))).json;
    assert.equal(tg.con_actividad, 5);
    assert.equal(tg.en_riesgo, 3, 'U000002 (40 d), U000003 (31 d) y U000005 (40 d en Telegram)');
    assert.equal(tg.nunca_activos, 2, 'sin interacciones en Telegram');
    assert.equal(tg.tramos.reduce((s, t) => s + t.usuarios, 0), tg.en_riesgo);
    const todos = (await get('/api/estadisticas/usuarios-en-riesgo')).json;
    assert.equal(todos.con_actividad, 7);
    assert.equal(todos.en_riesgo, 3, 'U000005 no está en riesgo en general: su última interacción fue en Facebook hace 10 d');
    const dc = (await get(q('/api/estadisticas/usuarios-en-riesgo', 'Discord'))).json;
    assert.deepEqual([dc.con_actividad, dc.en_riesgo, dc.porcentaje_en_riesgo], [2, 1, 50]);
  });

  test('temas críticos con canal: solo interacciones del canal y mínimo 5 por tema', async () => {
    const tg = (await get(q('/api/estadisticas/temas-criticos', 'Telegram'))).json;
    assert.deepEqual(tg.datos, [{ tema: 'videojuegos', total: 9, negativas: 3, porcentaje_negativas: 33.3 }]);
    const fb = (await get(q('/api/estadisticas/temas-criticos', 'Facebook'))).json;
    assert.deepEqual(fb.datos, [{ tema: 'musica', total: 6, negativas: 3, porcentaje_negativas: 50 }]);
    assert.deepEqual((await get(q('/api/estadisticas/temas-criticos', 'Discord'))).json.datos, [], 'Discord no llega a 5 por tema');
  });

  test('por-estado con canal: usuarios con consentimiento y ubicación que interactuaron en el canal, con países', async () => {
    const tg = (await get(q('/api/estadisticas/por-estado', 'Telegram'))).json;
    assert.equal(tg.total_con_ubicacion, 5);
    assert.equal(tg.muestra_insuficiente, false);
    assert.deepEqual(tg.datos, [
      { pais: 'México', estado: 'CDMX', usuarios: 3, porcentaje: 60 },
      { pais: 'Otros', estado: null, usuarios: 2, porcentaje: 40 },
    ]);
    assert.deepEqual(tg.paises, [
      { pais: 'México', usuarios: 4, porcentaje: 80 },
      { pais: 'Otros', usuarios: 1, porcentaje: 20 },
    ]);
    const todos = (await get('/api/estadisticas/por-estado')).json;
    assert.equal(todos.total_con_ubicacion, 6, 'excluye al usuario sin consentimiento');
    assert.deepEqual(todos.paises.map((p) => [p.pais, p.usuarios]), [['México', 4], ['Otros', 2]]);
    // Ningún grupo publicado (salvo «Otros») tiene menos de 3 usuarios
    for (const r of [tg, todos]) {
      for (const g of [...r.datos, ...r.paises]) if (g.pais !== 'Otros') assert.ok(g.usuarios >= 3);
    }
  });

  test('muestra mínima: si el grupo completo tiene menos de 3 usuarios no se publica ningún reparto', async () => {
    const dc = (await get(q('/api/estadisticas/por-estado', 'Discord'))).json;
    assert.equal(dc.total_con_ubicacion, 1, 'solo U000007 tiene consentimiento y ubicación en Discord');
    assert.equal(dc.muestra_insuficiente, true);
    assert.equal(dc.mensaje, 'Muestra insuficiente para proteger la privacidad.');
    assert.deepEqual(dc.datos, []);
    assert.deepEqual(dc.paises, []);
    assert.doesNotMatch(JSON.stringify(dc), /Chile|Santiago|U0000/);
  });

  test('401 sin sesión con canal; analista lee; 503 si falla el catálogo', async () => {
    assert.equal((await get(q('/api/estadisticas/resumen', 'Telegram'), null)).status, 401);
    assert.equal((await get(q('/api/estadisticas/resumen', 'Telegram'), analista)).status, 200);
    fallo.activo = true;
    const r = await get(q('/api/estadisticas/resumen', 'Telegram'), admin);
    fallo.activo = false;
    assert.equal(r.status, 503);
    assert.doesNotMatch(r.texto, /ECONNRESET/);
  });
});

describe('WebSocket · metricas_por_canal en `indicadores`', () => {
  test('calcularIndicadores agrega { canal: { total, sentimiento_promedio, ultimas_24h } } y conserva por_canal', async () => {
    const repo = crearRepoSimulado({ usuarios: USUARIOS, interacciones: semilla() });
    const d = await calcularIndicadores(repo);
    assert.deepEqual(Object.keys(d.metricas_por_canal).sort(), ['Discord', 'Facebook', 'Telegram']);
    assert.deepEqual(d.metricas_por_canal.Discord, { total: 2, sentimiento_promedio: -0.1, ultimas_24h: 1 });
    assert.equal(d.metricas_por_canal.Telegram.total, 9);
    assert.equal(d.metricas_por_canal.Telegram.ultimas_24h, 0);
    assert.equal(d.metricas_por_canal.Facebook.sentimiento_promedio, Math.round((-0.8 / 6) * 1000) / 1000);
    // Compatibilidad con la Fase 5: `por_canal` sigue siendo el arreglo [{categoria, total}]
    assert.ok(Array.isArray(d.por_canal));
    assert.deepEqual(d.por_canal[0], { categoria: 'Telegram', total: 9 });
    const suma = Object.values(d.metricas_por_canal).reduce((s, m) => s + m.total, 0);
    assert.equal(suma, d.total_interacciones);
  });

  test('el snapshot por WebSocket incluye metricas_por_canal (los eventos se siguen enviando a todos)', async () => {
    mock.method(console, 'error', () => {});
    const repo = crearRepoSimulado({ usuarios: USUARIOS, interacciones: semilla() });
    const hash = await bcrypt.hash(PASS, 4);
    const cuentas = {
      buscarPorNombre: async (n) => (n === 'analista' ? { id_cuenta: 2, nombre_usuario: 'analista', password_hash: hash, rol: 'analista', activo: 1 } : null),
      registrarAcceso: async () => {},
    };
    const eventos = new EventEmitter();
    const config = { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: 4, limiteLogin: 1000 };
    const app = crearApp({ config, cuentas, interacciones: repo, eventos });
    const servidor = await new Promise((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    const base = `http://127.0.0.1:${servidor.address().port}`;
    const tr = crearServidorTiempoReal({ servidor, auth: app.locals.auth, cuentas, repo, eventos, opciones: { debounceMs: 20 } });
    try {
      const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'analista', password: PASS }),
      });
      const cookie = login.headers.getSetCookie()[0].split(';')[0];
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: cookie } });
      const mensajes = [];
      ws.on('message', (m) => mensajes.push(JSON.parse(m.toString())));
      await new Promise((r) => ws.once('open', r));
      const espera = async (cond) => {
        for (let i = 0; i < 200; i++) {
          const x = cond();
          if (x) return x;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('tiempo agotado');
      };
      const snap = await espera(() => mensajes.find((m) => m.tipo === 'indicadores'));
      assert.equal(snap.datos.metricas_por_canal.Facebook.total, 6);
      // Un evento de Discord llega igual a este cliente (el filtrado es en el navegador)
      eventos.emit('interaccion', { operacion: 'creada', interaccion: { ...semilla()[15], id_interaccion: 'I0000099' } });
      const ev = await espera(() => mensajes.find((m) => m.tipo === 'interaccion_creada'));
      assert.equal(ev.datos.interaccion.canal, 'Discord');
      ws.close();
    } finally {
      tr.cerrar();
      servidor.closeAllConnections();
      await new Promise((r) => servidor.close(r));
      mock.restoreAll();
    }
  });
});

describe('dashboard · filtro de canal y tema claro', () => {
  const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');
  const html = leer('private', 'dashboard.html');
  const css = leer('public', 'css', 'dashboard.css');
  const filtro = leer('public', 'js', 'filtro.js');
  const historico = leer('public', 'js', 'historico.js');
  const tiempoReal = leer('public', 'js', 'tiempo_real.js');
  const etiqueta = (id) => new RegExp(`<([a-z0-9]+)\\b[^>]*\\sid="${id}"[^>]*>`, 'i').exec(html);

  test('chips de canal desde /por-canal con aria-pressed; «Mostrando solo» + «Restablecer» en el encabezado y las 3 bandas', () => {
    assert.match(etiqueta('filtro-chips')[0], /role="group"/);
    assert.match(html, /<button type="button" class="chip-filtro" data-canal="" aria-pressed="true">Todos<\/button>/);
    // 4 avisos de filtro (encabezado superior + Ahora + Para decidir + Historial), ocultos sin filtro, cada uno con su «Restablecer»
    const avisos = [...html.matchAll(/<span class="mostrando-canal[^"]*" hidden>([\s\S]*?)<\/span>/g)];
    assert.equal(avisos.length, 4);
    for (const [, contenido] of avisos) assert.match(contenido, /<button[^>]*class="boton-restablecer"[^>]*>Restablecer<\/button>/);
    assert.match(etiqueta('btn-restablecer')[0], /class="boton-restablecer"/, 'el del encabezado conserva el id');
    assert.match(filtro, /document\.querySelectorAll\('\.boton-restablecer'\)/, 'todos los «Restablecer» están conectados');
    // Los canales NO están escritos a mano: se piden al servidor
    for (const canal of ['Telegram', 'Facebook', 'Instagram', 'TikTok', 'Discord', 'Twitter/X']) {
      assert.ok(!html.includes(`data-canal="${canal}"`), `${canal} no está fijo en el HTML`);
    }
    assert.match(filtro, /obtenerJson\('\/api\/estadisticas\/por-canal'\)/);
    assert.match(filtro, /setAttribute\('aria-pressed'/);
    assert.match(filtro, /searchParams\.get\('canal'\)/);
    assert.match(filtro, /history\.replaceState/);
    assert.match(filtro, /if \(deUrl && catalogo\.includes\(deUrl\)\)/, 'un canal de la URL que no existe se ignora');
    assert.doesNotMatch(html, /<form\b|<input\b|<select\b/, 'el filtro no es un formulario');
  });

  test('las barras de canal son botones que aplican el filtro; la actividad reciente se filtra en el cliente', () => {
    assert.match(tiempoReal, /crear\('button', `barra-fila/);
    assert.match(tiempoReal, /elegirCanal\(b\.dataset\.canal === canalActual\(\) \? null : b\.dataset\.canal\)/);
    assert.match(tiempoReal, /d\.metricas_por_canal && d\.metricas_por_canal\[canal\]/);
    assert.match(tiempoReal, /eventos\.filter\(\(e\) => coincide\(e, canal\)\)/);
    assert.doesNotMatch(tiempoReal, /obtenerJson|\/api\/estadisticas/, 'la banda EN VIVO no pide datos por REST');
  });

  test('cambio de filtro: AbortController, se conservan datos y mensaje de canal sin datos', () => {
    assert.match(historico, /if \(control\) control\.abort\(\)/);
    assert.match(historico, /new AbortController\(\)/);
    assert.match(historico, /if \(esCancelada\(err\)\) return null/);
    assert.match(historico, /obtenerJson\(conCanal\(url, canalActual\(\)\), \{ signal \}\)/);
    assert.match(historico, /'Este canal no tiene datos para esta métrica\.'/);
    assert.match(historico, /'Muestra insuficiente para proteger la privacidad\.'/);
    assert.match(historico, /t\.dataset\.actualizando = 'true'/);
    assert.equal((html.match(/class="estado-carga" role="status" hidden>Actualizando…</g) || []).length, 2);
  });

  test('panel de evento: pestañas «Países» y «Estados» (ARIA tabs) y aviso de un solo país', () => {
    assert.match(html, /role="tablist"/);
    assert.match(etiqueta('tab-paises')[0], /role="tab"[^>]*aria-selected="true"[^>]*aria-controls="evento-paises"/);
    assert.match(etiqueta('tab-estados')[0], /role="tab"[^>]*aria-selected="false"[^>]*aria-controls="evento-estados"/);
    assert.match(etiqueta('evento-estados')[0], /role="tabpanel"[^>]*hidden/);
    assert.match(historico, /Todos los usuarios con ubicación están en \$\{reales\[0\]\.pais\}/);
    assert.match(historico, /\$\('evento-cifra'\)\.textContent = `\$\{top\.estado\}, \$\{top\.pais\}`/, 'el país va siempre explícito');
  });

  test('tema claro: tokens exactos en :root y ningún color suelto fuera de :root (CSS) ni en Chart.js', () => {
    // Paleta afinada en el rediseño (acento más vivo, fondos con matiz frío; sin blanco puro de fondo)
    const tokens = {
      '--bg': '#EEF2F7', '--bg2': '#E6ECF5', '--surface': '#FAFBFD', '--surface2': '#E9EEF5', '--line': '#D5DDE8',
      '--text': '#172131', '--muted': '#526175', '--accent': '#2563EB', '--pos': '#2563EB', '--neu': '#7B8899',
      '--neg': '#C2410C', '--ok': '#1E8E5A', '--warn': '#B45309', '--on-accent': '#FFFFFF',
    };
    const raiz = /:root \{([\s\S]*?)\n\}/.exec(css)[1];
    for (const [k, v] of Object.entries(tokens)) assert.match(raiz, new RegExp(`${k}: ${v};`), k);
    assert.match(raiz, /--sombra: 0 1px 2px rgba\([^)]+\), 0 8px 24px rgba\([^)]+\);/, 'sombra suave en dos capas');
    for (const k of ['--bg', '--bg2', '--surface', '--surface2']) {
      assert.doesNotMatch(raiz, new RegExp(`${k}: #FFF(FFF)?;`, 'i'), `${k} no es blanco puro`);
    }
    const fuera = css.replace(/:root \{[\s\S]*?\n\}/, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(fuera, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|:\s*(white|black)\b|\btransparent\b/i, 'sin colores sueltos fuera de :root');
    assert.match(css, /\.boton \{[^}]*background: var\(--accent\);[^}]*color: var\(--on-accent\);/);
    assert.match(css, /\.tarjeta \{[^}]*box-shadow: var\(--sombra\);/);
    assert.match(css, /--calor-1: color-mix\(in srgb, var\(--accent\) \d+%, var\(--surface2\)\)/);
    assert.doesNotMatch(historico, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'Chart.js toma los colores de las variables');
    assert.match(historico, /token\('--area'\)/);
    assert.match(html, /<meta name="color-scheme" content="light">/);
  });

  test('contraste: texto >= 4.5:1 y elementos gráficos >= 3:1 con los tokens del tema', () => {
    const v = (k) => new RegExp(`${k}: (#[0-9A-F]{6});`, 'i').exec(css)[1];
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contraste = (a, b) => {
      const [l1, l2] = [lum(v(a)), lum(v(b))].sort((x, y) => y - x);
      return (l1 + 0.05) / (l2 + 0.05);
    };
    const texto = [
      ['--text', '--surface'], ['--text', '--bg'], ['--text', '--surface2'], ['--muted', '--surface'], ['--muted', '--bg'],
      ['--muted', '--surface2'], ['--accent', '--surface'], ['--on-accent', '--accent'], ['--neg', '--surface'], ['--warn', '--surface'],
    ];
    for (const [a, b] of texto) assert.ok(contraste(a, b) >= 4.5, `${a} sobre ${b}: ${contraste(a, b).toFixed(2)}`);
    for (const [a, b] of [['--pos', '--surface'], ['--neu', '--surface'], ['--neg', '--surface'], ['--ok', '--surface'], ['--accent', '--surface2']]) {
      assert.ok(contraste(a, b) >= 3, `${a} sobre ${b} (gráfico): ${contraste(a, b).toFixed(2)}`);
    }
    // --ok y --neu no llegan a 4.5:1 como texto: por eso el texto va en --text / --muted
    assert.match(css, /\.chip-ok \{ color: var\(--text\); border-color: var\(--ok\); \}/);
    assert.match(css, /\.palabra-neutro \{ color: var\(--muted\); \}/);
  });
});
