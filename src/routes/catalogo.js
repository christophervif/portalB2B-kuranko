// Catálogo: trabajos (con horas y repuestos) y paquetes formados por trabajos (con precio fijo)
const express = require('express');
const db = require('../db');
const h = require('../helpers');
const config = require('../config');
const stock = require('../stock');

const router = express.Router();
const txt = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};
const numONull = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const idDe = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) ? n : null;
};
const categoriaValida = (c) => (h.CATEGORIAS.some((x) => x.key === c) ? c : 'reparacion');
const tipoONull = (t) => (h.tipo(t) ? t : null);

/* ---------- Listado ---------- */

router.get('/catalogo', async (req, res) => {
  const ver = req.query.ver === 'trabajos' ? 'trabajos' : 'paquetes';
  const ocultos = req.query.ocultos === '1';
  const filtroTipo = tipoONull(req.query.tipo);
  const params = [ver === 'paquetes' ? 'paquete' : 'trabajo'];
  let where = 'WHERE s.tipo = $1';
  if (!ocultos) where += ' AND s.activo';
  if (filtroTipo) where += ` AND (s.tipo_equipo IS NULL OR s.tipo_equipo = $${params.push(filtroTipo)})`;
  const items = await db.many(`
    SELECT s.*,
      (SELECT count(*)::int FROM catalogo_items i WHERE i.servicio_id = s.id) AS n_items,
      (SELECT count(*)::int FROM paquete_trabajos pt WHERE pt.paquete_id = s.id) AS n_trabajos,
      (SELECT sum(t.horas) FROM paquete_trabajos pt JOIN catalogo_servicios t ON t.id = pt.trabajo_id WHERE pt.paquete_id = s.id) AS horas_paquete,
      (SELECT string_agg(p.nombre, ', ' ORDER BY p.orden) FROM paquete_trabajos pt JOIN catalogo_servicios p ON p.id = pt.paquete_id WHERE pt.trabajo_id = s.id) AS en_paquetes,
      (SELECT count(*)::int FROM catalogo_servicios x WHERE x.tipo = s.tipo AND NOT x.activo) AS n_ocultos
    FROM catalogo_servicios s ${where}
    ORDER BY s.orden, s.nombre`, params);
  const nOcultos = (await db.one('SELECT count(*)::int AS n FROM catalogo_servicios WHERE tipo = $1 AND NOT activo', [params[0]])).n;
  res.render('catalogo/lista', { items, ver, ocultos, filtroTipo, nOcultos, tarifa: await config.tarifaGeneral() });
});

router.post('/catalogo', async (req, res) => {
  const b = req.body;
  if (!txt(b.nombre)) return res.redirect('/catalogo');
  const tipo = b.tipo === 'paquete' ? 'paquete' : 'trabajo';
  const s = await db.one(
    `INSERT INTO catalogo_servicios (nombre, categoria, tipo_equipo, horas, precio, tipo, orden)
     VALUES ($1,$2,$3,$4,$5,$6,(SELECT COALESCE(max(orden),0)+1 FROM catalogo_servicios WHERE tipo = $6)) RETURNING id`,
    [txt(b.nombre), categoriaValida(b.categoria), tipoONull(b.tipo_equipo), tipo === 'paquete' ? null : numONull(b.horas), numONull(b.precio), tipo]);
  req.flash('ok', tipo === 'paquete' ? 'Paquete creado. Agrega los trabajos que lo forman.' : 'Trabajo creado. Agrega los repuestos que usa.');
  res.redirect(`/catalogo/${s.id}`);
});

async function cargar(req, res) {
  const s = await db.one('SELECT * FROM catalogo_servicios WHERE id = $1', [idDe(req.params.id) || 0]);
  if (!s) res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Ese elemento del catálogo no existe.' });
  return s;
}
const volver = (s, ancla = '') => `/catalogo/${s.id}${ancla}`;

/* ---------- Editor ---------- */

