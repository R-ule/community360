// Community360 · bitácora de cambios: quién creó, modificó o eliminó interacciones, con opción de deshacer (solo admin).
// Todo el texto se escribe con textContent (nunca innerHTML). Deshacer usa POST /api/bitacora/:id/deshacer, que el
// servidor solo permite al rol admin (403 para analista) y que valida que el estado actual lo permita (409 si no).

import {
  $, crear, numero, obtenerJson, ErrorHttp, mensajeError, marcarSalida, sesionExpirada, nombreTema, esCancelada,
} from './util.js';

const LIMITE = 20;
const fechaHora = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'medium' });
const fmtFecha = (iso) => (iso ? fechaHora.format(new Date(iso)) : '—');
const texto = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

const ETIQUETA_OPERACION = {
  creada: 'Creada',
  modificada: 'Modificada',
  eliminada: 'Eliminada',
  restaurada: 'Restaurada',
  revertida: 'Revertida',
  anulada: 'Anulada',
};
const NOMBRE_CAMPO = {
  id_usuario: 'Usuario', timestamp: 'Fecha', canal: 'Canal', tipo: 'Tipo', texto: 'Texto', tema: 'Tema',
  sentimiento: 'Sentimiento', idioma: 'Idioma', pais: 'País', estado: 'Estado', ciudad: 'Ciudad',
  dispositivo: 'Dispositivo', reacciones_recibidas: 'Reacciones', etiquetas: 'Etiquetas',
};
const CAMPOS_VISTA = ['id_usuario', 'timestamp', 'canal', 'tipo', 'tema', 'sentimiento', 'idioma', 'dispositivo', 'pais', 'estado', 'ciudad', 'reacciones_recibidas', 'etiquetas', 'texto'];

const estado = { pagina: 1, esAdmin: false, abortador: null, ultimoFoco: null, idPorDeshacer: null };

