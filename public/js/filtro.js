// Community360 · filtro global por canal (control de VISTA: no crea, edita ni borra datos).
// - Chips "Todos" + uno por canal, tomados de /api/estadisticas/por-canal (nunca escritos a mano).
// - El canal elegido vive en la URL (?canal=Facebook); un valor que no exista se ignora.
// - Los módulos se suscriben con alCambiarCanal(fn) y leen el valor con canalActual().

import { $, crear, numero, obtenerJson, mensajeError } from './util.js';

let canal = null;
let catalogo = []; // nombres de canal válidos
const conocidos = new Set(); // canales vistos por el WebSocket antes de recargar el catálogo
const suscriptores = new Set();

export const canalActual = () => canal;
export const alCambiarCanal = (fn) => suscriptores.add(fn);
const valido = (c) => catalogo.includes(c) || conocidos.has(c);

function escribirUrl() {
  try {
    const url = new URL(window.location.href);
    if (canal) url.searchParams.set('canal', canal);
    else url.searchParams.delete('canal');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    /* sin History API: el filtro sigue funcionando, solo no queda en la URL */
  }
}

function pintar() {
  for (const b of $('filtro-chips').querySelectorAll('.chip-filtro')) {
    const activo = (b.dataset.canal || null) === canal;
    b.setAttribute('aria-pressed', activo ? 'true' : 'false');
  }
  // «Mostrando solo: <canal>» + «Restablecer» en el encabezado superior y en la cabecera de cada banda
  for (const e of document.querySelectorAll('.mostrando-canal')) {
    e.hidden = !canal;
    e.querySelector('.mostrando-nombre').textContent = canal || '';
  }
}

/** Elige un canal (o null = Todos). Ignora valores que no estén en el catálogo. */
export function elegirCanal(nuevo) {
  const c = nuevo && valido(nuevo) ? nuevo : null;
  if (c === canal) return;
  canal = c;
  escribirUrl();
  pintar();
  for (const fn of suscriptores) fn(canal);
}

/** El WebSocket informa canales nuevos (p. ej. creados desde Postman) antes de que se recargue el catálogo. */
export function registrarCanales(nombres) {
  for (const n of nombres) conocidos.add(n);
}

/**
 * Pinta los chips actualizando EN SU SITIO los que ya existen (no se regeneran): así el foco del teclado
 * y la transición de color del chip elegido se conservan aunque el catálogo se recargue.
 */
function pintarChips(filas) {
  const caja = $('filtro-chips');
  const existentes = new Map([...caja.querySelectorAll('.chip-filtro')].map((b) => [b.dataset.canal, b]));
  const todos = existentes.get('') || Object.assign(crear('button', 'chip-filtro', 'Todos'), { type: 'button' });
  todos.dataset.canal = '';
  const orden = [todos];
  for (const f of filas) {
    let b = existentes.get(f.categoria);
    if (!b) {
      b = crear('button', 'chip-filtro');
      b.type = 'button';
      b.dataset.canal = f.categoria;
      b.append(crear('span', 'chip-nombre', f.categoria), crear('span', 'chip-cuenta'));
    }
    b.querySelector('.chip-cuenta').textContent = numero.format(f.total);
    b.setAttribute('aria-label', `${f.categoria}, ${numero.format(f.total)} interacciones`);
    orden.push(b);
  }
  const vigentes = new Set(orden);
  for (const b of existentes.values()) if (!vigentes.has(b)) b.remove();
  orden.forEach((b, i) => {
    if (caja.children[i] !== b) caja.insertBefore(b, caja.children[i] || null);
  });
  pintar();
}

/** Carga (o recarga) el catálogo de canales. Si el canal elegido dejó de existir, vuelve a "Todos". */
export async function cargarCatalogo() {
  const error = $('filtro-error');
  try {
    const d = await obtenerJson('/api/estadisticas/por-canal');
    const filas = [...d.datos].sort((a, b) => String(a.categoria).localeCompare(String(b.categoria), 'es'));
    catalogo = filas.map((f) => f.categoria);
    pintarChips(filas);
    error.hidden = true;
    if (canal && !catalogo.includes(canal) && !conocidos.has(canal)) elegirCanal(null);
  } catch (err) {
    error.textContent = `No se pudieron cargar los canales. ${mensajeError(err)}`;
    error.hidden = false;
  }
}

/** Lee ?canal= de la URL, carga el catálogo y valida el valor. */
export async function iniciarFiltro() {
  let deUrl = null;
  try {
    deUrl = new URL(window.location.href).searchParams.get('canal');
  } catch {
    deUrl = null;
  }

  // Un solo listener para todos los chips (se regeneran al recargar el catálogo)
  $('filtro-chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('.chip-filtro');
    if (b) elegirCanal(b.dataset.canal || null);
  });
  // Todos los «Restablecer» (encabezado y bandas) vuelven a «Todos»; el foco pasa a ese chip porque el botón se oculta
  for (const b of document.querySelectorAll('.boton-restablecer')) {
    b.addEventListener('click', () => {
      elegirCanal(null);
      $('filtro-chips').querySelector('.chip-filtro').focus({ preventScroll: false });
    });
  }

  await cargarCatalogo();
  if (deUrl && catalogo.includes(deUrl)) {
    elegirCanal(deUrl); // avisa a la banda EN VIVO (los historiales aún no se han iniciado)
  } else if (deUrl) {
    escribirUrl(); // valor inexistente: se ignora y se quita de la URL
  }
}
