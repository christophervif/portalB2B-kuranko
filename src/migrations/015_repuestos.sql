-- Catálogo de identificación de repuestos de motores.
-- Cada pieza se identifica por su función en el motor; guarda su genérico, medidas, sellos,
-- todos los códigos que la nombran (fabricante y proveedores), qué otras piezas sirven y
-- en qué posición va en cada modelo de motor. El SKU de Kuranko se enlaza después.

/* ---------- Marcas y modelos que faltaban para los despieces ---------- */
INSERT INTO motor_marcas (nombre, orden)
SELECT v.nombre, (SELECT COALESCE(max(orden), 0) FROM motor_marcas) + v.o
FROM (VALUES ('Impulse', 1), ('Panasonic', 2)) AS v(nombre, o)
WHERE NOT EXISTS (SELECT 1 FROM motor_marcas m WHERE lower(m.nombre) = lower(v.nombre));

INSERT INTO motor_modelos (marca_id, nombre, preventivo_id, overhaul_id, orden)
SELECT ma.id, v.modelo,
  CASE WHEN v.nivel IS NULL THEN NULL ELSE (SELECT id FROM catalogo_servicios WHERE tipo = 'paquete' AND nombre = 'Mantenimiento preventivo ' || v.nivel LIMIT 1) END,
  CASE WHEN v.overhaul = 'std' THEN (SELECT id FROM catalogo_servicios WHERE tipo = 'paquete' AND nombre = 'Overhaul estándar' LIMIT 1) END,
  (SELECT COALESCE(max(orden), 0) FROM motor_modelos WHERE marca_id = ma.id) + v.o
FROM (VALUES ('Yamaha', 'PW', 'N2', 'std', 1), ('Yamaha', 'PW-SE', 'N2', 'std', 2),
             ('Impulse', '2.0', NULL, NULL, 1), ('Panasonic', '36 V', NULL, NULL, 1)) AS v(marca, modelo, nivel, overhaul, o)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
WHERE NOT EXISTS (SELECT 1 FROM motor_modelos mo WHERE mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo));

