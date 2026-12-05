const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const h = require('../helpers');
const Ordenes = require('../ordenes');
const stock = require('../stock');
const config = require('../config');
const M = require('../motores');
const nube = require('../nube');
const { requireAdmin } = require('../auth');

const router = express.Router();

const num = (v, def = 0) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(String(v).replace(/[^\d.,-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : def;
};
const txt = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};

function limpiarChecklist(tipo, valores, obs) {
  const items = h.checklistDe(tipo);
  const validos = new Set(h.CHECK_VALORES.map((c) => c.key));
  const out = {};
  for (const [k] of items) {
    if (valores && validos.has(valores[k])) out[k] = valores[k];
  }
  if (txt(obs)) out._obs = txt(obs);
  return out;
}

async function mecanicos() {
  return db.many(`SELECT id, nombre FROM usuarios WHERE activo AND rol IN ('admin','mecanico') ORDER BY nombre`);
}

async function cargar(req, res) {
  const id = parseInt(req.params.id, 10);
  const o = Number.isInteger(id) ? await Ordenes.obtener(id) : null;
  if (!o) res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'Esa orden no existe.' });
  return o;
}

/* ---------- Listado ---------- */

router.get('/ordenes', async (req, res) => {
  const estado = txt(req.query.estado);
  const q = txt(req.query.q);
  const where = [];
  const params = [];
  if (estado === 'activas') where.push(`o.estado = ANY($${params.push(h.ESTADOS_ACTIVOS)})`);
  else if (estado && h.ESTADO[estado]) where.push(`o.estado = $${params.push(estado)}`);
  if (q) {
    const idBuscado = parseInt(q.replace(/\D/g, ''), 10);
    const p = params.push(`%${q}%`);
    let cond = `c.nombre ILIKE $${p} OR c.telefono ILIKE $${p} OR e.marca ILIKE $${p} OR e.modelo ILIKE $${p} OR e.serial ILIKE $${p}
                OR replace(e.placa, ' ', '') ILIKE replace($${p}, ' ', '') OR replace(sm.serial, ' ', '') ILIKE replace($${p}, ' ', '')`;
    if (Number.isInteger(idBuscado)) cond += ` OR o.id = $${params.push(idBuscado)}`;
    where.push(`(${cond})`);
  }
  const ordenes = await db.many(`
    SELECT o.id, o.estado, o.fecha_ingreso, o.fecha_estimada, o.problema,
           c.nombre AS cliente_nombre, COALESCE(e.tipo, 'motor') AS equipo_tipo, COALESCE(e.marca, smb.nombre) AS equipo_marca, COALESCE(e.modelo, smm.nombre) AS equipo_modelo,
           e.placa AS equipo_placa, m.nombre AS mecanico_nombre
    FROM ordenes o JOIN clientes c ON c.id = o.cliente_id LEFT JOIN equipos e ON e.id = o.equipo_id LEFT JOIN motores sm ON sm.id = o.motor_id LEFT JOIN motor_marcas smb ON smb.id = sm.marca_id LEFT JOIN motor_modelos smm ON smm.id = sm.modelo_id
    LEFT JOIN usuarios m ON m.id = o.mecanico_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY o.id DESC LIMIT 200`, params);
  res.render('ordenes/lista', { ordenes, estado: estado || '', q: q || '' });
});

/* ---------- Nueva orden ---------- */

