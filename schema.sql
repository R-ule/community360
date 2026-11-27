
CREATE TABLE IF NOT EXISTS usuarios (
  id_usuario VARCHAR(20) NOT NULL,
  alias VARCHAR(50) NOT NULL,
  fecha_ingreso DATE NOT NULL,
  pais VARCHAR(60) NULL,
  estado VARCHAR(60) NULL,
  ciudad VARCHAR(80) NULL,
  latitud DECIMAL(9,6) NULL,
  longitud DECIMAL(9,6) NULL,
  zona_horaria VARCHAR(50) NULL,
  rango_edad VARCHAR(20) NOT NULL,
  especie_fursona VARCHAR(50) NOT NULL,
  interes_principal VARCHAR(60) NOT NULL,
  plataforma_principal VARCHAR(40) NOT NULL,
  es_artista BOOLEAN NOT NULL DEFAULT 0,
  mensajes_30d INT NOT NULL DEFAULT 0,
  reacciones_30d INT NOT NULL DEFAULT 0,
  eventos_asistidos INT NOT NULL DEFAULT 0,
  comisiones_compradas INT NOT NULL DEFAULT 0,
  sentimiento_promedio DECIMAL(4,3) NOT NULL,
  ultima_actividad DATE NOT NULL,
  estatus VARCHAR(20) NOT NULL,
  consentimiento_datos VARCHAR(5) NOT NULL,
  PRIMARY KEY (id_usuario),
  CONSTRAINT ck_usuarios_sentimiento CHECK (sentimiento_promedio BETWEEN -1 AND 1),
  CONSTRAINT ck_usuarios_estatus CHECK (estatus IN ('activo', 'en_riesgo', 'inactivo')),
  CONSTRAINT ck_usuarios_consentimiento CHECK (consentimiento_datos IN ('si', 'no'))
);

CREATE TABLE IF NOT EXISTS interacciones (
  id_interaccion VARCHAR(20) NOT NULL,
  id_usuario VARCHAR(20) NOT NULL,
  `timestamp` TIMESTAMP NOT NULL,
  canal VARCHAR(30) NOT NULL,
  tipo VARCHAR(30) NOT NULL,
  texto TEXT NULL,
  tema VARCHAR(60) NOT NULL,
  sentimiento DECIMAL(4,3) NOT NULL,
  idioma VARCHAR(10) NOT NULL,
  pais VARCHAR(60) NULL,
  estado VARCHAR(60) NULL,
  ciudad VARCHAR(80) NULL,
  dispositivo VARCHAR(30) NOT NULL,
  longitud_texto INT NOT NULL DEFAULT 0,
  reacciones_recibidas INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id_interaccion),
  CONSTRAINT fk_interacciones_usuario FOREIGN KEY (id_usuario) REFERENCES usuarios (id_usuario),
  CONSTRAINT ck_interacciones_sentimiento CHECK (sentimiento BETWEEN -1 AND 1)
);

CREATE TABLE IF NOT EXISTS etiquetas (
  id_etiqueta INT NOT NULL AUTO_INCREMENT,
  nombre VARCHAR(50) NOT NULL,
  PRIMARY KEY (id_etiqueta),
  UNIQUE KEY uq_etiquetas_nombre (nombre)
);

-- ON DELETE CASCADE: en la Fase 5 se borrarán interacciones desde Postman y sus etiquetas deben irse con ellas.
CREATE TABLE IF NOT EXISTS interaccion_etiquetas (
  id_interaccion VARCHAR(20) NOT NULL,
  id_etiqueta INT NOT NULL,
  PRIMARY KEY (id_interaccion, id_etiqueta),
  CONSTRAINT fk_ie_interaccion FOREIGN KEY (id_interaccion) REFERENCES interacciones (id_interaccion) ON DELETE CASCADE,
  CONSTRAINT fk_ie_etiqueta FOREIGN KEY (id_etiqueta) REFERENCES etiquetas (id_etiqueta)
);

-- Tabla de auditoría independiente (sin llaves foráneas), como en el modelo de la Fase 1.
CREATE TABLE IF NOT EXISTS cuarentena_interacciones (
  id_cuarentena INT NOT NULL AUTO_INCREMENT,
  id_interaccion VARCHAR(20) NOT NULL,
  id_usuario_reportado VARCHAR(20) NOT NULL,
  motivo_rechazo VARCHAR(120) NOT NULL,
  payload_original TEXT NOT NULL,
  fecha_registro TIMESTAMP NOT NULL,
  PRIMARY KEY (id_cuarentena),
  UNIQUE KEY uq_cuarentena_interaccion (id_interaccion)
);

CREATE TABLE IF NOT EXISTS bitacora_etl (
  id_ejecucion INT NOT NULL AUTO_INCREMENT,
  fecha_ejecucion TIMESTAMP NOT NULL,
  fuente_archivo VARCHAR(100) NOT NULL,
  registros_recibidos INT NOT NULL,
  registros_aceptados INT NOT NULL,
  registros_transformados INT NOT NULL,
  registros_rechazados INT NOT NULL,
  PRIMARY KEY (id_ejecucion)
);
