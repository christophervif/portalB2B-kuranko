/*
 * Conector de SOLO LECTURA al inventario del sistema de ventas.
 *
 * Modos (se elige solo según las variables de entorno):
 *   - "kuranko": KRNKDATABASE_URL = mysql://... del sistema Kuranko (o STOCK_DATABASE_URL MySQL sin STOCK_TABLA).
 *             Productos tipo simple o variación con la etiqueta STOCK_ETIQUETA (por defecto "Ebike"),
 *             stock disponible en almacenes y tienda propios, y búsqueda de clientes de Kuranko.
 *   - "db":   STOCK_DATABASE_URL  -> consulta directa a la BD del sistema de ventas
 *             (postgres://... o mysql://...). Siempre dentro de una transacción READ ONLY.
 *   - "api":  STOCK_API_URL (+ STOCK_API_KEY) -> llama a un endpoint HTTP que devuelve productos.
 *   - "demo": sin configuración -> productos de ejemplo para probar.
 *
 * Todos los modos devuelven productos con la forma { sku, nombre, stock, precio }.
 * Este sistema NUNCA escribe en el inventario: los repuestos usados se muestran en el
 * "Resumen para ventas" para que el vendedor los registre en el sistema de ventas.
 */

const demo = require('./demo');

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const LIMITE = 25;

function env(k, def) {
  const v = process.env[k];
  return v === undefined || v === '' ? def : v;
}

function config() {
  const c = {
    modo: env('STOCK_MODO', null),
    url: env('KRNKDATABASE_URL', env('STOCK_DATABASE_URL', null)),
    apiUrl: env('STOCK_API_URL', null),
    apiKey: env('STOCK_API_KEY', null),
    apiHeader: env('STOCK_API_HEADER', 'Authorization'),
    apiParam: env('STOCK_API_PARAM_BUSQUEDA', 'q'),
    tabla: env('STOCK_TABLA', 'products'),
    colSku: env('STOCK_COL_SKU', 'sku'),
    colNombre: env('STOCK_COL_NOMBRE', 'name'),
    colStock: env('STOCK_COL_STOCK', 'stock'),
    colPrecio: env('STOCK_COL_PRECIO', 'price'),
    filtro: env('STOCK_FILTRO_SQL', null), // ej: active = true
    ssl: env('STOCK_DATABASE_SSL', 'false') === 'true',
    etiquetas: env('STOCK_ETIQUETA', 'Ebike').split(',').map((x) => x.trim()).filter(Boolean),
  };
  if (!c.modo) {
    // Base MySQL sin tabla indicada = sistema de ventas Kuranko
    if (env('KRNKDATABASE_URL', null) || (c.url && esMysql(c.url) && !process.env.STOCK_TABLA)) c.modo = 'kuranko';
    else c.modo = c.url ? 'db' : c.apiUrl ? 'api' : 'demo';
  }
  return c;
}

function validarIdent(nombre, valor) {
  if (!IDENT.test(valor)) throw new Error(`${nombre} no es un nombre de tabla/columna válido: "${valor}"`);
}

function normalizar(p) {
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  return {
    sku: p.sku === null || p.sku === undefined ? '' : String(p.sku),
    nombre: String(p.nombre ?? ''),
    stock: num(p.stock),
    precio: num(p.precio),
    ...(p.ubicaciones ? { ubicaciones: String(p.ubicaciones) } : {}),
  };
}

/* ---------- Modo base de datos ---------- */

let pgPool = null;
let myPool = null;

function esMysql(url) {
  return /^mysql:\/\//i.test(url);
}

function quote(ident, mysql) {
  const q = mysql ? '`' : '"';
  return ident.split('.').map((p) => q + p + q).join('.');
}