router.get('/ordenes/nueva', async (req, res) => {
  let cliente = null;
  let equipos = [];
  const cid = parseInt(req.query.cliente_id, 10);
  if (Number.isInteger(cid)) {
    cliente = await db.one('SELECT * FROM clientes WHERE id = $1', [cid]);
    if (cliente) equipos = await db.many('SELECT * FROM equipos WHERE cliente_id = $1 ORDER BY id DESC', [cid]);
  }
  const diagnosticos = await db.many(
    `SELECT s.* FROM catalogo_servicios s WHERE s.activo AND s.categoria = 'diagnostico'
       AND (s.tipo = 'paquete' OR NOT EXISTS (SELECT 1 FROM paquete_trabajos pt WHERE pt.trabajo_id = s.id))
     ORDER BY (s.tipo = 'paquete') DESC, s.tipo_equipo NULLS LAST, s.orden, s.nombre`);
  const motoresCliente = cliente ? await db.many(`
    SELECT mt.id, mt.serial, ma.nombre AS marca, mo.nombre AS modelo FROM motores mt
    JOIN motor_marcas ma ON ma.id = mt.marca_id LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
    WHERE mt.cliente_id = $1 ORDER BY mt.id DESC`, [cliente.id]) : [];
  const motorId = parseInt(req.query.motor_id, 10) || null;
  const marcas = await M.marcasConModelos();
  const tarifas = {};
  for (const t of h.tipos()) tarifas[t.key] = await config.tarifaPara(t.key);
  res.render('ordenes/nueva', {
    cliente, equipos, equipoId: parseInt(req.query.equipo_id, 10) || null,
    mecanicos: await mecanicos(), diagnosticos, tarifas, error: null, motoresCliente, motorId, marcas,
  });
});

