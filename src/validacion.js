'use strict';

/**
 * Validación de entradas de la API de interacciones.
 * - 400: tipo incorrecto, campo obligatorio ausente, campo desconocido o parámetro de consulta inválido.
 * - 422: tipo correcto pero valor fuera de regla (rango, longitud, fecha imposible, vacío...).
 */

// Longitudes máximas según schema.sql
const LIMITES = Object.freeze({
  id_usuario: 20,
  canal: 30,
  tipo: 30,
  tema: 60,
  idioma: 10,
  dispositivo: 30,
  pais: 60,
  estado: 60,
  ciudad: 80,
  texto: 5000,
  etiqueta: 50,
});
const MAX_ETIQUETAS = 20;
const MAX_INT = 2147483647;
const LIMITE_MAXIMO = 100;

// Rango del tipo TIMESTAMP de MySQL/TiDB (UTC)
const TS_MIN = Date.UTC(1970, 0, 1, 0, 0, 1);
const TS_MAX = Date.UTC(2038, 0, 19, 3, 14, 7);

const RE_ID_INTERACCION = /^I\d{1,19}$/;
const RE_ID_USUARIO = /^U\d{1,19}$/;
const RE_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const RE_NUMERO = /^-?\d+(\.\d+)?$/;
const RE_ENTERO = /^\d+$/;

const OBLIGATORIOS = ['id_usuario', 'canal', 'tipo', 'tema', 'idioma', 'dispositivo', 'sentimiento'];
const CADENAS_OBLIGATORIAS = ['id_usuario', 'canal', 'tipo', 'tema', 'idioma', 'dispositivo'];
const GEOGRAFIA = ['pais', 'estado', 'ciudad'];
const PERMITIDOS = new Set([
  ...OBLIGATORIOS,
  ...GEOGRAFIA,
  'texto',
  'reacciones_recibidas',
  'timestamp',
  'etiquetas',
]);
// Campos que calcula el servidor: se aceptan (p. ej. al reenviar un GET en un PUT) pero se ignoran.
const IGNORADOS = new Set(['id_interaccion', 'longitud_texto']);

class ErrorValidacion extends Error {
  constructor(estado, mensaje, detalles) {
    super(mensaje);
    this.name = 'ErrorValidacion';
    this.estado = estado;
    this.detalles = detalles;
  }
}

const longitud = (s) => [...s].length; // en caracteres (puntos de código), como len() de Python

