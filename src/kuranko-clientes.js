// Clientes: Kuranko es la fuente principal; Aviante solo LEE de Kuranko (nunca escribe ahí).
//  - Elegir un cliente de Kuranko lo copia aquí (una sola vez), con su código de Kommo.
//  - Un cliente creado aquí (nombre + DNI/RUC) se vincula cuando aparece en Kuranko con el mismo
//    DNI/RUC o teléfono, y toma su código de Kommo. Se revisa al abrir su ficha o una orden suya.
//  - Si en Kuranko hay cuentas repetidas, se prefiere la que tiene Kommo y la más reciente; en la ficha
//    se avisa y se puede elegir otra.
const db = require('./db');
const stock = require('./stock');

// Últimos 9 dígitos del teléfono (celular Perú, sin +51)
function soloDigitos(t) {
  return String(t || '').replace(/\D/g, '').slice(-9);
}
const docLimpio = (d) => String(d || '').replace(/\D/g, '');

// Quita de una lista de Kuranko los que ya están aquí (vinculados, mismo DNI/RUC o mismo teléfono)
async function sinLosQueYaEstan(lista) {
  if (!lista.length) return lista;
  const locales = await db.many('SELECT kuranko_id, telefono, documento FROM clientes');
  const vinculados = new Set(locales.filter((r) => r.kuranko_id).map((r) => Number(r.kuranko_id)));
  const telefonos = new Set(locales.map((r) => soloDigitos(r.telefono)).filter((t) => t.length >= 6));
  const docs = new Set(locales.map((r) => docLimpio(r.documento)).filter((d) => d.length >= 8));
  return lista.filter((k) => !vinculados.has(k.kuranko_id) && !telefonos.has(soloDigitos(k.telefono))
    && !docs.has(docLimpio(k.documento)));
}

// Copia los datos de Kuranko al cliente local: completa lo que falte y actualiza el código de Kommo
async function aplicar(clienteId, k) {
  await db.query(`UPDATE clientes SET
      kuranko_id = $2, kommo_id = $3, kuranko_revisado_en = now(),
      telefono = COALESCE(NULLIF(telefono, ''), $4), documento = COALESCE(NULLIF(documento, ''), $5),
      email = COALESCE(NULLIF(email, ''), $6), direccion = COALESCE(NULLIF(direccion, ''), $7)
    WHERE id = $1`, [clienteId, k.kuranko_id, k.kommo_id, k.telefono, k.documento, k.email, k.direccion]);
}