function construirSql(c, mysql, porSku) {
  for (const [k, v] of [['STOCK_TABLA', c.tabla], ['STOCK_COL_SKU', c.colSku], ['STOCK_COL_NOMBRE', c.colNombre], ['STOCK_COL_STOCK', c.colStock]]) {
    validarIdent(k, v);
  }
  if (c.colPrecio && c.colPrecio !== '-') validarIdent('STOCK_COL_PRECIO', c.colPrecio);

  const sku = quote(c.colSku, mysql);
  const nom = quote(c.colNombre, mysql);
  const stk = quote(c.colStock, mysql);
  const pre = c.colPrecio && c.colPrecio !== '-' ? quote(c.colPrecio, mysql) : 'NULL';
  const tabla = quote(c.tabla, mysql);
  const p1 = mysql ? '?' : '$1';
  const texto = (col) => (mysql ? `CAST(${col} AS CHAR)` : `${col}::text`);
  const like = mysql ? 'LIKE' : 'ILIKE';

  let where = porSku
    ? `${texto(sku)} = ${p1}`
    : `(${texto(nom)} ${like} ${p1} OR ${texto(sku)} ${like} ${p1})`;
  if (c.filtro) where += ` AND (${c.filtro})`;

  // En MySQL el mismo ? se repite, así que se pasa el parámetro dos veces
  return {
    sql: `SELECT ${sku} AS sku, ${nom} AS nombre, ${stk} AS stock, ${pre} AS precio
          FROM ${tabla} WHERE ${where} ORDER BY ${nom} LIMIT ${porSku ? 1 : LIMITE}`,
    repetir: mysql && !porSku ? 2 : 1,
  };
}

