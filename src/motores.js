// Registro de motores: identificación por número de serie, propietario e historial
const db = require('./db');
const config = require('./config');

const normalizarSerial = (s) => String(s || '').toUpperCase().replace(/\s+/g, '').trim();

async function porSerial(serial) {
  const s = normalizarSerial(serial);
  if (!s) return null;
  return db.one(`
    SELECT mt.*, ma.nombre AS marca, mo.nombre AS modelo, c.nombre AS cliente_nombre
    FROM motores mt JOIN motor_marcas ma ON ma.id = mt.marca_id
    LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
    LEFT JOIN clientes c ON c.id = mt.cliente_id
    WHERE upper(replace(mt.serial, ' ', '')) = $1`, [s]);
}

// Cambia el propietario dejando historial. client puede ser una transacción.
async function asignarPropietario(motorId, clienteId, nota, client = db) {
  const q = (t, p) => client.query(t, p);
  const actual = (await q('SELECT cliente_id FROM motores WHERE id = $1', [motorId])).rows[0];
  if (!actual || actual.cliente_id === clienteId) return false;
  await q('UPDATE motor_propietarios SET hasta = now() WHERE motor_id = $1 AND hasta IS NULL', [motorId]);
  if (clienteId) {
    await q('INSERT INTO motor_propietarios (motor_id, cliente_id, nota) VALUES ($1,$2,$3)', [motorId, clienteId, nota || null]);
  }
  await q('UPDATE motores SET cliente_id = $2 WHERE id = $1', [motorId, clienteId]);
  return true;
}

// Crea el motor o devuelve el existente con ese serial (y lo pasa al cliente si cambió)
async function registrarOEncontrar({ marcaId, modeloId, serial, clienteId, equipoId }, client = db) {
  const s = normalizarSerial(serial);
  const q = (t, p) => client.query(t, p);
  const existente = (await q(`SELECT id, cliente_id FROM motores WHERE upper(replace(serial, ' ', '')) = $1`, [s])).rows[0];
  if (existente) {
    const transferido = clienteId && existente.cliente_id !== clienteId
      ? await asignarPropietario(existente.id, clienteId, 'Traído al taller por este cliente', client) : false;
    if (equipoId) await q('UPDATE motores SET equipo_id = $2 WHERE id = $1', [existente.id, equipoId]);
    return { id: existente.id, nuevo: false, transferido, anterior: existente.cliente_id };
  }
  const id = (await q(
    `INSERT INTO motores (marca_id, modelo_id, serial, cliente_id, equipo_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [marcaId, modeloId || null, s, clienteId || null, equipoId || null])).rows[0].id;
  if (clienteId) await q('INSERT INTO motor_propietarios (motor_id, cliente_id, nota) VALUES ($1,$2,$3)', [id, clienteId, 'Registro inicial']);
  return { id, nuevo: true, transferido: false };
}

async function marcasConModelos(soloActivos = true) {
  const marcas = await db.many(`SELECT * FROM motor_marcas ${soloActivos ? 'WHERE activo' : ''} ORDER BY orden, nombre`);
  const modelos = await db.many(`
    SELECT mo.*, pv.nombre AS preventivo_nombre, pv.precio AS preventivo_precio,
           ov.nombre AS overhaul_nombre, ov.precio AS overhaul_precio
    FROM motor_modelos mo
    LEFT JOIN catalogo_servicios pv ON pv.id = mo.preventivo_id
    LEFT JOIN catalogo_servicios ov ON ov.id = mo.overhaul_id
    ${soloActivos ? 'WHERE mo.activo' : ''} ORDER BY mo.orden, mo.nombre`);
  for (const m of marcas) m.modelos = modelos.filter((x) => x.marca_id === m.id);
  return marcas;
}

// Cada cuánto toca el preventivo según el tipo de cliente
async function mesesRecordatorio(perfil) {
  const def = { normal: 6, competidor: 3, profesor: 3 };
  const v = Number(await config.ajuste(`recordatorio_meses_${perfil}`, def[perfil] || 6));
  return v > 0 ? v : (def[perfil] || 6);
}

const { PERFILES } = require('./helpers');

// Crea una marca (o devuelve la que ya existe con ese nombre, reactivándola si estaba oculta)
async function crearMarca(nombre) {
  const n = String(nombre || '').trim().replace(/\s+/g, ' ');
  if (!n) return null;
  const ya = await db.one('SELECT id, nombre FROM motor_marcas WHERE lower(nombre) = lower($1)', [n]);
  if (ya) {
    await db.query('UPDATE motor_marcas SET activo = TRUE WHERE id = $1', [ya.id]);
    return { id: ya.id, nombre: ya.nombre, nueva: false };
  }
  const r = await db.one(`INSERT INTO motor_marcas (nombre, orden)
    VALUES ($1, (SELECT COALESCE(max(orden),0)+1 FROM motor_marcas)) RETURNING id, nombre`, [n]);
  return { id: r.id, nombre: r.nombre, nueva: true };
}

// Crea un modelo (o generación) dentro de una marca; si ya existe lo devuelve
async function crearModelo(marcaId, nombre) {
  const n = String(nombre || '').trim().replace(/\s+/g, ' ');
  if (!n || !marcaId) return null;
  const marca = await db.one('SELECT id FROM motor_marcas WHERE id = $1', [marcaId]);
  if (!marca) return null;
  const ya = await db.one('SELECT id, nombre FROM motor_modelos WHERE marca_id = $1 AND lower(nombre) = lower($2)', [marcaId, n]);
  if (ya) {
    await db.query('UPDATE motor_modelos SET activo = TRUE WHERE id = $1', [ya.id]);
    return { id: ya.id, nombre: ya.nombre, nueva: false };
  }
  const r = await db.one(`INSERT INTO motor_modelos (marca_id, nombre, orden)
    VALUES ($1, $2, (SELECT COALESCE(max(orden),0)+1 FROM motor_modelos WHERE marca_id = $1)) RETURNING id, nombre`, [marcaId, n]);
  return { id: r.id, nombre: r.nombre, nueva: true };
}

module.exports = { crearMarca, crearModelo, normalizarSerial, porSerial, asignarPropietario, registrarOEncontrar, marcasConModelos, mesesRecordatorio, PERFILES };
