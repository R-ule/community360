'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const NOMBRE_COOKIE = 'c360_token';
const ALGORITMO = 'HS256';

/**
 * Crea las utilidades de autenticación ligadas a una configuración.
 * La lista de jti revocados vive en memoria (se pierde al reiniciar el servidor,
 * pero los tokens caducan en JWT_EXPIRA de todos modos).
 */
function crearAuth(config) {
  const revocados = new Map(); // jti -> instante de expiración (ms)

  function limpiarRevocados() {
    const ahora = Date.now();
    for (const [jti, exp] of revocados) {
      if (exp <= ahora) revocados.delete(jti);
    }
  }

  function opcionesCookie() {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: Boolean(config.produccion),
      path: '/',
    };
  }

  function firmarToken(cuenta) {
    return jwt.sign({ usr: cuenta.nombre_usuario, rol: cuenta.rol }, config.jwtSecret, {
      algorithm: ALGORITMO,
      subject: String(cuenta.id_cuenta),
      jwtid: crypto.randomUUID(),
      expiresIn: config.jwtExpira,
    });
  }

  /** Verifica el token; devuelve los datos de sesión o null. */
  function verificarToken(token) {
    if (typeof token !== 'string' || token.length === 0) return null;
    try {
      const p = jwt.verify(token, config.jwtSecret, { algorithms: [ALGORITMO] });
      if (!p.jti || revocados.has(p.jti)) return null;
      return { id: Number(p.sub), usuario: p.usr, rol: p.rol, jti: p.jti, exp: p.exp };
    } catch {
      return null;
    }
  }

  function sesionDe(req) {
    return verificarToken(req.cookies && req.cookies[NOMBRE_COOKIE]);
  }

  function emitirCookie(res, cuenta) {
    const token = firmarToken(cuenta);
    const { exp } = jwt.decode(token);
    res.cookie(NOMBRE_COOKIE, token, { ...opcionesCookie(), maxAge: exp * 1000 - Date.now() });
    return token;
  }

  function revocar(sesion) {
    if (!sesion) return;
    limpiarRevocados();
    revocados.set(sesion.jti, sesion.exp * 1000);
  }

  function borrarCookie(res) {
    res.clearCookie(NOMBRE_COOKIE, opcionesCookie());
  }

  function exigirSesion(req, res, next) {
    const sesion = sesionDe(req);
    if (!sesion) return res.status(401).json({ error: 'Sesión no válida o expirada.' });
    req.sesion = sesion;
    next();
  }

  function exigirSesionPagina(req, res, next) {
    const sesion = sesionDe(req);
    if (!sesion) return res.redirect('/login');
    req.sesion = sesion;
    next();
  }

  function exigirRol(...roles) {
    return (req, res, next) => {
      if (!req.sesion) return res.status(401).json({ error: 'Sesión no válida o expirada.' });
      if (!roles.includes(req.sesion.rol)) {
        return res.status(403).json({ error: 'No tienes permiso para esta acción.' });
      }
      next();
    };
  }

  return {
    NOMBRE_COOKIE,
    firmarToken,
    verificarToken,
    sesionDe,
    emitirCookie,
    revocar,
    borrarCookie,
    exigirSesion,
    exigirSesionPagina,
    exigirRol,
  };
}

module.exports = { crearAuth, NOMBRE_COOKIE };
