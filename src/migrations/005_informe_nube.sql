-- Motor sin bicicleta, informe técnico (PDF) y sincronización con la nube

-- Una orden puede ser solo del motor (sin bicicleta)
ALTER TABLE ordenes ALTER COLUMN equipo_id DROP NOT NULL;

-- Informes técnicos generados (el último es el vigente)
CREATE TABLE informes (
  id          SERIAL PRIMARY KEY,
  orden_id    INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  contenido   JSONB NOT NULL,          -- textos finales (mejorados por IA y/o editados)
  original    JSONB,                   -- textos originales del taller
  con_ia      BOOLEAN NOT NULL DEFAULT FALSE,
  pdf         BYTEA,
  publico     BOOLEAN NOT NULL DEFAULT TRUE,  -- el cliente lo puede descargar desde su enlace
  creado_por  INTEGER REFERENCES usuarios(id),
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX informes_orden_idx ON informes (orden_id, id DESC);

-- Cola de archivos por copiar a OneDrive
CREATE TABLE nube_cola (
  id             SERIAL PRIMARY KEY,
  tipo           TEXT NOT NULL CHECK (tipo IN ('foto','foto_marcada','informe','motor_foto')),
  ref_id         INTEGER NOT NULL,
  estado         TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','ok','error')),
  intentos       INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  ruta           TEXT,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tipo, ref_id)
);
CREATE INDEX nube_cola_estado_idx ON nube_cola (estado);

INSERT INTO ajustes (clave, valor) VALUES
  ('texto_garantia', 'Garantía de 6 meses en piezas cambiadas y mano de obra. No cubre daños por agua o golpes posteriores, fallas electrónicas previas o de piezas no intervenidas, motores abiertos por terceros ni uso en competencia.')
ON CONFLICT (clave) DO NOTHING;
