// Lógica de datos de las órdenes de servicio (compartida por rutas internas y públicas)
const db = require('./db');
const h = require('./helpers');
const config = require('./config');
const stock = require('./stock');

const SELECT_ORDEN = `
  SELECT o.*,
         c.nombre AS cliente_nombre, c.telefono AS cliente_telefono, c.email AS cliente_email,
         c.documento AS cliente_documento, c.kuranko_id AS cliente_kuranko_id, c.kommo_id AS cliente_kommo_id, c.kuranko_revisado_en AS cliente_kuranko_revisado_en,
         COALESCE(e.tipo, 'motor') AS equipo_tipo, COALESCE(e.marca, smb.nombre) AS equipo_marca, COALESCE(e.modelo, smm.nombre) AS equipo_modelo,
         e.serial AS equipo_serial, e.color AS equipo_color, e.detalles AS equipo_detalles,
         e.placa AS equipo_placa, e.anio AS equipo_anio,
         m.nombre AS mecanico_nombre,
         vr.nombre AS ventas_registrado_por_nombre
  FROM ordenes o
  JOIN clientes c ON c.id = o.cliente_id
  LEFT JOIN equipos e ON e.id = o.equipo_id LEFT JOIN motores sm ON sm.id = o.motor_id LEFT JOIN motor_marcas smb ON smb.id = sm.marca_id LEFT JOIN motor_modelos smm ON smm.id = sm.modelo_id
  LEFT JOIN usuarios m ON m.id = o.mecanico_id
  LEFT JOIN usuarios vr ON vr.id = o.ventas_registrado_por`;

// Montos del presupuesto según lo que decida el cliente:
// - siAprueba: todo, descontando el diagnóstico (si está activado y hay trabajo además del diagnóstico)
// - siRechaza: el diagnóstico + los trabajos que ya se hicieron (todos sus pasos marcados) y sus repuestos
// Constancia de recepción (cómo entregó el cliente su equipo):
//  confirmada  → el cliente la confirmó (desde su enlace o al aprobar el presupuesto)
//  tacita      → se le pidió por WhatsApp y pasaron las horas del plazo sin observaciones
//  observada   → el cliente dejó una observación (después del último pedido)
//  esperando   → se le pidió y aún corre el plazo
//  sin_pedir   → todavía no se le pidió
function estadoRecepcion(o, horas = 24) {
  const ent = o.checklist_entrada || {};
  const hayIngreso = (o.fotos || []).some((f) => f.etapa === 'ingreso' && f.visible_cliente !== false)
    || !!ent._obs || h.checklistDe(o.equipo_tipo).some(([k]) => ['obs', 'mal'].includes(ent[k]));
  const base = { hayIngreso, horas, pedida: o.recepcion_pedida_en || null };
  if (o.recepcion_confirmada_en) return { ...base, tipo: 'confirmada', en: o.recepcion_confirmada_en, via: o.recepcion_via || 'enlace' };
  const pedida = o.recepcion_pedida_en ? new Date(o.recepcion_pedida_en) : null;
  const obs = o.recepcion_observacion_en ? new Date(o.recepcion_observacion_en) : null;
  if (obs && (!pedida || obs >= pedida)) return { ...base, tipo: 'observada', en: obs };
  if (pedida) {
    const vence = new Date(pedida.getTime() + horas * 3600000);
    if (Date.now() >= vence.getTime()) return { ...base, tipo: 'tacita', en: vence };
    return { ...base, tipo: 'esperando', vence };
  }
  return { ...base, tipo: 'sin_pedir' };
}

