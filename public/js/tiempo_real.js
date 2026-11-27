// Community360 · banda "Ahora" (EN VIVO). Todo sale del WebSocket /ws: mensajes `indicadores` y eventos.
// No hace peticiones REST de datos (solo /api/auth/me para confirmar la sesión antes de reconectar).
// Filtro por canal: las tarjetas usan `metricas_por_canal` del último `indicadores` y la actividad reciente
// se filtra aquí, en el cliente (el servidor difunde todos los eventos a todos).

import {
  $, crear, numero, fmtSentimiento, clasificar, hace, nombreTema, menosMovimiento,
  sesionExpirada, estaSaliendo, animarNumero, destellar, ponerEstado,
} from './util.js';
import { canalActual, alCambiarCanal, elegirCanal, registrarCanales } from './filtro.js';

const MAX_FEED = 8;
const MAX_MEMORIA = 60; // eventos guardados para poder filtrarlos por canal
const ESPERA_MIN = 1000;
const ESPERA_MAX = 30000;
const RESALTE_MS = 1500;
const SIN_DATOS_CANAL = 'Este canal no tiene datos para esta métrica';
const ETIQUETAS = { creada: 'Nueva', modificada: 'Editada', eliminada: 'Eliminada' };
const TIPOS = { interaccion_creada: 'creada', interaccion_modificada: 'modificada', interaccion_eliminada: 'eliminada' };

