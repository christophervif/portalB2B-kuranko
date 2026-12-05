-- Evidencias con fecha y constancia de recepción (para informes de reclamo / garantía)
ALTER TABLE orden_fotos  ADD COLUMN IF NOT EXISTS fecha_original TIMESTAMPTZ;      -- cuándo se tomó la foto o la captura
ALTER TABLE orden_audios ADD COLUMN IF NOT EXISTS enviado_en TIMESTAMPTZ;          -- cuándo el cliente envió el audio
ALTER TABLE orden_audios ADD COLUMN IF NOT EXISTS literal BOOLEAN NOT NULL DEFAULT false; -- el texto es transcripción literal
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_confirmada_en TIMESTAMPTZ;   -- el cliente confirmó cómo entregó el equipo
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_ip TEXT;
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_observacion TEXT;           -- lo que el cliente objetó de la recepción
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_observacion_en TIMESTAMPTZ;
