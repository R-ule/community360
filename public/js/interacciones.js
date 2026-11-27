// Community360 · página de interacciones: lista con filtros, detalle y eliminación (solo admin).
// Todo el texto se escribe con textContent (nunca innerHTML). La eliminación usa DELETE /api/interacciones/:id,
// que el servidor solo permite al rol admin (403 para analista); aquí además se ocultan los botones.

import {
  $, crear, numero, obtenerJson, ErrorHttp, mensajeError, marcarSalida, sesionExpirada,
  fmtSentimiento, clasificar, nombreTema, esCancelada,
} from './util.js';

const LIMITE = 20;
const fechaHora = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

const estado = { pagina: 1, total: 0, esAdmin: false, cargando: false, abortador: null, ultimoFoco: null, idPorEliminar: null };

const fmtFecha = (iso) => (iso ? fechaHora.format(new Date(iso)) : '—');
const texto = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

// ---------------- Sesión ----------------
async function cargarSesion() {
  try {
    const yo = await obtenerJson('/api/auth/me');
    $('usuario-actual').textContent = yo.usuario;
    $('rol-actual').textContent = yo.rol;
    estado.esAdmin = yo.rol === 'admin';
    $('nota-rol').textContent = estado.esAdmin
      ? 'Tu cuenta es admin: puedes ver y eliminar interacciones.'
      : 'Tu cuenta es de solo lectura: puedes ver las interacciones, pero no eliminarlas.';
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

// ---------------- Filtros ----------------
function rellenarSelect(id, filas, formato = (x) => x) {
  const sel = $(id);
  for (const f of filas) {
    const o = crear('option', '', formato(f.categoria));
    o.value = f.categoria;
    sel.append(o);
  }
}

async function cargarCatalogos() {
  try {
    const [canales, temas] = await Promise.all([obtenerJson('/api/estadisticas/por-canal'), obtenerJson('/api/estadisticas/por-tema')]);
    rellenarSelect('f-canal', [...canales.datos].sort((a, b) => String(a.categoria).localeCompare(String(b.categoria), 'es')));
    rellenarSelect('f-tema', [...temas.datos].sort((a, b) => String(a.categoria).localeCompare(String(b.categoria), 'es')), nombreTema);
  } catch (err) {
    if (!esCancelada(err)) mostrarErrorFiltro(`No se pudieron cargar las opciones de filtro. ${mensajeError(err)}`);
  }
}

function mostrarErrorFiltro(mensaje) {
  const e = $('filtro-error');
  e.textContent = mensaje || '';
  e.hidden = !mensaje;
}

/** Construye la query string a partir del formulario. */
function consulta() {
  const p = new URLSearchParams({ pagina: String(estado.pagina), limite: String(LIMITE) });
  const poner = (clave, valor) => {
    const v = String(valor || '').trim();
    if (v) p.set(clave, v);
  };
  poner('canal', $('f-canal').value);
  poner('tema', $('f-tema').value);
  poner('id_usuario', $('f-usuario').value);
  poner('desde', $('f-desde').value);
  poner('hasta', $('f-hasta').value);
  // Mismos umbrales que el resto del proyecto; el sentimiento tiene 3 decimales, así que ±0.049 acota el neutro
  const s = $('f-sentimiento').value;
  if (s === 'positivo') p.set('sentimiento_min', '0.05');
  else if (s === 'negativo') p.set('sentimiento_max', '-0.05');
  else if (s === 'neutro') {
    p.set('sentimiento_min', '-0.049');
    p.set('sentimiento_max', '0.049');
  }
  return p.toString();
}

// ---------------- Lista ----------------
function celda(clase, contenido) {
  const td = crear('td', clase);
  if (contenido instanceof Node) td.append(contenido);
  else td.textContent = contenido;
  return td;
}

function boton(etiqueta, clase, ariaLabel, alClic) {
  const b = crear('button', clase, etiqueta);
  b.type = 'button';
  b.setAttribute('aria-label', ariaLabel);
  b.addEventListener('click', alClic);
  return b;
}

/** El ID de usuario lleva a su ficha. */
function enlaceUsuario(id) {
  if (!id) return '—';
  const a = crear('a', 'enlace-usuario', String(id));
  a.href = `/usuarios?id=${encodeURIComponent(id)}`;
  return a;
}

function fila(i) {
  const tr = crear('tr');
  const c = clasificar(i.sentimiento);
  const sent = crear('span', `sent-${c.clave}`, `${c.palabra} ${fmtSentimiento(i.sentimiento)}`);
  const acciones = crear('div');
  acciones.append(boton('Ver', 'boton boton-secundario', `Ver detalle de ${i.id_interaccion}`, (ev) => abrirDetalle(i.id_interaccion, ev.currentTarget)));
  if (estado.esAdmin) {
    acciones.append(boton('Eliminar', 'boton boton-peligro', `Eliminar ${i.id_interaccion}`, (ev) => abrirConfirmacion(i.id_interaccion, ev.currentTarget)));
  }
  tr.append(
    celda('col-id', i.id_interaccion),
    celda('col-fecha', fmtFecha(i.timestamp)),
    celda('col-usuario', enlaceUsuario(i.id_usuario)),
    celda('col-canal', texto(i.canal)),
    celda('col-tema', nombreTema(i.tema)),
    celda('col-sent', sent),
    celda('col-texto', texto(i.texto)),
    celda('col-acciones', acciones)
  );
  return tr;
}

/** «Exportar CSV» lleva los mismos filtros que la lista (sin página): el servidor exporta todo lo filtrado, hasta 5 000 filas. */
function actualizarExportar() {
  const p = new URLSearchParams(consulta());
  p.delete('pagina');
  p.delete('limite');
  const qs = p.toString();
  $('btn-exportar').href = `/api/exportar/interacciones.csv${qs ? `?${qs}` : ''}`;
}

function pintarLista(d) {
  estado.total = d.total;
  actualizarExportar();
  $('btn-exportar').hidden = d.total === 0;
  $('nota-exportar').hidden = d.total <= 5000;
  const paginas = Math.max(1, Math.ceil(d.total / LIMITE));
  $('filas').replaceChildren(...d.datos.map(fila));
  $('vacio').hidden = d.datos.length > 0;
  $('tabla').hidden = d.datos.length === 0;
  const desde = d.total === 0 ? 0 : (d.pagina - 1) * LIMITE + 1;
  const hasta = (d.pagina - 1) * LIMITE + d.datos.length;
  $('resumen').textContent = d.total === 0
    ? 'Sin resultados.'
    : `Mostrando ${numero.format(desde)}–${numero.format(hasta)} de ${numero.format(d.total)} interacciones.`;
  $('pagina-texto').textContent = `Página ${numero.format(d.pagina)} de ${numero.format(paginas)}`;
  $('btn-anterior').disabled = d.pagina <= 1;
  $('btn-siguiente').disabled = d.pagina >= paginas;
}

async function cargarLista() {
  if (estado.abortador) estado.abortador.abort();
  const abortador = new AbortController();
  estado.abortador = abortador;
  $('tarjeta-lista').setAttribute('aria-busy', 'true');
  mostrarErrorFiltro('');
  try {
    const d = await obtenerJson(`/api/interacciones?${consulta()}`, { signal: abortador.signal });
    // Si borrar dejó la página vacía, retrocede una
    if (d.datos.length === 0 && d.total > 0 && estado.pagina > 1) {
      estado.pagina -= 1;
      return cargarLista();
    }
    pintarLista(d);
  } catch (err) {
    if (esCancelada(err)) return;
    if (err instanceof ErrorHttp && err.estado === 400) mostrarErrorFiltro('Revisa los filtros: alguno no es válido.');
    else mostrarErrorFiltro(mensajeError(err));
    $('resumen').textContent = 'No se pudo cargar la lista.';
  } finally {
    if (estado.abortador === abortador) $('tarjeta-lista').setAttribute('aria-busy', 'false');
  }
}

function aplicar() {
  const desde = $('f-desde').value;
  const hasta = $('f-hasta').value;
  if (desde && hasta && desde > hasta) {
    mostrarErrorFiltro('La fecha «Desde» no puede ser posterior a «Hasta».');
    return;
  }
  estado.pagina = 1;
  cargarLista();
}
let esperaUsuario = null;
$('filtros').addEventListener('submit', (ev) => {
  ev.preventDefault();
  aplicar();
});
// Los filtros se aplican solos al cambiarlos (el ID de usuario, tras una pausa al teclear); «Buscar» sigue disponible
for (const id of ['f-canal', 'f-tema', 'f-sentimiento', 'f-desde', 'f-hasta']) $(id).addEventListener('change', aplicar);
$('f-usuario').addEventListener('input', () => {
  clearTimeout(esperaUsuario);
  esperaUsuario = setTimeout(aplicar, 400);
});
$('btn-limpiar').addEventListener('click', () => {
  $('filtros').reset();
  aplicar();
});
$('btn-recargar').addEventListener('click', cargarLista);
try {
  const deUrl = new URLSearchParams(window.location.search).get('id_usuario');
  if (deUrl && /^U\d{1,19}$/i.test(deUrl)) $('f-usuario').value = deUrl.toUpperCase();
} catch { /* sin URLSearchParams: se ignora */ }
$('btn-anterior').addEventListener('click', () => {
  if (estado.pagina > 1) {
    estado.pagina -= 1;
    cargarLista();
  }
});
$('btn-siguiente').addEventListener('click', () => {
  estado.pagina += 1;
  cargarLista();
});

// ---------------- Detalle y confirmación ----------------
function llenarDatos(dl, i) {
  const c = clasificar(i.sentimiento);
  const filas = [
    ['ID', i.id_interaccion],
    ['Fecha', fmtFecha(i.timestamp)],
    ['Usuario', texto(i.id_usuario)],
    ['Canal', texto(i.canal)],
    ['Tipo', texto(i.tipo)],
    ['Tema', nombreTema(i.tema)],
    ['Sentimiento', `${c.palabra} (${fmtSentimiento(i.sentimiento)})`],
    ['Idioma', texto(i.idioma)],
    ['Dispositivo', texto(i.dispositivo)],
    ['Ubicación', [i.ciudad, i.estado, i.pais].filter(Boolean).join(', ') || 'No compartida'],
    ['Etiquetas', Array.isArray(i.etiquetas) && i.etiquetas.length ? i.etiquetas.join(', ') : '—'],
  ];
  const hijos = [];
  for (const [k, v] of filas) hijos.push(crear('dt', '', k), crear('dd', '', v));
  hijos.push(crear('dt', '', 'Texto'), crear('dd', 'dd-texto', texto(i.texto)));
  dl.replaceChildren(...hijos);
}

function cerrar(dialogo, devolverFoco = true) {
  if (dialogo.open) dialogo.close();
  if (devolverFoco && estado.ultimoFoco && document.contains(estado.ultimoFoco)) estado.ultimoFoco.focus();
}

async function abrirDetalle(id, origen) {
  estado.ultimoFoco = origen;
  try {
    const i = await obtenerJson(`/api/interacciones/${encodeURIComponent(id)}`);
    llenarDatos($('detalle-datos'), i);
    $('dlg-detalle').showModal();
  } catch (err) {
    avisar(err instanceof ErrorHttp && err.estado === 404 ? `La interacción ${id} ya no existe.` : mensajeError(err));
    if (err instanceof ErrorHttp && err.estado === 404) cargarLista();
  }
}

async function abrirConfirmacion(id, origen) {
  if (!estado.esAdmin) return;
  estado.ultimoFoco = origen;
  estado.idPorEliminar = null;
  $('confirmar-error').hidden = true;
  try {
    // Se vuelve a leer del servidor: lo que se muestra es lo que realmente se va a borrar
    const i = await obtenerJson(`/api/interacciones/${encodeURIComponent(id)}`);
    llenarDatos($('confirmar-datos'), i);
    estado.idPorEliminar = i.id_interaccion;
    $('confirmar-eliminar').disabled = false;
    $('dlg-confirmar').showModal();
    $('confirmar-cancelar').focus(); // el foco empieza en la opción segura
  } catch (err) {
    avisar(err instanceof ErrorHttp && err.estado === 404 ? `La interacción ${id} ya no existe.` : mensajeError(err));
    if (err instanceof ErrorHttp && err.estado === 404) cargarLista();
  }
}

async function eliminar() {
  const id = estado.idPorEliminar;
  if (!id || !estado.esAdmin) return;
  const b = $('confirmar-eliminar');
  b.disabled = true;
  try {
    const r = await fetch(`/api/interacciones/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (r.status === 401) {
      cerrar($('dlg-confirmar'), false);
      sesionExpirada();
      return;
    }
    if (r.status === 403) throw new ErrorHttp(403);
    if (r.status !== 204 && r.status !== 404) throw new ErrorHttp(r.status);
    cerrar($('dlg-confirmar'), false);
    estado.idPorEliminar = null;
    avisar(r.status === 204 ? `Interacción ${id} eliminada.` : `La interacción ${id} ya no existía.`);
    await cargarLista();
    $('btn-recargar').focus();
  } catch (err) {
    b.disabled = false;
    const e = $('confirmar-error');
    e.textContent = err instanceof ErrorHttp && err.estado === 403
      ? 'Tu cuenta no tiene permiso para eliminar.'
      : err instanceof ErrorHttp && err.estado === 503
        ? 'La base de datos no responde por ahora. No se eliminó nada; inténtalo de nuevo.'
        : 'No se pudo eliminar. Inténtalo de nuevo.';
    e.hidden = false;
  }
}

$('detalle-cerrar').addEventListener('click', () => cerrar($('dlg-detalle')));
$('confirmar-cancelar').addEventListener('click', () => {
  estado.idPorEliminar = null;
  cerrar($('dlg-confirmar'));
});
$('confirmar-eliminar').addEventListener('click', eliminar);
// Clic fuera del cuadro (en el fondo) cierra el diálogo
for (const id of ['dlg-detalle', 'dlg-confirmar']) {
  $(id).addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget) cerrar(ev.currentTarget);
  });
}

// ---------------- Aviso breve ----------------
let temporizador = null;
function avisar(mensaje) {
  const t = $('toast');
  t.textContent = mensaje;
  t.hidden = false;
  clearTimeout(temporizador);
  temporizador = setTimeout(() => {
    t.hidden = true;
  }, 5000);
}

// ---------------- Inicio ----------------
(async () => {
  await cargarSesion(); // primero el rol: decide si se pintan los botones de eliminar
  cargarCatalogos();
  cargarLista();
})();
