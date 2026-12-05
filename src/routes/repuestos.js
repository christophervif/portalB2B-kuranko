// Repuestos: catálogo propio para identificar cada pieza de cada motor y pedirla sin errores
const express = require('express');
const db = require('../db');
const R = require('../repuestos');
const { requireAdmin } = require('../auth');

const router = express.Router();
const txt = (v, max = 2000) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s.slice(0, max);
};
const idDe = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const enLista = (lista, k, def) => (lista.some((x) => x.key === k) ? k : def);
const cantidadDe = (v) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return n > 0 && n < 1000 ? n : 1;
};

function esImagen(buf) {
  return buf && buf.length > 12 && ((buf[0] === 0xff && buf[1] === 0xd8) || buf.slice(1, 4).toString() === 'PNG');
}

async function piezaOr404(req, res) {
  const r = await db.one(`SELECT r.*, (r.foto IS NOT NULL) AS tiene_foto, u.nombre AS verificado_por_nombre
                          FROM repuestos r LEFT JOIN usuarios u ON u.id = r.verificado_por WHERE r.id = $1`, [idDe(req.params.id) || 0]);
  if (!r) res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Esa pieza no existe.' });
  return r;
}

const tocar = (id) => db.query('UPDATE repuestos SET actualizado_en = now() WHERE id = $1', [id]);

/* ---------- Lista: por modelo, búsqueda o resumen ---------- */

router.get('/repuestos', async (req, res) => {
  const q = txt(req.query.q, 80);
  const modeloId = idDe(req.query.modelo);
  const marcas = await R.modelosConPiezas();
  let modelo = null;
  let piezas = [];

  if (q) {
    const nq = `%${R.normalizar(q)}%`;
    piezas = await db.many(`
      SELECT r.*, (r.foto IS NOT NULL) AS tiene_foto,
             (SELECT string_agg(ma.nombre || ' ' || mo.nombre || COALESCE(' · pos. ' || u.posicion, ''), ' | ' ORDER BY ma.orden, mo.orden)
              FROM repuesto_ubicaciones u JOIN motor_modelos mo ON mo.id = u.modelo_id JOIN motor_marcas ma ON ma.id = mo.marca_id
              WHERE u.repuesto_id = r.id) AS donde
      FROM repuestos r
      WHERE ${R.SQL_NORMALIZAR(`concat_ws(' ', r.nombre, r.generico, r.medidas, r.kuranko_sku, r.kuranko_nombre)`)} LIKE $1
         OR EXISTS (SELECT 1 FROM repuesto_codigos c WHERE c.repuesto_id = r.id AND ${R.SQL_NORMALIZAR('c.codigo')} LIKE $1)
         OR EXISTS (SELECT 1 FROM repuesto_ubicaciones u JOIN motor_modelos mo ON mo.id = u.modelo_id JOIN motor_marcas ma ON ma.id = mo.marca_id
                    WHERE u.repuesto_id = r.id AND ${R.SQL_NORMALIZAR(`ma.nombre || ' ' || mo.nombre`)} LIKE $1)
      ORDER BY r.nombre LIMIT 200`, [nq]);
  } else if (modeloId) {
    modelo = await db.one(`
      SELECT mo.id, mo.nombre, ma.nombre AS marca, mo.nota,
             d.modelo_id IS NOT NULL AS tiene_despiece, d.actualizado_en AS despiece_en
      FROM motor_modelos mo JOIN motor_marcas ma ON ma.id = mo.marca_id
      LEFT JOIN repuesto_despieces d ON d.modelo_id = mo.id
      WHERE mo.id = $1`, [modeloId]);
    if (!modelo) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'Ese modelo de motor no existe.' });
    piezas = await db.many(`
      SELECT r.*, (r.foto IS NOT NULL) AS tiene_foto, u.id AS ubicacion_id, u.posicion, u.cantidad, u.nota AS ubicacion_nota
      FROM repuesto_ubicaciones u JOIN repuestos r ON r.id = u.repuesto_id
      WHERE u.modelo_id = $1
      ORDER BY u.orden, u.posicion, r.nombre`, [modelo.id]);
  }

  const codigos = await R.codigosDe([...new Set(piezas.map((p) => p.id))]);
  const resumen = modelo ? {
    total: piezas.length,
    seguras: piezas.filter(R.seguro).length,
    medir: piezas.filter((p) => !p.verificado_en && ['por_verificar', 'conflicto'].includes(p.estado)).length,
    sinMedida: piezas.filter((p) => !p.verificado_en && p.estado === 'sin_medida').length,
  } : null;
  res.render('repuestos/lista', { marcas, modelo, piezas, codigos, resumen, q: q || '', R });
});