// Devuelve el id local del cliente de Kuranko (lo crea o lo vincula si hace falta)
async function importar(kuranko_id) {
  const k = await stock.clienteKuranko(kuranko_id);
  const ya = await db.one('SELECT id FROM clientes WHERE kuranko_id = $1', [Number(kuranko_id) || 0]);
  if (ya) { if (k) await aplicar(ya.id, k); return ya.id; }
  if (!k) return null;
  // ¿Ya existe aquí con el mismo DNI/RUC o teléfono? Se vincula en vez de duplicar
  const doc = docLimpio(k.documento);
  const tel = soloDigitos(k.telefono);
  const c = await db.one(`SELECT id FROM clientes WHERE kuranko_id IS NULL AND (
        ($1 <> '' AND regexp_replace(coalesce(documento, ''), '\\D', '', 'g') = $1)
     OR ($2 <> '' AND right(regexp_replace(coalesce(telefono, ''), '\\D', '', 'g'), 9) = $2))
    ORDER BY id LIMIT 1`, [doc.length >= 8 ? doc : '', tel.length >= 9 ? tel : '']);
  if (c) { await aplicar(c.id, k); return c.id; }
  const nuevo = await db.one(
    `INSERT INTO clientes (nombre, telefono, documento, email, direccion, kuranko_id, kommo_id, kuranko_revisado_en)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
    [k.nombre, k.telefono, k.documento, k.email, k.direccion, k.kuranko_id, k.kommo_id]);
  return nuevo.id;
}

// Revisa un cliente local contra Kuranko: si está vinculado, actualiza su Kommo; si no, lo busca por DNI/RUC o teléfono
async function sincronizar(clienteId) {
  const c = await db.one('SELECT id, kuranko_id, documento, telefono FROM clientes WHERE id = $1', [clienteId]);
  if (!c || stock.config().modo !== 'kuranko') return null;
  let kid = c.kuranko_id ? Number(c.kuranko_id) : null;
  // Si la cuenta vinculada ya no existe en Kuranko (p. ej. se unificaron cuentas repetidas), se busca de nuevo
  if (kid && !(await stock.clienteKuranko(kid))) {
    await db.query('UPDATE clientes SET kuranko_id = NULL WHERE id = $1', [c.id]);
    kid = null;
  }
  if (!kid) kid = await stock.buscarClienteKurankoPorDatos({ documento: c.documento, telefono: c.telefono });
  if (kid) {
    // Que no quede el mismo cliente de Kuranko vinculado a dos clientes de aquí
    const otro = await db.one('SELECT id FROM clientes WHERE kuranko_id = $1 AND id <> $2', [kid, c.id]);
    const k = otro ? null : await stock.clienteKuranko(kid);
    if (k) { await aplicar(c.id, k); return k; }
  }
  await db.query('UPDATE clientes SET kuranko_revisado_en = now() WHERE id = $1', [c.id]);
  return null;
}

// Usar una cuenta de Kuranko en particular (cuando en Kuranko hay cuentas repetidas)
async function vincular(clienteId, kuranko_id) {
  const k = await stock.clienteKuranko(kuranko_id);
  if (!k) return false;
  await db.query('UPDATE clientes SET kuranko_id = NULL WHERE kuranko_id = $1 AND id <> $2', [k.kuranko_id, clienteId]);
  await aplicar(clienteId, k);
  return true;
}

// No hay revisiones automáticas en segundo plano: se revisa al crear el cliente, al abrir su ficha
// y al abrir una orden suya (solo si le falta Kuranko o Kommo). Así no se gasta nada mientras nadie lo usa.
function iniciar() {}

module.exports = { importar, sincronizar, vincular, sinLosQueYaEstan, soloDigitos, iniciar };

// Combinar dos clientes de Aviante en uno: todo lo del "otro" (órdenes, equipos, motores e historial)
// pasa al que queda, se completan los datos que le falten y el otro se borra.
// Si el que queda no tiene cuenta de Kuranko, se lleva la del otro (con su Kommo).
async function combinar(quedaId, otroId) {
  if (!quedaId || !otroId || quedaId === otroId) throw new Error('Elige dos clientes distintos.');
  return db.tx(async (cx) => {
    const q = async (sql, p) => (await cx.query(sql, p)).rows;
    const [a] = await q('SELECT * FROM clientes WHERE id = $1 FOR UPDATE', [quedaId]);
    const [b] = await q('SELECT * FROM clientes WHERE id = $1 FOR UPDATE', [otroId]);
    if (!a || !b) throw new Error('No se encontró uno de los clientes.');
    for (const t of ['equipos', 'ordenes', 'motores', 'motor_propietarios']) {
      await cx.query(`UPDATE ${t} SET cliente_id = $1 WHERE cliente_id = $2`, [a.id, b.id]);
    }
    const llevarKuranko = !a.kuranko_id && b.kuranko_id;
    await cx.query('UPDATE clientes SET kuranko_id = NULL WHERE id = $1', [b.id]); // libera el índice único
    await cx.query(`UPDATE clientes SET
        telefono = COALESCE(NULLIF(telefono, ''), $2), email = COALESCE(NULLIF(email, ''), $3),
        documento = COALESCE(NULLIF(documento, ''), $4), direccion = COALESCE(NULLIF(direccion, ''), $5),
        notas = NULLIF(concat_ws(E'\n', NULLIF(notas, ''), NULLIF($6, '')), ''),
        kuranko_id = COALESCE(kuranko_id, $7), kommo_id = CASE WHEN $8 THEN $9 ELSE COALESCE(NULLIF(kommo_id, ''), $9) END,
        kuranko_revisado_en = NULL
      WHERE id = $1`,
      [a.id, b.telefono, b.email, b.documento, b.direccion, b.notas, llevarKuranko ? b.kuranko_id : null,
        !!llevarKuranko, llevarKuranko ? b.kommo_id : (a.kuranko_id ? a.kommo_id : b.kommo_id)]);
    await cx.query('DELETE FROM clientes WHERE id = $1', [b.id]);
    return { queda: a, borrado: b };
  });
}

// Clientes de Aviante que parecen la misma persona (mismo DNI/RUC o teléfono)
async function posiblesDuplicados(c) {
  const doc = docLimpio(c.documento);
  const tel = soloDigitos(c.telefono);
  if (doc.length < 8 && tel.length < 9) return [];
  return db.many(`SELECT c.id, c.nombre, c.telefono, c.documento, c.kuranko_id, c.kommo_id,
      (SELECT count(*)::int FROM ordenes o WHERE o.cliente_id = c.id) AS n_ordenes
    FROM clientes c WHERE c.id <> $1 AND (
         ($2 <> '' AND regexp_replace(coalesce(c.documento, ''), '\\D', '', 'g') = $2)
      OR ($3 <> '' AND right(regexp_replace(coalesce(c.telefono, ''), '\\D', '', 'g'), 9) = $3))
    ORDER BY c.id LIMIT 10`, [c.id, doc.length >= 8 ? doc : '', tel.length >= 9 ? tel : '']);
}

module.exports.combinar = combinar;
module.exports.posiblesDuplicados = posiblesDuplicados;
