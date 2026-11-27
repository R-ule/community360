'use strict';

/**
 * Acceso a datos de interacciones, etiquetas y estadísticas (mysql2/promise sobre TiDB).
 * Todas las consultas usan marcadores '?'. Las fechas se manejan en UTC:
 * db.js fija time_zone = '+00:00' en cada conexión.
 *
 * Interfaz (la misma que implementa el repositorio simulado de las pruebas):
 *   listar(filtros, { pagina, limite })      -> { datos, total }
 *   obtener(id)                              -> interaccion | null
 *   listarEtiquetas()                        -> [{ id_etiqueta, nombre }]
 *   obtenerUsuario(id_usuario)               -> { id_usuario, consentimiento_datos } | null
 *   crear(datos)                             -> interaccion
 *   reemplazar(id, datos)                    -> { anterior, actual } | null
 *   eliminar(id)                             -> interaccion eliminada | null
 *   resumen() / conteoPor(campo) / porSentimiento(umbral) / porEtiqueta() / porPais() / porDia() / mapaCalor()
 */

const { esErrorReintentable, esErrorBaseDatos } = require('../resiliencia');
const { planDeshacer, datosDeSnapshot } = require('../bitacora_logica');

const INTENTOS_ID = 5;

const COLUMNAS = [
  'i.id_interaccion',
  'i.id_usuario',
  'i.`timestamp`',
  'i.canal',
  'i.tipo',
  'i.texto',
  'i.tema',
  'i.sentimiento',
  'i.idioma',
  'i.pais',
  'i.estado',
  'i.ciudad',
  'i.dispositivo',
  'i.longitud_texto',
  'i.reacciones_recibidas',
].join(', ');

/** WHERE con condiciones fijas opcionales y el filtro por canal (parametrizado). */
function donde(canal, columna = 'canal', condiciones = []) {
  const c = [...condiciones];
  const params = [];
  if (canal) {
    c.push(`${columna} = ?`); // `columna` es siempre un literal del código, nunca entrada del usuario
    params.push(canal);
  }
  return { where: c.length ? `WHERE ${c.join(' AND ')}` : '', params };
}

// Usuario con al menos 1 interacción en el canal (para por-estado / por país con ?canal=)
const EXISTE_EN_CANAL =
  ' AND EXISTS (SELECT 1 FROM interacciones i WHERE i.id_usuario = usuarios.id_usuario AND i.canal = ?)';

// Únicas columnas por las que se permite agrupar (lista blanca, nunca entrada del usuario).
const CAMPOS_CONTEO = Object.freeze({ tema: 'tema', canal: 'canal', tipo: 'tipo' });

/** Date -> 'YYYY-MM-DD HH:MM:SS' en UTC */
function aSqlUtc(fecha) {
  return fecha.toISOString().slice(0, 19).replace('T', ' ');
}

function aIsoUtc(valor) {
  if (valor instanceof Date) return valor.toISOString().replace(/\.\d{3}Z$/, 'Z');
  // por si el driver devuelve texto 'YYYY-MM-DD HH:MM:SS' (UTC)
  return `${String(valor).replace(' ', 'T')}Z`;
}

/** DATE de MySQL -> 'YYYY-MM-DD' (con timezone 'Z' el driver entrega medianoche UTC). */
function aFecha(valor) {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return valor.toISOString().slice(0, 10);
  return String(valor).slice(0, 10);
}

const redondear3 = (x) => (x === null || x === undefined ? null : Math.round(Number(x) * 1000) / 1000);

const COLUMNAS_USUARIO =
  'id_usuario, alias, fecha_ingreso, pais, estado, ciudad, zona_horaria, rango_edad, especie_fursona, interes_principal, ' +
  'plataforma_principal, es_artista, mensajes_30d, reacciones_30d, eventos_asistidos, comisiones_compradas, ' +
  'sentimiento_promedio, ultima_actividad, estatus, consentimiento_datos';

/** Ficha pública del usuario: nunca incluye latitud ni longitud. */
function mapearUsuario(f) {
  return {
    id_usuario: f.id_usuario,
    alias: f.alias,
    fecha_ingreso: aFecha(f.fecha_ingreso),
    pais: f.pais,
    estado: f.estado,
    ciudad: f.ciudad,
    zona_horaria: f.zona_horaria,
    rango_edad: f.rango_edad,
    especie_fursona: f.especie_fursona,
    interes_principal: f.interes_principal,
    plataforma_principal: f.plataforma_principal,
    es_artista: Boolean(Number(f.es_artista)),
    mensajes_30d: Number(f.mensajes_30d),
    reacciones_30d: Number(f.reacciones_30d),
    eventos_asistidos: Number(f.eventos_asistidos),
    comisiones_compradas: Number(f.comisiones_compradas),
    sentimiento_promedio: redondear3(f.sentimiento_promedio),
    ultima_actividad: aFecha(f.ultima_actividad),
    estatus: f.estatus,
    consentimiento_datos: f.consentimiento_datos,
  };
}

