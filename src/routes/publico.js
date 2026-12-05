// Página pública que ve el cliente con el enlace de su orden (sin login)
const express = require('express');
const Ordenes = require('../ordenes');
const db = require('../db');
const config = require('../config');

const router = express.Router();

router.get('/t/:token', async (req, res) => {
  const token = String(req.params.token || '');
  const o = /^[A-Za-z0-9_-]{10,40}$/.test(token) ? await Ordenes.obtenerPorToken(token) : null;
  if (!o) return res.status(404).render('error', { titulo: 'Orden no encontrada', mensaje: 'Revisa el enlace que te enviamos.', publico: true });
  o.notas = o.notas.filter((n) => n.visible_cliente);
  o.fotos = o.fotos.filter((f) => f.visible_cliente);
  res.set('X-Robots-Tag', 'noindex');
  const base = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const garantia = await config.ajuste('texto_garantia', '');
  res.render('publico', { o, base, garantia, faltaRecepcion: req.query.falta === 'recepcion', mostrarPrecios: process.env.PUBLICO_MOSTRAR_PRECIOS !== 'false' });
});

// El cliente aprueba o no el presupuesto desde su enlace
router.post('/t/:token/aprobacion', express.urlencoded({ extended: false }), async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return res.status(404).end();
  const o = await db.one('SELECT id, estado, aprobado_en, rechazado_en FROM ordenes WHERE token = $1', [token]);
  if (!o) return res.status(404).end();
  // Solo mientras el taller espera la respuesta y aún no hay una
  if (o.estado === 'esperando_aprobacion' && !o.aprobado_en && !o.rechazado_en) {
    if (req.body.accion === 'aprobar') {
      // Para aprobar, el cliente también confirma cómo entregó su equipo (si aún no consta)
      const completa = await Ordenes.obtener(o.id);
      const r = completa.recepcion;
      const falta = r.hayIngreso && !['confirmada', 'tacita'].includes(r.tipo);
      if (falta && req.body.confirmo_recepcion !== '1') return res.redirect(`/t/${token}?falta=recepcion#presupuesto`);
      if (falta) {
        const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 60);
        await db.query(`UPDATE ordenes SET recepcion_confirmada_en = now(), recepcion_via = 'aprobacion', recepcion_ip = $2 WHERE id = $1`, [o.id, ip]);
        await Ordenes.nota(o.id, null, 'El cliente confirmó cómo entregó su equipo al aprobar el presupuesto.', { tipo: 'sistema', visible: true });
      }
      await Ordenes.aprobar(o.id, 'cliente', null);
    }
    else if (req.body.accion === 'rechazar') await Ordenes.rechazar(o.id, 'cliente', null);
  }
  res.redirect(`/t/${token}#presupuesto`);
});

// Constancia de recepción: el cliente confirma cómo entregó su equipo (o deja una observación)
router.post('/t/:token/recepcion', express.urlencoded({ extended: false }), async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return res.status(404).end();
  const o = await db.one('SELECT id, estado, recepcion_confirmada_en FROM ordenes WHERE token = $1', [token]);
  if (!o) return res.status(404).end();
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 60);
  if (!o.recepcion_confirmada_en && !['entregado', 'cancelado'].includes(o.estado)) {
    if (req.body.accion === 'confirmar') {
      await db.query(`UPDATE ordenes SET recepcion_confirmada_en = now(), recepcion_via = 'enlace', recepcion_ip = $2 WHERE id = $1`, [o.id, ip]);
      await Ordenes.nota(o.id, null, 'El cliente confirmó desde su enlace cómo entregó su equipo (fotos y observaciones de ingreso).', { tipo: 'sistema', visible: true });
    } else if (req.body.accion === 'observar') {
      const texto = String(req.body.observacion || '').trim().slice(0, 2000);
      if (texto) {
        await db.query('UPDATE ordenes SET recepcion_observacion = $2, recepcion_observacion_en = now(), recepcion_ip = $3 WHERE id = $1', [o.id, texto, ip]);
        await Ordenes.nota(o.id, null, `Observación del cliente sobre la recepción del equipo: ${texto}`, { tipo: 'sistema', visible: true });
      }
    }
    await Ordenes.tocar(o.id);
  }
  res.redirect(`/t/${token}#tab-ingreso`);
});

// Nota de voz de WhatsApp (el enlace sale en el informe técnico)
router.get('/t/:token/audios/:aid', async (req, res) => {
  const a = await db.one(`SELECT a.datos, a.mime FROM orden_audios a JOIN ordenes o ON o.id = a.orden_id
                          WHERE o.token = $1 AND a.id = $2`, [req.params.token, parseInt(req.params.aid, 10) || 0]);
  if (!a) return res.status(404).end();
  require('./audios').enviarAudio(req, res, a);
});

// El informe técnico en PDF es interno: el taller se lo envía al cliente por WhatsApp (no se descarga desde el enlace)

// Fotos visibles para el cliente
router.get('/t/:token/fotos/:fid', async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return res.status(404).end();
  const f = await db.one(
    `SELECT f.datos, f.mime FROM orden_fotos f JOIN ordenes o ON o.id = f.orden_id
     WHERE o.token = $1 AND f.id = $2 AND f.visible_cliente`, [token, parseInt(req.params.fid, 10) || 0]);
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.mime);
  res.set('Cache-Control', 'private, max-age=86400');
  res.send(f.datos);
});

module.exports = router;