router.post('/ordenes', async (req, res) => {
  const b = req.body;
  const userId = req.session.user.id;
  const problema = txt(b.problema);
  const clienteExistente = Number.isInteger(parseInt(b.cliente_id, 10));
  const tieneMotor = Number.isInteger(parseInt(b.motor_id, 10)) || (txt(b.motor_serial) && parseInt(b.motor_marca_id, 10));
  const errorForm = !problema ? 'Describe el problema o el servicio solicitado.'
    : !clienteExistente && !txt(b.cliente_nombre) ? 'Elige un cliente o escribe el nombre del cliente nuevo.'
    : b.solo_motor === '1' && !tieneMotor ? 'Si vino solo el motor, elige el motor o escribe su marca y número de serie.'
    : null;
  if (errorForm) {
    req.flash('error', errorForm);
    return res.redirect(clienteExistente ? `/ordenes/nueva?cliente_id=${parseInt(b.cliente_id, 10)}` : '/ordenes/nueva');
  }

  const id = await db.tx(async (cx) => {
    // Cliente: existente o nuevo
    let clienteId = parseInt(b.cliente_id, 10);
    if (!Number.isInteger(clienteId)) {
      const nombre = txt(b.cliente_nombre);
      if (!nombre) throw new Error('Falta el nombre del cliente');
      clienteId = (await cx.query(
        `INSERT INTO clientes (nombre, telefono, email, documento, perfil) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [nombre, txt(b.cliente_telefono), txt(b.cliente_email), txt(b.cliente_documento),
          h.PERFILES.some((x) => x.key === b.cliente_perfil) ? b.cliente_perfil : 'normal']
      )).rows[0].id;
    }

    // Equipo: existente (del mismo cliente), nuevo, o ninguno si vino solo el motor
    let equipoId = parseInt(b.equipo_id, 10);
    let tipo;
    if (b.solo_motor === '1') {
      equipoId = null;
      tipo = 'motor';
    } else if (Number.isInteger(equipoId)) {
      const e = (await cx.query('SELECT tipo FROM equipos WHERE id = $1 AND cliente_id = $2', [equipoId, clienteId])).rows[0];
      if (!e) throw new Error('El equipo no pertenece a ese cliente');
      tipo = e.tipo;
    } else {
      tipo = h.tipo(b.equipo_tipo) ? b.equipo_tipo : 'otro';
      const anio = parseInt(b.equipo_anio, 10);
      equipoId = (await cx.query(
        `INSERT INTO equipos (cliente_id, tipo, marca, modelo, serial, color, detalles, placa, anio)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [clienteId, tipo, txt(b.equipo_marca), txt(b.equipo_modelo), txt(b.equipo_serial), txt(b.equipo_color),
          txt(b.equipo_detalles), txt(b.equipo_placa) && txt(b.equipo_placa).toUpperCase().replace(/\s+/g, ''),
          anio >= 1900 && anio <= 2100 ? anio : null]
      )).rows[0].id;
    }

    // Motor: uno ya registrado o uno nuevo identificado por su número de serie
    let motorId = null;
    let avisoMotor = null;
    const motorElegido = parseInt(b.motor_id, 10);
    if (Number.isInteger(motorElegido)) {
      motorId = motorElegido;
      const antes = (await cx.query('SELECT c.nombre FROM motores mt LEFT JOIN clientes c ON c.id = mt.cliente_id WHERE mt.id = $1', [motorId])).rows[0];
      if (await M.asignarPropietario(motorId, clienteId, 'Traído al taller por este cliente', cx)) {
        avisoMotor = `El motor pasó a nombre de este cliente${antes && antes.nombre ? ' (antes: ' + antes.nombre + ')' : ''}.`;
      }
      await cx.query('UPDATE motores SET equipo_id = $2 WHERE id = $1', [motorId, equipoId]);
    } else if (txt(b.motor_serial) && parseInt(b.motor_marca_id, 10)) {
      const r = await M.registrarOEncontrar({
        marcaId: parseInt(b.motor_marca_id, 10), modeloId: parseInt(b.motor_modelo_id, 10) || null,
        serial: b.motor_serial, clienteId, equipoId,
      }, cx);
      motorId = r.id;
      if (r.transferido) avisoMotor = 'Ese número de serie ya estaba registrado a nombre de otro cliente: el motor pasó a este cliente y su historial se conserva.';
      else if (!r.nuevo) avisoMotor = 'Ese número de serie ya estaba registrado: se usó el mismo motor con su historial.';
    }

    const checklist = limpiarChecklist(tipo, b.chk && b.chk[tipo], b.chk_obs);
    const token = crypto.randomBytes(12).toString('base64url');
    const ordenId = (await cx.query(
      `INSERT INTO ordenes (token, cliente_id, equipo_id, mecanico_id, problema, checklist_entrada,
                            fecha_estimada, anticipo, kilometraje, creado_por, motor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [token, clienteId, equipoId, parseInt(b.mecanico_id, 10) || null, problema, checklist,
        txt(b.fecha_estimada), num(b.anticipo), parseInt(String(b.kilometraje || '').replace(/\D/g, ''), 10) || null, userId, motorId]
    )).rows[0].id;
    await Ordenes.nota(ordenId, userId, 'Orden creada · Recibido', { tipo: 'estado', visible: true, client: cx });
    if (avisoMotor) {
      await Ordenes.nota(ordenId, userId, avisoMotor, { tipo: 'sistema', client: cx });
      req.flash('aviso', avisoMotor);
    }
    return ordenId;
  });

  // Diagnóstico inicial cobrado por horas
  const diagId = parseInt(b.diagnostico_id, 10);
  if (Number.isInteger(diagId)) {
    const o = await Ordenes.obtener(id);
    const r = await Ordenes.agregarServicioCatalogo(o, diagId, userId);
    if (r.avisos && r.avisos.length) req.flash('aviso', r.avisos.join(' '));
  }

  // Cliente nuevo: si ya existe en Kuranko (mismo DNI/RUC o teléfono), queda vinculado con su Kommo
  if (!Number.isInteger(parseInt(b.cliente_id, 10))) {
    const o = await db.one('SELECT cliente_id FROM ordenes WHERE id = $1', [id]);
    if (o) await require('../kuranko-clientes').sincronizar(o.cliente_id).catch(() => {});
  }

  if (!req.session.flash) req.flash('ok', `Orden ${h.numeroOrden(id)} creada.`);
  res.redirect(`/ordenes/${id}`);
});

/* ---------- Detalle ---------- */

router.get('/ordenes/:id', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  // Si al cliente le falta Kuranko o Kommo, se revisa (como mucho cada 10 minutos) para mostrarlo al día
  if ((!o.cliente_kuranko_id || !o.cliente_kommo_id) && stock.config().modo === 'kuranko'
      && (!o.cliente_kuranko_revisado_en || Date.now() - new Date(o.cliente_kuranko_revisado_en) > 10 * 60 * 1000)) {
    const k = await require('../kuranko-clientes').sincronizar(o.cliente_id).catch(() => null);
    if (k) { o.cliente_kuranko_id = k.kuranko_id; o.cliente_kommo_id = k.kommo_id; }
  }
  const [catalogo, mecs, tarifa] = await Promise.all([
    db.many(`SELECT s.*, (SELECT count(*)::int FROM catalogo_items i WHERE i.servicio_id = s.id) AS n_items,
               (SELECT count(*)::int FROM paquete_trabajos pt WHERE pt.paquete_id = s.id) AS n_trabajos,
               (SELECT sum(t.horas) FROM paquete_trabajos pt JOIN catalogo_servicios t ON t.id = pt.trabajo_id WHERE pt.paquete_id = s.id) AS horas_paquete
             FROM catalogo_servicios s WHERE s.activo AND (s.tipo_equipo IS NULL OR s.tipo_equipo = $1)
             ORDER BY s.tipo DESC, s.orden, s.nombre`, [o.equipo_tipo]),
    mecanicos(),
    config.tarifaPara(o.equipo_tipo),
  ]);
  const base = `${req.protocol}://${req.get('host')}`;
  const enlace = `${process.env.APP_URL || base}/t/${o.token}`;
  const sugeridos = o.motor ? catalogo.filter((c) => [o.motor.preventivo_id, o.motor.overhaul_id].includes(c.id)) : [];
  const marcas = o.motor ? [] : await M.marcasConModelos();
  const motoresCliente = o.motor ? [] : await db.many(`
    SELECT mt.id, mt.serial, ma.nombre AS marca, mo.nombre AS modelo FROM motores mt
    JOIN motor_marcas ma ON ma.id = mt.marca_id LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
    WHERE mt.cliente_id = $1 ORDER BY mt.id DESC`, [o.cliente_id]);
  const ultInf = await db.one('SELECT firma FROM informes WHERE orden_id = $1 ORDER BY id DESC LIMIT 1', [o.id]);
  const informeDesactualizado = !!(ultInf && ultInf.firma && ultInf.firma !== require('../informe').firma(o));
  res.render('ordenes/detalle', { o, catalogo, mecanicos: mecs, enlace, tarifa, stockModo: stock.config().modo, sugeridos, marcas, motoresCliente, informeDesactualizado });
});

router.post('/ordenes/:id/estado', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const nuevo = req.body.estado;
  const comentario = txt(req.body.comentario);
  if (!h.ESTADO[nuevo]) return res.redirect(`/ordenes/${o.id}`);
  if (nuevo === o.estado) {
    // Mismo estado: si escribió un comentario, se envía igual al cliente
    if (comentario) {
      await Ordenes.nota(o.id, req.session.user.id, comentario, { tipo: 'nota', visible: true });
      await Ordenes.tocar(o.id);
      req.flash('ok', 'Comentario publicado: el cliente lo ve en su enlace.');
    }
    return res.redirect(`/ordenes/${o.id}`);
  }
  await db.query(
    `UPDATE ordenes SET estado = $2, actualizado_en = now(),
       fecha_entrega = CASE WHEN $2 = 'entregado' THEN now() ELSE NULL END
     WHERE id = $1`, [o.id, nuevo]);
  await Ordenes.nota(o.id, req.session.user.id,
    `${h.estadoLabel(o.estado)} → ${h.estadoLabel(nuevo)}${comentario ? ' · ' + comentario : ''}`,
    { tipo: 'estado', visible: true });
  // Servicio terminado: el PDF del informe pasa a OneDrive y se borra del portal (sin hacer esperar)
  if (['entregado', 'cancelado'].includes(nuevo)) {
    const inf = await db.one('SELECT * FROM informes WHERE orden_id = $1 AND pdf IS NOT NULL ORDER BY id DESC LIMIT 1', [o.id]);
    if (inf) require('../informe').moverANube(inf).catch((e) => console.error('Informe a OneDrive:', e.message));
  }
  res.redirect(`/ordenes/${o.id}`);
});

router.post('/ordenes/:id/datos', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const b = req.body;
  await db.query(
    `UPDATE ordenes SET problema = COALESCE($2, problema), diagnostico = $3, mecanico_id = $4,
       fecha_estimada = $5, anticipo = $6, descuento = $7, kilometraje = $8, actualizado_en = now() WHERE id = $1`,
    [o.id, txt(b.problema), txt(b.diagnostico), parseInt(b.mecanico_id, 10) || null,
      txt(b.fecha_estimada), num(b.anticipo), num(b.descuento),
      parseInt(String(b.kilometraje || '').replace(/\D/g, ''), 10) || null]);
  if (num(b.descuento) !== o.descuento) await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  req.flash('ok', 'Datos guardados.');
  res.redirect(`/ordenes/${o.id}#datos`);
});

router.post('/ordenes/:id/checklist/:cual', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const col = req.params.cual === 'salida' ? 'checklist_salida' : 'checklist_entrada';
  const data = limpiarChecklist(o.equipo_tipo, req.body.chk, req.body.chk_obs);
  await db.query(`UPDATE ordenes SET ${col} = $2, actualizado_en = now() WHERE id = $1`, [o.id, data]);
  req.flash('ok', `Checklist de ${req.params.cual === 'salida' ? 'salida' : 'entrada'} guardado.`);
  res.redirect(`/ordenes/${o.id}#checklist`);
});

/* ---------- Mano de obra ---------- */

router.post('/ordenes/:id/servicios', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const b = req.body;
  const catId = parseInt(b.catalogo_id, 10);
  if (Number.isInteger(catId)) {
    const r = await Ordenes.agregarServicioCatalogo(o, catId, req.session.user.id);
    if (r.avisos && r.avisos.length) req.flash('aviso', r.avisos.join(' '));
  } else {
    // Servicio manual: por horas (horas × tarifa) o con valor fijo
    const descripcion = txt(b.descripcion);
    if (!descripcion) {
      req.flash('error', 'Escribe la descripción del trabajo.');
      return res.redirect(`/ordenes/${o.id}#servicios`);
    }
    const hrs = num(b.horas, null);
    const fijo = num(b.precio_unit, null);
    const categoria = h.CATEGORIAS.some((c) => c.key === b.categoria) ? b.categoria : 'adicional';
    let tarifa = null;
    let precio = fijo || 0;
    if (hrs && fijo === null) {
      tarifa = await config.tarifaPara(o.equipo_tipo);
      precio = hrs * tarifa;
    }
    const linea = await db.one(
      `INSERT INTO orden_servicios (orden_id, descripcion, categoria, horas, tarifa_hora, cantidad, precio_unit)
       VALUES ($1,$2,$3,$4,$5,1,$6) RETURNING id`,
      [o.id, descripcion, categoria, hrs || null, tarifa, precio]);
    await db.query('INSERT INTO orden_pasos (orden_id, orden_servicio_id, descripcion, horas) VALUES ($1,$2,$3,$4)',
      [o.id, linea.id, descripcion, hrs || null]);
    await Ordenes.actualizarCreditoDiagnostico(o.id);
  }
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#servicios`);
});