function escenarios(o) {
  const val = (x) => x.cantidad * x.precio_unit;
  const lineas = o.servicios.filter((x) => !x.es_credito);
  const diag = lineas.filter((x) => x.categoria === 'diagnostico').reduce((t, x) => t + val(x), 0);
  const trabajos = lineas.filter((x) => x.categoria !== 'diagnostico');
  const bruto = lineas.reduce((t, x) => t + val(x), 0) + o.repuestos.reduce((t, r) => t + val(r), 0) - (o.descuento || 0);
  const descuentaDiag = o.diagAcreditable && diag > 0 && trabajos.length > 0;
  const hechos = trabajos.filter((x) => (x.pasos || []).length && x.pasos.every((p) => p.hecho_en));
  const idsHechos = new Set(hechos.map((x) => x.id));
  const siRechaza = diag + hechos.reduce((t, x) => t + val(x), 0)
    + o.repuestos.filter((r) => idsHechos.has(r.orden_servicio_id)).reduce((t, r) => t + val(r), 0);
  return {
    bruto: Math.max(0, bruto),
    diag,
    descuentaDiag,
    hayTrabajo: trabajos.length > 0,
    siAprueba: Math.max(0, bruto - (descuentaDiag ? diag : 0)),
    siRechaza,
    hechosAparte: hechos.map((x) => x.descripcion),
  };
}

function calcularTotales(o, servicios, repuestos) {
  const subServicios = servicios.reduce((s, x) => s + x.cantidad * x.precio_unit, 0);
  const subRepuestos = repuestos.reduce((s, x) => s + x.cantidad * x.precio_unit, 0);
  const total = Math.max(0, subServicios + subRepuestos - (o.descuento || 0));
  return {
    servicios: subServicios,
    repuestos: subRepuestos,
    descuento: o.descuento || 0,
    total,
    anticipo: o.anticipo || 0,
    saldo: total - (o.anticipo || 0),
  };
}

async function cargarDetalle(o) {
  const [servicios, repuestos, notas, fotos, pasos, motor] = await Promise.all([
    db.many(`SELECT * FROM orden_servicios WHERE orden_id = $1
             ORDER BY array_position(ARRAY['diagnostico','preventivo','reparacion','adicional'], categoria), id`, [o.id]),
    db.many('SELECT * FROM orden_repuestos WHERE orden_id = $1 ORDER BY id', [o.id]),
    db.many(`SELECT n.*, u.nombre AS usuario_nombre FROM orden_notas n
             LEFT JOIN usuarios u ON u.id = n.usuario_id
             WHERE n.orden_id = $1 ORDER BY n.creado_en DESC, n.id DESC`, [o.id]),
    db.many(`SELECT id, ancho, alto, etapa, descripcion, anotaciones, visible_cliente, creado_en
             FROM orden_fotos WHERE orden_id = $1
             ORDER BY array_position(ARRAY['whatsapp','ingreso','diagnostico','proceso','entrega'], etapa), id`, [o.id]),
    db.many(`SELECT p.*, u.nombre AS hecho_por_nombre FROM orden_pasos p LEFT JOIN usuarios u ON u.id = p.hecho_por
             WHERE p.orden_id = $1 ORDER BY p.orden_servicio_id, p.posicion, p.id`, [o.id]),
    o.motor_id ? db.one(`SELECT mt.id, mt.serial, mt.cliente_id, (mt.foto IS NOT NULL) AS tiene_foto, mt.foto_ancho, mt.foto_alto,
                                ma.nombre AS marca, mo.nombre AS modelo, mo.id AS modelo_id, mo.nota AS modelo_nota,
                                mo.preventivo_id, mo.overhaul_id
                         FROM motores mt JOIN motor_marcas ma ON ma.id = mt.marca_id
                         LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id WHERE mt.id = $1`, [o.motor_id]) : null,
  ]);
  o.fotos = fotos;
  o.audios = await db.many(`SELECT id, mime, nombre, duracion, descripcion, enviado_en, literal, creado_en, length(datos) AS bytes
                            FROM orden_audios WHERE orden_id = $1 ORDER BY id`, [o.id]);
  o.motor = motor;
  for (const sv of servicios) sv.pasos = pasos.filter((p) => p.orden_servicio_id === sv.id);
  o.pasosTotal = pasos.length;
  o.pasosHechos = pasos.filter((p) => p.hecho_en).length;
  o.servicios = servicios;
  o.repuestos = repuestos;
  o.notas = notas;
  o.totales = calcularTotales(o, servicios, repuestos);
  o.numero = h.numeroOrden(o.id);
  o.equipo = { tipo: o.equipo_tipo, marca: o.equipo_marca, modelo: o.equipo_modelo, placa: o.equipo_placa, anio: o.equipo_anio };
  o.horasTotal = servicios.reduce((t, x) => t + (x.es_credito ? 0 : (x.horas || 0)), 0);
  // Si el precio del catálogo cambió desde que se agregó la línea, se avisa (no se cambia solo)
  for (const sv of o.servicios) {
    if (!sv.catalogo_id || sv.es_credito || sv.tarifa_hora !== null) continue; // solo precios fijos (paquetes)
    try {
      const cat = await db.one('SELECT * FROM catalogo_servicios WHERE id = $1', [sv.catalogo_id]);
      if (!cat) continue;
      const v = await valorCatalogo(cat, await trabajosDe(cat), o.equipo_tipo);
      const actual = sv.cantidad * sv.precio_unit;
      if (Math.abs(v.precio - actual) > 0.009) sv.precio_catalogo = v.precio;
    } catch (e) { /* sin aviso */ }
  }
  o.diagAcreditable = (await config.ajuste('diagnostico_acreditable', 'true')) === 'true';
  o.escenarios = escenarios(o);
  o.recepcion = estadoRecepcion(o, parseInt(await config.ajuste('recepcion_horas', '24'), 10) || 24);
  return o;
}

