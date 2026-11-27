#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Community 360 · Fase 2 · Proceso ETL (limpieza, transformación y carga)

Ejecuta de forma secuencial y reproducible las 8 etapas de la actividad:
  1. Eliminación de duplicados          5. Verificación de referencias
  2. Normalización de vacíos y nulos    6. Eliminación de geografía no autorizada
  3. Estandarización de formatos        7. Generación de archivos depurados
  4. Validación de tipos de datos       8. Carga en la base de datos en la nube

Uso:
  python etl_community360.py                       # etapas 1 a 7 (sin tocar la nube)
  python etl_community360.py --cargar              # etapas 1 a 8 (carga en TiDB Cloud)
  python etl_community360.py --cargar --reiniciar  # vacía las tablas antes de cargar

La conexión a la nube se lee de variables de entorno (archivo .env). Nunca se
escriben credenciales en el código.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------
# Configuración del modelo (coincide con el diccionario de datos de la Fase 1)
# ----------------------------------------------------------------------------
COLS_USUARIOS = [
    "id_usuario", "alias", "fecha_ingreso", "pais", "estado", "ciudad", "latitud",
    "longitud", "zona_horaria", "rango_edad", "especie_fursona", "interes_principal",
    "plataforma_principal", "es_artista", "mensajes_30d", "reacciones_30d",
    "eventos_asistidos", "comisiones_compradas", "sentimiento_promedio",
    "ultima_actividad", "estatus", "consentimiento_datos",
]
COLS_INTERACCIONES = [
    "id_interaccion", "id_usuario", "timestamp", "canal", "tipo", "texto", "tema",
    "etiquetas", "sentimiento", "idioma", "pais", "estado", "ciudad", "dispositivo",
    "longitud_texto", "reacciones_recibidas",
]
GEO_USUARIOS = ["pais", "estado", "ciudad", "latitud", "longitud", "zona_horaria"]
GEO_INTERACCIONES = ["pais", "estado", "ciudad"]

# Valores que se consideran "vacío" (se comparan en minúsculas y sin espacios)
NULOS = {"", "null", "none", "nan", "n/a", "na", "nil", "-", "--", "sin dato", "undefined"}
NULOS_TEXTO = {""}  # en 'texto' solo la cadena vacía cuenta como nulo

ALIAS_UNICO = True  # la actividad pide eliminar alias repetidos
ESTATUS_VALIDOS = {"activo", "en_riesgo", "inactivo"}
TOKENS_VERDADERO = {"true", "1", "si", "s", "yes", "y", "verdadero", "t"}
TOKENS_FALSO = {"false", "0", "no", "n", "falso", "f"}

REQ_USUARIOS = [
    "id_usuario", "alias", "fecha_ingreso", "rango_edad", "especie_fursona",
    "interes_principal", "plataforma_principal", "es_artista", "mensajes_30d",
    "reacciones_30d", "eventos_asistidos", "comisiones_compradas",
    "sentimiento_promedio", "ultima_actividad", "estatus", "consentimiento_datos",
]
REQ_INTERACCIONES = [
    "id_interaccion", "id_usuario", "timestamp", "canal", "tipo", "tema",
    "sentimiento", "idioma", "dispositivo", "longitud_texto", "reacciones_recibidas",
]
ENTEROS_U = ["mensajes_30d", "reacciones_30d", "eventos_asistidos", "comisiones_compradas"]
ENTEROS_I = ["longitud_texto", "reacciones_recibidas"]
RANGOS_U = {"sentimiento_promedio": (-1, 1), "latitud": (-90, 90), "longitud": (-180, 180)}
RANGOS_I = {"sentimiento": (-1, 1)}
LONG_U = {
    "id_usuario": 20, "alias": 50, "pais": 60, "estado": 60, "ciudad": 80,
    "zona_horaria": 50, "rango_edad": 20, "especie_fursona": 50,
    "interes_principal": 60, "plataforma_principal": 40, "estatus": 20,
}
LONG_I = {
    "id_interaccion": 20, "id_usuario": 20, "canal": 40, "tipo": 30, "tema": 60,
    "idioma": 10, "pais": 60, "estado": 60, "ciudad": 80, "dispositivo": 30,
}

MOTIVO_HUERFANO = "FK id_usuario inexistente en el padrón depurado"
MOTIVO_HUERFANO_DESCARTADO = "FK id_usuario apunta a un usuario eliminado o rechazado"


# ----------------------------------------------------------------------------
# Utilidades
# ----------------------------------------------------------------------------
def sin_acentos(texto):
    return "".join(c for c in unicodedata.normalize("NFD", texto) if unicodedata.category(c) != "Mn")


def clave(texto):
    """Clave de comparación: sin acentos, minúsculas y espacios colapsados."""
    return re.sub(r"\s+", " ", sin_acentos(str(texto))).strip().casefold()


def a_objeto(serie):
    """Serie de objetos con None (no NaN) como marcador de nulo."""
    serie = serie.astype(object)
    return serie.where(serie.notna(), None)


def py(valor):
    """Convierte cualquier valor de pandas/numpy a un tipo nativo de Python."""
    if valor is None:
        return None
    try:
        if pd.isna(valor):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(valor, np.generic):
        return valor.item()
    if isinstance(valor, pd.Timestamp):
        return valor.to_pydatetime()
    return valor


def sha256(ruta):
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for bloque in iter(lambda: f.read(65536), b""):
            h.update(bloque)
    return h.hexdigest()


def titulo(texto):
    print("\n" + "=" * 70)
    print(texto)
    print("=" * 70)