export function iniciarEnVivo({ alCambiar } = {}) {
  const chip = $('chip-conexion');
  const chipTexto = $('chip-texto');
  const banda = $('banda-vivo');
  const feed = $('feed');

  let ws = null;
  let intentos = 0;
  let temporizador = null;
  let conectado = false;
  let ultimaActualizacion = null; // ts del último mensaje `indicadores`
  let ultimos = null; // datos del último `indicadores`
  const eventos = []; // { op, x, anterior, ts }, el más nuevo primero

  // ---------------- Chip de conexión ----------------
  function pintarChip() {
    if (conectado) {
      chip.className = 'chip chip-ok';
      chipTexto.textContent = ultimaActualizacion ? `Conectado · actualizado ${hace(ultimaActualizacion)}` : 'Conectado';
    } else {
      chip.className = 'chip chip-aviso';
      chipTexto.textContent = intentos === 0 ? 'Conectando…' : 'Reconectando…';
    }
    banda.classList.toggle('desconectada', !conectado);
  }

  // ---------------- Conexión con espera creciente ----------------
  function conectar() {
    clearTimeout(temporizador);
    temporizador = null;
    if (estaSaliendo()) return;
    const protocolo = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocolo}//${window.location.host}/ws`);
    ws.addEventListener('open', () => {
      intentos = 0;
      conectado = true;
      pintarChip();
    });
    ws.addEventListener('message', (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      manejar(m);
    });
    ws.addEventListener('close', (ev) => {
      ws = null;
      conectado = false;
      if (estaSaliendo()) return;
      if (ev.code === 4001) return sesionExpirada('Tu sesión expiró. Vuelve a iniciar sesión para seguir viendo el panel.');
      if (ev.code === 4002) return sesionExpirada('Se cerró tu sesión. Vuelve a iniciar sesión.');
      reprogramar();
    });
  }

  async function reprogramar() {
    intentos++;
    pintarChip();
    // Un upgrade rechazado (401) llega como cierre 1006 sin detalle: se confirma la sesión por REST.
    try {
      const r = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) return sesionExpirada();
    } catch {
      /* sin red: se sigue intentando */
    }
    const tope = Math.min(ESPERA_MAX, ESPERA_MIN * 2 ** (intentos - 1));
    const espera = Math.round(tope / 2 + Math.random() * (tope / 2));
    chip.title = `Nuevo intento en ${Math.ceil(espera / 1000)} s`;
    temporizador = setTimeout(conectar, espera);
  }

  window.addEventListener('online', () => {
    if (!ws && temporizador) conectar();
  });
  window.addEventListener('pagehide', () => {
    if (ws) ws.close(1000);
  });

  // ---------------- Mensajes ----------------
  function manejar(m) {
    if (!m || typeof m.tipo !== 'string') return;
    if (m.tipo === 'indicadores') {
      ultimaActualizacion = m.ts;
      ultimos = m.datos;
      if (ultimos && Array.isArray(ultimos.por_canal)) registrarCanales(ultimos.por_canal.map((f) => f.categoria));
      pintarIndicadores(true);
      pintarChip();
      return;
    }
    const op = TIPOS[m.tipo];
    if (op && m.datos && m.datos.interaccion) {
      eventos.unshift({ op, x: m.datos.interaccion, anterior: m.datos.anterior || null, ts: m.ts });
      eventos.length = Math.min(eventos.length, MAX_MEMORIA);
      pintarFeed(eventos[0]);
      if (alCambiar) alCambiar();
    }
  }

  // ---------------- Tarjetas ----------------
  const tarjetaVivo = (clave) => document.querySelector(`[data-vivo="${clave}"]`);
  const ZONAS_VIVO = () => [tarjetaVivo('total'), tarjetaVivo('sentimiento'), tarjetaVivo('24h'), $('zona-canales')];
  let primeraVez = true;

  /** `enVivo`: el cambio llegó por WebSocket (destello); false = cambio de filtro (solo transición). */
  function pintarIndicadores(enVivo = false) {
    const d = ultimos;
    if (!d) return;
    if (primeraVez) {
      for (const z of ZONAS_VIVO()) ponerEstado(z, 'ok'); // fuera esqueletos
      primeraVez = false;
    }
    const canal = canalActual();
    let total = d.total_interacciones;
    let s = d.sentimiento_promedio;
    let ult24 = d.ultimas_24h;
    let sinDatos = false;
    if (canal) {
      const m = d.metricas_por_canal && d.metricas_por_canal[canal];
      sinDatos = !m || m.total === 0;
      total = m ? m.total : 0;
      s = m ? m.sentimiento_promedio : null;
      ult24 = m ? m.ultimas_24h : 0;
    }
    // Conteo animado (≤ 600 ms, ease-out); si el valor cambió en vivo, destello suave de la tarjeta
    if (animarNumero($('kpi-total'), total) && enVivo) destellar(tarjetaVivo('total'));
    $('kpi-total-sub').textContent = canal ? `en ${canal}` : 'en total';
    if (animarNumero($('kpi-24h'), ult24) && enVivo) destellar(tarjetaVivo('24h'));
    $('kpi-24h-sub').textContent = canal ? `interacciones nuevas en ${canal}` : 'interacciones nuevas';

    const clase = clasificar(s);
    const valor = fmtSentimiento(s);
    if (s === null) {
      $('kpi-sent').textContent = valor;
      delete $('kpi-sent').dataset.valor;
    } else if (animarNumero($('kpi-sent'), s, fmtSentimiento) && enVivo) {
      destellar(tarjetaVivo('sentimiento'));
    }
    const palabra = $('kpi-sent-palabra');
    palabra.textContent = sinDatos || s === null ? (canal ? SIN_DATOS_CANAL : 'Aún no hay datos') : clase.palabra;
    palabra.className = `palabra palabra-${sinDatos || s === null ? 'sin-datos' : clase.clave}`;
    const posicion = s === null ? 50 : ((Math.max(-1, Math.min(1, s)) + 1) / 2) * 100;
    $('kpi-marcador').style.left = `${posicion}%`;
    $('kpi-marcador').hidden = s === null;
    $('kpi-escala').setAttribute(
      'aria-label',
      s === null
        ? `Sentimiento promedio: ${canal ? SIN_DATOS_CANAL : 'sin datos'}`
        : `Sentimiento promedio ${valor} (${clase.palabra}) en una escala de −1 a +1${canal ? `, canal ${canal}` : ''}`
    );

    pintarCanales(d.por_canal || []);
  }

  /**
   * Barras de canal: cada una es un botón que aplica (o quita) el filtro.
   * Se actualizan EN SU SITIO: las nuevas crecen desde 0 y las existentes cambian de ancho con transición
   * (no se redibujan de golpe), y el foco del teclado se conserva.
   */
  function pintarCanales(filas) {
    const caja = $('canales');
    if (filas.length === 0) {
      caja.replaceChildren(crear('p', 'estado-texto', 'Aún no hay datos.'));
      return;
    }
    const canal = canalActual();
    const max = Math.max(...filas.map((f) => f.total), 1);
    const existentes = new Map([...caja.querySelectorAll('.barra-fila')].map((b) => [b.dataset.canal, b]));
    const orden = filas.map((f) => {
      const elegido = f.categoria === canal;
      let fila = existentes.get(f.categoria);
      let nueva = false;
      if (!fila) {
        nueva = true;
        fila = crear('button', `barra-fila${elegido ? ' elegida' : ''}`);
        fila.type = 'button';
        fila.dataset.canal = f.categoria;
        const pista = crear('span', 'barra-pista');
        const relleno = crear('span', 'barra-relleno');
        relleno.style.width = '0%';
        pista.append(relleno);
        fila.append(crear('span', 'barra-nombre', f.categoria), pista, crear('span', 'barra-valor'));
      }
      fila.classList.toggle('elegida', elegido);
      fila.setAttribute('aria-pressed', elegido ? 'true' : 'false');
      fila.setAttribute(
        'aria-label',
        `${f.categoria}: ${numero.format(f.total)} interacciones. ${elegido ? 'Filtro activo; pulsa para quitarlo' : 'Pulsa para ver solo este canal'}`
      );
      animarNumero(fila.querySelector('.barra-valor'), f.total);
      const ancho = `${(f.total / max) * 100}%`;
      const relleno = fila.querySelector('.barra-relleno');
      if (nueva && !menosMovimiento()) requestAnimationFrame(() => requestAnimationFrame(() => (relleno.style.width = ancho)));
      else relleno.style.width = ancho;
      return fila;
    });
    const vigentes = new Set(orden);
    for (const hijo of [...caja.children]) if (!vigentes.has(hijo)) hijo.remove();
    orden.forEach((fila, i) => {
      if (caja.children[i] !== fila) caja.insertBefore(fila, caja.children[i] || null);
    });
  }

  $('canales').addEventListener('click', (ev) => {
    const b = ev.target.closest('.barra-fila');
    if (!b) return;
    elegirCanal(b.dataset.canal === canalActual() ? null : b.dataset.canal);
  });

  // ---------------- Actividad reciente (filtrada en el cliente) ----------------
  const coincide = (e, canal) => !canal || e.x.canal === canal || (e.anterior && e.anterior.canal === canal);

  function pintarFeed(nuevo) {
    const canal = canalActual();
    const visibles = eventos.filter((e) => coincide(e, canal)).slice(0, MAX_FEED);
    if (visibles.length === 0) {
      const texto = canal
        ? `Aún no hay actividad de ${canal} en esta sesión.`
        : 'Aún no hay actividad en esta sesión. Los cambios hechos desde Postman aparecerán aquí.';
      feed.replaceChildren(crear('li', 'vacio', texto));
      return;
    }
    feed.replaceChildren(
      ...visibles.map((e) => {
        const li = crear('li', `evento evento-${e.op}`);
        li.append(
          crear('span', 'etiqueta-evento', ETIQUETAS[e.op]),
          crear('span', 'evento-texto', `${e.x.canal} · ${nombreTema(e.x.tema)}`)
        );
        const cuando = crear('time', 'evento-hace', hace(e.ts));
        cuando.dateTime = e.ts;
        li.append(cuando);
        // El evento recién llegado entra deslizándose desde arriba con un resaltado breve y luego se calma
        if (e === nuevo && !menosMovimiento()) {
          li.classList.add('evento-nuevo', 'resaltado');
          setTimeout(() => li.classList.remove('resaltado'), RESALTE_MS);
        }
        return li;
      })
    );
  }

  // Al cambiar el filtro, la banda EN VIVO se repinta al instante con lo que ya llegó por WebSocket
  alCambiarCanal(() => {
    pintarIndicadores(false); // transición de las cifras, sin destello (no es un cambio en vivo)
    pintarFeed(null);
  });

  // "hace X" del chip y del feed
  setInterval(() => {
    if (conectado) pintarChip();
    for (const t of feed.querySelectorAll('time.evento-hace')) t.textContent = hace(t.dateTime);
  }, 1000);

  // Esqueletos con shimmer hasta que llegue el primer `indicadores`
  for (const z of ZONAS_VIVO()) ponerEstado(z, 'cargando');
  pintarChip();
  conectar();
}
