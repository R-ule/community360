-- Community360 - Fase 3: tabla de cuentas para autenticación
-- Ejecutado automáticamente por: npm run seed

CREATE TABLE IF NOT EXISTS cuentas (
    id_cuenta       INT AUTO_INCREMENT PRIMARY KEY,
    nombre_usuario  VARCHAR(50)  NOT NULL UNIQUE,
    password_hash   VARCHAR(100) NOT NULL,
    rol             VARCHAR(20)  NOT NULL,
    activo          BOOLEAN      NOT NULL DEFAULT 1,
    fecha_creacion  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ultimo_acceso   TIMESTAMP    NULL,
    CONSTRAINT chk_cuentas_rol CHECK (rol IN ('admin', 'analista'))
);
