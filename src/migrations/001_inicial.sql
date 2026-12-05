-- Esquema inicial del sistema de servicios

CREATE TABLE usuarios (
  id            SERIAL PRIMARY KEY,
  nombre        TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol           TEXT NOT NULL DEFAULT 'mecanico' CHECK (rol IN ('admin','mecanico','vendedor')),
  activo        BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE clientes (
  id         SERIAL PRIMARY KEY,
  nombre     TEXT NOT NULL,
  telefono   TEXT,
  email      TEXT,
  documento  TEXT,
  direccion  TEXT,
  notas      TEXT,
  creado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX clientes_nombre_idx ON clientes (lower(nombre));
CREATE INDEX clientes_telefono_idx ON clientes (telefono);

-- Bicicletas, motores eléctricos u otros equipos de cada cliente
CREATE TABLE equipos (
  id         SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  tipo       TEXT NOT NULL DEFAULT 'bicicleta' CHECK (tipo IN ('bicicleta','motor','otro')),
  marca      TEXT,
  modelo     TEXT,
  serial     TEXT,
  color      TEXT,
  detalles   TEXT,  -- talla, rin, potencia, voltaje, etc.
  notas      TEXT,
  creado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX equipos_cliente_idx ON equipos (cliente_id);

-- Mano de obra predefinida
CREATE TABLE catalogo_servicios (
  id          SERIAL PRIMARY KEY,
  nombre      TEXT NOT NULL,
  tipo_equipo TEXT CHECK (tipo_equipo IN ('bicicleta','motor','otro')),
  precio      NUMERIC(12,2) NOT NULL DEFAULT 0,
  activo      BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE ordenes (
  id                    SERIAL PRIMARY KEY,
  token                 TEXT NOT NULL UNIQUE,  -- enlace público para el cliente
  cliente_id            INTEGER NOT NULL REFERENCES clientes(id),
  equipo_id             INTEGER NOT NULL REFERENCES equipos(id),
  mecanico_id           INTEGER REFERENCES usuarios(id),
  estado                TEXT NOT NULL DEFAULT 'recibido',
  problema              TEXT NOT NULL,
  diagnostico           TEXT,
  checklist_entrada     JSONB NOT NULL DEFAULT '{}'::jsonb,
  checklist_salida      JSONB NOT NULL DEFAULT '{}'::jsonb,
  fecha_ingreso         TIMESTAMPTZ NOT NULL DEFAULT now(),
  fecha_estimada        DATE,
  fecha_entrega         TIMESTAMPTZ,
  anticipo              NUMERIC(12,2) NOT NULL DEFAULT 0,
  descuento             NUMERIC(12,2) NOT NULL DEFAULT 0,
  ventas_registrado_en  TIMESTAMPTZ,
  ventas_registrado_por INTEGER REFERENCES usuarios(id),
  creado_por            INTEGER REFERENCES usuarios(id),
  actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ordenes_estado_idx ON ordenes (estado);
CREATE INDEX ordenes_cliente_idx ON ordenes (cliente_id);
CREATE INDEX ordenes_equipo_idx ON ordenes (equipo_id);

-- Líneas de mano de obra de la orden
CREATE TABLE orden_servicios (
  id          SERIAL PRIMARY KEY,
  orden_id    INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  catalogo_id INTEGER REFERENCES catalogo_servicios(id) ON DELETE SET NULL,
  descripcion TEXT NOT NULL,
  cantidad    NUMERIC(10,2) NOT NULL DEFAULT 1,
  precio_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Repuestos usados: copia del SKU/nombre/precio del stock en el momento de agregarlo
CREATE TABLE orden_repuestos (
  id          SERIAL PRIMARY KEY,
  orden_id    INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  sku         TEXT,
  nombre      TEXT NOT NULL,
  cantidad    NUMERIC(10,2) NOT NULL DEFAULT 1,
  precio_unit NUMERIC(12,2) NOT NULL DEFAULT 0,
  origen      TEXT NOT NULL DEFAULT 'stock' CHECK (origen IN ('stock','manual')),
  creado_por  INTEGER REFERENCES usuarios(id),
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Notas de avance y cambios de estado
CREATE TABLE orden_notas (
  id              SERIAL PRIMARY KEY,
  orden_id        INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  usuario_id      INTEGER REFERENCES usuarios(id),
  tipo            TEXT NOT NULL DEFAULT 'nota' CHECK (tipo IN ('nota','estado','sistema')),
  texto           TEXT NOT NULL,
  visible_cliente BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orden_notas_orden_idx ON orden_notas (orden_id);

-- Catálogo de ejemplo (editable desde la app)
INSERT INTO catalogo_servicios (nombre, tipo_equipo, precio) VALUES
  ('Mantenimiento general', 'bicicleta', 60000),
  ('Mantenimiento full (desarme completo)', 'bicicleta', 120000),
  ('Ajuste de frenos', 'bicicleta', 15000),
  ('Ajuste de cambios', 'bicicleta', 15000),
  ('Purga de frenos hidráulicos', 'bicicleta', 35000),
  ('Montaje de llanta / neumático', 'bicicleta', 10000),
  ('Centrado de rin', 'bicicleta', 20000),
  ('Diagnóstico motor eléctrico', 'motor', 30000),
  ('Instalación de kit eléctrico', 'motor', 150000),
  ('Cambio de rodamientos del motor', 'motor', 60000),
  ('Revisión / reparación de controlador', 'motor', 50000),
  ('Revisión de batería y BMS', 'motor', 40000),
  ('Cableado y conectores', 'motor', 30000);
