// Notas de voz de WhatsApp en una orden: se guardan en la base de datos y salen en el informe técnico
// (con lo que dicen, escrito por el taller, y un enlace para escucharlas).
const express = require('express');
const db = require('../db');

const router = express.Router();
const LIMITE = '16mb';

// Formato según los primeros bytes (WhatsApp usa .opus/.ogg; el iPhone .m4a)
function tipoAudio(buf, nombre) {
  if (!buf || buf.length < 12) return null;
  const n = String(nombre || '').toLowerCase();
  if (buf.slice(0, 4).toString() === 'OggS') return 'audio/ogg';
  if (buf.slice(4, 8).toString() === 'ftyp') return 'audio/mp4';
  if (buf.slice(0, 3).toString() === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return n.endsWith('.aac') ? 'audio/aac' : 'audio/mpeg';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WAVE') return 'audio/wav';
  if (buf.slice(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'audio/webm';
  return null;
}

// Envía el audio (con soporte para adelantar, que el iPhone necesita)
function enviarAudio(req, res, a) {
  const total = a.datos.length;
  res.set({ 'Content-Type': a.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' });
  const rango = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (rango) {
    const ini = rango[1] ? parseInt(rango[1], 10) : 0;
    const fin = rango[2] ? Math.min(parseInt(rango[2], 10), total - 1) : total - 1;
    if (ini >= total || ini > fin) return res.status(416).set('Content-Range', `bytes */${total}`).end();
    res.status(206).set({ 'Content-Range': `bytes ${ini}-${fin}/${total}`, 'Content-Length': fin - ini + 1 });
    return res.end(a.datos.subarray(ini, fin + 1));
  }
  res.set('Content-Length', total);
  return res.end(a.datos);
}

router.post('/ordenes/:id/audios', express.raw({ type: () => true, limit: LIMITE }), async (req, res) => {
  const ordenId = parseInt(req.params.id, 10) || 0;
  const o = await db.one('SELECT id FROM ordenes WHERE id = $1', [ordenId]);
  if (!o) return res.status(404).json({ error: 'Orden no encontrada' });
  const nombre = decodeURIComponent(String(req.get('X-Nombre') || '')).slice(0, 120) || null;
  const mime = tipoAudio(req.body, nombre);
  if (!mime) return res.status(400).json({ error: 'No parece un audio (usa .opus, .ogg, .m4a o .mp3).' });
  const duracion = Math.round(Number(req.get('X-Duracion')) || 0) || null;
  const a = await db.one(
    `INSERT INTO orden_audios (orden_id, datos, mime, nombre, duracion, creado_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [o.id, req.body, mime, nombre, duracion, req.session.user.id]);
  // WhatsApp pone la fecha y hora en el nombre del archivo (p. ej. "PTT-20261103-WA0012" o "WhatsApp Audio 2026-11-03 at 10.38.12")
  const m = /(20\d{2})-?(\d{2})-?(\d{2})(?:\D+(\d{1,2})[.:](\d{2}))?/.exec(nombre || '');
  if (m && m[4]) { // solo si trae también la hora (no se inventa)
    const fecha = `${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, '0')}:${m[5]}:00-05:00`;
    await db.query('UPDATE orden_audios SET enviado_en = $2 WHERE id = $1', [a.id, fecha]).catch(() => {});
  }
  await db.query('UPDATE ordenes SET actualizado_en = now() WHERE id = $1', [o.id]);
  res.json({ ok: true, id: a.id });
});

router.get('/audios/:id', async (req, res) => {
  const a = await db.one('SELECT datos, mime FROM orden_audios WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!a) return res.status(404).end();
  enviarAudio(req, res, a);
});

router.post('/ordenes/:id/audios/:aid', async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const b = req.body || {};
  // "Enviado el" llega como fecha/hora local de Lima (sin zona): se guarda como hora de Perú
  const enviado = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(b.enviado_en || '') ? `${b.enviado_en.slice(0, 16)}:00-05:00` : null;
  await db.query('UPDATE orden_audios SET descripcion = $3, enviado_en = $4, literal = $5 WHERE id = $1 AND orden_id = $2',
    [parseInt(req.params.aid, 10) || 0, id, String(b.descripcion || '').trim().slice(0, 4000) || null, enviado, b.literal === '1']);
  req.flash('ok', 'Texto del audio guardado.');
  res.redirect(`/ordenes/${id}#fotos`);
});

router.post('/ordenes/:id/audios/:aid/eliminar', async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  await db.query('DELETE FROM orden_audios WHERE id = $1 AND orden_id = $2', [parseInt(req.params.aid, 10) || 0, id]);
  req.flash('ok', 'Audio eliminado.');
  res.redirect(`/ordenes/${id}#fotos`);
});

module.exports = router;
module.exports.enviarAudio = enviarAudio;
