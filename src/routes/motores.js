// Motores: registro por número de serie, foto de identificación, propietarios, historial y recordatorios
const express = require('express');
const db = require('../db');
const h = require('../helpers');
const config = require('../config');
const M = require('../motores');
const { requireAdmin } = require('../auth');
const nube = require('../nube');

const router = express.Router();
const txt = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};
const idDe = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) ? n : null;
};

const SELECT_MOTOR = `
  SELECT mt.id, mt.serial, mt.marca_id, mt.modelo_id, mt.cliente_id, mt.equipo_id, mt.notas, mt.creado_en,
         (mt.foto IS NOT NULL) AS tiene_foto, mt.foto_ancho, mt.foto_alto,
         ma.nombre AS marca, mo.nombre AS modelo, mo.nota AS modelo_nota, mo.preventivo_id, mo.overhaul_id,
         c.nombre AS cliente_nombre, c.telefono AS cliente_telefono, c.perfil AS cliente_perfil,
         (SELECT max(o.fecha_entrega) FROM ordenes o WHERE o.motor_id = mt.id AND o.estado = 'entregado') AS ultimo_servicio,
         (SELECT count(*)::int FROM ordenes o WHERE o.motor_id = mt.id) AS n_ordenes
  FROM motores mt
  JOIN motor_marcas ma ON ma.id = mt.marca_id
  LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
  LEFT JOIN clientes c ON c.id = mt.cliente_id`;

function sumarMeses(fecha, meses) {
  const d = new Date(fecha);
  d.setMonth(d.getMonth() + meses);
  return d;
}

/* ---------- Listado ---------- */

router.get('/motores', async (req, res) => {
  const q = txt(req.query.q);
  const params = [];
  let where = '';
  if (q) {
    const p = params.push(`%${q}%`);
    where = `WHERE replace(mt.serial, ' ', '') ILIKE replace($${p}, ' ', '') OR c.nombre ILIKE $${p}
             OR ma.nombre ILIKE $${p} OR mo.nombre ILIKE $${p} OR (ma.nombre || ' ' || COALESCE(mo.nombre, '')) ILIKE $${p}`;
  }
  const motores = await db.many(`${SELECT_MOTOR} ${where} ORDER BY mt.id DESC LIMIT 300`, params);
  res.render('motores/lista', { motores, q: q || '' });
});

/* ---------- Nuevo ---------- */

router.get('/motores/nuevo', async (req, res) => {
  const cliente = idDe(req.query.cliente_id) ? await db.one('SELECT id, nombre FROM clientes WHERE id = $1', [idDe(req.query.cliente_id)]) : null;
  res.render('motores/form', { m: {}, nuevo: true, cliente, marcas: await M.marcasConModelos() });
});

router.post('/motores', async (req, res) => {
  const b = req.body;
  const marcaId = idDe(b.marca_id);
  const serial = M.normalizarSerial(b.serial);
  if (!marcaId || !serial) {
    req.flash('error', 'Elige la marca y escribe el número de serie.');
    return res.redirect('/motores/nuevo' + (b.cliente_id ? `?cliente_id=${idDe(b.cliente_id)}` : ''));
  }
  const existe = await M.porSerial(serial);
  if (existe) {
    req.flash('aviso', `Ese número de serie ya está registrado${existe.cliente_nombre ? ' a nombre de ' + existe.cliente_nombre : ''}.`);
    return res.redirect(`/motores/${existe.id}`);
  }
  const r = await M.registrarOEncontrar({ marcaId, modeloId: idDe(b.modelo_id), serial, clienteId: idDe(b.cliente_id) });
  if (txt(b.notas)) await db.query('UPDATE motores SET notas = $2 WHERE id = $1', [r.id, txt(b.notas)]);
  req.flash('ok', 'Motor registrado. Agrega la foto de identificación.');
  res.redirect(`/motores/${r.id}`);
});

/* ---------- Detalle ---------- */

