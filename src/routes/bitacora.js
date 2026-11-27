'use strict';

const express = require('express');
const { ErrorValidacion, validarIdInteraccion } = require('../validacion');
const { responderError } = require('./interacciones');
const { OPERACIONES, DESHACIBLES, resumirEntrada } = require('../bitacora_logica');

const LIMITE_MAXIMO = 100;
const RE_ENTERO = /^\d{1,15}$/;

/** Valida pagina, limite, operacion e id_interaccion. */
function validarFiltrosBitacora(query) {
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
  const operacion = leer('operacion');
  if (operacion !== undefined) {
    if (!OPERACIONES.includes(operacion)) mal('operacion', `Debe ser una de: ${OPERACIONES.join(', ')}.`);
    else salida.filtros.operacion = operacion;
  }
  const id = leer('id_interaccion');
  if (id !== undefined) {
    if (!validarIdInteraccion(id)) mal('id_interaccion', "Debe ser 'I' seguido de dígitos, p. ej. I0000123.");
    else salida.filtros.id_interaccion = id;
  }
  if (errores.length > 0) throw new ErrorValidacion(400, 'Parámetros de consulta inválidos.', errores);
  return salida;
}

const NO_ENCONTRADA = { error: 'Entrada de la bitácora no encontrada.' };
const ID_INVALIDO = { error: 'Identificador con formato inválido.', detalles: [{ campo: 'id', mensaje: 'Debe ser un entero.' }] };

/**
 * Rutas /api/bitacora: consulta (cualquier sesión) y deshacer (solo admin).
 * @param {{ repo: object, auth: object, eventos: import('node:events').EventEmitter }} deps
 */
function crearRutasBitacora({ repo, auth, eventos }) {
  const router = express.Router();
  const leer = [auth.exigirSesion];
  const escribir = [auth.exigirSesion, auth.exigirRol('admin')];

  const vista = (e, conSnapshots = false) => {
    const base = {
      id_cambio: e.id_cambio,
      fecha: e.fecha,
      usuario: e.usuario,
      operacion: e.operacion,
      id_interaccion: e.id_interaccion,
      deshace: e.deshace,
      deshecho_por: e.deshecho_por,
      deshacible: DESHACIBLES.includes(e.operacion) && !e.deshecho_por,
      resumen: resumirEntrada(e),
    };
    if (conSnapshots) {
      base.antes = e.antes;
      base.despues = e.despues;
    }
    return base;
  };

  function emitir(operacion, interaccion, anterior) {
    try {
      const evento = { operacion, interaccion };
      if (anterior) evento.anterior = anterior;
      eventos.emit('interaccion', evento);
    } catch (err) {
      console.error('[eventos] Error en un oyente de "interaccion":', err.message);
    }
  }

  router.use('/bitacora', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/bitacora', leer, async (req, res, next) => {
    try {
      const { pagina, limite, filtros } = validarFiltrosBitacora(req.query);
      const { datos, total } = await repo.listarBitacora(filtros, { pagina, limite });
      res.json({ datos: datos.map((e) => vista(e)), pagina, limite, total });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/bitacora/:id', leer, async (req, res, next) => {
    try {
      if (!RE_ENTERO.test(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const e = await repo.obtenerCambio(Number(req.params.id));
      if (!e) return res.status(404).json(NO_ENCONTRADA);
      res.json(vista(e, true));
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.post('/bitacora/:id/deshacer', escribir, async (req, res, next) => {
    try {
      if (!RE_ENTERO.test(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const r = await repo.deshacer(Number(req.params.id), { id: req.sesion.id, usuario: req.sesion.usuario });
      switch (r.error) {
        case 'NO_ENCONTRADA':
          return res.status(404).json(NO_ENCONTRADA);
        case 'YA_DESHECHO':
          return res.status(409).json({ error: 'Este cambio ya se deshizo.' });
        case 'CONFLICTO':
          return res.status(409).json({ error: r.mensaje });
        case 'NO_DESHACIBLE':
          return res.status(422).json({ error: 'Este tipo de entrada no se puede deshacer.' });
        default:
          break;
      }
      res.json({ ok: true, operacion: r.operacion, id_cambio_nuevo: r.id_cambio_nuevo, interaccion: r.interaccion });
      // El panel en vivo se entera igual que con una escritura normal
      if (r.operacion === 'restaurada') emitir('creada', r.interaccion);
      else if (r.operacion === 'revertida') emitir('modificada', r.interaccion, r.anterior);
      else if (r.operacion === 'anulada') emitir('eliminada', r.anterior);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  return router;
}

module.exports = { crearRutasBitacora, validarFiltrosBitacora };
