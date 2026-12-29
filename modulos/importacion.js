// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Importaciones (costeo de importación / landed cost)
//  La app vive en /importacion.html (dentro del panel admin, pestaña 🚢).
//
//  - CATÁLOGO: se LEE en vivo del sistema de ventas de Renzo (prodPool →
//    product_variations), SOLO LECTURA, excluyendo los productos padre
//    ('variable'). No se copia ni se guarda: siempre refleja lo que hay en
//    ventas.
//  - TASAS por partida, IMPORTACIONES guardadas y MEMORIA producto↔partida:
//    se guardan en la base del PORTAL (portalPool), en las tablas imp_*.
//  - IA (Gemini o Claude): el navegador manda { proveedor, model, prompt,
//    pdf_base64 } y el servidor le agrega la CLAVE (GEMINI_API_KEY o
//    ANTHROPIC_API_KEY) y reenvía a Google o a Anthropic. El PDF
//    NO se almacena: solo vive en memoria durante el reenvío.
//
//  Todo va protegido por authAdmin + requiereModulo('importaciones').
// ═══════════════════════════════════════════════════════════════════════════

const { rutaCatalogo } = require('./comunes');

module.exports = function registrarImportacion({
  app, authAdmin, requiereModulo, prodPool, portalPool
}) {

  const mImp = requiereModulo('importaciones'); // solo admins con el módulo (el maestro siempre pasa)

  // ── Preparar las tablas del portal (se llama una vez al arrancar) ──────────
  async function prepararTablas() {
    // Proveedores agregados a mano desde la pantalla (código del sistema + nombre).
    // Complementan a los que se leen del sistema de ventas.
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS imp_proveedores (
        codigo     VARCHAR(40)  PRIMARY KEY,
        nombre     VARCHAR(120) NOT NULL DEFAULT '',
        creado_por VARCHAR(80)  NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
    // Tasas por partida arancelaria: un solo registro con el arreglo completo en JSON.
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS imp_partidas (
        id   TINYINT UNSIGNED PRIMARY KEY,
        data JSON NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
    // Memoria producto ↔ partida: un solo registro, objeto JSON.
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS imp_partida_mem (
        id   TINYINT UNSIGNED PRIMARY KEY,
        data JSON NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
    // Importaciones guardadas (cotizaciones y compras): una fila por importación.
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS imp_importaciones (
        id     VARCHAR(40) PRIMARY KEY,
        n      INT UNSIGNED NOT NULL DEFAULT 0,
        tipo   VARCHAR(20)  NOT NULL DEFAULT '',
        codigo VARCHAR(80)  NOT NULL DEFAULT '',
        rec    JSON NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX (n), INDEX (codigo), INDEX (tipo)
      )`);
    // Memoria de asignaciones "proveedor + código de factura → SKU". Se llena con
    // lo que TÚ eliges a mano y, sobre todo, con lo que el ALMACÉN confirma con el
    // producto en la mano. La próxima factura con ese código sale "ya confirmado".
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS imp_sku_mem (
        k          VARCHAR(200) PRIMARY KEY,
        sku        VARCHAR(120) NOT NULL DEFAULT '',
        fuente     VARCHAR(20)  NOT NULL DEFAULT '',
        veces      INT NOT NULL DEFAULT 1,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
  }

  // ── Memoria SKU: clave = PROVEEDOR|CÓDIGO (solo letras y números, mayúsculas) ─
  //    El frontend arma la MISMA clave (memKey en importacion.html).
  const limpio = (v) => String(v == null ? '' : v).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]/g, '');
  const memKey = (prov, codigo) => {
    const p = limpio(String(prov || '').split('(')[0]), c = limpio(codigo);
    return (p && c) ? (p + '|' + c).slice(0, 200) : '';
  };
  // entries: [{prov, codigo, sku}] · fuente: 'maestro' | 'almacen'
  // Lo que confirmó el ALMACÉN no lo pisa una elección posterior del maestro
  // (el almacén vio el producto); una nueva confirmación del almacén sí lo actualiza.
  async function aprenderSku(entries, fuente) {
    const vistos = new Map();
    (Array.isArray(entries) ? entries : []).forEach(e => {
      const k = memKey(e && e.prov, e && e.codigo);
      const sku = String((e && e.sku) || '').trim().slice(0, 120);
      if (k && sku) vistos.set(k, sku);
    });
    if (!vistos.size) return 0;
    const f = fuente === 'almacen' ? 'almacen' : 'maestro';
    const valores = [...vistos].map(([k, sku]) => [k, sku, f]);
    await portalPool.query(
      `INSERT INTO imp_sku_mem (k, sku, fuente) VALUES ?
       ON DUPLICATE KEY UPDATE
         sku    = IF(fuente = 'almacen' AND VALUES(fuente) <> 'almacen', sku, VALUES(sku)),
         fuente = IF(fuente = 'almacen' AND VALUES(fuente) <> 'almacen', fuente, VALUES(fuente)),
         veces  = veces + 1`, [valores]);
    return valores.length;
  }
  // Aprende de una recepción CONFIRMADA por el almacén (llamado desde recepciones).
  async function aprenderDeRecepcion(row) {
    if (!row) return;
    const items = asJson(row.items, []) || [];
    const entries = items
      .filter(i => !i.es_extra && i.codigo && i.sku_confirmado && i.estado_item !== 'no_llego' && !(i.sub && i.sub.length))
      .map(i => ({ prov: row.proveedor, codigo: i.codigo, sku: i.sku_confirmado }));
    try { await aprenderSku(entries, 'almacen'); }
    catch (e) { console.error('[importacion] aprender de recepción', e.message); }
  }

  // Helper: parsea JSON que puede venir como string o ya como objeto (mysql2 con
  // columnas JSON a veces devuelve el objeto ya parseado).
  const asJson = (v, fallback) => {
    if (v == null) return fallback;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return fallback; }
  };

  // ── 1) CATÁLOGO (solo lectura, desde Renzo) → [[sku, name], ...] ───────────
  //    Excluye 'variable' (productos padre) y borrados. Caché COMPARTIDA con
  //    Recepciones y Seguimiento (comunes.js): una sola consulta cada 10 min.
  app.get('/api/importacion/catalogo', authAdmin, mImp, rutaCatalogo(prodPool, 'importacion'));

  // ── 2) TASAS POR PARTIDA (portal) — se guarda/lee el arreglo completo ──────
  app.get('/api/importacion/partidas', authAdmin, mImp, async (req, res) => {
    try {
      const [rows] = await portalPool.query(`SELECT data FROM imp_partidas WHERE id = 1`);
      res.json(rows.length ? asJson(rows[0].data, null) : null); // null => la app usa DEFAULT_PARTIDAS
    } catch (e) {
      console.error('[importacion] get partidas', e.message);
      res.status(500).json({ error: 'No se pudieron leer las partidas' });
    }
  });

  app.put('/api/importacion/partidas', authAdmin, mImp, async (req, res) => {
    try {
      const data = JSON.stringify(Array.isArray(req.body) ? req.body : []);
      await portalPool.query(
        `INSERT INTO imp_partidas (id, data) VALUES (1, ?)
         ON DUPLICATE KEY UPDATE data = VALUES(data)`, [data]);
      res.json({ ok: true });
    } catch (e) {
      console.error('[importacion] put partidas', e.message);
      res.status(500).json({ error: 'No se pudieron guardar las partidas' });
    }
  });

  // ── 3) MEMORIA producto↔partida (portal) — objeto JSON ─────────────────────
  app.get('/api/importacion/partida-mem', authAdmin, mImp, async (req, res) => {
    try {
      const [rows] = await portalPool.query(`SELECT data FROM imp_partida_mem WHERE id = 1`);
      res.json(rows.length ? asJson(rows[0].data, {}) : {});
    } catch (e) {
      console.error('[importacion] get mem', e.message);
      res.status(500).json({ error: 'No se pudo leer la memoria' });
    }
  });

  app.put('/api/importacion/partida-mem', authAdmin, mImp, async (req, res) => {
    try {
      const data = JSON.stringify(req.body && typeof req.body === 'object' ? req.body : {});
      await portalPool.query(
        `INSERT INTO imp_partida_mem (id, data) VALUES (1, ?)
         ON DUPLICATE KEY UPDATE data = VALUES(data)`, [data]);
      res.json({ ok: true });
    } catch (e) {
      console.error('[importacion] put mem', e.message);
      res.status(500).json({ error: 'No se pudo guardar la memoria' });
    }
  });

  // ── 3b) MEMORIA SKU (proveedor|código → sku) ──────────────────────────────
  //    GET → { clave: [sku, fuente] }  ·  POST { entries:[{prov,codigo,sku}] }
  app.get('/api/importacion/sku-mem', authAdmin, mImp, async (req, res) => {
    try {
      const [rows] = await portalPool.query(`SELECT k, sku, fuente FROM imp_sku_mem`);
      const out = {}; rows.forEach(r => { out[r.k] = [r.sku, r.fuente]; });
      res.json(out);
    } catch (e) {
      console.error('[importacion] get sku-mem', e.message);
      res.status(500).json({ error: 'No se pudo leer la memoria de SKU' });
    }
  });

  app.post('/api/importacion/sku-mem', authAdmin, mImp, async (req, res) => {
    try {
      const n = await aprenderSku(req.body && req.body.entries, 'maestro');
      res.json({ ok: true, n });
    } catch (e) {
      console.error('[importacion] post sku-mem', e.message);
      res.status(500).json({ error: 'No se pudo guardar la memoria de SKU' });
    }
  });

  // ── 4) IMPORTACIONES GUARDADAS (portal) — una fila por importación ─────────
  app.get('/api/importacion/importaciones', authAdmin, mImp, async (req, res) => {
    try {
      const [rows] = await portalPool.query(`SELECT rec FROM imp_importaciones ORDER BY n ASC`);
      res.json(rows.map(r => asJson(r.rec, null)).filter(Boolean));
    } catch (e) {
      console.error('[importacion] get importaciones', e.message);
      res.status(500).json({ error: 'No se pudieron leer las importaciones' });
    }
  });

  app.post('/api/importacion/importaciones', authAdmin, mImp, async (req, res) => {
    try {
      const rec = req.body;
      if (!rec || !rec.id) return res.status(400).json({ error: 'Falta el registro' });
      const codigo = (rec.meta && (rec.meta.codigo || rec.meta.numImp)) || '';
      await portalPool.query(
        `INSERT INTO imp_importaciones (id, n, tipo, codigo, rec) VALUES (?,?,?,?,?)
         ON DUPLICATE KEY UPDATE n=VALUES(n), tipo=VALUES(tipo), codigo=VALUES(codigo), rec=VALUES(rec)`,
        [String(rec.id), +rec.n || 0, String(rec.tipo || ''), String(codigo), JSON.stringify(rec)]);
      res.json({ ok: true });
    } catch (e) {
      console.error('[importacion] post importacion', e.message);
      res.status(500).json({ error: 'No se pudo guardar la importación' });
    }
  });

  app.delete('/api/importacion/importaciones/:id', authAdmin, mImp, async (req, res) => {
    try {
      await portalPool.query(`DELETE FROM imp_importaciones WHERE id = ?`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) {
      console.error('[importacion] delete importacion', e.message);
      res.status(500).json({ error: 'No se pudo eliminar' });
    }
  });

  // ── 5) PROXY DE IA (Gemini o Claude) ───────────────────────────────────────
  //    El navegador manda { proveedor, model, prompt, pdf_base64 | pdfs_base64 }.
  //    proveedor = 'gemini' (por defecto) o 'claude'. El servidor agrega la CLAVE
  //    (GEMINI_API_KEY o ANTHROPIC_API_KEY) y reenvía. Con Claude, la respuesta se
  //    convierte al MISMO formato de Gemini (candidates[].content.parts[].text),
  //    así la app no cambia su forma de leerla. El PDF NO se almacena.
  //    OJO: el body trae el PDF en base64 (varios MB). El parser global de
  //    index.js debe permitir ese tamaño (ver el express.json({limit}) de ahí).
  app.get('/api/importacion/ia/estado', authAdmin, mImp, (req, res) => {
    res.json({ gemini: !!process.env.GEMINI_API_KEY, claude: !!process.env.ANTHROPIC_API_KEY });
  });

  async function iaGemini({ model, prompt, pdfs }) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return { status: 500, json: { error: 'GEMINI_API_KEY no está configurada en el servidor' } };
    const mdl = (model || 'gemini-3.6-flash').replace(/[^a-zA-Z0-9.\-]/g, '');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`;
    const body = {
      contents: [{ parts: [
        ...pdfs.map(d => ({ inline_data: { mime_type: 'application/pdf', data: d } })),
        { text: prompt }
      ] }],
      generationConfig: { temperature: 0, response_mime_type: 'application/json' }
    };
    const g = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: g.status, raw: await g.text() }; // reenvía tal cual
  }

  async function iaClaude({ model, prompt, pdfs }) {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) return { status: 500, json: { error: 'ANTHROPIC_API_KEY no está configurada en el servidor (Railway → Variables)' } };
    const mdl = (model || 'claude-sonnet-5-5').replace(/[^a-zA-Z0-9.\-]/g, '');
    const body = {
      model: mdl,
      max_tokens: 16000,
      messages: [{ role: 'user', content: [
        ...pdfs.map(d => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d } })),
        { type: 'text', text: prompt + '\n\nResponde solo con el JSON, sin ``` ni texto adicional.' }
      ] }]
    };
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body)
    });
    const raw = await r.text();
    if (!r.ok) {
      let msg = raw;
      try { const j = JSON.parse(raw); msg = (j.error && j.error.message) || raw; } catch (e) {}
      return { status: r.status, json: { error: 'Claude: ' + msg } };
    }
    let j; try { j = JSON.parse(raw); } catch (e) { return { status: 502, json: { error: 'Claude devolvió una respuesta ilegible' } }; }
    let text = (j.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
    text = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    // Mismo formato que Gemini para que la app no cambie.
    return { status: 200, json: { candidates: [{ content: { parts: [{ text }] } }], proveedor: 'claude', model: mdl, stop_reason: j.stop_reason } };
  }

  app.post('/api/importacion/ia', authAdmin, mImp, async (req, res) => {
    try {
      const { proveedor, model, prompt, pdf_base64, pdfs_base64 } = req.body || {};
      // Acepta un solo PDF (pdf_base64) o VARIOS (pdfs_base64: array). Se usa
      // para leer con IA la Consulta de Declaración + Consulta de Series (courier
      // por empresa privada, sin reporte de DUA descargable) en una sola llamada.
      const pdfs = (Array.isArray(pdfs_base64) && pdfs_base64.length)
        ? pdfs_base64.filter(Boolean)
        : (pdf_base64 ? [pdf_base64] : []);
      if (!prompt || !pdfs.length) return res.status(400).json({ error: 'Falta el prompt o el PDF' });
      const r = (String(proveedor || '').toLowerCase() === 'claude')
        ? await iaClaude({ model, prompt, pdfs })
        : await iaGemini({ model, prompt, pdfs });
      if (r.raw != null) return res.status(r.status).type('application/json').send(r.raw);
      res.status(r.status).json(r.json);
    } catch (e) {
      console.error('[importacion] ia', e.message);
      res.status(500).json({ error: 'Error llamando a la IA' });
    }
  });

  // ── BACKORDERS (ventas "a pedido" esperando stock) por SKU ─────────────────
  //    Para el export de Ingreso: qué ventas pendientes se pueden despachar con
  //    lo que está ingresando. SOLO LECTURA del ERP.
  app.post('/api/importacion/backorders', authAdmin, mImp, async (req, res) => {
    try {
      const skus = Array.isArray(req.body && req.body.skus)
        ? [...new Set(req.body.skus.map(s => String(s || '').trim()).filter(Boolean))] : [];
      if (!skus.length) return res.json([]);
      const [rows] = await prodPool.query(`
        SELECT TRIM(pv.sku) AS sku, p.name AS producto, s.code AS venta,
               s.created_at AS fecha, si.quantity AS cantidad,
               COALESCE(NULLIF(TRIM(cli.business_name),''),
                        NULLIF(TRIM(CONCAT_WS(' ', cli.first_name, cli.last_name)),''), '—') AS cliente
          FROM sale_items si
          JOIN sales s ON s.id = si.sale_id
          JOIN product_variations pv ON pv.id = si.product_variation_id
          JOIN products p ON p.id = pv.product_id
          LEFT JOIN parties cli ON cli.id = s.customer_id
         WHERE si.stock_batch_id IS NULL AND si.is_backorder = 1
           AND s.deleted_at IS NULL AND s.status <> 'cancelled'
           AND TRIM(pv.sku) IN (?)
         ORDER BY pv.sku, s.created_at`, [skus]);
      res.json(rows.map(r => ({
        sku: r.sku, producto: r.producto || '', cliente: r.cliente || '—',
        venta: r.venta || '', cantidad: Number(r.cantidad) || 0,
        fecha: r.fecha ? String(r.fecha).slice(0, 10) : ''
      })));
    } catch (e) {
      console.error('[importacion] backorders', e.message);
      res.status(500).json({ error: 'No se pudieron leer los productos a pedido' });
    }
  });

  // ── ¿Ya se subió al ERP? El código de importación (Ref. importación) puede
  //    estar en cualquier tabla de Renzo (ingreso, compra, etc.). En vez de
  //    adivinar la tabla, se descubre sola vía information_schema: columnas de
  //    texto cuyo nombre sugiere "importación" o "referencia", y se busca ahí.
  //    SOLO LECTURA.
  let _refPlan = null;
  // Celda CONFIRMADA donde Renzo guarda la "Ref. importación" (verificada en la
  // base): stock_entries.importacion_ref. Se busca SOLO aquí — una consulta rápida
  // y barata, sin escanear todo el esquema (eso era lento y encarecía Railway).
  const REF_FIJA = { t: 'stock_entries', c: 'importacion_ref' };
  async function planImportRef() {
    return [REF_FIJA];
  }
  // Caché por referencia (positivos y negativos) para no golpear el ERP en cada
  // render. TTL corto: si subes un ingreso, se refleja en pocos minutos.
  const _erpCache = new Map(); // refUpper -> { hit:{...}|null, at }
  // Entradas ANULADAS en el ERP no cuentan como «subida» (para poder corregir y volver a subir).
  // Se detecta sola la forma de anular: deleted_at / voided_at / cancelled_at / status.
  let _colsEnt = null;
  const ESTADOS_ANULADA = ['cancelled', 'canceled', 'anulado', 'anulada', 'voided', 'void', 'annulled',
    'corrected', 'corregida', 'corregido', 'reversed', 'revertida', 'revertido'];
  async function filtroEntradaVigente(alias) {
    if (!_colsEnt) { try { const [c] = await prodPool.query('SHOW COLUMNS FROM stock_entries'); _colsEnt = new Set(c.map(x => x.Field)); } catch (e) { _colsEnt = new Set(); } }
    const a = alias ? alias + '.' : '', w = [];
    ['deleted_at', 'voided_at', 'cancelled_at', 'canceled_at', 'annulled_at'].forEach(c => { if (_colsEnt.has(c)) w.push(a + '`' + c + '` IS NULL'); });
    if (_colsEnt.has('status')) w.push(`LOWER(COALESCE(${a}\`status\`,'')) NOT IN (${ESTADOS_ANULADA.map(x => "'" + x + "'").join(',')})`);
    // Anulada «por corrección»: la ERP deja la entrada con sus movimientos revertidos (neto 0).
    const ref = alias ? alias + '.id' : 'stock_entries.id';
    // Anulada que la ERP deja «vacía» (cabecera con todos sus datos pero sin productos):
    // sin movimientos y sin lotes → no cuenta como subida.
    w.push(`(EXISTS (SELECT 1 FROM stock_movements mv WHERE mv.reference_type = 'App\\\\Models\\\\StockEntry' AND mv.reference_id = ${ref})
      OR EXISTS (SELECT 1 FROM stock_batches sbx WHERE sbx.stock_entry_id = ${ref}))`);
    w.push(`NOT (EXISTS (SELECT 1 FROM stock_movements mv WHERE mv.reference_type = 'App\\\\Models\\\\StockEntry' AND mv.reference_id = ${ref})
      AND (SELECT COALESCE(SUM(mv.quantity),0) FROM stock_movements mv WHERE mv.reference_type = 'App\\\\Models\\\\StockEntry' AND mv.reference_id = ${ref}) = 0)`);
    return w.length ? ' AND ' + w.join(' AND ') : '';
  }
  const ERP_TTL = 5 * 60 * 1000;
  // ── Revisar que el ingreso subido al ERP coincide con el Excel «Ingreso» ────
  //    El navegador manda las filas del Excel (SKU, cantidad, costo unitario sin y
  //    con impuesto deducible, almacén destino) y las referencias de la importación.
  //    Aquí se leen las entradas del ERP con esa Ref. importación (o, si no hay, con
  //    el N° de factura como documento) y se compara producto por producto.
  //    SOLO LECTURA sobre el ERP.
  const REF_ENTRADA = 'App\\Models\\StockEntry';
  let _colsMov = null, _colLocCod = null;
  async function colsMovimientos() {
    if (_colsMov) return _colsMov;
    try { const [c] = await prodPool.query('SHOW COLUMNS FROM stock_movements'); _colsMov = new Set(c.map(x => x.Field)); }
    catch (e) { _colsMov = new Set(); }
    return _colsMov;
  }
  // Columnas de stock_batches: el formulario del ERP guarda cost_price = costo CON IGV
  // y cost_price_without_refund = costo SIN IGV (si la columna existe).
  let _colsLot = null;
  async function colsLotes() {
    if (_colsLot) return _colsLot;
    try { const [c] = await prodPool.query('SHOW COLUMNS FROM stock_batches'); _colsLot = new Set(c.map(x => x.Field)); }
    catch (e) { _colsLot = new Set(); }
    return _colsLot;
  }
  async function colCodigoLocation() {
    if (_colLocCod !== null) return _colLocCod;
    try {
      const [c] = await prodPool.query('SHOW COLUMNS FROM locations');
      const n = c.map(x => String(x.Field).toLowerCase());
      _colLocCod = ['code', 'codigo', 'abbreviation', 'short_code', 'codigo_almacen', 'warehouse_code'].find(x => n.includes(x)) || '';
    } catch (e) { _colLocCod = ''; }
    return _colLocCod;
  }
  const normSku = v => String(v == null ? '' : v).trim().toUpperCase();
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  // ── SKU → product_variation_id del ERP (para el marcador «Llenar en ERP»).
  //    El selector de productos de la ERP ahora busca en el servidor y ya no trae
  //    la lista completa, así que los IDs se resuelven aquí. SOLO LECTURA.
  let _colsPv = null;
  app.post('/api/importacion/erp-ids', authAdmin, mImp, async (req, res) => {
    try {
      const skus = Array.isArray(req.body && req.body.skus)
        ? [...new Set(req.body.skus.map(s => String(s || '').trim()).filter(Boolean))].slice(0, 3000) : [];
      if (!skus.length) return res.json({});
      if (!_colsPv) { try { const [c] = await prodPool.query('SHOW COLUMNS FROM product_variations'); _colsPv = new Set(c.map(x => x.Field)); } catch (e) { _colsPv = new Set(); } }
      const sinBorr = _colsPv.has('deleted_at') ? ' AND deleted_at IS NULL' : '';
      const [rows] = await prodPool.query(
        'SELECT id, TRIM(sku) AS sku FROM product_variations WHERE TRIM(sku) IN (?)' + sinBorr + ' ORDER BY id', [skus]);
      const out = {};
      rows.forEach(r => { const k = normSku(r.sku); if (k && !(k in out)) out[k] = String(r.id); });
      res.json(out);
    } catch (e) {
      console.error('[importacion] erp-ids', e.message);
      res.status(500).json({ error: 'No se pudo leer los productos del ERP: ' + e.message });
    }
  });

  app.post('/api/importacion/erp-verificar', authAdmin, mImp, async (req, res) => {
    try {
      const b = req.body || {};
      const refs = [...new Set((Array.isArray(b.refs) ? b.refs : []).map(x => String(x || '').trim()).filter(Boolean))].slice(0, 6);
      const factura = String(b.factura || '').trim();
      const filas = Array.isArray(b.filas) ? b.filas.slice(0, 2000) : [];
      if (!filas.length) return res.status(400).json({ error: 'El Excel de ingreso no tiene filas' });

      // 1) Entradas del ERP: por Ref. importación; si no hay, por N° de documento (factura)
      let entradas = [], por = '';
      if (refs.length) {
        const [r1] = await prodPool.query(
          `SELECT se.*, se.importacion_ref AS ref, se.reference_number AS doc, se.operation_type_code AS codigo FROM stock_entries se WHERE se.importacion_ref IN (?)` + (await filtroEntradaVigente('se')), [refs]);
        entradas = r1; por = 'Ref. importación';
      }
      if (!entradas.length && factura) {
        const [r2_] = await prodPool.query(
          `SELECT se.*, se.importacion_ref AS ref, se.reference_number AS doc, se.operation_type_code AS codigo FROM stock_entries se WHERE UPPER(TRIM(se.reference_number)) = ?` + (await filtroEntradaVigente('se')), [factura.toUpperCase()]);
        entradas = r2_; por = 'N° de factura';
      }
      if (!entradas.length) return res.json({ encontrada: false, refs, factura });

      // 2) Líneas de esas entradas: SKU, cantidad, costo del lote y almacén (si el movimiento lo guarda)
      const cm = await colsMovimientos();
      const cb = await colsLotes();
      const colLoc = ['location_id', 'to_location_id', 'destination_location_id', 'warehouse_id'].find(c => cm.has(c));
      const colCod = colLoc ? await colCodigoLocation() : '';
      const ids = entradas.map(e => e.id);
      const [lin] = await prodPool.query(`
        SELECT sm.reference_id AS entrada, pv.sku, SUM(ABS(sm.quantity)) AS cantidad,
          (SELECT b.cost_price FROM stock_batches b WHERE b.stock_entry_id = sm.reference_id AND b.product_variation_id = sm.product_variation_id ORDER BY b.id LIMIT 1) AS costo,
          ${cb.has('cost_price_without_refund') ? '(SELECT b.cost_price_without_refund FROM stock_batches b WHERE b.stock_entry_id = sm.reference_id AND b.product_variation_id = sm.product_variation_id ORDER BY b.id LIMIT 1)' : 'NULL'} AS costo_sin,
          ${cb.has('unit_price_foreign') ? '(SELECT b.unit_price_foreign FROM stock_batches b WHERE b.stock_entry_id = sm.reference_id AND b.product_variation_id = sm.product_variation_id ORDER BY b.id LIMIT 1)' : 'NULL'} AS exw,
          (SELECT b.company_id FROM stock_batches b WHERE b.stock_entry_id = sm.reference_id AND b.product_variation_id = sm.product_variation_id ORDER BY b.id LIMIT 1) AS empresa
          ${colLoc ? `, MAX(l.name) AS almacen${colCod ? ', MAX(l.`' + colCod + '`) AS almacen_cod' : ''}` : ''}
        FROM stock_movements sm
        JOIN product_variations pv ON pv.id = sm.product_variation_id
        ${colLoc ? 'LEFT JOIN locations l ON l.id = sm.`' + colLoc + '`' : ''}
        WHERE sm.reference_type = ? AND sm.reference_id IN (?)
        GROUP BY sm.reference_id, sm.product_variation_id, pv.sku`, [REF_ENTRADA, ids]);

      // Almacén de cada entrada (stock_entries.location_id): código y nombre
      const locEnt = {};
      try {
        const colCodL = await colCodigoLocation();
        const locIds = [...new Set(entradas.map(e => e.location_id).filter(Boolean))];
        if (locIds.length) {
          const [ls] = await prodPool.query('SELECT id, name' + (colCodL ? ', `' + colCodL + '` AS cod' : '') + ' FROM locations WHERE id IN (?)', [locIds]);
          const pm = {}; ls.forEach(x => pm[x.id] = { nom: String(x.name || '').trim(), cod: String(x.cod || '').trim() });
          entradas.forEach(e => { if (e.location_id && pm[e.location_id]) locEnt[e.id] = pm[e.location_id]; });
        }
      } catch (e) { /* sin almacén de entrada */ }

      // 3) Agrupar por SKU (el Excel puede repetir un SKU en varias filas; el ERP en varias entradas)
      const xl = {}, erp = {};
      filas.forEach(f => {
        const k = normSku(f.sku); if (!k) return;
        const c = Number(f.cantidad) || 0, x = xl[k] = xl[k] || { cant: 0, valSin: 0, valCon: 0, valExw: 0, almacen: '', almacenNom: '' };
        x.cant += c; x.valSin += c * (Number(f.costo) || 0); x.valCon += c * (Number(f.costo_con) || 0); x.valExw += c * (Number(f.exw) || 0);
        if (f.almacen_nombre) x.almacenNom = String(f.almacen_nombre).trim();
        if (f.almacen) x.almacen = String(f.almacen).trim();
      });
      lin.forEach(l => {
        const k = normSku(l.sku), c = Number(l.cantidad) || 0, e = erp[k] = erp[k] || { cant: 0, val: 0, valSin: 0, cantSin: 0, valExw: 0, cantExw: 0, sinCosto: 0, almacenes: new Set(), entradas: new Set() };
        e.cant += c; if (l.costo == null || +l.costo === 0) e.sinCosto += c; else e.val += c * Number(l.costo);
        if (l.costo_sin != null && +l.costo_sin !== 0) { e.valSin += c * Number(l.costo_sin); e.cantSin += c; }
        if (l.exw != null && l.exw !== '') { e.valExw += c * Number(l.exw); e.cantExw += c; }
        // Almacén: el del movimiento; si el movimiento no lo guarda, el de la entrada.
        if (!(l.almacen_cod || l.almacen)) { const L = locEnt[l.entrada]; if (L) { if (L.cod) e.almacenes.add(L.cod); if (L.nom) e.almacenes.add(L.nom); } }
        if (l.almacen_cod || l.almacen) e.almacenes.add(String(l.almacen_cod || l.almacen).trim());
        e.entradas.add(l.entrada);
      });

      // 4) Comparar
      const tolCosto = (a, bb) => Math.abs(a - bb) <= Math.max(0.02, Math.abs(bb) * 0.005);
      const difs = [];
      let okN = 0;
      new Set([...Object.keys(xl), ...Object.keys(erp)]).forEach(k => {
        const x = xl[k], e = erp[k];
        if (x && !e) return difs.push({ sku: k, tipo: 'falta_en_erp', texto: 'Está en el Excel pero no en el ERP', excel_cant: x.cant });
        if (e && !x) return difs.push({ sku: k, tipo: 'sobra_en_erp', texto: 'Está en el ERP pero no en el Excel', erp_cant: e.cant, entradas: [...e.entradas] });
        const prob = [];
        if (Math.abs(x.cant - e.cant) > 1e-6) prob.push({ tipo: 'cantidad', texto: `Cantidad: Excel ${x.cant} · ERP ${e.cant}` });
        const cSin = x.cant ? x.valSin / x.cant : 0, cCon = x.cant ? x.valCon / x.cant : 0;
        const conCosto = e.cant - e.sinCosto;
        // Producto SIN COSTO también en el Excel (bonificación, muestra, garantía…): costo 0 en la ERP es correcto.
        const gratisXl = x.cant > 0 && !(x.valSin > 0) && !(x.valCon > 0);
        if (e.sinCosto > 0 && !gratisXl) prob.push({ tipo: 'sin_costo', texto: `${e.sinCosto} de ${e.cant} unidad(es) con «Costo Unit. (con IGV)» vacío o en 0 en el ERP (Excel S/ ${r2(x.cant ? x.valCon / x.cant : 0)})` });
        if (gratisXl && conCosto > 0 && e.val > 0) prob.push({ tipo: 'costo', texto: `Costo: en el Excel va sin costo (S/ 0) · ERP S/ ${r2(e.val / conCosto)}` });
        if (conCosto > 0 && !gratisXl) {
          // ERP: cost_price = costo CON IGV («Costo real soles UNITARIO») y, si existe,
          // cost_price_without_refund = costo SIN IGV («Costo real sin impuesto deducible»).
          // Entradas antiguas (CSV) pueden tener en cost_price el costo SIN: también vale.
          const cErp = e.val / conCosto;
          const cErpSin = e.cantSin ? e.valSin / e.cantSin : null;
          const pct = (a, bb) => bb ? ((a / bb - 1) * 100).toFixed(1) + '%' : '—';
          // Se confirman AMBOS por separado: sin IGV ↔ cost_price_without_refund, con IGV ↔ cost_price.
          if (cErpSin != null) {
            if (!tolCosto(cErpSin, cSin)) prob.push({ tipo: 'costo', texto: `Costo sin IGV: Excel S/ ${r2(cSin)} · ERP S/ ${r2(cErpSin)} (${pct(cErpSin, cSin)})` });
          } else if (cb.has('cost_price_without_refund') && cSin > 0) {
            prob.push({ tipo: 'costo', texto: `Costo sin IGV: vacío en el ERP (Excel S/ ${r2(cSin)})` });
          }
          if (cCon && !tolCosto(cErp, cCon)) prob.push({ tipo: 'costo', texto: `Costo con IGV: Excel S/ ${r2(cCon)} · ERP S/ ${r2(cErp)} (${pct(cErp, cCon)})` });
        }
        // Precio EXW unitario (moneda de la factura)
        if (cb.has('unit_price_foreign') && x.cant && !gratisXl) {
          const exX = x.valExw / x.cant, exE = e.cantExw ? e.valExw / e.cantExw : null;
          if (exE == null) prob.push({ tipo: 'exw', texto: `Precio EXW: vacío en el ERP (Excel ${r2(exX)})` });
          else if (!tolCosto(exE, exX)) prob.push({ tipo: 'exw', texto: `Precio EXW: Excel ${r2(exX)} · ERP ${r2(exE)}` });
        }
        if (x.almacen && e.almacenes.size && ![...e.almacenes].some(a => [x.almacen, x.almacenNom].filter(Boolean).some(z => a.toUpperCase() === z.toUpperCase())))
          prob.push({ tipo: 'almacen', texto: `Almacén: Excel ${x.almacen} · ERP ${[...e.almacenes].join(', ')}` });
        if (prob.length) prob.forEach(p => difs.push({ sku: k, ...p }));
        else okN++;
      });
      // Documento de la entrada vs N° de factura del Excel
      const docs = [...new Set(entradas.map(e => String(e.doc || '').trim()).filter(Boolean))];
      const avisos = [];
      if (factura && docs.length && !docs.some(d => d.toUpperCase() === factura.toUpperCase()))
        avisos.push(`N° de documento en el ERP (${docs.join(', ')}) distinto a la factura del Excel (${factura})`);
      if (factura && !docs.length) avisos.push('La entrada del ERP no tiene N° de documento');
      if (entradas.length > 1) avisos.push(`Hay ${entradas.length} entradas en el ERP con esta referencia (#${entradas.map(e => e.id).join(', #')}): revisa si se subió dos veces`);
      // 5) CABECERA: empresa, proveedor, almacén, moneda, tipo de cambio y costos de la entrada
      const cab = b.cabecera || {};
      try {
        const e0 = entradas[0], CAB = 'CABECERA';
        const dif = t => difs.push({ sku: CAB, tipo: 'cabecera', texto: t });
        const nNum = v => Number(String(v == null ? '' : v).replace(/,/g, '')) || 0;
        const tolM = (a, bb) => Math.abs(a - bb) <= Math.max(0.05, Math.abs(bb) * 0.005);
        const partyTxt = async id => { if (!id) return ''; const [p] = await prodPool.query('SELECT * FROM parties WHERE id = ?', [id]); return p[0] ? JSON.stringify(p[0]).toUpperCase() : ''; };
        if (cab.empresa && 'company_id' in e0) {
          const t = await partyTxt(e0.company_id);
          // Solo si la empresa del ERP guarda su RUC (algún número largo); si no, no se puede comparar.
          if (/\d{8,}/.test(t) && !t.includes(String(cab.empresa).toUpperCase())) dif(`Empresa: Excel RUC ${cab.empresa} · ERP empresa #${e0.company_id || '—'}`);
        }
        const colProv = ['supplier_id', 'provider_id', 'party_id'].find(c => c in e0);
        if (cab.proveedor && colProv) {
          const t = await partyTxt(e0[colProv]);
          // Se compara por el número del proveedor (PR0001…): la descripción que sigue puede cambiar
          // en el sistema (p. ej. PR0001Lord → PR0001Ldgn) y sigue siendo el mismo proveedor.
          const pc = String(cab.proveedor).toUpperCase(), num = (pc.match(/PR\d{4}/) || [pc])[0];
          if (!t.includes(num)) dif(`Proveedor: Excel ${cab.proveedor} · ERP proveedor #${e0[colProv] || '—'}`);
        }
        if ((cab.destino || cab.almacen_nombre) && 'location_id' in e0) {
          const L = locEnt[e0.id] || {};
          const ok = [L.cod, L.nom].filter(Boolean).some(a => [cab.destino, cab.almacen_nombre].filter(Boolean).some(z => a.toUpperCase() === String(z).toUpperCase()));
          if (!ok) dif(`Almacén destino: Excel ${[cab.destino, cab.almacen_nombre].filter(Boolean).join(' ')} · ERP ${[L.cod, L.nom].filter(Boolean).join(' ') || '—'}`);
        }
        if (cab.moneda && 'currency_id' in e0) {
          let t = '', nomMon = '';
          if (e0.currency_id) { try { const [c] = await prodPool.query('SELECT * FROM catalog_items WHERE id = ?', [e0.currency_id]); if (c[0]) { t = JSON.stringify(c[0]).toUpperCase(); nomMon = c[0].name || c[0].code || ''; } } catch (e) {} }
          const M = String(cab.moneda).toUpperCase();
          const re = M === 'USD' ? /D[OÓ]LAR|USD/ : M === 'EUR' ? /EURO|EUR/ : M === 'PEN' ? /SOL|PEN/ : null;
          if (re && !re.test(t)) dif(`Moneda: Excel ${M} · ERP ${nomMon || (e0.currency_id ? '#' + e0.currency_id : '—')}`);
        }
        if (cab.tc != null && cab.tc !== '' && 'exchange_rate' in e0 && Math.abs(nNum(e0.exchange_rate) - nNum(cab.tc)) > 0.0005)
          dif(`Tipo de cambio: Excel ${cab.tc} · ERP ${e0.exchange_rate == null ? '—' : e0.exchange_rate}`);
        const sumE = col => entradas.reduce((a, e) => a + nNum(e[col]), 0);
        [['origin_shipping', 'costo_logistico', 'Costo en Origen (costo_logistico)'],
         ['logistics_cost', 'costo_envio_origen', 'Envío en Origen (costo_envio_origen)'],
         ['deductible_tax', 'impuesto_deducible', 'IGV Deducible (impuesto_deducible)'],
         ['non_deductible_tax', 'impuesto_no_deducible', 'Imp. No Deducible (impuesto_no_deducible1)']].forEach(([col, k, nom]) => {
          if (!(col in e0) || cab[k] == null || cab[k] === '') return;
          const a = sumE(col), x = nNum(cab[k]);
          if (!tolM(a, x)) dif(`${nom}: Excel S/ ${r2(x)} · ERP S/ ${r2(a)}`);
        });
      } catch (e) { avisos.push('No se pudo revisar la cabecera: ' + e.message); }
      const totXl = Object.values(xl).reduce((a, x) => a + x.valSin, 0), totErp = Object.values(erp).reduce((a, e) => a + e.val, 0);
      const totXlCon = Object.values(xl).reduce((a, x) => a + x.valCon, 0), totErpSin = Object.values(erp).reduce((a, e) => a + e.valSin, 0);
      res.json({ encontrada: true, por, entradas: entradas.map(e => ({ id: e.id, ref: e.ref || '', doc: e.doc || '', codigo: e.codigo || '' })),
        skus_excel: Object.keys(xl).length, skus_erp: Object.keys(erp).length, ok: okN, diferencias: difs, avisos,
        total_excel: r2(totXl), total_erp: r2(totErp), total_excel_sin: r2(totXl), total_excel_con: r2(totXlCon), total_erp_sin: r2(totErpSin), total_erp_con: r2(totErp), almacen_en_erp: !!colLoc || Object.keys(locEnt).length > 0, version: 2 });
    } catch (e) {
      console.error('[importacion] erp-verificar', e.message);
      res.status(500).json({ error: 'No se pudo revisar el ERP: ' + e.message });
    }
  });

  app.post('/api/importacion/erp-subidas', authAdmin, mImp, async (req, res) => {
    try {
      const refs = Array.isArray(req.body && req.body.refs)
        ? [...new Set(req.body.refs.map(s => String(s || '').trim()).filter(Boolean))] : [];
      if (!refs.length) return res.json({});
      const now = Date.now();
      const resp = {};
      const need = [];
      refs.forEach(r => {
        const c = _erpCache.get(r.toUpperCase());
        if (c && !req.body.fresco && (now - c.at) < ERP_TTL) { if (c.hit) resp[r] = c.hit; }
        else need.push(r);
      });
      if (need.length) {
        const plan = await planImportRef();
        const upper = need.map(r => r.toUpperCase());
        const found = {}; // refExacto -> hit
        if (plan.length) {
          for (const { t, c } of plan) {
            try {
              const filtro = t === 'stock_entries' ? await filtroEntradaVigente('') : '';
              const selEst = (t === 'stock_entries' && _colsEnt && _colsEnt.has('status')) ? ', `status` AS estado' : '';
              const [rows] = await prodPool.query(
                'SELECT `' + c + '` AS ref, id' + selEst + ' FROM `' + t + '` WHERE `' + c + '` IN (?)' + filtro + ' LIMIT 500', [need]);
              rows.forEach(row => {
                const val = String(row.ref == null ? '' : row.ref).trim().toUpperCase();
                const i = upper.indexOf(val);
                if (i >= 0 && !found[need[i]]) found[need[i]] = { subida: true, entry_id: row.id, tabla: t, campo: c, estado: row.estado || '' };
              });
            } catch (e) { /* la tabla puede no tener 'id' u otra cosa: se ignora */ }
            if (Object.keys(found).length === need.length) break;
          }
        }
        need.forEach(r => { const hit = found[r] || null; _erpCache.set(r.toUpperCase(), { hit, at: now }); if (hit) resp[r] = hit; });
      }
      res.json(resp);
    } catch (e) {
      console.error('[importacion] erp-subidas', e.message);
      res.status(500).json({ error: 'No se pudo verificar el ERP' });
    }
  });

  // ── Diagnóstico: identificar en qué TABLA/COLUMNA del ERP vive la Ref.
  //    importación. Devuelve los candidatos y dónde se encontró cada ref.
  app.post('/api/importacion/erp-diag', authAdmin, mImp, async (req, res) => {
    try {
      const refs = Array.isArray(req.body && req.body.refs)
        ? [...new Set(req.body.refs.map(s => String(s || '').trim()).filter(Boolean))] : [];
      const plan = await planImportRef();
      const candidatos = plan.map(p => p.t + '.' + p.c);
      const hallazgos = {};
      const upper = refs.map(r => r.toUpperCase());
      for (const { t, c } of plan) {
        if (!refs.length) break;
        try {
          const [rows] = await prodPool.query(
            'SELECT `' + c + '` AS ref, id FROM `' + t + '` WHERE `' + c + '` IN (?) LIMIT 500', [refs]);
          rows.forEach(row => {
            const val = String(row.ref == null ? '' : row.ref).trim().toUpperCase();
            const i = upper.indexOf(val);
            if (i >= 0 && !hallazgos[refs[i]]) hallazgos[refs[i]] = { tabla: t, campo: c, id: row.id };
          });
        } catch (e) { /* ignora */ }
      }
      res.json({ candidatos, hallazgos });
    } catch (e) {
      console.error('[importacion] erp-diag', e.message);
      res.status(500).json({ error: 'No se pudo diagnosticar el ERP' });
    }
  });

  // ── PROVEEDORES ─────────────────────────────────────────────────────────────
  //  Antes la lista estaba fija en importacion.html y un proveedor nuevo del
  //  sistema (ej. PR0022Robe) no aparecía. Ahora se arma con:
  //    1) los proveedores del SISTEMA DE VENTAS (solo lectura): se busca en qué
  //       tabla/columna viven los códigos "PR0000Xxxx" (se detecta solo, una vez);
  //    2) los agregados a mano en el portal (imp_proveedores);
  //    3) la lista fija de la página (la pone el navegador como respaldo).
  //  Respuesta: { proveedores: [[codigo, nombre, origen]], fuente, error? }
  const RE_COD_PROV = /^PR[0-9]{4}/i;
  const COLS_COD  = ['code', 'codigo', 'supplier_code', 'provider_code', 'internal_code', 'short_code', 'cod', 'alias', 'reference', 'reference_code', 'abbreviation', 'slug'];
  const COLS_NOMB = ['business_name', 'trade_name', 'commercial_name', 'name', 'nombre', 'razon_social', 'display_name', 'description', 'first_name'];
  let _provPlan = null, _provPlanAt = 0;       // [{t, c, n}] tablas/columnas con códigos PR…
  let _provCache = null, _provCacheAt = 0;
  const PROV_TTL = 5 * 60 * 1000;

  async function planProveedores(forzar) {
    if (_provPlan && !forzar && (Date.now() - _provPlanAt) < 6 * 3600 * 1000) return _provPlan;
    const [cols] = await prodPool.query(
      `SELECT TABLE_NAME t, COLUMN_NAME c, DATA_TYPE d FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()`);
    const porTabla = {};
    cols.forEach(r => { (porTabla[r.t] = porTabla[r.t] || []).push({ c: r.c, d: String(r.d).toLowerCase() }); });
    const esTexto = d => ['varchar', 'char', 'text', 'tinytext', 'mediumtext'].includes(d);
    // Tablas con pinta de proveedor primero (suppliers, providers, parties…)
    const prioridad = t => /suppl|provid|proveed|vendor/i.test(t) ? 0 : (/part(y|ies)|contact|compan|entit/i.test(t) ? 1 : 2);
    const candidatos = [];
    Object.keys(porTabla).forEach(t => {
      const cs = porTabla[t];
      const nombres = cs.map(x => x.c);
      const n = COLS_NOMB.find(x => nombres.includes(x)) || null;
      cs.filter(x => esTexto(x.d) && COLS_COD.includes(x.c.toLowerCase())).forEach(x => candidatos.push({ t, c: x.c, n, p: prioridad(t) }));
    });
    candidatos.sort((a, b) => a.p - b.p);
    const plan = [];
    for (const k of candidatos.slice(0, 40)) {
      try {
        const [r] = await prodPool.query('SELECT COUNT(*) n FROM `' + k.t + '` WHERE `' + k.c + "` REGEXP '^PR[0-9]{4}'");
        if (r[0] && +r[0].n > 0) plan.push({ t: k.t, c: k.c, n: k.n, total: +r[0].n });
      } catch (e) { /* sin permiso o tabla rara: se ignora */ }
    }
    _provPlan = plan; _provPlanAt = Date.now();
    return plan;
  }

  async function proveedoresSistema(forzar) {
    const plan = await planProveedores(forzar);
    const out = new Map();
    for (const { t, c, n } of plan) {
      try {
        const cols = await prodPool.query('SHOW COLUMNS FROM `' + t + '`').then(([r]) => new Set(r.map(x => x.Field)));
        let selNom = n ? '`' + n + '`' : 'NULL';
        if (n === 'business_name' && cols.has('first_name')) {
          selNom = "COALESCE(NULLIF(TRIM(business_name),''), TRIM(CONCAT(COALESCE(first_name,''),' ',COALESCE(last_name,''))))";
        }
        const sinBorrados = cols.has('deleted_at') ? ' AND deleted_at IS NULL' : '';
        const [rows] = await prodPool.query(
          'SELECT TRIM(`' + c + '`) AS codigo, ' + selNom + ' AS nombre FROM `' + t + '` WHERE `' + c + "` REGEXP '^PR[0-9]{4}'" + sinBorrados + ' LIMIT 2000');
        rows.forEach(r => {
          const cod = String(r.codigo || '').trim();
          if (!cod || !RE_COD_PROV.test(cod) || out.has(cod.toUpperCase())) return;
          const nom = String(r.nombre || '').trim() || cod.slice(6) || cod;
          out.set(cod.toUpperCase(), [cod, nom.slice(0, 120), 'sistema']);
        });
      } catch (e) { console.error('[importacion] proveedores', t + '.' + c, e.message); }
    }
    return { lista: [...out.values()], plan };
  }

  app.get('/api/importacion/proveedores', authAdmin, mImp, async (req, res) => {
    const forzar = req.query.fresco === '1';
    if (!forzar && _provCache && (Date.now() - _provCacheAt) < PROV_TTL) return res.json(_provCache);
    let sis = { lista: [], plan: [] }, error = null;
    try { sis = await proveedoresSistema(forzar); }
    catch (e) { error = 'No se pudo leer los proveedores del sistema'; console.error('[importacion] proveedores', e.message); }
    let manuales = [];
    try {
      const [rows] = await portalPool.query(`SELECT codigo, nombre FROM imp_proveedores ORDER BY codigo`);
      manuales = rows.map(r => [r.codigo, r.nombre || r.codigo.slice(6) || r.codigo, 'portal']);
    } catch (e) { console.error('[importacion] proveedores portal', e.message); }
    const vistos = new Set(sis.lista.map(p => p[0].toUpperCase()));
    const proveedores = sis.lista.concat(manuales.filter(p => !vistos.has(p[0].toUpperCase())));
    const resp = { proveedores, fuente: sis.plan.map(p => p.t + '.' + p.c), error };
    if (!error) { _provCache = resp; _provCacheAt = Date.now(); }
    res.json(resp);
  });

  // Agregar (o renombrar) un proveedor a mano. El código debe ser el MISMO del sistema.
  app.post('/api/importacion/proveedores', authAdmin, mImp, async (req, res) => {
    try {
      const codigo = String((req.body && req.body.codigo) || '').trim().replace(/\s+/g, '');
      const nombre = String((req.body && req.body.nombre) || '').trim().slice(0, 120);
      if (!/^PR[0-9]{4}[A-Za-z0-9]{1,30}$/.test(codigo)) return res.status(400).json({ error: 'El código debe tener la forma PR0022Robe (PR + 4 números + letras)' });
      const quien = String((req.admin && (req.admin.usuario || req.admin.user)) || (req.user && req.user.usuario) || '').slice(0, 80);
      await portalPool.query(
        `INSERT INTO imp_proveedores (codigo, nombre, creado_por) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE nombre = VALUES(nombre)`, [codigo, nombre || codigo.slice(6), quien]);
      _provCache = null;
      res.json({ ok: true, proveedor: [codigo, nombre || codigo.slice(6), 'portal'] });
    } catch (e) {
      console.error('[importacion] proveedores POST', e.message);
      res.status(500).json({ error: 'No se pudo guardar el proveedor' });
    }
  });

  return { prepararTablas, aprenderDeRecepcion };
};
