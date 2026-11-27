// Community360 · paneles de detalle de las tarjetas "Para decidir".
// Cada tarjeta es un <button aria-expanded aria-controls>. Solo un panel abierto a la vez.
// Se cierra con clic fuera, con Esc (el foco vuelve a la tarjeta) o al abrir otra tarjeta.
// Sin handlers en línea (CSP): todo con addEventListener. El contenido lo llena historico.js.

import { menosMovimiento } from './util.js';

const TRANSICION_MS = 180; // escala + fade, con origen en la tarjeta
const salidas = new WeakMap(); // temporizador de cierre en curso por panel

/** Muestra el panel con una transición corta (escala + fade). */
function mostrarPanel(panel) {
  clearTimeout(salidas.get(panel));
  panel.classList.remove('panel-saliendo');
  panel.hidden = false;
  if (menosMovimiento()) return;
  panel.classList.add('panel-inicial');
  requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.remove('panel-inicial')));
}

/** Oculta el panel con la transición inversa y al final le pone `hidden`. */
function ocultarPanel(panel) {
  if (menosMovimiento()) {
    panel.hidden = true;
    return;
  }
  panel.classList.add('panel-saliendo');
  salidas.set(panel, setTimeout(() => {
    panel.hidden = true;
    panel.classList.remove('panel-saliendo');
  }, TRANSICION_MS));
}

export function iniciarDetalles() {
  const botones = [...document.querySelectorAll('.tarjeta-boton[aria-controls]')];
  let abierto = null;

  const panelDe = (boton) => document.getElementById(boton.getAttribute('aria-controls'));
  const contenedorDe = (boton) => boton.closest('.decision');

  function cerrar(devolverFoco) {
    if (!abierto) return;
    const boton = abierto;
    abierto = null;
    boton.setAttribute('aria-expanded', 'false');
    ocultarPanel(panelDe(boton));
    contenedorDe(boton).classList.remove('abierta');
    if (devolverFoco) boton.focus();
  }

  function abrir(boton) {
    cerrar(false);
    boton.setAttribute('aria-expanded', 'true');
    mostrarPanel(panelDe(boton));
    contenedorDe(boton).classList.add('abierta');
    abierto = boton;
  }

  for (const boton of botones) {
    boton.addEventListener('click', () => {
      if (abierto === boton) cerrar(false);
      else abrir(boton);
    });
  }

  // Clic (o toque) fuera de la tarjeta abierta y de su panel
  document.addEventListener('click', (ev) => {
    if (abierto && !contenedorDe(abierto).contains(ev.target)) cerrar(false);
  });

  // Esc cierra y devuelve el foco a la tarjeta
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && abierto) {
      ev.preventDefault();
      cerrar(true);
    }
  });

  iniciarPestanas();
}

/**
 * Pestañas «Países» / «Estados» del panel de evento (patrón ARIA tabs):
 * clic o Enter/Espacio para elegir; flechas izquierda/derecha, Inicio y Fin para moverse.
 */
function iniciarPestanas() {
  for (const lista of document.querySelectorAll('[role="tablist"]')) {
    const pestanas = [...lista.querySelectorAll('[role="tab"]')];
    const elegir = (p, enfocar) => {
      for (const q of pestanas) {
        const activa = q === p;
        q.setAttribute('aria-selected', activa ? 'true' : 'false');
        q.tabIndex = activa ? 0 : -1;
        document.getElementById(q.getAttribute('aria-controls')).hidden = !activa;
      }
      if (enfocar) p.focus();
    };
    for (const p of pestanas) p.addEventListener('click', () => elegir(p, false));
    lista.addEventListener('keydown', (ev) => {
      const i = pestanas.indexOf(document.activeElement);
      if (i < 0) return;
      const destino = {
        ArrowRight: pestanas[(i + 1) % pestanas.length],
        ArrowLeft: pestanas[(i - 1 + pestanas.length) % pestanas.length],
        Home: pestanas[0],
        End: pestanas[pestanas.length - 1],
      }[ev.key];
      if (destino) {
        ev.preventDefault();
        elegir(destino, true);
      }
    });
  }
}
