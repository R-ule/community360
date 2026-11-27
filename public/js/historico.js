// Community360 · bandas "Para decidir" e "Historial" (HISTÓRICO, por REST /api/estadisticas/*).
// Se recargan con el botón "Actualizar datos", al cambiar el filtro de canal y, con debounce de 2 s,
// cuando llega un evento por WebSocket. Cada recarga cancela la anterior (AbortController) para que una
// respuesta vieja (de otro canal) no pise a la nueva. Mientras llegan los datos nuevos se conservan los anteriores.
// Los paneles de detalle se llenan con las mismas respuestas (sin peticiones extra).
// Colores: solo variables CSS de :root, leídas con getComputedStyle (token()).

import {
  $, crear, numero, decimal1, pct, horaCorta, fechaCorta, nombreTema, menosMovimiento, token,
  obtenerJson, ponerEstado, mensajeError, conCanal, esCancelada, animarNumero,
} from './util.js';
import { canalActual, alCambiarCanal, cargarCatalogo } from './filtro.js';

const DEBOUNCE_MS = 2000;
const TOP_TEMAS = 6;
const TOP_DETALLE = 5;
const DIAS_SERIE = 30;
const UN_DIA = 24 * 60 * 60 * 1000;
const DIAS_CORTOS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const CLAVE_VISTA = 'c360.vistaActividad';
const SIN_DATOS_CANAL = 'Este canal no tiene datos para esta métrica.';
const MUESTRA_INSUFICIENTE = 'Muestra insuficiente para proteger la privacidad.';

const graficas = {}; // instancias de Chart.js, se reutilizan entre recargas

const tarjeta = (seccion) => document.querySelector(`[data-seccion="${seccion}"]`);
const chartDisponible = () => typeof window.Chart === 'function';
const SIN_CHART = { estado: 'error', mensaje: 'No se pudo cargar la librería de gráficas.' };
/** GET con el canal elegido y la señal de cancelación de esta recarga. */
const pedir = (url, signal) => obtenerJson(conCanal(url, canalActual()), { signal });
/** Estado "sin datos": con filtro, el mensaje lo dice explícitamente. */
const sinDatos = (general) => ({ estado: 'vacio', mensaje: canalActual() ? SIN_DATOS_CANAL : general });

function configurarChart() {
  if (!chartDisponible()) return;
  const { Chart } = window;
  Chart.defaults.color = token('--muted');
  Chart.defaults.borderColor = token('--grid');
  Chart.defaults.font.family = 'system-ui, "Segoe UI Variable", "Inter", sans-serif';
  Chart.defaults.font.size = 12;
  Chart.defaults.maintainAspectRatio = false;
  // Crecen desde 0 al cargar y se reaniman al cambiar los datos (canal / evento); sin animación con reduced-motion
  Chart.defaults.animation = menosMovimiento() ? false : { duration: 600, easing: 'easeOutQuart' };
  Chart.defaults.plugins.legend.display = false;
  // Tooltips con el estilo de las tarjetas (colores leídos de :root)
  Object.assign(Chart.defaults.plugins.tooltip, {
    backgroundColor: token('--surface'),
    titleColor: token('--text'),
    bodyColor: token('--text'),
    borderColor: token('--line'),
    borderWidth: 1,
    cornerRadius: 12,
    padding: 12,
    boxPadding: 6,
    usePointStyle: true,
    caretSize: 6,
  });
  Chart.defaults.plugins.tooltip.titleFont = { weight: '600' };
}

/** Ejes casi invisibles: cuadrícula tenue y sin línea de borde. */
const ejeLimpio = (extra = {}) => ({ border: { display: false }, grid: { color: token('--grid') }, ...extra });