def leer_csv(ruta, columnas, nombre):
    if not Path(ruta).exists():
        sys.exit(f"No se encontró el archivo {ruta}")
    df = pd.read_csv(ruta, dtype=str, keep_default_na=False, encoding="utf-8-sig")
    df.columns = [c.strip().lower() for c in df.columns]
    faltan = [c for c in columnas if c not in df.columns]
    if faltan:
        sys.exit(f"{nombre}: faltan las columnas {faltan}. Columnas encontradas: {list(df.columns)}")
    extras = [c for c in df.columns if c not in columnas]
    df = df[columnas].astype(object).copy()
    df.insert(0, "_fila", np.arange(2, len(df) + 2))  # número de línea en el CSV
    return df, extras


def es_vacio(v, tokens=NULOS):
    return v is None or str(v).strip().lower() in tokens


def conteo_vacios(df, columnas):
    return {c: int(df[c].map(es_vacio).sum()) for c in columnas}


def ocultar_geo(df, columnas_geo):
    """Copia para archivos de auditoría: nunca llevan geografía."""
    df = df.copy()
    for c in columnas_geo:
        if c in df.columns:
            df[c] = None
    return df


def a_bool(v):
    if v is None:
        return None
    t = clave(v)
    if t in TOKENS_VERDADERO:
        return True
    if t in TOKENS_FALSO:
        return False
    return None


def a_si_no(v):
    b = a_bool(v)
    return None if b is None else ("si" if b else "no")


def parse_fecha(serie):
    """Fechas DD/MM/YYYY (formato de la fuente) y, como respaldo, ISO u otros."""
    out = pd.to_datetime(serie, format="%d/%m/%Y", errors="coerce")
    alt = pd.to_datetime(serie, format="mixed", errors="coerce", dayfirst=True, utc=True).dt.tz_localize(None)
    out = out.fillna(alt)
    return out, serie.notna() & out.isna()


def parse_timestamp(serie):
    """Marcas ISO-8601 con cualquier desfase horario, convertidas a UTC."""
    ts = pd.to_datetime(serie, format="ISO8601", errors="coerce", utc=True)
    alt = pd.to_datetime(serie, format="mixed", errors="coerce", dayfirst=True, utc=True)
    ts = ts.fillna(alt).dt.tz_localize(None)
    texto = serie.astype(object).where(serie.notna(), "").astype(str)
    con_offset = texto.str.contains(r"[+-]\d{2}:?\d{2}$", regex=True) & ~texto.str.contains(
        r"(?:\+00:?00|-00:?00|Z)$", regex=True, case=False
    )
    return ts, serie.notna() & ts.isna(), int(con_offset.sum())


def separar_etiquetas(v):
    if v is None:
        return []
    vistas = []
    for t in str(v).split("|"):
        t = re.sub(r"\s+", " ", t).strip().casefold()
        if t and t not in vistas:
            vistas.append(t)
    return vistas


def colapsar(v):
    return re.sub(r"\s+", " ", v) if isinstance(v, str) else v


# ----------------------------------------------------------------------------
# ETAPA 1 · Eliminación de duplicados
# ----------------------------------------------------------------------------
def etapa1_duplicados(df, col_id, usar_alias):
    """Quita filas repetidas por (a) fila idéntica, (b) identificador y (c) alias."""
    quitados = []
    conteo = {}

    m = df.drop(columns="_fila").duplicated(keep="first")
    conteo["duplicados_exactos"] = int(m.sum())
    quitados.append(df[m].assign(motivo_duplicado="fila exactamente repetida"))
    df = df[~m]

    kid = df[col_id].map(lambda v: "" if v is None else str(v).strip().upper())
    m = (kid != "") & kid.duplicated(keep="first")
    conteo["duplicados_por_id"] = int(m.sum())
    quitados.append(df[m].assign(motivo_duplicado=f"{col_id} repetido"))
    df = df[~m]

    conteo["duplicados_por_alias"] = 0
    if usar_alias:
        kal = df["alias"].map(lambda v: "" if v is None else clave(v))
        m = (kal != "") & kal.duplicated(keep="first")
        conteo["duplicados_por_alias"] = int(m.sum())
        quitados.append(df[m].assign(motivo_duplicado="alias repetido"))
        df = df[~m]

    removidos = pd.concat(quitados, ignore_index=True) if quitados else pd.DataFrame()
    return df.reset_index(drop=True), removidos, conteo


# ----------------------------------------------------------------------------
# ETAPA 2 · Normalización de vacíos y nulos
# ----------------------------------------------------------------------------
def etapa2_nulos(df, columnas):
    """Recorta espacios y convierte vacíos y marcadores de nulo en NULL real."""
    convertidos = {}
    transformado = pd.Series(False, index=df.index)
    for c in columnas:
        tokens = NULOS_TEXTO if c == "texto" else NULOS
        antes = df[c]

        def limpiar(v, tokens=tokens):
            if v is None:
                return None
            s = str(v).strip()
            return None if s.lower() in tokens else s

        nuevo = a_objeto(antes.map(limpiar))
        a_nulo = nuevo.isna() & antes.notna()
        cambio_espacios = nuevo.notna() & (nuevo != antes)
        convertidos[c] = int(a_nulo.sum())
        transformado |= a_nulo | cambio_espacios
        df[c] = nuevo
    return df, convertidos, transformado


# ----------------------------------------------------------------------------
# ETAPA 3 · Estandarización de fechas, categorías y formatos
# ----------------------------------------------------------------------------
def _normalizar_texto(df, columnas, transformado):
    for c in columnas:
        nuevo = a_objeto(df[c].map(colapsar))
        transformado |= nuevo.notna() & (nuevo != df[c])
        df[c] = nuevo