router.get('/motores/:id', async (req, res) => {
  const m = await db.one(`${SELECT_MOTOR} WHERE mt.id = $1`, [idDe(req.params.id) || 0]);
  if (!m) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Ese motor no existe.' });
  const [propietarios, ordenes, sugeridos] = await Promise.all([
    db.many(`SELECT p.*, c.nombre AS cliente_nombre FROM motor_propietarios p JOIN clientes c ON c.id = p.cliente_id
             WHERE p.motor_id = $1 ORDER BY p.desde DESC, p.id DESC`, [m.id]),
    db.many(`SELECT o.id, o.estado, o.fecha_ingreso, o.fecha_entrega, o.problema, o.diagnostico, c.nombre AS cliente_nombre,
               o.equipo_id, e.tipo AS equipo_tipo, e.marca AS equipo_marca, e.modelo AS equipo_modelo, e.placa AS equipo_placa,
               (SELECT string_agg(descripcion, ' · ' ORDER BY id) FROM orden_servicios s WHERE s.orden_id = o.id AND NOT s.es_credito) AS servicios,
               (SELECT count(*)::int FROM orden_pasos p WHERE p.orden_id = o.id AND p.hecho_en IS NOT NULL) AS pasos_hechos
             FROM ordenes o JOIN clientes c ON c.id = o.cliente_id LEFT JOIN equipos e ON e.id = o.equipo_id
             WHERE o.motor_id = $1 ORDER BY o.id DESC`, [m.id]),
    db.many('SELECT id, nombre, precio FROM catalogo_servicios WHERE id = ANY($1)', [[m.preventivo_id, m.overhaul_id].filter(Boolean)]),
  ]);
  let proximo = null;
  if (m.ultimo_servicio && m.cliente_id) {
    const meses = await M.mesesRecordatorio(m.cliente_perfil || 'normal');
    proximo = { fecha: sumarMeses(m.ultimo_servicio, meses), meses };
  }
  res.render('motores/detalle', {
    m, propietarios, ordenes, proximo,
    preventivo: sugeridos.find((x) => x.id === m.preventivo_id) || null,
    overhaul: sugeridos.find((x) => x.id === m.overhaul_id) || null,
    marcas: await M.marcasConModelos(false),
  });
});

router.post('/motores/:id', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const b = req.body;
  const serial = M.normalizarSerial(b.serial);
  if (!idDe(b.marca_id) || !serial) {
    req.flash('error', 'La marca y el número de serie son obligatorios.');
    return res.redirect(`/motores/${id}`);
  }
  try {
    await db.query('UPDATE motores SET marca_id = $2, modelo_id = $3, serial = $4, notas = $5 WHERE id = $1',
      [id, idDe(b.marca_id), idDe(b.modelo_id), serial, txt(b.notas)]);
    req.flash('ok', 'Motor actualizado.');
  } catch (e) {
    req.flash('error', e.code === '23505' ? 'Ya existe otro motor con ese número de serie.' : 'No se pudo guardar.');
  }
  res.redirect(`/motores/${id}`);
});

router.post('/motores/:id/propietario', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const clienteId = idDe(req.body.cliente_id);
  if (!clienteId) {
    req.flash('error', 'Elige el nuevo propietario.');
    return res.redirect(`/motores/${id}#propietario`);
  }
  const cambio = await M.asignarPropietario(id, clienteId, txt(req.body.nota) || 'Cambio de propietario');
  req.flash(cambio ? 'ok' : 'aviso', cambio ? 'Propietario actualizado. El historial queda guardado.' : 'Ese cliente ya es el propietario.');
  res.redirect(`/motores/${id}#propietario`);
});

/* ---------- Foto de identificación ---------- */

router.post('/motores/:id/foto', express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const buf = req.body;
  const esImagen = buf && buf.length > 12 && ((buf[0] === 0xff && buf[1] === 0xd8) || buf.slice(1, 4).toString() === 'PNG');
  if (!esImagen) return res.status(400).json({ error: 'El archivo no es una imagen válida' });
  const ancho = idDe(req.query.ancho);
  const alto = idDe(req.query.alto);
  if (!(ancho > 0 && alto > 0)) return res.status(400).json({ error: 'Tamaño de imagen inválido' });
  const r = await db.query('UPDATE motores SET foto = $2, foto_mime = $3, foto_ancho = $4, foto_alto = $5 WHERE id = $1',
    [id, buf, buf[0] === 0xff ? 'image/jpeg' : 'image/png', ancho, alto]);
  if (!r.rowCount) return res.status(404).json({ error: 'El motor no existe' });
  await nube.encolar('motor_foto', id);
  res.json({ ok: true });
});

