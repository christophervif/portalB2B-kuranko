-- Paquetes formados por trabajos, registro de motores, pasos de la orden, aprobación y recordatorios

/* ---------- Tipo de equipo E-bike ---------- */
INSERT INTO tipos_equipo (key, nombre, orden, checklist) VALUES
('ebike', 'E-bike', 0, '[
  {"k":"cuadro","l":"Cuadro (golpes, fisuras)"},
  {"k":"bateria","l":"Batería (carga y estado)"},
  {"k":"llave_bateria","l":"Llave de batería entregada"},
  {"k":"cargador","l":"Cargador entregado"},
  {"k":"display","l":"Display y controles"},
  {"k":"motor","l":"Motor (ruidos, juego)"},
  {"k":"transmision","l":"Transmisión"},
  {"k":"frenos","l":"Frenos"},
  {"k":"suspension","l":"Suspensión"},
  {"k":"ruedas","l":"Rines y llantas"},
  {"k":"accesorios","l":"Accesorios"}
]')
ON CONFLICT (key) DO NOTHING;
ALTER TABLE equipos ALTER COLUMN tipo SET DEFAULT 'ebike';

/* ---------- Tipo de cliente (define cada cuánto toca el preventivo) ---------- */
ALTER TABLE clientes ADD COLUMN perfil TEXT NOT NULL DEFAULT 'normal'
  CHECK (perfil IN ('normal','competidor','profesor'));
INSERT INTO ajustes (clave, valor) VALUES
  ('recordatorio_meses_normal', '6'),
  ('recordatorio_meses_competidor', '3'),
  ('recordatorio_meses_profesor', '3'),
  ('diagnostico_acreditable', 'true')
ON CONFLICT (clave) DO NOTHING;

/* ---------- Catálogo: trabajos y paquetes ---------- */
ALTER TABLE catalogo_servicios
  ADD COLUMN tipo TEXT NOT NULL DEFAULT 'trabajo' CHECK (tipo IN ('trabajo','paquete')),
  ADD COLUMN orden INTEGER NOT NULL DEFAULT 0;

-- Trabajos que forman cada paquete
CREATE TABLE paquete_trabajos (
  paquete_id INTEGER NOT NULL REFERENCES catalogo_servicios(id) ON DELETE CASCADE,
  trabajo_id INTEGER NOT NULL REFERENCES catalogo_servicios(id) ON DELETE CASCADE,
  orden      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (paquete_id, trabajo_id)
);

-- Los servicios de ejemplo anteriores (motos, autos, bicicletas) se ocultan
UPDATE catalogo_servicios SET activo = FALSE WHERE tipo = 'trabajo';

-- Trabajos base (horas de referencia: ajústalas a tus tiempos reales)
INSERT INTO catalogo_servicios (nombre, categoria, tipo, horas, orden) VALUES
  ('Lectura de errores y parámetros con software', 'diagnostico', 'trabajo', 0.75, 1),
  ('Prueba de motor, sensores y batería', 'diagnostico', 'trabajo', 0.5, 2),
  ('Inspección visual y fotos', 'diagnostico', 'trabajo', 0.25, 3),
  ('Informe técnico con presupuesto', 'diagnostico', 'trabajo', 0.25, 4),
  ('Desmontaje del motor', 'preventivo', 'trabajo', 0.5, 10),
  ('Apertura y limpieza interna', 'preventivo', 'trabajo', 1, 11),
  ('Cambio de rodamientos', 'preventivo', 'trabajo', 1, 12),
  ('Cambio de retenes', 'preventivo', 'trabajo', 0.5, 13),
  ('Relubricación', 'preventivo', 'trabajo', 0.5, 14),
  ('Actualización de firmware', 'preventivo', 'trabajo', 0.25, 15),
  ('Montaje y prueba final', 'preventivo', 'trabajo', 0.75, 16),
  ('Informe técnico de entrega', 'preventivo', 'trabajo', 0.25, 17),
  ('Revisión de engranajes, correa y piezas de desgaste', 'reparacion', 'trabajo', 1, 20),
  ('Cambio de piezas de desgaste', 'reparacion', 'trabajo', 1, 21),
  ('Upgrade de componentes reforzados', 'reparacion', 'trabajo', 0.5, 22),
  ('Revisión de electrónica y conectores', 'reparacion', 'trabajo', 0.75, 23);

