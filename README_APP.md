# Community360 · Fase 3 — Servidor con autenticación

Servidor Node.js (Express) con inicio de sesión contra la tabla `cuentas` en TiDB Cloud.
El ETL de Python (Fases 1 y 2) sigue en [README.md](README.md) y no se modifica.

## Estructura

```
package.json             scripts: start, seed, test
.env.example             variables necesarias (sin valores reales)
sql/schema_auth.sql      tabla cuentas
src/config.js            carga .env y valida JWT_SECRET (>= 32 caracteres)
src/db.js                pool mysql2 con TLS 1.2+ hacia TiDB Cloud
src/cuentas.js           consultas parametrizadas (buscarPorNombre, registrarAcceso)
src/auth.js              JWT HS256 en cookie c360_token, revocación en logout, middlewares
src/app.js               rutas, helmet, límite de intentos
src/index.js             arranque del servidor
scripts/crear_cuentas.js crea la tabla y las cuentas admin / analista / inactivo
public/                  login.html + /css + /js (lo único estático)
private/dashboard.html   solo se entrega con sesión (no es carpeta estática)
test/auth.test.js        pruebas con base simulada en memoria
```

## Requisitos

- Node.js 20 o superior (`node -v`).
- La base de TiDB Cloud de las fases anteriores y su `.env` con `TIDB_HOST`, `TIDB_PORT`, `TIDB_USER`, `TIDB_PASSWORD` y `TIDB_DATABASE`.

## Paso a paso

### 1. Instalar dependencias

```bash
npm install
```

### 2. Completar `.env`

Al final de `.env` ya están añadidas las variables nuevas, vacías. Rellénalas:

| Variable | Qué poner |
|---|---|
| `PORT` | `3000` (o el puerto que prefieras) |
| `NODE_ENV` | `development` en local; `production` solo detrás de HTTPS |
| `JWT_SECRET` | Cadena aleatoria de **al menos 32 caracteres** (ver abajo) |
| `JWT_EXPIRA` | Duración de la sesión, p. ej. `2h` |
| `SEED_ADMIN_PASSWORD` | Contraseña de la cuenta `admin` (mín. 8 caracteres) |
| `SEED_ANALISTA_PASSWORD` | Contraseña de la cuenta `analista` (mín. 8 caracteres) |
| `SEED_DOCENTE_PASSWORD` | Contraseña de la cuenta del docente `lizandro.reyes` (mín. 8 caracteres) |
| `TIDB_CA_PATH` | Opcional: ruta al certificado CA de TiDB si tu sistema no lo reconoce |
| `WS_ORIGENES` | Opcional: orígenes extra permitidos para el WebSocket (Fase 5) |

> **Contraseñas con `$` o `#`**: escríbelas en `.env` entre **comillas simples**, por ejemplo `SEED_DOCENTE_PASSWORD='<tu-contraseña>'`.
> - `$` se guarda literal: dotenv no expande `$VAR` ni `${VAR}`, y el seed no pasa el valor por ninguna shell. Lo verifican las pruebas.
> - `#` sin comillas inicia un comentario y corta la contraseña: `abc#def` se leería como `abc`.
> - Si exportas la variable en la terminal en lugar de usar `.env`, usa también comillas simples: en PowerShell, `$env:SEED_DOCENTE_PASSWORD = '<tu-contraseña>'`; en bash, `export SEED_DOCENTE_PASSWORD='<tu-contraseña>'`. Con comillas dobles, la shell sí interpretaría el `$`.
> - Si la contraseña contiene una comilla simple `'`, enciérrala entre comillas dobles en `.env`.

Generar `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

> Si `JWT_SECRET` falta o es corto, el servidor se detiene con un mensaje claro.

### 3. Ejecutar las pruebas (no necesitan la base de datos)

```bash
npm test
```

Deben aparecer **174 pruebas aprobadas, 0 fallidas** (12 de la Fase 3 + 22 de la Fase 4 + 14 de resiliencia de la base de datos + 16 del WebSocket de la Fase 5 + 8 de la cuenta del docente + 25 del dashboard final de la Fase 6 + 17 del filtro por canal y el tema claro + 21 del rediseño visual + 8 de la página Interacciones + 16 de la bitácora + 15 de ficha de usuario, CSV y cuarentena).

La prueba de login del docente (`test/docente.test.js`) toma la contraseña de `SEED_DOCENTE_PASSWORD`: primero del entorno del proceso y, si no está, de esa variable en `.env`, que lee sin imprimirla. Si no está definida en ninguno de los dos, usa una contraseña aleatoria con `$`, `#` y puntos. La salida indica cuál usó (`contraseña del docente tomada de: …`) y nunca muestra el valor.

### 4. Crear la tabla y las cuentas

```bash
npm run seed
```

Crea `cuentas` si no existe y hace *upsert* de:

| Usuario | Rol | Activa | Contraseña |
|---|---|---|---|
| `admin` | admin | sí | `SEED_ADMIN_PASSWORD` |
| `analista` | analista | sí | `SEED_ANALISTA_PASSWORD` |
| `lizandro.reyes` (docente) | admin | sí | `SEED_DOCENTE_PASSWORD` |
| `inactivo` | analista | no | aleatoria (nadie la conoce) |

Las cuentas están definidas en `scripts/cuentas_seed.js`, sin ninguna contraseña escrita: todas salen de variables de entorno. El seed valida **todas** las contraseñas antes de conectarse a la base. Si alguna falta, es corta o supera 72 bytes, se detiene y nombra la variable, nunca su valor.

Las contraseñas se guardan con bcrypt (coste 12). El script solo imprime los nombres de las cuentas.
Puedes volver a ejecutarlo para cambiar contraseñas: con `INSERT … ON DUPLICATE KEY UPDATE`, las cuentas que ya existen reciben el nuevo hash, rol y estado, y las nuevas (como `lizandro.reyes` la primera vez) se crean.

El campo usuario del login admite puntos (`lizandro.reyes`): solo se exige texto no vacío de hasta 50 caracteres.

Comprobación en TiDB (SQL Editor):

```sql
SELECT id_cuenta, nombre_usuario, rol, activo, fecha_creacion, ultimo_acceso FROM cuentas;
```

> Nota: TiDB aplica el `CHECK (rol IN ('admin','analista'))` solo si `tidb_enable_check_constraint` está activo (v7.2+); si no, lo acepta pero lo ignora. El script siempre inserta roles válidos.

### 5. Arrancar el servidor

```bash
npm start
```

Abre <http://localhost:3000>. Te llevará a `/login`.

### 6. Probar en el navegador

1. Entra con `admin` y su contraseña → llegas a `/dashboard` y ves usuario y rol arriba.
2. Pulsa **Cerrar sesión** → vuelves a `/login`; si pegas `/dashboard` en la barra, te redirige a `/login`.
3. Prueba una contraseña incorrecta, un usuario que no existe y la cuenta `inactivo`: los tres muestran el mismo mensaje *“Usuario o contraseña incorrectos.”*.
4. Tras 10 intentos en 15 minutos desde la misma IP aparece *“Demasiados intentos…”* (HTTP 429). Reinicia el servidor para reiniciar el contador.

### 7. Probar la API con curl (opcional)

```bash
# Login (guarda la cookie en cookies.txt)
curl -i -c cookies.txt -H "Content-Type: application/json" \
     -d '{"usuario":"analista","password":"TU_CONTRASEÑA"}' http://localhost:3000/api/auth/login

# Datos de la sesión
curl -i -b cookies.txt http://localhost:3000/api/auth/me

# Logout
curl -i -b cookies.txt -X POST http://localhost:3000/api/auth/logout

# Sin sesión -> 401
curl -i http://localhost:3000/api/auth/me
```

> En PowerShell usa `curl.exe` en lugar de `curl`. Borra `cookies.txt` al terminar.

## Rutas

| Método | Ruta | Acceso | Respuesta |
|---|---|---|---|
| POST | `/api/auth/login` | pública (máx. 10 intentos / 15 min por IP) | 200 + cookie · 400 · 401 · 429 |
| POST | `/api/auth/logout` | pública | 200, revoca el token y borra la cookie |
| GET | `/api/auth/me` | con sesión | `{ id, usuario, rol }` o 401 |
| GET | `/` | — | redirige a `/dashboard` o `/login` |
| GET | `/login` | — | página de login (con sesión → `/dashboard`) |
| GET | `/dashboard` | con sesión | panel (`Cache-Control: no-store`) o redirige a `/login` |
| GET | `/css/*`, `/js/*` | pública | estáticos |
| * | `/api/*` desconocida | — | 404 JSON |

## Medidas de seguridad

- Contraseñas con bcrypt coste 12; bcrypt se ejecuta siempre (hash de relleno si la cuenta no existe) para no revelar qué usuarios existen por tiempo de respuesta.
- Mismo 401 para usuario inexistente, contraseña incorrecta o cuenta inactiva.
- JWT HS256 con `jti` aleatorio y caducidad `JWT_EXPIRA`, en cookie `c360_token` `HttpOnly`, `SameSite=Strict` y `Secure` en producción.
- Logout real: el `jti` queda revocado (lista en memoria hasta que el token caduca).
- Consultas SQL solo parametrizadas (`execute` con `?`).
- Conexión a TiDB con TLS ≥ 1.2 y verificación de certificado.
- Helmet (CSP sin scripts inline), cuerpo JSON limitado a 10 kB, límite de intentos de login.
- `private/` no es carpeta estática; `.env`, `src/`, `package.json` no se sirven.

## Capturas de evidencia sugeridas