/** Fila de cuarentena -> objeto; del JSON original saca solo lo que la lista necesita (canal, tema, fecha). */
function mapearCuarentena(f, conPayload = false) {
  let payload = null;
  try {
    const p = JSON.parse(f.payload_original);
    if (p && typeof p === 'object' && !Array.isArray(p)) payload = p;
  } catch {
    payload = null;
  }
  const salida = {
    id_cuarentena: Number(f.id_cuarentena),
    id_interaccion: f.id_interaccion,
    id_usuario_reportado: f.id_usuario_reportado,
    motivo_rechazo: f.motivo_rechazo,
    fecha_registro: aIsoUtc(f.fecha_registro),
    canal: payload && typeof payload.canal === 'string' ? payload.canal : null,
    tema: payload && typeof payload.tema === 'string' ? payload.tema : null,
    fecha_original: payload && typeof payload.timestamp === 'string' ? payload.timestamp : null,
    usuario_existe: Boolean(Number(f.usuario_existe)),
    ya_existe_interaccion: Boolean(Number(f.ya_existe_interaccion)),
  };
  salida.recuperable = salida.usuario_existe && !salida.ya_existe_interaccion;
  if (conPayload) {
    salida.payload_original = f.payload_original;
    salida.payload = payload;
  }
  return salida;
}

const COLUMNAS_CUARENTENA =
  'c.id_cuarentena, c.id_interaccion, c.id_usuario_reportado, c.motivo_rechazo, c.payload_original, c.fecha_registro, ' +
  'EXISTS (SELECT 1 FROM usuarios u WHERE u.id_usuario = c.id_usuario_reportado) AS usuario_existe, ' +
  'EXISTS (SELECT 1 FROM interacciones x WHERE x.id_interaccion = c.id_interaccion) AS ya_existe_interaccion';

function mapear(fila, etiquetas = []) {
  return {
    id_interaccion: fila.id_interaccion,
    id_usuario: fila.id_usuario,
    timestamp: aIsoUtc(fila.timestamp),
    canal: fila.canal,
    tipo: fila.tipo,
    texto: fila.texto,
    tema: fila.tema,
    sentimiento: Number(fila.sentimiento),
    idioma: fila.idioma,
    pais: fila.pais,
    estado: fila.estado,
    ciudad: fila.ciudad,
    dispositivo: fila.dispositivo,
    longitud_texto: Number(fila.longitud_texto),
    reacciones_recibidas: Number(fila.reacciones_recibidas),
    etiquetas,
  };
}

const marcadores = (n) => Array(n).fill('?').join(', ');

async function etiquetasDe(ejecutor, ids) {
  const mapa = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return mapa;
  const [filas] = await ejecutor.query(
    `SELECT ie.id_interaccion, e.nombre
       FROM interaccion_etiquetas ie
       JOIN etiquetas e ON e.id_etiqueta = ie.id_etiqueta
      WHERE ie.id_interaccion IN (${marcadores(ids.length)})
      ORDER BY e.nombre`,
    ids
  );
  for (const f of filas) mapa.get(f.id_interaccion).push(f.nombre);
  return mapa;
}

async function obtenerCon(ejecutor, id, bloquear = false) {
  const [filas] = await ejecutor.execute(
    `SELECT ${COLUMNAS} FROM interacciones i WHERE i.id_interaccion = ?${bloquear ? ' FOR UPDATE' : ''}`,
    [id]
  );
  if (filas.length === 0) return null;
  const etiquetas = await etiquetasDe(ejecutor, [id]);
  return mapear(filas[0], etiquetas.get(id));
}

async function guardarEtiquetas(conn, idInteraccion, nombres) {
  if (nombres.length === 0) return;
  // Crea las que no existan en el catálogo (UNIQUE en nombre)
  await conn.query(`INSERT IGNORE INTO etiquetas (nombre) VALUES ${nombres.map(() => '(?)').join(', ')}`, nombres);
  const [filas] = await conn.query(
    `SELECT id_etiqueta FROM etiquetas WHERE nombre IN (${marcadores(nombres.length)})`,
    nombres
  );
  const valores = filas.flatMap((f) => [idInteraccion, f.id_etiqueta]);
  await conn.query(
    `INSERT INTO interaccion_etiquetas (id_interaccion, id_etiqueta) VALUES ${filas.map(() => '(?, ?)').join(', ')}`,
    valores
  );
}

function parametrosFila(d) {
  return [
    d.id_usuario,
    aSqlUtc(d.timestamp),
    d.canal,
    d.tipo,
    d.texto,
    d.tema,
    d.sentimiento,
    d.idioma,
    d.pais,
    d.estado,
    d.ciudad,
    d.dispositivo,
    d.longitud_texto,
    d.reacciones_recibidas,
  ];
}

