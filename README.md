# Community 360 · Fase 2 · Guía paso a paso (desde cero)

Esta carpeta contiene todo lo necesario para la Fase 2:

| Archivo | Para qué sirve |
|---|---|
| `etl_community360.py` | Script ETL con las 8 etapas de la actividad |
| `schema.sql` | Crea las 6 tablas del modelo de la Fase 1 (el que entregaste) en TiDB Cloud |
| `consultas_evidencia.sql` | Consultas para las capturas de la consola en la nube |
| `.env.example` | Plantilla para guardar la conexión sin ponerla en el código |
| `requirements.txt` | Librerías de Python que necesita el script |

Los comandos de abajo son para **Windows (PowerShell)**. En Mac o Linux cambia solo la línea de activar el entorno (se indica).

---

## Paso 1 · Preparar la carpeta de trabajo

1. Crea una carpeta, por ejemplo `C:\Proyectos\community360`.
2. Copia ahí los 5 archivos de esta carpeta y tus dos CSV originales:
   - `comunidad_virtual_usuarios.csv`
   - `comunidad_virtual_interacciones_1000.csv` (si tu archivo se llama distinto, pásalo con `--interacciones nombre.csv`)
3. Abre PowerShell dentro de esa carpeta (clic derecho en la carpeta, "Abrir en Terminal").

## Paso 2 · Instalar Python y las librerías

1. Comprueba que tienes Python 3.10 o superior: `python --version`. Si no, instálalo desde python.org y marca "Add Python to PATH".
2. Crea y activa un entorno virtual:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
# Mac/Linux: source .venv/bin/activate
```

3. Instala las librerías:

```powershell
pip install -r requirements.txt
```

## Paso 3 · Primera ejecución sin tocar la nube (etapas 1 a 7)

```powershell
python etl_community360.py
```

Esto no usa internet ni credenciales. Crea la carpeta `depurados/` con los archivos limpios, la cuarentena, la bitácora y `auditoria_etl.json`.

**Qué revisar antes de seguir:**
- Si el script se detiene con "faltan las columnas ...", los nombres de columnas de tus CSV no coinciden con los del modelo. Dime cuáles son y lo ajustamos.
- Abre `depurados/auditoria_etl.json`: ahí están los números para la sección 2 de tu PDF (duplicados, nulos, huérfanos, usuarios sin consentimiento).
- Mira al final de la salida la línea "X leídos = Y aceptados + Z rechazados": debe cuadrar.
- Abre `duplicados_eliminados_usuarios.csv` y revisa los **alias repetidos**: la actividad pide eliminarlos, pero conviene que verifiques que son duplicados reales y no personas distintas con el mismo alias.

**Pásame la salida de la terminal y el `auditoria_etl.json` (o una captura) y comprobamos juntos que los resultados tienen sentido con tus datos reales.**

## Paso 4 · Crear la base en TiDB Cloud

1. Crea una cuenta en tidbcloud.com y un clúster gratuito (TiDB Cloud Starter). Elige la región más cercana. Los nombres exactos de botones pueden cambiar; busca "Create Cluster".
2. Cuando esté activo, entra a **Connect** (botón arriba a la derecha). Ahí aparecen: host, puerto (4000), usuario (termina en `.root`) y un botón para generar la contraseña. **Guarda la contraseña en ese momento: solo se muestra una vez.**
3. Abre el **SQL Editor** del clúster y ejecuta:

```sql
CREATE DATABASE IF NOT EXISTS community360;
```

4. Comprueba la versión con `SELECT VERSION();` y anótala: la necesitas en la sección 5 de tu Fase 1 (las llaves foráneas requieren TiDB 8.5.0 o superior).

## Paso 5 · Configurar la conexión de forma segura

1. Copia `.env.example` como `.env`:

```powershell
copy .env.example .env
```

2. Abre `.env` y llena `TIDB_HOST`, `TIDB_USER`, `TIDB_PASSWORD` con los datos de **Connect**. `TIDB_DATABASE` es `community360`.
3. **Nunca** muestres `.env` ni la ventana de Connect con la contraseña visible en una captura, ni lo subas a GitHub (el `.gitignore` ya lo excluye).

## Paso 6 · Ejecución completa con carga (etapas 1 a 8)

```powershell
python etl_community360.py --cargar --reiniciar
```

- `--reiniciar` vacía las tablas antes de cargar, así puedes repetir la ejecución sin duplicar datos.
- La primera vez crea las tablas con `schema.sql`.
- Si falla con un error de conexión o de certificado, copia el mensaje (sin la contraseña) y lo resolvemos.
- Si falla con un error de `CHECK` o de llave foránea, dímelo: significa que el clúster no tiene esa función activa o hay un dato que no cuadra.

## Paso 7 · Tomar las capturas

Antes de empezar, aumenta la fuente de la terminal para que sea legible en el PDF, y no muestres contraseñas.

| N.º | Dónde | Qué debe verse |
|---|---|---|
| 1 | Terminal | La ejecución completa de `--cargar` con las 8 etapas y el resumen final. Si no cabe en una pantalla, toma dos capturas continuas |
| 2 | Explorador de archivos o `dir depurados` | Todos los archivos generados |
| 3 | SQL Editor de TiDB | `SHOW TABLES;` con las 6 tablas |
| 4 | SQL Editor | La consulta de conteos con el resultado |
| 5 | SQL Editor | La consulta de privacidad de `usuarios`: todas las columnas en 0 |
| 6 | SQL Editor | Las consultas de privacidad de `interacciones` y de la cuarentena: en 0 |
| 7 | SQL Editor | `bitacora_etl` con recibidos, aceptados, transformados y rechazados |
| 8 | SQL Editor | Cuarentena por motivo |

Las consultas están en `consultas_evidencia.sql` en el mismo orden. Incluye en cada captura el editor con la consulta visible y su resultado.

## Paso 8 · Redactar el PDF

Con los números del `auditoria_etl.json` y los bloques de código del script, completas la plantilla de la Fase 2 (los textos entre corchetes son tuyos, con tus palabras). Pega en el PDF solo fragmentos de código sin credenciales.

---

### Notas técnicas

- **Reproducible:** con los mismos CSV, el script produce los mismos resultados. El archivo `auditoria_etl.json` guarda el hash SHA-256 de cada CSV de entrada.
- **Privacidad:** para usuarios con `consentimiento_datos = no` se anulan ciudad, estado, país, coordenadas y zona horaria, también en sus interacciones. Los archivos de auditoría (duplicados y rechazados) no llevan geografía. Los huérfanos tienen consentimiento desconocido, así que su respaldo en cuarentena tampoco la lleva.
- **Cuarentena:** los huérfanos no se borran, se guardan con el motivo y el respaldo de la fila original.
- **Fase 3 en adelante:** se agregará una tabla de cuentas para el login. `interaccion_etiquetas` ya tiene `ON DELETE CASCADE` para cuando borres interacciones desde Postman.