async function obtener(id) {
  const o = await db.one(`${SELECT_ORDEN} WHERE o.id = $1`, [id]);
  return o ? cargarDetalle(o) : null;
}

async function obtenerPorToken(token) {
  const o = await db.one(`${SELECT_ORDEN} WHERE o.token = $1`, [token]);
  return o ? cargarDetalle(o) : null;
}

async function nota(ordenId, usuarioId, texto, { tipo = 'nota', visible = false, client = db } = {}) {
  await client.query(
    'INSERT INTO orden_notas (orden_id, usuario_id, tipo, texto, visible_cliente) VALUES ($1,$2,$3,$4,$5)',
    [ordenId, usuarioId, tipo, texto, visible]
  );
}

async function tocar(ordenId, client = db) {
  await client.query('UPDATE ordenes SET actualizado_en = now() WHERE id = $1', [ordenId]);
}


// Si cambian los repuestos o la mano de obra después de registrar en ventas,
// el resumen ya no coincide: se desmarca y queda constancia.
async function invalidarRegistroVentas(ordenId, usuarioId) {
  const r = await db.query(
    `UPDATE ordenes SET ventas_registrado_en = NULL, ventas_registrado_por = NULL
     WHERE id = $1 AND ventas_registrado_en IS NOT NULL`, [ordenId]);
  if (r.rowCount) {
    await nota(ordenId, usuarioId,
      'Se modificaron repuestos o mano de obra después de registrar en ventas. Hay que revisar el resumen de nuevo.',
      { tipo: 'sistema' });
  }
}

// Trabajos que forman un paquete (o el trabajo mismo), en orden
async function trabajosDe(cat) {
  if (cat.tipo !== 'paquete') return [cat];
  return db.many(`SELECT t.* FROM paquete_trabajos pt JOIN catalogo_servicios t ON t.id = pt.trabajo_id
                  WHERE pt.paquete_id = $1 ORDER BY pt.orden, t.orden, t.id`, [cat.id]);
}