/* ---------- Nueva pieza ---------- */

router.get('/repuestos/nueva', async (req, res) => {
  res.render('repuestos/nueva', { modelos: await R.todosLosModelos(), modeloId: idDe(req.query.modelo), R });
});

router.post('/repuestos', async (req, res) => {
  const b = req.body;
  const nombre = txt(b.nombre, 160);
  const modeloId = idDe(b.modelo_id);
  if (!nombre) {
    req.flash('error', 'Escribe qué pieza es (por ejemplo: Rodamiento izquierdo del cigüeñal).');
    return res.redirect('/repuestos/nueva' + (modeloId ? `?modelo=${modeloId}` : ''));
  }
  const id = await db.tx(async (c) => {
    const r = (await c.query(`
      INSERT INTO repuestos (nombre, tipo, generico, medidas, sellos, exclusivo, estado, nota, fuentes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [nombre, enLista(R.TIPOS, b.tipo, 'otro'), txt(b.generico, 120), txt(b.medidas, 60), txt(b.sellos, 300),
      b.exclusivo === '1', enLista(R.ESTADOS, b.estado, 'por_verificar'), txt(b.nota), txt(b.fuentes, 300)])).rows[0];
    if (modeloId) {
      const pos = txt(b.posicion, 10);
      await c.query(`INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, orden) VALUES ($1,$2,$3,$4,$5)`,
        [r.id, modeloId, pos, cantidadDe(b.cantidad), /^\d+$/.test(pos || '') ? parseInt(pos, 10) : 900]);
    }
    if (txt(b.codigo, 80)) {
      await c.query('INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, orden) VALUES ($1,$2,$3,1)',
        [r.id, txt(b.fuente, 80) || 'Sin fuente', txt(b.codigo, 80)]);
    }
    return r.id;
  });
  req.flash('ok', 'Pieza creada. Agrega sus códigos, fotos y qué otras piezas sirven.');
  res.redirect(`/repuestos/${id}`);
});

/* ---------- Foto del despiece de un modelo ---------- */

router.post('/repuestos/despiece/:modelo', express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
  const modeloId = idDe(req.params.modelo);
  if (!esImagen(req.body)) return res.status(400).json({ error: 'El archivo no es una imagen válida' });
  const existe = await db.one('SELECT id FROM motor_modelos WHERE id = $1', [modeloId || 0]);
  if (!existe) return res.status(404).json({ error: 'El modelo no existe' });
  await db.query(`
    INSERT INTO repuesto_despieces (modelo_id, foto, foto_mime, foto_ancho, foto_alto) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (modelo_id) DO UPDATE SET foto = EXCLUDED.foto, foto_mime = EXCLUDED.foto_mime,
      foto_ancho = EXCLUDED.foto_ancho, foto_alto = EXCLUDED.foto_alto, actualizado_en = now()`,
  [modeloId, req.body, req.body[0] === 0xff ? 'image/jpeg' : 'image/png', idDe(req.query.ancho), idDe(req.query.alto)]);
  res.json({ ok: true });
});

router.get('/repuestos/despiece/:modelo', async (req, res) => {
  const f = await db.one('SELECT foto, foto_mime FROM repuesto_despieces WHERE modelo_id = $1', [idDe(req.params.modelo) || 0]);
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.foto_mime);
  res.set('Cache-Control', 'private, max-age=300');
  res.send(f.foto);
});

/* ---------- Ficha ---------- */

router.get('/repuestos/:id', async (req, res) => {
  const r = await piezaOr404(req, res);
  if (!r) return;
  const [codigos, equivalencias, ubicaciones, modelos] = await Promise.all([
    db.many('SELECT * FROM repuesto_codigos WHERE repuesto_id = $1 ORDER BY orden, id', [r.id]),
    db.many(`SELECT * FROM repuesto_equivalencias WHERE repuesto_id = $1
             ORDER BY array_position(ARRAY['original','directo','observacion','no_sirve'], nivel), orden, id`, [r.id]),
    db.many(`SELECT u.*, mo.nombre AS modelo, ma.nombre AS marca FROM repuesto_ubicaciones u
             JOIN motor_modelos mo ON mo.id = u.modelo_id JOIN motor_marcas ma ON ma.id = mo.marca_id
             WHERE u.repuesto_id = $1 ORDER BY ma.orden, ma.nombre, mo.orden, mo.nombre`, [r.id]),
    R.todosLosModelos(),
  ]);
  // Otras piezas con la misma medida: ayuda a no confundirlas
  const mismas = r.medidas ? await db.many(`
    SELECT r2.id, r2.nombre, r2.generico,
           (SELECT string_agg(DISTINCT ma.nombre, ', ') FROM repuesto_ubicaciones u JOIN motor_modelos mo ON mo.id = u.modelo_id
            JOIN motor_marcas ma ON ma.id = mo.marca_id WHERE u.repuesto_id = r2.id) AS marcas
    FROM repuestos r2 WHERE r2.id <> $1 AND ${R.SQL_NORMALIZAR('r2.medidas')} = $2
    ORDER BY r2.nombre LIMIT 10`, [r.id, R.normalizar(r.medidas)]) : [];
  const volver = idDe(req.query.modelo) || (ubicaciones[0] && ubicaciones[0].modelo_id) || null;
  res.render('repuestos/ficha', {
    r, codigos, equivalencias, ubicaciones, modelos, mismas, volver, R,
    stockModo: require('../stock').config().modo,
  });
});

router.post('/repuestos/:id', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const b = req.body;
  const nombre = txt(b.nombre, 160);
  if (!nombre) {
    req.flash('error', 'La pieza necesita un nombre.');
    return res.redirect(`/repuestos/${id}#editar`);
  }
  await db.query(`
    UPDATE repuestos SET nombre = $2, tipo = $3, generico = $4, medidas = $5, sellos = $6, exclusivo = $7,
      estado = $8, nota = $9, no_confundir = $10, fuentes = $11, actualizado_en = now()
    WHERE id = $1`,
  [id, nombre, enLista(R.TIPOS, b.tipo, 'otro'), txt(b.generico, 120), txt(b.medidas, 60), txt(b.sellos, 300),
    b.exclusivo === '1', enLista(R.ESTADOS, b.estado, 'por_verificar'), txt(b.nota), txt(b.no_confundir), txt(b.fuentes, 300)]);
  req.flash('ok', 'Pieza actualizada.');
  res.redirect(`/repuestos/${id}`);
});

router.post('/repuestos/:id/verificar', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  if (req.body.accion === 'quitar') {
    await db.query('UPDATE repuestos SET verificado_por = NULL, verificado_en = NULL, verificado_nota = NULL, actualizado_en = now() WHERE id = $1', [id]);
    req.flash('aviso', 'Se quitó la verificación.');
  } else {
    const medidas = txt(req.body.medidas, 60);
    await db.query(`UPDATE repuestos SET verificado_por = $2, verificado_en = now(), verificado_nota = $3,
                      medidas = COALESCE($4, medidas), actualizado_en = now() WHERE id = $1`,
    [id, req.session.user.id, txt(req.body.nota, 500), medidas]);
    req.flash('ok', 'Pieza verificada en el taller.');
  }
  res.redirect(`/repuestos/${id}`);
});

/* ---------- Códigos ---------- */

router.post('/repuestos/:id/codigos', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const codigo = txt(req.body.codigo, 80);
  if (codigo) {
    await db.query(`INSERT INTO repuesto_codigos (repuesto_id, fuente, codigo, nota, orden)
                    VALUES ($1,$2,$3,$4,(SELECT COALESCE(max(orden),0)+1 FROM repuesto_codigos WHERE repuesto_id = $1))`,
    [id, txt(req.body.fuente, 80) || 'Sin fuente', codigo, txt(req.body.nota, 200)]);
    await tocar(id);
  }
  res.redirect(`/repuestos/${id}#codigos`);
});