// Ajustar horas, tarifa o valor de una línea de mano de obra
router.post('/ordenes/:id/servicios/:sid', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const sid = parseInt(req.params.sid, 10) || 0;
  const linea = o.servicios.find((x) => x.id === sid);
  if (!linea) return res.redirect(`/ordenes/${o.id}#servicios`);
  if (linea.es_credito) return res.redirect(`/ordenes/${o.id}#servicios`);
  const b = req.body;
  let hrs = linea.horas;
  let tarifa = null;
  let precio;
  if (linea.tarifa_hora !== null) {
    // Línea por horas: horas × tarifa
    hrs = num(b.horas, linea.horas) || 0;
    tarifa = num(b.tarifa_hora, linea.tarifa_hora);
    precio = hrs * tarifa;
  } else {
    // Precio fijo (paquetes o trabajos con valor fijo)
    precio = num(b.precio_unit, linea.precio_unit);
  }
  const categoria = h.CATEGORIAS.some((c) => c.key === b.categoria) ? b.categoria : linea.categoria;
  await db.query('UPDATE orden_servicios SET horas = $3, tarifa_hora = $4, precio_unit = $5, cantidad = 1, categoria = $6 WHERE id = $1 AND orden_id = $2',
    [sid, o.id, hrs, tarifa, precio, categoria]);
  await Ordenes.actualizarCreditoDiagnostico(o.id);
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#servicios`);
});

