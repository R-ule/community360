'use strict';

// Repositorio de interacciones en memoria con la misma interfaz que src/repos/interacciones.js.
// No se conecta a ninguna base de datos.

const clonar = (x) => structuredClone(x);
const { planDeshacer, datosDeSnapshot } = require('../../src/bitacora_logica');
const aIso = (fecha) => fecha.toISOString().replace(/\.\d{3}Z$/, 'Z');

function crearRepoSimulado({ usuarios = [], etiquetas = [], interacciones = [], cuarentena = [] } = {}) {
  const tablaUsuarios = new Map(usuarios.map((u) => [u.id_usuario, clonar(u)]));
  const catalogo = etiquetas.map((nombre, i) => ({ id_etiqueta: i + 1, nombre }));
  const tabla = new Map(interacciones.map((x) => [x.id_interaccion, clonar(x)]));
  const tablaCuarentena = cuarentena.map((c, i) => ({ id_cuarentena: i + 1, fecha_registro: '2026-11-25T04:46:19Z', ...clonar(c) }));
  let siguienteEtiqueta = catalogo.length + 1;
  const bitacora = []; // entradas de bitacora_cambios
  let siguienteCambio = 1;

  function mapearCuarentena(c, conPayload = false) {
    let payload = null;
    try { payload = JSON.parse(c.payload_original); } catch { payload = null; }
    const salida = {
      id_cuarentena: c.id_cuarentena,
      id_interaccion: c.id_interaccion,
      id_usuario_reportado: c.id_usuario_reportado,
      motivo_rechazo: c.motivo_rechazo,
      fecha_registro: c.fecha_registro,
      canal: payload ? payload.canal ?? null : null,
      tema: payload ? payload.tema ?? null : null,
      fecha_original: payload ? payload.timestamp ?? null : null,
      usuario_existe: tablaUsuarios.has(c.id_usuario_reportado),
      ya_existe_interaccion: tabla.has(c.id_interaccion),
    };
    salida.recuperable = salida.usuario_existe && !salida.ya_existe_interaccion;
    if (conPayload) { salida.payload_original = c.payload_original; salida.payload = payload; }
    return salida;
  }

  function registrar(actor, operacion, id, antes, despues, deshace = null) {
    const e = {
      id_cambio: siguienteCambio++,
      fecha: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      id_cuenta: actor.id ?? null,
      usuario: actor.usuario,
      operacion,
      id_interaccion: id,
      antes: antes ? clonar(antes) : null,
      despues: despues ? clonar(despues) : null,
      deshace,
      deshecho_por: null,
    };
    bitacora.push(e);
    return e.id_cambio;
  }

  function guardarEtiquetas(nombres) {
    for (const n of nombres) {
      if (!catalogo.some((e) => e.nombre === n)) catalogo.push({ id_etiqueta: siguienteEtiqueta++, nombre: n });
    }
    return [...nombres].sort();
  }

  function aFila(id, d) {
    return {
      id_interaccion: id,
      id_usuario: d.id_usuario,
      timestamp: aIso(d.timestamp),
      canal: d.canal,
      tipo: d.tipo,
      texto: d.texto,
      tema: d.tema,
      sentimiento: d.sentimiento,
      idioma: d.idioma,
      pais: d.pais,
      estado: d.estado,
      ciudad: d.ciudad,
      dispositivo: d.dispositivo,
      longitud_texto: d.longitud_texto,
      reacciones_recibidas: d.reacciones_recibidas,
      etiquetas: guardarEtiquetas(d.etiquetas),
    };
  }

  const contar = (valores) => {
    const m = new Map();
    for (const v of valores) m.set(v, (m.get(v) || 0) + 1);
    return [...m].map(([categoria, total]) => ({ categoria, total }));
  };

  // Filtros comunes (mismas reglas que el SQL real)
  const enCanal = (canal) => [...tabla.values()].filter((x) => !canal || x.canal === canal);
  const conUbicacion = (canal) =>
    [...tablaUsuarios.values()].filter(
      (u) =>
        u.consentimiento_datos === 'si' && u.pais && u.estado &&
        (!canal || [...tabla.values()].some((x) => x.id_usuario === u.id_usuario && x.canal === canal))
    );

  return {
    tabla, // expuesto solo para que las pruebas inspeccionen el estado
    bitacora, // idem

    async listar(filtros, { pagina, limite }) {
      let filas = [...tabla.values()].filter((x) => {
        for (const c of ['tema', 'canal', 'tipo', 'id_usuario']) {
          if (filtros[c] !== undefined && x[c] !== filtros[c]) return false;
        }
        const t = Date.parse(x.timestamp);
        if (filtros.desde && t < filtros.desde.fecha.getTime()) return false;
        if (filtros.hasta) {
          const h = filtros.hasta.fecha.getTime();
          if (filtros.hasta.inclusivo ? t > h : t >= h) return false;
        }
        if (filtros.sentimiento_min !== undefined && x.sentimiento < filtros.sentimiento_min) return false;
        if (filtros.sentimiento_max !== undefined && x.sentimiento > filtros.sentimiento_max) return false;
        return true;
      });
      filas.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id_interaccion.localeCompare(a.id_interaccion));
      const total = filas.length;
      filas = filas.slice((pagina - 1) * limite, pagina * limite);
      return { total, datos: clonar(filas) };
    },

    async obtener(id) {
      return tabla.has(id) ? clonar(tabla.get(id)) : null;
    },

    async listarEtiquetas() {
      return clonar([...catalogo].sort((a, b) => a.nombre.localeCompare(b.nombre)));
    },

    async buscarUsuarios(texto, limite = 20) {
      const q = String(texto).toLowerCase();
      return [...tablaUsuarios.values()]
        .filter((u) => u.id_usuario.toLowerCase().includes(q) || String(u.alias || '').toLowerCase().includes(q))
        .sort((a, b) => String(a.alias).localeCompare(String(b.alias)))
        .slice(0, limite)
        .map((u) => ({ id_usuario: u.id_usuario, alias: u.alias, estatus: u.estatus, plataforma_principal: u.plataforma_principal }));
    },

    async perfilUsuario(id, umbral) {
      const u = tablaUsuarios.get(id);
      if (!u) return null;
      const { latitud, longitud, ...publico } = clonar(u); // como la consulta real: nunca coordenadas
      const propias = [...tabla.values()].filter((x) => x.id_usuario === id);
      const prom = (xs) => (xs.length ? Math.round((xs.reduce((a, x) => a + x.sentimiento, 0) / xs.length) * 1000) / 1000 : null);
      const positivas = propias.filter((x) => x.sentimiento >= umbral.positivo).length;
      const negativas = propias.filter((x) => x.sentimiento <= umbral.negativo).length;
      const ultima = propias.map((x) => x.timestamp).sort().pop() || null;
      const canales = new Map();
      const meses = new Map();
      for (const x of propias) {
        (canales.get(x.canal) || canales.set(x.canal, []).get(x.canal)).push(x);
        const m = x.timestamp.slice(0, 7);
        (meses.get(m) || meses.set(m, []).get(m)).push(x);
      }
      return {
        usuario: publico,
        resumen: {
          total_interacciones: propias.length,
          sentimiento_promedio: prom(propias),
          positivas,
          neutras: propias.length - positivas - negativas,
          negativas,
          ultima_interaccion: ultima,
        },
        por_canal: [...canales].map(([canal, xs]) => ({ canal, total: xs.length, sentimiento_promedio: prom(xs) })).sort((a, b) => b.total - a.total),
        tendencia: [...meses].map(([mes, xs]) => ({ mes, total: xs.length, sentimiento_promedio: prom(xs) })).sort((a, b) => a.mes.localeCompare(b.mes)).slice(-6),
      };
    },

    async resumenCuarentena() {
      const mot = new Map();
      for (const c of tablaCuarentena) mot.set(c.motivo_rechazo, (mot.get(c.motivo_rechazo) || 0) + 1);
      return {
        total: tablaCuarentena.length,
        usuarios_distintos: new Set(tablaCuarentena.map((c) => c.id_usuario_reportado)).size,
        recuperables: tablaCuarentena.filter((c) => tablaUsuarios.has(c.id_usuario_reportado) && !tabla.has(c.id_interaccion)).length,
        motivos: [...mot].map(([motivo, total]) => ({ motivo, total })).sort((a, b) => b.total - a.total),
      };
    },

    async listarCuarentena(filtros, { pagina, limite }) {
      const filas = tablaCuarentena
        .filter((c) => (filtros.motivo === undefined || c.motivo_rechazo === filtros.motivo)
          && (filtros.id_usuario === undefined || c.id_usuario_reportado === filtros.id_usuario))
        .sort((a, b) => a.id_interaccion.localeCompare(b.id_interaccion));
      return { total: filas.length, datos: filas.slice((pagina - 1) * limite, pagina * limite).map((c) => mapearCuarentena(c)) };
    },

    async obtenerCuarentena(id) {
      const c = tablaCuarentena.find((x) => x.id_interaccion === id);
      return c ? mapearCuarentena(c, true) : null;
    },

    async obtenerUsuario(id) {
      const u = tablaUsuarios.get(id);
      return u ? { id_usuario: u.id_usuario, consentimiento_datos: u.consentimiento_datos } : null;
    },

    async crear(datos, actor) {
      // Simula latencia entre leer el máximo e insertar, como en la base real
      const maximo = Math.max(0, ...[...tabla.keys()].map((k) => Number(k.slice(1))));
      await new Promise((r) => setImmediate(r));
      let n = maximo + 1;
      while (tabla.has(`I${String(n).padStart(7, '0')}`)) n++; // equivalente al reintento por ER_DUP_ENTRY
      const id = `I${String(n).padStart(7, '0')}`;
      const fila = aFila(id, datos);
      tabla.set(id, fila);
      if (actor) registrar(actor, 'creada', id, null, fila);
      return clonar(fila);
    },

    async reemplazar(id, datos, actor) {
      if (!tabla.has(id)) return null;
      const anterior = clonar(tabla.get(id));
      const fila = aFila(id, datos);
      tabla.set(id, fila);
      if (actor) registrar(actor, 'modificada', id, anterior, fila);
      return { anterior, actual: clonar(fila) };
    },

    async eliminar(id, actor) {
      if (!tabla.has(id)) return null;
      const anterior = clonar(tabla.get(id));
      tabla.delete(id);
      if (actor) registrar(actor, 'eliminada', id, anterior, null);
      return anterior;
    },

    // ---------------- Bitácora ----------------
    async listarBitacora(filtros, { pagina, limite }) {
      let filas = bitacora.filter(
        (e) => (!filtros.operacion || e.operacion === filtros.operacion) && (!filtros.id_interaccion || e.id_interaccion === filtros.id_interaccion)
      );
      filas = [...filas].sort((a, b) => b.id_cambio - a.id_cambio);
      const total = filas.length;
      return { total, datos: clonar(filas.slice((pagina - 1) * limite, pagina * limite)) };
    },

    async obtenerCambio(idCambio) {
      const e = bitacora.find((x) => x.id_cambio === idCambio);
      return e ? clonar(e) : null;
    },

    async deshacer(idCambio, actor) {
      const entrada = bitacora.find((x) => x.id_cambio === idCambio) || null;
      const actual = entrada && tabla.has(entrada.id_interaccion) ? clonar(tabla.get(entrada.id_interaccion)) : null;
      const plan = planDeshacer(entrada ? clonar(entrada) : null, actual);
      if (plan.error) return plan;
      const id = entrada.id_interaccion;
      let resultado = null;
      if (plan.accion === 'restaurar' || plan.accion === 'reemplazar') {
        const d = datosDeSnapshot(plan.datos);
        resultado = aFila(id, d);
        tabla.set(id, resultado);
      } else {
        tabla.delete(id);
      }
      const idNuevo = registrar(actor, plan.operacion, id, actual, resultado, idCambio);
      entrada.deshecho_por = idNuevo;
      return { ok: true, operacion: plan.operacion, interaccion: resultado ? clonar(resultado) : null, anterior: actual, id_cambio_nuevo: idNuevo };
    },

    // ---- Estadísticas: todas aceptan `canal` opcional (mismas reglas que el SQL del repositorio real) ----
    async canales() {
      return [...new Set([...tabla.values()].map((x) => x.canal))].sort();
    },

    async resumen(canal) {
      const filas = enCanal(canal);
      return {
        total_interacciones: filas.length,
        usuarios_distintos: new Set(filas.map((x) => x.id_usuario)).size,
        sentimiento_promedio: filas.length ? filas.reduce((s, x) => s + x.sentimiento, 0) / filas.length : null,
        total_reacciones: filas.reduce((s, x) => s + x.reacciones_recibidas, 0),
      };
    },

    async conteoPor(campo, canal) {
      return contar(enCanal(canal).map((x) => x[campo]));
    },

    async porSentimiento({ negativo, positivo }, canal) {
      const r = { negativo: 0, neutro: 0, positivo: 0 };
      for (const x of enCanal(canal)) {
        if (x.sentimiento <= negativo) r.negativo++;
        else if (x.sentimiento >= positivo) r.positivo++;
        else r.neutro++;
      }
      return r;
    },

    async porEtiqueta(canal) {
      const filas = enCanal(canal);
      return catalogo.map((e) => ({ categoria: e.nombre, total: filas.filter((x) => x.etiquetas.includes(e.nombre)).length }));
    },

    async porPais(canal) {
      return contar(enCanal(canal).map((x) => x.pais).filter((p) => p !== null));
    },

    async porDia(canal) {
      return contar(enCanal(canal).map((x) => x.timestamp.slice(0, 10)))
        .map(({ categoria, total }) => ({ fecha: categoria, total }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha));
    },

    async mapaCalor(canal) {
      const m = new Map();
      for (const x of enCanal(canal)) {
        const f = new Date(x.timestamp);
        const clave = `${(f.getUTCDay() + 6) % 7}-${f.getUTCHours()}`;
        m.set(clave, (m.get(clave) || 0) + 1);
      }
      return [...m].map(([k, total]) => {
        const [dia, hora] = k.split('-').map(Number);
        return { dia, hora, total };
      });
    },

    async metricasPorCanal(desde) {
      const m = new Map();
      for (const x of tabla.values()) {
        const f = m.get(x.canal) || { canal: x.canal, total: 0, suma: 0, ultimas_24h: 0 };
        f.total++;
        f.suma += x.sentimiento;
        if (Date.parse(x.timestamp) >= Math.floor(desde.getTime() / 1000) * 1000) f.ultimas_24h++;
        m.set(x.canal, f);
      }
      return [...m.values()].map((f) => ({
        canal: f.canal, total: f.total, sentimiento_promedio: f.suma / f.total, ultimas_24h: f.ultimas_24h,
      }));
    },

    // ---- Fase 6 · "Para decidir" ----
    async usuariosEnRiesgo(limite, { medio, doble }, canal) {
      const ultima = new Map();
      for (const x of enCanal(canal)) {
        const t = Date.parse(x.timestamp);
        if (!ultima.has(x.id_usuario) || t > ultima.get(x.id_usuario)) ultima.set(x.id_usuario, t);
      }
      const [lim, med, dob] = [limite, medio, doble].map((d) => Math.floor(d.getTime() / 1000) * 1000);
      const ts = [...ultima.values()];
      return {
        total_usuarios: tablaUsuarios.size,
        nunca_activos: [...tablaUsuarios.keys()].filter((id) => !ultima.has(id)).length,
        con_actividad: ultima.size,
        en_riesgo: ts.filter((t) => t < lim).length,
        tramos: [
          ts.filter((t) => t < lim && t > med).length,
          ts.filter((t) => t <= med && t > dob).length,
          ts.filter((t) => t <= dob).length,
        ],
      };
    },

    async temasCriticos({ umbral, minimo }, canal) {
      const m = new Map();
      for (const x of enCanal(canal)) {
        const f = m.get(x.tema) || { tema: x.tema, total: 0, negativas: 0 };
        f.total++;
        if (x.sentimiento < umbral) f.negativas++;
        m.set(x.tema, f);
      }
      return [...m.values()].filter((f) => f.total >= minimo);
    },

    async porEstado(canal) {
      const m = new Map();
      for (const u of conUbicacion(canal)) {
        const k = `${u.pais}|${u.estado}`;
        m.set(k, (m.get(k) || 0) + 1);
      }
      return [...m].map(([k, total]) => {
        const [pais, estado] = k.split('|');
        return { pais, estado, total };
      });
    },

    async porPaisUsuarios(canal) {
      const m = new Map();
      for (const u of conUbicacion(canal)) m.set(u.pais, (m.get(u.pais) || 0) + 1);
      return [...m].map(([pais, total]) => ({ pais, total }));
    },
  };
}

module.exports = { crearRepoSimulado };
