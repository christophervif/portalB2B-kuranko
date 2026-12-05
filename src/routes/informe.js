// Informe técnico: revisión de textos (con ayuda de Claude), PDF y descarga
const express = require('express');
const db = require('../db');
const Ordenes = require('../ordenes');
const Informe = require('../informe');
const IA = require('../ia');
const nube = require('../nube');

const router = express.Router();

async function cargar(req, res) {
  const id = parseInt(req.params.id, 10);
  const o = Number.isInteger(id) ? await Ordenes.obtener(id) : null;
  if (!o) res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'Esa orden no existe.' });
  return o;
}

const ultimo = (ordenId) => db.one('SELECT * FROM informes WHERE orden_id = $1 ORDER BY id DESC LIMIT 1', [ordenId]);

// Pantalla para revisar los textos antes de generar el PDF
router.get('/ordenes/:id/informe', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const original = await Informe.textosOriginales(o);
  const prev = await ultimo(o.id);
  // Si ya hubo un informe, se parte de sus textos (manteniendo las fotos actuales)
  let contenido = { resumen: '', recomendaciones: '', ...original };
  // Se parte del borrador (si es más nuevo que el último PDF) o del último informe generado
  const borrador = o.informe_borrador && (!prev || new Date(o.informe_borrador_en) > new Date(prev.creado_en)) ? o.informe_borrador : null;
  const base = borrador || (prev && prev.contenido);
  if (base) {
    const c = base;
    const fotosPrev = new Map((c.fotos || []).map((f) => [Number(f.id), f]));
    contenido = {
      ...contenido, ...c,
      fotos: original.fotos.map((f) => {
        const p = fotosPrev.get(f.id);
        return p && p.marcas && p.marcas.length === f.marcas.length ? p : f;
      }),
    };
  }
  const fotos = await db.many(`SELECT id, ancho, alto, etapa, anotaciones FROM orden_fotos WHERE orden_id = $1 AND visible_cliente
    ORDER BY array_position(ARRAY['whatsapp','ingreso','diagnostico','proceso','entrega'], etapa), id`, [o.id]);
  res.render('ordenes/informe', {
    o, contenido, original, prev, fotos, numeros: Informe.numerarFotos(fotos), iaDisponible: IA.disponible(), hayBorrador: !!borrador,
    pdfDesactualizado: !!(prev && prev.firma && prev.firma !== Informe.firma(o)),
    listo: !!req.query.listo,
  });
});

// Mejorar textos con Claude (devuelve JSON para que el taller lo revise antes de guardar)
router.post('/ordenes/:id/informe/ia', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  try {
    const b = req.body || {};
    const base = {
      problema: b.problema ?? o.problema,
      diagnostico: b.diagnostico ?? o.diagnostico,
      observaciones: b.observaciones ?? '',
      fotos: Array.isArray(b.fotos) ? b.fotos : (await Informe.textosOriginales(o)).fotos,
      reclamo: b.reclamo && typeof b.reclamo === 'object' ? b.reclamo : null,
    };
    const mejorado = await IA.mejorarTextos(base, Informe.contextoIA(o));
    res.json({ ok: true, contenido: mejorado });
  } catch (e) {
    console.error('IA:', e.message);
    res.status(502).json({ ok: false, error: e.message });
  }
});

// Arma el contenido del informe con lo enviado (formulario o JSON). Las fotos llegan como fotos[f<ID>][...]
function contenidoDe(b, original) {
  const fotosIn = b.fotos && typeof b.fotos === 'object' ? b.fotos : {};
  const lista = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? Object.keys(x).sort((a, c) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(c.replace(/\D/g, ''), 10)).map((k) => x[k]) : []);
  const txt = (v, max = 4000) => String(v ?? '').trim().slice(0, max);
  return {
    // Tipo de informe: "servicio" (normal) o "reclamo" (garantía / conflicto, con hallazgos, comparación y dictamen)
    tipo: b.tipo === 'reclamo' ? 'reclamo' : 'servicio',
    ocultar_cliente: b.ocultar_cliente === '1',
    titulo_caso: txt(b.titulo_caso, 140),
    hallazgo_principal: txt(b.hallazgo_principal),
    hallazgos: lista(b.hallazgos).map((x) => ({ componente: txt((x || {}).componente, 140), estado: txt((x || {}).estado), fotos: txt((x || {}).fotos, 60) }))
      .filter((x) => x.componente || x.estado),
    comparacion: { cliente: txt(b.comparacion_cliente), taller: txt(b.comparacion_taller), conclusion: txt(b.comparacion_conclusion) },
    citas: lista(b.citas).map((x) => ({ texto: txt((x || {}).texto), hora: txt((x || {}).hora, 40) })).filter((x) => x.texto),
    dictamen: ['cubierto', 'no_cubierto', 'parcial'].includes(b.dictamen) ? b.dictamen : '',
    dictamen_fundamento: txt(b.dictamen_fundamento),
    resumen: String(b.resumen || '').trim(),
    problema: String(b.problema || '').trim(),
    diagnostico: String(b.diagnostico || '').trim(),
    observaciones: String(b.observaciones || '').trim(),
    recomendaciones: String(b.recomendaciones || '').trim(),
    fotos: original.fotos.map((f) => {
      const x = fotosIn['f' + f.id] || (Array.isArray(fotosIn) ? null : fotosIn[f.id]) || {};
      const marcas = lista(x.marcas);
      return {
        id: f.id,
        descripcion: String(x.descripcion ?? f.descripcion).trim(),
        marcas: f.marcas.map((m, i) => String(marcas[i] ?? m).trim()),
      };
    }),
  };
}