function esObjetoPlano(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fechaValida(y, m, d) {
  const f = new Date(Date.UTC(y, m - 1, d));
  return f.getUTCFullYear() === y && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/** Convierte un texto ISO 8601 con zona horaria (Z o ±HH:MM) a Date, o null si no es válido. */
function parsearIso(texto) {
  const m = RE_ISO.exec(texto);
  if (!m) return null;
  const [y, mes, d, h, min, s] = [m[1], m[2], m[3], m[4], m[5], m[6] || '0'].map(Number);
  if (!fechaValida(y, mes, d) || h > 23 || min > 59 || s > 59) return null;
  const f = new Date(texto);
  return Number.isNaN(f.getTime()) ? null : f;
}

function enRangoTimestamp(f) {
  return f.getTime() >= TS_MIN && f.getTime() <= TS_MAX;
}

function validarIdInteraccion(id) {
  return typeof id === 'string' && RE_ID_INTERACCION.test(id);
}

function validarIdUsuario(id) {
  return typeof id === 'string' && RE_ID_USUARIO.test(id);
}

/**
 * Valida y normaliza el cuerpo de POST/PUT. Lanza ErrorValidacion.
 * Devuelve { id_usuario, timestamp: Date, canal, tipo, texto, tema, sentimiento, idioma,
 *            pais, estado, ciudad, dispositivo, longitud_texto, reacciones_recibidas, etiquetas[] }
 */
function validarInteraccion(cuerpo) {
  if (!esObjetoPlano(cuerpo)) {
    throw new ErrorValidacion(400, 'El cuerpo debe ser un objeto JSON.');
  }
  const errores = []; // { estado, campo, mensaje }
  const tipo = (campo, mensaje) => errores.push({ estado: 400, campo, mensaje });
  const regla = (campo, mensaje) => errores.push({ estado: 422, campo, mensaje });
  const r = {};

  for (const campo of Object.keys(cuerpo)) {
    if (!PERMITIDOS.has(campo) && !IGNORADOS.has(campo)) tipo(campo, 'Campo no permitido.');
  }

  for (const campo of CADENAS_OBLIGATORIAS) {
    const v = cuerpo[campo];
    if (v === undefined || v === null) tipo(campo, 'Campo obligatorio.');
    else if (typeof v !== 'string') tipo(campo, 'Debe ser texto.');
    else {
      const t = v.trim();
      if (t.length === 0) regla(campo, 'No puede estar vacío.');
      else if (longitud(t) > LIMITES[campo]) regla(campo, `Máximo ${LIMITES[campo]} caracteres.`);
      else r[campo] = t;
    }
  }

  // sentimiento
  const s = cuerpo.sentimiento;
  if (s === undefined || s === null) tipo('sentimiento', 'Campo obligatorio.');
  else if (typeof s !== 'number' || !Number.isFinite(s)) tipo('sentimiento', 'Debe ser un número.');
  else if (s < -1 || s > 1) regla('sentimiento', 'Debe estar entre -1 y 1.');
  else r.sentimiento = Math.round(s * 1000) / 1000; // DECIMAL(4,3)

  // texto (opcional)
  const tx = cuerpo.texto;
  if (tx === undefined || tx === null || tx === '') r.texto = null;
  else if (typeof tx !== 'string') tipo('texto', 'Debe ser texto.');
  else if (longitud(tx) > LIMITES.texto) regla('texto', `Máximo ${LIMITES.texto} caracteres.`);
  else r.texto = tx;
  if (!errores.some((e) => e.campo === 'texto')) r.longitud_texto = r.texto ? longitud(r.texto) : 0;

  // geografía (opcional)
  for (const campo of GEOGRAFIA) {
    const v = cuerpo[campo];
    if (v === undefined || v === null) r[campo] = null;
    else if (typeof v !== 'string') tipo(campo, 'Debe ser texto o null.');
    else {
      const t = v.trim();
      if (t.length === 0) r[campo] = null;
      else if (longitud(t) > LIMITES[campo]) regla(campo, `Máximo ${LIMITES[campo]} caracteres.`);
      else r[campo] = t;
    }
  }

  // reacciones_recibidas (opcional, por defecto 0)
  const re = cuerpo.reacciones_recibidas;
  if (re === undefined || re === null) r.reacciones_recibidas = 0;
  else if (typeof re !== 'number' || !Number.isFinite(re)) tipo('reacciones_recibidas', 'Debe ser un número entero.');
  else if (!Number.isInteger(re) || re < 0 || re > MAX_INT) {
    regla('reacciones_recibidas', 'Debe ser un entero mayor o igual a 0.');
  } else r.reacciones_recibidas = re;

  // timestamp (opcional, por defecto ahora en UTC)
  const ts = cuerpo.timestamp;
  if (ts === undefined || ts === null) {
    const ahora = new Date();
    ahora.setUTCMilliseconds(0);
    r.timestamp = ahora;
  } else if (typeof ts !== 'string') tipo('timestamp', 'Debe ser una fecha ISO 8601 en texto.');
  else {
    const f = parsearIso(ts);
    if (!f) regla('timestamp', 'Fecha ISO 8601 inválida; incluye zona horaria, p. ej. 2026-11-20T15:30:00Z.');
    else if (!enRangoTimestamp(f)) regla('timestamp', 'Fuera del rango admitido (1970-01-01 a 2038-01-19 UTC).');
    else {
      f.setUTCMilliseconds(0);
      r.timestamp = f;
    }
  }

  // etiquetas (opcional)
  const et = cuerpo.etiquetas;
  if (et === undefined || et === null) r.etiquetas = [];
  else if (!Array.isArray(et)) tipo('etiquetas', 'Debe ser un arreglo de nombres.');
  else if (et.some((x) => typeof x !== 'string')) tipo('etiquetas', 'Cada etiqueta debe ser texto.');
  else {
    const nombres = [...new Set(et.map((x) => x.trim().toLowerCase()))];
    if (nombres.some((n) => n.length === 0)) regla('etiquetas', 'Las etiquetas no pueden estar vacías.');
    else if (nombres.some((n) => longitud(n) > LIMITES.etiqueta)) {
      regla('etiquetas', `Cada etiqueta admite máximo ${LIMITES.etiqueta} caracteres.`);
    } else if (nombres.length > MAX_ETIQUETAS) regla('etiquetas', `Máximo ${MAX_ETIQUETAS} etiquetas.`);
    else r.etiquetas = nombres.sort();
  }

  if (errores.length > 0) {
    const estado = errores.some((e) => e.estado === 400) ? 400 : 422;
    const detalles = errores.map(({ campo, mensaje }) => ({ campo, mensaje }));
    throw new ErrorValidacion(estado, estado === 400 ? 'Datos con tipo incorrecto.' : 'Datos fuera de regla.', detalles);
  }
  return r;
}

/** Valida los parámetros de GET /api/interacciones. Lanza ErrorValidacion(400). */
function validarFiltros(query) {
  const errores = [];
  const mal = (campo, mensaje) => errores.push({ campo, mensaje });
  const leer = (campo) => {
    const v = query[campo];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') {
      mal(campo, 'Parámetro repetido o con formato inválido.');
      return undefined;
    }
    const t = v.trim();
    return t === '' ? undefined : t; // ?tema=&canal= equivale a no filtrar
  };

  const salida = { pagina: 1, limite: 20, filtros: {} };

  const pagina = leer('pagina');
  if (pagina !== undefined) {
    if (!RE_ENTERO.test(pagina) || Number(pagina) < 1 || Number(pagina) > 1_000_000) {
      mal('pagina', 'Debe ser un entero mayor o igual a 1.');
    } else salida.pagina = Number(pagina);
  }
  const limite = leer('limite');
  if (limite !== undefined) {
    if (!RE_ENTERO.test(limite) || Number(limite) < 1 || Number(limite) > LIMITE_MAXIMO) {
      mal('limite', `Debe ser un entero entre 1 y ${LIMITE_MAXIMO}.`);
    } else salida.limite = Number(limite);
  }

  for (const campo of ['tema', 'canal', 'tipo', 'id_usuario']) {
    const v = leer(campo);
    if (v === undefined) continue;
    if (longitud(v) > LIMITES[campo]) mal(campo, `Máximo ${LIMITES[campo]} caracteres.`);
    else salida.filtros[campo] = v;
  }

  const fecha = (campo, esFin) => {
    const v = leer(campo);
    if (v === undefined) return;
    const m = RE_FECHA.exec(v);
    if (m) {
      const [y, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (!fechaValida(y, mes, d)) return mal(campo, 'Fecha inexistente.');
      // Fecha sin hora: 'desde' = inicio del día; 'hasta' = día completo (exclusivo al día siguiente)
      const f = new Date(Date.UTC(y, mes - 1, esFin ? d + 1 : d));
      salida.filtros[campo] = { fecha: f, inclusivo: !esFin };
      return;
    }
    const f = parsearIso(v);
    if (!f) return mal(campo, 'Usa YYYY-MM-DD o ISO 8601 con zona horaria.');
    salida.filtros[campo] = { fecha: f, inclusivo: true };
  };
  fecha('desde', false);
  fecha('hasta', true);

  for (const campo of ['sentimiento_min', 'sentimiento_max']) {
    const v = leer(campo);
    if (v === undefined) continue;
    if (!RE_NUMERO.test(v) || Number(v) < -1 || Number(v) > 1) mal(campo, 'Debe ser un número entre -1 y 1.');
    else salida.filtros[campo] = Number(v);
  }

  const f = salida.filtros;
  if (f.sentimiento_min !== undefined && f.sentimiento_max !== undefined && f.sentimiento_min > f.sentimiento_max) {
    mal('sentimiento_min', 'No puede ser mayor que sentimiento_max.');
  }
  if (f.desde && f.hasta && f.desde.fecha.getTime() > f.hasta.fecha.getTime()) {
    mal('desde', 'No puede ser posterior a hasta.');
  }

  if (errores.length > 0) throw new ErrorValidacion(400, 'Parámetros de consulta inválidos.', errores);
  return salida;
}

module.exports = {
  LIMITES,
  LIMITE_MAXIMO,
  MAX_ETIQUETAS,
  ErrorValidacion,
  validarIdInteraccion,
  validarIdUsuario,
  validarInteraccion,
  validarFiltros,
};
