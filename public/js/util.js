// Community360 · utilidades compartidas del dashboard (módulo ES, sin dependencias).
// Todo el texto se escribe con textContent: nunca innerHTML.

export const $ = (id) => document.getElementById(id);

export const numero = new Intl.NumberFormat('es-MX');
export const decimal1 = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const horaCorta = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });
export const fechaCorta = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export const UMBRAL = Object.freeze({ positivo: 0.05, negativo: -0.05 });
const MENOS = '−'; // signo menos tipográfico

/** +0.18 / −0.05 / 0.00 (2 decimales, con signo) */
export function fmtSentimiento(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const r = Math.round(Number(v) * 100) / 100;
  if (r === 0) return '0.00';
  return (r > 0 ? '+' : MENOS) + Math.abs(r).toFixed(2);
}

/** Clasificación con los umbrales del proyecto: ≥ +0.05 positivo, ≤ −0.05 negativo, resto neutro. */
export function clasificar(v) {
  if (v === null || v === undefined) return { clave: 'neutro', palabra: '—' };
  if (v >= UMBRAL.positivo) return { clave: 'positivo', palabra: 'Positivo' };
  if (v <= UMBRAL.negativo) return { clave: 'negativo', palabra: 'Negativo' };
  return { clave: 'neutro', palabra: 'Neutro' };
}

export const pct = (x) => `${decimal1.format(x)} %`;

/** "hace 5 s", "hace 3 min", "hace 2 h", "hace 4 d" */
export function hace(fecha) {
  const s = Math.max(0, Math.round((Date.now() - new Date(fecha).getTime()) / 1000));
  if (s < 60) return `hace ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} d`;
}

// Nombres legibles de los temas del ETL (si llega uno nuevo, se usa el valor con espacios).
const TEMAS = {
  musica: 'Música',
  eventos_convenciones: 'Eventos y convenciones',
  videojuegos: 'Videojuegos',
  fursuits: 'Fursuits',
  reglas_moderacion: 'Reglas y moderación',
  arte_comisiones: 'Arte y comisiones',
  seguridad_privacidad: 'Seguridad y privacidad',
  memes_humor: 'Memes y humor',
};
export function nombreTema(t) {
  if (t === null || t === undefined) return '—';
  if (TEMAS[t]) return TEMAS[t];
  const s = String(t).replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Crea un elemento con clase y texto. */
export function crear(etiqueta, clase, texto) {
  const e = document.createElement(etiqueta);
  if (clase) e.className = clase;
  if (texto !== undefined && texto !== null) e.textContent = String(texto);
  return e;
}

export const menosMovimiento = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Lee un token de color definido en :root (dashboard.css). */
export function token(nombre) {
  return getComputedStyle(document.documentElement).getPropertyValue(nombre).trim();
}

/** Añade ?canal= (o &canal=) a una URL si hay canal elegido. */
export function conCanal(url, canal) {
  if (!canal) return url;
  return url + (url.includes('?') ? '&' : '?') + 'canal=' + encodeURIComponent(canal);
}

/** Error de petición cancelada (AbortController): no se muestra al usuario. */
export const esCancelada = (err) => Boolean(err && err.name === 'AbortError');

// ---------------- Sesión ----------------
let saliendo = false;
export const marcarSalida = () => {
  saliendo = true;
};
export const estaSaliendo = () => saliendo;

/** Muestra un aviso y vuelve al login (una sola vez). */
export function sesionExpirada(mensaje = 'Tu sesión expiró. Vuelve a iniciar sesión para seguir viendo el panel.') {
  if (saliendo) return;
  saliendo = true;
  const aviso = $('aviso-sesion');
  if (aviso) {
    $('aviso-sesion-texto').textContent = mensaje;
    aviso.hidden = false;
  }
  setTimeout(() => window.location.replace('/login'), 3000);
}

export class ErrorHttp extends Error {
  constructor(estado) {
    super(`HTTP ${estado}`);
    this.estado = estado;
  }
}

/** GET JSON con la cookie de sesión. 401 -> aviso de sesión expirada. */
export async function obtenerJson(url, { signal } = {}) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal });
  if (r.status === 401) {
    sesionExpirada();
    throw new ErrorHttp(401);
  }
  if (!r.ok) throw new ErrorHttp(r.status);
  const datos = await r.json();
  // Si se canceló mientras se leía el cuerpo, se descarta (evita pintar respuestas de un filtro anterior)
  if (signal && signal.aborted) throw new DOMException('Cancelada', 'AbortError');
  return datos;
}

/** Mensaje corto para el usuario según el error. */
export function mensajeError(err) {
  if (err instanceof ErrorHttp && err.estado === 503) return 'La base de datos no responde por ahora.';
  if (err instanceof ErrorHttp && err.estado === 401) return 'Tu sesión terminó.';
  if (err instanceof ErrorHttp) return 'No se pudieron cargar los datos.';
  return 'Sin conexión con el servidor.';
}

