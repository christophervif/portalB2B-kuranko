// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Conteo físico (Inventario → Conteo físico)
//  Backend aquí; frontend propio en public/conteo.html (iframe en el panel).
//
//  Permisos
//    conteo    contar: escanear y anotar cantidades.
//              NUNCA recibe el stock del sistema ni costos (conteo ciego).
//    maestro   crear, revisar diferencias, aprobar ajustes, cerrar y exportar.
//
//  Reglas
//  · SOLO LECTURA sobre el ERP: los ajustes aprobados salen en Excel y se registran
//    en el ERP (ahí viven los lotes, el FIFO, la empresa y el kardex).
//  · Cada anotación guarda el stock del sistema EN ESE INSTANTE. La diferencia es
//    contado − sistema al contar, así que lo vendido antes o después no la altera y
//    no hay que parar las ventas ni depender de la hora de los movimientos.
//  · Varias anotaciones del mismo producto en la misma ubicación SE SUMAN (dos
//    estantes). Si el sistema cambió entre una y otra, se marca "hubo movimiento".
//  · Recontar abre otra ronda: solo cuentan las anotaciones de la última ronda.
//  · No contado ≠ cero: queda "sin contar" hasta que alguien lo cuente o el maestro
//    confirme que no está.
//  · El ajuste es una cantidad a SUMAR o RESTAR, no el stock final.
//  · Los productos padre (variables) no se cuentan. Si alguno tiene stock por error en el
//    ERP, no sale en el celular pero sí en la revisión, marcado para corregirlo allá.
//  · Consignación no se cuenta: solo se valida por cliente.
//  · Códigos de barras: NO se guardan en el portal. Viven en el ERP, escritos en el
//    nombre o la descripción del producto; aquí solo se leen. También se reconoce el SKU.
//    Mientras el ERP no los tenga, al contar se puede escanear la etiqueta: el código queda
//    en la anotación (conteo_registros.codigo) y sale en la hoja "Códigos de barras" del
//    Excel (SKU + código) para subirlo al ERP. Sirve para reconocerlo solo en ese conteo.
// ═══════════════════════════════════════════════════════════════════════════

const { EMPRESAS_BI, nombreProdVar, nombreTrazable, cabeceraExcel, fechaHoraLima } = require('./comunes');
const { claseUbicacion } = require('./inventario').comun;

const MOTIVOS = ['Faltante sin explicar', 'Dañado', 'Traslado no registrado', 'Venta sin registrar',
  'Ingreso sin registrar', 'Pieza de kit', 'SKU equivocado', 'Otro'];
const DEMORA_MAX = 300; // s: una anotación enviada mucho después se marca para revisar
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const clave = (loc, vid) => loc + ':' + vid;
const marcaDe = nombre => (String(nombre || '').trim().split(/\s+/)[0] || '—');

// Código tal como se compara: sin espacios, mayúsculas, y sin ceros a la izquierda si es
// numérico (un mismo UPC se lee con 12 dígitos en un lector y con 13 en otro).
function normCodigo(c) {
  const x = String(c == null ? '' : c).replace(/\s+/g, '').toUpperCase().slice(0, 80);
  return /^\d{8,14}$/.test(x) ? (x.replace(/^0+/, '') || '0') : x;
}
// Códigos escritos en el nombre o la descripción: 8 a 14 dígitos seguidos, o separados
// como se imprimen bajo las barras ("8 019227 307634"), si el dígito de control es válido.
function codigosEnTexto(texto) {
  const t = String(texto || '').replace(/&nbsp;|\u00a0/g, ' ');
  const juntos = t.match(/(?<!\d)\d{8,14}(?!\d)/g) || [];
  const separados = (t.match(/(?<!\d)\d \d{5,6} \d{5,6}(?: \d)?(?!\d)/g) || []).map(x => x.replace(/ /g, '')).filter(digitoOk);
  return [...new Set([...juntos, ...separados].map(normCodigo))];
}
function digitoOk(c) {
  if (![8, 12, 13, 14].includes(c.length)) return false;
  const d = c.split('').map(Number), control = d.pop();
  const suma = d.reverse().reduce((s, x, i) => s + x * (i % 2 ? 1 : 3), 0);
  return (10 - suma % 10) % 10 === control;
}

