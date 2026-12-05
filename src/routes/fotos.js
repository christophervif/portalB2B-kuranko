// Fotos del proceso: se guardan en la base de datos (ya comprimidas por el navegador)
// y las marcas (recuadros + comentarios) se guardan aparte, como datos, sin tocar la imagen original.
const express = require('express');
const db = require('../db');
const h = require('../helpers');
const Ordenes = require('../ordenes');
const nube = require('../nube');

const router = express.Router();
const ETAPAS = h.ETAPAS_FOTO.map((e) => e.key);
const MAX_MARCAS = 60;

function tipoImagen(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

function limpiarMarcas(lista, ancho, alto) {
  if (!Array.isArray(lista)) return [];
  const n = (v, max) => Math.min(Math.max(Number(v) || 0, 0), max);
  return lista.slice(0, MAX_MARCAS).map((m) => ({
    cx: Math.round(n(m.cx, ancho)),
    cy: Math.round(n(m.cy, alto)),
    rx: Math.max(Math.round(n(m.rx, ancho)), 4),
    ry: Math.max(Math.round(n(m.ry, alto)), 4),
    texto: String(m.texto || '').slice(0, 500),
  }));
}

async function fotoDeOrden(fotoId) {
  return db.one(`SELECT id, orden_id, ancho, alto, etapa, descripcion, anotaciones, visible_cliente, creado_en
                 FROM orden_fotos WHERE id = $1`, [parseInt(fotoId, 10) || 0]);
}

// Subir: el cuerpo es la imagen tal cual (image/jpeg), con ancho/alto/etapa en la URL
router.post('/ordenes/:id/fotos', express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
  const ordenId = parseInt(req.params.id, 10) || 0;
  const orden = await db.one('SELECT id FROM ordenes WHERE id = $1', [ordenId]);
  if (!orden) return res.status(404).json({ error: 'La orden no existe' });
  const mime = tipoImagen(req.body);
  if (!mime) return res.status(400).json({ error: 'El archivo no es una imagen válida' });
  const ancho = parseInt(req.query.ancho, 10);
  const alto = parseInt(req.query.alto, 10);
  if (!(ancho > 0 && ancho < 10000 && alto > 0 && alto < 10000)) return res.status(400).json({ error: 'Tamaño de imagen inválido' });
  const etapa = ETAPAS.includes(req.query.etapa) ? req.query.etapa : 'proceso';
  // Fecha en que se tomó la foto o la captura (la del archivo); si no es razonable, se deja vacía
  const tomada = Number(req.query.tomada) || 0;
  const fechaOriginal = tomada > Date.UTC(2015, 0, 1) && tomada < Date.now() + 86400000 ? new Date(tomada) : null;
  const f = await db.one(
    `INSERT INTO orden_fotos (orden_id, datos, mime, ancho, alto, etapa, creado_por, fecha_original)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [ordenId, req.body, mime, ancho, alto, etapa, req.session.user.id, fechaOriginal]);
  await Ordenes.tocar(ordenId);
  await nube.encolar('foto', f.id);
  res.json({ id: f.id });
});

// Imagen (solo con sesión)
router.get('/fotos/:id', async (req, res) => {
  const f = await db.one('SELECT datos, mime FROM orden_fotos WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.mime);
  res.set('Cache-Control', 'private, max-age=604800, immutable');
  res.send(f.datos);
});

// Editor de marcas y comentarios
router.get('/ordenes/:id/fotos/:fid', async (req, res) => {
  const f = await fotoDeOrden(req.params.fid);
  if (!f || f.orden_id !== (parseInt(req.params.id, 10) || 0)) {
    return res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'Esa foto no existe.' });
  }
  const hermanas = await db.many(
    `SELECT id FROM orden_fotos WHERE orden_id = $1
     ORDER BY array_position(ARRAY['whatsapp','ingreso','diagnostico','proceso','entrega'], etapa), id`, [f.orden_id]);
  const idx = hermanas.findIndex((x) => x.id === f.id);
  res.render('fotos/editar', {
    f, numero: h.numeroOrden(f.orden_id),
    anterior: idx > 0 ? hermanas[idx - 1].id : null,
    siguiente: idx < hermanas.length - 1 ? hermanas[idx + 1].id : null,
    posicion: `${idx + 1} de ${hermanas.length}`,
  });
});

// Guardar marcas, descripción, etapa y visibilidad (JSON)
router.post('/fotos/:id', async (req, res) => {
  const f = await fotoDeOrden(req.params.id);
  if (!f) return res.status(404).json({ error: 'La foto no existe' });
  const b = req.body || {};
  const marcas = limpiarMarcas(b.anotaciones, f.ancho, f.alto);
  await db.query(
    `UPDATE orden_fotos SET anotaciones = $2, descripcion = $3, etapa = $4, visible_cliente = $5 WHERE id = $1`,
    [f.id, JSON.stringify(marcas), String(b.descripcion || '').trim().slice(0, 1000) || null,
      ETAPAS.includes(b.etapa) ? b.etapa : f.etapa, b.visible_cliente !== false]);
  // OneDrive: con marcas se sube la versión marcada; si solo cambió la descripción, se actualiza su texto
  if (marcas.length) await nube.encolar('foto_marcada', f.id);
  else if (String(b.descripcion || '').trim() !== String(f.descripcion || '')) await nube.encolar('foto', f.id);
  res.json({ ok: true, marcas: marcas.length });
});

router.post('/fotos/:id/eliminar', async (req, res) => {
  const f = await fotoDeOrden(req.params.id);
  if (!f) return res.redirect('/ordenes');
  await db.query('DELETE FROM orden_fotos WHERE id = $1', [f.id]);
  req.flash('ok', 'Foto eliminada.');
  res.redirect(`/ordenes/${f.orden_id}#fotos`);
});

module.exports = router;