// Actualizar una línea con el precio actual del catálogo
router.post('/ordenes/:id/servicios/:sid/precio-catalogo', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const linea = o.servicios.find((x) => x.id === (parseInt(req.params.sid, 10) || 0));
  if (linea && linea.catalogo_id && !linea.es_credito) {
    const cat = await db.one('SELECT * FROM catalogo_servicios WHERE id = $1', [linea.catalogo_id]);
    if (cat) {
      const v = await Ordenes.valorCatalogo(cat, await Ordenes.trabajosDe(cat), o.equipo_tipo);
      await db.query('UPDATE orden_servicios SET horas = $3, tarifa_hora = $4, precio_unit = $5, cantidad = 1 WHERE id = $1 AND orden_id = $2',
        [linea.id, o.id, v.horas, v.tarifa, v.precio]);
      await Ordenes.actualizarCreditoDiagnostico(o.id);
      await Ordenes.tocar(o.id);
      await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
      req.flash('ok', `Precio actualizado: ${h.dinero(v.precio)}.`);
    }
  }
  res.redirect(`/ordenes/${o.id}#servicios`);
});

// Pedir al cliente que confirme cómo entregó su equipo: se registra cuándo se pidió (corre el plazo) y se abre WhatsApp
router.get('/ordenes/:id/recepcion/pedir', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const horas = o.recepcion.horas;
  await db.query('UPDATE ordenes SET recepcion_pedida_en = now() WHERE id = $1', [o.id]);
  await Ordenes.nota(o.id, req.session.user.id, `Se pidió al cliente por WhatsApp confirmar cómo entregó su equipo (si no hay observaciones en ${horas} h, queda conforme).`, { tipo: 'sistema', visible: false });
  const enlace = `${process.env.APP_URL || `${req.protocol}://${req.get('host')}`}/t/${o.token}`;
  const msg = `Hola ${o.cliente_nombre.split(' ')[0]}, te escribimos de ${h.nombreTaller()}. Aquí están las fotos de cómo recibimos tu ${o.equipo_id ? 'equipo' : 'motor'} (orden ${o.numero}). `
    + `Por favor revísalas y confírmalo con el botón: ${enlace}#tab-ingreso\n\n`
    + `Si no recibimos observaciones en las próximas ${horas} horas, consideraremos conforme el estado en que recibimos el equipo.`;
  res.redirect(h.waLink(o.cliente_telefono, msg));
});

