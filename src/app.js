'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { crearAuth } = require('./auth');
const eventosPorDefecto = require('./eventos');
const { esErrorBaseDatos } = require('./resiliencia');
const { crearRutasInteracciones } = require('./routes/interacciones');
const { crearRutasEstadisticas } = require('./routes/estadisticas');
const { crearRutasBitacora } = require('./routes/bitacora');
const { crearRutasUsuarios } = require('./routes/usuarios');
const { crearRutasCuarentena } = require('./routes/cuarentena');
const { crearRutasExportar } = require('./routes/exportar');

const RAIZ = path.join(__dirname, '..');
const DIR_PUBLIC = path.join(RAIZ, 'public');
const DIR_PRIVATE = path.join(RAIZ, 'private');

const MSG_CREDENCIALES = 'Usuario o contraseña incorrectos.';

// La cuenta del docente puede entrar con su usuario (lizandro.reyes) o con su correo institucional:
// el correo equivale al usuario más el dominio de la universidad.
const DOMINIO_CORREO = '@utmetropolitana.edu.mx';
const nombreDeCuenta = (entrada) => {
  const t = entrada.trim();
  return t.toLowerCase().endsWith(DOMINIO_CORREO) ? t.slice(0, -DOMINIO_CORREO.length) : t;
};

/**
 * Crea la aplicación Express.
 * @param {object} opciones
 * @param {object} opciones.config  { jwtSecret, jwtExpira, produccion, bcryptCoste?, limiteLogin? }
 * @param {object} opciones.cuentas { buscarPorNombre(nombre), registrarAcceso(id) }
 * @param {object} [opciones.interacciones] repositorio de interacciones (src/repos/interacciones.js o simulado)
 * @param {import('node:events').EventEmitter} [opciones.eventos] bus de eventos (por defecto src/eventos.js)
 */
