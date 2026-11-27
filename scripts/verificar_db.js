'use strict';

/**
 * Verifica la conexión a TiDB con la MISMA configuración que usa la app (src/db.js) y muestra el
 * número de filas por tabla y las cuentas (sin hashes). No imprime credenciales ni el host.
 * Uso: node scripts/verificar_db.js
 */
const pool = require('../src/db');

const TABLAS = ['usuarios', 'interacciones', 'etiquetas', 'interaccion_etiquetas', 'cuarentena_interacciones', 'bitacora_etl', 'cuentas'];

(async () => {
  const t0 = Date.now();
  const [[v]] = await pool.query('SELECT VERSION() AS version, @@session.time_zone AS zona');
  console.log(`Conexión correcta en ${Date.now() - t0} ms · TiDB ${v.version} · zona de sesión ${v.zona}`);
  for (const t of TABLAS) {
    try {
      const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${t}\``);
      console.log(`  ${t.padEnd(26)} ${r.n}`);
    } catch (e) {
      console.log(`  ${t.padEnd(26)} ERROR (${e.code || 'desconocido'})`);
    }
  }
  const [cuentas] = await pool.query('SELECT nombre_usuario, rol, activo, ultimo_acceso FROM cuentas ORDER BY id_cuenta');
  console.table(cuentas);
})()
  .catch((e) => {
    console.error(`FALLO la conexión (${e.code || e.message})`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
