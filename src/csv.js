'use strict';

/**
 * CSV para Excel: UTF-8 con BOM, saltos CRLF, comillas dobles escapadas.
 * Protección contra «inyección de fórmulas»: un texto que empiece por = + - @ (o tabulador / retorno) se antecede con
 * una comilla simple para que Excel lo trate como texto y no lo ejecute. Los números no se tocan (el -0.35 es un número).
 */

const BOM = '﻿';
const PELIGROSO = /^[=+\-@\t\r]/;

function celda(valor, { texto = true } = {}) {
  if (valor === null || valor === undefined) return '';
  let s = String(valor);
  if (texto && PELIGROSO.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * @param {{ titulo: string, clave?: string, numerico?: boolean, valor?: (fila: object) => unknown }[]} columnas
 * @param {object[]} filas
 */
function aCsv(columnas, filas) {
  const lineas = [columnas.map((c) => celda(c.titulo, { texto: false })).join(',')];
  for (const fila of filas) {
    lineas.push(columnas.map((c) => celda(c.valor ? c.valor(fila) : fila[c.clave], { texto: !c.numerico })).join(','));
  }
  return `${BOM}${lineas.join('\r\n')}\r\n`;
}

module.exports = { aCsv, celda, BOM };