/** Bloques de esqueleto según el tipo de contenido de la tarjeta (data-esqueleto). */
function esqueleto(tipo) {
  const b = (clase) => {
    const e = crear('span', `esqueleto ${clase}`);
    e.setAttribute('aria-hidden', 'true');
    return e;
  };
  if (tipo === 'grafica') return [b('esqueleto-linea esqueleto-corta'), b('esqueleto-grafica')];
  if (tipo === 'barras') return [b('esqueleto-barra'), b('esqueleto-barra'), b('esqueleto-barra esqueleto-corta')];
  return [b('esqueleto-cifra'), b('esqueleto-linea'), b('esqueleto-linea esqueleto-corta')];
}

// ---------------- Movimiento: conteo de cifras y destello ----------------
const animaciones = new WeakMap();
const DURACION_DATOS = 600;
const salidaSuave = (p) => 1 - (1 - p) ** 4; // ease-out (cuártica), sin rebote

/**
 * Lleva el texto de `el` hasta `destino` con un conteo animado (≤ 600 ms, ease-out).
 * La primera vez cuenta desde 0; después, desde el valor anterior. Con prefers-reduced-motion es instantáneo.
 * Devuelve true si el valor cambió respecto al anterior (útil para el destello).
 */
export function animarNumero(el, destino, formato = (v) => numero.format(Math.round(v))) {
  const previo = el.dataset.valor === undefined ? null : Number(el.dataset.valor);
  el.dataset.valor = String(destino);
  const cancelar = animaciones.get(el);
  if (cancelar) cancelAnimationFrame(cancelar);
  const desde = previo === null ? 0 : previo;
  if (menosMovimiento() || desde === destino) {
    el.textContent = formato(destino);
    return previo !== null && previo !== destino;
  }
  const inicio = performance.now();
  const paso = (ahora) => {
    const p = Math.min(1, (ahora - inicio) / DURACION_DATOS);
    el.textContent = formato(p === 1 ? destino : desde + (destino - desde) * salidaSuave(p));
    if (p < 1) animaciones.set(el, requestAnimationFrame(paso));
    else animaciones.delete(el);
  };
  animaciones.set(el, requestAnimationFrame(paso));
  return previo !== null && previo !== destino;
}

/** Destello suave del fondo de una tarjeta (≤ 800 ms) cuando un valor cambia en vivo. */
export function destellar(tarjeta) {
  if (!tarjeta || menosMovimiento()) return;
  tarjeta.classList.remove('destello');
  void tarjeta.offsetWidth; // reinicia la animación si llega otro cambio
  tarjeta.classList.add('destello');
  setTimeout(() => tarjeta.classList.remove('destello'), 800);
}

/** Entrada escalonada de las tarjetas: fade + subida de 8 px, ~60 ms entre cada una (solo CSS + una variable). */
export function animarEntrada(elementos) {
  if (menosMovimiento()) return;
  [...elementos].forEach((el, i) => {
    el.style.setProperty('--orden', String(i)); // CSSOM: permitido por la CSP (no es un atributo style en línea)
    el.classList.add('entrada');
    el.addEventListener('animationend', () => el.classList.remove('entrada'), { once: true });
  });
}

/**
 * Estado visual de una tarjeta: 'cargando' | 'vacio' | 'error' | 'desactualizado' | 'ok'.
 * - error: no hay datos que mostrar (oculta el contenido).
 * - desactualizado: falló una recarga pero se conservan los datos anteriores (el contenido sigue visible).
 * La tarjeta tiene un .cuerpo (contenido) y un .estado-tarjeta (mensaje + botón Reintentar).
 */
export function ponerEstado(tarjeta, estado, { mensaje, reintentar } = {}) {
  tarjeta.dataset.estado = estado;
  tarjeta.setAttribute('aria-busy', estado === 'cargando' ? 'true' : 'false');
  const caja = tarjeta.querySelector(':scope > .estado-tarjeta');
  if (!caja) return;
  caja.replaceChildren();
  if (estado === 'ok') return;
  if (estado === 'cargando') {
    // Esqueleto con shimmer (sin animación con prefers-reduced-motion) + texto para lectores de pantalla
    caja.append(crear('span', 'solo-lector', 'Cargando…'), ...esqueleto(tarjeta.dataset.esqueleto));
    return;
  }
  const textos = {
    cargando: 'Cargando…',
    vacio: 'Aún no hay datos.',
    error: 'No se pudieron cargar los datos.',
    desactualizado: 'No se pudo actualizar; se muestran los datos anteriores.',
  };
  const texto = estado === 'desactualizado' && mensaje ? `${mensaje} Se muestran los datos anteriores.` : mensaje || textos[estado];
  caja.append(crear('p', 'estado-texto', texto));
  if ((estado === 'error' || estado === 'desactualizado') && reintentar) {
    const b = crear('button', 'boton boton-secundario', 'Reintentar');
    b.type = 'button';
    b.addEventListener('click', reintentar);
    caja.append(b);
  }
}