-- Paquetes con el precio de la política de servicios (incluye IGV)
INSERT INTO catalogo_servicios (nombre, categoria, tipo, precio, descripcion, orden) VALUES
  ('Diagnóstico electrónico', 'diagnostico', 'paquete', 120, 'Informe con fotos y presupuesto. 24–48 h. Se descuenta si se aprueba el trabajo.', 1),
  ('Mantenimiento preventivo N1', 'preventivo', 'paquete', 690, 'Brose Drive C/T/S, Drive S Mag, Specialized 1.2/1.3/2.1/2.2, Bafang. 2–3 días hábiles.', 2),
  ('Mantenimiento preventivo N2', 'preventivo', 'paquete', 990, 'Bosch, Shimano, Yamaha, Giant, Specialized 3.1, Mahle. 2–3 días hábiles.', 3),
  ('Mantenimiento preventivo N3', 'preventivo', 'paquete', 1190, 'DJI Avinox, Sachs. 2–3 días hábiles.', 4),
  ('Overhaul estándar', 'reparacion', 'paquete', 1390, 'Bosch Gen2/Gen3, Yamaha, Giant, Mahle, Shimano E8000. 5–7 días hábiles.', 5),
  ('Overhaul + upgrade', 'reparacion', 'paquete', 1790, 'Bosch Gen4 CX, Brose Drive C/T/S y S Mag. 5–7 días hábiles.', 6);

-- Composición de cada paquete
INSERT INTO paquete_trabajos (paquete_id, trabajo_id, orden)
SELECT p.id, t.id, t.orden
FROM catalogo_servicios p
JOIN catalogo_servicios t ON t.tipo = 'trabajo' AND t.activo AND (
     (p.nombre = 'Diagnóstico electrónico' AND t.categoria = 'diagnostico')
  OR (p.nombre LIKE 'Mantenimiento preventivo N_' AND t.categoria = 'preventivo')
  OR (p.nombre = 'Overhaul estándar' AND (t.categoria = 'preventivo'
        OR t.nombre IN ('Revisión de engranajes, correa y piezas de desgaste', 'Cambio de piezas de desgaste', 'Revisión de electrónica y conectores')))
  OR (p.nombre = 'Overhaul + upgrade' AND (t.categoria = 'preventivo'
        OR t.nombre IN ('Revisión de engranajes, correa y piezas de desgaste', 'Cambio de piezas de desgaste', 'Revisión de electrónica y conectores', 'Upgrade de componentes reforzados')))
)
WHERE p.tipo = 'paquete';