// ── Cálculo puro (exportado para pruebas) ──────────────────────────────────
//  d = { ubicaciones:[{id,nombre}], marca, catalogo:Map vid→{sku,nombre},
//        stock:[{loc_id,vid,qty,reservado}], registros:[{loc_id,vid,ronda,cantidad,sistema,demora,usuario,id}],
//        lineas:[{loc_id,vid,ronda,decision,motivo,company_id,nota,dif}],
//        costos:Map vid→n, empresas:Map 'loc:vid'→[ids], empresaUlt:Map vid→id, kits:Set sku }
function calcularRevision(d) {
  const locs = new Map(d.ubicaciones.map(u => [Number(u.id), u.nombre]));
  const F = new Map();
  const fila = (loc, vid) => {
    const k = clave(loc, vid);
    if (!F.has(k)) F.set(k, { loc_id: Number(loc), vid: Number(vid), regs: [], qty: 0, res: 0, lin: null });
    return F.get(k);
  };
  const nombreDe = vid => (d.catalogo.get(Number(vid)) || {}).nombre || '';
  d.stock.forEach(s => {
    if (!locs.has(Number(s.loc_id)) || !Number(s.qty)) return;
    if (d.marca && marcaDe(nombreDe(s.vid)) !== d.marca) return;
    const f = fila(s.loc_id, s.vid); f.qty = Number(s.qty); f.res = Number(s.reservado) || 0;
  });
  d.registros.forEach(r => fila(r.loc_id, r.vid).regs.push(r));
  d.lineas.forEach(l => { const f = F.get(clave(l.loc_id, l.vid)); if (f) f.lin = l; else if (Number(l.ronda) > 1) fila(l.loc_id, l.vid).lin = l; });

  const filas = [...F.values()].map(f => {
    const c = d.catalogo.get(f.vid) || {};
    const ronda = f.lin ? Number(f.lin.ronda) || 1 : 1;
    const act = f.regs.filter(r => Number(r.ronda) === ronda).sort((a, b) => a.id - b.id);
    const prev = f.regs.filter(r => Number(r.ronda) === ronda - 1);
    const suma = a => a.reduce((s, r) => s + Number(r.cantidad), 0);
    const costo = d.costos.get(f.vid) || 0;
    const o = {
      loc_id: f.loc_id, ubicacion: locs.get(f.loc_id) || ('Ubicación ' + f.loc_id), vid: f.vid,
      sku: c.sku || '—', producto: c.nombre || ('Variación #' + f.vid), marca: marcaDe(c.nombre),
      ronda, contado: null, sistema: f.qty, reservado: f.res, dif: null, costo: r2(costo), valor: 0,
      movido: false, traslado: 0, usuarios: [...new Set(f.regs.map(r => r.usuario).filter(Boolean))],
      contado_antes: prev.length ? suma(prev) : null,
      padre: !!c.padre,
      kit: /PCK/i.test(c.sku || '') || d.kits.has(String(c.sku || '').toUpperCase())
    };
    if (act.length) {
      o.contado = suma(act);
      o.sistema = Number(act[act.length - 1].sistema);
      o.movido = act.some(r => Number(r.sistema) !== o.sistema) || act.some(r => Number(r.demora) > DEMORA_MAX);
      o.dif = o.contado - o.sistema;
      o.valor = r2(o.dif * costo);
      o.estado = o.dif === 0 ? 'cuadra' : o.dif < 0 ? 'falta' : 'sobra';
    } else o.estado = ronda > 1 ? 'recontar' : 'sin_contar';
    // Empresa dueña: la de los lotes en esa ubicación; si no hay, la del último lote del producto
    const emps = d.empresas.get(clave(f.loc_id, f.vid)) || [];
    const ult = d.empresaUlt.get(f.vid);
    o.empresas = emps.length ? emps : (ult ? [ult] : []);
    const l = f.lin || {};
    o.company_id = l.company_id || (o.empresas.length === 1 ? o.empresas[0] : null);
    o.motivo = l.motivo || ''; o.nota = l.nota || '';
    // Una decisión vale solo para la diferencia con la que se tomó
    const vigente = l.decision && l.dif != null && Number(l.dif) === o.dif;
    o.decision = vigente ? l.decision : '';
    o.decision_vencida = !!(l.decision && !vigente);
    return o;
  });

  // Falta en una ubicación y sobra en otra → probable traslado sin registrar
  const porVid = new Map();
  filas.forEach(o => { if (o.dif) (porVid.get(o.vid) || porVid.set(o.vid, []).get(o.vid)).push(o); });
  porVid.forEach(fs => {
    const mas = fs.filter(o => o.dif > 0).reduce((s, o) => s + o.dif, 0);
    const menos = -fs.filter(o => o.dif < 0).reduce((s, o) => s + o.dif, 0);
    if (mas && menos) fs.forEach(o => o.traslado = Math.min(mas, menos));
  });
  filas.sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor) || Math.abs(b.dif || 0) - Math.abs(a.dif || 0) || a.sku.localeCompare(b.sku));

  const resumir = fs => {
    const con = fs.filter(o => o.contado != null), fa = con.filter(o => o.dif < 0), so = con.filter(o => o.dif > 0);
    const cuadra = con.filter(o => o.dif === 0).length;
    return {
      productos: fs.length, contados: con.length, cuadra,
      sin_contar: fs.filter(o => o.estado === 'sin_contar').length,
      recontar: fs.filter(o => o.estado === 'recontar').length,
      falta_sku: fa.length, falta_und: fa.reduce((s, o) => s - o.dif, 0), falta_valor: r2(fa.reduce((s, o) => s - o.valor, 0)),
      sobra_sku: so.length, sobra_und: so.reduce((s, o) => s + o.dif, 0), sobra_valor: r2(so.reduce((s, o) => s + o.valor, 0)),
      por_decidir: con.filter(o => o.dif && !o.decision).length,
      exactitud: con.length ? Math.round(cuadra / con.length * 1000) / 10 : null,
      und_contadas: con.reduce((s, o) => s + o.contado, 0),
      valor_contado: r2(con.reduce((s, o) => s + o.contado * o.costo, 0))
    };
  };
  return {
    resumen: resumir(filas),
    ubicaciones: d.ubicaciones.map(u => ({ id: Number(u.id), nombre: u.nombre, ...resumir(filas.filter(o => o.loc_id === Number(u.id))) })),
    filas
  };
}

// Lista SKU + código sin repetir, con aviso cuando no es uno a uno
function codigosDelConteo(registros, porVid) {
  const m = new Map();
  registros.forEach(x => {
    const f = porVid.get(x.vid) || {}, n = normCodigo(x.codigo);
    if (n && n !== normCodigo(f.sku)) m.set(x.vid + '|' + n, { vid: x.vid, n, sku: f.sku || '—', codigo: String(x.codigo).trim(), producto: f.producto || '' });
  });
  const l = [...m.values()];
  l.forEach(x => { x.revisar = [l.filter(y => y.n === x.n).length > 1 && 'El mismo código está en varios productos',
    l.filter(y => y.vid === x.vid).length > 1 && 'El producto tiene varios códigos'].filter(Boolean).join(' · '); });
  return l.sort((a, b) => (b.revisar ? 1 : 0) - (a.revisar ? 1 : 0) || a.sku.localeCompare(b.sku));
}