/** Área degradada bajo la línea: de --area a --area-0 (colores de :root). */
function areaDegradada(ctx) {
  const { chart } = ctx;
  const zona = chart.chartArea;
  if (!zona) return token('--area');
  const g = chart.ctx.createLinearGradient(0, zona.top, 0, zona.bottom);
  g.addColorStop(0, token('--area'));
  g.addColorStop(1, token('--area-0'));
  return g;
}

/** Crea la gráfica la primera vez; después solo cambia los datos (update sin animación = sin parpadeo). */
function dibujar(clave, lienzo, config, etiquetaAria) {
  lienzo.setAttribute('aria-label', etiquetaAria);
  const g = graficas[clave];
  if (g) {
    g.data.labels = config.data.labels;
    g.data.datasets.forEach((ds, i) => {
      ds.data = config.data.datasets[i].data;
    });
    g.update(); // transición animada desde los valores anteriores (no se redibuja de golpe)
    return;
  }
  graficas[clave] = new window.Chart(lienzo, config);
}

/** Fila de un panel de detalle: nombre a la izquierda, valor a la derecha (todo en texto). */
function fila(nombre, valor, detalle) {
  const li = crear('li', 'panel-fila');
  li.append(crear('span', 'panel-nombre', nombre), crear('span', 'panel-valor', valor));
  if (detalle) li.append(crear('span', 'panel-detalle-texto', detalle));
  return li;
}
const mensajeLista = (texto) => crear('li', 'estado-texto', texto);
const dias = (n) => `${numero.format(n)} ${n === 1 ? 'día' : 'días'}`;
const usuarios = (n) => `${numero.format(n)} ${n === 1 ? 'usuario' : 'usuarios'}`;
const conCanalTexto = (texto) => (canalActual() ? `${texto} en ${canalActual()}` : texto);

// =============== Banda 2 · Para decidir (tarjeta + panel de detalle) ===============
async function cargarRiesgo(signal) {
  const d = await pedir('/api/estadisticas/usuarios-en-riesgo', signal);
  if (d.con_actividad === 0) {
    const v = sinDatos('Aún no hay usuarios con actividad registrada.');
    $('riesgo-tramos').replaceChildren(mensajeLista(v.mensaje));
    $('riesgo-resumen').replaceChildren();
    return v;
  }
  animarNumero($('riesgo-cifra'), d.en_riesgo, (v) => usuarios(Math.round(v)));
  $('riesgo-texto').textContent = conCanalTexto(`sin actividad en los últimos ${d.dias} días`);
  $('riesgo-sub').textContent = `de ${numero.format(d.con_actividad)} con actividad registrada${canalActual() ? ` en ${canalActual()}` : ''} (${pct(d.porcentaje_en_riesgo)})`;

  const tramos = Array.isArray(d.tramos) ? d.tramos : [];
  $('riesgo-tramos').replaceChildren(
    ...tramos.map((t, i) => {
      const nombre =
        t.hasta_dias === null
          ? `${dias(t.desde_dias)} o más`
          : i === 0
            ? `Más de ${dias(t.desde_dias)} y menos de ${dias(t.hasta_dias)}`
            : `De ${dias(t.desde_dias)} a menos de ${dias(t.hasta_dias)}`;
      return fila(nombre, usuarios(t.usuarios));
    })
  );
  $('riesgo-resumen').replaceChildren(
    fila('Con actividad registrada', usuarios(d.con_actividad)),
    fila('Activos (no en riesgo)', usuarios(d.activos ?? d.con_actividad - d.en_riesgo)),
    fila('En riesgo', usuarios(d.en_riesgo)),
    fila(canalActual() ? `Sin interacciones en ${canalActual()}` : 'Nunca activos (sin interacciones)', usuarios(d.nunca_activos))
  );
  return 'ok';
}

