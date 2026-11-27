'use strict';

const express = require('express');
const { validarFiltros } = require('../validacion');
const { responderError } = require('./interacciones');
const { aCsv } = require('../csv');

const MAX_FILAS = 5000; // tope por descarga: protege al servidor y a la base; la cabecera X-Total-Filas dice cuántas había

const COLUMNAS = [
  { titulo: 'id_interaccion', clave: 'id_interaccion' },
  { titulo: 'id_usuario', clave: 'id_usuario' },
  { titulo: 'fecha_utc', clave: 'timestamp' },
  { titulo: 'canal', clave: 'canal' },
  { titulo: 'tipo', clave: 'tipo' },
  { titulo: 'tema', clave: 'tema' },
  { titulo: 'sentimiento', clave: 'sentimiento', numerico: true },
  { titulo: 'idioma', clave: 'idioma' },
  { titulo: 'pais', clave: 'pais' },
  { titulo: 'estado', clave: 'estado' },
  { titulo: 'ciudad', clave: 'ciudad' },
  { titulo: 'dispositivo', clave: 'dispositivo' },
  { titulo: 'longitud_texto', clave: 'longitud_texto', numerico: true },
  { titulo: 'reacciones_recibidas', clave: 'reacciones_recibidas', numerico: true },
  { titulo: 'etiquetas', valor: (i) => (i.etiquetas || []).join(';') },
  { titulo: 'texto', clave: 'texto' },
];

/**
 * GET /api/exportar/interacciones.csv  (cualquier sesión; solo lectura)
 * Acepta los mismos filtros que GET /api/interacciones (canal, tema, tipo, id_usuario, desde, hasta,
 * sentimiento_min, sentimiento_max). Ignora pagina y limite: exporta todo lo filtrado, hasta MAX_FILAS.
 */
function crearRutasExportar({ repo, auth }) {
  const router = express.Router();

  router.get('/exportar/interacciones.csv', auth.exigirSesion, async (req, res, next) => {
    try {
      const { filtros } = validarFiltros(req.query);
      const { datos, total } = await repo.listar(filtros, { pagina: 1, limite: MAX_FILAS });
      const hoy = new Date().toISOString().slice(0, 10);
      res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="interacciones_${hoy}.csv"`,
        'Cache-Control': 'no-store',
        'X-Total-Filas': String(total),
        'X-Filas-Exportadas': String(datos.length),
      });
      res.send(aCsv(COLUMNAS, datos));
    } catch (err) {
      responderError(err, res, next);
    }
  });

  return router;
}

module.exports = { crearRutasExportar, MAX_FILAS, COLUMNAS };
