// Community360 · dashboard (Fase 6). Punto de entrada: sesión, filtro por canal, banda "Ahora" (WebSocket)
// y bandas históricas (REST). Solo lectura: no hay formularios; los cambios se hacen desde Postman.
// El filtro de canal es un control de vista (no modifica datos).

import { $, obtenerJson, marcarSalida, animarEntrada } from './util.js';
import { iniciarFiltro } from './filtro.js';
import { iniciarEnVivo } from './tiempo_real.js';
import { iniciarHistorico } from './historico.js';
import { iniciarDetalles } from './detalle.js';

async function cargarSesion() {
  try {
    const yo = await obtenerJson('/api/auth/me');
    $('usuario-actual').textContent = yo.usuario;
    $('rol-actual').textContent = yo.rol; // en mayúsculas por CSS: ADMIN / ANALISTA
  } catch {
    $('usuario-actual').textContent = 'Sesión no disponible';
  }
}

$('btn-salir').addEventListener('click', async (ev) => {
  const boton = ev.currentTarget;
  boton.disabled = true;
  marcarSalida();
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/login');
  }
});

async function iniciar() {
  // Entrada escalonada de las tarjetas (fade + 8 px, ~60 ms entre cada una); nada con prefers-reduced-motion
  animarEntrada(document.querySelectorAll('.rejilla > *, .tarjeta-ancha'));
  cargarSesion();
  iniciarDetalles();
  // El WebSocket arranca ya; los historiales esperan a validar ?canal= contra el catálogo
  let historico = null;
  iniciarEnVivo({ alCambiar: () => historico && historico.programarRecarga() });
  await iniciarFiltro();
  historico = iniciarHistorico();
}

iniciar();
