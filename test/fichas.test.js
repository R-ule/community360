'use strict';

// Ficha de usuario, exportación CSV y cuarentena: lógica pura, rutas con repositorio simulado y páginas. Sin TiDB ni .env.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { crearApp } = require('../src/app');
const { crearRepoSimulado } = require('./apoyo/repo_simulado');
const { aCsv, celda, BOM } = require('../src/csv');

const RAIZ = path.join(__dirname, '..');
const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');

const COSTE = 4;
const PASS = `Aa1#${crypto.randomBytes(9).toString('hex')}`;
const dias = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const USUARIOS = [
  { id_usuario: 'U000001', alias: 'PixelZac83', fecha_ingreso: '2026-04-21', pais: 'México', estado: 'Yucatán', ciudad: 'Mérida', latitud: 20.936, longitud: -89.6843, zona_horaria: 'America/Merida', rango_edad: '18-24', especie_fursona: 'Reptil', interes_principal: 'Arte digital', plataforma_principal: 'Facebook', es_artista: true, mensajes_30d: 4, reacciones_30d: 13, eventos_asistidos: 0, comisiones_compradas: 0, sentimiento_promedio: 0.394, ultima_actividad: '2026-10-04', estatus: 'en_riesgo', consentimiento_datos: 'si' },
  { id_usuario: 'U000002', alias: 'YukiInk45', estatus: 'activo', plataforma_principal: 'Discord', consentimiento_datos: 'si' },
  { id_usuario: 'U000003', alias: 'Sombra', estatus: 'inactivo', plataforma_principal: 'Telegram', consentimiento_datos: 'no' },
  { id_usuario: 'U000004', alias: 'Pixelada', estatus: 'activo', plataforma_principal: 'Telegram', consentimiento_datos: 'si' },
];
const mk = (id, usuario, canal, sentimiento, timestamp, texto = 'hola') => ({
  id_interaccion: id, id_usuario: usuario, timestamp, canal, tipo: 'mensaje', texto, tema: 'musica', sentimiento, idioma: 'es',
  pais: 'México', estado: null, ciudad: null, dispositivo: 'Android', longitud_texto: texto.length, reacciones_recibidas: 1, etiquetas: ['arte'],
});
const INTERACCIONES = [
  mk('I0000001', 'U000001', 'Telegram', 0.6, dias(5)),
  mk('I0000002', 'U000001', 'Facebook', -0.4, dias(60), '=HYPERLINK("http://x","clic"), con coma\ny salto'),
  mk('I0000003', 'U000001', 'Facebook', 0.0, dias(62)),
  mk('I0000004', 'U000004', 'Telegram', 0.3, dias(90)),
];
const payload = (id, usuario) => JSON.stringify({ id_interaccion: id, id_usuario: usuario, timestamp: '2026-10-31 06:31:24', canal: 'Instagram', tema: 'reglas_moderacion', texto: '<img src=x onerror=alert(1)>' });
const MOTIVO_A = 'FK id_usuario inexistente en el padrón depurado';
const MOTIVO_B = 'Otro motivo de prueba';
const CUARENTENA = [
  { id_interaccion: 'I0000410', id_usuario_reportado: 'U005764', motivo_rechazo: MOTIVO_A, payload_original: payload('I0000410', 'U005764') },
  { id_interaccion: 'I0000411', id_usuario_reportado: 'U005764', motivo_rechazo: MOTIVO_A, payload_original: payload('I0000411', 'U005764') },
  { id_interaccion: 'I0000412', id_usuario_reportado: 'U000001', motivo_rechazo: MOTIVO_B, payload_original: 'esto no es JSON' },
];

