const express = require('express');
const db = require('../db');
const h = require('../helpers');
const stock = require('../stock');
const KC = require('../kuranko-clientes');

const router = express.Router();

/* ---------- Tablero ---------- */

router.get('/', async (req, res) => {
  const [conteos, activas, pendVentas, mes] = await Promise.all([
    db.many('SELECT estado, count(*)::int AS n FROM ordenes WHERE estado = ANY($1) GROUP BY estado', [h.ESTADOS_ACTIVOS]),
    db.many(`
      SELECT o.id, o.estado, o.fecha_ingreso, o.fecha_estimada, o.problema,
             c.nombre AS cliente_nombre, COALESCE(e.tipo, 'motor') AS equipo_tipo, COALESCE(e.marca, smb.nombre) AS equipo_marca, COALESCE(e.modelo, smm.nombre) AS equipo_modelo,
             e.placa AS equipo_placa, m.nombre AS mecanico_nombre
      FROM ordenes o JOIN clientes c ON c.id = o.cliente_id LEFT JOIN equipos e ON e.id = o.equipo_id LEFT JOIN motores sm ON sm.id = o.motor_id LEFT JOIN motor_marcas smb ON smb.id = sm.marca_id LEFT JOIN motor_modelos smm ON smm.id = sm.modelo_id
      LEFT JOIN usuarios m ON m.id = o.mecanico_id
      WHERE o.estado = ANY($1)
      ORDER BY o.fecha_estimada NULLS LAST, o.id
      LIMIT 100`, [h.ESTADOS_ACTIVOS]),
    db.one(`SELECT count(*)::int AS n FROM ordenes o
            WHERE o.ventas_registrado_en IS NULL AND o.estado IN ('listo','entregado')
              AND (EXISTS (SELECT 1 FROM orden_repuestos r WHERE r.orden_id = o.id)
                OR EXISTS (SELECT 1 FROM orden_servicios s WHERE s.orden_id = o.id))`),
    db.one(`SELECT count(*)::int AS entregadas,
              COALESCE(sum((SELECT COALESCE(sum(cantidad*precio_unit),0) FROM orden_servicios s WHERE s.orden_id = o.id)),0) AS mano_obra
            FROM ordenes o WHERE o.estado = 'entregado' AND o.fecha_entrega >= date_trunc('month', now())`),
  ]);
  const porEstado = Object.fromEntries(conteos.map((c) => [c.estado, c.n]));
  res.render('inicio', { porEstado, activas, pendVentas: pendVentas.n, mes });
});

/* ---------- Pendientes de registrar en ventas ---------- */

router.get('/ventas', async (req, res) => {
  const verTodas = req.query.ver === 'registradas';
  const ordenes = await db.many(`
    SELECT o.id, o.estado, o.fecha_entrega, o.ventas_registrado_en, c.nombre AS cliente_nombre,
           COALESCE(e.tipo, 'motor') AS equipo_tipo, COALESCE(e.marca, smb.nombre) AS equipo_marca, COALESCE(e.modelo, smm.nombre) AS equipo_modelo,
           u.nombre AS registrado_por,
           (SELECT count(*)::int FROM orden_repuestos r WHERE r.orden_id = o.id) AS n_repuestos,
           (SELECT COALESCE(sum(cantidad*precio_unit),0) FROM orden_repuestos r WHERE r.orden_id = o.id) AS total_repuestos,
           (SELECT COALESCE(sum(cantidad*precio_unit),0) FROM orden_servicios s WHERE s.orden_id = o.id) AS total_servicios,
           o.descuento
    FROM ordenes o JOIN clientes c ON c.id = o.cliente_id LEFT JOIN equipos e ON e.id = o.equipo_id LEFT JOIN motores sm ON sm.id = o.motor_id LEFT JOIN motor_marcas smb ON smb.id = sm.marca_id LEFT JOIN motor_modelos smm ON smm.id = sm.modelo_id
    LEFT JOIN usuarios u ON u.id = o.ventas_registrado_por
    WHERE ${verTodas ? 'o.ventas_registrado_en IS NOT NULL' : `o.ventas_registrado_en IS NULL AND o.estado IN ('listo','entregado')`}
      AND (EXISTS (SELECT 1 FROM orden_repuestos r WHERE r.orden_id = o.id)
        OR EXISTS (SELECT 1 FROM orden_servicios s WHERE s.orden_id = o.id))
    ORDER BY ${verTodas ? 'o.ventas_registrado_en DESC' : 'o.id'}
    LIMIT 200`);
  res.render('ventas', { ordenes, verTodas });
});

/* ---------- API interna para los buscadores ---------- */

router.get('/api/stock', async (req, res) => {
  try {
    res.json({ productos: await stock.buscar(req.query.q) });
  } catch (e) {
    console.error('Error consultando stock:', e.message);
    res.status(502).json({ error: 'No se pudo consultar el stock del sistema de ventas.', detalle: e.message });
  }
});

router.get('/api/clientes', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ clientes: [] });
  const clientes = await db.many(`
    SELECT c.id, c.nombre, c.telefono, c.documento, c.kuranko_id, c.kommo_id,
           (SELECT count(*)::int FROM equipos e WHERE e.cliente_id = c.id) AS n_equipos
    FROM clientes c
    WHERE c.nombre ILIKE $1 OR c.telefono ILIKE $1 OR c.documento ILIKE $1
       OR EXISTS (SELECT 1 FROM equipos e WHERE e.cliente_id = c.id AND replace(e.placa, ' ', '') ILIKE replace($1, ' ', ''))
    ORDER BY c.nombre LIMIT 15`, [`%${q}%`]);

  // Además, clientes del sistema de ventas Kuranko que aún no están aquí
  let kuranko = [];
  let errorKuranko = null;
  try {
    kuranko = (await KC.sinLosQueYaEstan(await stock.buscarClientes(q)))
      .map((k) => ({ ...k, id: null, origen: 'kuranko', n_equipos: 0 }));
  } catch (e) {
    console.error('Clientes Kuranko:', e.message);
    errorKuranko = 'No se pudo consultar los clientes de Kuranko.';
  }
  res.json({ clientes: clientes.concat(kuranko), errorKuranko, kuranko: stock.config().modo === 'kuranko' });
});

// Trae un cliente de Kuranko a este sistema (o devuelve el que ya existe con su mismo teléfono)
router.post('/api/clientes/kuranko/:kid', async (req, res) => {
  const id = await KC.importar(req.params.kid).catch((e) => { console.error(e.message); return null; });
  if (!id) return res.status(404).json({ error: 'No se encontró el cliente en Kuranko.' });
  const cliente = await db.one(`
    SELECT c.id, c.nombre, c.telefono, c.documento, c.kuranko_id, c.kommo_id,
           (SELECT count(*)::int FROM equipos e WHERE e.cliente_id = c.id) AS n_equipos
    FROM clientes c WHERE c.id = $1`, [id]);
  res.json({ cliente });
});

module.exports = router;