1. `npm test` con el resumen **174 pass / 0 fail**.
2. `npm run seed` mostrando solo los nombres de las tres cuentas.
3. TiDB SQL Editor: `SELECT ... FROM cuentas;` (hashes `$2b$12$…`, sin contraseñas en claro; puedes omitir la columna `password_hash`).
4. Pantalla de login (tema claro suave; también en vista móvil).
5. Error de credenciales con contraseña incorrecta.
6. El mismo error con la cuenta `inactivo`.
7. Dashboard con usuario y rol en la barra superior (admin y analista).
8. DevTools → Application → Cookies: `c360_token` con **HttpOnly** y **SameSite Strict**.
9. DevTools → Network: respuesta de `/api/auth/me` (200) y cabeceras de seguridad (CSP, X-Content-Type-Options…).
10. Tras cerrar sesión, `/dashboard` redirige a `/login`.
11. Bloqueo 429 “Demasiados intentos…”.
12. `ultimo_acceso` actualizado en la tabla tras iniciar sesión.
13. `http://localhost:3000/private/dashboard.html` y `/.env` devolviendo 404.

---

# Fase 4 · API REST de interacciones y estadísticas

## Archivos nuevos

```
src/eventos.js               EventEmitter compartido (gancho para la Fase 5)
src/validacion.js            reglas de validación de cuerpo, id y filtros
src/repos/interacciones.js   acceso a datos (mysql2, consultas con ?, transacciones)
src/routes/interacciones.js  /api/interacciones y /api/etiquetas
src/routes/estadisticas.js   /api/estadisticas/*
test/interacciones.test.js   pruebas con repositorio simulado (test/apoyo/repo_simulado.js)
postman/community360.postman_collection.json
```

## Permisos

| Operación | Sin sesión | analista | admin |
|---|---|---|---|
| GET `/api/interacciones`, `/api/interacciones/:id`, `/api/etiquetas`, `/api/estadisticas/*` | 401 | ✅ | ✅ |
| POST / PUT / DELETE `/api/interacciones` | 401 | 403 | ✅ |

## Endpoints

### Consulta

`GET /api/interacciones?pagina=1&limite=20&tema=&canal=&tipo=&id_usuario=&desde=&hasta=&sentimiento_min=&sentimiento_max=`

- Respuesta: `{ datos: [...], pagina, limite, total }`. `total` es el número de filas que cumplen los filtros (antes de paginar).
- Orden: `timestamp` descendente; en empate, `id_interaccion` descendente.
- `limite` entre 1 y 100 (por defecto 20); `pagina` ≥ 1. Fuera de rango → 400.
- `tema`, `canal`, `tipo`, `id_usuario`: igualdad exacta. Los parámetros vacíos se ignoran.
- `desde` / `hasta`: `YYYY-MM-DD` (día en UTC; `hasta` incluye todo ese día) o ISO 8601 con zona (`2026-10-12T08:00:00Z`).
- `sentimiento_min` / `sentimiento_max`: números en [-1, 1], ambos inclusivos.
- Cada interacción incluye `etiquetas` como arreglo de nombres ordenado.

`GET /api/interacciones/:id` → 200, 400 (formato de id inválido) o 404.

`GET /api/etiquetas` → `{ datos: [{ id_etiqueta, nombre }] }`.

### Administración (rol admin)

`POST /api/interacciones` → **201** con el recurso y cabecera `Location: /api/interacciones/{id}`.

| Campo | Regla |
|---|---|
| `id_usuario` | obligatorio, texto ≤ 20, debe existir en `usuarios` (si no → 422) |
| `canal`, `tipo`, `dispositivo` | obligatorios, texto no vacío ≤ 30 |
| `tema` | obligatorio, texto no vacío ≤ 60 |
| `idioma` | obligatorio, texto no vacío ≤ 10 |
| `sentimiento` | obligatorio, número en [-1, 1]; se redondea a 3 decimales (DECIMAL(4,3)) |
| `texto` | opcional, ≤ 5000 caracteres; vacío → NULL |
| `reacciones_recibidas` | opcional, entero ≥ 0 (por defecto 0) |
| `timestamp` | opcional, ISO 8601 **con zona** (Z o ±HH:MM), se guarda en UTC; por defecto, ahora. Debe caer en el rango de TIMESTAMP (1970–2038) |
| `etiquetas` | opcional, arreglo de hasta 20 nombres (≤ 50 c/u); se normalizan a minúsculas, sin espacios extremos ni duplicados; las nuevas se crean en el catálogo |
| `pais` ≤ 60, `estado` ≤ 60, `ciudad` ≤ 80 | opcionales; vacío → NULL |

- Los calcula el servidor: `id_interaccion` (`I` + consecutivo de 7 dígitos, como el ETL) y `longitud_texto` (caracteres de `texto`, 0 si es NULL). Si se envían, se ignoran.
- Cualquier otro campo → 400.
- **Privacidad**: si el usuario tiene `consentimiento_datos = 'no'`, `pais`, `estado` y `ciudad` se guardan como NULL aunque vengan en la petición (POST y PUT).

`PUT /api/interacciones/:id` → 200. Reemplazo completo con las mismas reglas (lo opcional que se omita vuelve a su valor por defecto). 404 si no existe.

`DELETE /api/interacciones/:id` → 204. 404 si no existe. Las filas de `interaccion_etiquetas` se eliminan en la misma transacción.

### Códigos de error

Cuerpo: `{ "error": "mensaje", "detalles": [{ "campo", "mensaje" }] }` (`detalles` solo cuando aplica).

| Código | Cuándo |
|---|---|
| 400 | JSON mal formado, cuerpo que no es objeto, campo obligatorio ausente, tipo incorrecto, campo desconocido, id con formato raro, parámetros de consulta inválidos |
| 401 | sin sesión o sesión inválida |
| 403 | rol insuficiente (analista escribiendo) |
| 404 | la interacción no existe |
| 409 | conflicto por concurrencia (no se pudo asignar un id tras 5 intentos; conflicto de escritura de TiDB) |
| 422 | usuario inexistente o valor fuera de regla (rango, longitud, vacío, fecha imposible o sin zona) |
| 500 | error interno (el detalle solo va al log del servidor) |
| 503 | la base de datos no está disponible (conexión caída, tiempo agotado, error del servidor SQL); cabecera `Retry-After: 5` |

### Transacciones y concurrencia

- POST, PUT y DELETE se ejecutan en una transacción (`interacciones` + `etiquetas` + `interaccion_etiquetas`) con `ROLLBACK` ante cualquier error.
- Generación de id: se calcula `MAX(número) + 1` y se inserta. Si otra petición tomó el mismo id al mismo tiempo, la PRIMARY KEY rechaza el INSERT (`ER_DUP_ENTRY`), se deshace la transacción y se reintenta con un id nuevo (hasta 5 veces; después, 409). No depende de bloqueos de rango (TiDB no tiene *gap locks*).
- Todas las fechas se tratan en UTC: `db.js` fija `time_zone = '+00:00'` en cada conexión.

### Conexiones caídas (TiDB Cloud cierra las inactivas)

- **Pool** (`src/db.js`): 5 conexiones como máximo, de las que como mucho 2 quedan libres; las libres se cierran tras 60 s sin uso (`maxIdle` < `connectionLimit` activa esa limpieza en mysql2), keep-alive TCP desde los 10 s y 10 s de tiempo de conexión.
- **Reintento único** (`src/resiliencia.js`): `query`, `execute` y `getConnection` del pool se repiten una vez con otra conexión si fallan con `ECONNRESET`, `PROTOCOL_CONNECTION_LOST` o `ETIMEDOUT`. En las transacciones solo se reintenta el `START TRANSACTION` (aún no se escribió nada); si la conexión cae a mitad, no se repite, para no duplicar escrituras, y la conexión se descarta.
- **Sin caídas del proceso**: cada conexión del pool tiene un oyente de `'error'` permanente. Cualquier error de base de datos llega al manejador de errores, que responde **503** `{ "error": "Servicio no disponible temporalmente. Inténtalo de nuevo en unos momentos." }` con `Retry-After: 5`, sin detalles internos (solo se registra el código en la consola del servidor). Como última red, `src/index.js` registra los errores de base de datos no capturados sin detener el servidor.

### Gancho para la Fase 5 (`src/eventos.js`)

Tras cada escritura confirmada se emite `'interaccion'`:

```js
const eventos = require('./src/eventos');
eventos.on('interaccion', ({ operacion, interaccion, anterior }) => { /* ... */ });
```

| operacion | interaccion | anterior |
|---|---|---|
| `creada` | recurso creado | — |
| `modificada` | recurso nuevo | recurso antes del cambio (para restar su aporte a los agregados) |
| `eliminada` | recurso completo tal como estaba antes de borrarse | — |

## Estadísticas: definición matemática de cada indicador

Notación: *I* es el conjunto de interacciones y *N* = |*I*|. Para cada interacción *i*: sentimiento *sᵢ*, reacciones *rᵢ* y marca de tiempo *tᵢ* en UTC.
Las respuestas de conteo tienen la forma `{ indicador, total, datos: [{ categoria, total, porcentaje }] }`, ordenadas por `total` descendente (desempate alfabético).