// Eliminar una orden completa (solo administrador). Pide escribir el número para evitar errores.
router.post('/ordenes/:id/eliminar', requireAdmin, async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const escrito = String((req.body || {}).confirmar || '').trim().toUpperCase().replace(/\s+/g, '');
  const ok = [o.numero, String(o.id), o.numero.replace('OS-', '')].some((x) => x.toUpperCase() === escrito)
    || o.numero.replace(/^OS-0*/, '') === escrito.replace(/^OS-0*/, '');
  if (!ok) {
    req.flash('error', `Para eliminar escribe ${o.numero} en la casilla.`);
    return res.redirect(`/ordenes/${o.id}#eliminar`);
  }
  await nube.borrarCarpetaOrden(o.id).catch(() => {});
  await db.query('DELETE FROM ordenes WHERE id = $1', [o.id]);
  // Si era la última orden, el número se libera: la siguiente vuelve a usar ese número
  await db.query(`SELECT setval(pg_get_serial_sequence('ordenes', 'id'), COALESCE((SELECT MAX(id) FROM ordenes), 0) + 1, false)`);
  req.flash('ok', `Orden ${o.numero} eliminada.`);
  res.redirect('/ordenes');
});

router.post('/ordenes/:id/servicios/:sid/eliminar', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  await db.query('DELETE FROM orden_servicios WHERE id = $1 AND orden_id = $2 AND NOT es_credito', [req.params.sid, o.id]);
  await Ordenes.actualizarCreditoDiagnostico(o.id);
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#servicios`);
});