def _codigo(v):
    return None if v is None else re.sub(r"[\s\-]+", "_", sin_acentos(str(v)).strip().lower())


def etapa3_usuarios(df, transformado):
    invalidos = {}
    _normalizar_texto(df, [c for c in COLS_USUARIOS if c not in ("fecha_ingreso", "ultima_actividad")], transformado)

    for c, f in (("id_usuario", lambda v: v.upper() if isinstance(v, str) else v), ("estatus", _codigo)):
        nuevo = a_objeto(df[c].map(f))
        transformado |= nuevo.notna() & (nuevo != df[c])
        df[c] = nuevo

    for c in ("fecha_ingreso", "ultima_actividad"):
        df[c], invalidos[c] = parse_fecha(df[c])

    bruto = df["es_artista"]
    df["es_artista"] = a_objeto(bruto.map(a_bool))
    invalidos["es_artista"] = bruto.notna() & df["es_artista"].isna()

    bruto = df["consentimiento_datos"]
    df["consentimiento_datos"] = a_objeto(bruto.map(a_si_no))
    invalidos["consentimiento_datos"] = bruto.notna() & df["consentimiento_datos"].isna()
    return df, invalidos


def etapa3_interacciones(df, transformado):
    invalidos = {}
    _normalizar_texto(df, [c for c in COLS_INTERACCIONES if c not in ("timestamp", "etiquetas", "texto")], transformado)

    for c, f in (
        ("id_interaccion", lambda v: v.upper() if isinstance(v, str) else v),
        ("id_usuario", lambda v: v.upper() if isinstance(v, str) else v),
        ("tipo", _codigo),
        ("idioma", lambda v: None if v is None else v.strip().lower()),
    ):
        nuevo = a_objeto(df[c].map(f))
        transformado |= nuevo.notna() & (nuevo != df[c])
        df[c] = nuevo

    df["timestamp"], invalidos["timestamp"], desfase = parse_timestamp(df["timestamp"])

    listas = df["etiquetas"].map(separar_etiquetas)
    transformado |= df["etiquetas"].notna() & (df["etiquetas"] != listas.map(lambda x: "|".join(x) if x else None))
    df["etiquetas"] = listas
    return df, invalidos, desfase


def canon_conjunto(series, transformado_list):
    """Unifica variantes de escritura (mayúsculas, acentos, espacios) de un mismo
    valor, entre una o varias columnas, usando la grafía más frecuente."""
    todos = pd.concat([s.dropna() for s in series], ignore_index=True)
    if todos.empty:
        return series, 0
    claves = todos.map(clave)
    preferido = todos.groupby(claves.values).agg(lambda x: x.value_counts().idxmax())
    cambios = 0
    nuevas = []
    for s, transformado in zip(series, transformado_list):
        nuevo = s.copy()
        nn = s.notna()
        nuevo[nn] = s[nn].map(lambda v: preferido[clave(v)])
        cambiado = nn & (nuevo != s)
        cambios += int(cambiado.sum())
        transformado |= cambiado
        nuevas.append(a_objeto(nuevo))
    return nuevas, cambios


def unificar_categorias(u, i, tu, ti):
    """Aplica la unificación de categorías dentro de cada archivo y entre ambos."""
    cambios = {}
    grupos = [
        ("pais", [(u, "pais"), (i, "pais")]),
        ("estado", [(u, "estado"), (i, "estado")]),
        ("ciudad", [(u, "ciudad"), (i, "ciudad")]),
        ("plataforma", [(u, "plataforma_principal"), (i, "canal")]),
        ("rango_edad", [(u, "rango_edad")]),
        ("especie_fursona", [(u, "especie_fursona")]),
        ("interes_principal", [(u, "interes_principal")]),
        ("tema", [(i, "tema")]),
        ("dispositivo", [(i, "dispositivo")]),
    ]
    marcas = {id(u): tu, id(i): ti}
    for nombre, miembros in grupos:
        nuevas, n = canon_conjunto([df[col] for df, col in miembros], [marcas[id(df)] for df, _ in miembros])
        for (df, col), s in zip(miembros, nuevas):
            df[col] = s
        cambios[nombre] = n
    return cambios


# ----------------------------------------------------------------------------
# ETAPA 4 · Validación estricta de tipos de datos
# ----------------------------------------------------------------------------
def _validar(df, requeridas, enteros, rangos, longitudes, invalidos, extra=None):
    fallos = []
    for c in requeridas:
        ya_invalido = invalidos.get(c, pd.Series(False, index=df.index))
        fallos.append((f"{c} obligatorio vacío", df[c].isna() & ~ya_invalido))
    for c, m in invalidos.items():
        fallos.append((f"{c} con formato inválido", m))
    for c in enteros:
        presente = df[c].notna()
        num = pd.to_numeric(df[c], errors="coerce")
        ok = num.between(0, 2_147_483_647) & (num == num.round())
        ok = ok.fillna(False)
        fallos.append((f"{c} no es un entero >= 0", presente & ~ok))
        # Los valores válidos pasan a entero; los inválidos conservan el original para la evidencia
        df[c] = pd.Series([int(n) if o else orig for n, o, orig in zip(num, ok, df[c])],
                          index=df.index, dtype=object)
    for c, (lo, hi) in rangos.items():
        presente = df[c].notna()
        num = pd.to_numeric(df[c], errors="coerce")
        ok = num.between(lo, hi).fillna(False)
        fallos.append((f"{c} no es decimal entre {lo} y {hi}", presente & ~ok))
        df[c] = pd.Series([float(n) if o else orig for n, o, orig in zip(num, ok, df[c])],
                          index=df.index, dtype=object)
    for c, n in longitudes.items():
        fallos.append((f"{c} excede VARCHAR({n})", df[c].notna() & (df[c].astype(str).str.len() > n)))
    if extra:
        fallos.extend(extra(df))

    motivos = pd.Series("", index=df.index, dtype=object)
    resumen = {}
    for texto, mascara in fallos:
        mascara = mascara.fillna(False).astype(bool)
        n = int(mascara.sum())
        if n:
            resumen[texto] = n
            motivos = motivos.where(~mascara, motivos + texto + "; ")
    rechazo = motivos != ""
    rechazados = df[rechazo].assign(motivo=motivos[rechazo].str.rstrip("; "))
    return df[~rechazo].copy(), rechazados, resumen


