'use strict';

/**
 * Fase 6 · Indicadores "Para decidir" (solo lectura, agregados: nunca ids ni datos personales).
 * Se registran dentro del router de /api/estadisticas, así heredan exigirSesion, Cache-Control: no-store
 * y el manejo de errores (503 si falla la base, con el reintento único del pool).
 *
 *   GET /api/estadisticas/usuarios-en-riesgo?dias=30
 *   GET /api/estadisticas/temas-criticos
 *   GET /api/estadisticas/por-estado
 */

const { ErrorValidacion } = require('../validacion');

const DIAS_POR_DEFECTO = 30; // revisado con los datos reales: con 30 días queda en riesgo el 58 % (79 de 136)
const DIAS_MIN = 1;
const DIAS_MAX = 365;
const UMBRAL_NEGATIVO = -0.05; // negativa: sentimiento < −0.05 (estricto)
const MIN_INTERACCIONES_TEMA = 5;
const MIN_USUARIOS_GRUPO = 3; // grupos geográficos más pequeños se agrupan en "Otros" (no identificar personas)
const UN_DIA = 24 * 60 * 60 * 1000;

const redondear = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
const pct = (parte, total) => (total > 0 ? redondear((parte / total) * 100, 1) : 0);

function leerDias(query) {
  const v = query.dias;
  if (v === undefined || v === '') return DIAS_POR_DEFECTO;
  if (typeof v !== 'string' || !/^\d+$/.test(v.trim()) || Number(v) < DIAS_MIN || Number(v) > DIAS_MAX) {
    throw new ErrorValidacion(400, 'Parámetros de consulta inválidos.', [
      { campo: 'dias', mensaje: `Debe ser un entero entre ${DIAS_MIN} y ${DIAS_MAX}.` },
    ]);
  }
  return Number(v);
}