/* ---------- Marcas y modelos de motor ---------- */
CREATE TABLE motor_marcas (
  id     SERIAL PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  orden  INTEGER NOT NULL DEFAULT 0,
  activo BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE motor_modelos (
  id            SERIAL PRIMARY KEY,
  marca_id      INTEGER NOT NULL REFERENCES motor_marcas(id) ON DELETE CASCADE,
  nombre        TEXT NOT NULL,
  preventivo_id INTEGER REFERENCES catalogo_servicios(id) ON DELETE SET NULL,
  overhaul_id   INTEGER REFERENCES catalogo_servicios(id) ON DELETE SET NULL,  -- NULL = a cotizar
  nota          TEXT,
  orden         INTEGER NOT NULL DEFAULT 0,
  activo        BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (marca_id, nombre)
);

INSERT INTO motor_marcas (nombre, orden) VALUES
  ('Bosch', 1), ('Shimano', 2), ('Brose', 3), ('Specialized', 4), ('Yamaha', 5),
  ('Giant', 6), ('DJI', 7), ('Mahle', 8), ('Bafang', 9), ('Sachs', 10);

-- nivel: N1/N2/N3 · overhaul: 'std' (estándar), 'up' (+ upgrade) o NULL (a cotizar)
WITH datos(marca, modelo, nivel, overhaul, nota, orden) AS (VALUES
  ('Bosch', 'Gen2', 'N2', 'std', NULL, 1),
  ('Bosch', 'Gen3', 'N2', 'std', NULL, 2),
  ('Bosch', 'Gen4 CX', 'N2', 'up', NULL, 3),
  ('Bosch', 'Gen5', 'N2', NULL, 'Si está en garantía de fábrica, se recomienda solo diagnóstico.', 4),
  ('Bosch', 'SX', 'N2', NULL, NULL, 5),
  ('Shimano', 'E8000', 'N2', 'std', NULL, 1),
  ('Shimano', 'EP8', 'N2', NULL, NULL, 2),
  ('Shimano', 'EP6', 'N2', NULL, NULL, 3),
  ('Shimano', 'E7000', 'N2', NULL, NULL, 4),
  ('Shimano', 'E6000', 'N2', NULL, NULL, 5),
  ('Brose', 'Drive C', 'N1', 'up', NULL, 1),
  ('Brose', 'Drive T', 'N1', 'up', NULL, 2),
  ('Brose', 'Drive S', 'N1', 'up', NULL, 3),
  ('Brose', 'Drive S Mag', 'N1', 'up', NULL, 4),
  ('Specialized', '1.2', 'N1', NULL, NULL, 1),
  ('Specialized', '1.3', 'N1', NULL, NULL, 2),
  ('Specialized', '2.1', 'N1', NULL, NULL, 3),
  ('Specialized', '2.2', 'N1', NULL, NULL, 4),
  ('Specialized', '3.1', 'N2', NULL, NULL, 5),
  ('Yamaha', 'PW-X3', 'N2', 'std', NULL, 1),
  ('Yamaha', 'PW-X2', 'N2', 'std', NULL, 2),
  ('Yamaha', 'PW-ST', 'N2', 'std', NULL, 3),
  ('Giant', 'SyncDrive Pro', 'N2', 'std', NULL, 1),
  ('Giant', 'SyncDrive Sport', 'N2', 'std', NULL, 2),
  ('DJI', 'Avinox M1', 'N3', NULL, 'Si está en garantía de fábrica, se recomienda solo diagnóstico.', 1),
  ('DJI', 'Avinox M2', 'N3', NULL, 'Si está en garantía de fábrica, se recomienda solo diagnóstico.', 2),
  ('Mahle', 'X35', 'N2', 'std', NULL, 1),
  ('Mahle', 'X20', 'N2', 'std', NULL, 2),
  ('Bafang', 'M400', 'N1', NULL, NULL, 1),
  ('Bafang', 'M510', 'N1', NULL, NULL, 2),
  ('Bafang', 'M600', 'N1', NULL, NULL, 3),
  ('Sachs', 'RS', 'N3', NULL, NULL, 1)
)
INSERT INTO motor_modelos (marca_id, nombre, preventivo_id, overhaul_id, nota, orden)
SELECT m.id, d.modelo,
  (SELECT id FROM catalogo_servicios WHERE tipo = 'paquete' AND nombre = 'Mantenimiento preventivo ' || d.nivel),
  CASE d.overhaul
    WHEN 'std' THEN (SELECT id FROM catalogo_servicios WHERE tipo = 'paquete' AND nombre = 'Overhaul estándar')
    WHEN 'up'  THEN (SELECT id FROM catalogo_servicios WHERE tipo = 'paquete' AND nombre = 'Overhaul + upgrade')
  END,
  d.nota, d.orden
FROM datos d JOIN motor_marcas m ON m.nombre = d.marca;

/* ---------- Registro de motores ---------- */
CREATE TABLE motores (
  id          SERIAL PRIMARY KEY,
  marca_id    INTEGER NOT NULL REFERENCES motor_marcas(id),
  modelo_id   INTEGER REFERENCES motor_modelos(id) ON DELETE SET NULL,
  serial      TEXT NOT NULL,
  cliente_id  INTEGER REFERENCES clientes(id) ON DELETE SET NULL,  -- propietario actual
  equipo_id   INTEGER REFERENCES equipos(id) ON DELETE SET NULL,   -- e-bike donde está montado
  foto        BYTEA,
  foto_mime   TEXT,
  foto_ancho  INTEGER,
  foto_alto   INTEGER,
  notas       TEXT,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX motores_serial_idx ON motores (upper(replace(serial, ' ', '')));
CREATE INDEX motores_cliente_idx ON motores (cliente_id);

-- Historial de propietarios
CREATE TABLE motor_propietarios (
  id         SERIAL PRIMARY KEY,
  motor_id   INTEGER NOT NULL REFERENCES motores(id) ON DELETE CASCADE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  desde      TIMESTAMPTZ NOT NULL DEFAULT now(),
  hasta      TIMESTAMPTZ,
  nota       TEXT
);
CREATE INDEX motor_propietarios_motor_idx ON motor_propietarios (motor_id);

/* ---------- Orden: motor, aprobación, pasos ---------- */
ALTER TABLE ordenes
  ADD COLUMN motor_id INTEGER REFERENCES motores(id) ON DELETE SET NULL,
  ADD COLUMN aprobado_en TIMESTAMPTZ,
  ADD COLUMN aprobado_via TEXT CHECK (aprobado_via IN ('cliente','taller')),
  ADD COLUMN rechazado_en TIMESTAMPTZ;
CREATE INDEX ordenes_motor_idx ON ordenes (motor_id);

ALTER TABLE orden_servicios ADD COLUMN es_credito BOOLEAN NOT NULL DEFAULT FALSE;

-- Pasos de trabajo de cada línea (lo que el mecánico marca como hecho)
CREATE TABLE orden_pasos (
  id                SERIAL PRIMARY KEY,
  orden_id          INTEGER NOT NULL REFERENCES ordenes(id) ON DELETE CASCADE,
  orden_servicio_id INTEGER NOT NULL REFERENCES orden_servicios(id) ON DELETE CASCADE,
  descripcion       TEXT NOT NULL,
  horas             NUMERIC(6,2),
  posicion          INTEGER NOT NULL DEFAULT 0,
  hecho_en          TIMESTAMPTZ,
  hecho_por         INTEGER REFERENCES usuarios(id)
);
CREATE INDEX orden_pasos_orden_idx ON orden_pasos (orden_id);
