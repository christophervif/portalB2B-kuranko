// Catálogo de servicios, usuarios, perfil y estado de la conexión al stock
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const stock = require('../stock');
const { requireAdmin } = require('../auth');
const config = require('../config');
const h = require('../helpers');

const router = express.Router();
const txt = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const ROLES = ['admin', 'mecanico', 'vendedor'];

/* ---------- Perfil propio ---------- */

router.get('/perfil', (req, res) => res.render('perfil', { error: null }));

router.post('/perfil', async (req, res) => {
  const u = await db.one('SELECT * FROM usuarios WHERE id = $1', [req.session.user.id]);
  const { actual, nueva, nueva2 } = req.body;
  let error = null;
  if (!(await bcrypt.compare(String(actual || ''), u.password_hash))) error = 'La contraseña actual no es correcta.';
  else if (String(nueva || '').length < 8) error = 'La nueva contraseña debe tener al menos 8 caracteres.';
  else if (nueva !== nueva2) error = 'Las contraseñas nuevas no coinciden.';
  if (error) return res.status(400).render('perfil', { error });
  await db.query('UPDATE usuarios SET password_hash = $2 WHERE id = $1', [u.id, await bcrypt.hash(nueva, 10)]);
  req.flash('ok', 'Contraseña actualizada.');
  res.redirect('/perfil');
});

/* ---------- Usuarios (solo admin) ---------- */

router.get('/usuarios', requireAdmin, async (req, res) => {
  const usuarios = await db.many('SELECT id, nombre, email, rol, activo, creado_en FROM usuarios ORDER BY activo DESC, nombre');
  res.render('usuarios', { usuarios });
});

router.post('/usuarios', requireAdmin, async (req, res) => {
  const b = req.body;
  const email = String(b.email || '').toLowerCase().trim();
  if (!txt(b.nombre) || !email || String(b.password || '').length < 8) {
    req.flash('error', 'Nombre, correo y una contraseña de al menos 8 caracteres son obligatorios.');
    return res.redirect('/usuarios');
  }
  try {
    await db.query('INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1,$2,$3,$4)',
      [txt(b.nombre), email, await bcrypt.hash(b.password, 10), ROLES.includes(b.rol) ? b.rol : 'mecanico']);
    req.flash('ok', 'Usuario creado.');
  } catch (e) {
    req.flash('error', e.code === '23505' ? 'Ya existe un usuario con ese correo.' : 'No se pudo crear el usuario.');
  }
  res.redirect('/usuarios');
});

router.post('/usuarios/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const b = req.body;
  if (id === req.session.user.id && (b.activo !== '1' || b.rol !== 'admin')) {
    req.flash('error', 'No puedes quitarte el rol de administrador ni desactivarte a ti mismo.');
    return res.redirect('/usuarios');
  }
  const email = String(b.email || '').toLowerCase().trim();
  try {
    await db.query('UPDATE usuarios SET rol = $2, activo = $3, nombre = COALESCE($4, nombre), email = COALESCE($5, email) WHERE id = $1',
      [id, ROLES.includes(b.rol) ? b.rol : 'mecanico', b.activo === '1', txt(b.nombre), email || null]);
  } catch (e) {
    req.flash('error', e.code === '23505' ? 'Ya existe otro usuario con ese correo.' : 'No se pudo actualizar el usuario.');
    return res.redirect('/usuarios');
  }
  if (id === req.session.user.id) {
    req.session.user.nombre = txt(b.nombre) || req.session.user.nombre;
    req.session.user.email = email || req.session.user.email;
  }
  if (String(b.password || '').length >= 8) {
    await db.query('UPDATE usuarios SET password_hash = $2 WHERE id = $1', [id, await bcrypt.hash(b.password, 10)]);
  }
  req.flash('ok', 'Usuario actualizado.');
  res.redirect('/usuarios');
});

/* ---------- Ajustes: tarifa por hora y tipos de equipo ---------- */

router.get('/config', requireAdmin, async (req, res) => {
  const M = require('../motores');
  const meses = {};
  for (const p of h.PERFILES) meses[p.key] = await M.mesesRecordatorio(p.key);
  res.render('config', {
    tarifa: await config.tarifaGeneral(), tipos: await config.cargarTipos(), meses,
    acreditable: (await config.ajuste('diagnostico_acreditable', 'true')) === 'true',
    nube: await require('../nube').estado(),
    retorno: require('../nube').urlRetorno(`${req.protocol}://${req.get('host')}`),
    garantia: await config.ajuste('texto_garantia', ''),
    iaDisponible: require('../ia').disponible(),
    espacio: await require('../archivo').espacio(),
  });
});