function registrarRutasDecision(router, { repo, conCanal = (req, cuerpo) => cuerpo }) {
  const ruta = (camino, fn) =>
    router.get(camino, async (req, res, next) => {
      try {
        res.json(conCanal(req, await fn(req)));
      } catch (err) {
        if (err instanceof ErrorValidacion) {
          return res.status(err.estado).json({ error: err.message, detalles: err.detalles });
        }
        return next(err);
      }
    });

  // Usuario en riesgo: tiene >= 1 interacción y la última fue antes de (ahora − dias) en UTC.
  ruta('/usuarios-en-riesgo', async (req) => {
    const dias = leerDias(req.query);
    const referencia = new Date();
    referencia.setUTCMilliseconds(0);
    const limite = new Date(referencia.getTime() - dias * UN_DIA);
    // Cortes de los tramos de inactividad: N, 1.5·N y 2·N días antes de la referencia
    const medio = new Date(referencia.getTime() - 1.5 * dias * UN_DIA);
    const doble = new Date(referencia.getTime() - 2 * dias * UN_DIA);
    const r = await repo.usuariosEnRiesgo(limite, { medio, doble }, req.canal);
    return {
      indicador: 'usuarios-en-riesgo',
      dias,
      referencia: referencia.toISOString(),
      limite: limite.toISOString(),
      en_riesgo: r.en_riesgo,
      con_actividad: r.con_actividad,
      porcentaje_en_riesgo: pct(r.en_riesgo, r.con_actividad),
      nunca_activos: r.nunca_activos,
      total_usuarios: r.total_usuarios,
      // Fase 6 (detalle): campos añadidos; los anteriores no cambian
      activos: r.con_actividad - r.en_riesgo,
      tramos: [
        { desde_dias: dias, hasta_dias: 1.5 * dias, usuarios: r.tramos[0] }, // más de N y menos de 1.5·N días
        { desde_dias: 1.5 * dias, hasta_dias: 2 * dias, usuarios: r.tramos[1] }, // de 1.5·N a menos de 2·N
        { desde_dias: 2 * dias, hasta_dias: null, usuarios: r.tramos[2] }, // 2·N días o más
      ],
    };
  });

  // Tema crítico: mayor % de interacciones negativas (sentimiento < −0.05), con al menos 5 interacciones.
  ruta('/temas-criticos', async (req) => {
    const filas = await repo.temasCriticos({ umbral: UMBRAL_NEGATIVO, minimo: MIN_INTERACCIONES_TEMA }, req.canal);
    const datos = filas
      .filter((f) => f.total >= MIN_INTERACCIONES_TEMA)
      .map((f) => ({ tema: f.tema, total: f.total, negativas: f.negativas, porcentaje_negativas: pct(f.negativas, f.total) }))
      .sort(
        (a, b) =>
          b.porcentaje_negativas - a.porcentaje_negativas || b.total - a.total || a.tema.localeCompare(b.tema, 'es')
      );
    return {
      indicador: 'temas-criticos',
      umbral: `sentimiento < ${UMBRAL_NEGATIVO}`,
      minimo_interacciones: MIN_INTERACCIONES_TEMA,
      datos,
    };
  });

  // Concentración geográfica: USUARIOS (no interacciones) con consentimiento 'si' y país + estado no nulos.
  // Con ?canal=: solo usuarios (con consentimiento y ubicación) que tienen al menos 1 interacción en ese canal.
  // `paises` agrega los mismos usuarios por país (para la pestaña «Países»), con las mismas reglas de privacidad.
  ruta('/por-estado', async (req) => {
    const [filas, filasPais] = await Promise.all([repo.porEstado(req.canal), repo.porPaisUsuarios(req.canal)]);
    const total = filas.reduce((s, f) => s + f.total, 0);
    const base = {
      indicador: 'por-estado',
      unidad: 'usuarios',
      total_con_ubicacion: total,
      minimo_por_grupo: MIN_USUARIOS_GRUPO,
      nota: 'Solo cuenta a quienes aceptaron compartir su ubicación.',
    };
    // Muestra mínima: con menos de 3 usuarios en total no se publica ningún reparto (se podría identificarlos)
    if (total < MIN_USUARIOS_GRUPO) {
      return {
        ...base,
        muestra_insuficiente: true,
        mensaje: 'Muestra insuficiente para proteger la privacidad.',
        datos: [],
        paises: [],
      };
    }
    // Grupos de menos de 3 usuarios se juntan en «Otros»
    const agrupar = (lista) => ({
      grandes: lista.filter((f) => f.total >= MIN_USUARIOS_GRUPO),
      otros: lista.filter((f) => f.total < MIN_USUARIOS_GRUPO).reduce((s, f) => s + f.total, 0),
    });
    const e = agrupar(filas);
    const datos = e.grandes
      .map((f) => ({ pais: f.pais, estado: f.estado, usuarios: f.total, porcentaje: pct(f.total, total) }))
      .sort((a, b) => b.usuarios - a.usuarios || `${a.pais}${a.estado}`.localeCompare(`${b.pais}${b.estado}`, 'es'));
    if (e.otros > 0) datos.push({ pais: 'Otros', estado: null, usuarios: e.otros, porcentaje: pct(e.otros, total) });

    const p = agrupar(filasPais);
    const paises = p.grandes
      .map((f) => ({ pais: f.pais, usuarios: f.total, porcentaje: pct(f.total, total) }))
      .sort((a, b) => b.usuarios - a.usuarios || a.pais.localeCompare(b.pais, 'es'));
    if (p.otros > 0) paises.push({ pais: 'Otros', usuarios: p.otros, porcentaje: pct(p.otros, total) });

    return { ...base, muestra_insuficiente: false, datos, paises };
  });
}

module.exports = { registrarRutasDecision, DIAS_POR_DEFECTO, UMBRAL_NEGATIVO, MIN_INTERACCIONES_TEMA, MIN_USUARIOS_GRUPO };
