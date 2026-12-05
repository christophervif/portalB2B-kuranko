-- El PDF del informe se guarda en OneDrive (no en Railway): aquí solo queda su ubicación
ALTER TABLE informes ADD COLUMN IF NOT EXISTS ruta_nube TEXT;