def etapa4_validar_usuarios(df, invalidos):
    def extra(d):
        return [("estatus fuera de dominio", d["estatus"].notna() & ~d["estatus"].isin(ESTATUS_VALIDOS))]

    return _validar(df, REQ_USUARIOS, ENTEROS_U, RANGOS_U, LONG_U, invalidos, extra)


def etapa4_validar_interacciones(df, invalidos):
    return _validar(df, REQ_INTERACCIONES, ENTEROS_I, RANGOS_I, LONG_I, invalidos)


# ----------------------------------------------------------------------------
# ETAPA 5 · Verificación de referencias (huérfanos a cuarentena)
# ----------------------------------------------------------------------------
def _payload(fila):
    """Respaldo JSON de la fila original. Nunca incluye ciudad, estado ni país."""
    datos = {}
    for c in COLS_INTERACCIONES:
        if c in GEO_INTERACCIONES:
            continue
        v = py(fila.get(c))
        if c == "etiquetas":
            v = "|".join(v) if isinstance(v, list) and v else None
        elif isinstance(v, datetime):
            v = v.strftime("%Y-%m-%d %H:%M:%S")
        datos[c] = v
    return json.dumps(datos, ensure_ascii=False, default=str)


def etapa5_referencias(inter, ids_usuarios, ids_descartados, fecha):
    """Separa las interacciones cuyo id_usuario no existe en el padrón depurado."""
    huerfano = ~inter["id_usuario"].isin(ids_usuarios)
    h = inter[huerfano]
    filas = []
    for _, fila in h.iterrows():
        motivo = MOTIVO_HUERFANO_DESCARTADO if fila["id_usuario"] in ids_descartados else MOTIVO_HUERFANO
        filas.append({
            "id_interaccion": fila["id_interaccion"],
            "id_usuario_reportado": fila["id_usuario"],
            "motivo_rechazo": motivo,
            "payload_original": _payload(fila),
            "fecha_registro": fecha,
        })
    cuarentena = pd.DataFrame(filas, columns=[
        "id_interaccion", "id_usuario_reportado", "motivo_rechazo", "payload_original", "fecha_registro"])
    return inter[~huerfano].copy(), cuarentena


# ----------------------------------------------------------------------------
# ETAPA 6 · Eliminación de geografía no autorizada
# ----------------------------------------------------------------------------
def etapa6_privacidad(usuarios, inter, tu, ti):
    """consentimiento_datos = 'no' => se anulan ciudad, estado, país, coordenadas y zona horaria."""
    no = usuarios["consentimiento_datos"] == "no"
    con_dato = no & usuarios[GEO_USUARIOS].notna().any(axis=1)
    campos_con_dato = [c for c in GEO_USUARIOS if (no & usuarios[c].notna()).any()]

    ejemplo = None
    if con_dato.any():
        fila = usuarios[con_dato].iloc[0]
        ejemplo_campos = [c for c in GEO_USUARIOS if pd.notna(fila[c])]
    usuarios.loc[no, GEO_USUARIOS] = None
    if con_dato.any():
        despues = usuarios.loc[fila.name]
        ejemplo = {
            "descripcion": "Usuario con consentimiento_datos = 'no' tras la depuración. "
                           "Los valores geográficos originales no se reproducen aquí.",
            "id_usuario": py(despues["id_usuario"]),
            "campos_geograficos_con_dato_antes": ejemplo_campos,
            "registro_depurado": {c: (py(despues[c]).strftime("%Y-%m-%d") if isinstance(py(despues[c]), datetime)
                                      else py(despues[c])) for c in COLS_USUARIOS},
        }
    tu |= con_dato

    ids_no = set(usuarios.loc[no, "id_usuario"])
    en_no = inter["id_usuario"].isin(ids_no)
    con_dato_i = en_no & inter[GEO_INTERACCIONES].notna().any(axis=1)
    inter.loc[en_no, GEO_INTERACCIONES] = None
    ti |= con_dato_i

    resumen = {
        "usuarios_sin_consentimiento": int(no.sum()),
        "usuarios_sin_consentimiento_con_datos_geograficos_antes": int(con_dato.sum()),
        "campos_geograficos_anulados": campos_con_dato,
        "interacciones_validas_de_usuarios_sin_consentimiento": int(en_no.sum()),
        "interacciones_con_geografia_anulada": int(con_dato_i.sum()),
    }
    return usuarios, inter, resumen, ejemplo


