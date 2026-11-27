// Community360 · ficha de usuario (solo lectura): padrón + resumen calculado con sus interacciones.
// Todo el texto se escribe con textContent (nunca innerHTML). Datos de GET /api/usuarios y /api/usuarios/:id.

import {
  $, crear, numero, obtenerJson, ErrorHttp, mensajeError, marcarSalida, fmtSentimiento, clasificar, nombreTema,
} from './util.js';

const fechaHora = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const fechaSola = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' });
const fmtFecha = (iso) => (iso ? fechaHora.format(new Date(iso)) : '—');
const fmtDia = (iso) => (iso ? fechaSola.format(new Date(`${iso}T00:00:00Z`)) : '—');
const texto = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtMes = (aaaamm) => {
  const [a, m] = String(aaaamm).split('-');
  return `${MESES[Number(m) - 1] || m} ${a}`;
};
const RE_ID = /^U\d{1,19}$/i;

let abortador = null;

// ---------------- Sesión ----------------
async function cargarSesion() {
  try {
    const yo = await obtenerJson('/api/auth/me');
    $('usuario-actual').textContent = yo.usuario;
    $('rol-actual').textContent = yo.rol;
  } catch {
    $('usuario-actual').textContent = 'Sesión no disponible';
  }
}
$('btn-salir').addEventListener('click', async (ev) => {
  ev.currentTarget.disabled = true;
  marcarSalida();
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/login');
  }
});

// ---------------- Búsqueda ----------------
function errorBusqueda(mensaje) {
  const e = $('buscar-error');
  e.textContent = mensaje || '';
  e.hidden = !mensaje;
}

function pintarResultados(filas) {
  const ul = $('resultados');
  ul.replaceChildren(
    ...filas.map((u) => {
      const li = crear('li');
      const b = crear('button', 'resultado');
      b.type = 'button';
      b.append(crear('strong', '', u.alias), crear('span', '', `${u.id_usuario} · ${texto(u.plataforma_principal)} · ${texto(u.estatus)}`));
      b.addEventListener('click', () => cargarFicha(u.id_usuario));
      li.append(b);
      return li;
    })
  );
  ul.hidden = filas.length === 0;
}

$('form-buscar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  errorBusqueda('');
  const q = $('q').value.trim();
  if (q.length < 2) return errorBusqueda('Escribe al menos 2 caracteres.');
  if (RE_ID.test(q)) return cargarFicha(q.toUpperCase());
  try {
    const d = await obtenerJson(`/api/usuarios?buscar=${encodeURIComponent(q)}`);
    pintarResultados(d.datos);
    if (d.datos.length === 0) errorBusqueda('No hay usuarios con ese ID o alias.');
  } catch (err) {
    errorBusqueda(err instanceof ErrorHttp && err.estado === 400 ? 'Revisa el texto de búsqueda.' : mensajeError(err));
  }
});

// ---------------- Ficha ----------------
function kpi(titulo, cifra, nota, clase = '') {
  const d = crear('div', 'mini-kpi');
  d.append(crear('p', 'kpi-titulo', titulo), crear('p', `kpi-cifra ${clase}`.trim(), cifra));
  if (nota) d.append(crear('p', 'kpi-nota', nota));
  return d;
}

function etiqueta(textoEtiqueta, clase) {
  return crear('span', `etiqueta-ficha ${clase}`, textoEtiqueta);
}

function pintarCabecera(d) {
  const { usuario: u, resumen: r } = d;
  $('f-alias').textContent = u.alias;
  $('f-id').textContent = `${u.id_usuario} · en la comunidad desde ${fmtDia(u.fecha_ingreso)}`;
  const chips = [etiqueta(`Padrón: ${u.estatus}`, u.estatus === 'activo' ? 'etiqueta-ok' : u.estatus === 'en_riesgo' ? 'etiqueta-aviso' : '')];
  if (r.total_interacciones === 0) chips.push(etiqueta('Sin interacciones', ''));
  else if (r.en_riesgo) chips.push(etiqueta(`En riesgo: ${numero.format(r.dias_sin_interaccion)} días sin interactuar`, 'etiqueta-alerta'));
  else chips.push(etiqueta('Activo en los últimos 30 días', 'etiqueta-ok'));
  $('f-chips').replaceChildren(...chips);

  const c = clasificar(r.sentimiento_promedio);
  $('f-kpis').replaceChildren(
    kpi('Interacciones', numero.format(r.total_interacciones), `${numero.format(r.positivas)} positivas · ${numero.format(r.neutras)} neutras · ${numero.format(r.negativas)} negativas`),
    kpi('Sentimiento promedio', fmtSentimiento(r.sentimiento_promedio), r.total_interacciones ? c.palabra : 'Sin datos', r.total_interacciones ? `kpi-${c.clave === 'neutro' ? 'neu' : c.clave === 'positivo' ? 'pos' : 'neg'}` : ''),
    kpi('Última interacción', r.ultima_interaccion ? fmtFecha(r.ultima_interaccion) : '—', r.dias_sin_interaccion === null ? 'Nunca ha interactuado' : `Hace ${numero.format(r.dias_sin_interaccion)} días`),
    kpi('Canal principal', d.por_canal.length ? d.por_canal[0].canal : '—', d.por_canal.length ? `${numero.format(d.por_canal[0].total)} interacciones` : '')
  );
}