// Archivo para ahorrar espacio en Railway
router.post('/config/archivo', requireAdmin, async (req, res) => {
  const meses = Math.max(0, Math.min(60, parseInt((req.body || {}).archivar_meses, 10) || 0));
  await config.guardarAjuste('archivar_meses', meses);
  req.flash('ok', meses ? `Se archivarán las órdenes cerradas hace más de ${meses} mes${meses === 1 ? '' : 'es'}.` : 'Archivo automático desactivado.');
  res.redirect('/config#espacio');
});
router.post('/config/espacio/compactar', requireAdmin, async (req, res) => {
  const r = await require('../archivo').compactar();
  const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
  req.flash('ok', `Base de datos compactada: de ${mb(r.antes)} a ${mb(r.despues)}.`);
  res.redirect('/config#espacio');
});
router.post('/config/archivo/ahora', requireAdmin, async (req, res) => {
  const r = await require('../archivo').archivar();
  if (r.omitido) req.flash('error', r.omitido);
  else req.flash('ok', `Listo: ${r.fotos} foto(s) reducidas y ${r.pdfs} PDF liberados (${(r.liberado / 1048576).toFixed(1)} MB menos).`);
  res.redirect('/config#espacio');
});

router.post('/config/tarifa', requireAdmin, async (req, res) => {
  await config.guardarAjuste('tarifa_hora', num(req.body.tarifa_hora));
  req.flash('ok', 'Tarifa por hora actualizada. Aplica a lo que se agregue de ahora en adelante.');
  res.redirect('/config');
});

router.post('/config/tipos', requireAdmin, async (req, res) => {
  const nombre = txt(req.body.nombre);
  if (!nombre) return res.redirect('/config');
  let key = nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'tipo';
  while (h.tipo(key)) key += '_';
  await db.query(
    'INSERT INTO tipos_equipo (key, nombre, checklist, orden) VALUES ($1,$2,$3,(SELECT COALESCE(max(orden),0)+1 FROM tipos_equipo))',
    [key, nombre, JSON.stringify(config.checklistDesdeTexto('Estado físico general\nFuncionamiento'))]);
  await config.cargarTipos();
  req.flash('ok', `Tipo "${nombre}" creado. Ajusta su checklist abajo.`);
  res.redirect(`/config#tipo-${key}`);
});

router.post('/config/tipos/:key', requireAdmin, async (req, res) => {
  const t = h.tipo(req.params.key);
  if (!t) return res.redirect('/config');
  const b = req.body;
  const tarifa = txt(b.tarifa_hora) === null ? null : num(b.tarifa_hora);
  const checklist = config.checklistDesdeTexto(b.checklist, t.checklist || []);
  await db.query('UPDATE tipos_equipo SET nombre = COALESCE($2, nombre), tarifa_hora = $3, checklist = $4, activo = $5 WHERE key = $1',
    [t.key, txt(b.nombre), tarifa, JSON.stringify(checklist), b.activo === '1']);
  await config.cargarTipos();
  req.flash('ok', `Tipo "${txt(b.nombre) || t.nombre}" actualizado.`);
  res.redirect(`/config#tipo-${t.key}`);
});

/* ---------- Copia en OneDrive ---------- */

router.get('/config/nube/onedrive/conectar', requireAdmin, (req, res) => {
  const nube = require('../nube');
  if (!nube.configurado()) {
    req.flash('error', 'Faltan MS_CLIENT_ID y MS_CLIENT_SECRET en las variables de Railway.');
    return res.redirect('/config#nube');
  }
  req.session.nubeState = nube.nuevoState();
  res.redirect(nube.urlConectar(`${req.protocol}://${req.get('host')}`, req.session.nubeState));
});

router.get('/config/nube/onedrive/callback', requireAdmin, async (req, res) => {
  const nube = require('../nube');
  const { code, state, error, error_description: desc } = req.query;
  if (error) {
    req.flash('error', `Microsoft no autorizó la conexión: ${desc || error}`);
  } else if (!code || !state || state !== req.session.nubeState) {
    req.flash('error', 'La conexión expiró o no es válida. Inténtalo de nuevo.');
  } else {
    try {
      const me = await nube.completarConexion(String(code), `${req.protocol}://${req.get('host')}`);
      req.flash('ok', `OneDrive conectado (${me.mail || me.userPrincipalName || me.displayName}). Las fotos e informes nuevos se copiarán solos.`);
    } catch (e) {
      req.flash('error', `No se pudo conectar OneDrive: ${e.message}`);
    }
  }
  delete req.session.nubeState;
  res.redirect('/config#nube');
});

router.post('/config/nube/desconectar', requireAdmin, async (req, res) => {
  await require('../nube').desconectar();
  req.flash('ok', 'OneDrive desconectado. Los archivos ya copiados siguen en tu OneDrive.');
  res.redirect('/config#nube');
});

router.post('/config/nube/copiar-todo', requireAdmin, async (req, res) => {
  const nube = require('../nube');
  await nube.encolarTodo();
  nube.procesar().catch(() => {});
  req.flash('ok', 'Se programó la copia de todas las fotos e informes existentes. Avanza en segundo plano.');
  res.redirect('/config#nube');
});

router.post('/config/garantia', requireAdmin, async (req, res) => {
  await config.guardarAjuste('texto_garantia', String(req.body.texto_garantia || '').trim());
  req.flash('ok', 'Texto de garantía guardado.');
  res.redirect('/config#informe');
});

/* ---------- Estado de la conexión al stock ---------- */

router.get('/config/stock', requireAdmin, async (req, res) => {
  res.render('config-stock', { info: await stock.diagnostico() });
});

module.exports = router;