router.post('/repuestos/:id/codigos/:cid/eliminar', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  await db.query('DELETE FROM repuesto_codigos WHERE id = $1 AND repuesto_id = $2', [idDe(req.params.cid) || 0, id]);
  res.redirect(`/repuestos/${id}#codigos`);
});

/* ---------- Qué sirve (equivalencias) ---------- */

router.post('/repuestos/:id/equivalencias', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const desc = txt(req.body.descripcion, 200);
  if (desc) {
    await db.query(`INSERT INTO repuesto_equivalencias (repuesto_id, nivel, descripcion, nota, orden)
                    VALUES ($1,$2,$3,$4,(SELECT COALESCE(max(orden),0)+1 FROM repuesto_equivalencias WHERE repuesto_id = $1))`,
    [id, enLista(R.NIVELES, req.body.nivel, 'directo'), desc, txt(req.body.nota, 500)]);
    await tocar(id);
  }
  res.redirect(`/repuestos/${id}#sirve`);
});

router.post('/repuestos/:id/equivalencias/:eid/eliminar', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  await db.query('DELETE FROM repuesto_equivalencias WHERE id = $1 AND repuesto_id = $2', [idDe(req.params.eid) || 0, id]);
  res.redirect(`/repuestos/${id}#sirve`);
});