| Endpoint | Definición |
|---|---|
| `/resumen` | `total_interacciones` = *N* · `usuarios_distintos` = número de valores distintos de `id_usuario` en *I* · `sentimiento_promedio` = (1/*N*) Σ *sᵢ*, redondeado a 3 decimales (`null` si *N* = 0) · `total_reacciones` = Σ *rᵢ* |
| `/por-tema`, `/por-canal`, `/por-tipo` | *n_c* = número de interacciones con campo = *c* · `porcentaje` = 100 · *n_c* / Σ *n_c* (2 decimales). Σ *n_c* = *N* |
| `/por-sentimiento` | Umbrales (convención VADER): **negativo** *s* ≤ −0.05 · **neutro** −0.05 < *s* < 0.05 · **positivo** *s* ≥ 0.05. Conteo y porcentaje como arriba. Siempre devuelve las 3 categorías en orden negativo → neutro → positivo, más el objeto `umbrales` |
| `/por-etiqueta` | *n_e* = filas de `interaccion_etiquetas` con la etiqueta *e* (incluye etiquetas con 0). `porcentaje` = 100 · *n_e* / Σ *n_e*: proporción sobre **asignaciones**; como una interacción puede tener varias etiquetas, Σ *n_e* puede ser distinto de *N* |
| `/por-pais` | Igual que por tema, pero solo con interacciones cuyo `pais` no es NULL; el porcentaje es sobre ese subconjunto |
| `/por-dia` | *n_d* = número de interacciones con fecha_UTC(*tᵢ*) = *d*, para cada día *d* entre la primera y la última fecha con datos; los días sin interacciones aparecen con 0. Forma `{ zona_horaria, total, datos: [{ fecha, total }] }` |
| `/mapa-calor` | *M*[*d*][*h*] = número de interacciones con díaSemana_UTC(*tᵢ*) = *d* y hora_UTC(*tᵢ*) = *h*, con *d* = 0 (lunes) … 6 (domingo) y *h* = 0 … 23. Devuelve `matriz` 7 × 24, `dias`, `horas`, `maximo` = máx *M* y `total` = Σ *M* = *N* |

## Postman

1. Importa `postman/community360.postman_collection.json`.
2. Crea un entorno con `admin_password` y `analista_password` (tipo *secret*). Las contraseñas no están en el archivo.
3. Si tu servidor no está en `http://localhost:3000`, cambia la variable de colección `base_url`.
4. Con el servidor en marcha (`npm start`), ejecuta la colección en orden con el *Collection Runner*. La carpeta **3. Administración** crea dos interacciones de prueba y las borra al final; las demás carpetas solo leen o provocan errores.

## Capturas de evidencia sugeridas (Fase 4)

14. `npm test` con **48 pass / 0 fail** al cerrar la Fase 4 (64 desde la Fase 5).
15. Postman: Collection Runner con todas las pruebas en verde.
16. Postman: POST 201 con la cabecera `Location` y el id generado.
17. Postman: POST con usuario sin consentimiento → `pais`, `estado` y `ciudad` en `null`.
18. Postman: 401 sin sesión, 403 de analista, 404 y 422 con `detalles`.
19. Postman: `/api/estadisticas/resumen`, `/por-sentimiento` y `/mapa-calor`.
20. TiDB: `SELECT * FROM interaccion_etiquetas WHERE id_interaccion = '<id creado>'` antes y después del DELETE.

---

# Fase 5 · Tiempo real con WebSocket

Regla del proyecto: **los datos solo cambian desde Postman** (API REST de la Fase 4). El dashboard no tiene formularios: solo recibe y muestra.

## Archivos

```
src/ws.js                 servidor WebSocket (librería ws) en /ws, sobre el mismo servidor HTTP
src/index.js              lo monta al arrancar (se añadieron unas líneas; lo anterior no cambia)
public/js/tiempo_real.js  cliente del dashboard: estado de conexión, reconexión, indicadores y feed
private/dashboard.html    panel en tiempo real (sin formularios ni gráficas)
public/css/estilo.css     estilos del panel añadidos al final
test/ws.test.js           16 pruebas con un cliente ws real
```

Las rutas REST, el login y `src/eventos.js` no se modificaron: `src/ws.js` se suscribe al evento `'interaccion'` que ya emiten POST, PUT y DELETE.

## Flujo

```
Postman ──REST──▶ /api/interacciones ──▶ TiDB
                         │ (después del COMMIT)
                         ▼
                 eventos.emit('interaccion')
                         │
                         ▼
   src/ws.js: privacidad → difunde interaccion_* → (debounce 250 ms) recalcula y difunde indicadores
                         │
                         ▼
          navegadores conectados a ws://host/ws (dashboard)
```

## Conexión y seguridad

| Aspecto | Comportamiento |
|---|---|
| Ruta | `ws://localhost:3000/ws` (`wss://` detrás de HTTPS). Otra ruta → 404 |
| Autenticación (en el *upgrade*, antes de abrir el socket) | Lee la cookie `c360_token` y valida el JWT con la **misma instancia** de auth que la API: firma HS256, expiración y lista de `jti` revocados. Luego comprueba en `cuentas` que la cuenta exista, esté **activa** y coincida con el token. Si algo falla: respuesta HTTP **401** y el socket no se abre |
| Roles | `admin` y `analista` pueden escuchar. Nadie puede escribir |
| Origin | Si viene el header `Origin` (los navegadores siempre lo envían), debe ser `http(s)://<host del servidor>` o estar en `WS_ORIGENES` (variable opcional, separada por comas). Si no → **403**. Sin `Origin` (Postman, scripts) se acepta, porque el secuestro de WebSocket entre sitios solo es posible desde un navegador |
| Límites | 3 conexiones por usuario y 100 en total → **429**. `maxPayload` de 1 KB (un mensaje mayor cierra con 1009). Un cliente que acumule más de 1 MB sin leer se desconecta |
| Solo lectura | El cliente solo puede enviar `ping` (texto) o `{"tipo":"ping"}`, a lo que el servidor responde `{"tipo":"pong","ts":…,"datos":null}`. Cualquier otro mensaje (texto o binario) → cierre **1008** «Socket de solo lectura.» |
| Heartbeat | Cada 30 s el servidor manda un ping de protocolo; la conexión que no respondió al ping anterior se termina |
| Expiración del token | El socket se cierra con **4001** «Sesión expirada.» justo cuando vence el JWT |
| Logout | Cada 5 s se revisa la lista de revocados; tras un logout el socket se cierra con **4002** «Sesión cerrada.» (como máximo 5 s después) |
| Base de datos caída en el upgrade | **503** sin detalles; el proceso sigue vivo |

## Mensajes (servidor → cliente)

Todos tienen la forma `{ "tipo": string, "ts": ISO-8601 UTC, "datos": object }`.

| tipo | Cuándo | datos |
|---|---|---|
| `indicadores` | Al conectar (snapshot) y después de cada cambio (agrupados) | ver abajo |
| `interaccion_creada` | Tras un POST exitoso | `{ interaccion }` |
| `interaccion_modificada` | Tras un PUT exitoso | `{ interaccion, anterior }` |
| `interaccion_eliminada` | Tras un DELETE exitoso | `{ interaccion }` (la interacción tal como estaba antes de borrarse) |
| `pong` | Respuesta a un `ping` del cliente | `null` |

Ejemplo de `indicadores`:

```json
{
  "tipo": "indicadores",
  "ts": "2026-11-25T18:04:05.120Z",
  "datos": {
    "total_interacciones": 208,
    "sentimiento_promedio": 0.214,
    "por_canal": [{ "categoria": "Telegram", "total": 70 }, { "categoria": "Facebook", "total": 51 }],
    "por_tipo": [{ "categoria": "mensaje", "total": 90 }, { "categoria": "comentario", "total": 56 }],
    "ultimas_24h": 1,
    "ventana_24h": { "desde": "2026-11-24T18:04:05.100Z", "hasta": "2026-11-25T18:04:05.100Z" }
  }
}
```

Definiciones (mismas fórmulas que la Fase 4):
- `total_interacciones` = *N*.
- `sentimiento_promedio` = (1/*N*) Σ *sᵢ*, con 3 decimales.
- `por_canal` y `por_tipo`: conteo por categoría, de mayor a menor.
- `ultimas_24h`: número de interacciones con `timestamp` ≥ ahora − 24 h (UTC). Los datos históricos del ETL son de octubre y noviembre de 2026, así que este valor solo sube con las interacciones nuevas creadas desde Postman.

**Ráfagas (debounce)**: cada evento se difunde al instante, pero los indicadores se recalculan 250 ms después del último evento. Si los eventos no paran, se recalculan al menos cada 2 s. Así, 10 POST seguidos producen 10 mensajes `interaccion_creada` y uno o dos `indicadores`.

**Privacidad**: antes de difundir, el servidor consulta el consentimiento del usuario de la interacción. Si no es `'si'`, o no se puede comprobar, `pais`, `estado` y `ciudad` se envían como `null`, también en `anterior`. Esto cubre datos históricos que aún tuvieran geografía.

## Dashboard

- **Estado de conexión** en la barra superior: «conectando…», «conectado» (verde) o «reconectando…» (ámbar). El tooltip indica en cuántos segundos será el siguiente intento.
- **Reconexión automática** con espera creciente: 1 s, 2 s, 4 s, … hasta 30 s, con variación aleatoria; se reinicia al conectar. Antes de reintentar confirma la sesión con `GET /api/auth/me`: si da 401, o si el servidor cerró con 4001/4002, lleva a `/login`.
- **Indicadores**: total, sentimiento promedio, últimas 24 h y listas por canal y por tipo, con la hora de la última actualización.
- **Feed** con los últimos 30 eventos. En los `modificada` indica qué campos cambiaron. Todo se escribe con `textContent`.

## Probar en local

```bash
npm test      # 64 pruebas, sin base de datos
npm start     # servidor + WebSocket
```

1. Abre `http://localhost:3000`, entra como `admin` o `analista` y verás «conectado» y los indicadores.
2. Desde Postman crea, modifica o borra una interacción (carpeta 3): el feed y los indicadores se actualizan solos.
3. Detén el servidor (Ctrl+C): el indicador pasa a «reconectando…»; al arrancarlo de nuevo vuelve a «conectado» sin recargar la página.

## Postman: carpeta «8. WebSocket»

El formato de colección v2.1 (el archivo JSON) **no puede guardar peticiones WebSocket**. La carpeta 8 trae las peticiones HTTP de apoyo y los pasos; la petición WebSocket se crea una vez en Postman:

1. Ejecuta **Login admin (para WebSocket)** y **Copiar token de sesión al entorno**. La segunda guarda la cookie en la variable de **entorno** `c360_token` (márcala como *secret*; no queda en el archivo).
2. **New → WebSocket**, URL `ws://localhost:3000/ws` (también está en la variable de colección `ws_url`).
3. Pestaña **Headers**: `Cookie` = `c360_token={{c360_token}}`.
4. **Connect** → «Connected» y el primer mensaje `indicadores`.
5. Sin desconectar, ejecuta **Crear interacción → 201** (carpeta 3) → llegan `interaccion_creada` y luego `indicadores`. Repite con **Reemplazar (PUT)** y **Eliminar la creada**.
6. Envía `ping` → `pong`. Envía `{"tipo":"crear"}` → cierre 1008.
7. Quita el header `Cookie` y conecta → «Unexpected server response: 401».

## Capturas de evidencia sugeridas (Fase 5)

21. `npm test` con **64 pass / 0 fail**.
22. Dashboard con el estado «conectado», los indicadores y el feed vacío.
23. Postman: POST de la carpeta 3 y, al lado, el dashboard con el evento `creada` en el feed y el total actualizado.
24. Feed con un evento `modificada` mostrando «Cambió: …» y otro `eliminada`.
25. Servidor detenido: dashboard en «reconectando…»; y después de nuevo «conectado».
26. Postman WebSocket: mensajes `indicadores` → `interaccion_creada` → `indicadores`.
27. Postman WebSocket sin cookie: «Unexpected server response: 401».
28. Postman WebSocket: envío de un mensaje distinto de `ping` y cierre 1008.
29. DevTools → Network → WS: la conexión `/ws` (101 Switching Protocols) y sus mensajes.
30. Logout en otra pestaña: el socket se cierra (4002) y el dashboard pasa a `/login`.

---

# Cuenta del docente

- Usuario: **`lizandro.reyes`**, rol **admin** (lectura y escritura: dashboard, consultas, estadísticas, WebSocket, POST, PUT y DELETE), activa.
- Contraseña: variable **`SEED_DOCENTE_PASSWORD`** en `.env`, entre comillas simples. No está en el código ni en el repositorio (`.env` está en `.gitignore`).
- Para crearla o actualizarla:
  1. Añade al final de `.env`: `SEED_DOCENTE_PASSWORD='…'`.
  2. Ejecuta `npm run seed`. Debe imprimir `[seed] Cuenta lista: lizandro.reyes` (y las demás), sin contraseñas.
  3. Entra en `http://localhost:3000/login` con `lizandro.reyes`.

## Capturas de evidencia sugeridas (cuenta del docente)

31. `npm run seed` con las 4 líneas `Cuenta lista` (admin, analista, lizandro.reyes, inactivo).
32. TiDB: `SELECT id_cuenta, nombre_usuario, rol, activo, ultimo_acceso FROM cuentas WHERE nombre_usuario = 'lizandro.reyes';`
33. Dashboard con `lizandro.reyes` y la etiqueta `admin` en la barra superior.
34. `node --test test/docente.test.js` mostrando `contraseña del docente tomada de: .env` (o `entorno`) y 8 pass.

---

# Fase 6 · Dashboard final

Panel de **solo lectura** para que el dueño de la comunidad vea de un vistazo cómo está su comunidad. Los datos solo cambian desde Postman (API REST de la Fase 4).

## Archivos

```
private/dashboard.html      estructura del panel (3 bandas), sin scripts ni estilos incrustados
public/css/dashboard.css    tema claro suave; todos los colores en variables de :root (el login sigue usando estilo.css)
public/js/filtro.js         filtro global por canal (chips, URL ?canal=, suscriptores)
public/js/dashboard.js      punto de entrada (módulo ES): sesión, cerrar sesión, arranque
public/js/util.js           formatos, estados por tarjeta, sesión expirada, peticiones GET
public/js/tiempo_real.js    banda «Ahora» (WebSocket): chip de conexión, indicadores, canales y actividad reciente
public/js/historico.js      bandas «Para decidir» e «Historial» (REST), gráficas con Chart.js, mapa de calor en CSS,
                            contenido de los paneles de detalle y alternancia de vistas de la tarjeta de actividad
public/js/detalle.js        apertura/cierre de los paneles de detalle de «Para decidir» (clic fuera, Esc, uno a la vez)
public/vendor/              Chart.js 4.6.2 (chart.umd.min.js) + su licencia MIT, copiados con «npm run vendor»
src/routes/decision.js      3 endpoints nuevos: usuarios-en-riesgo, temas-criticos y por-estado
test/fase6.test.js          25 pruebas (endpoints nuevos, revisión de CSP del HTML y estructura del panel)
```

Cambios mínimos en lo existente:
- `src/app.js`: se sirve `/vendor` como estático.
- `src/routes/estadisticas.js`: registra los 3 endpoints antes del 404.
- `src/repos/interacciones.js`: 3 consultas nuevas.
- `public/css/estilo.css`: se quitaron los estilos del panel provisional.

Lo demás de las Fases 3, 4 y 5 no cambia.

> Chart.js se sirve desde el propio servidor; no hay CDN ni Google Fonts, por la CSP. Si actualizas `chart.js` con npm, ejecuta `npm run vendor` para volver a copiarlo.

## Estructura del panel

| Zona | Contenido | Fuente |
|---|---|---|
| Encabezado | Community**360** · chip «Conectado · actualizado hace X s» / «Reconectando…» (ámbar) · usuario · rol (ADMIN / ANALISTA) · Cerrar sesión | WebSocket + `/api/auth/me` |
| **Ahora** · EN VIVO | Interacciones (total) · Sentimiento promedio (+0.18, palabra y barra de −1 a +1) · Últimas 24 horas · Interacciones por canal (barras CSS) · Actividad reciente (últimos 8 eventos; el más nuevo se resalta 1.5 s) | Solo WebSocket |
| **Para decidir** · HISTÓRICO | ¿A quién podemos perder? · ¿Qué tema necesita moderación? · ¿Dónde hacemos un evento? Cada tarjeta es un botón «Ver detalle» que abre un panel debajo (ver abajo) · «Última carga hh:mm» y botón «Actualizar datos» | REST |
| **Historial** · HISTÓRICO | Fila 1: Temas con más actividad (top 6 + «Otros») y Sentimiento (dona con total, leyenda y umbrales), lado a lado · Fila 2, a todo el ancho: tarjeta de actividad con **dos vistas** (por día / por hora) | REST |

**Estados**:
- Cada tarjeta histórica muestra «Cargando…» la primera vez y «Aún no hay datos.» si no hay datos.
- Si falla la primera carga, muestra un mensaje corto con el botón **Reintentar**. Si falla una recarga, **conserva los datos anteriores** y muestra el aviso y el botón **Reintentar** solo en esa tarjeta. Un 503 se muestra como «La base de datos no responde por ahora».
- Si se pierde el WebSocket, el chip pasa a «Reconectando…» y la banda EN VIVO se atenúa.
- Si la sesión expira o se cierra (cierre 4001/4002 del WebSocket, o 401 en REST), aparece un aviso y a los 3 s se vuelve al login.

**Recarga sin parpadeos**: cada evento que llega por WebSocket programa una recarga REST de las bandas históricas con un debounce de 2 s. Las tarjetas no se vacían: las gráficas se actualizan en el mismo lienzo con `chart.update('none')` y «Última carga» se renueva. Si llega otro evento durante una recarga, se hace una más al terminar.

**Botón «Actualizar datos»**: vuelve a pedir por REST **todas** las secciones históricas, incluidos los datos de los paneles de detalle y de las dos vistas de actividad. Mientras carga, el botón queda deshabilitado, dice «Actualizando…» y lleva `aria-busy="true"`. Al terminar, «Última carga» muestra la hora actual.

### Paneles de detalle de «Para decidir»

Cada tarjeta es un `<button>` con `aria-expanded` y `aria-controls`, y en la esquina inferior muestra «Ver detalle ⌄». Al pulsarla se abre debajo un panel del mismo ancho, por encima del resto del contenido y con scroll propio si no cabe.

| Tarjeta | Panel |
|---|---|
| ¿A quién podemos perder? | Usuarios en riesgo por tramos de inactividad: más de *N* y menos de 1.5·*N* días, de 1.5·*N* a menos de 2·*N*, y 2·*N* días o más (*N* = 30). Resumen: con actividad registrada, activos (no en riesgo), en riesgo y nunca activos |
| ¿Qué tema necesita moderación? | Top 5 de temas por % de negativas, con «X de Y interacciones» |
| ¿Dónde hacemos un evento? | Top 5 de estados con usuarios y %, el grupo «Otros» si existe, y el total con ubicación |

- **Datos**: los paneles se llenan con las mismas respuestas REST de las tarjetas, sin peticiones extra al abrirlos. Si se recargan los datos con un panel abierto, su contenido se actualiza sin cerrarse.
- **Cierre**: con un clic o toque fuera, con **Esc** (el foco vuelve a la tarjeta) o al abrir otra tarjeta; solo hay uno abierto a la vez. Todo se maneja con `addEventListener` en `public/js/detalle.js`, sin handlers en línea.
- **Accesibilidad**: el panel es una región (`role="region"`) etiquetada por su tarjeta y enfocable con Tab, así que con teclado se puede desplazar. El texto usa `--text` / `--muted` sobre `--surface`, con contraste de 7:1 o más. Cada cifra va en texto junto a su nombre, sin depender del color.

### Tarjeta de actividad: dos vistas

La tarjeta ocupa todo el ancho de la segunda fila del Historial y alterna dos vistas en el mismo espacio:

| Vista | Contenido |
|---|---|
| A (por defecto) · «Actividad por día · últimos 30 días» | Línea con área (`tension: 0`: segmentos rectos, sin sugerir valores intermedios que no existen) y «Hoy X · promedio Y al día» |
| B · «¿Cuándo participa la comunidad?» | Mapa de calor 7 × 24 (Lun–Dom × 0–23 h, UTC), leyenda «Menos / Más», «Más actividad: …» y la nota «Horas en UTC (la hora del centro de México es UTC − 6)» |

- **Control**: un `<button>` arriba a la derecha (44 px o más de alto) que dice «Ver por hora ›» en la vista A y «‹ Ver por día» en la vista B; el chevron es un SVG `aria-hidden`. Tiene `aria-controls="vista-dia vista-hora"` y el panel inactivo lleva el atributo `hidden`. Al ser un botón nativo, funciona con ratón, táctil, Enter y Espacio.
- **Indicador de vista**: dos puntos bajo el título. El activo es más grande, relleno y con borde; el inactivo, pequeño y solo con borde, para no depender del color. Para lectores de pantalla hay un texto oculto: «Vista 1 de 2: por día».
- **Altura**: las dos vistas tienen la misma altura mínima (340 px), así que la tarjeta no salta al alternar. Al volver a la línea se llama a `chart.resize()`, porque Chart.js mide mal dentro de un contenedor oculto.
- **Memoria de la vista**: se recuerda la vista elegida en `sessionStorage`, dentro de `try/catch`. Si no está disponible, la página funciona igual y empieza en la vista A.
- **Datos**: los de ambas vistas se cargan por REST al abrir y se recargan con los eventos del WebSocket (debounce de 2 s), estén visibles o no.

**Accesibilidad**:
- Cada gráfica (canvas, barras de canal, barra de sentimiento y mapa de calor) tiene `role="img"` y un `aria-label` que resume las cifras.
- Las cifras importantes también están en texto.
- El color nunca va solo: positivo es azul, neutro gris claro y negativo naranja, siempre con su etiqueta.
- Los controles miden al menos 44 px, el texto al menos 12 px, y hay enlace «Saltar al contenido».
- Con `prefers-reduced-motion` se desactivan las animaciones.

**Responsivo**: no hay media queries de maquetación; se usan rejillas `repeat(auto-fit, minmax(min(240px | 340px, 100%), 1fr))` y `flex-wrap`. El `min(…, 100%)` evita el scroll horizontal en pantallas de menos de 340 px.
- El Historial tiene dos filas: la primera es una rejilla propia `auto-fit` con Temas y Sentimiento; la segunda es la tarjeta de actividad con `grid-column: 1 / -1`. Así, a 1280 px no queda una columna vacía al lado.
- El mapa de calor ocupa todo el ancho y se ve completo, con etiquetas de días y horas, desde 768 px.
- En pantallas más angostas (390 px) se desplaza dentro de su propio contenedor (`overflow-x: auto`, `min-width: 420px`), sin mover la página.

## Qué va por WebSocket y qué por REST

| Dato | Canal | Razón técnica |
|---|---|---|
| Total, sentimiento promedio, últimas 24 h, conteo por canal | **WebSocket** (`indicadores`) | Cambian con cada escritura y son baratos de calcular (pocos agregados). El servidor los recalcula una vez por ráfaga (debounce de 250 ms) y los envía a todos: no importa cuántos paneles estén abiertos, la base recibe la misma carga |
| Total, sentimiento promedio y últimas 24 h **de un canal** (filtro activo) | **WebSocket** (`indicadores.metricas_por_canal`) | Son 3 números por canal que el servidor ya calcula en la misma pasada (una consulta `GROUP BY canal`). Al venir en cada `indicadores`, cambiar de canal en las tarjetas EN VIVO es instantáneo y no genera peticiones |
| Actividad reciente (Nueva / Editada / Eliminada) | **WebSocket** (`interaccion_*`) | Es un flujo de eventos: solo existe en el momento en que ocurre. Por REST habría que consultar periódicamente sin saber cuándo hubo cambios |
| Usuarios en riesgo, tema crítico, concentración geográfica | **REST** | Cambian poco: un evento casi nunca altera la respuesta. Algunas consultas recorren tablas completas (`usuarios`, agrupaciones por usuario), así que se consultan bajo demanda: al abrir el panel, con «Actualizar datos» y 2 s después del último evento |
| Temas, sentimiento, actividad por día, mapa de calor | **REST** | Son series y matrices más pesadas (30 días, 7 × 24). Enviarlas por WebSocket en cada cambio multiplicaría el tráfico y el trabajo del servidor por cada cliente conectado. REST con debounce de 2 s mantiene el historial al día con poco impacto operativo y se puede cachear o probar desde Postman |

En resumen: lo que cambia a cada momento y cuesta poco va por WebSocket (empuje); lo que cambia poco o cuesta más va por REST (consulta bajo demanda, agrupada).

Con el **filtro de canal**:
- Los eventos se siguen difundiendo a todos los clientes; cada navegador decide qué mostrar. Así el servidor no mantiene una suscripción por canal y cambiar de filtro no requiere reconectar.
- Las bandas históricas se vuelven a pedir por REST con `?canal=<nombre>`.

## Endpoints REST: lista final

Confirmado recorriendo el router de Express: **30 endpoints REST** (21 + 3 de la bitácora + 6 de ficha de usuario, cuarentena y exportación), además de 7 páginas HTML (`GET /`, `/login`, `/dashboard`, `/interacciones`, `/usuarios`, `/cuarentena`, `/bitacora`) y el WebSocket `/ws`.

| # | Método y ruta | Propósito | Acceso |
|---|---|---|---|
| 1 | `POST /api/auth/login` | Iniciar sesión (cookie `c360_token`) | Pública, 10 intentos / 15 min |
| 2 | `POST /api/auth/logout` | Cerrar sesión y revocar el token | Pública |
| 3 | `GET /api/auth/me` | Usuario y rol de la sesión | Sesión |
| 4 | `GET /api/interacciones` | Listar con filtros y paginación | Sesión |
| 5 | `GET /api/interacciones/:id` | Detalle de una interacción | Sesión |
| 6 | `POST /api/interacciones` | Crear | admin |
| 7 | `PUT /api/interacciones/:id` | Reemplazar | admin |
| 8 | `DELETE /api/interacciones/:id` | Eliminar | admin |
| 9 | `GET /api/etiquetas` | Catálogo de etiquetas | Sesión |
| 10 | `GET /api/estadisticas/resumen` | Total, usuarios distintos, sentimiento promedio, reacciones | Sesión |
| 11 | `GET /api/estadisticas/por-tema` | Conteo por tema (gráfica de temas) | Sesión |
| 12 | `GET /api/estadisticas/por-canal` | Conteo por canal | Sesión |
| 13 | `GET /api/estadisticas/por-tipo` | Conteo por tipo | Sesión |
| 14 | `GET /api/estadisticas/por-sentimiento` | Negativo / neutro / positivo (dona) | Sesión |
| 15 | `GET /api/estadisticas/por-etiqueta` | Conteo por etiqueta | Sesión |
| 16 | `GET /api/estadisticas/por-pais` | Interacciones por país | Sesión |
| 17 | `GET /api/estadisticas/por-dia` | Serie diaria (gráfica de 30 días) | Sesión |
| 18 | `GET /api/estadisticas/mapa-calor` | Matriz día × hora UTC | Sesión |
| 19 | `GET /api/estadisticas/usuarios-en-riesgo?dias=30` | **Fase 6**: ¿a quién podemos perder? | Sesión |
| 20 | `GET /api/estadisticas/temas-criticos` | **Fase 6**: ¿qué tema necesita moderación? | Sesión |
| 21 | `GET /api/estadisticas/por-estado` | **Fase 6**: ¿dónde hacemos un evento? | Sesión |

El dashboard usa: 3, 11, 12 (catálogo de canales para el filtro), 14, 17, 18, 19, 20 y 21 (más el WebSocket).

> **Filtro `?canal=<nombre>`**: los 12 endpoints de `/api/estadisticas/*` (10–21) lo aceptan. Se valida contra el catálogo de canales existentes, con coincidencia exacta y distinguiendo mayúsculas.
> - Si el canal no existe, viene repetido o tiene más de 30 caracteres, la respuesta es **400** con `detalles: [{ campo: "canal" }]`.
> - Sin el parámetro (o vacío), la respuesta es idéntica a la de siempre. Con filtro, la respuesta añade `"canal": "<nombre>"`.
> - Si la base no responde al validar el canal, la respuesta es 503.

### Endpoints nuevos (Fase 6)

Comparten las reglas de las demás estadísticas:
- Exigen sesión (401) y los leen admin y analista. Ningún rol recibe 403 al leer; no hay variante de escritura.
- Responden con `Cache-Control: no-store`.
- Las consultas son parametrizadas y el pool reintenta una vez ante `ECONNRESET`, `PROTOCOL_CONNECTION_LOST` o `ETIMEDOUT`.
- Si la base falla, responden 503 genérico.
- Devuelven **solo agregados**: nunca ids, alias, ciudad ni coordenadas.

**`GET /api/estadisticas/usuarios-en-riesgo?dias=30`**: `dias` es un entero de 1 a 365, por defecto 30; fuera de ese rango → 400 con `detalles`.
```json
{ "indicador": "usuarios-en-riesgo", "dias": 30, "referencia": "…Z", "limite": "…Z",
  "en_riesgo": 79, "con_actividad": 136, "porcentaje_en_riesgo": 58.1, "nunca_activos": 932, "total_usuarios": 1068,
  "activos": 57,
  "tramos": [
    { "desde_dias": 30, "hasta_dias": 45, "usuarios": 72 },
    { "desde_dias": 45, "hasta_dias": 60, "usuarios": 7 },
    { "desde_dias": 60, "hasta_dias": null, "usuarios": 0 }
  ] }
```
(Valores calculados con los datos depurados el 26-11-2026.)

`activos` y `tramos` se añadieron para el panel de detalle; ningún campo anterior se quitó ni se renombró.
- `activos` = `con_actividad − en_riesgo`.
- Los tramos se miden en días sin actividad (*d* = ahora − última interacción): primer tramo *N* < *d* < 1.5·*N*, segundo 1.5·*N* ≤ *d* < 2·*N*, tercero *d* ≥ 2·*N*.
- Los tres tramos suman `en_riesgo`.
- Quien lleva exactamente *N* días todavía no está en riesgo, porque la definición es «hace **más** de *N* días».
*Por qué 30 días*: revisé la última interacción de cada usuario en los datos depurados (al 26-11-2026). Solo 136 de 1068 usuarios tienen interacciones, y su última fue hace entre 17.9 y 47.7 días (mediana 31.8).

| N días | En riesgo |
|---|---|
| 21 | 88 % |
| **30** | **58 %** |
| 45 | 5 % |

Con 30 días no quedan casi todos en riesgo, así que se mantiene. Como la referencia es *ahora* y los datos del ETL terminan el 08-11-2026, si no entran interacciones nuevas los 136 quedarán en riesgo a partir del 08-12-2026: eso es correcto, la comunidad realmente no habría tenido actividad.

**`GET /api/estadisticas/temas-criticos`**
```json
{ "indicador": "temas-criticos", "umbral": "sentimiento < -0.05", "minimo_interacciones": 5,
  "datos": [{ "tema": "videojuegos", "total": 31, "negativas": 11, "porcentaje_negativas": 35.5 }, …] }
```

**`GET /api/estadisticas/por-estado`**
```json
{ "indicador": "por-estado", "unidad": "usuarios", "total_con_ubicacion": 897, "minimo_por_grupo": 3,
  "nota": "Solo cuenta a quienes aceptaron compartir su ubicación.",
  "datos": [{ "pais": "México", "estado": "CDMX", "usuarios": 172, "porcentaje": 19.2 }, …] }
```
Si hay grupos con menos de 3 usuarios, se añade al final `{ "pais": "Otros", "estado": null, "usuarios": n, "porcentaje": … }`. Con los datos actuales no aparece: los 21 grupos tienen 3 usuarios o más.
*Por qué usuarios y no interacciones*: la pregunta es dónde vive la gente que podría asistir a un evento.
- `usuarios` tiene una fila por persona con su `pais` y `estado` y el campo `consentimiento_datos`, que es justo lo que hay que respetar.
- Contar interacciones haría que unos pocos usuarios muy activos «muevan» un estado.
- Solo 136 de 1068 usuarios tienen interacciones, así que se perdería el 87 % de la comunidad.
- La geografía de `interacciones` es una copia por mensaje.

*Privacidad*: solo entran usuarios con consentimiento `'si'` y con país y estado no nulos. Los grupos con menos de 3 usuarios se juntan en «Otros», para que un estado con 1 o 2 personas no permita identificarlas.

## Definiciones de las métricas

> Las definiciones están **solo en este documento**: el dashboard ya no incluye el bloque desplegable de cálculos. Dentro de las tarjetas solo quedan notas cortas: umbrales del sentimiento, «X de Y interacciones», nota de ubicación y «Horas en UTC».

Notación: *I* = interacciones, *N* = |*I*|, *sᵢ* ∈ [−1, 1] = sentimiento, *tᵢ* = marca de tiempo en UTC, *U* = usuarios; «ahora» = hora del servidor en UTC.

| Métrica | Definición |
|---|---|
| Total | *N* |
| Sentimiento promedio | (1/*N*) Σ *sᵢ*. El servidor lo envía con 3 decimales; el panel lo muestra con **2** y signo (+0.18) |
| Clasificación de sentimiento | Positivo si *s* ≥ +0.05 · Negativo si *s* ≤ −0.05 · Neutro si −0.05 < *s* < +0.05 (dona, palabra del promedio) |
| Últimas 24 h | \|{ *i* : *tᵢ* ≥ ahora − 24 h }\| |
| Interacciones por canal | *n_c* = \|{ *i* : canalᵢ = *c* }\|; la barra mide *n_c* / máx *n_c* |
| Temas con más actividad | *n_t* por tema; se muestran los 6 mayores y «Otros» = suma del resto |
| Actividad por día | *n_d* = \|{ *i* : fecha_UTC(*tᵢ*) = *d* }\| para los 30 días que terminan hoy (UTC), con 0 en los días sin datos. Promedio = Σ *n_d* / 30 |
| Mapa de calor | *M*[*d*][*h*] = \|{ *i* : díaSemana_UTC(*tᵢ*) = *d*, hora_UTC(*tᵢ*) = *h* }\|, con *d* de lunes a domingo y *h* de 0 a 23. Color: nivel 0 si *M* = 0; si no, ⌈4 · *M* / máx *M*⌉ (niveles 1 a 4 entre `--surface2` y `--accent`) |
| Usuarios en riesgo | *U_act* = usuarios con ≥ 1 interacción; última(*u*) = máx *tᵢ* de *u*; en riesgo = \|{ *u* ∈ *U_act* : última(*u*) < ahora − *D* días }\|, con *D* = 30. % = en riesgo / \|*U_act*\| · 100. Los usuarios sin interacciones se informan aparte (`nunca_activos`) |
| Tramos de inactividad (detalle) | *d*(*u*) = ahora − última(*u*). Tramo 1: *D* < *d* < 1.5·*D* · Tramo 2: 1.5·*D* ≤ *d* < 2·*D* · Tramo 3: *d* ≥ 2·*D*. Σ tramos = en riesgo; activos = \|*U_act*\| − en riesgo |
| Tema crítico | Para cada tema con *n_t* ≥ 5: % neg = \|{ *i* del tema : *sᵢ* < −0.05 }\| / *n_t* · 100. Orden: % neg desc, luego *n_t* desc; se muestra el primero |
| Concentración geográfica | Para cada (país, estado): *u_e* = usuarios con consentimiento `'si'` y ubicación en *e*; % = *u_e* / Σ *u_e* · 100. Grupos con *u_e* < 3 → «Otros» |

> Nota sobre el límite −0.05: la clasificación de la Fase 4 (dona) cuenta *s* = −0.05 como **negativo** (≤). El tema crítico usa **< −0.05**, como pide la especificación de la Fase 6, así que un mensaje con exactamente −0.05 es negativo en la dona pero no cuenta para el tema crítico.

## Filtro global por canal

Los chips del filtro están en el encabezado de la tarjeta **«Interacciones por canal»**, encima de las barras: «Todos» y un chip por canal, generados a partir de `GET /api/estadisticas/por-canal`; ningún canal está escrito a mano. La antigua barra «Canal» bajo el encabezado se eliminó.
- **Controles**: cada chip es un `<button aria-pressed>` que funciona con ratón, táctil, Tab, Enter y Espacio.
  - Es pequeño: 28 px de alto, texto de 13 px, conteo tenue y sin borde, con fondo `--surface2`.
  - El elegido va en `--accent` con texto `--on-accent`, ✓ y negrita, para no depender solo del color.
  - Un pseudoelemento amplía el área táctil a 44 px sin agrandar el chip.
  - Si los chips no caben, pasan a varias líneas.
  - Se actualizan en su sitio al recargar el catálogo, así que el foco del teclado no se pierde. Las barras de «Interacciones por canal» también son botones: pulsar una aplica ese canal y pulsarla otra vez lo quita.
- **Restablecer**: como el filtro ya no está siempre a la vista, mientras haya uno activo aparece «Mostrando solo: <canal> · Restablecer» en el **encabezado superior** (fijo) y en la cabecera de **cada banda** (Ahora, Para decidir, Historial). Cualquiera de esos botones vuelve a «Todos» y lleva el foco al chip «Todos».
- **URL**: el canal elegido se guarda en la URL (`/dashboard?canal=Facebook`), así que se puede compartir o recargar. Un valor que no existe se ignora y se quita de la URL.
- **Banda EN VIVO**: las tarjetas cambian al instante con `indicadores.metricas_por_canal`, sin REST. La actividad reciente se filtra en el navegador: un evento aparece si su canal, o el canal anterior en una edición, es el elegido.
- **Bandas históricas**: se piden de nuevo con `?canal=`. Mientras tanto se ve «Actualizando…», el botón queda deshabilitado y las tarjetas conservan los datos anteriores atenuados. Cada cambio cancela las peticiones anteriores con **AbortController**, así que una respuesta vieja nunca pisa a la nueva.
- **Sin datos**: si un canal no tiene datos para una métrica, la tarjeta dice «Este canal no tiene datos para esta métrica» en lugar de una gráfica vacía.
- **WebSocket**: `indicadores` incluye `metricas_por_canal = { "<canal>": { total, sentimiento_promedio, ultimas_24h } }`. El campo `por_canal` se conserva como estaba (arreglo `[{ categoria, total }]` de la Fase 5).

### Definiciones con un canal *c*

Todas las proporciones pasan a calcularse sobre las interacciones de *c*.

| Métrica | Con el filtro *c* |
|---|---|
| Total, sentimiento, temas, dona, por día, mapa de calor, etiquetas, por país | Las mismas fórmulas, usando solo { *i* : canalᵢ = *c* } |
| Usuarios en riesgo | *U_act(c)* = usuarios con ≥ 1 interacción en *c*; última_c(*u*) = máx *tᵢ* de *u* en *c*; en riesgo = \|{ *u* ∈ *U_act(c)* : última_c(*u*) < ahora − *N* días }\|. «Con actividad» = \|*U_act(c)*\|; `nunca_activos` = usuarios sin interacciones en *c*. Un usuario puede estar en riesgo en un canal y activo en otro |
| Tema crítico | % de negativas (*s* < −0.05) por tema usando solo interacciones de *c*; mínimo 5 interacciones del tema en *c* |
| Dónde hacer un evento | Usuarios con consentimiento `'si'` y ubicación que tienen ≥ 1 interacción en *c*; % sobre ese grupo. Grupos con < 3 usuarios → «Otros». **Muestra mínima**: si el grupo completo tiene < 3 usuarios, no se publica ningún reparto (`muestra_insuficiente: true`, «Muestra insuficiente para proteger la privacidad») |

La muestra mínima se aplica también sin filtro. Con los datos actuales no se activa: hay 897 usuarios con ubicación.

## Geografía: países y estados

Los datos depurados que se cargaron en TiDB tienen **7 países** entre los 897 usuarios con consentimiento y ubicación:

| País | Usuarios | % |
|---|---|---|
| México | 765 | 85.3 |
| Colombia | 29 | 3.2 |
| Estados Unidos | 29 | 3.2 |
| Argentina | 25 | 2.8 |
| Perú | 19 | 2.1 |
| Chile | 17 | 1.9 |
| España | 13 | 1.4 |

Para confirmarlo en TiDB:
```sql
SELECT pais, COUNT(*) AS usuarios FROM usuarios
 WHERE consentimiento_datos = 'si' AND pais IS NOT NULL AND estado IS NOT NULL
 GROUP BY pais ORDER BY usuarios DESC;
```

El panel de «¿Dónde hacemos un evento?» tiene dos pestañas, **Países** y **Estados**, con el patrón ARIA *tabs*: clic, Enter o Espacio para elegir y flechas, Inicio y Fin para moverse. Cada una muestra el top 5 con usuarios y porcentaje, más «Otros» si hace falta.
- Si todos los usuarios con ubicación están en un mismo país (puede pasar con un filtro de canal), la pestaña Países lo dice («Todos los usuarios con ubicación están en México») en lugar de mostrar una sola fila.
- La tarjeta sigue respondiendo con el estado con más usuarios, siempre con su país («CDMX, México»).
- Los países salen del campo nuevo `paises` de `/api/estadisticas/por-estado`, que cuenta **usuarios** con las mismas reglas de privacidad. No se usa `/por-pais`, porque cuenta **interacciones**: mezclar las dos unidades en el mismo panel daría porcentajes que no se pueden comparar.

## Tema claro

Todos los colores viven **solo** en variables de `:root` (`public/css/dashboard.css`). El resto del CSS no tiene colores sueltos, y Chart.js los lee de esas variables con `getComputedStyle` (lo verifica una prueba).

| Variable | Valor | Uso |
|---|---|---|
| `--bg` → `--bg2` | #EEF2F7 → #E6ECF5 | degradado muy sutil del fondo, con matiz frío (sin blanco puro) |
| `--surface` / `--surface2` | #FAFBFD / #E9EEF5 | tarjetas / chips, pistas, celdas vacías, esqueletos |
| `--line` / `--borde-tenue` | #D5DDE8 / 6 % de `--text` | separadores / borde casi invisible de las tarjetas |
| `--text` / `--muted` | #172131 / #526175 | texto principal / secundario |
| `--accent` = `--pos` | #2563EB (hover #1D4ED8) | acento algo más vivo, botones primarios (texto #FFFFFF), sentimiento positivo |
| `--neu` | #7B8899 | sentimiento neutro (solo en gráficas) |
| `--neg` | #C2410C | sentimiento negativo |
| `--ok` | #1E8E5A | conectado (punto y borde, siempre con texto) |
| `--warn` | #B45309 | reconectando (ámbar) |

Además, en `:root` están:
- las sombras en dos capas (`--sombra`, `--sombra-hover`, `--sombra-panel`, `--sombra-cabecera`);
- `--transparente` (ni siquiera `transparent` aparece suelto en el CSS);
- el acento tenue de las tarjetas protagonistas (~7 %);
- `--resaltado` y `--destello`, `--area` / `--area-0` (degradado bajo la línea) y `--grid` (cuadrícula casi invisible);
- `--halo-ok` (pulso de conexión) y `--cabecera-fondo` (encabezado translúcido);
- los 3 niveles intermedios del mapa de calor (`color-mix` entre `--surface2` y `--accent`).

**Contraste**: una prueba calcula los cocientes con la fórmula WCAG.
- Todo el texto cumple al menos 4.5:1: `--text`, `--muted`, `--accent`, `--neg` y `--warn` sobre las superficies, y blanco sobre `--accent`.
- Los elementos gráficos cumplen al menos 3:1.
- `--ok` (≈ 4.0:1) y `--neu` (≈ 3.5:1) no alcanzan 4.5:1 como texto. Por eso el chip «Conectado» y la etiqueta «Nueva» llevan el texto en `--text` con el verde solo en el punto y el borde, y la palabra «Neutro» va en `--muted`.

Ninguna información depende solo del color: todo lleva texto, y los elementos elegidos llevan además borde o negrita.

## Rediseño visual y movimiento

Mismas funciones, mismos datos y mismas reglas: solo lectura, CSP estricta (sin estilos ni scripts en línea, sin CDN ni fuentes externas) y colores solo en `:root`. No se añadieron librerías: todo el movimiento está en `public/css/dashboard.css` y `public/js`.

**Estética**
- **Tipografía**: pila del sistema (`system-ui, "Segoe UI Variable", "Inter", sans-serif`), sin archivos de fuente. Las cifras usan `tabular-nums`. Los títulos de sección son de 15 px con peso 750, la cifra grande de 40 px y la etiqueta de 13 px en `--muted`.
- **Tarjetas**: radio de 20 px, borde de 1 px casi invisible, sombra suave en dos capas, padding de 24 px y separación de 20 px. «Interacciones» y «Sentimiento» llevan un degradado leve del acento (~7 %).
- **Encabezado**: fijo (`position: sticky`), translúcido con `backdrop-filter: blur` y sin línea dura. «Cerrar sesión» es un botón fantasma y el chip «Conectado» es más compacto.
- **Gráficas**:
  - Barras con extremos redondeados.
  - Línea con `tension: 0.2` (suavizado leve, dentro del máximo acordado) y área degradada de `--area` a `--area-0`.
  - Cuadrícula `--grid` sin línea de eje.
  - Tooltips con fondo `--surface`, borde `--line`, radio 12 y padding 12.
  - Dona con separación entre segmentos.
  - Mapa de calor con celdas de radio 6 y separación de 2 px.
- **Controles**: transiciones de color y elevación de 150–220 ms, anillo de foco de 2 px en `--accent` y una ligera presión al activar.
- **Iconos**: SVG sencillos inline, decorativos (`aria-hidden`) y con `currentColor`, solo en Interacciones, Sentimiento, Últimas 24 h, riesgo, tema y ubicación.

**Movimiento** (curvas ease-out; 150–250 ms en interacciones y hasta 600 ms en datos; sin rebotes)

| Qué | Cómo |
|---|---|
| Entrada | Las tarjetas aparecen con fade y una subida de 8 px, escalonadas 60 ms (`--orden`, asignado por CSSOM, que la CSP permite) |
| Cifras | Conteo animado desde 0 al cargar y transición de ≤ 600 ms cuando cambian por WebSocket o por el filtro. Si cambian **en vivo**, el fondo de la tarjeta destella (≤ 800 ms); al cambiar de filtro no destella |
| Barras y dona | Chart.js a 600 ms con `easeOutQuart`: crecen desde 0 al cargar y se reaniman desde los valores anteriores (`update()` en lugar de `update('none')`). Las barras CSS de canal se actualizan en su sitio y las nuevas crecen desde 0 |
| Chips | Transición de color de 220 ms al elegir |
| Actividad reciente | El evento nuevo entra deslizándose 10 px desde arriba con un resaltado breve que luego se calma |
| Conexión | El punto de «Conectado» y el de «EN VIVO» pulsan lento (2 s). Al reconectar el chip pasa a ámbar sin parpadeo |
| Carga | Esqueletos con shimmer suave (cifra, gráfica o barras, según `data-esqueleto`) en lugar de «—» o huecos. Un texto «Cargando…» queda para lectores de pantalla |
| Panel de detalle | Se abre y se cierra con escala + fade (180 ms) y origen en la tarjeta |
| Por día ↔ por hora | Fundido cruzado de 220 ms: las dos vistas comparten celda mientras dura y después la inactiva recibe `hidden` |

Con **`prefers-reduced-motion: reduce`** no hay entrada, ni conteo, ni pulso, ni animación de Chart.js, ni fundidos: los cambios son instantáneos. Lo resuelven una regla global en el CSS y comprobaciones en el JS. Las únicas animaciones infinitas son el pulso de conexión y el shimmer, que solo aparece mientras se carga.

## Probarlo

**Navegador**
1. `npm start` y abre `http://localhost:3000`. Entra como `admin`, `analista` o `lizandro.reyes`.
2. Comprueba el chip «Conectado · actualizado hace X s», las 3 bandas y la «Última carga».
3. En Postman ejecuta **Crear interacción → 201** (carpeta 3). Al instante aparece «Nueva · canal · tema» resaltada y cambian el total, las 24 h y los canales. Unos 2 s después se recargan los historiales y la hora de «Última carga».
4. Detén el servidor: el chip pasa a «Reconectando…» (ámbar). Al arrancarlo de nuevo vuelve a «Conectado» sin recargar la página.
5. Cierra sesión en otra pestaña: el panel muestra el aviso y vuelve al login.
6. Pulsa cada tarjeta de «Para decidir»: se abre su panel. Ciérralo con un clic fuera, con Esc (el foco vuelve a la tarjeta) o abriendo otra.
7. En la tarjeta de actividad pulsa «Ver por hora ›» y luego «‹ Ver por día» (con ratón y con Tab + Enter o Espacio). La tarjeta no cambia de alto. Recarga la página: se mantiene la vista elegida.
8. Pulsa «Actualizar datos»: el botón dice «Actualizando…» y al terminar cambia «Última carga».
9. DevTools → modo dispositivo a 390 px, 768 px y 1280 px: no debe haber scroll horizontal de la página. Desde 768 px el mapa de calor se ve completo; a 390 px se desplaza dentro de su tarjeta.
10. Filtro: en la tarjeta «Interacciones por canal», pulsa un chip de canal (o una de sus barras).
    - La URL pasa a `?canal=…`; el encabezado superior y las cabeceras de las bandas muestran «Mostrando solo: … · Restablecer».
    - Las tarjetas EN VIVO cambian al instante; los historiales muestran «Actualizando…» y se recalculan.
    - Recarga la página: el filtro se mantiene. Prueba `/dashboard?canal=NoExiste`: se ignora.
11. Con un filtro activo, crea desde Postman una interacción de **otro** canal: no aparece en «Actividad reciente». Crea una del canal elegido: sí aparece.
12. Abre «¿Dónde hacemos un evento?» y alterna las pestañas Países / Estados con clic y con las flechas.

**Postman**: la carpeta **9. Para decidir (Fase 6)** prueba los 3 endpoints nuevos, incluido el 400 por `dias=0`. También prueba el filtro por canal: resumen y por-estado del canal `{{canal}}` (variable de colección, por defecto Telegram), con la muestra mínima, y el 400 por un canal inexistente. Antes hay que iniciar sesión (carpeta 1).

## Capturas de evidencia sugeridas (Fase 6)

35. `npm test` con **174 pass / 0 fail**.
36. Escritorio (1280 px): bandas «Ahora» y «Para decidir».
37. Escritorio (1280 px): «Historial» con Temas y Sentimiento lado a lado y la tarjeta de actividad a todo el ancho en la **vista por día** (línea).
38. Escritorio (1280 px): la misma tarjeta en la **vista por hora** (mapa de calor completo, con Lun–Dom y 0, 3, … 21).
39. Tableta (768 px): mapa de calor completo, sin scroll horizontal.
40. Móvil (390 px): encabezado con el chip y las tarjetas en una columna, sin scroll horizontal de la página.
41. Móvil (390 px): tarjeta de actividad en la **vista por día**.
42. Móvil (390 px): tarjeta de actividad en la **vista por hora**, con el mapa desplazado horizontalmente dentro de su contenedor.
43. Panel de detalle abierto de «¿A quién podemos perder?» (tramos y resumen).
44. Panel de detalle abierto de «¿Qué tema necesita moderación?» o «¿Dónde hacemos un evento?».
45. Botón «Actualizar datos» en estado «Actualizando…» y la «Última carga» actualizada.
46. Postman (carpeta 3) creando una interacción y, al lado, el panel con el evento «Nueva» resaltado.
47. Chip «Reconectando…» con el servidor detenido.
48. Una tarjeta con error y botón «Reintentar» conservando sus datos anteriores (p. ej. con la base caída tras la primera carga).
49. Postman, carpeta 9: respuestas de `usuarios-en-riesgo` (con `tramos` y `activos`), `temas-criticos` y `por-estado`.
50. DevTools → Network: `/vendor/chart.umd.min.js` servido desde el propio servidor y la conexión WS `/ws`.
51. DevTools → Console sin errores de CSP.

### Capturas del filtro por canal y del tema claro

52. Panel completo (escritorio) con «Todos» elegido: encabezado fijo translúcido, tarjetas con sombra suave y chips en la tarjeta «Interacciones por canal».
53. Una captura por cada canal elegido, con el chip marcado con ✓ en la tarjeta de canal, «Mostrando solo: <canal> · Restablecer» en el encabezado y la URL `?canal=` visible:
    - 53a. Telegram
    - 53b. Facebook
    - 53c. Instagram
    - 53d. TikTok
    - 53e. Twitter/X
    - 53f. Discord
54. Filtro activo con «Restablecer» visible en el encabezado y en una banda (con scroll, el encabezado fijo lo mantiene a la vista) y, a continuación, el panel tras pulsarlo («Todos» marcado y sin «Mostrando solo»).
55. Una tarjeta con «Este canal no tiene datos para esta métrica».
56. Panel «¿Dónde hacemos un evento?» en la pestaña **Países** y en la pestaña **Estados**.
57. Móvil (390 px): chips de la tarjeta de canal en varias líneas y un canal elegido.
58. Postman: `GET /api/estadisticas/resumen?canal=MySpace` → 400 con `detalles` en `canal`.

### Capturas del rediseño (movimiento)

59. Esqueletos con shimmer durante la carga (recarga con «Disable cache» y red «Fast 3G» en DevTools).
60. Secuencia corta (GIF o 2–3 capturas) de un POST desde Postman: el evento entra en «Actividad reciente», la cifra cuenta y su tarjeta destella.
61. Panel de detalle de «Para decidir» abierto (escala + fade) y tooltip de una gráfica con estilo de tarjeta.
62. Fundido entre «Actividad por día» y «Mapa de calor» (captura a mitad de la transición o GIF).
63. DevTools → Rendering → «Emulate CSS prefers-reduced-motion: reduce»: el mismo panel sin animaciones.

## Página «Interacciones» (lista, detalle y eliminación)

Ruta `/interacciones` (exige sesión; sin sesión redirige a `/login`). Enlace «Interacciones» / «Panel» en el encabezado.

| Qué | Cómo |
|---|---|
| Lista | `GET /api/interacciones` con paginación de 20 y filtros: canal, tema, sentimiento (positivo ≥ +0.05, neutro, negativo ≤ −0.05), ID de usuario, desde y hasta (fechas en UTC) |
| Detalle | Botón «Ver»: `GET /api/interacciones/:id`. Muestra todos los campos; la ubicación solo aparece si el usuario dio su consentimiento |
| Eliminar | Solo rol `admin`. Botón «Eliminar» → diálogo de confirmación con ID, usuario, canal, tema, fecha, sentimiento y texto leídos del servidor → `DELETE /api/interacciones/:id`. El foco empieza en «Cancelar» |
| Analista | Ve la lista y el detalle, pero no ve los botones de eliminar; el servidor responde 403 si se intenta por la API |
| Efecto en el panel | Al eliminar, el servidor emite el evento y el panel (WebSocket) actualiza total, sentimiento y actividad reciente sin recargar |

Crear y editar interacciones se siguen haciendo por la API (Postman).

## Bitácora de cambios y «Deshacer»

Ruta `/bitacora` (pestaña «Bitácora»). Cada vez que `admin` crea (POST), edita (PUT) o elimina (DELETE) una interacción, el servidor
escribe una fila en la tabla `bitacora_cambios` **dentro de la misma transacción** que el cambio: si el cambio falla, no queda entrada;
si la entrada falla, el cambio se revierte. La fila guarda quién, cuándo, la operación y las instantáneas de **antes** y **después**.
La tabla se crea sola al arrancar (`sql/schema_bitacora.sql`, idempotente) y también con `npm run seed`.

| Operación | La genera | «Deshacer» hace |
|---|---|---|
| `creada` | POST | Elimina la interacción (si no se modificó después) |
| `modificada` | PUT | Devuelve los valores de antes (si sigue como la dejó esa modificación) |
| `eliminada` | DELETE | Vuelve a crearla **con el mismo ID**, datos y etiquetas |
| `restaurada`, `revertida`, `anulada` | «Deshacer» | No se pueden deshacer; la entrada original queda marcada como deshecha |

- `GET /api/bitacora` (filtros `operacion`, `id_interaccion`, `pagina`, `limite`) y `GET /api/bitacora/:id`: cualquier sesión.
- `POST /api/bitacora/:id/deshacer`: solo `admin` (403 para analista). 404 si no existe, **409** si ya se deshizo o si el estado actual
  lo impide (con el motivo en `error`), 422 si la entrada no es deshacible. Se hace en una transacción con bloqueo de la fila.
- Tras deshacer, el servidor emite el mismo evento que una escritura normal y el panel (WebSocket) se actualiza solo.
- Límite conocido: solo se registran los cambios hechos con esta versión de la app; lo borrado antes (o directamente en TiDB) no está en la bitácora.


## Ficha de usuario, exportación CSV y cuarentena

Las tres son de **solo lectura** y las ve cualquier rol (admin o analista).

**Ficha de usuario** (`/usuarios`, también `/usuarios?id=U000001`): busca por ID o alias y muestra el padrón del usuario, el resumen de sus
interacciones (total, positivas/neutras/negativas, sentimiento promedio, última interacción), el desglose por canal, la tendencia de los últimos
6 meses con actividad y sus 10 interacciones más recientes. «En riesgo» usa la misma regla que el panel: la última interacción fue hace más de
30 días (sin interacciones no se marca). Nunca devuelve latitud ni longitud; si el usuario no dio consentimiento, la ubicación aparece como no disponible.
En la página Interacciones, el ID de cada fila lleva a su ficha, y desde la ficha «Ver todas» abre Interacciones ya filtrada por ese usuario.

- `GET /api/usuarios?buscar=texto` (2–50 caracteres; hasta 20 resultados) y `GET /api/usuarios/:id` (`U` + dígitos; 400 si el formato es inválido, 404 si no existe).

**Exportar CSV**: el botón de Interacciones (y el de la ficha) descarga lo que estás viendo con los mismos filtros.

- `GET /api/exportar/interacciones.csv` acepta `canal, tema, tipo, id_usuario, desde, hasta, sentimiento_min, sentimiento_max`; ignora `pagina` y `limite`.
- UTF-8 con BOM (Excel abre bien los acentos), saltos CRLF, máximo **5 000 filas** por descarga (cabeceras `X-Total-Filas` y `X-Filas-Exportadas`).
- Protección contra inyección de fórmulas: un texto que empieza por `=`, `+`, `-` o `@` se antecede con `'`; los números no se tocan.

**Cuarentena** (`/cuarentena`): los registros que el ETL no cargó a `interacciones`, con el motivo. Muestra totales, usuarios distintos, cuántos son
«recuperables» (su usuario ya existe en el padrón y la interacción aún no está) y el registro original tal como llegó. No reintegra nada: solo permite revisar.

- `GET /api/cuarentena/resumen`, `GET /api/cuarentena?motivo&id_usuario&pagina&limite` y `GET /api/cuarentena/:id_interaccion`.