function esConflictoReintentable(err) {
  // ER_DUP_ENTRY (id ya tomado por otra petición), deadlock o conflicto de escritura de TiDB (9007)
  return err && (err.code === 'ER_DUP_ENTRY' || err.code === 'ER_LOCK_DEADLOCK' || err.errno === 9007);
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Escribe una entrada en bitacora_cambios DENTRO de la transacción de la escritura (si falla, no se escribe nada). */
async function registrarCambio(conn, actor, operacion, idInteraccion, antes, despues, deshace = null) {
  const [r] = await conn.execute(
    `INSERT INTO bitacora_cambios (id_cuenta, usuario, operacion, id_interaccion, antes, despues, deshace)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      actor.id ?? null,
      String(actor.usuario || 'desconocido').slice(0, 50),
      operacion,
      idInteraccion,
      antes ? JSON.stringify(antes) : null,
      despues ? JSON.stringify(despues) : null,
      deshace,
    ]
  );
  return Number(r.insertId);
}

const entero = (v) => (v === null || v === undefined ? null : Number(v));

function mapearEntrada(f) {
  return {
    id_cambio: Number(f.id_cambio),
    fecha: aIsoUtc(f.fecha),
    id_cuenta: entero(f.id_cuenta),
    usuario: f.usuario,
    operacion: f.operacion,
    id_interaccion: f.id_interaccion,
    antes: f.antes ? JSON.parse(f.antes) : null,
    despues: f.despues ? JSON.parse(f.despues) : null,
    deshace: entero(f.deshace),
    deshecho_por: entero(f.deshecho_por),
  };
}

const COLUMNAS_BITACORA =
  'id_cambio, fecha, id_cuenta, usuario, operacion, id_interaccion, antes, despues, deshace, deshecho_por';

function crearRepoInteracciones(pool) {
  /**
   * Obtiene una conexión e inicia la transacción. Si la conexión estaba muerta (TiDB la cerró por
   * inactividad), START TRANSACTION falla sin haber escrito nada: se descarta y se prueba UNA vez
   * con otra. Los fallos posteriores (a mitad de la transacción) no se reintentan para no duplicar
   * escrituras; se hace ROLLBACK y el error sube (-> 503).
   */
  async function abrirTransaccion() {
    for (let intento = 1; ; intento++) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        return conn;
      } catch (err) {
        conn.destroy();
        if (esErrorReintentable(err) && intento < 2) continue;
        throw err;
      }
    }
  }

  async function enTransaccion(fn) {
    const conn = await abrirTransaccion();
    let rota = false;
    try {
      const resultado = await fn(conn);
      await conn.commit();
      return resultado;
    } catch (err) {
      rota = esErrorBaseDatos(err) && (err.fatal === true || esErrorReintentable(err));
      if (!rota) {
        try {
          await conn.rollback();
        } catch {
          rota = true;
        }
      }
      throw err;
    } finally {
      // Una conexión rota no vuelve al pool (TiDB deshace la transacción al cerrarse la sesión).
      if (rota) conn.destroy();
      else conn.release();
    }
  }

  return {
    async listar(filtros, { pagina, limite }) {
      const cond = [];
      const params = [];
      for (const campo of ['tema', 'canal', 'tipo', 'id_usuario']) {
        if (filtros[campo] !== undefined) {
          cond.push(`i.${campo} = ?`);
          params.push(filtros[campo]);
        }
      }
      if (filtros.desde) {
        cond.push('i.`timestamp` >= ?');
        params.push(aSqlUtc(filtros.desde.fecha));
      }
      if (filtros.hasta) {
        cond.push(`i.\`timestamp\` ${filtros.hasta.inclusivo ? '<=' : '<'} ?`);
        params.push(aSqlUtc(filtros.hasta.fecha));
      }
      if (filtros.sentimiento_min !== undefined) {
        cond.push('i.sentimiento >= ?');
        params.push(filtros.sentimiento_min);
      }
      if (filtros.sentimiento_max !== undefined) {
        cond.push('i.sentimiento <= ?');
        params.push(filtros.sentimiento_max);
      }
      const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';

      const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM interacciones i ${where}`, params);
      const [filas] = await pool.query(
        `SELECT ${COLUMNAS} FROM interacciones i ${where}
          ORDER BY i.\`timestamp\` DESC, i.id_interaccion DESC
          LIMIT ? OFFSET ?`,
        [...params, limite, (pagina - 1) * limite]
      );
      const ids = filas.map((f) => f.id_interaccion);
      const etiquetas = await etiquetasDe(pool, ids);
      return { total: Number(total), datos: filas.map((f) => mapear(f, etiquetas.get(f.id_interaccion))) };
    },

    obtener(id) {
      return obtenerCon(pool, id);
    },

    async listarEtiquetas() {
      const [filas] = await pool.query('SELECT id_etiqueta, nombre FROM etiquetas ORDER BY nombre');
      return filas.map((f) => ({ id_etiqueta: Number(f.id_etiqueta), nombre: f.nombre }));
    },

    async obtenerUsuario(idUsuario) {
      const [filas] = await pool.execute(
        'SELECT id_usuario, consentimiento_datos FROM usuarios WHERE id_usuario = ?',
        [idUsuario]
      );
      return filas[0] || null;
    },

    /** Busca por ID o alias (coincidencia parcial, sin distinguir mayúsculas). Máximo 20. */
    async buscarUsuarios(texto, limite = 20) {
      const patron = `%${String(texto).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const [filas] = await pool.query(
        `SELECT id_usuario, alias, estatus, plataforma_principal
           FROM usuarios
          WHERE id_usuario LIKE ? OR alias LIKE ?
          ORDER BY alias, id_usuario
          LIMIT ?`,
        [patron, patron, limite]
      );
      return filas.map((f) => ({
        id_usuario: f.id_usuario,
        alias: f.alias,
        estatus: f.estatus,
        plataforma_principal: f.plataforma_principal,
      }));
    },

    /**
     * Ficha del usuario: datos del padrón + lo que se calcula con sus interacciones.
     * @param {string} id
     * @param {{positivo:number, negativo:number}} umbral
     * @returns {Promise<null | {usuario, resumen, por_canal, tendencia}>}
     */
    async perfilUsuario(id, umbral) {
      const [us] = await pool.execute(`SELECT ${COLUMNAS_USUARIO} FROM usuarios WHERE id_usuario = ?`, [id]);
      if (us.length === 0) return null;
      const [[r]] = await pool.query(
        `SELECT COUNT(*) AS total, AVG(sentimiento) AS promedio, MAX(\`timestamp\`) AS ultima,
                COALESCE(SUM(CASE WHEN sentimiento >= ? THEN 1 ELSE 0 END), 0) AS positivas,
                COALESCE(SUM(CASE WHEN sentimiento <= ? THEN 1 ELSE 0 END), 0) AS negativas
           FROM interacciones WHERE id_usuario = ?`,
        [umbral.positivo, umbral.negativo, id]
      );
      const [canales] = await pool.query(
        `SELECT canal, COUNT(*) AS total, AVG(sentimiento) AS promedio
           FROM interacciones WHERE id_usuario = ? GROUP BY canal ORDER BY total DESC, canal`,
        [id]
      );
      const [meses] = await pool.query(
        `SELECT DATE_FORMAT(\`timestamp\`, '%Y-%m') AS mes, COUNT(*) AS total, AVG(sentimiento) AS promedio
           FROM interacciones WHERE id_usuario = ?
          GROUP BY DATE_FORMAT(\`timestamp\`, '%Y-%m')
          ORDER BY DATE_FORMAT(\`timestamp\`, '%Y-%m') DESC LIMIT 6`,
        [id]
      );
      const total = Number(r.total);
      const positivas = Number(r.positivas);
      const negativas = Number(r.negativas);
      return {
        usuario: mapearUsuario(us[0]),
        resumen: {
          total_interacciones: total,
          sentimiento_promedio: total ? redondear3(r.promedio) : null,
          positivas,
          neutras: total - positivas - negativas,
          negativas,
          ultima_interaccion: r.ultima ? aIsoUtc(r.ultima) : null,
        },
        por_canal: canales.map((c) => ({ canal: c.canal, total: Number(c.total), sentimiento_promedio: redondear3(c.promedio) })),
        tendencia: meses
          .map((m) => ({ mes: m.mes, total: Number(m.total), sentimiento_promedio: redondear3(m.promedio) }))
          .reverse(),
      };
    },

    /** Resumen de la cuarentena: totales, usuarios distintos, recuperables y conteo por motivo. */
    async resumenCuarentena() {
      const [[t]] = await pool.query(
        'SELECT COUNT(*) AS total, COUNT(DISTINCT id_usuario_reportado) AS usuarios FROM cuarentena_interacciones'
      );
      // Recuperable: su usuario ya existe en el padrón y esa interacción todavía no está en «interacciones»
      const [[rec]] = await pool.query(
        `SELECT COUNT(*) AS recuperables FROM cuarentena_interacciones c
          WHERE EXISTS (SELECT 1 FROM usuarios u WHERE u.id_usuario = c.id_usuario_reportado)
            AND NOT EXISTS (SELECT 1 FROM interacciones x WHERE x.id_interaccion = c.id_interaccion)`
      );
      const [motivos] = await pool.query(
        `SELECT motivo_rechazo AS motivo, COUNT(*) AS total
           FROM cuarentena_interacciones GROUP BY motivo_rechazo ORDER BY total DESC, motivo_rechazo`
      );
      return {
        total: Number(t.total),
        usuarios_distintos: Number(t.usuarios),
        recuperables: Number(rec.recuperables),
        motivos: motivos.map((m) => ({ motivo: m.motivo, total: Number(m.total) })),
      };
    },

    async listarCuarentena(filtros, { pagina, limite }) {
      const cond = [];
      const params = [];
      if (filtros.motivo !== undefined) {
        cond.push('c.motivo_rechazo = ?');
        params.push(filtros.motivo);
      }
      if (filtros.id_usuario !== undefined) {
        cond.push('c.id_usuario_reportado = ?');
        params.push(filtros.id_usuario);
      }
      const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
      const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM cuarentena_interacciones c ${where}`, params);
      const [filas] = await pool.query(
        `SELECT ${COLUMNAS_CUARENTENA} FROM cuarentena_interacciones c ${where}
          ORDER BY c.id_interaccion LIMIT ? OFFSET ?`,
        [...params, limite, (pagina - 1) * limite]
      );
      return { total: Number(total), datos: filas.map((f) => mapearCuarentena(f)) };
    },

    async obtenerCuarentena(idInteraccion) {
      const [filas] = await pool.execute(
        `SELECT ${COLUMNAS_CUARENTENA} FROM cuarentena_interacciones c WHERE c.id_interaccion = ?`,
        [idInteraccion]
      );
      return filas.length ? mapearCuarentena(filas[0], true) : null;
    },

    /**
     * Genera id 'I' + consecutivo con 7 dígitos (como el ETL). Si dos peticiones calculan el mismo
     * id a la vez, la PRIMARY KEY rechaza la segunda (ER_DUP_ENTRY) y se reintenta con un id nuevo.
     */
    async crear(datos, actor) {
      for (let intento = 1; ; intento++) {
        try {
          return await enTransaccion(async (conn) => {
            const [[{ maximo }]] = await conn.query(
              `SELECT COALESCE(MAX(CAST(SUBSTRING(id_interaccion, 2) AS UNSIGNED)), 0) AS maximo
                 FROM interacciones
                WHERE id_interaccion REGEXP '^I[0-9]+$'`
            );
            const id = `I${String(Number(maximo) + 1).padStart(7, '0')}`;
            await conn.execute(
              `INSERT INTO interacciones
                 (id_interaccion, id_usuario, \`timestamp\`, canal, tipo, texto, tema, sentimiento, idioma,
                  pais, estado, ciudad, dispositivo, longitud_texto, reacciones_recibidas)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [id, ...parametrosFila(datos)]
            );
            await guardarEtiquetas(conn, id, datos.etiquetas);
            const creada = await obtenerCon(conn, id);
            if (actor) await registrarCambio(conn, actor, 'creada', id, null, creada);
            return creada;
          });
        } catch (err) {
          if (esConflictoReintentable(err) && intento < INTENTOS_ID) {
            await esperar(10 + Math.floor(Math.random() * 40) * intento);
            continue;
          }
          if (esConflictoReintentable(err)) {
            const e = new Error('No se pudo asignar un id único tras varios intentos.');
            e.code = 'CONFLICTO';
            throw e;
          }
          throw err;
        }
      }
    },

    reemplazar(id, datos, actor) {
      return enTransaccion(async (conn) => {
        const anterior = await obtenerCon(conn, id, true);
        if (!anterior) return null;
        await conn.execute(
          `UPDATE interacciones
              SET id_usuario = ?, \`timestamp\` = ?, canal = ?, tipo = ?, texto = ?, tema = ?, sentimiento = ?,
                  idioma = ?, pais = ?, estado = ?, ciudad = ?, dispositivo = ?, longitud_texto = ?,
                  reacciones_recibidas = ?
            WHERE id_interaccion = ?`,
          [...parametrosFila(datos), id]
        );
        await conn.execute('DELETE FROM interaccion_etiquetas WHERE id_interaccion = ?', [id]);
        await guardarEtiquetas(conn, id, datos.etiquetas);
        const actual = await obtenerCon(conn, id);
        if (actor) await registrarCambio(conn, actor, 'modificada', id, anterior, actual);
        return { anterior, actual };
      });
    },

    eliminar(id, actor) {
      return enTransaccion(async (conn) => {
        const anterior = await obtenerCon(conn, id, true);
        if (!anterior) return null;
        // ON DELETE CASCADE borra interaccion_etiquetas; el DELETE explícito es solo una salvaguarda
        // por si la llave foránea no se estuviera aplicando en el clúster.
        await conn.execute('DELETE FROM interaccion_etiquetas WHERE id_interaccion = ?', [id]);
        await conn.execute('DELETE FROM interacciones WHERE id_interaccion = ?', [id]);
        if (actor) await registrarCambio(conn, actor, 'eliminada', id, anterior, null);
        return anterior;
      });
    },

    // ---------------- Bitácora de cambios ----------------

    async listarBitacora(filtros, { pagina, limite }) {
      const cond = [];
      const params = [];
      if (filtros.operacion) {
        cond.push('operacion = ?');
        params.push(filtros.operacion);
      }
      if (filtros.id_interaccion) {
        cond.push('id_interaccion = ?');
        params.push(filtros.id_interaccion);
      }
      const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
      const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM bitacora_cambios ${where}`, params);
      const [filas] = await pool.query(
        `SELECT ${COLUMNAS_BITACORA} FROM bitacora_cambios ${where}
          ORDER BY fecha DESC, id_cambio DESC
          LIMIT ? OFFSET ?`,
        [...params, limite, (pagina - 1) * limite]
      );
      return { total: Number(total), datos: filas.map(mapearEntrada) };
    },

    async obtenerCambio(idCambio) {
      const [filas] = await pool.execute(`SELECT ${COLUMNAS_BITACORA} FROM bitacora_cambios WHERE id_cambio = ?`, [idCambio]);
      return filas.length ? mapearEntrada(filas[0]) : null;
    },

    /**
     * Deshace una entrada de la bitácora en UNA transacción: revisa que el estado actual lo permita, aplica la
     * operación inversa, registra la nueva entrada y marca la original. Devuelve { error } o el resultado.
     */
    deshacer(idCambio, actor) {
      return enTransaccion(async (conn) => {
        const [filas] = await conn.execute(`SELECT ${COLUMNAS_BITACORA} FROM bitacora_cambios WHERE id_cambio = ? FOR UPDATE`, [idCambio]);
        const entrada = filas.length ? mapearEntrada(filas[0]) : null;
        const actual = entrada ? await obtenerCon(conn, entrada.id_interaccion, true) : null;
        const plan = planDeshacer(entrada, actual);
        if (plan.error) return plan;
        const id = entrada.id_interaccion;
        let resultado = null;
        if (plan.accion === 'restaurar') {
          const d = datosDeSnapshot(plan.datos);
          await conn.execute(
            `INSERT INTO interacciones
               (id_interaccion, id_usuario, \`timestamp\`, canal, tipo, texto, tema, sentimiento, idioma,
                pais, estado, ciudad, dispositivo, longitud_texto, reacciones_recibidas)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ...parametrosFila(d)]
          );
          await guardarEtiquetas(conn, id, d.etiquetas);
          resultado = await obtenerCon(conn, id);
        } else if (plan.accion === 'reemplazar') {
          const d = datosDeSnapshot(plan.datos);
          await conn.execute(
            `UPDATE interacciones
                SET id_usuario = ?, \`timestamp\` = ?, canal = ?, tipo = ?, texto = ?, tema = ?, sentimiento = ?,
                    idioma = ?, pais = ?, estado = ?, ciudad = ?, dispositivo = ?, longitud_texto = ?,
                    reacciones_recibidas = ?
              WHERE id_interaccion = ?`,
            [...parametrosFila(d), id]
          );
          await conn.execute('DELETE FROM interaccion_etiquetas WHERE id_interaccion = ?', [id]);
          await guardarEtiquetas(conn, id, d.etiquetas);
          resultado = await obtenerCon(conn, id);
        } else {
          await conn.execute('DELETE FROM interaccion_etiquetas WHERE id_interaccion = ?', [id]);
          await conn.execute('DELETE FROM interacciones WHERE id_interaccion = ?', [id]);
        }
        const idNuevo = await registrarCambio(conn, actor, plan.operacion, id, actual, resultado, idCambio);
        await conn.execute('UPDATE bitacora_cambios SET deshecho_por = ? WHERE id_cambio = ?', [idNuevo, idCambio]);
        return { ok: true, operacion: plan.operacion, interaccion: resultado, anterior: actual, id_cambio_nuevo: idNuevo };
      });
    },

    // ---------------- Estadísticas ----------------
    // Todas aceptan `canal` opcional (ya validado contra el catálogo en la ruta). Sin canal, la consulta es la de siempre.

    /** Canales existentes (catálogo para validar ?canal=). */
    async canales() {
      const [filas] = await pool.query('SELECT DISTINCT canal FROM interacciones ORDER BY canal');
      return filas.map((f) => f.canal);
    },

    async resumen(canal) {
      const w = donde(canal);
      const [[f]] = await pool.query(
        `SELECT COUNT(*) AS total_interacciones,
                COUNT(DISTINCT id_usuario) AS usuarios_distintos,
                AVG(sentimiento) AS sentimiento_promedio,
                COALESCE(SUM(reacciones_recibidas), 0) AS total_reacciones
           FROM interacciones ${w.where}`,
        w.params
      );
      return {
        total_interacciones: Number(f.total_interacciones),
        usuarios_distintos: Number(f.usuarios_distintos),
        sentimiento_promedio: f.sentimiento_promedio === null ? null : Number(f.sentimiento_promedio),
        total_reacciones: Number(f.total_reacciones),
      };
    },

    async conteoPor(campo, canal) {
      const col = CAMPOS_CONTEO[campo];
      if (!col) throw new Error(`Campo de conteo no permitido: ${campo}`);
      const w = donde(canal);
      const [filas] = await pool.query(
        `SELECT ${col} AS categoria, COUNT(*) AS total FROM interacciones ${w.where} GROUP BY ${col}`,
        w.params
      );
      return filas.map((f) => ({ categoria: f.categoria, total: Number(f.total) }));
    },

    async porSentimiento({ negativo, positivo }, canal) {
      const w = donde(canal);
      const [[f]] = await pool.query(
        `SELECT COALESCE(SUM(CASE WHEN sentimiento <= ? THEN 1 ELSE 0 END), 0) AS negativo,
                COALESCE(SUM(CASE WHEN sentimiento > ? AND sentimiento < ? THEN 1 ELSE 0 END), 0) AS neutro,
                COALESCE(SUM(CASE WHEN sentimiento >= ? THEN 1 ELSE 0 END), 0) AS positivo
           FROM interacciones ${w.where}`,
        [negativo, negativo, positivo, positivo, ...w.params]
      );
      return { negativo: Number(f.negativo), neutro: Number(f.neutro), positivo: Number(f.positivo) };
    },

    async porEtiqueta(canal) {
      // Con canal, solo cuentan las asignaciones de interacciones de ese canal (las etiquetas sin uso siguen con 0)
      const sql = canal
        ? `SELECT e.nombre AS categoria, COUNT(i.id_interaccion) AS total
             FROM etiquetas e
             LEFT JOIN interaccion_etiquetas ie ON ie.id_etiqueta = e.id_etiqueta
             LEFT JOIN interacciones i ON i.id_interaccion = ie.id_interaccion AND i.canal = ?
            GROUP BY e.id_etiqueta, e.nombre`
        : `SELECT e.nombre AS categoria, COUNT(ie.id_interaccion) AS total
             FROM etiquetas e
             LEFT JOIN interaccion_etiquetas ie ON ie.id_etiqueta = e.id_etiqueta
            GROUP BY e.id_etiqueta, e.nombre`;
      const [filas] = await pool.query(sql, canal ? [canal] : []);
      return filas.map((f) => ({ categoria: f.categoria, total: Number(f.total) }));
    },

    async porPais(canal) {
      const w = donde(canal, 'canal', ['pais IS NOT NULL']);
      const [filas] = await pool.query(
        `SELECT pais AS categoria, COUNT(*) AS total FROM interacciones ${w.where} GROUP BY pais`,
        w.params
      );
      return filas.map((f) => ({ categoria: f.categoria, total: Number(f.total) }));
    },

    async porDia(canal) {
      const w = donde(canal);
      const [filas] = await pool.query(
        `SELECT DATE_FORMAT(\`timestamp\`, '%Y-%m-%d') AS fecha, COUNT(*) AS total
           FROM interacciones ${w.where}
          GROUP BY DATE_FORMAT(\`timestamp\`, '%Y-%m-%d')
          ORDER BY fecha`,
        w.params
      );
      return filas.map((f) => ({ fecha: f.fecha, total: Number(f.total) }));
    },

    async mapaCalor(canal) {
      // WEEKDAY(): 0 = lunes ... 6 = domingo. HOUR(): 0..23. En UTC por la sesión.
      const w = donde(canal);
      const [filas] = await pool.query(
        `SELECT WEEKDAY(\`timestamp\`) AS dia, HOUR(\`timestamp\`) AS hora, COUNT(*) AS total
           FROM interacciones ${w.where}
          GROUP BY WEEKDAY(\`timestamp\`), HOUR(\`timestamp\`)`,
        w.params
      );
      return filas.map((f) => ({ dia: Number(f.dia), hora: Number(f.hora), total: Number(f.total) }));
    },

    /** Para el WebSocket: total, sentimiento promedio e interacciones desde `desde` (Date), por canal. */
    async metricasPorCanal(desde) {
      const [filas] = await pool.query(
        `SELECT canal, COUNT(*) AS total, AVG(sentimiento) AS sentimiento_promedio,
                COALESCE(SUM(CASE WHEN \`timestamp\` >= ? THEN 1 ELSE 0 END), 0) AS ultimas_24h
           FROM interacciones
          GROUP BY canal`,
        [aSqlUtc(desde)]
      );
      return filas.map((f) => ({
        canal: f.canal,
        total: Number(f.total),
        sentimiento_promedio: f.sentimiento_promedio === null ? null : Number(f.sentimiento_promedio),
        ultimas_24h: Number(f.ultimas_24h),
      }));
    },

    // ---------------- Fase 6: "Para decidir" (solo agregados) ----------------
    /**
     * Usuarios con >= 1 interacción cuya última interacción es anterior a `limite` (Date, UTC),
     * repartidos en tramos con los cortes `medio` (1.5·N) y `doble` (2·N):
     *   tramo 1: medio < última < limite · tramo 2: doble < última <= medio · tramo 3: última <= doble
     * (la suma de los tramos es en_riesgo).
     * Con `canal`: solo cuentan las interacciones de ese canal (actividad y última interacción EN el canal);
     * `nunca_activos` = usuarios sin ninguna interacción en ese canal.
     */
    async usuariosEnRiesgo(limite, { medio, doble }, canal) {
      const [lim, med, dob] = [limite, medio, doble].map(aSqlUtc);
      const filtroX = canal ? ' AND x.canal = ?' : '';
      const filtroSub = canal ? ' WHERE canal = ?' : '';
      const [[f]] = await pool.query(
        `SELECT (SELECT COUNT(*) FROM usuarios) AS total_usuarios,
                (SELECT COUNT(*) FROM usuarios us
                  WHERE NOT EXISTS (SELECT 1 FROM interacciones x WHERE x.id_usuario = us.id_usuario${filtroX})) AS nunca_activos,
                COUNT(*) AS con_actividad,
                COALESCE(SUM(CASE WHEN u.ultima < ? THEN 1 ELSE 0 END), 0) AS en_riesgo,
                COALESCE(SUM(CASE WHEN u.ultima < ? AND u.ultima > ? THEN 1 ELSE 0 END), 0) AS tramo_1,
                COALESCE(SUM(CASE WHEN u.ultima <= ? AND u.ultima > ? THEN 1 ELSE 0 END), 0) AS tramo_2,
                COALESCE(SUM(CASE WHEN u.ultima <= ? THEN 1 ELSE 0 END), 0) AS tramo_3
           FROM (SELECT id_usuario, MAX(\`timestamp\`) AS ultima FROM interacciones${filtroSub} GROUP BY id_usuario) u`,
        // El orden de los parámetros sigue el orden de los ? en el texto
        canal ? [canal, lim, lim, med, med, dob, dob, canal] : [lim, lim, med, med, dob, dob]
      );
      return {
        total_usuarios: Number(f.total_usuarios),
        nunca_activos: Number(f.nunca_activos),
        con_actividad: Number(f.con_actividad),
        en_riesgo: Number(f.en_riesgo),
        tramos: [Number(f.tramo_1), Number(f.tramo_2), Number(f.tramo_3)],
      };
    },

    /** Por tema: total y negativas (sentimiento < umbral), solo temas con >= minimo interacciones. */
    async temasCriticos({ umbral, minimo }, canal) {
      const w = donde(canal);
      const [filas] = await pool.query(
        `SELECT tema, COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN sentimiento < ? THEN 1 ELSE 0 END), 0) AS negativas
           FROM interacciones ${w.where}
          GROUP BY tema
         HAVING COUNT(*) >= ?`,
        [umbral, ...w.params, minimo]
      );
      return filas.map((f) => ({ tema: f.tema, total: Number(f.total), negativas: Number(f.negativas) }));
    },

    /**
     * Usuarios por país y estado: SOLO consentimiento 'si' y geografía no nula.
     * Con `canal`: además, solo usuarios con al menos 1 interacción en ese canal.
     */
    async porEstado(canal) {
      const [filas] = await pool.query(
        `SELECT pais, estado, COUNT(*) AS total
           FROM usuarios
          WHERE consentimiento_datos = 'si' AND pais IS NOT NULL AND estado IS NOT NULL${canal ? EXISTE_EN_CANAL : ''}
          GROUP BY pais, estado`,
        canal ? [canal] : []
      );
      return filas.map((f) => ({ pais: f.pais, estado: f.estado, total: Number(f.total) }));
    },

    /** Usuarios por país (mismas reglas que porEstado). */
    async porPaisUsuarios(canal) {
      const [filas] = await pool.query(
        `SELECT pais, COUNT(*) AS total
           FROM usuarios
          WHERE consentimiento_datos = 'si' AND pais IS NOT NULL AND estado IS NOT NULL${canal ? EXISTE_EN_CANAL : ''}
          GROUP BY pais`,
        canal ? [canal] : []
      );
      return filas.map((f) => ({ pais: f.pais, total: Number(f.total) }));
    },
  };
}

module.exports = { crearRepoInteracciones, aSqlUtc };
