'use strict';

// Rediseño visual del dashboard: ubicación del filtro, CSP (sin estilos en línea), colores solo en :root,
// movimiento con prefers-reduced-motion y accesibilidad de los chips. Pruebas estáticas sobre HTML/CSS/JS.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const leer = (...p) => fs.readFileSync(path.join(RAIZ, ...p), 'utf8');
const html = leer('private', 'dashboard.html');
const css = leer('public', 'css', 'dashboard.css');
const js = Object.fromEntries(
  ['util.js', 'filtro.js', 'tiempo_real.js', 'historico.js', 'detalle.js', 'dashboard.js'].map((f) => [f, leer('public', 'js', f)])
);
const regla = (selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)${esc} \\{([^}]*)\\}`).exec(css);
  assert.ok(m, `existe la regla ${selector}`);
  return m[1];
};

describe('rediseño · ubicación del filtro de canal', () => {
  test('ya no existe la barra «Canal» bajo el encabezado', () => {
    assert.doesNotMatch(html, /<nav class="filtro"|filtro-interior|id="filtro-titulo"/);
    assert.doesNotMatch(css, /\.filtro-interior|\.filtro \{/);
  });

  test('los chips están dentro de la tarjeta «Interacciones por canal», encima de las barras', () => {
    const tarjeta = /<article class="tarjeta tarjeta-canales"[\s\S]*?<\/article>/.exec(html);
    assert.ok(tarjeta, 'existe la tarjeta de canales');
    const t = tarjeta[0];
    assert.match(t, /Interacciones por canal/);
    assert.ok(t.indexOf('id="filtro-chips"') > -1 && t.indexOf('id="filtro-chips"') < t.indexOf('id="canales"'), 'chips antes de las barras');
    assert.match(t, /<button type="button" class="chip-filtro" data-canal="" aria-pressed="true">Todos<\/button>/);
  });

  test('los chips conservan aria-pressed y se usan con teclado (botones nativos)', () => {
    assert.match(js['filtro.js'], /b\.setAttribute\('aria-pressed', activo \? 'true' : 'false'\)/);
    assert.match(js['filtro.js'], /crear\('button', 'chip-filtro'\)/);
    assert.match(js['filtro.js'], /b\.type = 'button'/);
    // Se actualizan en su sitio (no se regeneran): el foco del teclado no se pierde al recargar el catálogo
    assert.doesNotMatch(js['filtro.js'], /\$\('filtro-chips'\)\.replaceChildren/);
    // Las barras siguen siendo botones con aria-pressed
    assert.match(js['tiempo_real.js'], /fila\.setAttribute\('aria-pressed', elegido \? 'true' : 'false'\)/);
  });

  test('chips pequeños y delicados: ~28 px, 13 px, sin borde, fondo --surface2 y activo en --accent', () => {
    const chip = regla('.chip-filtro');
    assert.match(chip, /height: 28px;/);
    assert.match(chip, /font-size: 13px;/);
    assert.match(chip, /border: 0;/);
    assert.match(chip, /background: var\(--surface2\);/);
    assert.match(chip, /transition: background-color/);
    assert.match(regla('.chip-filtro[aria-pressed="true"]'), /background: var\(--accent\); color: var\(--on-accent\);/);
    assert.match(regla('.chip-cuenta'), /color: var\(--muted\);/, 'conteo tenue');
    assert.match(regla('.chips'), /flex-wrap: wrap;/, 'si no caben, varias líneas');
    assert.match(css, /\.chip-filtro::after \{ content: ""; position: absolute; inset: -8px -2px; \}/, 'área táctil de 44 px');
  });
});

describe('rediseño · CSP y colores', () => {
  test('sin estilos ni scripts en línea, sin CDN ni fuentes externas', () => {
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    for (const [, attrs, cuerpo] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(attrs, /\bsrc="\/(js|vendor)\//);
      assert.equal(cuerpo.trim(), '');
    }
    assert.doesNotMatch(html + css, /https?:\/\/|fonts\.googleapis|@import|@font-face/i);
    // El JS no inyecta atributos style ni <style>: solo propiedades CSSOM (permitidas por la CSP)
    for (const [f, codigo] of Object.entries(js)) {
      assert.doesNotMatch(codigo, /setAttribute\('style'|createElement\('style'\)|\.innerHTML\b|cssText/, f);
    }
  });

  test('ningún color suelto fuera de :root (CSS) ni en la configuración de Chart.js', () => {
    const raiz = /:root \{([\s\S]*?)\n\}/.exec(css)[1];
    const fuera = css.replace(/:root \{[\s\S]*?\n\}/, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(fuera, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\btransparent\b|:\s*(white|black)\b/i);
    for (const v of ['--bg2', '--transparente', '--acento-tenue', '--area', '--area-0', '--grid', '--halo-ok', '--cabecera-fondo', '--destello']) {
      assert.match(raiz, new RegExp(`${v}:`), `${v} declarada en :root`);
    }
    for (const f of ['historico.js', 'tiempo_real.js', 'util.js']) {
      assert.doesNotMatch(js[f], /['"`]#[0-9a-f]{3,8}\b|rgba?\(/i, `${f} sin colores escritos`);
    }
    for (const t of ['--grid', '--area-0', '--accent-hover', '--surface', '--line']) {
      assert.match(js['historico.js'], new RegExp(`token\\('${t}'\\)`), `Chart.js lee ${t} de :root`);
    }
  });
});