# ----------------------------------------------------------------------------
# Catálogo de etiquetas (resuelve el campo multivaluado, relación N:M)
# ----------------------------------------------------------------------------
def construir_etiquetas(i):
    etiquetas = sorted({t for lista in i["etiquetas"] for t in lista})
    etq_id = {t: n for n, t in enumerate(etiquetas, 1)}
    cat = {"etiquetas": pd.DataFrame({"id_etiqueta": list(etq_id.values()), "nombre": list(etq_id.keys())})}
    pares = [{"id_interaccion": fila["id_interaccion"], "id_etiqueta": etq_id[t]}
             for _, fila in i.iterrows() for t in fila["etiquetas"]]
    cat["interaccion_etiquetas"] = pd.DataFrame(pares, columns=["id_interaccion", "id_etiqueta"])
    return cat


# ----------------------------------------------------------------------------
# ETAPA 7 · Generación de archivos depurados
# ----------------------------------------------------------------------------
def _fmt_usuarios(u):
    d = u[COLS_USUARIOS].copy()
    d["fecha_ingreso"] = d["fecha_ingreso"].dt.strftime("%Y-%m-%d")
    d["ultima_actividad"] = d["ultima_actividad"].dt.strftime("%Y-%m-%d")
    d["es_artista"] = d["es_artista"].map(lambda b: None if b is None or pd.isna(b) else str(bool(b)).lower())
    for c in ENTEROS_U:
        d[c] = d[c].astype("Int64")
    return d


def _fmt_interacciones(i):
    d = i[COLS_INTERACCIONES].copy()
    d["timestamp"] = d["timestamp"].dt.strftime("%Y-%m-%d %H:%M:%S")
    d["etiquetas"] = d["etiquetas"].map(lambda x: "|".join(x) if x else None)
    for c in ENTEROS_I:
        d[c] = d[c].astype("Int64")
    return d


def etapa7_exportar(salida, u, i, cat, cuarentena, dup_u, dup_i, rech_u, rech_i, bitacora, auditoria, calidad, ejemplo):
    salida.mkdir(parents=True, exist_ok=True)

    def csv(df, nombre):
        df.to_csv(salida / nombre, index=False, encoding="utf-8")

    csv(_fmt_usuarios(u), "usuarios_depurados.csv")
    csv(_fmt_interacciones(i), "interacciones_depuradas.csv")
    for nombre, df in cat.items():
        csv(df, f"{nombre}.csv")
    csv(cuarentena, "cuarentena_interacciones.csv")

    # Archivos de auditoría: sin geografía, porque el consentimiento puede ser 'no' o desconocido
    csv(ocultar_geo(dup_u, GEO_USUARIOS), "duplicados_eliminados_usuarios.csv")
    csv(ocultar_geo(dup_i, GEO_INTERACCIONES).assign(etiquetas=lambda d: d["etiquetas"]), "duplicados_eliminados_interacciones.csv")
    csv(ocultar_geo(rech_u, GEO_USUARIOS), "rechazados_usuarios.csv")
    csv(ocultar_geo(rech_i, GEO_INTERACCIONES), "rechazados_interacciones.csv")

    csv(bitacora, "bitacora_etl.csv")
    csv(calidad, "calidad_antes_despues.csv")
    with open(salida / "auditoria_etl.json", "w", encoding="utf-8") as f:
        json.dump(auditoria, f, ensure_ascii=False, indent=2, default=str)
    with open(salida / "ejemplo_anonimizado.json", "w", encoding="utf-8") as f:
        json.dump(ejemplo or {"descripcion": "No hubo usuarios sin consentimiento con datos geográficos."},
                  f, ensure_ascii=False, indent=2, default=str)
    return sorted(p.name for p in salida.iterdir())


# ----------------------------------------------------------------------------
# ETAPA 8 · Carga en TiDB Cloud
# ----------------------------------------------------------------------------
TABLAS_BORRADO = [
    "interaccion_etiquetas", "interacciones", "usuarios", "etiquetas", "cuarentena_interacciones",
]
CONSULTAS_CONTEO = [
    "usuarios", "interacciones", "etiquetas", "interaccion_etiquetas",
    "cuarentena_interacciones", "bitacora_etl",
]


def _filas(df, columnas):
    return [tuple(py(v) for v in fila) for fila in df[columnas].itertuples(index=False, name=None)]


def _insertar(cur, tabla, columnas, filas, lote=500):
    if not filas:
        return 0
    cols = ", ".join(f"`{c}`" for c in columnas)
    marcas = ", ".join(["%s"] * len(columnas))
    sql = f"INSERT INTO `{tabla}` ({cols}) VALUES ({marcas})"
    for k in range(0, len(filas), lote):
        cur.executemany(sql, filas[k:k + lote])
    return len(filas)


def _conectar():
    import pymysql

    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass
    faltan = [v for v in ("TIDB_HOST", "TIDB_USER", "TIDB_PASSWORD", "TIDB_DATABASE") if not os.getenv(v)]
    if faltan:
        sys.exit(f"Faltan variables de entorno en .env: {', '.join(faltan)}")
    ca = os.getenv("TIDB_CA_PATH")
    if not ca:
        import certifi
        ca = certifi.where()
    return pymysql.connect(
        host=os.environ["TIDB_HOST"], port=int(os.getenv("TIDB_PORT", "4000")),
        user=os.environ["TIDB_USER"], password=os.environ["TIDB_PASSWORD"],
        database=os.environ["TIDB_DATABASE"], charset="utf8mb4", autocommit=False,
        ssl_ca=ca, ssl_verify_cert=True, ssl_verify_identity=True,
    )