router.get('/motores/:id/foto', async (req, res) => {
  const f = await db.one('SELECT foto, foto_mime FROM motores WHERE id = $1 AND foto IS NOT NULL', [idDe(req.params.id) || 0]);
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.foto_mime);
  res.set('Cache-Control', 'private, max-age=300');
  res.send(f.foto);
});

/* ---------- API para formularios ---------- */

router.get('/api/motores', async (req, res) => {
  const m = await M.porSerial(req.query.serial);
  res.json({ motor: m ? { id: m.id, serial: m.serial, marca: m.marca, modelo: m.modelo, marca_id: m.marca_id, modelo_id: m.modelo_id, cliente_id: m.cliente_id, cliente_nombre: m.cliente_nombre } : null });
});

router.get('/api/clientes/:id/motores', async (req, res) => {
  const motores = await db.many(`
    SELECT mt.id, mt.serial, ma.nombre AS marca, mo.nombre AS modelo, mt.marca_id, mt.modelo_id
    FROM motores mt JOIN motor_marcas ma ON ma.id = mt.marca_id LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
    WHERE mt.cliente_id = $1 ORDER BY mt.id DESC`, [idDe(req.params.id) || 0]);
  res.json({ motores });
});

/* ---------- Recordatorios de mantenimiento ---------- */

router.get('/recordatorios', async (req, res) => {
  const filas = await db.many(`${SELECT_MOTOR}
    WHERE mt.cliente_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ordenes o WHERE o.motor_id = mt.id AND o.estado = ANY($1))`, [h.ESTADOS_ACTIVOS]);
  const meses = {};
  for (const p of M.PERFILES) meses[p.key] = await M.mesesRecordatorio(p.key);
  const hoy = new Date();
  const en30 = new Date(Date.now() + 30 * 86400000);
  const lista = filas
    .filter((m) => m.ultimo_servicio)
    .map((m) => ({ ...m, proximo: sumarMeses(m.ultimo_servicio, meses[m.cliente_perfil] || 6) }))
    .sort((a, b) => a.proximo - b.proximo);
  res.render('recordatorios', {
    vencidos: lista.filter((m) => m.proximo <= hoy),
    proximos: lista.filter((m) => m.proximo > hoy && m.proximo <= en30),
    luego: lista.filter((m) => m.proximo > en30).slice(0, 50),
    meses,
  });
});

/* ---------- Agregar marca o modelo desde los formularios ---------- */

router.post('/api/motores/marcas', async (req, res) => {
  const nombre = txt(req.body.nombre);
  if (!nombre || nombre.length > 60) return res.status(400).json({ error: 'Escribe el nombre de la marca.' });
  const r = await M.crearMarca(nombre);
  res.json({ marca: { id: r.id, nombre: r.nombre, modelos: [] }, nueva: r.nueva });
});

router.post('/api/motores/modelos', async (req, res) => {
  const nombre = txt(req.body.nombre);
  const marcaId = idDe(req.body.marca_id);
  if (!marcaId) return res.status(400).json({ error: 'Elige primero la marca.' });
  if (!nombre || nombre.length > 60) return res.status(400).json({ error: 'Escribe el nombre del modelo.' });
  const r = await M.crearModelo(marcaId, nombre);
  if (!r) return res.status(404).json({ error: 'No se encontró la marca.' });
  res.json({ modelo: { id: r.id, nombre: r.nombre, nota: null, preventivo: null, overhaul: null }, nueva: r.nueva });
});

/* ---------- Marcas y modelos (admin) ---------- */

router.get('/config/motores', requireAdmin, async (req, res) => {
  const [marcas, paquetes, usados] = await Promise.all([
    M.marcasConModelos(false),
    db.many(`SELECT id, nombre, precio, categoria FROM catalogo_servicios WHERE tipo = 'paquete' ORDER BY orden, nombre`),
    db.many('SELECT modelo_id, count(*)::int AS n FROM motores WHERE modelo_id IS NOT NULL GROUP BY modelo_id'),
  ]);
  const uso = Object.fromEntries(usados.map((u) => [u.modelo_id, u.n]));
  res.render('motores/config', { marcas, paquetes, uso });
});

