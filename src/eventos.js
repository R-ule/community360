'use strict';

/**
 * Bus de eventos de la aplicación (gancho para la Fase 5: WebSockets).
 *
 * Evento 'interaccion' con { operacion, interaccion, anterior? }:
 *   - operacion 'creada'     -> interaccion = recurso creado
 *   - operacion 'modificada' -> interaccion = recurso nuevo, anterior = recurso antes del cambio
 *   - operacion 'eliminada'  -> interaccion = recurso tal como estaba antes de borrarse
 * Se emite solo después de confirmar (COMMIT) la transacción.
 */
const { EventEmitter } = require('node:events');

const eventos = new EventEmitter();
eventos.setMaxListeners(50);

module.exports = eventos;