def _sentencias(ruta_sql):
    texto = "\n".join(l for l in Path(ruta_sql).read_text(encoding="utf-8").splitlines()
                      if not l.strip().startswith("--"))
    return [s.strip() for s in texto.split(";") if s.strip()]


def etapa8_cargar(paq, reiniciar, ruta_schema, conectar=_conectar):
    u, i, cat, cuarentena, bitacora = paq["u"], paq["i"], paq["cat"], paq["cuarentena"], paq["bitacora"]
    conn = conectar()
    try:
        cur = conn.cursor()
        for sentencia in _sentencias(ruta_schema):
            cur.execute(sentencia)
        print("  Esquema verificado/creado (schema.sql).")

        if reiniciar:
            for t in TABLAS_BORRADO:
                cur.execute(f"DELETE FROM `{t}`")
            print("  Tablas vaciadas (--reiniciar). La bitácora conserva el historial.")
        else:
            for t in ("usuarios", "interacciones"):
                cur.execute(f"SELECT COUNT(*) FROM `{t}`")
                if cur.fetchone()[0] > 0:
                    sys.exit(f"La tabla {t} ya tiene datos. Usa --reiniciar para volver a cargar.")

        _insertar(cur, "etiquetas", ["id_etiqueta", "nombre"], _filas(cat["etiquetas"], ["id_etiqueta", "nombre"]))

        ud = _fmt_usuarios(u)
        ud["es_artista"] = ud["es_artista"].map(lambda b: None if b is None else int(b == "true"))
        _insertar(cur, "usuarios", COLS_USUARIOS, _filas(ud, COLS_USUARIOS))

        cols_i = [c for c in COLS_INTERACCIONES if c != "etiquetas"]
        _insertar(cur, "interacciones", cols_i, _filas(_fmt_interacciones(i), cols_i))
        _insertar(cur, "interaccion_etiquetas", ["id_interaccion", "id_etiqueta"],
                  _filas(cat["interaccion_etiquetas"], ["id_interaccion", "id_etiqueta"]))

        for _, fila in bitacora.iterrows():
            cur.execute(
                "INSERT INTO `bitacora_etl` (`fecha_ejecucion`, `fuente_archivo`, `registros_recibidos`, "
                "`registros_aceptados`, `registros_transformados`, `registros_rechazados`) VALUES (%s,%s,%s,%s,%s,%s)",
                (py(fila["fecha_ejecucion"]), fila["fuente_archivo"], int(fila["registros_recibidos"]),
                 int(fila["registros_aceptados"]), int(fila["registros_transformados"]), int(fila["registros_rechazados"])))

        cols_q = ["id_interaccion", "id_usuario_reportado", "motivo_rechazo", "payload_original", "fecha_registro"]
        _insertar(cur, "cuarentena_interacciones", cols_q, _filas(cuarentena, cols_q))
        conn.commit()

        conteos = {}
        for t in CONSULTAS_CONTEO:
            cur.execute(f"SELECT COUNT(*) FROM `{t}`")
            conteos[t] = int(cur.fetchone()[0])
        cur.execute(
            "SELECT COUNT(*), COALESCE(SUM(pais IS NOT NULL),0), COALESCE(SUM(estado IS NOT NULL),0), "
            "COALESCE(SUM(ciudad IS NOT NULL),0), COALESCE(SUM(latitud IS NOT NULL),0), "
            "COALESCE(SUM(longitud IS NOT NULL),0), COALESCE(SUM(zona_horaria IS NOT NULL),0) "
            "FROM usuarios WHERE consentimiento_datos = 'no'")
        r = cur.fetchone()
        cur.execute(
            "SELECT COUNT(*), COALESCE(SUM(i.pais IS NOT NULL OR i.estado IS NOT NULL OR i.ciudad IS NOT NULL),0) "
            "FROM interacciones i JOIN usuarios u ON u.id_usuario = i.id_usuario WHERE u.consentimiento_datos = 'no'")
        ri = cur.fetchone()
        privacidad = {
            "usuarios_sin_consentimiento": int(r[0]), "con_pais": int(r[1]), "con_estado": int(r[2]),
            "con_ciudad": int(r[3]), "con_latitud": int(r[4]), "con_longitud": int(r[5]),
            "con_zona_horaria": int(r[6]),
            "interacciones_de_esos_usuarios": int(ri[0]), "interacciones_con_geografia": int(ri[1]),
        }
        return conteos, privacidad
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


# ----------------------------------------------------------------------------
# Orquestación
# ----------------------------------------------------------------------------
def calidad_tabla(raw_u, raw_i, u_fin, i_fin, vac_u, vac_i, orf_antes, geo_antes, rech_u, rech_i, dup_u, dup_i):
    def dups(df, col):
        k = df[col].map(lambda v: "" if v is None else str(v).strip().upper())
        return int(((k != "") & k.duplicated(keep="first")).sum())

    filas = [
        ("Filas", len(raw_u), len(u_fin), len(raw_i), len(i_fin)),
        ("Celdas vacías o con marcador de nulo", sum(vac_u.values()), int(u_fin[COLS_USUARIOS].isna().sum().sum()),
         sum(vac_i.values()), int(i_fin[COLS_INTERACCIONES].isna().sum().sum())),
        ("Identificadores duplicados", dups(raw_u, "id_usuario"), 0, dups(raw_i, "id_interaccion"), 0),
        ("Interacciones sin usuario en el padrón", "no aplica", "no aplica", orf_antes, 0),
        ("Usuarios sin consentimiento con datos geográficos", geo_antes, 0, "no aplica", "no aplica"),
        ("Filas rechazadas o eliminadas", "no aplica", len(rech_u) + len(dup_u), "no aplica", len(rech_i) + len(dup_i)),
    ]
    return pd.DataFrame(filas, columns=["indicador", "usuarios_antes", "usuarios_despues",
                                        "interacciones_antes", "interacciones_despues"])


