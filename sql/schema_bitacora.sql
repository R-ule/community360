-- Community360 - Bitácora de cambios: quién creó, modificó o eliminó cada interacción, con los datos de antes y
-- después, para poder deshacerlos. Se crea sola al arrancar la app y con: npm run seed

CREATE TABLE IF NOT EXISTS bitacora_cambios (
    id_cambio       BIGINT AUTO_INCREMENT PRIMARY KEY,
    fecha           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    id_cuenta       INT          NULL,
    usuario         VARCHAR(50)  NOT NULL,
    operacion       VARCHAR(20)  NOT NULL,
    id_interaccion  VARCHAR(20)  NOT NULL,
    antes           TEXT         NULL,
    despues         TEXT         NULL,
    deshace         BIGINT       NULL,
    deshecho_por    BIGINT       NULL,
    INDEX idx_bitacora_fecha (fecha),
    INDEX idx_bitacora_interaccion (id_interaccion),
    CONSTRAINT chk_bitacora_operacion CHECK (operacion IN ('creada', 'modificada', 'eliminada', 'restaurada', 'revertida', 'anulada'))
);
