-- Archivo: en órdenes cerradas hace tiempo, Railway guarda las fotos en tamaño reducido
-- (el original queda en OneDrive) y el PDF se borra (se rearma al abrirlo con los textos guardados)
ALTER TABLE orden_fotos ADD COLUMN IF NOT EXISTS archivada_en TIMESTAMPTZ;
ALTER TABLE informes ADD COLUMN IF NOT EXISTS archivado_en TIMESTAMPTZ;
