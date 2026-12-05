-- Tipos de equipo configurables, mano de obra por horas, kits de repuestos y fotos anotadas

CREATE TABLE ajustes (
  clave TEXT PRIMARY KEY,
  valor TEXT
);
INSERT INTO ajustes (clave, valor) VALUES ('tarifa_hora', '50000');

-- Tipos de equipo (motos, autos, motores eléctricos, bicicletas...) con su checklist
CREATE TABLE tipos_equipo (
  key         TEXT PRIMARY KEY,
  nombre      TEXT NOT NULL,
  tarifa_hora NUMERIC(12,2),         -- si es NULL se usa la tarifa general
  checklist   JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{"k":"frenos","l":"Frenos"}, ...]
  orden       INTEGER NOT NULL DEFAULT 0,
  activo      BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO tipos_equipo (key, nombre, orden, checklist) VALUES
('moto', 'Moto', 1, '[
  {"k":"carroceria","l":"Carenaje / carrocería"},
  {"k":"tanque","l":"Tanque y tapa"},
  {"k":"nivel_combustible","l":"Nivel de combustible"},
  {"k":"aceite","l":"Nivel de aceite"},
  {"k":"luces","l":"Luces y direccionales"},
  {"k":"frenos","l":"Frenos"},
  {"k":"llantas","l":"Llantas"},
  {"k":"kit_arrastre","l":"Cadena / kit de arrastre"},
  {"k":"espejos","l":"Espejos"},
  {"k":"tablero","l":"Tablero / testigos"},
  {"k":"encendido","l":"Encendido del motor"},
  {"k":"fugas","l":"Fugas"},
  {"k":"documentos","l":"Documentos / llaves entregadas"}
]'),
('auto', 'Auto / camioneta', 2, '[
  {"k":"carroceria","l":"Carrocería (golpes, rayones)"},
  {"k":"vidrios","l":"Vidrios y espejos"},
  {"k":"nivel_combustible","l":"Nivel de combustible"},
  {"k":"aceite","l":"Nivel de aceite"},
  {"k":"refrigerante","l":"Refrigerante"},
  {"k":"liquido_frenos","l":"Líquido de frenos"},
  {"k":"bateria","l":"Batería"},
  {"k":"luces","l":"Luces"},
  {"k":"llantas","l":"Llantas y repuesto"},
  {"k":"tablero","l":"Tablero / testigos encendidos"},
  {"k":"interior","l":"Interior / tapicería"},
  {"k":"herramienta","l":"Gato y herramienta"},
  {"k":"radio","l":"Radio / accesorios"},
  {"k":"fugas","l":"Fugas"}
]'),
('motor', 'Motor eléctrico', 3, '[
  {"k":"carcasa","l":"Carcasa / estado físico"},
  {"k":"cables","l":"Cables y conectores"},
  {"k":"bateria","l":"Batería (incluida / estado)"},
  {"k":"cargador","l":"Cargador incluido"},
  {"k":"controlador","l":"Controlador"},
  {"k":"display","l":"Display / pantalla"},
  {"k":"sensores","l":"Sensores / acelerador"},
  {"k":"encendido","l":"Prueba de encendido"},
  {"k":"ruido","l":"Ruidos / vibraciones"}
]'),
('bicicleta', 'Bicicleta', 4, '[
  {"k":"cuadro","l":"Cuadro (golpes, fisuras)"},
  {"k":"suspension","l":"Horquilla / suspensión"},
  {"k":"frenos","l":"Frenos"},
  {"k":"cambios","l":"Cambios"},
  {"k":"transmision","l":"Cadena, piñones y platos"},
  {"k":"ruedas","l":"Rines y llantas"},
  {"k":"accesorios","l":"Accesorios"}
]'),
('otro', 'Otro', 9, '[
  {"k":"estado_fisico","l":"Estado físico general"},
  {"k":"accesorios","l":"Accesorios entregados"},
  {"k":"funcionamiento","l":"Funcionamiento"}
]');

-- Equipos: el tipo ahora viene de la tabla tipos_equipo; placa y año para motos y autos
ALTER TABLE equipos DROP CONSTRAINT IF EXISTS equipos_tipo_check;
ALTER TABLE equipos ALTER COLUMN tipo SET DEFAULT 'moto';
ALTER TABLE equipos ADD CONSTRAINT equipos_tipo_fk FOREIGN KEY (tipo) REFERENCES tipos_equipo(key) ON UPDATE CASCADE;
ALTER TABLE equipos ADD COLUMN placa TEXT, ADD COLUMN anio INTEGER;
CREATE INDEX equipos_placa_idx ON equipos (upper(placa));

-- Kilometraje al ingresar
ALTER TABLE ordenes ADD COLUMN kilometraje INTEGER;