function sentimientoSpan(v) {
  const c = clasificar(v);
  return crear('span', `sent-${c.clave}`, `${c.palabra} ${fmtSentimiento(v)}`);
}

function pintarCanales(lista) {
  $('f-canales-vacio').hidden = lista.length > 0;
  $('f-canales').replaceChildren(
    ...lista.map((c) => {
      const tr = crear('tr');
      const td = (x) => {
        const e = crear('td');
        if (x instanceof Node) e.append(x);
        else e.textContent = x;
        return e;
      };
      tr.append(td(c.canal), td(numero.format(c.total)), td(sentimientoSpan(c.sentimiento_promedio)));
      return tr;
    })
  );
}

function pintarTendencia(lista) {
  $('f-tendencia-vacia').hidden = lista.length > 0;
  $('f-tendencia').replaceChildren(
    ...lista.map((m) => {
      const li = crear('li');
      const v = Number(m.sentimiento_promedio) || 0;
      const barra = crear('div', 'barra-sent');
      barra.setAttribute('role', 'img');
      barra.setAttribute('aria-label', `Sentimiento promedio ${fmtSentimiento(v)}`);
      const relleno = crear('span', v >= 0 ? 'barra-pos' : 'barra-neg');
      relleno.style.width = `${Math.min(50, Math.abs(v) * 50)}%`;
      barra.append(relleno);
      li.append(crear('span', 'mes', fmtMes(m.mes)), barra, crear('span', 'detalle', `${numero.format(m.total)} inter. · ${fmtSentimiento(v)}`));
      return li;
    })
  );
}

function pintarPadron(u) {
  const sinConsentimiento = u.consentimiento_datos === 'no';
  const lugar = sinConsentimiento ? 'No disponible (sin consentimiento)' : [u.ciudad, u.estado, u.pais].filter(Boolean).join(', ') || '—';
  const campos = [
    ['Ubicación', lugar],
    ['Zona horaria', sinConsentimiento ? '—' : texto(u.zona_horaria)],
    ['Rango de edad', texto(u.rango_edad)],
    ['Especie (fursona)', texto(u.especie_fursona)],
    ['Interés principal', texto(u.interes_principal)],
    ['Plataforma principal', texto(u.plataforma_principal)],
    ['Artista', u.es_artista ? 'Sí' : 'No'],
    ['Mensajes (30 d)', numero.format(u.mensajes_30d)],
    ['Reacciones (30 d)', numero.format(u.reacciones_30d)],
    ['Eventos asistidos', numero.format(u.eventos_asistidos)],
    ['Comisiones compradas', numero.format(u.comisiones_compradas)],
    ['Sentimiento en el padrón', fmtSentimiento(u.sentimiento_promedio)],
    ['Última actividad (padrón)', fmtDia(u.ultima_actividad)],
    ['Consentimiento de datos', u.consentimiento_datos === 'si' ? 'Sí' : 'No'],
  ];
  $('f-padron').replaceChildren(
    ...campos.map(([k, v]) => {
      const d = crear('div');
      d.append(crear('dt', '', k), crear('dd', '', v));
      return d;
    })
  );
}

function pintarRecientes(lista, id) {
  $('f-recientes-vacio').hidden = lista.length > 0;
  $('f-tabla').hidden = lista.length === 0;
  $('f-recientes').replaceChildren(
    ...lista.map((i) => {
      const tr = crear('tr');
      const td = (clase, x) => {
        const e = crear('td', clase);
        if (x instanceof Node) e.append(x);
        else e.textContent = x;
        return e;
      };
      tr.append(
        td('col-id', i.id_interaccion),
        td('col-fecha', fmtFecha(i.timestamp)),
        td('', texto(i.canal)),
        td('', nombreTema(i.tema)),
        td('', sentimientoSpan(i.sentimiento)),
        td('col-texto', texto(i.texto))
      );
      return tr;
    })
  );
  $('f-ver-todas').href = `/interacciones?id_usuario=${encodeURIComponent(id)}`;
  $('f-exportar').href = `/api/exportar/interacciones.csv?id_usuario=${encodeURIComponent(id)}`;
}

async function cargarFicha(id) {
  if (abortador) abortador.abort();
  abortador = new AbortController();
  const mio = abortador;
  errorBusqueda('');
  try {
    const d = await obtenerJson(`/api/usuarios/${encodeURIComponent(id)}`, { signal: mio.signal });
    pintarCabecera(d);
    pintarCanales(d.por_canal);
    pintarTendencia(d.tendencia);
    pintarPadron(d.usuario);
    pintarRecientes(d.recientes, d.usuario.id_usuario);
    $('ficha-vacia').hidden = true;
    $('ficha').hidden = false;
    $('resultados').hidden = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('id', d.usuario.id_usuario);
      window.history.replaceState(null, '', url.pathname + url.search);
    } catch { /* sin History API: la ficha funciona igual */ }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    $('ficha').hidden = true;
    $('ficha-vacia').hidden = false;
    errorBusqueda(err instanceof ErrorHttp && err.estado === 404 ? `No existe el usuario ${id}.` : err instanceof ErrorHttp && err.estado === 400 ? 'El ID debe ser «U» seguido de números, p. ej. U000001.' : mensajeError(err));
  }
}

cargarSesion();
const inicial = new URLSearchParams(window.location.search).get('id');
if (inicial && RE_ID.test(inicial)) {
  $('q').value = inicial.toUpperCase();
  cargarFicha(inicial.toUpperCase());
}
