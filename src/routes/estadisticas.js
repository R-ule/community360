'use strict';

/**
 * Estadísticas históricas (solo lectura) para las gráficas.
 * Las definiciones matemáticas están en README_APP.md (sección Fase 4).
 */

const express = require('express');
const { registrarRutasDecision } = require('./decision');

// Umbrales de sentimiento (convención de VADER): s <= -0.05 negativo, s >= 0.05 positivo, resto neutro.
const UMBRAL_SENTIMIENTO = Object.freeze({ negativo: -0.05, positivo: 0.05 });
const DIAS = Object.freeze(['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']);
const UN_DIA = 24 * 60 * 60 * 1000;
const LONGITUD_CANAL = 30; // VARCHAR(30) en schema.sql

const redondear = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** Ordena por total desc (desempate alfabético) y añade porcentaje = total / Σ totales * 100. */
function distribucion(filas) {
  const total = filas.reduce((s, f) => s + f.total, 0);
  const datos = [...filas]
    .sort((a, b) => b.total - a.total || String(a.categoria).localeCompare(String(b.categoria), 'es'))
    .map((f) => ({
      categoria: f.categoria,
      total: f.total,
      porcentaje: total === 0 ? 0 : redondear((f.total / total) * 100, 2),
    }));
  return { total, datos };
}

/** Rellena con 0 los días sin interacciones entre la primera y la última fecha. */
function serieCompleta(filas) {
  if (filas.length === 0) return [];
  const mapa = new Map(filas.map((f) => [f.fecha, f.total]));
  const fechas = filas.map((f) => f.fecha).sort();
  const inicio = Date.parse(`${fechas[0]}T00:00:00Z`);
  const fin = Date.parse(`${fechas[fechas.length - 1]}T00:00:00Z`);
  const serie = [];
  for (let t = inicio; t <= fin; t += UN_DIA) {
    const fecha = new Date(t).toISOString().slice(0, 10);
    serie.push({ fecha, total: mapa.get(fecha) || 0 });
  }
  return serie;
}

function crearRutasEstadisticas({ repo, auth }) {
  const router = express.Router();
  router.use(auth.exigirSesion);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Filtro global ?canal=<nombre> (Fase 6): validado contra el catálogo de canales existentes.
  // Sin el parámetro (o vacío) no cambia nada. Con un canal desconocido o repetido -> 400.
  router.use(async (req, res, next) => {
    req.canal = null;
    const v = req.query.canal;
    if (v === undefined || v === '') return next();
    const invalido = (mensaje) =>
      res.status(400).json({ error: 'Parámetros de consulta inválidos.', detalles: [{ campo: 'canal', mensaje }] });
    if (typeof v !== 'string' || v.length > LONGITUD_CANAL) return invalido('Debe ser un solo nombre de canal.');
    try {
      const catalogo = await repo.canales();
      if (!catalogo.includes(v)) return invalido('Canal desconocido.');
      req.canal = v;
      return next();
    } catch (err) {
      return next(err);
    }
  });

  // Si hay filtro, la respuesta lo indica en el campo "canal" (sin filtro la forma no cambia)
  const conCanal = (req, cuerpo) => (req.canal ? { ...cuerpo, canal: req.canal } : cuerpo);

  const ruta = (camino, fn) =>
    router.get(camino, async (req, res, next) => {
      try {
        res.json(conCanal(req, await fn(req)));
      } catch (err) {
        next(err);
      }
    });

  ruta('/resumen', async (req) => {
    const r = await repo.resumen(req.canal);
    return {
      total_interacciones: r.total_interacciones,
      usuarios_distintos: r.usuarios_distintos,
      sentimiento_promedio: r.sentimiento_promedio === null ? null : redondear(r.sentimiento_promedio, 3),
      total_reacciones: r.total_reacciones,
    };
  });

  for (const campo of ['tema', 'canal', 'tipo']) {
    ruta(`/por-${campo}`, async (req) => ({ indicador: `por-${campo}`, ...distribucion(await repo.conteoPor(campo, req.canal)) }));
  }

  ruta('/por-sentimiento', async (req) => {
    const c = await repo.porSentimiento(UMBRAL_SENTIMIENTO, req.canal);
    const filas = ['negativo', 'neutro', 'positivo'].map((categoria) => ({ categoria, total: c[categoria] || 0 }));
    const { total, datos } = distribucion(filas);
    // Orden fijo negativo -> neutro -> positivo (más útil para graficar que por total)
    const orden = ['negativo', 'neutro', 'positivo'];
    datos.sort((a, b) => orden.indexOf(a.categoria) - orden.indexOf(b.categoria));
    return {
      indicador: 'por-sentimiento',
      umbrales: {
        negativo: `sentimiento <= ${UMBRAL_SENTIMIENTO.negativo}`,
        neutro: `${UMBRAL_SENTIMIENTO.negativo} < sentimiento < ${UMBRAL_SENTIMIENTO.positivo}`,
        positivo: `sentimiento >= ${UMBRAL_SENTIMIENTO.positivo}`,
      },
      total,
      datos,
    };
  });

  ruta('/por-etiqueta', async (req) => ({ indicador: 'por-etiqueta', ...distribucion(await repo.porEtiqueta(req.canal)) }));
  ruta('/por-pais', async (req) => ({ indicador: 'por-pais', ...distribucion(await repo.porPais(req.canal)) }));

  ruta('/por-dia', async (req) => {
    const datos = serieCompleta(await repo.porDia(req.canal));
    return { indicador: 'por-dia', zona_horaria: 'UTC', total: datos.reduce((s, d) => s + d.total, 0), datos };
  });

  ruta('/mapa-calor', async (req) => {
    const matriz = DIAS.map(() => Array(24).fill(0));
    for (const { dia, hora, total } of await repo.mapaCalor(req.canal)) {
      if (dia >= 0 && dia < 7 && hora >= 0 && hora < 24) matriz[dia][hora] += total;
    }
    const plano = matriz.flat();
    return {
      indicador: 'mapa-calor',
      zona_horaria: 'UTC',
      dias: DIAS,
      horas: Array.from({ length: 24 }, (_, h) => h),
      matriz,
      maximo: Math.max(0, ...plano),
      total: plano.reduce((s, x) => s + x, 0),
    };
  });

  // Fase 6: usuarios-en-riesgo, temas-criticos y por-estado
  registrarRutasDecision(router, { repo, conCanal });

  // Indicador desconocido -> 404 JSON
  router.use((req, res) => res.status(404).json({ error: 'Indicador no encontrado.' }));

  return router;
}

module.exports = { crearRutasEstadisticas, UMBRAL_SENTIMIENTO, DIAS };