// Consulta de solo lectura en MySQL (siempre dentro de una transacción READ ONLY)
async function leerMysql(c, sql, params) {
  if (!myPool) {
    const mysql2 = require('mysql2/promise');
    myPool = mysql2.createPool({ uri: c.url, connectionLimit: 3, connectTimeout: 8000, ...(c.ssl ? { ssl: { rejectUnauthorized: false } } : {}) });
  }
  const conn = await myPool.getConnection();
  try {
    await conn.query('START TRANSACTION READ ONLY');
    const [rows] = await conn.query(sql, params);
    await conn.query('COMMIT');
    return rows;
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/* ---------- Modo Kuranko (sistema de ventas propio, MySQL) ---------- */

// Ubicaciones propias de donde el taller puede sacar repuestos (no consignación ni cuarentena)
const K_PROPIAS = "l.is_active = 1 AND l.type IN ('warehouse', 'store') AND UPPER(l.name) <> 'CUARENTENA'";

// Palabras de búsqueda: cada una debe aparecer (en cualquier orden). "bateria bosch" encuentra "Bosch - Batería".
function palabras(q) {
  return String(q).trim().split(/\s+/).filter(Boolean).slice(0, 6);
}

async function kurankoProductos(c, valor, porSku) {
  const params = [];
  let where = `pv.deleted_at IS NULL AND p.deleted_at IS NULL AND pv.status = 'active'
      AND pv.product_type IN ('simple', 'variation')`;
  if (porSku) {
    where += ' AND pv.sku = ?';
    params.push(valor);
  } else {
    if (c.etiquetas.length) {
      where += ` AND EXISTS (SELECT 1 FROM product_product_tag pt JOIN product_tags t ON t.id = pt.product_tag_id
                   WHERE pt.product_id = p.id AND t.name IN (${c.etiquetas.map(() => '?').join(',')}))`;
      params.push(...c.etiquetas);
    }
    for (const w of palabras(valor)) {
      where += " AND CONCAT_WS(' ', p.name, pv.name, pv.sku) LIKE ?";
      params.push(`%${w}%`);
    }
  }
  return leerMysql(c, `
    SELECT pv.sku,
           COALESCE(NULLIF(TRIM(pv.name), ''), p.name) AS nombre,
           COALESCE(NULLIF(pv.sale_price, 0), pv.regular_price) AS precio,
           (SELECT COALESCE(SUM(ls.quantity - ls.reserved_quantity), 0)
              FROM location_stocks ls JOIN locations l ON l.id = ls.location_id
             WHERE ls.product_variation_id = pv.id AND ${K_PROPIAS}) AS stock,
           (SELECT GROUP_CONCAT(CONCAT(l.name, ': ', ls.quantity) ORDER BY l.id SEPARATOR ' · ')
              FROM location_stocks ls JOIN locations l ON l.id = ls.location_id
             WHERE ls.product_variation_id = pv.id AND ls.quantity > 0 AND l.is_active = 1) AS ubicaciones
      FROM product_variations pv JOIN products p ON p.id = pv.product_id
     WHERE ${where}
     ORDER BY nombre
     LIMIT ${porSku ? 1 : LIMITE}`, params);
}

// Clientes de Kuranko (solo lectura) para elegirlos al crear una orden
async function kurankoClientes(c, valor, limite = 10, desde = 0) {
  const params = [];
  let where = "EXISTS (SELECT 1 FROM party_roles r WHERE r.party_id = p.id AND r.role = 'customer')";
  const digitos = String(valor).replace(/\D/g, '');
  const conds = [];
  const ws = palabras(valor);
  if (ws.length) {
    conds.push('(' + ws.map(() => "CONCAT_WS(' ', p.first_name, p.last_name, p.business_name) LIKE ?").join(' AND ') + ')');
    params.push(...ws.map((w) => `%${w}%`));
  }
  if (digitos.length >= 4) {
    conds.push("REPLACE(REPLACE(REPLACE(p.phone, ' ', ''), '-', ''), '+', '') LIKE ?", 'p.document_number LIKE ?');
    params.push(`%${digitos}%`, `%${digitos}%`);
  }
  if (conds.length) where += ` AND (${conds.join(' OR ')})`;
  else if (String(valor).trim()) return [];
  const rows = await leerMysql(c, `
    SELECT p.id,
           TRIM(IF(p.is_company = 1 AND COALESCE(p.business_name, '') <> '', p.business_name, CONCAT_WS(' ', p.first_name, p.last_name))) AS nombre,
           p.phone AS telefono, p.document_number AS documento, p.email, p.address AS direccion, p.kommo_id
      FROM parties p
     WHERE ${where}
     ORDER BY ${conds.length ? 'p.updated_at DESC' : "(nombre REGEXP '^[[:alpha:]]') DESC, nombre"}
     LIMIT ${Number(limite) || 10} OFFSET ${Number(desde) || 0}`, params);
  // Kuranko a veces tiene el mismo cliente repetido: se muestra uno por teléfono (mejor el que tiene Kommo y documento)
  const porTel = new Map();
  const unicos = [];
  for (const r of rows) {
    const t = String(r.telefono || '').replace(/\D/g, '').slice(-9);
    if (t.length < 6) { unicos.push(r); continue; }
    const previo = porTel.get(t);
    const puntos = (x) => (x.kommo_id ? 2 : 0) + (x.documento ? 1 : 0);
    if (!previo) { porTel.set(t, r); unicos.push(r); } else if (puntos(r) > puntos(previo)) {
      unicos[unicos.indexOf(previo)] = r; porTel.set(t, r);
    }
  }
  const lista = unicos.map((r) => ({
    kuranko_id: Number(r.id),
    nombre: (r.nombre || '').replace(/[\u200B-\u200F\uFE00-\uFE0F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim() || `Cliente Kuranko ${r.id}`,
    telefono: r.telefono || null,
    documento: r.documento || null,
    email: r.email || null,
    direccion: r.direccion || null,
    kommo_id: r.kommo_id ? String(r.kommo_id).trim() || null : null,
  }));
  lista.crudos = rows.length;
  return lista;
}

async function clienteKuranko(id) {
  const c = config();
  if (c.modo !== 'kuranko') return null;
  const rows = await leerMysql(c, `
    SELECT p.id,
           TRIM(IF(p.is_company = 1 AND COALESCE(p.business_name, '') <> '', p.business_name, CONCAT_WS(' ', p.first_name, p.last_name))) AS nombre,
           p.phone AS telefono, p.document_number AS documento, p.email, p.address AS direccion, p.kommo_id
      FROM parties p WHERE p.id = ?`, [Number(id) || 0]);
  const r = rows[0];
  if (!r) return null;
  return { kuranko_id: Number(r.id), nombre: (r.nombre || '').replace(/[\u200B-\u200F\uFE00-\uFE0F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim() || `Cliente Kuranko ${r.id}`,
    telefono: r.telefono || null, documento: r.documento || null, email: r.email || null, direccion: r.direccion || null,
    kommo_id: r.kommo_id ? String(r.kommo_id).trim() || null : null };
}

// Todas las cuentas de Kuranko con el mismo DNI/RUC (o, si no tiene documento, el mismo teléfono).
// Sirve para avisar cuando hay cuentas repetidas y elegir cuál usar.
async function cuentasKurankoPorDatos({ documento, telefono }) {
  const c = config();
  if (c.modo !== 'kuranko') return [];
  const doc = String(documento || '').replace(/\D/g, '');
  const tel = String(telefono || '').replace(/\D/g, '').slice(-9);
  let cond = null;
  let param = null;
  if (doc.length >= 8) { cond = "REPLACE(REPLACE(p.document_number, ' ', ''), '-', '') = ?"; param = doc; }
  else if (tel.length >= 9) { cond = "RIGHT(REPLACE(REPLACE(REPLACE(p.phone, ' ', ''), '-', ''), '+', ''), 9) = ?"; param = tel; }
  if (!cond) return [];
  const rows = await leerMysql(c, `
    SELECT p.id,
           TRIM(IF(p.is_company = 1 AND COALESCE(p.business_name, '') <> '', p.business_name, CONCAT_WS(' ', p.first_name, p.last_name))) AS nombre,
           p.phone AS telefono, p.document_number AS documento, p.kommo_id, p.updated_at
      FROM parties p
     WHERE EXISTS (SELECT 1 FROM party_roles r WHERE r.party_id = p.id AND r.role = 'customer') AND ${cond}
     ORDER BY (COALESCE(p.kommo_id, '') <> '') DESC, p.updated_at DESC
     LIMIT 10`, [param]);
  return rows.map((r) => ({ kuranko_id: Number(r.id), nombre: (r.nombre || '').trim() || `Cliente Kuranko ${r.id}`,
    telefono: r.telefono || null, documento: r.documento || null,
    kommo_id: r.kommo_id ? String(r.kommo_id).trim() || null : null, actualizado: r.updated_at,
    por: doc.length >= 8 ? 'documento' : 'telefono' }));
}

// Busca en Kuranko al mismo cliente por DNI/RUC (primero) o por teléfono. Devuelve el id de Kuranko o null.
async function buscarClienteKurankoPorDatos({ documento, telefono }) {
  const c = config();
  if (c.modo !== 'kuranko') return null;
  const doc = String(documento || '').replace(/\D/g, '');
  const tel = String(telefono || '').replace(/\D/g, '').slice(-9);
  const base = `SELECT p.id FROM parties p
    WHERE EXISTS (SELECT 1 FROM party_roles r WHERE r.party_id = p.id AND r.role = 'customer')`;
  // Si hay varios (Kuranko tiene repetidos), se prefiere el que ya tiene Kommo
  const orden = "ORDER BY (COALESCE(p.kommo_id, '') <> '') DESC, p.updated_at DESC LIMIT 1";
  if (doc.length >= 8) {
    const r = await leerMysql(c, `${base} AND REPLACE(REPLACE(p.document_number, ' ', ''), '-', '') = ? ${orden}`, [doc]);
    if (r[0]) return Number(r[0].id);
  }
  if (tel.length >= 9) {
    const r = await leerMysql(c, `${base} AND RIGHT(REPLACE(REPLACE(REPLACE(p.phone, ' ', ''), '-', ''), '+', ''), 9) = ? ${orden}`, [tel]);
    if (r[0]) return Number(r[0].id);
  }
  return null;
}

// Lista de clientes de Kuranko para la pantalla Clientes (con o sin búsqueda), y el total
async function listarClientes(texto, limite = 50, desde = 0) {
  const c = config();
  if (c.modo !== 'kuranko') return null;
  const q = String(texto || '').trim();
  const clientes = await kurankoClientes(c, q, limite, desde);
  const crudos = clientes.crudos;
  const [t] = await leerMysql(c, `SELECT count(*) AS n FROM parties p
    WHERE EXISTS (SELECT 1 FROM party_roles r WHERE r.party_id = p.id AND r.role = 'customer')`, []);
  // hayMas: si se llenó la página, puede haber más (se cuenta antes de quitar repetidos)
  return { clientes, total: Number(t.n), hayMas: crudos >= limite };
}

async function buscarClientes(texto) {
  const c = config();
  const q = String(texto || '').trim();
  if (c.modo !== 'kuranko' || q.length < 2) return [];
  return kurankoClientes(c, q);
}

async function consultarDb(c, valor, porSku) {
  const mysql = esMysql(c.url);
  const { sql, repetir } = construirSql(c, mysql, porSku);
  const param = porSku ? valor : `%${valor}%`;

  if (mysql) return leerMysql(c, sql, Array(repetir).fill(param));

  if (!pgPool) {
    const { Pool } = require('pg');
    pgPool = new Pool({ connectionString: c.url, max: 3, ssl: c.ssl ? { rejectUnauthorized: false } : false });
  }
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const r = await client.query(sql, [param]);
    await client.query('COMMIT');
    return r.rows;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ---------- Modo API ---------- */

function leerCampo(obj, ruta) {
  return ruta.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

async function consultarApi(c, valor) {
  const u = new URL(c.apiUrl);
  u.searchParams.set(c.apiParam, valor);
  const headers = { Accept: 'application/json' };
  if (c.apiKey) {
    headers[c.apiHeader] = c.apiHeader.toLowerCase() === 'authorization' && !/\s/.test(c.apiKey)
      ? `Bearer ${c.apiKey}` : c.apiKey;
  }
  const r = await fetch(u, { headers, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`La API de stock respondió ${r.status}`);
  const data = await r.json();
  const lista = Array.isArray(data) ? data
    : data.data || data.items || data.products || data.productos || data.results || [];
  const q = valor.toLowerCase();
  return lista
    .map((p) => ({
      sku: leerCampo(p, c.colSku) ?? p.sku ?? p.codigo,
      nombre: leerCampo(p, c.colNombre) ?? p.nombre ?? p.name,
      stock: leerCampo(p, c.colStock) ?? p.cantidad ?? p.stock,
      precio: c.colPrecio === '-' ? null : leerCampo(p, c.colPrecio) ?? p.precio ?? p.price,
    }))
    // por si la API no filtra por sí sola
    .filter((p) => `${p.sku ?? ''} ${p.nombre ?? ''}`.toLowerCase().includes(q))
    .slice(0, LIMITE);
}

/* ---------- API pública del módulo ---------- */

async function buscar(texto) {
  const q = String(texto || '').trim();
  if (q.length < 2) return [];
  return buscarCon(config(), q);
}

async function buscarCon(c, q) {
  let rows;
  if (c.modo === 'kuranko') rows = await kurankoProductos(c, q, false);
  else if (c.modo === 'db') rows = await consultarDb(c, q, false);
  else if (c.modo === 'api') rows = await consultarApi(c, q);
  else rows = demo.buscar(q);
  return rows.map(normalizar);
}

async function porSku(sku) {
  const s = String(sku || '').trim();
  if (!s) return null;
  const c = config();
  let rows;
  if (c.modo === 'kuranko') rows = await kurankoProductos(c, s, true);
  else if (c.modo === 'db') rows = await consultarDb(c, s, true);
  else if (c.modo === 'api') rows = (await consultarApi(c, s)).filter((p) => String(p.sku) === s);
  else rows = demo.buscar(s).filter((p) => p.sku === s);
  return rows[0] ? normalizar(rows[0]) : null;
}

// Para la pantalla de configuración: dice qué modo está activo y si responde
async function diagnostico() {
  const c = config();
  const info = {
    modo: c.modo,
    detalle: c.modo === 'kuranko'
      ? `Kuranko (MySQL) · productos simples y variaciones con etiqueta ${c.etiquetas.join(', ') || '(todas)'} · stock de almacenes y tienda propios · clientes de Kuranko`
      : c.modo === 'db'
      ? `${esMysql(c.url) ? 'MySQL' : 'PostgreSQL'} · tabla ${c.tabla} (sku: ${c.colSku}, nombre: ${c.colNombre}, stock: ${c.colStock}, precio: ${c.colPrecio})`
      : c.modo === 'api' ? `API ${new URL(c.apiUrl).origin}` : 'Productos de ejemplo (no conectado a tu sistema de ventas)',
    ok: false,
    mensaje: '',
    muestra: [],
  };
  try {
    const t0 = Date.now();
    const prueba = process.env.STOCK_TEXTO_PRUEBA || (c.modo === 'db' || c.modo === 'kuranko' ? '' : c.modo === 'api' ? 'a' : 'cadena');
    info.muestra = (await buscarCon(c, prueba)).slice(0, 5);
    info.ok = true;
    info.mensaje = `Responde en ${Date.now() - t0} ms`;
  } catch (e) {
    info.mensaje = e.message;
  }
  return info;
}

module.exports = { buscar, porSku, buscarClientes, listarClientes, clienteKuranko, buscarClienteKurankoPorDatos, cuentasKurankoPorDatos, diagnostico, config, _construirSql: construirSql };
