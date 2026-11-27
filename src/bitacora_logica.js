'use strict';

/**
 * Lógica pura de la bitácora (sin base de datos): la usan el repositorio real y el simulado de las pruebas.
 *
 * Operaciones: creada, modificada, eliminada (las hace una persona) y restaurada, revertida, anulada
 * (las genera «deshacer»). Una entrada de deshacer no se puede deshacer; la original queda marcada con
 * deshecho_por.
 */

const OPERACIONES = Object.freeze(['creada', 'modificada', 'eliminada', 'restaurada', 'revertida', 'anulada']);
const DESHACIBLES = Object.freeze(['creada', 'modificada', 'eliminada']);

const CAMPOS = Object.freeze([
  'id_usuario', 'timestamp', 'canal', 'tipo', 'texto', 'tema', 'sentimiento', 'idioma',
  'pais', 'estado', 'ciudad', 'dispositivo', 'reacciones_recibidas', 'etiquetas',
]);

function normalizar(i) {
  const o = {};
  for (const c of CAMPOS) o[c] = i[c] === undefined ? null : i[c];
  o.etiquetas = [...(i.etiquetas || [])].sort();
  return o;
}

const iguales = (a, b) => JSON.stringify(normalizar(a)) === JSON.stringify(normalizar(b));

/** Qué hacer para deshacer `entrada`, dado el estado `actual` de la interacción (o null si no existe). */
function planDeshacer(entrada, actual) {
  if (!entrada) return { error: 'NO_ENCONTRADA' };
  if (entrada.deshecho_por) return { error: 'YA_DESHECHO' };
  const id = entrada.id_interaccion;
  switch (entrada.operacion) {
    case 'eliminada':
      if (actual) return { error: 'CONFLICTO', mensaje: `La interacción ${id} ya existe de nuevo; no se puede restaurar encima.` };
      return { accion: 'restaurar', operacion: 'restaurada', datos: entrada.antes };
    case 'creada':
      if (!actual) return { error: 'CONFLICTO', mensaje: `La interacción ${id} ya no existe.` };
      if (!iguales(actual, entrada.despues)) {
        return { error: 'CONFLICTO', mensaje: `La interacción ${id} se modificó después de crearse. Deshaz primero esos cambios.` };
      }
      return { accion: 'eliminar', operacion: 'anulada' };
    case 'modificada':
      if (!actual) return { error: 'CONFLICTO', mensaje: `La interacción ${id} ya no existe.` };
      if (!iguales(actual, entrada.despues)) {
        return { error: 'CONFLICTO', mensaje: `La interacción ${id} cambió otra vez después de esta modificación. Deshaz primero el cambio más reciente.` };
      }
      return { accion: 'reemplazar', operacion: 'revertida', datos: entrada.antes };
    default:
      return { error: 'NO_DESHACIBLE' };
  }
}

/** Datos listos para escribir en la base a partir de una instantánea guardada (timestamp -> Date). */
function datosDeSnapshot(s) {
  return {
    id_usuario: s.id_usuario,
    timestamp: new Date(s.timestamp),
    canal: s.canal,
    tipo: s.tipo,
    texto: s.texto,
    tema: s.tema,
    sentimiento: s.sentimiento,
    idioma: s.idioma,
    pais: s.pais,
    estado: s.estado,
    ciudad: s.ciudad,
    dispositivo: s.dispositivo,
    longitud_texto: s.longitud_texto,
    reacciones_recibidas: s.reacciones_recibidas,
    etiquetas: [...(s.etiquetas || [])],
  };
}

const recortar = (t, n) => {
  const s = t === null || t === undefined ? '' : String(t);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

const mostrar = (v) => (Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '—' : recortar(v, 120));

/** Campos que cambiaron entre dos instantáneas. */
function diferencias(antes, despues) {
  if (!antes || !despues) return [];
  const a = normalizar(antes);
  const d = normalizar(despues);
  return CAMPOS.filter((c) => JSON.stringify(a[c]) !== JSON.stringify(d[c])).map((c) => ({ campo: c, antes: mostrar(a[c]), despues: mostrar(d[c]) }));
}

/** Resumen corto de una entrada para la lista (sin las instantáneas completas). */
function resumirEntrada(e) {
  const base = e.despues || e.antes || {};
  return {
    id_usuario: base.id_usuario ?? null,
    canal: base.canal ?? null,
    tema: base.tema ?? null,
    texto: recortar(base.texto, 120),
    cambios: e.operacion === 'modificada' || e.operacion === 'revertida' ? diferencias(e.antes, e.despues) : [],
  };
}

module.exports = { OPERACIONES, DESHACIBLES, CAMPOS, iguales, planDeshacer, datosDeSnapshot, diferencias, resumirEntrada };