async function cargarModeracion(signal) {
  const d = await pedir('/api/estadisticas/temas-criticos', signal);
  const top = d.datos[0];
  if (!top) {
    const v = sinDatos('Aún no hay temas con al menos 5 interacciones.');
    $('moderacion-top').replaceChildren(mensajeLista(v.mensaje));
    return v;
  }
  if (top.negativas === 0) {
    $('moderacion-cifra').textContent = 'Ninguno';
    $('moderacion-texto').textContent = conCanalTexto('ningún tema tiene mensajes negativos');
    $('moderacion-sub').textContent = `${d.datos.length} temas revisados`;
  } else {
    $('moderacion-cifra').textContent = nombreTema(top.tema);
    $('moderacion-texto').textContent = conCanalTexto(`${pct(top.porcentaje_negativas)} de sus mensajes son negativos`);
    $('moderacion-sub').textContent = `${numero.format(top.negativas)} de ${numero.format(top.total)} interacciones con sentimiento menor a −0.05`;
  }
  $('moderacion-top').replaceChildren(
    ...d.datos.slice(0, TOP_DETALLE).map((t) =>
      fila(nombreTema(t.tema), `${pct(t.porcentaje_negativas)} negativas`, `${numero.format(t.negativas)} de ${numero.format(t.total)} interacciones`)
    )
  );
  return 'ok';
}

async function cargarEvento(signal) {
  const d = await pedir('/api/estadisticas/por-estado', signal);
  const listas = [$('evento-top'), $('evento-paises-lista')];
  const avisoPaises = $('evento-paises-aviso');

  // Regla de privacidad: con menos de 3 usuarios en el grupo no se muestra ningún reparto
  if (d.muestra_insuficiente) {
    for (const l of listas) l.replaceChildren(mensajeLista(MUESTRA_INSUFICIENTE));
    avisoPaises.hidden = true;
    $('evento-total').textContent = '';
    return { estado: 'vacio', mensaje: MUESTRA_INSUFICIENTE };
  }
  const grupos = d.datos.filter((f) => f.estado !== null);
  const otros = d.datos.find((f) => f.estado === null);
  if (d.total_con_ubicacion === 0) {
    const v = sinDatos('Aún no hay usuarios con ubicación.');
    for (const l of listas) l.replaceChildren(mensajeLista(v.mensaje));
    avisoPaises.hidden = true;
    $('evento-total').textContent = '';
    return v;
  }

  // Tarjeta: el estado con más usuarios, siempre con su país
  if (grupos.length > 0) {
    const top = grupos[0];
    $('evento-cifra').textContent = `${top.estado}, ${top.pais}`;
    $('evento-texto').textContent = conCanalTexto(`${pct(top.porcentaje)} de los usuarios con ubicación`);
    $('evento-sub').textContent = `${numero.format(top.usuarios)} de ${numero.format(d.total_con_ubicacion)} usuarios`;
  } else {
    $('evento-cifra').textContent = 'Sin estado destacado';
    $('evento-texto').textContent = `ningún estado reúne al menos ${d.minimo_por_grupo} usuarios`;
    $('evento-sub').textContent = `${numero.format(d.total_con_ubicacion)} usuarios con ubicación`;
  }

  // Pestaña «Estados»
  const filasEstados = grupos.slice(0, TOP_DETALLE).map((g) => fila(`${g.estado}, ${g.pais}`, usuarios(g.usuarios), pct(g.porcentaje)));
  if (otros) filasEstados.push(fila(`Otros (grupos de menos de ${d.minimo_por_grupo} usuarios)`, usuarios(otros.usuarios), pct(otros.porcentaje)));
  $('evento-top').replaceChildren(...(filasEstados.length ? filasEstados : [mensajeLista('Aún no hay datos.')]));

  // Pestaña «Países»: si todos están en un mismo país, se dice en vez de mostrar una sola fila
  const paises = Array.isArray(d.paises) ? d.paises : [];
  const reales = paises.filter((p) => p.pais !== 'Otros');
  if (reales.length === 1 && paises.length === 1) {
    avisoPaises.textContent = `Todos los usuarios con ubicación están en ${reales[0].pais} (${usuarios(reales[0].usuarios)}).`;
    avisoPaises.hidden = false;
    $('evento-paises-lista').replaceChildren();
  } else {
    avisoPaises.hidden = true;
    const filasPaises = reales.slice(0, TOP_DETALLE).map((p) => fila(p.pais, usuarios(p.usuarios), pct(p.porcentaje)));
    const otrosPais = paises.find((p) => p.pais === 'Otros');
    if (otrosPais) filasPaises.push(fila(`Otros (países con menos de ${d.minimo_por_grupo} usuarios)`, usuarios(otrosPais.usuarios), pct(otrosPais.porcentaje)));
    $('evento-paises-lista').replaceChildren(...(filasPaises.length ? filasPaises : [mensajeLista('Aún no hay datos.')]));
  }
  $('evento-total').textContent = `Total con ubicación${canalActual() ? ` (con actividad en ${canalActual()})` : ''}: ${usuarios(d.total_con_ubicacion)}. Solo cuenta a quienes aceptaron compartir su ubicación.`;
  return 'ok';
}