// Guardar borrador (automático mientras se edita o al mejorar con IA)
router.post('/ordenes/:id/informe/borrador', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const contenido = contenidoDe(req.body || {}, await Informe.textosOriginales(o));
  contenido.con_ia = String((req.body || {}).con_ia) === '1';
  await db.query('UPDATE ordenes SET informe_borrador = $2, informe_borrador_en = now() WHERE id = $1', [o.id, JSON.stringify(contenido)]);
  res.json({ ok: true });
});

// Guardar textos y generar el PDF
router.post('/ordenes/:id/informe', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const b = req.body || {};
  const original = await Informe.textosOriginales(o);
  const contenido = contenidoDe(b, original);

  // Los textos mejorados también pasan a la orden: así el enlace del cliente muestra lo mismo que el informe
  if (b.aplicar_orden === '1') {
    for (const f of contenido.fotos) {
      const actual = await db.one('SELECT anotaciones FROM orden_fotos WHERE id = $1 AND orden_id = $2', [f.id, o.id]);
      if (!actual) continue;
      const marcas = (actual.anotaciones || []).map((m, i) => ({ ...m, texto: f.marcas[i] ?? m.texto }));
      await db.query('UPDATE orden_fotos SET descripcion = $2, anotaciones = $3 WHERE id = $1',
        [f.id, f.descripcion || null, JSON.stringify(marcas)]);
    }
    if (contenido.diagnostico) await db.query('UPDATE ordenes SET diagnostico = $2 WHERE id = $1', [o.id, contenido.diagnostico]);
  }

  const pdf = await Informe.generarPDF(o, contenido);
  // Cada orden tiene un solo informe: el nuevo reemplaza al anterior (también en OneDrive, mismo nombre)
  // Mientras el servicio está abierto, el PDF queda en el portal (y se copia a OneDrive).
  // Al entregar o cancelar la orden se borra del portal y se abre desde OneDrive.
  const pdfRailway = pdf;
  const rutaNube = (await nube.activa()) ? await nube.rutaInforme(o.id) : null;
  const datos = [o.id, JSON.stringify(contenido), JSON.stringify(original), b.con_ia === '1', pdfRailway, false, req.session.user.id, Informe.firma(o), rutaNube];
  const prevInf = await ultimo(o.id);
  let inf;
  if (prevInf) {
    inf = await db.one(
      `UPDATE informes SET contenido = $2, original = $3, con_ia = $4, pdf = $5, publico = $6, creado_por = $7, firma = $8, ruta_nube = $9,
              creado_en = now(), archivado_en = NULL
       WHERE id = $10 AND orden_id = $1 RETURNING id`, [...datos, prevInf.id]);
    await db.query('DELETE FROM informes WHERE orden_id = $1 AND id <> $2', [o.id, prevInf.id]);
  } else {
    inf = await db.one(
      `INSERT INTO informes (orden_id, contenido, original, con_ia, pdf, publico, creado_por, firma, ruta_nube)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, datos);
  }
  await db.query('UPDATE ordenes SET informe_borrador = NULL, informe_borrador_en = NULL WHERE id = $1', [o.id]);
  await Ordenes.nota(o.id, req.session.user.id, `Informe técnico generado${b.con_ia === '1' ? ' (textos mejorados con IA y revisados)' : ''}.`, { tipo: 'sistema' });
  if (['entregado', 'cancelado'].includes(o.estado)) {
    // Servicio terminado: va directo a OneDrive y no ocupa espacio en el portal
    const guardado = await db.one('SELECT * FROM informes WHERE id = $1', [inf.id]);
    await Informe.moverANube(guardado).catch(() => nube.encolar('informe', inf.id));
  } else {
    await nube.encolar('informe', inf.id);
  }
  req.flash('ok', 'Informe técnico generado.');
  res.redirect(`/ordenes/${o.id}/informe?listo=${inf.id}`);
});

// Ver el PDF tal como se generó (el último, o uno en particular con ?inf=ID)
router.get('/ordenes/:id/informe.pdf', async (req, res) => {
  const ordenId = parseInt(req.params.id, 10) || 0;
  const infId = parseInt(req.query.inf, 10) || 0;
  let inf = infId
    ? await db.one('SELECT * FROM informes WHERE id = $1 AND orden_id = $2', [infId, ordenId])
    : await ultimo(ordenId);
  if (!inf) return res.status(404).render('error', { titulo: 'Sin informe', mensaje: 'Esta orden aún no tiene informe técnico.' });
  inf.pdf = await Informe.obtenerPdf(inf).catch(() => null); // del portal, o de OneDrive si el servicio ya terminó
  if (!inf.pdf) return res.status(404).render('error', { titulo: 'Sin informe', mensaje: 'No se pudo abrir el informe técnico.' });
  const num = 'OS-' + String(inf.orden_id).padStart(4, '0');
  res.set('Content-Type', 'application/pdf');
  res.set('Cache-Control', 'no-store'); // siempre la versión más nueva
  res.set('Content-Disposition', `${req.query.descargar ? 'attachment' : 'inline'}; filename="Informe-tecnico-${num}.pdf"`);
  res.send(inf.pdf);
});

module.exports = router;