function crearApp({ config, cuentas, interacciones, eventos = eventosPorDefecto }) {
  const auth = crearAuth(config);
  const app = express();

  // Hash de relleno: se compara aunque la cuenta no exista para igualar tiempos.
  const hashRelleno = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), config.bcryptCoste || 12);

  app.disable('x-powered-by');
  // Detrás del proxy del hosting (Railway, Heroku, Azure…) la IP real llega en X-Forwarded-For: sin esto, el límite
  // de intentos de login se compartiría entre todos los usuarios. Un solo salto de proxy; solo en producción.
  if (config.produccion) app.set('trust proxy', 1);
  // En desarrollo (http://localhost) no se fuerza HTTPS; en producción, helmet por defecto.
  app.use(
    helmet(
      config.produccion
        ? {}
        : { strictTransportSecurity: false, contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }
    )
  );
  // /api/interacciones admite textos de hasta 5000 caracteres (hasta ~30 kB en JSON con emojis escapados).
  app.use('/api/interacciones', express.json({ limit: '64kb' }));
  app.use(express.json({ limit: '10kb' }));
  app.use(cookieParser());

  // ---------- Estáticos (solo /css y /js) ----------
  app.use('/css', express.static(path.join(DIR_PUBLIC, 'css'), { index: false }));
  app.use('/js', express.static(path.join(DIR_PUBLIC, 'js'), { index: false }));
  // Fase 6: librerías de terceros servidas localmente (Chart.js), sin CDN por la CSP.
  app.use('/vendor', express.static(path.join(DIR_PUBLIC, 'vendor'), { index: false }));

  // ---------- API de autenticación ----------
  const limiteLogin = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.limiteLogin || 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.' }),
  });

  app.post('/api/auth/login', limiteLogin, async (req, res, next) => {
    try {
      const { usuario, password } = req.body || {};
      if (
        typeof usuario !== 'string' ||
        typeof password !== 'string' ||
        usuario.trim().length === 0 ||
        password.length === 0 ||
        usuario.length > 50 ||
        Buffer.byteLength(password, 'utf8') > 72
      ) {
        return res.status(400).json({ error: 'Datos de inicio de sesión no válidos.' });
      }

      const cuenta = await cuentas.buscarPorNombre(nombreDeCuenta(usuario));
      // bcrypt se ejecuta SIEMPRE, exista o no la cuenta.
      const coincide = await bcrypt.compare(password, cuenta ? cuenta.password_hash : hashRelleno);
      const activa = Boolean(cuenta && Number(cuenta.activo) === 1);

      if (!cuenta || !coincide || !activa) {
        return res.status(401).json({ error: MSG_CREDENCIALES });
      }

      try {
        await cuentas.registrarAcceso(cuenta.id_cuenta);
      } catch (e) {
        console.error('[login] No se pudo registrar el último acceso:', e.message);
      }

      auth.emitirCookie(res, cuenta);
      return res.json({ usuario: cuenta.nombre_usuario, rol: cuenta.rol });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    auth.revocar(auth.sesionDe(req));
    auth.borrarCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', auth.exigirSesion, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ id: req.sesion.id, usuario: req.sesion.usuario, rol: req.sesion.rol });
  });

  // ---------- Fase 4: interacciones y estadísticas ----------
  if (interacciones) {
    app.use('/api', crearRutasInteracciones({ repo: interacciones, auth, eventos }));
    app.use('/api', crearRutasBitacora({ repo: interacciones, auth, eventos }));
    app.use('/api', crearRutasUsuarios({ repo: interacciones, auth }));
    app.use('/api', crearRutasCuarentena({ repo: interacciones, auth }));
    app.use('/api', crearRutasExportar({ repo: interacciones, auth }));
    app.use('/api/estadisticas', crearRutasEstadisticas({ repo: interacciones, auth }));
  }

  // Cualquier otra ruta /api -> 404 JSON
  app.use('/api', (req, res) => res.status(404).json({ error: 'Recurso no encontrado.' }));

  // ---------- Páginas ----------
  app.get('/', (req, res) => res.redirect(auth.sesionDe(req) ? '/dashboard' : '/login'));

  app.get('/login', (req, res) => {
    if (auth.sesionDe(req)) return res.redirect('/dashboard');
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PUBLIC, 'login.html'));
  });

  app.get('/dashboard', auth.exigirSesionPagina, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PRIVATE, 'dashboard.html'));
  });

  // Bitácora de cambios (todos los roles ven; solo admin puede deshacer, y el servidor lo exige).
  app.get('/bitacora', auth.exigirSesionPagina, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PRIVATE, 'bitacora.html'));
  });

  // Lista de interacciones (todos los roles ven; solo admin ve los botones de eliminar, y el servidor lo exige).
  app.get('/interacciones', auth.exigirSesionPagina, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PRIVATE, 'interacciones.html'));
  });

  // Ficha de usuario (?id=U000001) y cuarentena del ETL: solo lectura, cualquier rol.
  app.get('/usuarios', auth.exigirSesionPagina, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PRIVATE, 'usuarios.html'));
  });

  app.get('/cuarentena', auth.exigirSesionPagina, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(DIR_PRIVATE, 'cuarentena.html'));
  });

  // ---------- 404 y errores ----------
  app.use((req, res) => res.status(404).type('text/plain').send('No encontrado'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    // Base de datos caída o inalcanzable -> 503 genérico; el detalle solo va al log (código, sin datos).
    if (esErrorBaseDatos(err)) {
      console.error(`[db] ${req.method} ${req.path} -> 503 (${err.code || 'error de base de datos'})`);
      res.set('Retry-After', '5');
      const mensaje503 = 'Servicio no disponible temporalmente. Inténtalo de nuevo en unos momentos.';
      if (req.path.startsWith('/api')) return res.status(503).json({ error: mensaje503 });
      return res.status(503).type('text/plain').send(mensaje503);
    }

    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error('[error]', err);
    let mensaje = 'Solicitud no válida.';
    if (status === 500) mensaje = 'Error interno del servidor.';
    else if (err.type === 'entity.parse.failed') mensaje = 'JSON mal formado.';
    else if (status === 413) mensaje = 'El cuerpo de la petición es demasiado grande.';
    if (req.path.startsWith('/api')) return res.status(status).json({ error: mensaje });
    res.status(status).type('text/plain').send(mensaje);
  });

  app.locals.auth = auth;
  return app;
}

module.exports = { crearApp };