// =============== Banda 3 · Historial ===============
async function cargarTemas(signal) {
  const d = await pedir('/api/estadisticas/por-tema', signal);
  if (!d.total) return sinDatos('Aún no hay datos.');
  if (!chartDisponible()) return SIN_CHART;
  const top = d.datos.slice(0, TOP_TEMAS).map((f) => ({ etiqueta: nombreTema(f.categoria), total: f.total }));
  const resto = d.datos.slice(TOP_TEMAS).reduce((a, f) => a + f.total, 0);
  if (resto > 0) top.push({ etiqueta: 'Otros', total: resto });

  dibujar(
    'temas',
    $('g-temas'),
    {
      type: 'bar',
      data: {
        labels: top.map((t) => t.etiqueta),
        datasets: [{ data: top.map((t) => t.total), backgroundColor: token('--accent'), hoverBackgroundColor: token('--accent-hover'), borderRadius: 8, borderSkipped: false, maxBarThickness: 22 }],
      },
      options: {
        indexAxis: 'y',
        scales: {
          x: ejeLimpio({ beginAtZero: true, ticks: { precision: 0 } }),
          y: { border: { display: false }, grid: { display: false }, ticks: { color: token('--text') } },
        },
        plugins: {
          tooltip: { callbacks: { label: (c) => ` ${numero.format(c.raw)} interacciones (${pct((c.raw / d.total) * 100)})` } },
        },
      },
    },
    `Temas con más actividad${canalActual() ? ` en ${canalActual()}` : ''}: ${top.map((t) => `${t.etiqueta} ${numero.format(t.total)}`).join(', ')}`
  );
  return 'ok';
}

async function cargarSentimiento(signal) {
  const d = await pedir('/api/estadisticas/por-sentimiento', signal);
  if (!d.total) return sinDatos('Aún no hay datos.');
  if (!chartDisponible()) return SIN_CHART;
  const por = Object.fromEntries(d.datos.map((f) => [f.categoria, f]));
  const orden = [
    { clave: 'positivo', nombre: 'Positivo', color: token('--pos') },
    { clave: 'neutro', nombre: 'Neutro', color: token('--neu') },
    { clave: 'negativo', nombre: 'Negativo', color: token('--neg') },
  ].map((o) => ({ ...o, total: por[o.clave] ? por[o.clave].total : 0, porcentaje: por[o.clave] ? por[o.clave].porcentaje : 0 }));

  animarNumero($('dona-total'), d.total);
  $('leyenda-sentimiento').replaceChildren(
    ...orden.map((o) => {
      const li = crear('li', `leyenda-item leyenda-${o.clave}`);
      li.append(
        crear('span', 'muestra'),
        crear('span', 'leyenda-nombre', o.nombre),
        crear('span', 'leyenda-valor', `${numero.format(o.total)} · ${pct(o.porcentaje)}`)
      );
      return li;
    })
  );
  dibujar(
    'sentimiento',
    $('g-sentimiento'),
    {
      type: 'doughnut',
      data: {
        labels: orden.map((o) => o.nombre),
        datasets: [{ data: orden.map((o) => o.total), backgroundColor: orden.map((o) => o.color), borderColor: token('--surface'), borderWidth: 3, borderRadius: 6, spacing: 2, hoverOffset: 4 }],
      },
      options: {
        cutout: '70%',
        plugins: { tooltip: { callbacks: { label: (c) => ` ${c.label}: ${numero.format(c.raw)} (${pct((c.raw / d.total) * 100)})` } } },
      },
    },
    `Sentimiento de ${numero.format(d.total)} interacciones${canalActual() ? ` de ${canalActual()}` : ''}: ` +
      orden.map((o) => `${o.nombre} ${numero.format(o.total)} (${pct(o.porcentaje)})`).join(', ')
  );
  return 'ok';
}

