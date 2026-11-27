'use strict';

// Copia las librerías de terceros que usa el navegador a public/vendor/ (sin CDN, por la CSP).
// Uso: npm run vendor  (vuelve a ejecutarlo si actualizas chart.js)

const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const DESTINO = path.join(RAIZ, 'public', 'vendor');
const ORIGEN = path.join(RAIZ, 'node_modules', 'chart.js');

const version = JSON.parse(fs.readFileSync(path.join(ORIGEN, 'package.json'), 'utf8')).version;
fs.mkdirSync(DESTINO, { recursive: true });
fs.copyFileSync(path.join(ORIGEN, 'dist', 'chart.umd.min.js'), path.join(DESTINO, 'chart.umd.min.js'));
fs.copyFileSync(path.join(ORIGEN, 'LICENSE.md'), path.join(DESTINO, 'chart.js.LICENSE.md'));
fs.writeFileSync(
  path.join(DESTINO, 'LEEME.txt'),
  `chart.umd.min.js: Chart.js ${version} (licencia MIT, ver chart.js.LICENSE.md).\n` +
    'Copiado desde node_modules/chart.js con "npm run vendor". No editar a mano.\n'
);
console.log(`[vendor] Chart.js ${version} copiado a public/vendor/`);