/* ---------- Dónde va (motores y posición) ---------- */

router.post('/repuestos/:id/ubicaciones', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const modeloId = idDe(req.body.modelo_id);
  if (modeloId) {
    const pos = txt(req.body.posicion, 10);
    await db.query(`INSERT INTO repuesto_ubicaciones (repuesto_id, modelo_id, posicion, cantidad, nota, orden) VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, modeloId, pos, cantidadDe(req.body.cantidad), txt(req.body.nota, 200), /^\d+$/.test(pos || '') ? parseInt(pos, 10) : 900]);
    await tocar(id);
  }
  res.redirect(`/repuestos/${id}#donde`);
});

router.post('/repuestos/:id/ubicaciones/:uid/eliminar', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  await db.query('DELETE FROM repuesto_ubicaciones WHERE id = $1 AND repuesto_id = $2', [idDe(req.params.uid) || 0, id]);
  res.redirect(`/repuestos/${id}#donde`);
});

/* ---------- SKU de Kuranko ---------- */

router.post('/repuestos/:id/kuranko', async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const sku = txt(req.body.sku, 80);
  await db.query('UPDATE repuestos SET kuranko_sku = $2, kuranko_nombre = $3, actualizado_en = now() WHERE id = $1',
    [id, sku, sku ? txt(req.body.nombre, 200) : null]);
  req.flash('ok', sku ? `Enlazada con el SKU ${sku} de Kuranko.` : 'Se quitó el SKU de Kuranko.');
  res.redirect(`/repuestos/${id}#kuranko`);
});

/* ---------- Foto de la pieza ---------- */

router.post('/repuestos/:id/foto', express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
  const id = idDe(req.params.id) || 0;
  if (!esImagen(req.body)) return res.status(400).json({ error: 'El archivo no es una imagen válida' });
  const r = await db.query(`UPDATE repuestos SET foto = $2, foto_mime = $3, foto_ancho = $4, foto_alto = $5, actualizado_en = now() WHERE id = $1`,
    [id, req.body, req.body[0] === 0xff ? 'image/jpeg' : 'image/png', idDe(req.query.ancho), idDe(req.query.alto)]);
  if (!r.rowCount) return res.status(404).json({ error: 'La pieza no existe' });
  res.json({ ok: true });
});

router.get('/repuestos/:id/foto', async (req, res) => {
  const f = await db.one('SELECT foto, foto_mime FROM repuestos WHERE id = $1 AND foto IS NOT NULL', [idDe(req.params.id) || 0]);
  if (!f) return res.status(404).end();
  res.set('Content-Type', f.foto_mime);
  res.set('Cache-Control', 'private, max-age=300');
  res.send(f.foto);
});

/* ---------- Eliminar (admin) ---------- */

router.post('/repuestos/:id/eliminar', requireAdmin, async (req, res) => {
  const id = idDe(req.params.id) || 0;
  const u = await db.one('SELECT min(modelo_id) AS modelo FROM repuesto_ubicaciones WHERE repuesto_id = $1', [id]);
  await db.query('DELETE FROM repuestos WHERE id = $1', [id]);
  req.flash('ok', 'Pieza eliminada del catálogo.');
  res.redirect(u && u.modelo ? `/repuestos?modelo=${u.modelo}` : '/repuestos');
});

module.exports = router;