async function cargarDias(signal) {
  const d = await pedir('/api/estadisticas/por-dia', signal);
  // Ventana fija: los últimos 30 días hasta hoy (UTC), con ceros en los días sin interacciones
  const mapa = new Map(d.datos.map((f) => [f.fecha, f.total]));
  const hoy = new Date();
  const base = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate());
  const serie = [];
  for (let i = DIAS_SERIE - 1; i >= 0; i--) {
    const f = new Date(base - i * UN_DIA);
    serie.push({ fecha: f, total: mapa.get(f.toISOString().slice(0, 10)) || 0 });
  }
  const suma = serie.reduce((a, s) => a + s.total, 0);
  const hoyTotal = serie[serie.length - 1].total;
  const promedio = suma / DIAS_SERIE;
  $('dias-resumen').textContent = `Hoy ${numero.format(hoyTotal)} · promedio ${decimal1.format(promedio)} al día`;
  if (suma === 0) return sinDatos('Aún no hay datos en los últimos 30 días.');
  if (!chartDisponible()) return SIN_CHART;

  const maxDia = serie.reduce((a, s) => (s.total > a.total ? s : a), serie[0]);
  dibujar(
    'dias',
    $('g-dias'),
    {
      type: 'line',
      data: {
        labels: serie.map((s) => fechaCorta.format(s.fecha)),
        datasets: [{
          data: serie.map((s) => s.total),
          borderColor: token('--accent'),
          backgroundColor: areaDegradada,
          pointBackgroundColor: token('--accent'),
          fill: true,
          tension: 0.2, // suavizado leve (máx. 0.2): una curva muy suave sugeriría valores intermedios que no existen
          pointRadius: 2,
          pointHoverRadius: 4,
          borderWidth: 2,
        }],
      },
      options: {
        interaction: { intersect: false, mode: 'index' },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
          y: ejeLimpio({ beginAtZero: true, ticks: { precision: 0 } }),
        },
        plugins: { tooltip: { callbacks: { label: (c) => ` ${numero.format(c.raw)} interacciones` } } },
      },
    },
    `Actividad por día en los últimos 30 días${canalActual() ? ` en ${canalActual()}` : ''}: ${numero.format(suma)} interacciones, ` +
      `promedio ${decimal1.format(promedio)} al día, hoy ${numero.format(hoyTotal)}. ` +
      `Día con más actividad: ${fechaCorta.format(maxDia.fecha)} con ${numero.format(maxDia.total)}.`
  );
  return 'ok';
}