/* ---------- Tablas ---------- */
CREATE TABLE repuestos (
  id              SERIAL PRIMARY KEY,
  nombre          TEXT NOT NULL,                       -- función en el motor: "Rodamiento izquierdo del cigüeñal"
  tipo            TEXT NOT NULL DEFAULT 'bolas'
                  CHECK (tipo IN ('bolas','agujas','rueda_libre','oring','reten','correa','engranaje','electronica','otro')),
  generico        TEXT,                                -- designación genérica: 6805, HK2216, E40-11/30KK…
  medidas         TEXT,                                -- d×D×B en mm (O-rings: diámetro×grosor)
  sellos          TEXT,                                -- cómo es cada cara
  exclusivo       BOOLEAN NOT NULL DEFAULT FALSE,      -- no hay equivalente estándar
  estado          TEXT NOT NULL DEFAULT 'por_verificar'
                  CHECK (estado IN ('coinciden','por_verificar','conflicto','sin_medida')),
  nota            TEXT,
  no_confundir    TEXT,
  fuentes         TEXT,
  verificado_por  INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  verificado_en   TIMESTAMPTZ,
  verificado_nota TEXT,
  kuranko_sku     TEXT,
  kuranko_nombre  TEXT,
  foto            BYTEA,
  foto_mime       TEXT,
  foto_ancho      INTEGER,
  foto_alto       INTEGER,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE repuesto_codigos (
  id          SERIAL PRIMARY KEY,
  repuesto_id INTEGER NOT NULL REFERENCES repuestos(id) ON DELETE CASCADE,
  fuente      TEXT NOT NULL,                           -- Brose (original), eBike Motor Centre, Black Bearing, SGM…
  codigo      TEXT NOT NULL,
  nota        TEXT,
  orden       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX repuesto_codigos_repuesto ON repuesto_codigos (repuesto_id);
CREATE INDEX repuesto_codigos_codigo ON repuesto_codigos (upper(replace(codigo, ' ', '')));

CREATE TABLE repuesto_equivalencias (
  id          SERIAL PRIMARY KEY,
  repuesto_id INTEGER NOT NULL REFERENCES repuestos(id) ON DELETE CASCADE,
  nivel       TEXT NOT NULL CHECK (nivel IN ('original','directo','observacion','no_sirve')),
  descripcion TEXT NOT NULL,
  nota        TEXT,
  orden       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX repuesto_equivalencias_repuesto ON repuesto_equivalencias (repuesto_id);

CREATE TABLE repuesto_ubicaciones (
  id          SERIAL PRIMARY KEY,
  repuesto_id INTEGER NOT NULL REFERENCES repuestos(id) ON DELETE CASCADE,
  modelo_id   INTEGER NOT NULL REFERENCES motor_modelos(id) ON DELETE CASCADE,
  posicion    TEXT,                                    -- número en el despiece; "+" = no figura en el dibujo
  cantidad    NUMERIC(6,2) NOT NULL DEFAULT 1,
  nota        TEXT,
  orden       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX repuesto_ubicaciones_modelo ON repuesto_ubicaciones (modelo_id);
CREATE INDEX repuesto_ubicaciones_repuesto ON repuesto_ubicaciones (repuesto_id);

-- Foto propia del despiece de cada modelo, con las posiciones numeradas
CREATE TABLE repuesto_despieces (
  modelo_id      INTEGER PRIMARY KEY REFERENCES motor_modelos(id) ON DELETE CASCADE,
  foto           BYTEA NOT NULL,
  foto_mime      TEXT NOT NULL,
  foto_ancho     INTEGER,
  foto_alto      INTEGER,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);


/* ---------- Datos iniciales (dic-2026). Medidas cruzadas entre proveedores; ver "fuentes" en cada pieza. ---------- */

-- 1. Rodamiento del eje del motor (lado derecho) · PLB20128
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del eje del motor (lado derecho)', 'bolas', 'Doble hilera 8×22×11 (probable)', '8×22×11', NULL, FALSE, 'por_verificar', 'Posición deducida: WAG y SGM venden esta medida para el eje del motor de Brose. Confirmar al abrir uno.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20128', NULL, 1), ('SGM', '30/8 doble hilera', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '1', 1, 1), ('Brose', 'Drive T', '1', 1, 1), ('Brose', 'Drive S', '1', 1, 1), ('Specialized', '1.2', '1', 1, 1), ('Specialized', '1.3', '1', 1, 1), ('Brose', 'Drive S Mag', '1', 1, 1), ('Specialized', '2.1', '1', 1, 1), ('Specialized', '2.2', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 2. Correa de transmisión (aluminio) · E00064-106
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Correa de transmisión (aluminio)', 'correa', 'Kit de correa Brose', NULL, NULL, FALSE, 'coinciden', 'Lubricar las dos caras de la correa con vaselina técnica (EMC PLB20151).', NULL, 'Brose, eBike Motor Centre') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('Brose (original)', 'E00064-106', 'Kit de correa para motores de aluminio', 1), ('eBike Motor Centre', 'PLB20140', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '2', 1, 2), ('Brose', 'Drive T', '2', 1, 2), ('Brose', 'Drive S', '2', 1, 2), ('Specialized', '1.2', '2', 1, 2), ('Specialized', '1.3', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 3. Correa de transmisión (S Mag) · E79603-103
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Correa de transmisión (S Mag)', 'correa', 'Kit de correa Brose', NULL, NULL, FALSE, 'coinciden', 'El kit trae correa, O-ring del rodamiento de la tapa, retén exterior, tornillo tensor, empaque y 7 pernos.', NULL, 'Brose, eBike Motor Centre') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('Brose (original)', 'E79603-103', 'Kit de correa para motores de magnesio', 1), ('eBike Motor Centre', 'PLB20141', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive S Mag', '4', 1, 4), ('Specialized', '2.1', '4', 1, 4), ('Specialized', '2.2', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 4. Rodamientos de la salida del reductor · PLB20130
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamientos de la salida del reductor', 'bolas', '608 (probable)', '8×22×7', NULL, FALSE, 'por_verificar', 'Van 3. Posición deducida: WAG vende un 608 para la salida del reductor de Brose.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20130', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '3', 3, 3), ('Brose', 'Drive T', '3', 3, 3), ('Brose', 'Drive S', '3', 3, 3), ('Specialized', '1.2', '3', 3, 3), ('Specialized', '1.3', '3', 3, 3), ('Brose', 'Drive S Mag', '2', 3, 2), ('Specialized', '2.1', '2', 3, 2), ('Specialized', '2.2', '2', 3, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 5. Rodamiento del tensor de la correa · PLB20129
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del tensor de la correa', 'bolas', '688 (probable)', '8×16×5', NULL, FALSE, 'por_verificar', 'Posición deducida: WAG y SGM venden un 688 para el tensor de Brose.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20129', NULL, 1), ('SGM', '688 ZZ', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '4', 1, 4), ('Brose', 'Drive T', '4', 1, 4), ('Brose', 'Drive S', '4', 1, 4), ('Specialized', '1.2', '4', 1, 4), ('Specialized', '1.3', '4', 1, 4), ('Brose', 'Drive S Mag', '3', 1, 3), ('Specialized', '2.1', '3', 1, 3), ('Specialized', '2.2', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 6. Rodamiento izquierdo del cigüeñal · PLB20121
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', '6805 con sello de labio', '25×37×7', 'Cara exterior: sello de labio especial · Cara interior: sello de goma', FALSE, 'coinciden', NULL, 'Mide lo mismo que el rodamiento interior del cigüeñal (PLB20123). Este es el que lleva el sello de labio en la cara que mira hacia afuera.', 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20121', 'Viene con el mismo sello exterior que el original', 1), ('Black Bearing', 'EM-004-BROSE', NULL, 2), ('SGM', '6805 LUUn', NULL, 3)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('original', 'Rodamiento original Brose', 'Código de Brose pendiente.', 1), ('directo', 'PLB20121 · eBike Motor Centre', 'Mismo sello exterior que el original.', 2), ('directo', 'EM-004-BROSE · Black Bearing', NULL, 3), ('observacion', '6805-2RS genérico (SKF, NSK, NTN)', 'Entra y gira bien, pero no tiene el labio exterior: protege menos del agua. Cambiarlo en el siguiente servicio.', 4), ('no_sirve', '6805-ZZ (blindaje metálico)', 'El blindaje metálico no sella: deja entrar agua y polvo.', 5)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '5', 1, 5), ('Brose', 'Drive T', '5', 1, 5), ('Brose', 'Drive S', '5', 1, 5), ('Specialized', '1.2', '5', 1, 5), ('Specialized', '1.3', '5', 1, 5), ('Brose', 'Drive S Mag', '11', 1, 11), ('Specialized', '2.1', '11', 1, 11), ('Specialized', '2.2', '11', 1, 11)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 7. Rueda libre del cigüeñal · PLB20127
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rueda libre del cigüeñal', 'rueda_libre', 'E40-11/30KK', '40×48×11', NULL, FALSE, 'coinciden', 'Engrasar con grasa para rueda libre (EMC PLB20150).', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20127', NULL, 1), ('ISB Sport', '13986001', 'E40-11/30KK', 2), ('SGM', 'E40-11/30KK', NULL, 3), ('Black Bearing', 'EM-007-BROSE', 'Indica 40×47×11', 4)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('directo', 'Rueda libre con jaula metálica (EMC, ISB, BiciFix)', 'Mejora sobre la original de jaula plástica.', 1), ('directo', 'Rueda libre con jaula plástica', 'Como la original.', 2)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '6', 1, 6), ('Brose', 'Drive T', '6', 1, 6), ('Brose', 'Drive S', '6', 1, 6), ('Specialized', '1.2', '6', 1, 6), ('Specialized', '1.3', '6', 1, 6), ('Brose', 'Drive S Mag', '10', 1, 10), ('Specialized', '2.1', '10', 1, 10), ('Specialized', '2.2', '10', 1, 10)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 8. Casquillo de agujas del cigüeñal · PLB20125
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Casquillo de agujas del cigüeñal', 'agujas', 'HK 243016-2RS', '24×30×16', NULL, FALSE, 'coinciden', 'Se monta con el retén extra PLB20144 delante.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20125', 'Incluye retén adicional', 1), ('SGM', 'HK 243016-2RS', NULL, 2), ('Black Bearing', 'EM-009-BROSE', 'Indica 24×30×26', 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '7', 1, 7), ('Brose', 'Drive T', '7', 1, 7), ('Brose', 'Drive S', '7', 1, 7), ('Specialized', '1.2', '7', 1, 7), ('Specialized', '1.3', '7', 1, 7), ('Brose', 'Drive S Mag', '6', 1, 6), ('Specialized', '2.1', '6', 1, 6), ('Specialized', '2.2', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 9. Rodamiento interior del cigüeñal · PLB20123
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento interior del cigüeñal', 'bolas', '6805', '25×37×7', NULL, FALSE, 'coinciden', NULL, 'Mide lo mismo que el rodamiento izquierdo (PLB20121), pero no lleva el sello de labio exterior.', 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20123', NULL, 1), ('Black Bearing', 'EM-005-BROSE', NULL, 2), ('SGM', '6805 ZZ', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '8', 1, 8), ('Brose', 'Drive T', '8', 1, 8), ('Brose', 'Drive S', '8', 1, 8), ('Specialized', '1.2', '8', 1, 8), ('Specialized', '1.3', '8', 1, 8), ('Brose', 'Drive S Mag', '9', 1, 9), ('Specialized', '2.1', '9', 1, 9), ('Specialized', '2.2', '9', 1, 9)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 10. Rueda libre del engranaje de salida · PLB20126
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rueda libre del engranaje de salida', 'rueda_libre', 'E35-11/30KK', '35×43×11', NULL, FALSE, 'coinciden', 'Va detrás del engranaje grande de la correa. Engrasar con grasa para rueda libre (EMC PLB20150).', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20126', NULL, 1), ('ISB Sport', '13986000', 'E35-11/30KK', 2), ('SGM', 'E35-11/30KK', NULL, 3), ('Black Bearing', 'EM-008-BROSE', 'Indica 35×42×16', 4)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('directo', 'Rueda libre con jaula metálica (EMC, ISB, BiciFix)', 'Mejora sobre la original de jaula plástica.', 1), ('directo', 'Rueda libre con jaula plástica', 'Como la original.', 2)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '9', 1, 9), ('Brose', 'Drive T', '9', 1, 9), ('Brose', 'Drive S', '9', 1, 9), ('Specialized', '1.2', '9', 1, 9), ('Specialized', '1.3', '9', 1, 9), ('Brose', 'Drive S Mag', '8', 1, 8), ('Specialized', '2.1', '8', 1, 8), ('Specialized', '2.2', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 11. Rodamiento de la polea de la correa · PLB20124
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de la polea de la correa', 'bolas', '6811 (61811)', '55×72×9', NULL, FALSE, 'coinciden', 'Tres fuentes dan 9 mm de ancho; Black Bearing vende una versión de 7 mm.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20124', NULL, 1), ('SGM', '6811 ZZ', NULL, 2), ('Black Bearing', 'EM-002-BROSE', 'Versión de 55×72×7', 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '10', 1, 10), ('Brose', 'Drive T', '10', 1, 10), ('Brose', 'Drive S', '10', 1, 10), ('Specialized', '1.2', '10', 1, 10), ('Specialized', '1.3', '10', 1, 10), ('Brose', 'Drive S Mag', '7', 1, 7), ('Specialized', '2.1', '7', 1, 7), ('Specialized', '2.2', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 12. Rodamiento derecho del cigüeñal · PLB20122
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', '6807 d34 (especial)', '34×47×7', 'Cara exterior: sello de labio contra la carcasa', TRUE, 'coinciden', 'Cubrirlo con el retén PLB20145.', NULL, 'eBike Motor Centre, Rodabike360, Black Bearing, SGM, WAG') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20122', 'Viene con el mismo sello exterior que el original', 1), ('Black Bearing', 'EM-003-BROSE', NULL, 2), ('SGM', '6807 D34 LUUn', NULL, 3)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('directo', 'PLB20122 · eBike Motor Centre', 'Mismo sello exterior que el original.', 1), ('directo', 'EM-003-BROSE · Black Bearing', NULL, 2), ('no_sirve', '6807 estándar (35×47×7)', 'Diámetro interior de 35: no entra en el eje ni sella la carcasa.', 3)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '11', 1, 11), ('Brose', 'Drive T', '11', 1, 11), ('Brose', 'Drive S', '11', 1, 11), ('Specialized', '1.2', '11', 1, 11), ('Specialized', '1.3', '11', 1, 11), ('Brose', 'Drive S Mag', '5', 1, 5), ('Specialized', '2.1', '5', 1, 5), ('Specialized', '2.2', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 13. Retén extra del casquillo de agujas · PLB20144
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén extra del casquillo de agujas', 'reten', 'Retén', '24×30×4', NULL, FALSE, 'por_verificar', 'Mejora: va delante del casquillo de agujas PLB20125 y frena el agua.', NULL, 'eBike Motor Centre, Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20144', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '+', 1, 900), ('Brose', 'Drive T', '+', 1, 900), ('Brose', 'Drive S', '+', 1, 900), ('Specialized', '1.2', '+', 1, 900), ('Specialized', '1.3', '+', 1, 900), ('Brose', 'Drive S Mag', '+', 1, 900), ('Specialized', '2.1', '+', 1, 900), ('Specialized', '2.2', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 14. Retén del rodamiento derecho del cigüeñal · PLB20145
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén del rodamiento derecho del cigüeñal', 'reten', 'Retén', NULL, NULL, FALSE, 'sin_medida', 'Los primeros motores C, T y TF no lo traían. Sirve para todos los Brose.', NULL, 'eBike Motor Centre') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB20145', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Brose', 'Drive C', '+', 1, 900), ('Brose', 'Drive T', '+', 1, 900), ('Brose', 'Drive S', '+', 1, 900), ('Specialized', '1.2', '+', 1, 900), ('Specialized', '1.3', '+', 1, 900), ('Brose', 'Drive S Mag', '+', 1, 900), ('Specialized', '2.1', '+', 1, 900), ('Specialized', '2.2', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 15. Rodamiento principal del motor · PLB00518
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento principal del motor', 'bolas', '6809 (61809)', '45×58×7', 'Sellos de goma o laberinto en las dos caras', FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00518', NULL, 1), ('SGM', '6809 LUB', NULL, 2)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('no_sirve', '6809-ZZ (blindaje metálico)', 'EMC recomienda sellos de contacto o laberinto.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 16. Embrague de agujas grande del motor · PLB00517
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Embrague de agujas grande del motor', 'rueda_libre', 'HFL3530', '35×42×30', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00517', NULL, 1), ('SGM', 'HFL 3530', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 17. Rodamiento del grupo de engranajes · PLB00523
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del grupo de engranajes', 'bolas', '6201', '12×32×10', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00523', NULL, 1), ('SGM', '6201 ZZ', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 18. Rodamiento derecho del cigüeñal · PLB00520
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', '6904 d21,5 (especial)', '21,5×37×9', NULL, TRUE, 'coinciden', 'Misma medida que el rodamiento izquierdo del cigüeñal de Bosch Gen 4 (PLB40521).', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00520', NULL, 1), ('SGM', '6904 d21.5 LLU', NULL, 2)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('no_sirve', '6904 estándar (20×37×9)', 'Diámetro interior de 20: no entra en el eje de 21,5.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 19. Rodamiento pequeño del engranaje loco · PLB00519
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento pequeño del engranaje loco', 'bolas', 'MR18307 (6903 d18)', '18×30×7', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00519', NULL, 1), ('Black Bearing', 'EM-005-BOSCH', NULL, 2), ('SGM', '6903 E D18', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 20. Embrague de agujas pequeño · PLB00515
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Embrague de agujas pequeño', 'rueda_libre', 'HFL1226', '12×18×26', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00515', NULL, 1), ('Black Bearing', 'EM-011-BOSCH', NULL, 2), ('SGM', 'HFL 1226', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 21. Rodamiento pequeño de transferencia · PLB00522
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento pequeño de transferencia', 'bolas', '625', '5×16×5', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00522', NULL, 1), ('SGM', '625', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 22. Agujas del grupo de engranajes · PLB00524
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del grupo de engranajes', 'agujas', 'HK1416', '14×20×16', NULL, FALSE, 'coinciden', 'Airevelo lo vende como HK1426 (26 mm); Rodabike360 y SGM dan 16 mm.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00524', NULL, 1), ('SGM', 'HK 1416-2RS', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 23. Rodamiento izquierdo del cigüeñal · PLB00521
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', '6004 d21,5 (especial)', '21,5×42×12', NULL, TRUE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00521', NULL, 1), ('SGM', '6004 d21.5 LLU', NULL, 2)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('no_sirve', '6004 estándar (20×42×12)', 'Diámetro interior de 20: no entra en el eje de 21,5.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '9', 1, 9)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 24. Agujas del engranaje del motor · PLB00516
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del engranaje del motor', 'agujas', 'HK2216', '22×28×16', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00516', NULL, 1), ('Black Bearing', 'EM-012-BOSCH', NULL, 2), ('SGM', 'HK 2216', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '10', 1, 10)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 25. O-ring del piñón · PLB00528
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del piñón', 'oring', 'O-ring NBR', '35×1,45', NULL, FALSE, 'por_verificar', 'Medida en diámetro × grosor. Va detrás de la tuerca del piñón.', NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00528', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 26. O-rings del cigüeñal · PLB00529
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-rings del cigüeñal', 'oring', 'O-ring NBR', '19×1,32', NULL, FALSE, 'por_verificar', 'Van debajo de los dos rodamientos del cigüeñal.', NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00529', 'Par', 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '+', 2, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 27. Retén del cigüeñal (lado derecho) · PLB00530
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén del cigüeñal (lado derecho)', 'reten', 'Retén doble labio', '21,5×32,5×7', NULL, FALSE, 'por_verificar', NULL, NULL, 'eBike Motor Centre, Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB00530', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen2', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 28. Rodamiento izquierdo del inducido · PLB30524
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del inducido', 'bolas', '608 con sellos de contacto', '8×22×7', 'Sellos de goma, no ZZ', FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30524', NULL, 1), ('BiciFix', '608-LBNV', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 29. Rodamiento derecho del inducido · PLB30523
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del inducido', 'bolas', '608 ZZ', '8×22×7', NULL, FALSE, 'por_verificar', NULL, NULL, 'eBike Motor Centre, BiciFix') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30523', NULL, 1), ('BiciFix', '608 ZZ C3', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 30. Rueda libre del engranaje grande · PLB30522
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rueda libre del engranaje grande', 'rueda_libre', 'HFL2530', '25×32×30', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30522', NULL, 1), ('BiciFix', 'HFL2530', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 31. Rodamiento derecho del cigüeñal · PLB30520
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', '6906', '30×47×9', NULL, FALSE, 'coinciden', 'Tres fuentes dan 9 mm; Black Bearing vende una versión de 8 mm. Es el mismo que el de Bosch Gen 4 (PLB40520).', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30520', NULL, 1), ('BiciFix', '6906 R-LUZ', NULL, 2), ('Axevo', '6906 R LUZ', NULL, 3), ('Black Bearing', 'EM-019-BOSCH', 'Versión de 30×47×8', 4)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 32. Rodamiento izquierdo del cigüeñal · PLB30521
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', 'MR18338', '18×33×8', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30521', NULL, 1), ('BiciFix', 'MR18338 LUV/ZV', NULL, 2), ('Black Bearing', 'EM-020-BOSCH', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 33. O-ring del cigüeñal · PLB30525
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del cigüeñal', 'oring', 'O-ring NBR (probable)', '19×1,32', NULL, FALSE, 'por_verificar', 'Medida tomada de un O-ring equivalente vendido con otro código.', NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30525', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 34. O-ring del portaplato · PLB30526
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del portaplato', 'oring', 'O-ring NBR (probable)', '35×1,45', NULL, FALSE, 'por_verificar', 'Medida tomada de un O-ring equivalente vendido con otro código.', NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB30526', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen3', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 35. Rodamiento izquierdo del cigüeñal · PLB40521
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', '6904 d21,5 (especial)', '21,5×37×9', NULL, TRUE, 'coinciden', 'Misma medida que el rodamiento derecho del cigüeñal de Bosch Gen 2 (PLB00520).', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40521', NULL, 1), ('Axevo', '6904 d21.5 LLU', NULL, 2)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('no_sirve', '6904 estándar (20×37×9)', 'Diámetro interior de 20: no entra en el eje de 21,5.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 36. O-ring del cigüeñal izquierdo · PLB40532
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del cigüeñal izquierdo', 'oring', 'O-ring NBR', '19×1,32', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40532', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 37. Rodamiento del engranaje (carcasa inferior) · PLB40524
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del engranaje (carcasa inferior)', 'bolas', '609', '9×24×7', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40524', NULL, 1), ('Black Bearing', 'EM-034-BOSCH', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 38. Agujas del eje del inducido · PLB40526
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del eje del inducido', 'agujas', 'Casquillo de agujas', '7×14×10 o ×12', NULL, FALSE, 'conflicto', 'Rodabike360 da 10 mm de ancho y Black Bearing 12 mm. Medir antes de pedir.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40526', NULL, 1), ('Black Bearing', 'EM-027-BOSCH', 'Indica 7×14×12', 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 39. O-ring del portaplato · PLB40530
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del portaplato', 'oring', 'O-ring NBR', '28×1,8', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40530', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 40. Rueda libre de acero del engranaje · PLB40528
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rueda libre de acero del engranaje', 'rueda_libre', 'E32-11/30KK', '32×40×11', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40528', NULL, 1), ('Axevo', 'E32-11/30KK', NULL, 2), ('SGM', 'E32-11/30KK', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 41. Rodamiento derecho del cigüeñal · PLB40520
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', '6906', '30×47×9', NULL, FALSE, 'coinciden', 'Tres fuentes dan 9 mm; Black Bearing vende una versión de 8 mm. Es el mismo que el de Bosch Gen 3 (PLB30520).', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40520', NULL, 1), ('Axevo', '6906 R LUZ', NULL, 2), ('Black Bearing', 'EM-031-BOSCH', 'Versión de 30×47×8', 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 42. O-ring del soporte del inducido · PLB40529
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del soporte del inducido', 'oring', 'O-ring NBR', '35×1,8', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40529', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 43. Rodamiento izquierdo del inducido · PLB40523
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del inducido', 'bolas', '6901', '12×24×6 o ×7', NULL, FALSE, 'conflicto', 'Rodabike360 da 6 mm de ancho y Black Bearing 7 mm. Medir antes de pedir.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40523', NULL, 1), ('Black Bearing', 'EM-033-BOSCH', 'Indica 12×24×7', 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '9', 1, 9)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 44. Agujas del eje de transferencia · PLB40525
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del eje de transferencia', 'agujas', 'Casquillo de agujas', '6×12×12 o ×9', NULL, FALSE, 'conflicto', 'Rodabike360 da 12 mm de ancho y Black Bearing 9 mm. Medir antes de pedir.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40525', NULL, 1), ('Black Bearing', 'EM-028-BOSCH', 'Indica 6×12×9', 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '10', 1, 10)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 45. Rodamiento del engranaje (tapa derecha) · PLB40527
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del engranaje (tapa derecha)', 'bolas', '6000', '10×26×8', NULL, FALSE, 'coinciden', 'Es igual al PLB40522.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40527', NULL, 1), ('Axevo', '6000Z', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '11', 1, 11)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 46. O-ring pequeño del eje · PLB40531
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring pequeño del eje', 'oring', 'O-ring NBR', '11×1', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40531', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '12', 1, 12)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 47. Rodamiento de soporte del engranaje del motor · PLB40522
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de soporte del engranaje del motor', 'bolas', '6000', '10×26×8', NULL, FALSE, 'coinciden', 'Es igual al PLB40527.', NULL, 'eBike Motor Centre, Rodabike360, SGM, Black Bearing, Airevelo, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLB40522', NULL, 1), ('Axevo', '6000Z', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '13', 1, 13)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 48. Rodamiento adicional (no figura en el dibujo de EMC) · PLB40534
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento adicional (no figura en el dibujo de EMC)', 'bolas', 'Especial (probable)', '12×28×7', NULL, FALSE, 'por_verificar', 'Rodabike360 lo vende para Gen 4. Falta ubicarlo en el motor.', NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('Rodabike360', 'PLB40534', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Bosch', 'Gen4 CX', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 49. Embrague unidireccional del engranaje · PLY00424
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Embrague unidireccional del engranaje', 'rueda_libre', 'HF2016', '20×26×16', NULL, FALSE, 'coinciden', 'Va prensado dentro del engranaje plástico del motor.', NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00424', NULL, 1), ('BiciFix', 'HF2016', NULL, 2), ('SGM', 'HF 2016', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '1', 1, 1), ('Yamaha', 'PW-SE', '1', 1, 1), ('Giant', 'SyncDrive Sport', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 50. Rodamiento de soporte del eje · PLY00423
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de soporte del eje', 'bolas', '608 ZZ', '8×22×7', NULL, FALSE, 'coinciden', 'Lleva dos iguales: uno en el eje del motor (tapa derecha) y otro en el eje del engranaje.', NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00423', 'EMC lo vende como PLY00423A y PLY00423B', 1), ('BiciFix', '608 ZZ C3', NULL, 2), ('SGM', '608 ZZ V', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '2', 1, 2), ('Yamaha', 'PW-SE', '2', 1, 2), ('Giant', 'SyncDrive Sport', '2', 1, 2), ('Yamaha', 'PW', '9', 1, 9), ('Yamaha', 'PW-SE', '9', 1, 9), ('Giant', 'SyncDrive Sport', '9', 1, 9)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 51. Retén del cigüeñal · PLY00425
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén del cigüeñal', 'reten', 'Retén NBR doble labio con resorte', '17×23×3', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00425', NULL, 1), ('BiciFix', 'Retén NBR 17×23×3', NULL, 2)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '3', 1, 3), ('Yamaha', 'PW-SE', '3', 1, 3), ('Giant', 'SyncDrive Sport', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 52. Rodamiento de la carcasa (eje del engranaje) · PLY00422
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de la carcasa (eje del engranaje)', 'bolas', '6903', '17×30×7', NULL, FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00422', NULL, 1), ('BiciFix', 'NTN 6903-JRXZZ', NULL, 2), ('SGM', '6903 ZZ', NULL, 3)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '4', 1, 4), ('Yamaha', 'PW-SE', '4', 1, 4), ('Giant', 'SyncDrive Sport', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 53. Rodamiento izquierdo del cigüeñal · PLY00421
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', '6003 con ranura para O-ring', '17×35×10', 'Sellado por las dos caras, con ranura exterior para O-ring', FALSE, 'coinciden', NULL, NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00421', NULL, 1), ('BiciFix', '6003-NR2RS con O-ring', NULL, 2), ('SGM', '6003 LLU N mit Rille', NULL, 3)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('observacion', '6003-2RS sin ranura', 'Gira bien, pero sin el O-ring puede girar dentro de la carcasa y desgastarla.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '5', 1, 5), ('Yamaha', 'PW-SE', '5', 1, 5), ('Giant', 'SyncDrive Sport', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 54. O-ring del rodamiento izquierdo · PLY00426
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento izquierdo', 'oring', 'O-ring NBR', '35,5×1,25', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00426', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '6', 1, 6), ('Yamaha', 'PW-SE', '6', 1, 6), ('Giant', 'SyncDrive Sport', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 55. Rodamiento derecho del cigüeñal · PLY00420
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', '6906 con ranura para O-ring', '30×47×9', 'Sellado por las dos caras, con ranura exterior para O-ring', FALSE, 'coinciden', 'El O-ring de la ranura evita que el rodamiento gire dentro de la carcasa.', NULL, 'eBike Motor Centre, Rodabike360, BiciFix, SGM, Axevo') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00420', NULL, 1), ('BiciFix', '6906-NR2RS con O-ring', NULL, 2), ('SGM', '6906 LLB N mit Rille', NULL, 3)) AS v(f, c, n, o)),
  e AS (INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden) SELECT p.id, v.n, v.d, v.t, v.o FROM p, (VALUES ('observacion', '6906-2RS sin ranura', 'Gira bien, pero sin el O-ring puede girar dentro de la carcasa y desgastarla.', 1)) AS v(n, d, t, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '7', 1, 7), ('Yamaha', 'PW-SE', '7', 1, 7), ('Giant', 'SyncDrive Sport', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 56. O-ring del rodamiento derecho · PLY00427
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento derecho', 'oring', 'O-ring NBR', '47×1', NULL, FALSE, 'por_verificar', NULL, NULL, 'Rodabike360') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLY00427', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Yamaha', 'PW', '8', 1, 8), ('Yamaha', 'PW-SE', '8', 1, 8), ('Giant', 'SyncDrive Sport', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 57. Rodamiento de soporte del inducido (tapa del motor) · PLI00225
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de soporte del inducido (tapa del motor)', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00225', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 58. Rodamiento del eje del motor (lado del engranaje) · PLI00226
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del eje del motor (lado del engranaje)', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00226', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 59. Rodamiento de la placa de la tapa del motor · PLI00227
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de la placa de la tapa del motor', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00227', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 60. Embrague del engranaje de salida · PLI00222
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Embrague del engranaje de salida', 'rueda_libre', NULL, NULL, NULL, FALSE, 'sin_medida', 'Va prensado en el engranaje plástico blanco.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00222', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 61. Rodamiento de soporte del eje del engranaje · PLI00223
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de soporte del eje del engranaje', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00223', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 62. Agujas del cigüeñal · PLI00224
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del cigüeñal', 'agujas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Va en la carcasa de la rueda libre, sobre el cigüeñal.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00224', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 63. Rodamiento izquierdo del cigüeñal · PLI00221
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Con ranura para O-ring.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00221', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 64. Rodamiento derecho del cigüeñal · PLI00220
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Con ranura para O-ring.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00220', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '9', 1, 9)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 65. O-ring del rodamiento izquierdo · PLI00229
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento izquierdo', 'oring', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00229', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '10', 1, 10)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 66. O-ring del rodamiento derecho · PLI00230
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento derecho', 'oring', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00230', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '11', 1, 11)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 67. Retén del cigüeñal · PLI00228
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén del cigüeñal', 'reten', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLI00228', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Impulse', '2.0', '12', 1, 12)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 68. Rodamiento del eje del engranaje del motor · PLP00322
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento del eje del engranaje del motor', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Con ranura para O-ring.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00322', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '1', 1, 1)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 69. Rodamiento de soporte del eje del motor · PLP00323
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento de soporte del eje del motor', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00323', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '2', 1, 2)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 70. Embrague del engranaje de salida · PLP00324
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Embrague del engranaje de salida', 'rueda_libre', NULL, NULL, NULL, FALSE, 'sin_medida', 'Va prensado en el engranaje plástico blanco.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00324', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '3', 1, 3)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 71. Rodamiento izquierdo del cigüeñal · PLP00321
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento izquierdo del cigüeñal', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Con ranura para O-ring.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00321', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '4', 1, 4)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 72. Rodamiento derecho del cigüeñal · PLP00320
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Rodamiento derecho del cigüeñal', 'bolas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Con ranura para O-ring.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00320', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '5', 1, 5)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 73. O-ring del rodamiento izquierdo · PLP00326
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento izquierdo', 'oring', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00326', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '6', 1, 6)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 74. O-ring del rodamiento derecho · PLP00327
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('O-ring del rodamiento derecho', 'oring', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00327', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '7', 1, 7)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 75. Retén del cigüeñal · PLP00325
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Retén del cigüeñal', 'reten', NULL, NULL, NULL, FALSE, 'sin_medida', NULL, NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00325', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '8', 1, 8)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);

-- 76. Agujas del cigüeñal · PLP00328
WITH p AS (INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, no_confundir, fuentes) VALUES ('Agujas del cigüeñal', 'agujas', NULL, NULL, NULL, FALSE, 'sin_medida', 'Va en la carcasa de la rueda libre. No tiene número en el dibujo de EMC.', NULL, 'eBike Motor Centre (posición). Ningún proveedor publica la medida.') RETURNING id),
  c AS (INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden) SELECT p.id, v.f, v.c, v.n, v.o FROM p, (VALUES ('eBike Motor Centre', 'PLP00328', NULL, 1)) AS v(f, c, n, o))
INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden)
SELECT p.id, mo.id, v.pos, v.cant, v.ord FROM p, (VALUES ('Panasonic', '36 V', '+', 1, 900)) AS v(marca, modelo, pos, cant, ord)
JOIN motor_marcas ma ON lower(ma.nombre) = lower(v.marca)
JOIN motor_modelos mo ON mo.marca_id = ma.id AND lower(mo.nombre) = lower(v.modelo);