describe('rediseño · estética', () => {
  test('tipografía del sistema moderna y cifras tabulares', () => {
    assert.match(css, /--fuente: system-ui, "Segoe UI Variable", "Inter", sans-serif;/);
    assert.match(regla('.cifra'), /font-variant-numeric: tabular-nums;/);
    assert.match(regla('.banda-cabecera h2'), /font-size: 15px; font-weight: 750;/, 'títulos de sección pequeños y con peso');
  });

  test('tarjetas: radio 18–20 px, borde muy tenue, sombra en dos capas, padding 24 px y separación 20–24 px', () => {
    const t = regla('.tarjeta');
    assert.match(t, /border-radius: var\(--radio\);/);
    const radio = Number(/--radio: (\d+)px;/.exec(css)[1]);
    assert.ok(radio >= 18 && radio <= 20, `radio ${radio}px`);
    assert.match(t, /border: 1px solid var\(--borde-tenue\);/);
    assert.match(t, /padding: 24px;/);
    assert.match(t, /box-shadow: var\(--sombra\);/);
    const gap = Number(/\.rejilla \{ display: grid; gap: (\d+)px; \}/.exec(css)[1]);
    assert.ok(gap >= 20 && gap <= 24, `separación ${gap}px`);
    assert.match(css, /\.tarjeta-protagonista \{ background: linear-gradient\(145deg, var\(--acento-tenue\)/);
    assert.equal((html.match(/tarjeta-protagonista/g) || []).length, 2, 'Interacciones y Sentimiento');
  });

  test('encabezado fijo translúcido con blur, sin línea dura; «Cerrar sesión» fantasma; fondo con degradado sutil', () => {
    const c = regla('.cabecera');
    assert.match(c, /position: sticky;/);
    assert.match(c, /backdrop-filter: saturate\(160%\) blur\(14px\);/);
    assert.match(c, /background: var\(--cabecera-fondo\);/);
    assert.doesNotMatch(c, /border-bottom/);
    assert.match(html, /id="btn-salir" type="button" class="boton boton-fantasma"/);
    assert.match(regla('body'), /background-image: linear-gradient\(180deg, var\(--bg\) 0%, var\(--bg2\) 100%\);/);
  });

  test('iconos SVG inline (sin CDN), decorativos y solo donde ayudan', () => {
    const iconos = html.match(/<svg class="icono"[^>]*>/g) || [];
    assert.ok(iconos.length >= 4, 'iconos de interacciones, sentimiento, riesgo, tema y ubicación');
    for (const i of iconos) assert.match(i, /aria-hidden="true"/);
    assert.doesNotMatch(html, /<img\b[^>]*src="https?:/);
  });

  test('gráficas: barras redondeadas, línea suavizada (≤ 0.2) con área degradada, cuadrícula tenue y tooltips de tarjeta', () => {
    const h = js['historico.js'];
    assert.match(h, /borderRadius: 8, borderSkipped: false/);
    assert.match(h, /backgroundColor: areaDegradada/);
    assert.match(h, /createLinearGradient/);
    assert.match(h, /tension: 0\.2/);
    assert.match(h, /border: \{ display: false \}/);
    assert.match(h, /Object\.assign\(Chart\.defaults\.plugins\.tooltip, \{\s*backgroundColor: token\('--surface'\)/);
    assert.match(h, /cornerRadius: 12/);
    assert.match(css, /\.calor \{[^}]*gap: 2px;/);
    assert.match(regla('.calor-celda'), /border-radius: 6px;/);
  });

  test('controles: transiciones de color y elevación, foco visible de 2 px y presión al activar', () => {
    assert.match(css, /:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/);
    assert.match(regla('.boton'), /transition: background-color/);
    assert.match(css, /\.boton:hover \{[^}]*transform: translateY\(-1px\);/);
    assert.match(css, /\.boton:active \{ transform: translateY\(0\) scale\(0\.98\);/);
    assert.match(css, /\.chip-filtro:active \{ transform: scale\(0\.96\); \}/);
    assert.match(regla('.boton'), /min-height: 44px;/);
  });
});

describe('rediseño · animación', () => {
  test('hay una regla prefers-reduced-motion que apaga animaciones y transiciones', () => {
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important;/);
    // El JS también la respeta: sin conteo, sin entrada, sin animación de Chart.js, cambios instantáneos
    assert.match(js['util.js'], /if \(menosMovimiento\(\) \|\| desde === destino\) \{\s*el\.textContent = formato\(destino\);/);
    assert.match(js['util.js'], /export function animarEntrada\(elementos\) \{\s*if \(menosMovimiento\(\)\) return;/);
    assert.match(js['historico.js'], /Chart\.defaults\.animation = menosMovimiento\(\) \? false : \{ duration: 600, easing: 'easeOutQuart' \}/);
    assert.match(js['detalle.js'], /if \(menosMovimiento\(\)\) \{\s*panel\.hidden = true;/);
  });

  test('entrada escalonada: fade + 8 px, ~60 ms entre tarjetas', () => {
    assert.match(css, /\.entrada \{ animation: aparecer 420ms var\(--salida\) both; animation-delay: calc\(var\(--orden, 0\) \* 60ms\); \}/);
    assert.match(css, /@keyframes aparecer \{ from \{ opacity: 0; transform: translateY\(8px\); \}/);
    assert.match(js['dashboard.js'], /animarEntrada\(document\.querySelectorAll\('\.rejilla > \*, \.tarjeta-ancha'\)\)/);
    assert.match(js['util.js'], /el\.style\.setProperty\('--orden', String\(i\)\)/);
  });

  test('cifras con conteo animado (≤ 600 ms, ease-out) y destello (≤ 800 ms) al cambiar en vivo', () => {
    assert.match(js['util.js'], /const DURACION_DATOS = 600;/);
    assert.match(js['util.js'], /const salidaSuave = \(p\) => 1 - \(1 - p\) \*\* 4;/);
    assert.match(js['tiempo_real.js'], /if \(animarNumero\(\$\('kpi-total'\), total\) && enVivo\) destellar\(tarjetaVivo\('total'\)\)/);
    assert.match(js['tiempo_real.js'], /pintarIndicadores\(true\)/, 'en vivo: con destello');
    assert.match(js['tiempo_real.js'], /pintarIndicadores\(false\)/, 'cambio de filtro: solo transición');
    assert.match(css, /\.tarjeta\.destello::after \{ animation: destello 800ms var\(--salida\); \}/);
    assert.match(js['historico.js'], /animarNumero\(\$\('dona-total'\), d\.total\)/);
  });

  test('gráficas y barras se animan (no se redibujan de golpe); chips con transición de color', () => {
    assert.match(js['historico.js'], /g\.update\(\); \/\/ transición animada/);
    assert.doesNotMatch(js['historico.js'], /update\('none'\)/);
    assert.match(regla('.barra-relleno'), /transition: width var\(--datos\) var\(--salida\);/);
    assert.match(js['tiempo_real.js'], /relleno\.style\.width = '0%'/, 'las barras nuevas crecen desde 0');
  });

  test('actividad reciente: el evento nuevo entra deslizándose desde arriba y luego se calma', () => {
    assert.match(js['tiempo_real.js'], /li\.classList\.add\('evento-nuevo', 'resaltado'\)/);
    assert.match(css, /@keyframes entra-evento \{ from \{ opacity: 0; transform: translateY\(-10px\); \} \}/);
  });

  test('estado de conexión: pulso lento de 2 s en «Conectado» y «EN VIVO»; ámbar sin parpadeo al reconectar', () => {
    assert.match(css, /\.chip-ok \.punto \{ background: var\(--ok\); animation: pulso 2s ease-out infinite; \}/);
    assert.match(css, /\.insignia \.punto \{[^}]*animation: pulso 2s ease-out infinite;/);
    assert.match(css, /\.chip-aviso \.punto \{ background: var\(--warn\); \}/, 'sin animación en reconectando');
    // Las únicas animaciones infinitas son el pulso de conexión y el shimmer de carga (temporal)
    const infinitas = [...css.matchAll(/animation: (\w[\w-]*) [^;]*infinite/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(infinitas)].sort(), ['pulso', 'shimmer']);
  });

  test('carga con esqueletos y shimmer, no espacios vacíos', () => {
    assert.match(js['util.js'], /if \(estado === 'cargando'\) \{[\s\S]*?esqueleto\(tarjeta\.dataset\.esqueleto\)/);
    assert.match(css, /\.esqueleto \{[^}]*animation: shimmer 1\.6s ease-in-out infinite;/);
    for (const tipo of ['cifra', 'grafica', 'barras']) assert.match(html, new RegExp(`data-esqueleto="${tipo}"`), tipo);
    assert.match(js['tiempo_real.js'], /for \(const z of ZONAS_VIVO\(\)\) ponerEstado\(z, 'cargando'\)/);
  });

  test('panel de detalle con escala + fade; fundido cruzado entre «por día» y «por hora»', () => {
    assert.match(css, /\.panel-detalle\.panel-inicial,\n\.panel-detalle\.panel-saliendo \{ opacity: 0; transform: translateY\(-4px\) scale\(0\.97\); \}/);
    assert.match(regla('.panel-detalle'), /transform-origin: top center;/);
    assert.match(js['detalle.js'], /mostrarPanel\(panelDe\(boton\)\)/);
    assert.match(js['detalle.js'], /ocultarPanel\(panelDe\(boton\)\)/);
    assert.match(css, /\.vistas > \.vista \{ grid-area: 1 \/ 1; transition: opacity 220ms var\(--salida\); \}/);
    assert.match(js['historico.js'], /sale\.classList\.add\('vista-oculta'\)/);
    assert.match(html, /<div class="vistas">\s*<div id="vista-dia"/);
  });

  test('duraciones acotadas: interacciones ≤ 250 ms y datos ≤ 600 ms; sin rebotes', () => {
    assert.match(css, /--rapido: (1[5-9]\d|2[0-4]\d|250)ms;/);
    assert.match(css, /--datos: 600ms;/);
    assert.doesNotMatch(css + js['historico.js'], /ease\w*(Bounce|Elastic|Back)\b|\bbounce\b/, 'sin curvas de rebote (debounce no cuenta)');
    for (const m of css.matchAll(/cubic-bezier\(([^)]+)\)/g)) {
      const [, y1, , y2] = m[1].split(',').map(Number);
      assert.ok(y1 <= 1 && y2 <= 1, `sin sobrepaso: ${m[0]}`);
    }
  });
});