describe('CSV · lógica pura', () => {
  test('celda: comillas, comas, saltos y protección contra fórmulas', () => {
    assert.equal(celda('hola'), 'hola');
    assert.equal(celda('a,b'), '"a,b"');
    assert.equal(celda('di "hola"'), '"di ""hola"""');
    assert.equal(celda('uno\ndos'), '"uno\ndos"');
    assert.equal(celda(null), '');
    for (const peligro of ['=1+1', '+52 999', '-cmd', '@SUMA(A1)', '\tx', '\rx']) {
      assert.ok(celda(peligro).replace(/^"/, '').startsWith("'"), `se neutraliza ${JSON.stringify(peligro)}`);
    }
    assert.equal(celda(-0.35, { texto: false }), '-0.35', 'un número negativo no se toca');
  });
  test('aCsv: BOM, CRLF, cabecera y columnas calculadas', () => {
    const csv = aCsv([{ titulo: 'a', clave: 'a' }, { titulo: 'n', clave: 'n', numerico: true }, { titulo: 'e', valor: (f) => f.e.join(';') }], [{ a: 'x', n: -1, e: ['u', 'v'] }]);
    assert.ok(csv.startsWith(BOM));
    assert.equal(csv.slice(1), 'a,n,e\r\nx,-1,u;v\r\n');
  });
});

describe('ficha de usuario, cuarentena y CSV · API', () => {
  let servidor;
  let base;
  let admin;
  let analista;

  async function pedir(ruta, { cookie } = {}) {
    const r = await fetch(`${base}${ruta}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
    const t = Buffer.from(await r.arrayBuffer()).toString('utf8'); // Buffer conserva el BOM; r.text() lo descarta
    let json = null;
    try {
      json = t ? JSON.parse(t) : null;
    } catch {
      /* no es JSON (CSV) */
    }
    return { status: r.status, json, texto: t, headers: r.headers };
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
    const repo = crearRepoSimulado({ usuarios: USUARIOS, etiquetas: ['arte'], interacciones: INTERACCIONES, cuarentena: CUARENTENA });
    const app = crearApp({ config: { jwtSecret: crypto.randomBytes(32).toString('hex'), jwtExpira: '2h', produccion: false, bcryptCoste: COSTE, limiteLogin: 1000 }, cuentas, interacciones: repo });
    await new Promise((resolve) => {
      servidor = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
    admin = await login('admin');
    analista = await login('analista');
  });
  after(() => new Promise((resolve) => servidor.close(resolve)));

  test('401 sin sesión en todos los endpoints nuevos', async () => {
    for (const ruta of ['/api/usuarios?buscar=pi', '/api/usuarios/U000001', '/api/cuarentena', '/api/cuarentena/resumen', '/api/cuarentena/I0000410', '/api/exportar/interacciones.csv']) {
      assert.equal((await pedir(ruta)).status, 401, ruta);
    }
  });

  test('buscar usuarios por alias o ID; 400 si el texto es muy corto', async () => {
    const r = await pedir('/api/usuarios?buscar=pixel', { cookie: analista });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.datos.map((u) => u.id_usuario).sort(), ['U000001', 'U000004']);
    assert.equal((await pedir('/api/usuarios?buscar=U000002', { cookie: admin })).json.datos[0].alias, 'YukiInk45');
    assert.equal((await pedir('/api/usuarios?buscar=p', { cookie: admin })).status, 400);
    assert.equal((await pedir('/api/usuarios', { cookie: admin })).status, 400);
    assert.equal((await pedir('/api/usuarios?buscar=zzzzzz', { cookie: admin })).json.datos.length, 0);
  });

  test('ficha: resumen, por canal, tendencia, recientes y sin coordenadas; admin y analista leen igual', async () => {
    const a = await pedir('/api/usuarios/U000001', { cookie: admin });
    const b = await pedir('/api/usuarios/U000001', { cookie: analista });
    assert.equal(a.status, 200);
    assert.deepEqual(a.json, b.json);
    const d = a.json;
    assert.equal(d.usuario.alias, 'PixelZac83');
    assert.ok(!('latitud' in d.usuario) && !('longitud' in d.usuario), 'nunca coordenadas');
    assert.equal(d.resumen.total_interacciones, 3);
    assert.equal(d.resumen.positivas, 1);
    assert.equal(d.resumen.negativas, 1);
    assert.equal(d.resumen.neutras, 1);
    assert.equal(d.resumen.sentimiento_promedio, 0.067);
    assert.equal(d.resumen.dias_sin_interaccion, 5);
    assert.equal(d.resumen.en_riesgo, false);
    assert.deepEqual(d.por_canal.map((c) => [c.canal, c.total]), [['Facebook', 2], ['Telegram', 1]]);
    assert.ok(d.tendencia.length >= 1 && d.tendencia.every((m) => /^\d{4}-\d{2}$/.test(m.mes)));
    assert.deepEqual(d.recientes.map((i) => i.id_interaccion), ['I0000001', 'I0000002', 'I0000003']);
  });

  test('en riesgo = última interacción hace más de 30 días; sin interacciones no se marca', async () => {
    const riesgo = (await pedir('/api/usuarios/U000004', { cookie: admin })).json.resumen;
    assert.equal(riesgo.en_riesgo, true);
    assert.ok(riesgo.dias_sin_interaccion >= 89);
    const nunca = (await pedir('/api/usuarios/U000002', { cookie: admin })).json.resumen;
    assert.equal(nunca.total_interacciones, 0);
    assert.equal(nunca.en_riesgo, false);
    assert.equal(nunca.dias_sin_interaccion, null);
    assert.equal(nunca.sentimiento_promedio, null);
  });

  test('ficha: 400 con ID mal formado y 404 si no existe', async () => {
    for (const id of ['abc', 'I0000001', 'U', 'U1;DROP', '%27']) assert.equal((await pedir(`/api/usuarios/${id}`, { cookie: admin })).status, 400, id);
    assert.equal((await pedir('/api/usuarios/U999999', { cookie: admin })).status, 404);
  });

  test('cuarentena: resumen, lista con filtros, detalle y errores', async () => {
    const r = (await pedir('/api/cuarentena/resumen', { cookie: analista })).json;
    assert.equal(r.total, 3);
    assert.equal(r.usuarios_distintos, 2);
    assert.equal(r.recuperables, 1, 'solo la de U000001, que sí existe y cuya interacción no está');
    assert.deepEqual(r.motivos[0], { motivo: MOTIVO_A, total: 2 });

    const lista = (await pedir('/api/cuarentena', { cookie: admin })).json;
    assert.equal(lista.total, 3);
    assert.ok(!('payload_original' in lista.datos[0]), 'la lista no trae el registro completo');
    assert.equal(lista.datos[0].canal, 'Instagram');
    assert.equal(lista.datos[0].recuperable, false);
    assert.equal(lista.datos[2].recuperable, true);
    assert.equal((await pedir(`/api/cuarentena?motivo=${encodeURIComponent(MOTIVO_B)}`, { cookie: admin })).json.total, 1);
    assert.equal((await pedir('/api/cuarentena?id_usuario=U005764', { cookie: admin })).json.total, 2);
    assert.equal((await pedir('/api/cuarentena?limite=1&pagina=2', { cookie: admin })).json.datos[0].id_interaccion, 'I0000411');
    for (const q of ['id_usuario=xx', 'pagina=0', 'limite=500', `motivo=${'a'.repeat(121)}`]) assert.equal((await pedir(`/api/cuarentena?${q}`, { cookie: admin })).status, 400, q);

    const d = await pedir('/api/cuarentena/I0000410', { cookie: admin });
    assert.equal(d.status, 200);
    assert.equal(JSON.parse(d.json.payload_original).canal, 'Instagram');
    assert.equal((await pedir('/api/cuarentena/I0000412', { cookie: admin })).json.payload, null, 'JSON inválido: no rompe');
    assert.equal((await pedir('/api/cuarentena/I9999999', { cookie: admin })).status, 404);
    assert.equal((await pedir('/api/cuarentena/xx', { cookie: admin })).status, 400);
  });

  test('CSV: cabeceras de descarga, BOM, fórmulas neutralizadas, filtros y límites', async () => {
    const r = await pedir('/api/exportar/interacciones.csv', { cookie: analista });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="interacciones_\d{4}-\d{2}-\d{2}\.csv"$/);
    assert.equal(r.headers.get('x-total-filas'), '4');
    assert.equal(r.headers.get('x-filas-exportadas'), '4');
    assert.ok(r.texto.startsWith(BOM));
    const lineas = r.texto.slice(1).split('\r\n');
    assert.equal(lineas[0], 'id_interaccion,id_usuario,fecha_utc,canal,tipo,tema,sentimiento,idioma,pais,estado,ciudad,dispositivo,longitud_texto,reacciones_recibidas,etiquetas,texto');
    assert.ok(r.texto.includes('"\'=HYPERLINK(""http://x"",""clic""), con coma\ny salto"'), 'la fórmula queda como texto');
    assert.ok(r.texto.includes(',-0.4,'), 'el sentimiento negativo sigue siendo número');

    const f = await pedir('/api/exportar/interacciones.csv?canal=Telegram&id_usuario=U000001', { cookie: admin });
    assert.equal(f.headers.get('x-total-filas'), '1');
    assert.equal((await pedir('/api/exportar/interacciones.csv?canal=Inexistente', { cookie: admin })).headers.get('x-total-filas'), '0');
    for (const q of ['desde=ayer', 'sentimiento_min=9', 'canal=a&canal=b']) assert.equal((await pedir(`/api/exportar/interacciones.csv?${q}`, { cookie: admin })).status, 400, q);
  });

  test('las rutas existentes siguen igual (no las pisa /exportar ni /usuarios)', async () => {
    assert.equal((await pedir('/api/interacciones/I0000001', { cookie: admin })).status, 200);
    assert.equal((await pedir('/api/interacciones?limite=2', { cookie: admin })).json.datos.length, 2);
  });
});

describe('ficha de usuario, cuarentena y CSV · páginas', () => {
  const paginas = { 'usuarios.html': 'usuarios.js', 'cuarentena.html': 'cuarentena.js' };

  for (const [pagina, script] of Object.entries(paginas)) {
    test(`${pagina}: sin código ni estilos incrustados, sin recursos externos y con los ids que usa ${script}`, () => {
      const html = leer('private', pagina);
      const js = leer('public', 'js', script);
      for (const [, attrs, cuerpo] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        assert.match(attrs, /\bsrc="\/js\//);
        assert.equal(cuerpo.trim(), '');
      }
      assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son[a-z]+\s*=|(src|href)\s*=\s*"(https?:)?\/\//i);
      const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
      for (const [, id] of js.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(id), `${script}: #${id}`);
      assert.doesNotMatch(js, /\.innerHTML\b|\beval\(|new Function\(|insertAdjacentHTML/);
    });
  }

  test('las cinco páginas comparten la misma navegación', () => {
    for (const f of ['dashboard.html', 'interacciones.html', 'usuarios.html', 'cuarentena.html', 'bitacora.html']) {
      const h = leer('private', f);
      for (const enlace of ['href="/dashboard"', 'href="/interacciones"', 'href="/usuarios"', 'href="/cuarentena"', 'href="/bitacora"']) assert.ok(h.includes(enlace), `${f}: ${enlace}`);
    }
  });

  test('Interacciones: botón de CSV, enlace a la ficha y filtro de usuario desde la URL', () => {
    assert.ok(leer('private', 'interacciones.html').includes('/api/exportar/interacciones.csv'));
    const js = leer('public', 'js', 'interacciones.js');
    assert.match(js, /\/usuarios\?id=/);
    assert.match(js, /get\('id_usuario'\)/);
  });

  test('páginas protegidas, CSS sin colores sueltos y sin datos sensibles en el código', () => {
    const app = leer('src', 'app.js');
    assert.match(app, /app\.get\('\/usuarios', auth\.exigirSesionPagina/);
    assert.match(app, /app\.get\('\/cuarentena', auth\.exigirSesionPagina/);
    const css = leer('public', 'css', 'fichas.css');
    assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    assert.doesNotMatch(leer('src', 'repos', 'interacciones.js').match(/const COLUMNAS_USUARIO[\s\S]*?;\n/)[0], /latitud|longitud/);
  });
});