async function cargarCalor(signal) {
  const d = await pedir('/api/estadisticas/mapa-calor', signal);
  if (!d.total) return sinDatos('Aún no hay datos.');
  const max = d.maximo || 1;
  const celdas = [crear('span', 'calor-esquina')];
  for (let h = 0; h < 24; h++) celdas.push(crear('span', 'calor-hora', h % 3 === 0 ? String(h) : ''));
  let pico = { dia: 0, hora: 0, total: -1 };
  d.matriz.forEach((filaDia, dia) => {
    celdas.push(crear('span', 'calor-dia', DIAS_CORTOS[dia]));
    filaDia.forEach((v, hora) => {
      const nivel = v === 0 ? 0 : Math.max(1, Math.ceil((v / max) * 4));
      const c = crear('span', `calor-celda nivel-${nivel}`);
      c.title = `${d.dias[dia]} ${String(hora).padStart(2, '0')}:00 UTC · ${v} interacciones`;
      celdas.push(c);
      if (v > pico.total) pico = { dia, hora, total: v };
    });
  });
  $('calor').replaceChildren(...celdas);
  const hora = `${String(pico.hora).padStart(2, '0')}:00`;
  $('calor').setAttribute(
    'aria-label',
    `Mapa de calor de ${numero.format(d.total)} interacciones${canalActual() ? ` de ${canalActual()}` : ''} por día de la semana y hora (UTC). ` +
      `Momento con más actividad: ${d.dias[pico.dia]} a las ${hora} con ${numero.format(pico.total)}.`
  );
  $('calor-pico').textContent = `Más actividad: ${d.dias[pico.dia]} a las ${hora} UTC (${numero.format(pico.total)})`;
  return 'ok';
}

const SECCIONES = {
  riesgo: cargarRiesgo,
  moderacion: cargarModeracion,
  evento: cargarEvento,
  temas: cargarTemas,
  sentimiento: cargarSentimiento,
  dias: cargarDias,
  calor: cargarCalor,
};

// =============== Tarjeta de actividad: dos vistas en el mismo espacio ===============
function leerVista() {
  try {
    const v = window.sessionStorage.getItem(CLAVE_VISTA);
    return v === 'hora' || v === 'dia' ? v : null;
  } catch {
    return null; // sessionStorage no disponible: se usa la vista por defecto
  }
}
function guardarVista(v) {
  try {
    window.sessionStorage.setItem(CLAVE_VISTA, v);
  } catch {
    /* sin almacenamiento: la vista no se recuerda, pero todo funciona igual */
  }
}

function iniciarVistas() {
  const boton = $('btn-vista');
  const puntos = document.querySelectorAll('.punto-vista');
  let actual = leerVista() || 'dia';

  let fundido = null;
  const FUNDIDO_MS = 220;
  function aplicarHidden(esDia) {
    $('vista-dia').hidden = !esDia;
    $('vista-hora').hidden = esDia;
  }

  function mostrar(vista, guardar) {
    actual = vista;
    const esDia = vista === 'dia';
    const entra = esDia ? $('vista-dia') : $('vista-hora');
    const sale = esDia ? $('vista-hora') : $('vista-dia');
    clearTimeout(fundido);
    if (!guardar || menosMovimiento() || sale.hidden) {
      aplicarHidden(esDia); // sin animación (carga inicial o prefers-reduced-motion)
    } else {
      // Fundido cruzado: ambas vistas se superponen en la misma celda de la rejilla mientras dura la transición
      entra.classList.add('vista-oculta');
      entra.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        entra.classList.remove('vista-oculta');
        sale.classList.add('vista-oculta');
      }));
      fundido = setTimeout(() => {
        aplicarHidden(esDia);
        sale.classList.remove('vista-oculta');
      }, FUNDIDO_MS);
    }
    $('titulo-actividad').textContent = esDia ? 'Actividad por día · últimos 30 días' : '¿Cuándo participa la comunidad?';
    $('btn-vista-texto').textContent = esDia ? 'Ver por hora' : 'Ver por día';
    $('chevron-der').toggleAttribute('hidden', !esDia); // "Ver por hora ›"
    $('chevron-izq').toggleAttribute('hidden', esDia); // "‹ Ver por día"
    $('vista-posicion').textContent = esDia ? 'Vista 1 de 2: por día' : 'Vista 2 de 2: por hora';
    puntos[0].classList.toggle('activo', esDia);
    puntos[1].classList.toggle('activo', !esDia);
    // Chart.js mide mal dentro de un contenedor oculto: al volver a mostrar la línea, se recalcula su tamaño
    if (esDia && graficas.dias) graficas.dias.resize();
    if (guardar) guardarVista(vista);
  }

  // <button> nativo: ratón, táctil, Enter y Espacio disparan 'click'
  boton.addEventListener('click', () => mostrar(actual === 'dia' ? 'hora' : 'dia', true));
  mostrar(actual, false);
}

