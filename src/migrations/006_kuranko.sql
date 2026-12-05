-- Clientes traídos desde el sistema de ventas Kuranko (para no duplicarlos)
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS kuranko_id BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS clientes_kuranko_idx ON clientes (kuranko_id) WHERE kuranko_id IS NOT NULL;
