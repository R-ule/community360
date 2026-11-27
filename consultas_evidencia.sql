 -- Community 360 · Fase 2 · Consultas para las capturas de evidencia
-- Pégalas en el SQL Editor de TiDB Cloud (una por una) y toma captura de cada resultado.

-- CAPTURA 3 · Tablas creadas (deben ser 6)
SHOW TABLES;

-- CAPTURA 4 · Conteo final de registros por tabla
SELECT 'usuarios' AS tabla, COUNT(*) AS registros FROM usuarios
UNION ALL SELECT 'interacciones', COUNT(*) FROM interacciones
UNION ALL SELECT 'etiquetas', COUNT(*) FROM etiquetas
UNION ALL SELECT 'interaccion_etiquetas', COUNT(*) FROM interaccion_etiquetas
UNION ALL SELECT 'cuarentena_interacciones', COUNT(*) FROM cuarentena_interacciones
UNION ALL SELECT 'bitacora_etl', COUNT(*) FROM bitacora_etl;

-- CAPTURA 5 · Privacidad en usuarios: todas las columnas deben dar 0
SELECT COUNT(*) AS usuarios_sin_consentimiento,
       SUM(pais IS NOT NULL)         AS con_pais,
       SUM(estado IS NOT NULL)       AS con_estado,
       SUM(ciudad IS NOT NULL)       AS con_ciudad,
       SUM(latitud IS NOT NULL)      AS con_latitud,
       SUM(longitud IS NOT NULL)     AS con_longitud,
       SUM(zona_horaria IS NOT NULL) AS con_zona_horaria
FROM usuarios
WHERE consentimiento_datos = 'no';

-- CAPTURA 5 (complemento) · Muestra de usuarios sin consentimiento
SELECT id_usuario, alias, consentimiento_datos, pais, estado, ciudad, latitud, longitud, zona_horaria
FROM usuarios
WHERE consentimiento_datos = 'no'
LIMIT 10;

-- CAPTURA 6 · Privacidad en interacciones: la segunda columna debe dar 0
SELECT COUNT(*) AS interacciones_de_usuarios_sin_consentimiento,
       SUM(i.pais IS NOT NULL OR i.estado IS NOT NULL OR i.ciudad IS NOT NULL) AS con_geografia
FROM interacciones i
JOIN usuarios u ON u.id_usuario = i.id_usuario
WHERE u.consentimiento_datos = 'no';

-- CAPTURA 6 (complemento) · La cuarentena no guarda geografía: debe dar 0
SELECT COUNT(*) AS en_cuarentena,
       SUM(payload_original LIKE '%"pais"%'
        OR payload_original LIKE '%"estado"%'
        OR payload_original LIKE '%"ciudad"%') AS con_geografia
FROM cuarentena_interacciones;

-- CAPTURA 7 · Bitácora del proceso
SELECT * FROM bitacora_etl ORDER BY id_ejecucion DESC;

-- CAPTURA 8 · Cuarentena: conteo por motivo (los huérfanos se documentan, no se borran)
SELECT motivo_rechazo, COUNT(*) AS registros
FROM cuarentena_interacciones
GROUP BY motivo_rechazo
ORDER BY registros DESC;

-- Muestra de la cuarentena
SELECT id_interaccion, id_usuario_reportado, motivo_rechazo, payload_original
FROM cuarentena_interacciones
LIMIT 5;