/* ---------- Repuestos (desde el stock del sistema de ventas) ---------- */

router.post('/ordenes/:id/repuestos', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const b = req.body;
  const cantidad = Math.max(num(b.cantidad, 1), 0.01);
  let sku = txt(b.sku);
  let nombre = txt(b.nombre);
  let precio = num(b.precio_unit, null);
  let origen = 'manual';

  if (sku && b.origen === 'stock') {
    // Se toma el dato fresco del inventario para que el SKU y el nombre sean exactos
    try {
      const p = await stock.porSku(sku);
      if (p) {
        sku = p.sku;
        nombre = p.nombre;
        if (precio === null) precio = p.precio;
        origen = 'stock';
        if (p.stock !== null && cantidad > p.stock) {
          req.flash('aviso', `Ojo: en el sistema de ventas solo hay ${h.cantidad(p.stock)} de ${p.sku}.`);
        }
      }
    } catch (e) {
      console.error('Stock no disponible:', e.message);
      origen = 'stock'; // se guarda con los datos que vinieron del buscador
    }
  }
  if (!nombre) {
    req.flash('error', 'Falta el nombre del repuesto.');
    return res.redirect(`/ordenes/${o.id}#repuestos`);
  }

  // Si ya está el mismo SKU, se suma la cantidad
  const existente = sku
    ? await db.one('SELECT id FROM orden_repuestos WHERE orden_id = $1 AND sku = $2 AND orden_servicio_id IS NULL', [o.id, sku])
    : null;
  if (existente) {
    await db.query('UPDATE orden_repuestos SET cantidad = cantidad + $2 WHERE id = $1', [existente.id, cantidad]);
  } else {
    await db.query(
      `INSERT INTO orden_repuestos (orden_id, sku, nombre, cantidad, precio_unit, origen, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [o.id, sku, nombre, cantidad, precio || 0, origen, req.session.user.id]);
  }
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#repuestos`);
});

router.post('/ordenes/:id/repuestos/:rid', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  await db.query(
    'UPDATE orden_repuestos SET cantidad = $3, precio_unit = $4 WHERE id = $1 AND orden_id = $2',
    [req.params.rid, o.id, Math.max(num(req.body.cantidad, 1), 0.01), num(req.body.precio_unit)]);
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#repuestos`);
});

router.post('/ordenes/:id/repuestos/:rid/eliminar', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  await db.query('DELETE FROM orden_repuestos WHERE id = $1 AND orden_id = $2', [req.params.rid, o.id]);
  await Ordenes.tocar(o.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#repuestos`);
});

/* ---------- Pasos de trabajo ---------- */

router.post('/ordenes/:id/pasos/:pid', async (req, res) => {
  const ordenId = parseInt(req.params.id, 10) || 0;
  const pid = parseInt(req.params.pid, 10) || 0;
  const r = await db.one(
    `UPDATE orden_pasos SET hecho_en = CASE WHEN hecho_en IS NULL THEN now() ELSE NULL END,
       hecho_por = CASE WHEN hecho_en IS NULL THEN $3::int ELSE NULL END
     WHERE id = $1 AND orden_id = $2 RETURNING hecho_en`, [pid, ordenId, req.session.user.id]);
  if (r) await Ordenes.tocar(ordenId);
  if (req.get('Accept') && req.get('Accept').includes('application/json')) {
    const c = await db.one(`SELECT count(*)::int AS total, count(hecho_en)::int AS hechos FROM orden_pasos WHERE orden_id = $1`, [ordenId]);
    return res.json({ ok: !!r, hecho: !!(r && r.hecho_en), por: req.session.user.nombre, ...c });
  }
  res.redirect(`/ordenes/${ordenId}#servicios`);
});

/* ---------- Aprobación del presupuesto ---------- */