router.get('/catalogo/:id', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const tarifa = await config.tarifaPara(s.tipo_equipo);
  const items = await db.many('SELECT * FROM catalogo_items WHERE servicio_id = $1 ORDER BY id', [s.id]);
  const stockModo = stock.config().modo;
  if (s.tipo === 'paquete') {
    const [trabajos, disponibles, modelos] = await Promise.all([
      db.many(`SELECT t.*, pt.orden AS pos,
                 (SELECT count(*)::int FROM catalogo_items i WHERE i.servicio_id = t.id) AS n_items
               FROM paquete_trabajos pt JOIN catalogo_servicios t ON t.id = pt.trabajo_id
               WHERE pt.paquete_id = $1 ORDER BY pt.orden, t.orden, t.id`, [s.id]),
      db.many(`SELECT id, nombre, categoria, horas, activo FROM catalogo_servicios
               WHERE tipo = 'trabajo' AND id NOT IN (SELECT trabajo_id FROM paquete_trabajos WHERE paquete_id = $1)
               ORDER BY activo DESC, orden, nombre`, [s.id]),
      db.many(`SELECT ma.nombre AS marca, mo.nombre AS modelo, (mo.preventivo_id = $1) AS como_preventivo
               FROM motor_modelos mo JOIN motor_marcas ma ON ma.id = mo.marca_id
               WHERE mo.preventivo_id = $1 OR mo.overhaul_id = $1 ORDER BY ma.orden, mo.orden`, [s.id]),
    ]);
    const kitTrabajos = trabajos.length
      ? await db.many(`SELECT i.*, t.nombre AS trabajo FROM catalogo_items i JOIN catalogo_servicios t ON t.id = i.servicio_id
                       WHERE i.servicio_id = ANY($1) ORDER BY t.orden, i.id`, [trabajos.map((t) => t.id)])
      : [];
    return res.render('catalogo/paquete', { s, items, trabajos, disponibles, modelos, kitTrabajos, tarifa, stockModo });
  }
  const paquetes = await db.many(`SELECT p.id, p.nombre FROM paquete_trabajos pt JOIN catalogo_servicios p ON p.id = pt.paquete_id
                                  WHERE pt.trabajo_id = $1 ORDER BY p.orden`, [s.id]);
  res.render('catalogo/editar', { s, items, tarifa, stockModo, paquetes });
});

router.post('/catalogo/:id', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const b = req.body;
  await db.query(
    `UPDATE catalogo_servicios SET nombre = COALESCE($2, nombre), categoria = $3, tipo_equipo = $4,
       horas = $5, precio = $6, descripcion = $7, activo = $8 WHERE id = $1`,
    [s.id, txt(b.nombre), categoriaValida(b.categoria), tipoONull(b.tipo_equipo),
      s.tipo === 'paquete' ? null : numONull(b.horas), numONull(b.precio), txt(b.descripcion), b.activo === '1']);
  req.flash('ok', 'Guardado.');
  res.redirect(volver(s));
});

// Ocultar / mostrar
router.post('/catalogo/:id/visible', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await db.query('UPDATE catalogo_servicios SET activo = NOT activo WHERE id = $1', [s.id]);
  req.flash('ok', s.activo ? `"${s.nombre}" quedó oculto: no aparece al armar órdenes.` : `"${s.nombre}" vuelve a estar visible.`);
  const ref = req.body.volver;
  res.redirect(ref && ref.startsWith('/') && !ref.startsWith('//') ? ref : volver(s));
});

// Eliminar: las órdenes conservan su copia; los paquetes pierden ese trabajo
router.post('/catalogo/:id/eliminar', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await db.query('DELETE FROM catalogo_servicios WHERE id = $1', [s.id]);
  req.flash('ok', `"${s.nombre}" eliminado del catálogo. Las órdenes que ya lo usaron no cambian.`);
  res.redirect(`/catalogo?ver=${s.tipo === 'paquete' ? 'paquetes' : 'trabajos'}`);
});

// Duplicar (por ejemplo, para crear un nivel nuevo a partir de otro)
router.post('/catalogo/:id/duplicar', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const nuevo = await db.tx(async (cx) => {
    const n = (await cx.query(
      `INSERT INTO catalogo_servicios (nombre, categoria, tipo_equipo, horas, precio, descripcion, tipo, orden, activo)
       SELECT nombre || ' (copia)', categoria, tipo_equipo, horas, precio, descripcion, tipo, orden + 1, activo
       FROM catalogo_servicios WHERE id = $1 RETURNING id`, [s.id])).rows[0].id;
    await cx.query(`INSERT INTO paquete_trabajos (paquete_id, trabajo_id, orden) SELECT $2, trabajo_id, orden FROM paquete_trabajos WHERE paquete_id = $1`, [s.id, n]);
    await cx.query(`INSERT INTO catalogo_items (servicio_id, sku, nombre, cantidad, precio_ref) SELECT $2, sku, nombre, cantidad, precio_ref FROM catalogo_items WHERE servicio_id = $1`, [s.id, n]);
    return n;
  });
  req.flash('ok', 'Copia creada. Cámbiale el nombre y ajústala.');
  res.redirect(`/catalogo/${nuevo}`);
});

