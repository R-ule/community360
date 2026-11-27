'use strict';

const express = require('express');
const { ErrorValidacion, validarIdInteraccion } = require('../validacion');
const { responderError } = require('./interacciones');

const LIMITE_MAXIMO = 100;
const RE_ENTERO = /^\d{1,15}$/;
const RE_ID_USUARIO = /^U\d{1,19}$/;

function validarFiltrosCuarentena(query) {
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
    return t === '' ? undefined : t;
  };
  const salida = { pagina: 1, limite: 20, filtros: {} };
  const pagina = leer('pagina');
  if (pagina !== undefined) {
    if (!RE_ENTERO.test(pagina) || Number(pagina) < 1 || Number(pagina) > 1_000_000) mal('pagina', 'Debe ser un entero mayor o igual a 1.');
    else salida.pagina = Number(pagina);
  }
  const limite = leer('limite');
  if (limite !== undefined) {
    if (!RE_ENTERO.test(limite) || Number(limite) < 1 || Number(limite) > LIMITE_MAXIMO) mal('limite', `Debe ser un entero entre 1 y ${LIMITE_MAXIMO}.`);
    else salida.limite = Number(limite);
  }
  const motivo = leer('motivo');
  if (motivo !== undefined) {
    if (motivo.length > 120) mal('motivo', 'Máximo 120 caracteres.');
    else salida.filtros.motivo = motivo;
  }
  const usuario = leer('id_usuario');
  if (usuario !== undefined) {
    if (!RE_ID_USUARIO.test(usuario)) mal('id_usuario', "Debe ser 'U' seguido de dígitos, p. ej. U005764.");
    else salida.filtros.id_usuario = usuario;
  }
  if (errores.length > 0) throw new ErrorValidacion(400, 'Parámetros de consulta inválidos.', errores);
  return salida;
}

/**
 * Cuarentena del ETL (solo lectura, cualquier sesión):
 *   GET /api/cuarentena/resumen  · GET /api/cuarentena?motivo&id_usuario&pagina&limite  · GET /api/cuarentena/:id_interaccion
 */
function crearRutasCuarentena({ repo, auth }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/cuarentena/resumen', auth.exigirSesion, async (req, res, next) => {
    try {
      res.json(await repo.resumenCuarentena());
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/cuarentena', auth.exigirSesion, async (req, res, next) => {
    try {
      const { pagina, limite, filtros } = validarFiltrosCuarentena(req.query);
      const { datos, total } = await repo.listarCuarentena(filtros, { pagina, limite });
      res.json({ datos, pagina, limite, total });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/cuarentena/:id', auth.exigirSesion, async (req, res, next) => {
    try {
      if (!validarIdInteraccion(req.params.id)) {
        return res.status(400).json({
          error: 'Identificador con formato inválido.',
          detalles: [{ campo: 'id', mensaje: "Debe ser 'I' seguido de dígitos, p. ej. I0000410." }],
        });
      }
      const registro = await repo.obtenerCuarentena(req.params.id);
      if (!registro) return res.status(404).json({ error: 'Registro de cuarentena no encontrado.' });
      res.json(registro);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  return router;
}

module.exports = { crearRutasCuarentena, validarFiltrosCuarentena };
