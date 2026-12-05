-- Código de Kommo (CRM) que viene de Kuranko, y cuándo se revisó el cliente en Kuranko por última vez
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS kommo_id TEXT;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS kuranko_revisado_en TIMESTAMPTZ;