/* ---------- Trabajos de un paquete ---------- */

router.post('/catalogo/:id/trabajos', async (req, res) => {
  const s = await cargar(req, res);
  if (!s || s.tipo !== 'paquete') return s && res.redirect(volver(s));
  let trabajoId = idDe(req.body.trabajo_id);
  // Crear un trabajo nuevo al vuelo
  if (!trabajoId && txt(req.body.nuevo_nombre)) {
    trabajoId = (await db.one(
      `INSERT INTO catalogo_servicios (nombre, categoria, tipo, horas, orden)
       VALUES ($1,$2,'trabajo',$3,(SELECT COALESCE(max(orden),0)+1 FROM catalogo_servicios WHERE tipo = 'trabajo')) RETURNING id`,
      [txt(req.body.nuevo_nombre), s.categoria, numONull(req.body.nuevo_horas)])).id;
  }
  if (trabajoId) {
    await db.query(
      `INSERT INTO paquete_trabajos (paquete_id, trabajo_id, orden)
       VALUES ($1, $2, (SELECT COALESCE(max(orden),0)+1 FROM paquete_trabajos WHERE paquete_id = $1))
       ON CONFLICT DO NOTHING`, [s.id, trabajoId]);
  }
  res.redirect(volver(s, '#trabajos'));
});

router.post('/catalogo/:id/trabajos/:tid/quitar', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await db.query('DELETE FROM paquete_trabajos WHERE paquete_id = $1 AND trabajo_id = $2', [s.id, idDe(req.params.tid) || 0]);
  res.redirect(volver(s, '#trabajos'));
});

router.post('/catalogo/:id/trabajos/:tid/mover', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const lista = await db.many('SELECT trabajo_id FROM paquete_trabajos WHERE paquete_id = $1 ORDER BY orden, trabajo_id', [s.id]);
  const ids = lista.map((x) => x.trabajo_id);
  const i = ids.indexOf(idDe(req.params.tid));
  const j = req.body.dir === 'arriba' ? i - 1 : i + 1;
  if (i >= 0 && j >= 0 && j < ids.length) {
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await db.tx(async (cx) => {
      for (let k = 0; k < ids.length; k++) {
        await cx.query('UPDATE paquete_trabajos SET orden = $3 WHERE paquete_id = $1 AND trabajo_id = $2', [s.id, ids[k], k + 1]);
      }
    });
  }
  res.redirect(volver(s, '#trabajos'));
});

/* ---------- Repuestos (de un trabajo o del paquete) ---------- */

router.post('/catalogo/:id/items', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  const b = req.body;
  let sku = txt(b.sku);
  let nombre = txt(b.nombre);
  let precio = numONull(b.precio_unit);
  if (sku && b.origen === 'stock') {
    try {
      const p = await stock.porSku(sku);
      if (p) { sku = p.sku; nombre = p.nombre; if (precio === null) precio = p.precio; }
    } catch (e) { console.error('Stock no disponible:', e.message); }
  }
  if (!nombre) {
    req.flash('error', 'Falta el nombre del repuesto.');
    return res.redirect(volver(s, '#kit'));
  }
  const cantidad = Math.max(numONull(b.cantidad) || 1, 0.01);
  const existente = sku ? await db.one('SELECT id FROM catalogo_items WHERE servicio_id = $1 AND sku = $2', [s.id, sku]) : null;
  if (existente) await db.query('UPDATE catalogo_items SET cantidad = cantidad + $2 WHERE id = $1', [existente.id, cantidad]);
  else {
    await db.query('INSERT INTO catalogo_items (servicio_id, sku, nombre, cantidad, precio_ref) VALUES ($1,$2,$3,$4,$5)',
      [s.id, sku, nombre, cantidad, precio]);
  }
  res.redirect(volver(s, '#kit'));
});

router.post('/catalogo/:id/items/:iid', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await db.query('UPDATE catalogo_items SET cantidad = $3 WHERE id = $1 AND servicio_id = $2',
    [idDe(req.params.iid) || 0, s.id, Math.max(numONull(req.body.cantidad) || 1, 0.01)]);
  res.redirect(volver(s, '#kit'));
});

router.post('/catalogo/:id/items/:iid/eliminar', async (req, res) => {
  const s = await cargar(req, res);
  if (!s) return;
  await db.query('DELETE FROM catalogo_items WHERE id = $1 AND servicio_id = $2', [idDe(req.params.iid) || 0, s.id]);
  res.redirect(volver(s, '#kit'));
});

module.exports = router;