router.post('/config/motores/marcas', requireAdmin, async (req, res) => {
  const nombre = txt(req.body.nombre);
  if (nombre) {
    try {
      await db.query('INSERT INTO motor_marcas (nombre, orden) VALUES ($1, (SELECT COALESCE(max(orden),0)+1 FROM motor_marcas))', [nombre]);
      req.flash('ok', `Marca "${nombre}" agregada.`);
    } catch (e) { req.flash('error', 'Esa marca ya existe.'); }
  }
  res.redirect('/config/motores');
});

router.post('/config/motores/marcas/:id', requireAdmin, async (req, res) => {
  const id = idDe(req.params.id) || 0;
  try {
    await db.query('UPDATE motor_marcas SET nombre = COALESCE($2, nombre), activo = $3 WHERE id = $1', [id, txt(req.body.nombre), req.body.activo === '1']);
    req.flash('ok', 'Marca actualizada.');
  } catch (e) { req.flash('error', 'Ya existe una marca con ese nombre.'); }
  res.redirect(`/config/motores#marca-${id}`);
});

router.post('/config/motores/modelos', requireAdmin, async (req, res) => {
  const b = req.body;
  const marcaId = idDe(b.marca_id);
  if (marcaId && txt(b.nombre)) {
    try {
      await db.query(`INSERT INTO motor_modelos (marca_id, nombre, preventivo_id, overhaul_id, orden)
                      VALUES ($1,$2,$3,$4,(SELECT COALESCE(max(orden),0)+1 FROM motor_modelos WHERE marca_id = $1))`,
      [marcaId, txt(b.nombre), idDe(b.preventivo_id), idDe(b.overhaul_id)]);
      req.flash('ok', 'Modelo agregado.');
    } catch (e) { req.flash('error', 'Ese modelo ya existe en la marca.'); }
  }
  res.redirect(`/config/motores#marca-${marcaId}`);
});

router.post('/config/motores/modelos/:id', requireAdmin, async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const b = req.body;
  const mo = await db.one('SELECT marca_id FROM motor_modelos WHERE id = $1', [id]);
  if (!mo) return res.redirect('/config/motores');
  if (b.accion === 'eliminar') {
    const usado = await db.one('SELECT count(*)::int AS n FROM motores WHERE modelo_id = $1', [id]);
    if (usado.n) {
      await db.query('UPDATE motor_modelos SET activo = FALSE WHERE id = $1', [id]);
      req.flash('aviso', `Ese modelo tiene ${usado.n} motor(es) registrados: se ocultó en lugar de eliminarse.`);
    } else {
      await db.query('DELETE FROM motor_modelos WHERE id = $1', [id]);
      req.flash('ok', 'Modelo eliminado.');
    }
  } else {
    try {
      await db.query(`UPDATE motor_modelos SET nombre = COALESCE($2, nombre), preventivo_id = $3, overhaul_id = $4,
                        nota = $5, activo = $6 WHERE id = $1`,
      [id, txt(b.nombre), idDe(b.preventivo_id), idDe(b.overhaul_id), txt(b.nota), b.activo === '1']);
      req.flash('ok', 'Modelo actualizado.');
    } catch (e) { req.flash('error', 'Ya existe un modelo con ese nombre en la marca.'); }
  }
  res.redirect(`/config/motores#marca-${mo.marca_id}`);
});

/* ---------- Ajustes de recordatorios ---------- */

router.post('/config/recordatorios', requireAdmin, async (req, res) => {
  for (const p of M.PERFILES) {
    const n = parseInt(req.body[`meses_${p.key}`], 10);
    if (n > 0 && n <= 60) await config.guardarAjuste(`recordatorio_meses_${p.key}`, n);
  }
  await config.guardarAjuste('diagnostico_acreditable', req.body.diagnostico_acreditable === '1' ? 'true' : 'false');
  req.flash('ok', 'Ajustes guardados.');
  res.redirect('/config#recordatorios');
});

module.exports = router;
