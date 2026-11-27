'use strict';

const express = require('express');
const {
  ErrorValidacion,
  validarIdInteraccion,
  validarInteraccion,
  validarFiltros,
} = require('../validacion');

/** Traduce errores conocidos a respuestas { error, detalles? }; el resto va al manejador global (500). */
function responderError(err, res, next) {
  if (err instanceof ErrorValidacion) {
    const cuerpo = { error: err.message };
    if (err.detalles) cuerpo.detalles = err.detalles;
    return res.status(err.estado).json(cuerpo);
  }
  switch (err && err.code) {
    case 'CONFLICTO':
    case 'ER_DUP_ENTRY':
    case 'ER_LOCK_DEADLOCK':
      return res.status(409).json({ error: 'Conflicto con otra operación simultánea. Inténtalo de nuevo.' });
    case 'ER_NO_REFERENCED_ROW':
    case 'ER_NO_REFERENCED_ROW_2':
      return res.status(422).json({ error: 'El usuario no existe.', detalles: [{ campo: 'id_usuario', mensaje: 'No existe en usuarios.' }] });
    case 'ER_CHECK_CONSTRAINT_VIOLATED':
    case 'ER_DATA_TOO_LONG':
    case 'ER_WARN_DATA_OUT_OF_RANGE':
    case 'ER_TRUNCATED_WRONG_VALUE':
      return res.status(422).json({ error: 'Datos fuera de regla.' });
    default:
      if (err && err.errno === 9007) {
        return res.status(409).json({ error: 'Conflicto con otra operación simultánea. Inténtalo de nuevo.' });
      }
      return next(err);
  }
}

const NO_ENCONTRADA = { error: 'Interacción no encontrada.' };
const ID_INVALIDO = {
  error: 'Identificador con formato inválido.',
  detalles: [{ campo: 'id', mensaje: "Debe ser 'I' seguido de dígitos, p. ej. I0000123." }],
};

/**
 * Rutas /api/interacciones y /api/etiquetas.
 * @param {{ repo: object, auth: object, eventos: import('node:events').EventEmitter }} deps
 */
function crearRutasInteracciones({ repo, auth, eventos }) {
  const router = express.Router();
  const leer = [auth.exigirSesion];
  const escribir = [auth.exigirSesion, auth.exigirRol('admin')];

  /** Quién hace el cambio (para la bitácora). */
  const actorDe = (req) => ({ id: req.sesion.id, usuario: req.sesion.usuario });

  function emitir(operacion, interaccion, anterior) {
    try {
      const evento = { operacion, interaccion };
      if (anterior) evento.anterior = anterior;
      eventos.emit('interaccion', evento);
    } catch (err) {
      // Un oyente defectuoso no debe convertir en error una escritura ya confirmada.
      console.error('[eventos] Error en un oyente de "interaccion":', err.message);
    }
  }

  /** Valida el cuerpo y aplica la regla de privacidad según el usuario. */
  async function prepararDatos(cuerpo) {
    const datos = validarInteraccion(cuerpo);
    const usuario = await repo.obtenerUsuario(datos.id_usuario);
    if (!usuario) {
      throw new ErrorValidacion(422, 'El usuario no existe.', [
        { campo: 'id_usuario', mensaje: 'No existe en usuarios.' },
      ]);
    }
    if (usuario.consentimiento_datos === 'no') {
      datos.pais = null;
      datos.estado = null;
      datos.ciudad = null;
    }
    return datos;
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ---------- Consulta ----------
  router.get('/interacciones', leer, async (req, res, next) => {
    try {
      const { pagina, limite, filtros } = validarFiltros(req.query);
      const { datos, total } = await repo.listar(filtros, { pagina, limite });
      res.json({ datos, pagina, limite, total });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/interacciones/:id', leer, async (req, res, next) => {
    try {
      if (!validarIdInteraccion(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const interaccion = await repo.obtener(req.params.id);
      if (!interaccion) return res.status(404).json(NO_ENCONTRADA);
      res.json(interaccion);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/etiquetas', leer, async (req, res, next) => {
    try {
      res.json({ datos: await repo.listarEtiquetas() });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  // ---------- Administración (solo admin) ----------
  router.post('/interacciones', escribir, async (req, res, next) => {
    try {
      const datos = await prepararDatos(req.body);
      const creada = await repo.crear(datos, actorDe(req));
      res.status(201).location(`/api/interacciones/${encodeURIComponent(creada.id_interaccion)}`).json(creada);
      emitir('creada', creada);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.put('/interacciones/:id', escribir, async (req, res, next) => {
    try {
      if (!validarIdInteraccion(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const datos = await prepararDatos(req.body);
      const resultado = await repo.reemplazar(req.params.id, datos, actorDe(req));
      if (!resultado) return res.status(404).json(NO_ENCONTRADA);
      res.json(resultado.actual);
      emitir('modificada', resultado.actual, resultado.anterior);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.delete('/interacciones/:id', escribir, async (req, res, next) => {
    try {
      if (!validarIdInteraccion(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const eliminada = await repo.eliminar(req.params.id, actorDe(req));
      if (!eliminada) return res.status(404).json(NO_ENCONTRADA);
      res.status(204).end();
      emitir('eliminada', eliminada);
    } catch (err) {
      responderError(err, res, next);
    }
  });

  return router;
}

module.exports = { crearRutasInteracciones, responderError };