router.post('/ordenes/:id/aprobacion', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const a = req.body.accion;
  if (a === 'aprobar') await Ordenes.aprobar(o.id, 'taller', req.session.user.id);
  else if (a === 'rechazar') await Ordenes.rechazar(o.id, 'taller', req.session.user.id);
  else if (a === 'quitar') await Ordenes.quitarAprobacion(o.id, req.session.user.id);
  await Ordenes.invalidarRegistroVentas(o.id, req.session.user.id);
  res.redirect(`/ordenes/${o.id}#aprobacion`);
});

/* ---------- Motor de la orden ---------- */

router.post('/ordenes/:id/motor', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const b = req.body;
  let motorId = parseInt(b.motor_id, 10) || null;
  let aviso = null;
  if (!motorId && txt(b.motor_serial) && parseInt(b.motor_marca_id, 10)) {
    const r = await M.registrarOEncontrar({
      marcaId: parseInt(b.motor_marca_id, 10), modeloId: parseInt(b.motor_modelo_id, 10) || null,
      serial: b.motor_serial, clienteId: o.cliente_id, equipoId: o.equipo_id,
    });
    motorId = r.id;
    if (r.transferido) aviso = 'Ese número de serie ya estaba registrado a nombre de otro cliente: el motor pasó a este cliente y conserva su historial.';
  } else if (motorId) {
    if (await M.asignarPropietario(motorId, o.cliente_id, 'Traído al taller por este cliente')) aviso = 'El motor pasó a nombre de este cliente.';
  }
  if (!motorId) {
    req.flash('error', 'Elige un motor del cliente o escribe marca y número de serie.');
    return res.redirect(`/ordenes/${o.id}#motor`);
  }
  await db.query('UPDATE ordenes SET motor_id = $2, actualizado_en = now() WHERE id = $1', [o.id, motorId]);
  if (aviso) {
    await Ordenes.nota(o.id, req.session.user.id, aviso, { tipo: 'sistema' });
    req.flash('aviso', aviso);
  } else req.flash('ok', 'Motor vinculado a la orden.');
  res.redirect(`/ordenes/${o.id}#motor`);
});

/* ---------- Notas ---------- */

router.post('/ordenes/:id/notas', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const texto = txt(req.body.texto);
  if (texto) {
    await Ordenes.nota(o.id, req.session.user.id, texto, { visible: req.body.visible_cliente === '1' });
    await Ordenes.tocar(o.id);
  }
  res.redirect(`/ordenes/${o.id}#notas`);
});

/* ---------- Ticket y resumen para ventas ---------- */

router.get('/ordenes/:id/ticket', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  const base = `${req.protocol}://${req.get('host')}`;
  res.render('ordenes/ticket', { o, enlace: `${process.env.APP_URL || base}/t/${o.token}` });
});

router.get('/ordenes/:id/resumen', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  res.render('ordenes/resumen', { o, skuManoObra: process.env.SKU_MANO_OBRA || '' });
});

router.post('/ordenes/:id/ventas', async (req, res) => {
  const o = await cargar(req, res);
  if (!o) return;
  if (req.body.accion === 'desmarcar') {
    await db.query('UPDATE ordenes SET ventas_registrado_en = NULL, ventas_registrado_por = NULL WHERE id = $1', [o.id]);
    await Ordenes.nota(o.id, req.session.user.id, 'Se desmarcó el registro en el sistema de ventas.', { tipo: 'sistema' });
  } else {
    await db.query('UPDATE ordenes SET ventas_registrado_en = now(), ventas_registrado_por = $2 WHERE id = $1', [o.id, req.session.user.id]);
    await Ordenes.nota(o.id, req.session.user.id, 'Repuestos y mano de obra registrados en el sistema de ventas.', { tipo: 'sistema' });
    req.flash('ok', `${o.numero} marcada como registrada en ventas.`);
  }
  const volver = req.body.volver;
  res.redirect(volver && volver.startsWith('/') && !volver.startsWith('//') ? volver : `/ordenes/${o.id}/resumen`);
});

module.exports = router;
