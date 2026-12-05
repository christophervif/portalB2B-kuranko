-- Constancia de recepción: cuándo se pidió la confirmación al cliente (vale como conforme a las 24 h sin observaciones)
-- y por qué vía quedó confirmada (enlace, aprobación del presupuesto)
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_pedida_en TIMESTAMPTZ;
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS recepcion_via TEXT;