// Repuestos del paquete: los propios + los de cada trabajo, sumando cantidades por SKU/nombre
async function repuestosDe(cat, trabajos) {
  const ids = [cat.id, ...trabajos.map((t) => t.id)];
  const filas = await db.many('SELECT * FROM catalogo_items WHERE servicio_id = ANY($1) ORDER BY id', [ids]);
  const mapa = new Map();
  for (const f of filas) {
    const k = f.sku ? 'sku:' + f.sku : 'nom:' + f.nombre.toLowerCase();
    if (mapa.has(k)) mapa.get(k).cantidad += f.cantidad;
    else mapa.set(k, { ...f });
  }
  return [...mapa.values()];
}

// Precio y horas de un elemento del catálogo para un tipo de equipo
async function valorCatalogo(cat, trabajos, tipoEquipo) {
  const tarifa = await config.tarifaPara(tipoEquipo);
  const horas = cat.tipo === 'paquete'
    ? trabajos.reduce((t, x) => t + (x.horas || 0), 0)
    : cat.horas;
  if (cat.precio !== null && cat.precio !== undefined) {
    return { horas, tarifa: null, precio: cat.precio };   // precio fijo
  }
  if (cat.tipo === 'paquete') {
    const precio = trabajos.reduce((t, x) => t + (x.precio !== null ? x.precio : (x.horas || 0) * tarifa), 0);
    return { horas, tarifa: null, precio };
  }
  return { horas, tarifa, precio: (horas || 0) * tarifa };  // por horas
}

