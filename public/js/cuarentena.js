// Community360 · cuarentena del ETL (solo lectura): registros que no entraron a «interacciones» y por qué.
// Todo el texto (incluido el registro original) se escribe con textContent, nunca innerHTML.

import {
  $, crear, numero, obtenerJson, ErrorHttp, mensajeError, marcarSalida, nombreTema, esCancelada,
} from './util.js';

const LIMITE = 20;
const fechaHora = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const fmtFecha = (v) => {
  if (!v) return '—';
  const f = new Date(String(v).includes('T') ? v : `${String(v).replace(' ', 'T')}Z`);
  return Number.isNaN(f.getTime()) ? String(v) : fechaHora.format(f);
};
const texto = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

const estado = { pagina: 1, abortador: null, ultimoFoco: null };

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

function mostrarError(mensaje) {
  const e = $('c-error');
  e.textContent = mensaje || '';
  e.hidden = !mensaje;
}

// ---------------- Resumen ----------------
function kpi(titulo, cifra, nota) {
  const d = crear('div', 'mini-kpi');
  d.append(crear('p', 'kpi-titulo', titulo), crear('p', 'kpi-cifra', cifra));
  if (nota) d.append(crear('p', 'kpi-nota', nota));
  return d;
}

async function cargarResumen() {
  try {
    const r = await obtenerJson('/api/cuarentena/resumen');
    $('c-kpis').replaceChildren(
      kpi('Registros en cuarentena', numero.format(r.total), 'No entraron a «interacciones»'),
      kpi('Usuarios distintos', numero.format(r.usuarios_distintos), 'IDs reportados que no están en el padrón'),
      kpi('Recuperables hoy', numero.format(r.recuperables), 'Su usuario ya existe y la interacción no'),
      kpi('Motivos', numero.format(r.motivos.length), r.motivos.length ? r.motivos[0].motivo : '')
    );
    const sel = $('c-motivo');
    const actual = sel.value;
    sel.replaceChildren(Object.assign(crear('option', '', 'Todos'), { value: '' }));
    for (const m of r.motivos) {
      const o = crear('option', '', `${m.motivo} (${numero.format(m.total)})`);
      o.value = m.motivo;
      sel.append(o);
    }
    sel.value = actual;
  } catch (err) {
    if (!esCancelada(err)) mostrarError(`No se pudo cargar el resumen. ${mensajeError(err)}`);
  }
}

// ---------------- Lista ----------------
function consulta() {
  const p = new URLSearchParams({ pagina: String(estado.pagina), limite: String(LIMITE) });
  const m = $('c-motivo').value.trim();
  const u = $('c-usuario').value.trim();
  if (m) p.set('motivo', m);
  if (u) p.set('id_usuario', u.toUpperCase());
  return p.toString();
}

function celda(clase, contenido) {
  const td = crear('td', clase);
  if (contenido instanceof Node) td.append(contenido);
  else td.textContent = contenido;
  return td;
}

function fila(r) {
  const tr = crear('tr');
  const ver = crear('button', 'boton boton-secundario', 'Ver');
  ver.type = 'button';
  ver.setAttribute('aria-label', `Ver el registro de ${r.id_interaccion}`);
  ver.addEventListener('click', () => abrirDetalle(r.id_interaccion, ver));
  tr.append(
    celda('col-id', r.id_interaccion),
    celda('col-id', r.id_usuario_reportado),
    celda('', texto(r.canal)),
    celda('', nombreTema(r.tema)),
    celda('col-fecha', fmtFecha(r.fecha_original)),
    celda('col-motivo', texto(r.motivo_rechazo)),
    celda(`estado-rec ${r.recuperable ? 'estado-rec-si' : 'estado-rec-no'}`, r.recuperable ? 'Recuperable' : 'No recuperable'),
    celda('col-acciones', ver)
  );
  return tr;
}

