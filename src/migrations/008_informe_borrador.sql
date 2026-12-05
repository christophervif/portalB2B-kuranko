-- Borrador del informe (para no perder los textos mejorados si se sale sin generar el PDF)
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS informe_borrador JSONB;
ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS informe_borrador_en TIMESTAMPTZ;
-- Huella de precios/estado con la que se generó el PDF: si cambia, el PDF se vuelve a generar al abrirlo
ALTER TABLE informes ADD COLUMN IF NOT EXISTS firma TEXT;