-- Catálogo: por horas, con categoría y precio fijo opcional
ALTER TABLE catalogo_servicios DROP CONSTRAINT IF EXISTS catalogo_servicios_tipo_equipo_check;
ALTER TABLE catalogo_servicios ADD CONSTRAINT catalogo_tipo_fk FOREIGN KEY (tipo_equipo) REFERENCES tipos_equipo(key) ON UPDATE CASCADE;
ALTER TABLE catalogo_servicios
  ADD COLUMN categoria TEXT NOT NULL DEFAULT 'reparacion'
    CHECK (categoria IN ('diagnostico','preventivo','reparacion','adicional')),
  ADD COLUMN horas NUMERIC(6,2),
  ADD COLUMN descripcion TEXT;
ALTER TABLE catalogo_servicios ALTER COLUMN precio DROP NOT NULL, ALTER COLUMN precio DROP DEFAULT;

-- Los servicios de ejemplo de la versión anterior (precio fijo, solo bicicletas) se desactivan
UPDATE catalogo_servicios SET activo = FALSE WHERE id <= 13 AND horas IS NULL;

-- Repuestos e insumos que lleva cada servicio del catálogo (por SKU del sistema de ventas)
CREATE TABLE catalogo_items (
  id          SERIAL PRIMARY KEY,
  servicio_id INTEGER NOT NULL REFERENCES catalogo_servicios(id) ON DELETE CASCADE,
  sku         TEXT,
  nombre      TEXT NOT NULL,
  cantidad    NUMERIC(10,2) NOT NULL DEFAULT 1,
  precio_ref  NUMERIC(12,2)   -- precio de referencia si el SKU no se encuentra en el stock
);
CREATE INDEX catalogo_items_servicio_idx ON catalogo_items (servicio_id);

INSERT INTO catalogo_servicios (nombre, categoria, tipo_equipo, horas, precio) VALUES
  ('Diagnóstico', 'diagnostico', NULL, 1, NULL),
  ('Diagnóstico con escáner', 'diagnostico', 'auto', 1, NULL),
  ('Mantenimiento preventivo', 'preventivo', 'moto', 2, NULL),
  ('Cambio de aceite y filtro', 'preventivo', 'moto', 0.5, NULL),
  ('Sincronización', 'preventivo', 'moto', 1.5, NULL),
  ('Ajuste de válvulas', 'reparacion', 'moto', 2, NULL),
  ('Cambio de kit de arrastre', 'reparacion', 'moto', 1, NULL),
  ('Reparación de motor (overhaul)', 'reparacion', 'moto', 12, NULL),
  ('Cambio de aceite y filtro', 'preventivo', 'auto', 0.5, NULL),
  ('Mantenimiento preventivo 5.000 km', 'preventivo', 'auto', 1.5, NULL),
  ('Mantenimiento preventivo 10.000 km', 'preventivo', 'auto', 3, NULL),
  ('Cambio de pastillas de freno (eje)', 'reparacion', 'auto', 1, NULL),
  ('Afinación (bujías, inyectores)', 'reparacion', 'auto', 2, NULL),
  ('Cambio de correa de distribución', 'reparacion', 'auto', 4, NULL),
  ('Revisión de controlador', 'reparacion', 'motor', 1, NULL),
  ('Cambio de rodamientos', 'reparacion', 'motor', 1.5, NULL),
  ('Revisión de batería y BMS', 'reparacion', 'motor', 1, NULL),
  ('Mantenimiento general', 'preventivo', 'bicicleta', 1.5, NULL),
  ('Lavado', 'adicional', NULL, 0.5, NULL);

-- Mano de obra de la orden: horas × tarifa (o precio fijo si no hay horas)
ALTER TABLE orden_servicios
  ADD COLUMN categoria TEXT NOT NULL DEFAULT 'reparacion'
    CHECK (categoria IN ('diagnostico','preventivo','reparacion','adicional')),
  ADD COLUMN horas NUMERIC(6,2),
  ADD COLUMN tarifa_hora NUMERIC(12,2);

-- Repuestos que entraron como parte de un servicio (si se quita el servicio, se quitan con él)
ALTER TABLE orden_repuestos
  ADD COLUMN orden_servicio_id INTEGER REFERENCES orden_servicios(id) ON DELETE CASCADE;

-- Fotos del proceso con anotaciones (círculos y comentarios) guardadas como datos, no sobre la imagen
CREATE TABLE orden_fotos (
  id              SERIAL PRIMARY KEY,
  orden_id        INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  datos           BYTEA NOT NULL,
  mime            TEXT NOT NULL DEFAULT 'image/jpeg',
  ancho           INTEGER NOT NULL,
  alto            INTEGER NOT NULL,
  etapa           TEXT NOT NULL DEFAULT 'proceso' CHECK (etapa IN ('ingreso','diagnostico','proceso','entrega')),
  descripcion     TEXT,
  anotaciones     JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{"cx":..,"cy":..,"rx":..,"ry":..,"texto":".."}]
  visible_cliente BOOLEAN NOT NULL DEFAULT TRUE,
  creado_por      INTEGER REFERENCES usuarios(id),
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orden_fotos_orden_idx ON orden_fotos (orden_id);