function pintarLista(d) {
  const paginas = Math.max(1, Math.ceil(d.total / LIMITE));
  $('c-filas').replaceChildren(...d.datos.map(fila));
  $('c-vacio').hidden = d.datos.length > 0;
  $('c-tabla').hidden = d.datos.length === 0;
  const desde = d.total === 0 ? 0 : (d.pagina - 1) * LIMITE + 1;
  const hasta = (d.pagina - 1) * LIMITE + d.datos.length;
  $('c-resumen').textContent = d.total === 0
    ? 'Sin resultados.'
    : `Mostrando ${numero.format(desde)}–${numero.format(hasta)} de ${numero.format(d.total)} registros.`;
  $('c-pagina').textContent = `Página ${numero.format(d.pagina)} de ${numero.format(paginas)}`;
  $('c-anterior').disabled = d.pagina <= 1;
  $('c-siguiente').disabled = d.pagina >= paginas;
}

async function cargarLista() {
  if (estado.abortador) estado.abortador.abort();
  const abortador = new AbortController();
  estado.abortador = abortador;
  $('c-tarjeta').setAttribute('aria-busy', 'true');
  mostrarError('');
  try {
    pintarLista(await obtenerJson(`/api/cuarentena?${consulta()}`, { signal: abortador.signal }));
  } catch (err) {
    if (esCancelada(err)) return;
    mostrarError(err instanceof ErrorHttp && err.estado === 400 ? 'Revisa los filtros: el ID debe ser «U» seguido de números.' : mensajeError(err));
    $('c-resumen').textContent = 'No se pudo cargar la lista.';
  } finally {
    if (estado.abortador === abortador) $('c-tarjeta').setAttribute('aria-busy', 'false');
  }
}

function aplicar() {
  estado.pagina = 1;
  cargarLista();
}
$('c-filtros').addEventListener('submit', (ev) => {
  ev.preventDefault();
  aplicar();
});
$('c-motivo').addEventListener('change', aplicar);
let espera = null;
$('c-usuario').addEventListener('input', () => {
  clearTimeout(espera);
  espera = setTimeout(aplicar, 400);
});
$('c-limpiar').addEventListener('click', () => {
  $('c-filtros').reset();
  aplicar();
});
$('c-anterior').addEventListener('click', () => {
  if (estado.pagina > 1) {
    estado.pagina -= 1;
    cargarLista();
  }
});
$('c-siguiente').addEventListener('click', () => {
  estado.pagina += 1;
  cargarLista();
});

// ---------------- Detalle ----------------
async function abrirDetalle(id, origen) {
  estado.ultimoFoco = origen;
  try {
    const r = await obtenerJson(`/api/cuarentena/${encodeURIComponent(id)}`);
    const campos = [
      ['Interacción', r.id_interaccion],
      ['Usuario reportado', r.id_usuario_reportado],
      ['Motivo del rechazo', r.motivo_rechazo],
      ['Registrado en cuarentena', fmtFecha(r.fecha_registro)],
      ['¿El usuario existe hoy?', r.usuario_existe ? 'Sí' : 'No'],
      ['¿La interacción ya existe?', r.ya_existe_interaccion ? 'Sí' : 'No'],
      ['Estado', r.recuperable ? 'Recuperable: se podría volver a cargar' : 'No recuperable por ahora'],
    ];
    $('c-dlg-datos').replaceChildren(
      ...campos.flatMap(([k, v]) => [crear('dt', '', k), crear('dd', '', texto(v))])
    );
    let bonito = r.payload_original;
    try {
      bonito = JSON.stringify(JSON.parse(r.payload_original), null, 2);
    } catch { /* se muestra tal cual */ }
    $('c-dlg-payload').textContent = bonito;
    $('c-dlg').showModal();
  } catch (err) {
    mostrarError(err instanceof ErrorHttp && err.estado === 404 ? `El registro ${id} ya no existe.` : mensajeError(err));
  }
}
$('c-dlg-cerrar').addEventListener('click', () => $('c-dlg').close());
$('c-dlg').addEventListener('close', () => {
  if (estado.ultimoFoco) estado.ultimoFoco.focus();
});

cargarSesion();
cargarResumen();
cargarLista();