module.exports = function registrarConteo({ app, authAdmin, requiereModulo, soloMaestro, prodPool, portalPool }) {
  const mCon = requiereModulo('conteo');
  const quien = req => (req.admin && req.admin.usuario) || '';
  const falla = (status, msg) => Object.assign(new Error(msg), { status });
  const ruta = fn => async (req, res) => {
    try { await tablas(); await fn(req, res); }
    catch (e) {
      if (!e.status) console.error('[conteo]', req.method, req.path, e.message);
      if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'No se pudo completar. Vuelve a intentar.' });
    }
  };

  // ── Tablas (base del PORTAL) ─────────────────────────────────────────────
  async function prepararTablas() {
    await portalPool.query(`CREATE TABLE IF NOT EXISTS conteos (
      id INT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(160) NOT NULL, estado VARCHAR(12) NOT NULL DEFAULT 'abierto',
      ubicaciones JSON NOT NULL, marca VARCHAR(120) NOT NULL DEFAULT '',
      creado_por VARCHAR(120) NOT NULL DEFAULT '', creado_en DATETIME NOT NULL,
      cerrado_por VARCHAR(120) NOT NULL DEFAULT '', cerrado_en DATETIME NULL, resultado LONGTEXT NULL)`);
    await portalPool.query(`CREATE TABLE IF NOT EXISTS conteo_registros (
      id INT AUTO_INCREMENT PRIMARY KEY, uid VARCHAR(60) NOT NULL, conteo_id INT NOT NULL, loc_id INT NOT NULL, vid INT NOT NULL,
      ronda INT NOT NULL DEFAULT 1, cantidad INT NOT NULL, sistema INT NOT NULL, demora INT NOT NULL DEFAULT 0,
      codigo VARCHAR(80) NOT NULL DEFAULT '', usuario VARCHAR(120) NOT NULL DEFAULT '', creado_en DATETIME NOT NULL,
      anulado_por VARCHAR(120) NULL, UNIQUE KEY uk_uid (uid), INDEX (conteo_id, loc_id, vid))`);
    await portalPool.query(`CREATE TABLE IF NOT EXISTS conteo_lineas (
      conteo_id INT NOT NULL, loc_id INT NOT NULL, vid INT NOT NULL, ronda INT NOT NULL DEFAULT 1,
      decision VARCHAR(12) NOT NULL DEFAULT '', dif INT NULL, motivo VARCHAR(80) NOT NULL DEFAULT '', company_id INT NULL,
      nota VARCHAR(300) NOT NULL DEFAULT '', usuario VARCHAR(120) NOT NULL DEFAULT '', actualizado_en DATETIME NULL,
      PRIMARY KEY (conteo_id, loc_id, vid))`);
    await portalPool.query(`CREATE TABLE IF NOT EXISTS conteo_consignacion (
      conteo_id INT NOT NULL, loc_id INT NOT NULL, estado VARCHAR(12) NOT NULL, unidades INT NOT NULL, skus INT NOT NULL,
      nota VARCHAR(500) NOT NULL DEFAULT '', usuario VARCHAR(120) NOT NULL DEFAULT '', validado_en DATETIME NOT NULL,
      PRIMARY KEY (conteo_id, loc_id))`);
  }
  let _tab = null;
  const tablas = () => (_tab = _tab || prepararTablas().catch(e => { _tab = null; throw e; }));

  // ── Lecturas del ERP ─────────────────────────────────────────────────────
  let _cat = null, _catEn = 0, _catProm = null, _cols = null;
  // Columnas de descripción que existan (en el producto y en la variación)
  async function colsDescripcion() {
    if (_cols) return _cols;
    const de = async (tabla, alias) => (await prodPool.query(`SHOW COLUMNS FROM ${tabla}`))[0].map(c => c.Field)
      .filter(c => /^(description|short_description)$/i.test(c)).map(c => `${alias}.\`${c}\``);
    return (_cols = [...await de('products', 'p'), ...await de('product_variations', 'pv')]);
  }
  async function leerCatalogo() {
    const cols = await colsDescripcion();
    // La descripción solo se trae si contiene algo que parezca un código (son textos largos)
    const desc = cols.map((c, i) => `, CASE WHEN ${c} REGEXP '[0-9]{8}|[0-9] [0-9]{5,6} [0-9]{5,6}' THEN ${c} END AS d${i}`).join('');
    const [rows] = await prodPool.query(`
      SELECT pv.id AS vid, pv.product_id AS pid, pv.product_type AS tipo, TRIM(pv.sku) AS sku, pv.name AS variacion, p.name AS producto${desc}
        FROM product_variations pv LEFT JOIN products p ON p.id = pv.product_id
       WHERE pv.deleted_at IS NULL AND pv.product_type <> 'variable'
          OR pv.id IN (SELECT product_variation_id FROM location_stocks WHERE quantity <> 0)`);
    // Foto: la de la variación; si no tiene, la del producto (igual que el Cotizador)
    const imgVar = new Map(), imgProd = new Map();
    try {
      const [imgs] = await prodPool.query(`SELECT product_id AS pid, product_variation_id AS vid, path FROM product_images
        WHERE deleted_at IS NULL AND path LIKE 'http%' ORDER BY is_primary DESC, sort_order ASC, id ASC`);
      imgs.forEach(i => { const [m, k] = i.vid != null ? [imgVar, i.vid] : [imgProd, i.pid]; if (k != null && !m.has(k)) m.set(k, i.path); });
    } catch (e) { console.warn('[conteo] sin fotos:', e.message); }
    _cat = new Map(rows.map(r => [Number(r.vid), { padre: r.tipo === 'variable',
      img: imgVar.get(r.vid) || imgProd.get(r.pid) || '', imgGeneral: r.tipo === 'variation' && !imgVar.has(r.vid) && imgProd.has(r.pid), sku: r.sku || '', nombre: nombreProdVar(r.producto, r.variacion),
      codigos: codigosEnTexto([r.producto, r.variacion, ...cols.map((_, i) => r['d' + i])].filter(Boolean).join(' | ')) }]));
    _catEn = Date.now(); return _cat;
  }
  function catalogo(fresco) {
    if (_cat && !fresco && Date.now() - _catEn < 5 * 60e3) return Promise.resolve(_cat);
    return (_catProm = _catProm || leerCatalogo().finally(() => { _catProm = null; }));
  }
  const ubicacionesERP = async () => (await prodPool.query(
    `SELECT id, name AS nombre, type AS tipo, is_active AS activa FROM locations ORDER BY name`))[0]
    .map(u => ({ id: Number(u.id), nombre: u.nombre || '', activa: !!Number(u.activa), clase: claseUbicacion(u.tipo, u.nombre) }));

  // ── Conteos ──────────────────────────────────────────────────────────────
  const json = v => typeof v === 'string' ? JSON.parse(v) : v;
  async function leerConteo(id, abierto) {
    const [[c]] = await portalPool.query('SELECT * FROM conteos WHERE id = ?', [Number(id) || 0]);
    if (!c) throw falla(404, 'Ese conteo ya no existe.');
    if (abierto && c.estado !== 'abierto') throw falla(409, 'Este conteo ya está cerrado.');
    c.ubicaciones = json(c.ubicaciones);
    return c;
  }
  const enConteo = (c, loc) => {
    if (!c.ubicaciones.some(u => u.id === Number(loc))) throw falla(400, 'Esa ubicación no es parte de este conteo.');
    return Number(loc);
  };
  const publico = c => ({ id: c.id, nombre: c.nombre, estado: c.estado, ubicaciones: json(c.ubicaciones), marca: c.marca,
    creado_por: c.creado_por, creado_en: fechaHoraLima(c.creado_en), cerrado_por: c.cerrado_por, cerrado_en: fechaHoraLima(c.cerrado_en) });

  app.get('/api/conteo', authAdmin, mCon, ruta(async (req, res) => {
    const [rows] = await portalPool.query(`SELECT id, nombre, estado, ubicaciones, marca, creado_por, creado_en, cerrado_por, cerrado_en
      FROM conteos ${req.admin.maestro ? '' : "WHERE estado = 'abierto'"} ORDER BY id DESC LIMIT 100`);
    res.json({ maestro: !!req.admin.maestro, usuario: quien(req), conteos: rows.map(publico) });
  }));

  app.get('/api/conteo/opciones', authAdmin, soloMaestro, ruta(async (req, res) => {
    const [u, cat] = await Promise.all([ubicacionesERP(), catalogo()]);
    res.json({ ubicaciones: u.filter(x => x.activa && x.clase !== 'consignacion'),
      marcas: [...new Set([...cat.values()].map(c => marcaDe(c.nombre)))].filter(m => m !== '—').sort((a, b) => a.localeCompare(b)),
      motivos: MOTIVOS, empresas: EMPRESAS_BI });
  }));

  const recientes = new Map(); // pedidos repetidos (doble clic): mismo usuario y mismos datos en 10 s = un solo conteo
  app.post('/api/conteo', authAdmin, soloMaestro, ruta(async (req, res) => {
    const nombre = txt(req.body.nombre, 160), pedidas = new Set((Array.isArray(req.body.ubicaciones) ? req.body.ubicaciones : []).map(Number));
    if (!nombre) throw falla(400, 'Ponle un nombre al conteo.');
    const ubic = (await ubicacionesERP()).filter(u => pedidas.has(u.id) && u.clase !== 'consignacion').map(u => ({ id: u.id, nombre: u.nombre }));
    if (!ubic.length) throw falla(400, 'Elige al menos una ubicación.');
    const marca = txt(req.body.marca, 120), k = JSON.stringify([quien(req), nombre, marca, ubic.map(u => u.id)]);
    if (!recientes.has(k)) {
      recientes.set(k, portalPool.query('INSERT INTO conteos (nombre, ubicaciones, marca, creado_por, creado_en) VALUES (?,?,?,?,NOW())',
        [nombre, JSON.stringify(ubic), marca, quien(req)]).then(([r]) => r.insertId));
      setTimeout(() => recientes.delete(k), 10000).unref();
    }
    try { res.json({ ok: true, id: await recientes.get(k) }); }
    catch (e) { recientes.delete(k); throw e; }
  }));

  // ── Catálogo con los códigos leídos del ERP (sin stock ni costos) ────────
  app.get('/api/conteo/catalogo', authAdmin, mCon, ruta(async (req, res) => {
    const cat = await catalogo(!!req.query.fresco);
    const hijos = [...cat].filter(([, c]) => !c.padre);
    res.json({ items: hijos.map(([vid, c]) => [vid, c.sku, c.nombre, c.img, c.imgGeneral ? 1 : 0]),
      codigos: hijos.flatMap(([vid, c]) => c.codigos.map(x => [x, vid])) });
  }));

  const esSku = (codigo, vid, cat) => normCodigo(codigo) === normCodigo((cat.get(Number(vid)) || {}).sku);

  // ── Contar (ciego) ───────────────────────────────────────────────────────
  app.get('/api/conteo/:id(\\d+)/avance', authAdmin, mCon, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id), loc = enConteo(c, req.query.loc);
    const [[regs], [lin], [st], cat, [cods]] = await Promise.all([
      portalPool.query(`SELECT id, vid, ronda, cantidad, codigo, usuario, creado_en FROM conteo_registros
        WHERE conteo_id = ? AND loc_id = ? AND anulado_por IS NULL ORDER BY id DESC`, [c.id, loc]),
      portalPool.query('SELECT vid, ronda FROM conteo_lineas WHERE conteo_id = ? AND loc_id = ? AND ronda > 1', [c.id, loc]),
      prodPool.query('SELECT product_variation_id AS vid FROM location_stocks WHERE location_id = ? AND quantity <> 0', [loc]),
      catalogo(),
      portalPool.query("SELECT DISTINCT codigo, vid FROM conteo_registros WHERE conteo_id = ? AND codigo <> '' AND anulado_por IS NULL", [c.id])]);
    const ronda = new Map(lin.map(l => [l.vid, l.ronda]));
    const vig = regs.filter(r => r.ronda === (ronda.get(r.vid) || 1)), ya = new Set(vig.map(r => r.vid));
    const pend = st.map(s => Number(s.vid)).filter(v => !ya.has(v) && !ronda.has(v) && !(cat.get(v) || {}).padre
      && (!c.marca || marcaDe((cat.get(v) || {}).nombre) === c.marca));
    res.json({
      estado: c.estado,
      registros: vig.map(r => ({ id: r.id, vid: r.vid, cantidad: r.cantidad, codigo: r.codigo, usuario: r.usuario,
        hora: fechaHoraLima(r.creado_en), mio: r.usuario === quien(req) || !!req.admin.maestro })),
      codigos: cods.filter(x => !esSku(x.codigo, x.vid, cat)).map(x => [x.codigo, x.vid]),
      pendientes: pend, recontar: [...ronda.keys()].filter(v => !ya.has(v))
    });
  }));

  app.post('/api/conteo/:id(\\d+)/registro', authAdmin, mCon, ruta(async (req, res) => {
    const b = req.body || {}, c = await leerConteo(req.params.id, true), loc = enConteo(c, b.loc_id);
    const vid = Number(b.vid), cant = Number(b.cantidad), uid = txt(b.uid, 60);
    if (!uid) throw falla(400, 'Falta el identificador de la anotación.');
    if (!Number.isInteger(cant) || cant < 0 || cant > 99999) throw falla(400, 'La cantidad debe ser un número entero, 0 o más.');
    if (!(await catalogo()).has(vid) && !(await catalogo(true)).has(vid)) throw falla(404, 'Ese producto no está en el sistema.');
    const [[st]] = await prodPool.query(
      'SELECT COALESCE(SUM(quantity),0) AS q FROM location_stocks WHERE location_id = ? AND product_variation_id = ?', [loc, vid]);
    const [[l]] = await portalPool.query('SELECT ronda FROM conteo_lineas WHERE conteo_id = ? AND loc_id = ? AND vid = ?', [c.id, loc, vid]);
    // uid único: si el celular reintenta por mala señal, no se anota dos veces
    await portalPool.query(`INSERT INTO conteo_registros (uid, conteo_id, loc_id, vid, ronda, cantidad, sistema, demora, codigo, usuario, creado_en)
      VALUES (?,?,?,?,?,?,?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE uid = uid`,
      [uid, c.id, loc, vid, l ? l.ronda : 1, cant, Number(st.q), Math.min(Math.max(0, Math.round(Number(b.demora) || 0)), 1e6), txt(b.codigo, 80), quien(req)]);
    res.json({ ok: true });
  }));

  // Agregar, cambiar o quitar el código de barras de algo ya anotado (no toca la cantidad)
  app.put('/api/conteo/:id(\\d+)/registro/:rid(\\d+)/codigo', authAdmin, mCon, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true);
    const [x] = await portalPool.query('UPDATE conteo_registros SET codigo = ? WHERE id = ? AND conteo_id = ? AND anulado_por IS NULL',
      [txt(req.body.codigo, 80), Number(req.params.rid), c.id]);
    if (!x.affectedRows) throw falla(404, 'Esa anotación ya no existe.');
    res.json({ ok: true });
  }));

  app.delete('/api/conteo/:id(\\d+)/registro/:rid(\\d+)', authAdmin, mCon, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true);
    const [r] = await portalPool.query(`UPDATE conteo_registros SET anulado_por = ? WHERE id = ? AND conteo_id = ? AND anulado_por IS NULL
      ${req.admin.maestro ? '' : 'AND usuario = ?'}`, [quien(req), Number(req.params.rid), c.id, ...(req.admin.maestro ? [] : [quien(req)])]);
    if (!r.affectedRows) throw falla(403, 'Solo quien hizo la anotación o el administrador puede borrarla.');
    res.json({ ok: true });
  }));

  // ── Revisión (maestro) ───────────────────────────────────────────────────
  let _lotLoc = null; // ¿stock_batches tiene ubicación?
  async function lotesConUbicacion() {
    if (_lotLoc === null) _lotLoc = (await prodPool.query("SHOW COLUMNS FROM stock_batches LIKE 'location_id'"))[0].length > 0;
    return _lotLoc;
  }
  async function revision(c) {
    if (c.estado === 'cerrado' && c.resultado) return json(c.resultado);
    const ids = c.ubicaciones.map(u => u.id), conLoc = await lotesConUbicacion();
    const [cat, [stock], [lotes], [ult], [registros], [lineas], consig, kits] = await Promise.all([
      catalogo(true),
      prodPool.query(`SELECT location_id AS loc_id, product_variation_id AS vid, quantity AS qty, reserved_quantity AS reservado
        FROM location_stocks WHERE location_id IN (?) AND quantity <> 0`, [ids]),
      prodPool.query(`SELECT product_variation_id AS vid, ${conLoc ? 'location_id' : 'NULL'} AS loc_id, company_id,
        SUM(quantity) AS q, SUM(quantity * cost_price) AS v FROM stock_batches WHERE quantity > 0
        GROUP BY product_variation_id, ${conLoc ? 'location_id,' : ''} company_id`),
      prodPool.query(`SELECT sb.product_variation_id AS vid, sb.cost_price AS costo, sb.company_id FROM stock_batches sb
        JOIN (SELECT MAX(id) AS mid FROM stock_batches GROUP BY product_variation_id) u ON u.mid = sb.id`),
      portalPool.query('SELECT * FROM conteo_registros WHERE conteo_id = ? AND anulado_por IS NULL', [c.id]),
      portalPool.query('SELECT * FROM conteo_lineas WHERE conteo_id = ?', [c.id]),
      consignacion(c.id),
      portalPool.query('SELECT DISTINCT comp_sku FROM kit_componentes').then(([r]) => r.map(x => String(x.comp_sku).toUpperCase())).catch(() => [])
    ]);
    const costos = new Map(ult.map(r => [Number(r.vid), Number(r.costo) || 0])), acum = new Map(), empresas = new Map();
    lotes.forEach(l => {
      const a = acum.get(l.vid) || { q: 0, v: 0 }; a.q += Number(l.q); a.v += Number(l.v); acum.set(l.vid, a);
      if (!l.company_id) return;
      (conLoc ? [l.loc_id] : ids).forEach(x => {
        const k = clave(x, l.vid), e = empresas.get(k) || []; if (!e.includes(l.company_id)) e.push(l.company_id); empresas.set(k, e);
      });
    });
    acum.forEach((a, vid) => { if (a.q > 0) costos.set(Number(vid), a.v / a.q); });
    const r = calcularRevision({ ubicaciones: c.ubicaciones, marca: c.marca, catalogo: cat, stock, registros, lineas, costos, empresas,
      empresaUlt: new Map(ult.map(x => [Number(x.vid), x.company_id])), kits: new Set(kits) });
    r.consignacion = consig;
    r.registros = registros.map(x => ({ hora: fechaHoraLima(x.creado_en), loc_id: x.loc_id, vid: x.vid, ronda: x.ronda,
      cantidad: x.cantidad, sistema: x.sistema, usuario: x.usuario, codigo: x.codigo }));
    return r;
  }

  app.get('/api/conteo/:id(\\d+)/revision', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id), r = await revision(c);
    res.json({ conteo: publico(c), resumen: r.resumen, ubicaciones: r.ubicaciones, filas: r.filas,
      consignacion: r.consignacion.map(({ items, ...x }) => x) });
  }));

  // Decidir una diferencia. dif = la que se vio en pantalla: si cambió mientras tanto, se rechaza.
  app.put('/api/conteo/:id(\\d+)/linea', authAdmin, soloMaestro, ruta(async (req, res) => {
    const b = req.body || {}, c = await leerConteo(req.params.id, true), loc = enConteo(c, b.loc_id), vid = Number(b.vid);
    const dec = ['ajustar', 'no_ajustar', ''].includes(b.decision) ? b.decision : null;
    if (dec === null) throw falla(400, 'Decisión no válida.');
    const f = (await revision(c)).filas.find(x => x.loc_id === loc && x.vid === vid);
    if (!f || !f.dif) throw falla(409, 'Ese producto ya no tiene diferencia. Actualiza la pantalla.');
    if (dec && Number(b.dif) !== f.dif) throw falla(409, `La diferencia cambió a ${f.dif > 0 ? '+' : ''}${f.dif}. Actualiza la pantalla.`);
    const emp = Number(b.company_id) || null, motivo = MOTIVOS.includes(b.motivo) ? b.motivo : '';
    if (dec === 'ajustar' && !EMPRESAS_BI[emp]) throw falla(400, 'Elige de qué empresa es el producto.');
    if (dec === 'ajustar' && !motivo) throw falla(400, 'Elige el motivo del ajuste.');
    await portalPool.query(`INSERT INTO conteo_lineas (conteo_id, loc_id, vid, decision, dif, motivo, company_id, nota, usuario, actualizado_en)
      VALUES (?,?,?,?,?,?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE decision=VALUES(decision), dif=VALUES(dif), motivo=VALUES(motivo),
      company_id=VALUES(company_id), nota=VALUES(nota), usuario=VALUES(usuario), actualizado_en=NOW()`,
      [c.id, loc, vid, dec, f.dif, motivo, emp, txt(b.nota, 300), quien(req)]);
    res.json({ ok: true });
  }));

  // Pedir reconteo: abre otra ronda solo en lo que ya tiene conteo en la ronda actual
  app.post('/api/conteo/:id(\\d+)/recontar', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true);
    const pedidas = new Set((Array.isArray(req.body.lineas) ? req.body.lineas : []).map(x => clave(Number(x.loc_id), Number(x.vid))));
    const fs = (await revision(c)).filas.filter(f => f.contado != null && pedidas.has(clave(f.loc_id, f.vid)));
    for (let i = 0; i < fs.length; i += 500)
      await portalPool.query(`INSERT INTO conteo_lineas (conteo_id, loc_id, vid, ronda, usuario, actualizado_en) VALUES ?
        ON DUPLICATE KEY UPDATE ronda=VALUES(ronda), decision='', dif=NULL, usuario=VALUES(usuario), actualizado_en=VALUES(actualizado_en)`,
        [fs.slice(i, i + 500).map(f => [c.id, f.loc_id, f.vid, f.ronda + 1, quien(req), new Date()])]);
    res.json({ ok: true, n: fs.length });
  }));

  // Confirmar que lo que quedó sin contar en una ubicación NO está (cantidad 0)
  app.post('/api/conteo/:id(\\d+)/sin-contar-a-cero', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true), loc = enConteo(c, req.body.loc_id);
    const pedidos = Array.isArray(req.body.vids) ? new Set(req.body.vids.map(Number)) : null;
    const fs = (await revision(c)).filas.filter(f => f.loc_id === loc && f.estado === 'sin_contar' && (!pedidos || pedidos.has(f.vid)));
    for (let i = 0; i < fs.length; i += 500)
      await portalPool.query(`INSERT INTO conteo_registros (uid, conteo_id, loc_id, vid, ronda, cantidad, sistema, usuario, creado_en) VALUES ?
        ON DUPLICATE KEY UPDATE uid = uid`, [fs.slice(i, i + 500).map(f =>
          [`cero-${c.id}-${loc}-${f.vid}-${Date.now()}`, c.id, loc, f.vid, 1, 0, f.sistema, quien(req), new Date()])]);
    res.json({ ok: true, n: fs.length });
  }));

  // ── Consignación: no se cuenta, solo se valida por cliente ───────────────
  async function consignacion(id) {
    const [[rows], [val], cat, ubic] = await Promise.all([
      prodPool.query(`SELECT ls.location_id AS loc_id, ls.product_variation_id AS vid, ls.quantity AS qty
        FROM location_stocks ls JOIN locations l ON l.id = ls.location_id WHERE l.type = 'consignment' AND ls.quantity <> 0`),
      portalPool.query('SELECT * FROM conteo_consignacion WHERE conteo_id = ?', [id]), catalogo(), ubicacionesERP()]);
    const v = new Map(val.map(x => [x.loc_id, x]));
    return ubic.filter(u => u.clase === 'consignacion').map(u => {
      const items = rows.filter(r => r.loc_id === u.id).map(r => ({ sku: (cat.get(r.vid) || {}).sku || '—',
        producto: (cat.get(r.vid) || {}).nombre || '', cantidad: Number(r.qty) })).sort((a, b) => a.producto.localeCompare(b.producto));
      const x = v.get(u.id), unidades = items.reduce((s, i) => s + i.cantidad, 0);
      return { loc_id: u.id, nombre: u.nombre, unidades, skus: items.length, items,
        estado: x ? x.estado : '', nota: x ? x.nota : '', usuario: x ? x.usuario : '', validado_en: x ? fechaHoraLima(x.validado_en) : '',
        unidades_validadas: x ? x.unidades : null };
    }).filter(u => u.skus || u.estado);
  }
  app.get('/api/conteo/:id(\\d+)/consignacion/:loc(\\d+)', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id);
    const u = (c.estado === 'cerrado' ? (await revision(c)).consignacion : await consignacion(c.id)).find(x => x.loc_id === Number(req.params.loc));
    if (!u) throw falla(404, 'Esa consignación no tiene stock.');
    res.json(u);
  }));
  app.put('/api/conteo/:id(\\d+)/consignacion/:loc(\\d+)', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true), loc = Number(req.params.loc), est = String(req.body.estado || '');
    if (!est) await portalPool.query('DELETE FROM conteo_consignacion WHERE conteo_id = ? AND loc_id = ?', [c.id, loc]);
    else {
      if (!['validada', 'diferencia'].includes(est)) throw falla(400, 'Estado no válido.');
      const u = (await consignacion(c.id)).find(x => x.loc_id === loc);
      if (!u) throw falla(404, 'Esa consignación no tiene stock.');
      if (est === 'diferencia' && !txt(req.body.nota, 500)) throw falla(400, 'Anota cuál es la diferencia.');
      await portalPool.query('REPLACE INTO conteo_consignacion (conteo_id, loc_id, estado, unidades, skus, nota, usuario, validado_en) VALUES (?,?,?,?,?,?,?,NOW())',
        [c.id, loc, est, u.unidades, u.skus, txt(req.body.nota, 500), quien(req)]);
    }
    res.json({ ok: true });
  }));

  // ── Cerrar / reabrir / eliminar ──────────────────────────────────────────
  app.post('/api/conteo/:id(\\d+)/cerrar', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id, true), r = await revision(c), s = r.resumen;
    const falta = [s.sin_contar && `${s.sin_contar} sin contar`, s.recontar && `${s.recontar} por recontar`, s.por_decidir && `${s.por_decidir} diferencias sin decidir`,
      r.consignacion.filter(x => !x.estado).length && `${r.consignacion.filter(x => !x.estado).length} consignaciones sin validar`].filter(Boolean);
    if (falta.length && !req.body.forzar) return res.status(409).json({ error: 'Todavía hay ' + falta.join(', ') + '.', pendientes: falta });
    await portalPool.query("UPDATE conteos SET estado='cerrado', cerrado_por=?, cerrado_en=NOW(), resultado=? WHERE id=?", [quien(req), JSON.stringify(r), c.id]);
    res.json({ ok: true });
  }));
  app.post('/api/conteo/:id(\\d+)/reabrir', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id);
    await portalPool.query("UPDATE conteos SET estado='abierto', cerrado_por='', cerrado_en=NULL, resultado=NULL WHERE id=?", [c.id]);
    res.json({ ok: true });
  }));
  app.delete('/api/conteo/:id(\\d+)', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id);
    const [[n]] = await portalPool.query('SELECT COUNT(*) AS n FROM conteo_registros WHERE conteo_id = ?', [c.id]);
    if (n.n && req.query.confirmar !== 'ELIMINAR') throw falla(409, `Este conteo tiene ${n.n} anotaciones.`);
    for (const t of ['conteo_registros', 'conteo_lineas', 'conteo_consignacion']) await portalPool.query(`DELETE FROM ${t} WHERE conteo_id = ?`, [c.id]);
    await portalPool.query('DELETE FROM conteos WHERE id = ?', [c.id]);
    res.json({ ok: true });
  }));

  // ── Excel ────────────────────────────────────────────────────────────────
  app.get('/api/conteo/:id(\\d+)/excel', authAdmin, soloMaestro, ruta(async (req, res) => {
    const c = await leerConteo(req.params.id), r = await revision(c);
    const ExcelJS = require('exceljs'), wb = new ExcelJS.Workbook();
    const cab = [['Conteo', c.nombre], ['Marca', c.marca], ['Estado', c.estado === 'cerrado' ? 'Cerrado ' + fechaHoraLima(c.cerrado_en) : 'Abierto (parcial)']];
    const hoja = (nombre, titulo, cols, filas) => {
      const ws = wb.addWorksheet(nombre), n = cabeceraExcel(ws, titulo, cab, cols.length);
      cols.forEach((x, i) => { ws.getColumn(i + 1).width = x[1]; if (x[2]) ws.getColumn(i + 1).numFmt = x[2]; });
      const h = ws.addRow(cols.map(x => x[0]));
      h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF000726' } };
      ws.views = [{ state: 'frozen', ySplit: n + 1 }];
      ws.autoFilter = { from: { row: n + 1, column: 1 }, to: { row: n + 1, column: cols.length } };
      filas.forEach(f => ws.addRow(f));
    };
    const S = '#,##0.00', EST = { cuadra: 'Cuadra', falta: 'Falta', sobra: 'Sobra', sin_contar: 'Sin contar', recontar: 'Por recontar' };
    const DEC = { ajustar: 'Ajustar', no_ajustar: 'No ajustar' }, ubi = new Map(r.ubicaciones.map(u => [u.id, u.nombre]));
    const emp = f => EMPRESAS_BI[f.company_id] || (f.empresas.length > 1 ? 'Por definir (dos empresas)' : '');
    const obs = f => [f.movido && 'Hubo movimiento mientras se contaba', f.traslado && `Posible traslado sin registrar (${f.traslado})`, f.kit && 'Pieza de kit', f.padre && 'Producto padre con stock: corregir en el ERP', f.reservado && `${f.reservado} reservadas`].filter(Boolean).join(' · ');
    hoja('Resumen', 'Conteo físico — resumen', [['Ubicación', 28], ['Productos', 11], ['Contados', 11], ['Cuadran', 10], ['Exactitud %', 12], ['Sin contar', 11],
      ['Por recontar', 12], ['Unid. contadas', 14], ['Valor contado (S/)', 17, S], ['Faltan und.', 11], ['Faltante (S/)', 14, S], ['Sobran und.', 11], ['Sobrante (S/)', 14, S]],
      [...r.ubicaciones, { nombre: 'TOTAL', ...r.resumen }].map(u => [u.nombre, u.productos, u.contados, u.cuadra, u.exactitud, u.sin_contar, u.recontar,
        u.und_contadas, u.valor_contado, u.falta_und, u.falta_valor, u.sobra_und, u.sobra_valor]));
    hoja('Ajustes para el ERP', 'Ajustes aprobados (cantidad a sumar o restar, no el stock final)', [['Ubicación', 24], ['Empresa', 28], ['SKU', 20], ['Producto', 48],
      ['Movimiento', 12], ['Cantidad', 10], ['Costo unit. (S/)', 14, S], ['Total (S/)', 13, S], ['Motivo', 24], ['Nota', 34]],
      r.filas.filter(f => f.decision === 'ajustar').sort((a, b) => a.ubicacion.localeCompare(b.ubicacion) || (a.company_id - b.company_id))
        .map(f => [f.ubicacion, emp(f), f.sku, f.producto, f.dif < 0 ? 'Salida' : 'Entrada', Math.abs(f.dif), f.costo, Math.abs(f.valor), f.motivo, f.nota]));
    const cols = [['Ubicación', 24], ['Estado', 12], ['SKU', 20], ['Producto', 48], ['Marca', 14], ['Sistema', 10], ['Contado', 10], ['Diferencia', 11],
      ['Costo unit. (S/)', 14, S], ['Diferencia (S/)', 14, S], ['Empresa', 28], ['Decisión', 12], ['Motivo', 24], ['Nota', 30], ['Observación', 40], ['Contó', 18]];
    const fila = f => [f.ubicacion, EST[f.estado], f.sku, f.producto, f.marca, f.sistema, f.contado, f.dif, f.costo, f.dif == null ? null : f.valor, emp(f),
      DEC[f.decision] || '', f.motivo, f.nota, obs(f), f.usuarios.join(', ')];
    hoja('Diferencias', 'Diferencias', cols, r.filas.filter(f => f.dif).map(fila));
    hoja('Conteo completo', 'Conteo completo', cols, r.filas.map(fila));
    hoja('Consignación', 'Consignación (solo validación)', [['Cliente', 32], ['Validación', 14], ['Nota', 34], ['SKU', 20], ['Producto', 48], ['Cantidad en sistema', 18]],
      r.consignacion.flatMap(u => u.items.map(i => [u.nombre, ({ validada: 'Validada', diferencia: 'Con diferencia' })[u.estado] || 'Pendiente', u.nota, i.sku, i.producto, i.cantidad])));
    const porVid = new Map(r.filas.map(f => [f.vid, f]));
    hoja('Códigos de barras', 'Códigos escaneados al contar (para subir al ERP)', [['SKU', 22], ['Código de barras', 20], ['Producto', 54], ['Revisar', 44]],
      codigosDelConteo(r.registros, porVid).map(x => [x.sku, x.codigo, x.producto, x.revisar]));
    hoja('Anotaciones', 'Anotaciones una por una', [['Fecha y hora', 24], ['Usuario', 16], ['Ubicación', 24], ['SKU', 20], ['Producto', 48], ['Ronda', 8], ['Cantidad', 10], ['Sistema al contar', 16], ['Código leído', 18]],
      r.registros.map(x => [x.hora, x.usuario, ubi.get(x.loc_id), (porVid.get(x.vid) || {}).sku, (porVid.get(x.vid) || {}).producto, x.ronda, x.cantidad, x.sistema, x.codigo]));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nombreTrazable('conteo-fisico')}.xlsx"`);
    await wb.xlsx.write(res); res.end();
  }));

  return { prepararTablas };
};
module.exports._test = { calcularRevision, codigosDelConteo, normCodigo, codigosEnTexto, digitoOk };
