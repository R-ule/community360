'use strict';

const express = require('express');
const { ErrorValidacion, validarIdUsuario } = require('../validacion');
const { responderError } = require('./interacciones');

const UMBRAL = Object.freeze({ negativo: -0.05, positivo: 0.05 }); // los mismos del resto del proyecto
const DIAS_RIESGO = 30; // misma regla que «usuarios en riesgo» del panel: la última interacción fue hace más de 30 días
const UN_DIA = 24 * 60 * 60 * 1000;
const RECIENTES = 10;

const ID_INVALIDO = {
  error: 'Identificador con formato inválido.',
  detalles: [{ campo: 'id', mensaje: "Debe ser 'U' seguido de dígitos, p. ej. U000001." }],
};

/**
 * GET /api/usuarios?buscar=texto  -> hasta 20 usuarios cuyo ID o alias contienen el texto
 * GET /api/usuarios/:id           -> ficha: padrón, resumen, por canal, tendencia mensual y últimas interacciones
 * Solo lectura, cualquier sesión. Nunca devuelve latitud ni longitud.
 */
function crearRutasUsuarios({ repo, auth, ahora = () => new Date() }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/usuarios', auth.exigirSesion, async (req, res, next) => {
    try {
      const v = req.query.buscar;
      const texto = typeof v === 'string' ? v.trim() : '';
      if (texto.length < 2 || texto.length > 50) {
        throw new ErrorValidacion(400, 'Parámetros de consulta inválidos.', [
          { campo: 'buscar', mensaje: 'Escribe entre 2 y 50 caracteres.' },
        ]);
      }
      res.json({ datos: await repo.buscarUsuarios(texto, 20) });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  router.get('/usuarios/:id', auth.exigirSesion, async (req, res, next) => {
    try {
      if (!validarIdUsuario(req.params.id)) return res.status(400).json(ID_INVALIDO);
      const perfil = await repo.perfilUsuario(req.params.id, UMBRAL);
      if (!perfil) return res.status(404).json({ error: 'Usuario no encontrado.' });

      const { datos: recientes } = await repo.listar({ id_usuario: req.params.id }, { pagina: 1, limite: RECIENTES });

      const ultima = perfil.resumen.ultima_interaccion ? new Date(perfil.resumen.ultima_interaccion) : null;
      const dias = ultima ? Math.floor((ahora().getTime() - ultima.getTime()) / UN_DIA) : null;
      const resumen = {
        ...perfil.resumen,
        dias_sin_interaccion: dias,
        dias_riesgo: DIAS_RIESGO,
        // Sin ninguna interacción no se puede medir inactividad: no se marca en riesgo (igual que el panel)
        en_riesgo: dias !== null && dias > DIAS_RIESGO,
      };
      res.json({ usuario: perfil.usuario, resumen, por_canal: perfil.por_canal, tendencia: perfil.tendencia, recientes });
    } catch (err) {
      responderError(err, res, next);
    }
  });

  return router;
}

module.exports = { crearRutasUsuarios, DIAS_RIESGO, UMBRAL };
