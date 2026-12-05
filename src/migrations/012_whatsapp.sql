-- Capturas de WhatsApp como etapa de fotos, y audios (notas de voz) de WhatsApp en la orden
ALTER TABLE orden_fotos DROP CONSTRAINT IF EXISTS orden_fotos_etapa_check;
ALTER TABLE orden_fotos ADD CONSTRAINT orden_fotos_etapa_check
  CHECK (etapa IN ('whatsapp', 'ingreso', 'diagnostico', 'proceso', 'entrega'));

CREATE TABLE IF NOT EXISTS orden_audios (
  id           SERIAL PRIMARY KEY,
  orden_id     INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  datos        BYTEA NOT NULL,
  mime         TEXT NOT NULL DEFAULT 'audio/ogg',
  nombre       TEXT,
  duracion     INTEGER,             -- segundos
  descripcion  TEXT,                -- qué dice el audio (sale en el informe)
  creado_por   INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  creado_en    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orden_audios_orden_idx ON orden_audios (orden_id);