def main():
    ap = argparse.ArgumentParser(description="ETL Community 360 · Fase 2")
    ap.add_argument("--usuarios", default="comunidad_virtual_usuarios.csv")
    ap.add_argument("--interacciones", default="comunidad_virtual_interacciones_1000.csv")
    ap.add_argument("--salida", default="depurados")
    ap.add_argument("--schema", default=str(Path(__file__).with_name("schema.sql")))
    ap.add_argument("--cargar", action="store_true", help="ejecuta también la etapa 8 (carga en la nube)")
    ap.add_argument("--reiniciar", action="store_true", help="vacía las tablas antes de cargar")
    a = ap.parse_args()

    fecha = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    aud = {"fecha_ejecucion_utc": fecha.isoformat(sep=" "), "archivos": {}}

    titulo("Lectura de los archivos originales")
    raw_u, extra_u = leer_csv(a.usuarios, COLS_USUARIOS, "usuarios")
    raw_i, extra_i = leer_csv(a.interacciones, COLS_INTERACCIONES, "interacciones")
    aud["archivos"] = {
        Path(a.usuarios).name: {"filas": len(raw_u), "sha256": sha256(a.usuarios), "columnas_extra_ignoradas": extra_u},
        Path(a.interacciones).name: {"filas": len(raw_i), "sha256": sha256(a.interacciones), "columnas_extra_ignoradas": extra_i},
    }
    print(f"  usuarios: {len(raw_u)} filas | interacciones: {len(raw_i)} filas")
    if extra_u or extra_i:
        print(f"  Aviso: columnas no previstas que se ignoran -> usuarios {extra_u}, interacciones {extra_i}")

    # Fotografía "antes" para el resumen de calidad
    vac_u = conteo_vacios(raw_u, COLS_USUARIOS)
    vac_i = conteo_vacios(raw_i, COLS_INTERACCIONES)
    ids_raw = set(raw_u["id_usuario"].dropna().map(lambda v: str(v).strip().upper()))
    orf_antes = int((~raw_i["id_usuario"].map(lambda v: "" if v is None else str(v).strip().upper()).isin(ids_raw)).sum())
    consent_raw = raw_u["consentimiento_datos"].map(a_si_no)
    geo_antes = int(((consent_raw == "no") & raw_u[GEO_USUARIOS].map(lambda v: not es_vacio(v)).any(axis=1)).sum())

    # ETAPA 1
    titulo("[1/8] Eliminación de duplicados")
    u, dup_u, c1u = etapa1_duplicados(raw_u, "id_usuario", ALIAS_UNICO)
    i, dup_i, c1i = etapa1_duplicados(raw_i, "id_interaccion", False)
    print(f"  usuarios: {c1u}\n  interacciones: {c1i}")

    # ETAPA 2
    titulo("[2/8] Normalización de vacíos y nulos")
    u, c2u, tu = etapa2_nulos(u, COLS_USUARIOS)
    i, c2i, ti = etapa2_nulos(i, COLS_INTERACCIONES)
    print(f"  usuarios: {sum(c2u.values())} celdas pasaron a NULL | interacciones: {sum(c2i.values())}")

    # ETAPA 3
    titulo("[3/8] Estandarización de fechas, categorías y formatos")
    u, inv_u = etapa3_usuarios(u, tu)
    i, inv_i, desfase = etapa3_interacciones(i, ti)
    c3 = unificar_categorias(u, i, tu, ti)
    listas = i["etiquetas"]
    stats_etq = {
        "interacciones_con_etiquetas": int((listas.map(len) > 0).sum()),
        "interacciones_con_varias_etiquetas": int((listas.map(len) > 1).sum()),
        "interacciones_sin_etiquetas": int((listas.map(len) == 0).sum()),
        "etiquetas_distintas": sorted({t for x in listas for t in x}),
    }
    print(f"  variantes de escritura unificadas: {c3}")
    print(f"  marcas de tiempo con desfase distinto de UTC convertidas: {desfase}")
    print(f"  etiquetas: {stats_etq['interacciones_con_varias_etiquetas']} interacciones con varias, "
          f"{len(stats_etq['etiquetas_distintas'])} etiquetas distintas")

    # ETAPA 4
    titulo("[4/8] Validación de tipos de datos")
    u_ok, rech_u, c4u = etapa4_validar_usuarios(u, inv_u)
    i_ok, rech_i, c4i = etapa4_validar_interacciones(i, inv_i)
    print(f"  usuarios rechazados: {len(rech_u)} {c4u}\n  interacciones rechazadas: {len(rech_i)} {c4i}")
    estatus_vistos = sorted(set(u["estatus"].dropna()))
    if set(estatus_vistos) - ESTATUS_VALIDOS:
        print(f"  Aviso: valores de estatus fuera de {sorted(ESTATUS_VALIDOS)}: {sorted(set(estatus_vistos) - ESTATUS_VALIDOS)}")

    # ETAPA 5
    titulo("[5/8] Verificación de referencias usuario-interacción")
    descartados = set(dup_u["id_usuario"].dropna().map(lambda v: str(v).strip().upper())) | set(rech_u["id_usuario"].dropna())
    ids_validos = set(u_ok["id_usuario"])
    i_ok, cuarentena = etapa5_referencias(i_ok, ids_validos, descartados - ids_validos, fecha)
    # Interacciones inválidas con ambos identificadores también se documentan en cuarentena
    extra_q = rech_i[rech_i["id_interaccion"].notna() & rech_i["id_usuario"].notna()]
    q_extra = pd.DataFrame({
        "id_interaccion": extra_q["id_interaccion"], "id_usuario_reportado": extra_q["id_usuario"],
        "motivo_rechazo": extra_q["motivo"].str.slice(0, 120),
        "payload_original": [_payload(f) for _, f in extra_q.iterrows()], "fecha_registro": fecha})
    q_extra = q_extra[~q_extra["id_interaccion"].isin(set(cuarentena["id_interaccion"]))]
    q_extra = q_extra.drop_duplicates(subset="id_interaccion")
    cuarentena = pd.concat([cuarentena, q_extra], ignore_index=True)
    n_huerfanos = int((cuarentena["motivo_rechazo"].isin([MOTIVO_HUERFANO, MOTIVO_HUERFANO_DESCARTADO])).sum())
    print(f"  huérfanos a cuarentena: {n_huerfanos} | cuarentena total: {len(cuarentena)} | interacciones válidas: {len(i_ok)}")

    # ETAPA 6
    titulo("[6/8] Eliminación de información geográfica no autorizada")
    u_ok, i_ok, c6, ejemplo = etapa6_privacidad(u_ok, i_ok, tu, ti)
    print(f"  {c6}")

    # Catálogos
    cat = construir_etiquetas(i_ok)

    # Bitácora y auditoría
    rechazados_u = len(rech_u) + len(dup_u)
    rechazados_i = len(i) - len(i_ok) - 0  # inválidas + huérfanas (calculado abajo con precisión)
    rechazados_i = len(raw_i) - len(i_ok)
    bitacora = pd.DataFrame([
        {"fecha_ejecucion": fecha, "fuente_archivo": Path(a.usuarios).name, "registros_recibidos": len(raw_u),
         "registros_aceptados": len(u_ok), "registros_transformados": int(tu.loc[u_ok.index].sum()) if len(u_ok) else 0,
         "registros_rechazados": rechazados_u},
        {"fecha_ejecucion": fecha, "fuente_archivo": Path(a.interacciones).name, "registros_recibidos": len(raw_i),
         "registros_aceptados": len(i_ok), "registros_transformados": int(ti.loc[i_ok.index].sum()) if len(i_ok) else 0,
         "registros_rechazados": rechazados_i},
    ])
    aud["usuarios"] = {
        "registros_leidos": len(raw_u), **c1u, "valores_vacios_normalizados": sum(c2u.values()),
        "vacios_normalizados_por_columna": c2u, "rechazados_por_tipo_o_formato": len(rech_u),
        "detalle_rechazos": c4u, "registros_finales": len(u_ok), **c6,
    }
    aud["interacciones"] = {
        "registros_leidos": len(raw_i), **c1i, "valores_vacios_normalizados": sum(c2i.values()),
        "vacios_normalizados_por_columna": c2i, "rechazados_por_tipo_o_formato": len(rech_i),
        "detalle_rechazos": c4i, "huerfanos_a_cuarentena": n_huerfanos,
        "registros_en_cuarentena_total": len(cuarentena), "registros_finales": len(i_ok),
        "marcas_de_tiempo_con_desfase_convertidas": desfase, "etiquetas": stats_etq,
    }
    aud["categorias_unificadas"] = c3
    aud["cuadre"] = {
        "usuarios": f"{len(raw_u)} leídos = {len(u_ok)} aceptados + {rechazados_u} rechazados",
        "interacciones": f"{len(raw_i)} leídas = {len(i_ok)} aceptadas + {rechazados_i} rechazadas",
    }
    calidad = calidad_tabla(raw_u, raw_i, u_ok, i_ok, vac_u, vac_i, orf_antes, geo_antes, rech_u, rech_i, dup_u, dup_i)

    # ETAPA 7
    titulo("[7/8] Generación de archivos depurados")
    archivos = etapa7_exportar(Path(a.salida), u_ok, i_ok, cat, cuarentena, dup_u, dup_i, rech_u, rech_i,
                               bitacora, aud, calidad, ejemplo)
    print(f"  Carpeta '{a.salida}': {len(archivos)} archivos")
    for nombre in archivos:
        print(f"   - {nombre}")

    # ETAPA 8
    titulo("[8/8] Carga en la base de datos en la nube")
    if a.cargar:
        paq = {"u": u_ok, "i": i_ok, "cat": cat, "cuarentena": cuarentena, "bitacora": bitacora,
               "archivo_interacciones": Path(a.interacciones).name}
        conteos, privacidad = etapa8_cargar(paq, a.reiniciar, a.schema)
        aud["carga"] = {"conteos_finales": conteos, "verificacion_privacidad": privacidad}
        with open(Path(a.salida) / "auditoria_etl.json", "w", encoding="utf-8") as f:
            json.dump(aud, f, ensure_ascii=False, indent=2, default=str)
        print(f"  Conteos en la nube: {conteos}")
        print(f"  Usuarios sin consentimiento con datos geográficos en la nube: {privacidad}")
    else:
        print("  Omitida (usa --cargar para cargar en la nube).")

    titulo("RESUMEN")
    print(f"  usuarios      : {aud['cuadre']['usuarios']}")
    print(f"  interacciones : {aud['cuadre']['interacciones']}")
    print(f"  usuarios sin consentimiento depurados: {c6['usuarios_sin_consentimiento']}")
    print("  Proceso terminado.")


if __name__ == "__main__":
    main()