// ---------------- Sesión ----------------
async function cargarSesion() {
  try {
    const yo = await obtenerJson('/api/auth/me');
    $('usuario-actual').textContent = yo.usuario;
    $('rol-actual').textContent = yo.rol;
    estado.esAdmin = yo.rol === 'admin';
    $('nota-rol').textContent = estado.esAdmin
      ? 'Aquí ves los cambios recientes y puedes deshacerlos.'
      : 'Tu cuenta es de solo lectura: puedes ver los cambios, pero no deshacerlos.';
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

// ---------------- Filtros y lista ----------------
function mostrarErrorFiltro(mensaje) {
  const e = $('filtro-error');
  e.textContent = mensaje || '';
  e.hidden = !mensaje;
}

const consulta = () => {
  const p = new URLSearchParams({ pagina: String(estado.pagina), limite: String(LIMITE) });
  if ($('f-operacion').value) p.set('operacion', $('f-operacion').value);
  const id = $('f-interaccion').value.trim();
  if (id) p.set('id_interaccion', id);
  return p.toString();
};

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

function quePaso(e) {
  const r = e.resumen;
  if (e.operacion === 'modificada' || e.operacion === 'revertida') {
    return r.cambios.length ? `Cambió: ${r.cambios.map((c) => NOMBRE_CAMPO[c.campo] || c.campo).join(', ')}` : 'Sin cambios visibles';
  }
  return texto(r.texto);
}

function estadoEntrada(e) {
  if (e.deshecho_por) return `Deshecho (en #${e.deshecho_por})`;
  if (e.deshace) return `Deshace el #${e.deshace}`;
  return e.deshacible ? 'Vigente' : '—';
}

function fila(e) {
  const tr = crear('tr');
  const op = crear('span', `op op-${e.operacion}`, ETIQUETA_OPERACION[e.operacion] || e.operacion);
  const inter = crear('div');
  inter.append(crear('strong', '', e.id_interaccion), crear('div', 'sub', [e.resumen.canal, nombreTema(e.resumen.tema)].filter((x) => x && x !== '—').join(' · ') || '—'));
  const acciones = crear('div');
  acciones.append(boton('Ver', 'boton boton-secundario', `Ver el cambio #${e.id_cambio}`, (ev) => abrirDetalle(e.id_cambio, ev.currentTarget)));
  if (estado.esAdmin && e.deshacible) {
    acciones.append(boton('Deshacer', 'boton', `Deshacer el cambio #${e.id_cambio}`, (ev) => abrirConfirmacion(e.id_cambio, ev.currentTarget)));
  }
  tr.append(
    celda('col-id', `#${e.id_cambio}`),
    celda('col-fecha', fmtFecha(e.fecha)),
    celda('col-usuario', e.usuario),
    celda('col-op', op),
    celda('col-inter', inter),
    celda('col-texto col-texto-ancho', quePaso(e)),
    celda('col-estado', estadoEntrada(e)),
    celda('col-acciones', acciones)
  );
  return tr;
}

function pintarLista(d) {
  const paginas = Math.max(1, Math.ceil(d.total / LIMITE));
  $('filas').replaceChildren(...d.datos.map(fila));
  $('vacio').hidden = d.datos.length > 0;
  $('tabla').hidden = d.datos.length === 0;
  const desde = d.total === 0 ? 0 : (d.pagina - 1) * LIMITE + 1;
  const hasta = (d.pagina - 1) * LIMITE + d.datos.length;
  $('resumen').textContent = d.total === 0 ? 'Sin cambios registrados.' : `Mostrando ${numero.format(desde)}–${numero.format(hasta)} de ${numero.format(d.total)} cambios.`;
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
    const d = await obtenerJson(`/api/bitacora?${consulta()}`, { signal: abortador.signal });
    if (d.datos.length === 0 && d.total > 0 && estado.pagina > 1) {
      estado.pagina -= 1;
      return cargarLista();
    }
    pintarLista(d);
  } catch (err) {
    if (esCancelada(err)) return;
    if (err instanceof ErrorHttp && err.estado === 400) mostrarErrorFiltro('Revisa los filtros: el ID debe ser como I0000123.');
    else mostrarErrorFiltro(mensajeError(err));
    $('resumen').textContent = 'No se pudo cargar la bitácora.';
  } finally {
    if (estado.abortador === abortador) $('tarjeta-lista').setAttribute('aria-busy', 'false');
  }
}

function aplicar() {
  estado.pagina = 1;
  cargarLista();
}
let esperaId = null;
$('filtros').addEventListener('submit', (ev) => {
  ev.preventDefault();
  aplicar();
});
// Los filtros se aplican solos al cambiarlos (el ID, tras una pausa al teclear)
$('f-operacion').addEventListener('change', aplicar);
$('f-interaccion').addEventListener('input', () => {
  clearTimeout(esperaId);
  esperaId = setTimeout(aplicar, 400);
});
$('btn-limpiar').addEventListener('click', () => {
  $('filtros').reset();
  aplicar();
});
$('btn-recargar').addEventListener('click', cargarLista);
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
function dato(dl, clave, valor, clase) {
  dl.append(crear('dt', '', clave), crear('dd', clase, valor));
}

function valorCampo(campo, v) {
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (campo === 'timestamp') return fmtFecha(v);
  if (campo === 'tema') return nombreTema(v);
  return texto(v);
}

/** Cabecera común: quién, cuándo y qué operación. */
function cabeceraEntrada(dl, e) {
  dato(dl, 'Cambio', `#${e.id_cambio}`);
  dato(dl, 'Fecha', fmtFecha(e.fecha));
  dato(dl, 'Quién', e.usuario);
  dato(dl, 'Operación', ETIQUETA_OPERACION[e.operacion] || e.operacion);
  dato(dl, 'Interacción', e.id_interaccion);
  if (e.deshecho_por) dato(dl, 'Estado', `Deshecho en el cambio #${e.deshecho_por}`);
  if (e.deshace) dato(dl, 'Deshace', `El cambio #${e.deshace}`);
}

/** Si cambió algo, muestra «antes → después» por campo; si no, los datos de la interacción. */
function cuerpoEntrada(dl, e) {
  if (e.operacion === 'modificada' || e.operacion === 'revertida') {
    for (const c of e.resumen.cambios) dato(dl, NOMBRE_CAMPO[c.campo] || c.campo, `${c.antes}  →  ${c.despues}`, 'dd-cambio');
    return;
  }
  const s = e.despues || e.antes || {};
  for (const campo of CAMPOS_VISTA) dato(dl, NOMBRE_CAMPO[campo], valorCampo(campo, s[campo]), campo === 'texto' ? 'dd-texto' : '');
}

function cerrar(dialogo, devolverFoco = true) {
  if (dialogo.open) dialogo.close();
  if (devolverFoco && estado.ultimoFoco && document.contains(estado.ultimoFoco)) estado.ultimoFoco.focus();
}

async function abrirDetalle(id, origen) {
  estado.ultimoFoco = origen;
  try {
    const e = await obtenerJson(`/api/bitacora/${id}`);
    const dl = $('detalle-datos');
    dl.replaceChildren();
    cabeceraEntrada(dl, e);
    cuerpoEntrada(dl, e);
    $('dlg-detalle').showModal();
  } catch (err) {
    avisar(err instanceof ErrorHttp && err.estado === 404 ? `El cambio #${id} ya no existe.` : mensajeError(err));
  }
}

function explicacion(e) {
  const id = e.id_interaccion;
  if (e.operacion === 'eliminada') return `Se volverá a crear la interacción ${id} con los datos que tenía antes de borrarse (${e.usuario} la eliminó).`;
  if (e.operacion === 'creada') return `Se eliminará la interacción ${id}, que creó ${e.usuario}.`;
  return `La interacción ${id} volverá a los valores que tenía antes de la modificación de ${e.usuario}.`;
}

async function abrirConfirmacion(id, origen) {
  if (!estado.esAdmin) return;
  estado.ultimoFoco = origen;
  estado.idPorDeshacer = null;
  $('confirmar-error').hidden = true;
  try {
    // Se vuelve a leer del servidor: lo que se muestra es lo que realmente se va a deshacer
    const e = await obtenerJson(`/api/bitacora/${id}`);
    if (!e.deshacible) {
      avisar(e.deshecho_por ? `El cambio #${id} ya se deshizo.` : `El cambio #${id} no se puede deshacer.`);
      cargarLista();
      return;
    }
    $('confirmar-explica').textContent = explicacion(e);
    const dl = $('confirmar-datos');
    dl.replaceChildren();
    cabeceraEntrada(dl, e);
    cuerpoEntrada(dl, e);
    estado.idPorDeshacer = e.id_cambio;
    $('confirmar-deshacer').disabled = false;
    $('dlg-confirmar').showModal();
    $('confirmar-cancelar').focus(); // el foco empieza en la opción segura
  } catch (err) {
    avisar(err instanceof ErrorHttp && err.estado === 404 ? `El cambio #${id} ya no existe.` : mensajeError(err));
  }
}

const RESULTADO = {
  restaurada: (i) => `Cambio deshecho: la interacción ${i} se restauró.`,
  revertida: (i) => `Cambio deshecho: la interacción ${i} volvió a sus valores anteriores.`,
  anulada: (i) => `Cambio deshecho: la interacción ${i} se eliminó.`,
};

async function deshacer() {
  const id = estado.idPorDeshacer;
  if (!id || !estado.esAdmin) return;
  const b = $('confirmar-deshacer');
  b.disabled = true;
  const err = $('confirmar-error');
  try {
    const r = await fetch(`/api/bitacora/${id}/deshacer`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (r.status === 401) {
      cerrar($('dlg-confirmar'), false);
      sesionExpirada();
      return;
    }
    if (r.status === 200) {
      const d = await r.json();
      cerrar($('dlg-confirmar'), false);
      estado.idPorDeshacer = null;
      const interaccion = (d.interaccion && d.interaccion.id_interaccion) || '';
      avisar((RESULTADO[d.operacion] || (() => 'Cambio deshecho.'))(interaccion));
      await cargarLista();
      $('btn-recargar').focus();
      return;
    }
    // 409 (conflicto o ya deshecho): el servidor explica por qué en `error`
    let mensaje = 'No se pudo deshacer. Inténtalo de nuevo.';
    if (r.status === 403) mensaje = 'Tu cuenta no tiene permiso para deshacer cambios.';
    else if (r.status === 503) mensaje = 'La base de datos no responde por ahora. No se cambió nada; inténtalo de nuevo.';
    else if (r.status === 409 || r.status === 422 || r.status === 404) {
      try {
        mensaje = (await r.json()).error || mensaje;
      } catch {
        /* se deja el mensaje genérico */
      }
    }
    err.textContent = mensaje;
    err.hidden = false;
    if (r.status === 409 || r.status === 404) cargarLista();
  } catch {
    err.textContent = 'Sin conexión con el servidor. No se cambió nada; inténtalo de nuevo.';
    err.hidden = false;
  } finally {
    if ($('dlg-confirmar').open) b.disabled = false;
  }
}

$('detalle-cerrar').addEventListener('click', () => cerrar($('dlg-detalle')));
$('confirmar-cancelar').addEventListener('click', () => {
  estado.idPorDeshacer = null;
  cerrar($('dlg-confirmar'));
});
$('confirmar-deshacer').addEventListener('click', deshacer);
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
  }, 6000);
}

// ---------------- Inicio ----------------
(async () => {
  await cargarSesion(); // primero el rol: decide si se pintan los botones de deshacer
  cargarLista();
})();
