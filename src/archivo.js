// Archivo para ahorrar espacio en Railway.
//  - PDF del informe: se guarda en el portal mientras el servicio está abierto; al entregar o cancelar
//    la orden pasa a OneDrive y se borra del portal (se abre desde OneDrive).
//  - Fotos de órdenes entregadas o canceladas hace más de N meses (Ajustes), SOLO si ya tienen copia en OneDrive:
//    se guardan en el portal en tamaño reducido (1000 px); el original completo queda en OneDrive.
// Se revisa una vez al día (y con el botón "Archivar ahora" en Ajustes).
const db = require('./db');
const config = require('./config');

const LADO = 1000;

async function mesesArchivo() {
  return parseInt(await config.ajuste('archivar_meses', '3'), 10) || 0; // 0 = nunca
}

const CERRADAS = `o.estado IN ('entregado', 'cancelado')
  AND COALESCE(o.fecha_entrega, o.actualizado_en) < now() - make_interval(months => $1)`;

async function archivar() {
  const nube = require('./nube');
  const meses = await mesesArchivo();
  if (!(await nube.activa())) return { omitido: 'OneDrive no está conectado: no se archiva nada sin copia.' };
  const sharp = require('sharp');
  let fotos = 0;
  let pdfs = 0;
  let liberado = 0;

  // Fotos con copia del original en OneDrive (si el archivo de fotos está activado)
  const lista = !meses ? [] : await db.many(`SELECT f.id, f.ancho, f.alto, f.anotaciones, length(f.datos) AS peso
    FROM orden_fotos f JOIN ordenes o ON o.id = f.orden_id
    WHERE ${CERRADAS} AND f.archivada_en IS NULL
      AND EXISTS (SELECT 1 FROM nube_cola q WHERE q.tipo = 'foto' AND q.ref_id = f.id AND q.estado = 'ok' AND q.error IS NULL)
    ORDER BY f.id LIMIT 300`, [meses]);
  for (const f of lista) {
    try {
      const { datos } = await db.one('SELECT datos FROM orden_fotos WHERE id = $1', [f.id]);
      const k = Math.min(1, LADO / Math.max(f.ancho, f.alto));
      const nuevo = await sharp(datos).resize(Math.round(f.ancho * k), Math.round(f.alto * k), { fit: 'fill' })
        .jpeg({ quality: 72, mozjpeg: true }).toBuffer();
      const marcas = (f.anotaciones || []).map((m) => ({ ...m, cx: m.cx * k, cy: m.cy * k, rx: m.rx * k, ry: m.ry * k }));
      await db.query(`UPDATE orden_fotos SET datos = $2, mime = 'image/jpeg', ancho = $3, alto = $4, anotaciones = $5, archivada_en = now()
        WHERE id = $1`, [f.id, nuevo, Math.round(f.ancho * k), Math.round(f.alto * k), JSON.stringify(marcas)]);
      fotos++;
      liberado += Math.max(0, Number(f.peso) - nuevo.length);
    } catch (e) {
      console.error('archivo foto', f.id, e.message);
    }
  }

  // PDFs de servicios terminados que aún están en el portal: pasan a OneDrive (sin importar los meses)
  const infs = await db.many(`SELECT i.* FROM informes i JOIN ordenes o ON o.id = i.orden_id
    WHERE o.estado IN ('entregado', 'cancelado') AND i.pdf IS NOT NULL`);
  const Informe = require('./informe');
  for (const i of infs) {
    try {
      const peso = i.pdf.length;
      if (await Informe.moverANube(i)) { pdfs++; liberado += peso; }
    } catch (e) {
      console.error('archivo pdf', i.id, e.message);
    }
  }
  if (fotos || pdfs) console.log(`Archivo: ${fotos} fotos reducidas, ${pdfs} PDF liberados, ${(liberado / 1048576).toFixed(1)} MB`);
  await config.guardarAjuste('archivo_ultimo', JSON.stringify({ en: new Date().toISOString(), fotos, pdfs, liberado }));
  return { fotos, pdfs, liberado };
}

// Espacio que ocupa el portal en la base de datos
async function espacio() {
  const r = await db.one(`SELECT pg_database_size(current_database()) AS total,
      (SELECT COALESCE(sum(length(datos)), 0) FROM orden_fotos) AS fotos,
      (SELECT count(*) FROM orden_fotos) AS n_fotos,
      (SELECT count(*) FROM orden_fotos WHERE archivada_en IS NOT NULL) AS n_archivadas,
      (SELECT COALESCE(sum(length(pdf)), 0) FROM informes) AS pdfs,
      (SELECT COALESCE(sum(length(foto)), 0) FROM motores) AS motores`);
  let ultimo = null;
  try { ultimo = JSON.parse(await config.ajuste('archivo_ultimo', 'null')); } catch { ultimo = null; }
  // Las tablas que más ocupan (incluye el espacio libre que aún no se devolvió)
  const tablas = (await db.many(`SELECT c.relname AS nombre, pg_total_relation_size(c.oid) AS peso
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname = 'public' ORDER BY 2 DESC LIMIT 6`)).map((t) => ({ nombre: t.nombre, peso: Number(t.peso) }));
  return { ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])), meses: await mesesArchivo(), ultimo, tablas };
}

// Compactar: devuelve al disco el espacio que dejaron los PDF y fotos borrados o reemplazados.
// Bloquea esas tablas unos segundos mientras trabaja.
async function compactar() {
  const antes = Number((await db.one('SELECT pg_database_size(current_database()) AS t')).t);
  for (const t of ['informes', 'orden_fotos', 'motores', 'nube_cola', 'sesiones']) {
    try { await db.query(`VACUUM (FULL, ANALYZE) ${t}`); } catch (e) { console.error('compactar', t, e.message); }
  }
  try { await db.query('CHECKPOINT'); } catch (e) { /* sin permiso: no pasa nada */ }
  const despues = Number((await db.one('SELECT pg_database_size(current_database()) AS t')).t);
  return { antes, despues };
}

let timer = null;
function iniciar() {
  if (timer) return;
  setTimeout(() => archivar().catch((e) => console.error('archivo:', e.message)), 3 * 60 * 1000).unref?.();
  timer = setInterval(() => archivar().catch((e) => console.error('archivo:', e.message)), 24 * 60 * 60 * 1000);
  timer.unref?.();
}

module.exports = { archivar, espacio, compactar, iniciar };