// Agrega un trabajo o paquete del catálogo a la orden: su línea, sus pasos y sus repuestos
async function agregarServicioCatalogo(orden, catalogoId, usuarioId) {
  const cat = await db.one('SELECT * FROM catalogo_servicios WHERE id = $1', [catalogoId]);
  if (!cat) return { avisos: ['Ese servicio no existe en el catálogo.'] };
  const trabajos = await trabajosDe(cat);
  const v = await valorCatalogo(cat, trabajos, orden.equipo_tipo);
  const linea = await db.one(
    `INSERT INTO orden_servicios (orden_id, catalogo_id, descripcion, categoria, horas, tarifa_hora, cantidad, precio_unit)
     VALUES ($1,$2,$3,$4,$5,$6,1,$7) RETURNING id`,
    [orden.id, cat.id, cat.nombre, cat.categoria, v.horas, v.tarifa, v.precio]);

  let pos = 0;
  for (const t of trabajos) {
    await db.query(
      'INSERT INTO orden_pasos (orden_id, orden_servicio_id, descripcion, horas, posicion) VALUES ($1,$2,$3,$4,$5)',
      [orden.id, linea.id, t.nombre, t.horas, pos++]);
  }

  const avisos = [];
  for (const it of await repuestosDe(cat, trabajos)) {
    let nombre = it.nombre;
    let precioU = it.precio_ref || 0;
    let origen = 'manual';
    if (it.sku) {
      try {
        const p = await stock.porSku(it.sku);
        if (p) {
          nombre = p.nombre;
          if (p.precio !== null) precioU = p.precio;
          origen = 'stock';
          if (p.stock !== null && p.stock < it.cantidad) avisos.push(`${p.sku}: solo hay ${h.cantidad(p.stock)} en stock.`);
        } else {
          avisos.push(`${it.sku} no se encontró en el stock; se agregó con el precio de referencia.`);
        }
      } catch (e) {
        avisos.push('No se pudo consultar el stock; los repuestos se agregaron con el precio de referencia.');
      }
    }
    await db.query(
      `INSERT INTO orden_repuestos (orden_id, orden_servicio_id, sku, nombre, cantidad, precio_unit, origen, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [orden.id, linea.id, it.sku, nombre, it.cantidad, precioU, origen, usuarioId]);
  }
  await actualizarCreditoDiagnostico(orden.id);
  return { avisos: [...new Set(avisos)], lineaId: linea.id };
}

// Diagnóstico acreditable: si el trabajo está aprobado, se descuenta el diagnóstico completo
async function actualizarCreditoDiagnostico(ordenId) {
  const activo = (await config.ajuste('diagnostico_acreditable', 'true')) === 'true';
  const o = await db.one('SELECT aprobado_en FROM ordenes WHERE id = $1', [ordenId]);
  const r = await db.one(`
    SELECT COALESCE(sum(cantidad * precio_unit) FILTER (WHERE categoria = 'diagnostico' AND NOT es_credito), 0) AS diag,
           count(*) FILTER (WHERE categoria <> 'diagnostico' AND NOT es_credito)::int AS otros
    FROM orden_servicios WHERE orden_id = $1`, [ordenId]);
  const corresponde = activo && o && o.aprobado_en && r.diag > 0 && r.otros > 0;
  const actual = await db.one('SELECT id FROM orden_servicios WHERE orden_id = $1 AND es_credito', [ordenId]);
  if (corresponde && actual) {
    await db.query('UPDATE orden_servicios SET precio_unit = $2, cantidad = 1 WHERE id = $1', [actual.id, -r.diag]);
  } else if (corresponde) {
    await db.query(
      `INSERT INTO orden_servicios (orden_id, descripcion, categoria, cantidad, precio_unit, es_credito)
       VALUES ($1, 'Diagnóstico descontado (trabajo aprobado)', 'diagnostico', 1, $2, TRUE)`, [ordenId, -r.diag]);
  } else if (actual) {
    await db.query('DELETE FROM orden_servicios WHERE id = $1', [actual.id]);
  }
}

// Aprobación del presupuesto (desde el enlace del cliente o marcada por el taller)
async function aprobar(ordenId, via, usuarioId) {
  const o = await db.one('SELECT estado FROM ordenes WHERE id = $1', [ordenId]);
  if (!o) return;
  const avanzar = ['recibido', 'diagnostico', 'esperando_aprobacion'].includes(o.estado);
  await db.query(
    `UPDATE ordenes SET aprobado_en = now(), aprobado_via = $2, rechazado_en = NULL,
       estado = CASE WHEN $3 THEN 'en_reparacion' ELSE estado END, actualizado_en = now() WHERE id = $1`,
    [ordenId, via, avanzar]);
  await nota(ordenId, usuarioId,
    `Presupuesto aprobado ${via === 'cliente' ? 'por el cliente desde su enlace' : '(registrado por el taller)'}` +
    (avanzar ? ` · ${h.estadoLabel(o.estado)} → ${h.estadoLabel('en_reparacion')}` : ''),
    { tipo: 'estado', visible: true });
  await actualizarCreditoDiagnostico(ordenId);
}

async function rechazar(ordenId, via, usuarioId) {
  await db.query('UPDATE ordenes SET rechazado_en = now(), aprobado_en = NULL, aprobado_via = $2, actualizado_en = now() WHERE id = $1',
    [ordenId, via]);
  await nota(ordenId, usuarioId,
    `Presupuesto no aprobado ${via === 'cliente' ? 'por el cliente desde su enlace' : '(registrado por el taller)'}`,
    { tipo: 'estado', visible: true });
  await actualizarCreditoDiagnostico(ordenId);
}

async function quitarAprobacion(ordenId, usuarioId) {
  await db.query('UPDATE ordenes SET aprobado_en = NULL, rechazado_en = NULL, aprobado_via = NULL WHERE id = $1', [ordenId]);
  await nota(ordenId, usuarioId, 'Se quitó el registro de aprobación del presupuesto.', { tipo: 'sistema' });
  await actualizarCreditoDiagnostico(ordenId);
}

module.exports = {
  estadoRecepcion,
  valorCatalogo, trabajosDe,
  agregarServicioCatalogo, actualizarCreditoDiagnostico, aprobar, rechazar, quitarAprobacion,
  trabajosDe, repuestosDe, valorCatalogo, escenarios, obtener, obtenerPorToken, nota, tocar, invalidarRegistroVentas, calcularTotales, SELECT_ORDEN };