export function iniciarHistorico() {
  const boton = $('btn-actualizar');
  let temporizador = null;
  let control = null; // AbortController de la recarga en curso
  let generacion = 0;

  function marcarCargando(si) {
    for (const e of document.querySelectorAll('.estado-carga')) e.hidden = !si;
  }

  async function cargarSeccion(nombre, signal) {
    const t = tarjeta(nombre);
    const teniaDatos = t.dataset.estado === 'ok' || t.dataset.estado === 'desactualizado';
    // Primera carga o tras un error sin datos: indicador de carga. Recargas: se conserva lo que ya se ve.
    if (!teniaDatos) ponerEstado(t, 'cargando');
    else t.dataset.actualizando = 'true';
    const reintentar = () => cargarSeccion(nombre, undefined);
    try {
      const r = await SECCIONES[nombre](signal);
      const { estado, mensaje } = typeof r === 'string' ? { estado: r } : r;
      ponerEstado(t, estado, { mensaje, reintentar });
      return true;
    } catch (err) {
      if (esCancelada(err)) return null; // la reemplazó una recarga más nueva: no se toca la tarjeta
      // Si ya había datos se conservan y el error se muestra solo en esta tarjeta
      ponerEstado(t, teniaDatos ? 'desactualizado' : 'error', { mensaje: mensajeError(err), reintentar });
      return false;
    } finally {
      if (!signal || !signal.aborted) delete t.dataset.actualizando;
    }
  }

  /** Vuelve a pedir por REST TODAS las secciones históricas (incluidos los datos de los paneles de detalle). */
  async function cargarTodo({ catalogo = true } = {}) {
    if (control) control.abort(); // cancela la recarga anterior (evita respuestas cruzadas entre canales)
    const miControl = new AbortController();
    control = miControl;
    const miGeneracion = ++generacion;

    configurarChart();
    if (catalogo) cargarCatalogo(); // mantiene al día los chips de canal (sin bloquear)
    boton.disabled = true;
    boton.setAttribute('aria-busy', 'true');
    boton.textContent = 'Actualizando…';
    marcarCargando(true);

    const resultados = await Promise.all(Object.keys(SECCIONES).map((n) => cargarSeccion(n, miControl.signal)));
    if (miGeneracion !== generacion) return; // ya hay una recarga más nueva: ella termina el estado del botón

    control = null;
    boton.disabled = false;
    boton.setAttribute('aria-busy', 'false');
    boton.textContent = 'Actualizar datos';
    marcarCargando(false);
    if (resultados.some((r) => r === true)) {
      const ahora = new Date();
      const t = $('ultima-carga');
      t.dateTime = ahora.toISOString();
      t.textContent = horaCorta.format(ahora);
    }
  }

  function programarRecarga() {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => cargarTodo(), DEBOUNCE_MS);
  }

  boton.addEventListener('click', () => {
    clearTimeout(temporizador);
    cargarTodo();
  });

  // Cambio de filtro: recarga inmediata (cancela la anterior y la que estaba programada)
  alCambiarCanal(() => {
    clearTimeout(temporizador);
    cargarTodo();
  });

  iniciarVistas();
  cargarTodo({ catalogo: false }); // el catálogo ya lo cargó iniciarFiltro()
  return { programarRecarga, cargarTodo };
}
