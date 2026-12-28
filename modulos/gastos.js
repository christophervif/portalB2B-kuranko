// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Compras y gastos (egresos que no son mercadería)
//
//  Qué se anota aquí: todo el dinero que sale y NO es mercadería: planilla,
//  alquiler, servicios, fletes, comisiones, publicidad, impuestos, retiros…
//  La mercadería NO se anota: ya está en el ERP (entradas 02/18) e Importaciones;
//  anotarla aquí la contaría dos veces.
//
//  Cada gasto guarda:
//    · fecha de pago, monto y moneda (USD con tipo de cambio → monto en soles)
//    · CUENTA de donde salió el dinero: las cuentas bancarias del ERP (solo
//      lectura) o cuentas propias del módulo (efectivo, tarjetas…)
//    · EMPRESA del gasto (1 Diseños Corporativos, 2 Christopher/Kuranko). Por
//      defecto la dueña de la cuenta; si una empresa pagó un gasto de la otra,
//      queda registrado y el resumen muestra cuánto se deben entre empresas.
//    · categoría, proveedor (RUC opcional), descripción, comprobante (opcional)
//    · "fijo": gasto que se repite cada mes. Los gastos fijos se definen una vez
//      (tabla gas_fijos: qué es, empresa, categoría, monto estimado, día de pago)
//      y cada mes aparecen como PENDIENTES. Al pagarlos se registra el gasto real
//      eligiendo la cuenta de donde salió el dinero, la fecha y el monto real
//      (gas_gastos.fijo_id apunta a su gasto fijo).
//      Frecuencia en meses: 1 mensual, 2 bimestral, 3 trimestral, 6 semestral,
//      12 anual. "desde_mes" es el primer mes en que toca pagarlo; vuelve a tocar
//      cada <frecuencia> meses (un anual de marzo aparece cada marzo).
//    · cpe_id: reservado para vincularlo con el comprobante de SUNAT cuando se
//      importen los comprobantes recibidos desde Contabilidad (2.ª etapa).
//
//  Categorías: "en_resultado" indica si cuenta como gasto en el estado de
//  resultados. Retiros de socios o pagos de préstamos son salidas de dinero
//  (flujo de caja) pero no gasto.
//
//  Datos en la base del PORTAL (tablas gas_*). El ERP solo se lee.
//  Permiso: módulo 'gastos' (la planilla es información sensible).
// ═══════════════════════════════════════════════════════════════════════════

const { EMPRESAS_BI, nombreTrazable, cabeceraExcel } = require('./comunes');

const esFecha = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v + 'T00:00:00Z'));
const esMes = v => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
const recortar = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
const empresaValida = v => EMPRESAS_BI[parseInt(v, 10)] ? parseInt(v, 10) : null;
const r2 = n => Math.round((+n || 0) * 100) / 100;
const ultimoDia = mes => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };

const CATEGORIAS_INICIALES = [
  // [nombre, en_resultado, fijo_sugerido]
  ['Planilla y sueldos', 1, 1],
  ['Honorarios (recibos por honorarios)', 1, 0],
  ['Alquiler', 1, 1],
  ['Servicios (luz, agua, internet, teléfono)', 1, 1],
  ['Fletes y envíos', 1, 0],
  ['Comisiones bancarias y pasarelas', 1, 0],
  ['Marketing y publicidad', 1, 0],
  ['Software y suscripciones', 1, 1],
  ['Contabilidad y legal', 1, 1],
  ['Impuestos y tributos', 1, 0],
  ['Útiles, oficina e insumos', 1, 0],
  ['Mantenimiento y reparaciones', 1, 0],
  ['Movilidad y viáticos', 1, 0],
  ['Otros gastos', 1, 0],
  ['Retiro de socios', 0, 0],
  ['Pago de préstamos', 0, 0],
];
const FRECUENCIAS = [1, 2, 3, 6, 12];
const difMeses = (a, b) => { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); };
const sumarMeses = (mes, n) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7); };
// ¿Le toca pagarse a este gasto fijo en el mes dado?
const tocaEnMes = (f, mes) => { const d = difMeses(f.desde_mes, mes); return d >= 0 && d % (+f.frecuencia || 1) === 0; };
// Compras de MERCADERÍA (solo lectura, del ERP): entradas de stock con código
// SUNAT 02 (compra) o 18 (importación), valorizadas al costo del lote. Mismo
// criterio que la métrica "Compras" de Ventas e ingresos (modulos/ventas-bi.js).
const CODIGOS_COMPRA = ['02', '18'];
// Estados de venta válidos (mismo criterio que index.js: VV)
const VV_SQL = "('paid','confirmed','pending_payment')";
const REF_ENTRADA = 'App\\Models\\StockEntry';
// Cobros que cuentan como dinero recibido: no anulados y de ventas que no estén
// canceladas ni eliminadas (mismo criterio que Ventas e ingresos).
const COBRO_VALIDO = `sp.voided_at IS NULL AND (s.id IS NULL OR (s.deleted_at IS NULL AND s.status <> 'cancelled'))`;
// Fecha de hoy en Lima (UTC-5, sin horario de verano)
const hoyLima = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const finDeMes = mes => mes + '-' + String(ultimoDia(mes)).padStart(2, '0');
// Tarjeta de crédito: una compra del día <= corte entra al estado de cuenta de ese
// mes; después del corte, al del mes siguiente. El estado se paga a fin del mes
// del corte + pago_meses (0 = ese mismo fin de mes, 1 = fin del mes siguiente).
// Ej. corte 11, pago_meses 0: compra 05/10 → 31/10; compra 13/10 → 30/11.
function fechaPagoTarjeta(fecha, corte, pagoMeses) {
  const mes = fecha.slice(0, 7), d = +fecha.slice(8, 10);
  const mesCierre = d <= (+corte || 31) ? mes : sumarMeses(mes, 1);
  return finDeMes(sumarMeses(mesCierre, +pagoMeses || 0));
}
// Medio de pago por defecto de la mercadería cuando no se marcó: Christopher
// (empresa 2) compra con su tarjeta principal; Diseños compra al contado.
const MERC_TARJETA_POR_DEFECTO = { 2: true };
const TIPOS_COMPROBANTE = ['factura', 'boleta', 'recibo_honorarios', 'ticket', 'recibo', 'ninguno'];

module.exports = function registrarGastos({ app, authAdmin, requiereModulo, prodPool, portalPool }) {
  const mGas = requiereModulo('gastos');
  const soloMaestro = (req, res, next) => (req.admin && req.admin.maestro) ? next()
    : res.status(403).json({ error: 'Solo el administrador maestro puede cambiar categorías y cuentas' });
  const usuarioDe = req => (req.admin && req.admin.usuario) || 'admin';

  // ── Tablas (se crean la primera vez) ──────────────────────────────────────
  let _listo = null;
  function prepararTablas() {
    if (_listo) return _listo;
    _listo = (async () => {
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_categorias (
          id SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          nombre VARCHAR(80) NOT NULL,
          en_resultado TINYINT(1) NOT NULL DEFAULT 1,
          fijo_sugerido TINYINT(1) NOT NULL DEFAULT 0,
          activo TINYINT(1) NOT NULL DEFAULT 1,
          orden SMALLINT NOT NULL DEFAULT 0,
          UNIQUE KEY (nombre)
        )`);
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_cuentas (
          id SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          nombre VARCHAR(80) NOT NULL,
          company_id TINYINT UNSIGNED NOT NULL,
          tipo VARCHAR(20) NOT NULL DEFAULT 'efectivo',
          activo TINYINT(1) NOT NULL DEFAULT 1,
          UNIQUE KEY (nombre)
        )`);
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_gastos (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          fecha DATE NOT NULL,
          company_id TINYINT UNSIGNED NOT NULL,
          cuenta_ref VARCHAR(20) NOT NULL,
          cuenta_nombre VARCHAR(120) NOT NULL DEFAULT '',
          cuenta_company_id TINYINT UNSIGNED NULL,
          categoria_id SMALLINT UNSIGNED NOT NULL,
          proveedor VARCHAR(120) NOT NULL DEFAULT '',
          ruc VARCHAR(11) NOT NULL DEFAULT '',
          descripcion VARCHAR(255) NOT NULL DEFAULT '',
          moneda CHAR(3) NOT NULL DEFAULT 'PEN',
          monto DECIMAL(12,2) NOT NULL,
          tipo_cambio DECIMAL(8,4) NULL,
          monto_pen DECIMAL(12,2) NOT NULL,
          comp_tipo VARCHAR(20) NOT NULL DEFAULT 'ninguno',
          comp_numero VARCHAR(30) NOT NULL DEFAULT '',
          fijo TINYINT(1) NOT NULL DEFAULT 0,
          cpe_id INT UNSIGNED NULL,
          creado_por VARCHAR(60) NOT NULL DEFAULT '',
          creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          actualizado_por VARCHAR(60) NULL,
          actualizado_en TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
          borrado_en DATETIME NULL,
          borrado_por VARCHAR(60) NULL,
          INDEX (fecha), INDEX (company_id, fecha), INDEX (categoria_id), INDEX (cuenta_ref)
        )`);
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_fijos (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          nombre VARCHAR(120) NOT NULL,
          company_id TINYINT UNSIGNED NOT NULL,
          categoria_id SMALLINT UNSIGNED NOT NULL,
          proveedor VARCHAR(120) NOT NULL DEFAULT '',
          ruc VARCHAR(11) NOT NULL DEFAULT '',
          moneda CHAR(3) NOT NULL DEFAULT 'PEN',
          monto DECIMAL(12,2) NOT NULL,
          dia TINYINT UNSIGNED NOT NULL DEFAULT 1,
          frecuencia TINYINT UNSIGNED NOT NULL DEFAULT 1,
          cuenta_ref VARCHAR(20) NULL,
          desde_mes CHAR(7) NOT NULL,
          activo TINYINT(1) NOT NULL DEFAULT 1,
          creado_por VARCHAR(60) NOT NULL DEFAULT '',
          creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
      // auto = 1: se cobra solo (débito automático, suscripción): el pago se registra solo
      try { await portalPool.query(`ALTER TABLE gas_fijos ADD COLUMN auto TINYINT(1) NOT NULL DEFAULT 0`); }
      catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      // Tarjetas de crédito = cuentas propias tipo 'tarjeta' con límite, corte y pago
      for (const col of ['limite DECIMAL(12,2) NULL', 'corte_dia TINYINT UNSIGNED NULL', 'pago_meses TINYINT UNSIGNED NULL']) {
        try { await portalPool.query(`ALTER TABLE gas_cuentas ADD COLUMN ${col}`); }
        catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      }
      // Saldos anotados por cuenta y fecha (foto del dinero disponible)
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_saldos (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          fecha DATE NOT NULL,
          cuenta_ref VARCHAR(20) NOT NULL,
          company_id TINYINT UNSIGNED NULL,
          monto DECIMAL(14,2) NOT NULL,
          creado_por VARCHAR(60) NOT NULL DEFAULT '',
          creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY (fecha, cuenta_ref)
        )`);
      // Para tarjetas: monto = deuda total anotada; por_pagar = lo que vence en el
      // próximo pago (estado de cuenta) y fecha_pago = cuándo vence
      // monto_usd / por_pagar_usd: parte en dólares (cuentas en US$ y tarjetas bimoneda).
      // En cuentas en dólares, monto = 0 y el saldo va en monto_usd. Se convierte a soles
      // al leerlo, con el tipo de cambio del día (ultimosSaldos).
      for (const col of ['por_pagar DECIMAL(14,2) NULL', 'fecha_pago DATE NULL', 'monto_usd DECIMAL(14,2) NULL', 'por_pagar_usd DECIMAL(14,2) NULL']) {
        try { await portalPool.query(`ALTER TABLE gas_saldos ADD COLUMN ${col}`); }
        catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      }
      // Tipo de cambio del día (BCRP), moneda de cada cuenta y movimientos entre cuentas
      await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_tc (fecha DATE PRIMARY KEY, valor DECIMAL(8,4) NOT NULL, fuente VARCHAR(20) NOT NULL DEFAULT '')`);
      await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_cuenta_cfg (cuenta_ref VARCHAR(20) PRIMARY KEY, moneda CHAR(3) NOT NULL DEFAULT 'PEN')`);
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_movimientos (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          fecha DATE NOT NULL,
          de_ref VARCHAR(20) NOT NULL,
          a_ref VARCHAR(20) NOT NULL,
          monto DECIMAL(14,2) NOT NULL,
          moneda CHAR(3) NOT NULL DEFAULT 'PEN',
          monto_pen DECIMAL(14,2) NOT NULL,
          prestamo TINYINT(1) NOT NULL DEFAULT 0,
          nota VARCHAR(200) NOT NULL DEFAULT '',
          creado_por VARCHAR(60) NOT NULL DEFAULT '',
          creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          borrado_en DATETIME NULL,
          INDEX (fecha), INDEX (de_ref), INDEX (a_ref)
        )`);
      // Con qué se pagó cada entrada de mercadería del ERP (contado o tarjeta)
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS gas_entrada_pago (
          stock_entry_id INT UNSIGNED PRIMARY KEY,
          metodo VARCHAR(10) NOT NULL DEFAULT 'contado',
          cuenta_ref VARCHAR(20) NULL,
          actualizado_por VARCHAR(60) NOT NULL DEFAULT '',
          actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )`);
      // Fecha de COMPRA de la mercadería (la entrada al ERP se hace al llegar, ~1 mes
      // después). metodo NULL = automático (solo se cambió la fecha).
      try { await portalPool.query(`ALTER TABLE gas_entrada_pago ADD COLUMN fecha_compra DATE NULL`); }
      catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      await portalPool.query(`ALTER TABLE gas_entrada_pago MODIFY metodo VARCHAR(10) NULL`);
      // Columna nueva en gas_gastos (instalaciones anteriores no la tienen)
      try { await portalPool.query(`ALTER TABLE gas_gastos ADD COLUMN fijo_id INT UNSIGNED NULL AFTER fijo, ADD INDEX (fijo_id)`); }
      catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      // Mes al que corresponde el pago de un gasto fijo (el alquiler de setiembre pagado
      // el 2 de octubre es de setiembre). NULL en pagos antiguos: se usa la fecha.
      try { await portalPool.query(`ALTER TABLE gas_gastos ADD COLUMN fijo_mes CHAR(7) NULL AFTER fijo_id`); }
      catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
      const [[{ n }]] = await portalPool.query(`SELECT COUNT(*) AS n FROM gas_categorias`);
      if (!n) {
        await portalPool.query(`INSERT INTO gas_categorias (nombre, en_resultado, fijo_sugerido, orden) VALUES ?`,
          [CATEGORIAS_INICIALES.map((c, i) => [c[0], c[1], c[2], i + 1])]);
      }
      const [[{ c }]] = await portalPool.query(`SELECT COUNT(*) AS c FROM gas_cuentas`);
      if (!c) {
        await portalPool.query(`INSERT INTO gas_cuentas (nombre, company_id, tipo) VALUES ?`,
          [Object.entries(EMPRESAS_BI).map(([id, nom]) => [`Efectivo ${nom.split(' ')[0]}`, +id, 'efectivo'])]);
      }
    })().catch(e => { _listo = null; throw e; });
    return _listo;
  }

  // ── Cuentas: ERP (bancos) + propias (efectivo, tarjetas…) ─────────────────
  // cuenta_ref: 'ba:<id ERP>' o 'gc:<id gas_cuentas>'
  async function listarCuentas(incluirInactivas) {
    await prepararTablas();
    let erp = [];
    try {
      const [rows] = await prodPool.query(`
        SELECT ba.id, ba.account_number, banco.name AS banco, ba.party_id
        FROM bank_accounts ba
        LEFT JOIN catalog_items banco ON banco.id = ba.bank_id
        ORDER BY ba.party_id, banco.name, ba.account_number`);
      erp = rows.map(r => ({
        ref: 'ba:' + r.id, tipo: 'banco', origen: 'erp',
        nombre: `${r.banco || 'Banco'} ${r.account_number || ''}`.trim(),
        company_id: EMPRESAS_BI[r.party_id] ? +r.party_id : null, activo: 1
      }));
    } catch (e) { /* si el ERP no responde, al menos las cuentas propias */ }
    const [propias] = await portalPool.query(
      `SELECT id, nombre, company_id, tipo, activo, limite, corte_dia, pago_meses FROM gas_cuentas ${incluirInactivas ? '' : 'WHERE activo = 1'} ORDER BY company_id, nombre`);
    const [cfg] = await portalPool.query(`SELECT cuenta_ref, moneda FROM gas_cuenta_cfg`);
    const mon = Object.fromEntries(cfg.map(r => [r.cuenta_ref, r.moneda]));
    return [...erp, ...propias.map(r => ({ ref: 'gc:' + r.id, id: r.id, tipo: r.tipo, origen: 'portal',
      nombre: r.nombre, company_id: +r.company_id, activo: +r.activo,
      ...(r.tipo === 'tarjeta' ? { limite: r.limite == null ? null : +r.limite, corte_dia: r.corte_dia == null ? 11 : +r.corte_dia,
        pago_meses: r.pago_meses == null ? 0 : +r.pago_meses } : {}) }))].map(c => ({ ...c, moneda: c.tipo === 'tarjeta' ? 'PEN' : (mon[c.ref] || 'PEN') }));
  }

  app.get('/api/gastos/opciones', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const [cats] = await portalPool.query(`SELECT id, nombre, en_resultado, fijo_sugerido, activo FROM gas_categorias ORDER BY activo DESC, orden, nombre`);
      res.json({
        empresas: Object.entries(EMPRESAS_BI).map(([id, nombre]) => ({ id: +id, nombre })),
        cuentas: await listarCuentas(true),
        categorias: cats,
        tipos_comprobante: TIPOS_COMPROBANTE,
        maestro: !!(req.admin && req.admin.maestro)
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Validación común para crear/editar ────────────────────────────────────
  async function validarGasto(b) {
    const err = m => { const e = new Error(m); e.status = 400; throw e; };
    if (!esFecha(b.fecha)) err('Fecha inválida');
    const company_id = empresaValida(b.company_id); if (!company_id) err('Elige la empresa del gasto');
    const cuentas = await listarCuentas(true);
    const cuenta = cuentas.find(c => c.ref === b.cuenta_ref); if (!cuenta) err('Elige la cuenta de donde salió el dinero');
    const [[cat]] = await portalPool.query(`SELECT id FROM gas_categorias WHERE id = ?`, [parseInt(b.categoria_id, 10) || 0]);
    if (!cat) err('Elige una categoría');
    const moneda = b.moneda === 'USD' ? 'USD' : 'PEN';
    const monto = r2(b.monto); if (!(monto > 0)) err('El monto debe ser mayor a 0');
    let tipo_cambio = null, monto_pen = monto;
    if (moneda === 'USD') {
      tipo_cambio = Math.round((+b.tipo_cambio || 0) * 10000) / 10000;
      if (!(tipo_cambio > 0 && tipo_cambio < 20)) err('Pon el tipo de cambio del día del pago');
      monto_pen = r2(monto * tipo_cambio);
    }
    const ruc = recortar(b.ruc, 11).replace(/\D/g, '');
    if (ruc && ruc.length !== 11 && ruc.length !== 8) err('El RUC debe tener 11 dígitos (o DNI de 8)');
    const comp_tipo = TIPOS_COMPROBANTE.includes(b.comp_tipo) ? b.comp_tipo : 'ninguno';
    let fijo_id = null;
    if (b.fijo_id) {
      const [[f]] = await portalPool.query(`SELECT id FROM gas_fijos WHERE id = ?`, [parseInt(b.fijo_id, 10) || 0]);
      if (!f) err('El gasto fijo no existe');
      fijo_id = f.id;
    }
    const fijo_mes = fijo_id ? (esMes(b.fijo_mes) ? b.fijo_mes : b.fecha.slice(0, 7)) : null;
    return {
      fecha: b.fecha, company_id, cuenta_ref: cuenta.ref, cuenta_nombre: cuenta.nombre,
      cuenta_company_id: cuenta.company_id, categoria_id: cat.id,
      proveedor: recortar(b.proveedor, 120), ruc, descripcion: recortar(b.descripcion, 255),
      moneda, monto, tipo_cambio, monto_pen, comp_tipo,
      comp_numero: comp_tipo === 'ninguno' ? '' : recortar(b.comp_numero, 30).toUpperCase(),
      fijo: fijo_id || b.fijo ? 1 : 0, fijo_id, fijo_mes
    };
  }

  // ── Consulta con filtros (lista + Excel + resumen) ────────────────────────
  function filtros(q) {
    const w = ['g.borrado_en IS NULL'], p = [];
    let desde = q.desde, hasta = q.hasta;
    if (esMes(q.mes)) { desde = q.mes + '-01'; hasta = q.mes + '-' + ultimoDia(q.mes); }
    if (esFecha(desde)) { w.push('g.fecha >= ?'); p.push(desde); }
    if (esFecha(hasta)) { w.push('g.fecha <= ?'); p.push(hasta); }
    const emp = empresaValida(q.empresa); if (emp) { w.push('g.company_id = ?'); p.push(emp); }
    if (q.cuenta) { w.push('g.cuenta_ref = ?'); p.push(String(q.cuenta).slice(0, 20)); }
    if (q.categoria) { w.push('g.categoria_id = ?'); p.push(parseInt(q.categoria, 10) || 0); }
    if (q.fijo === '1') w.push('g.fijo = 1');
    if (q.entre === '1') w.push('g.cuenta_company_id IS NOT NULL AND g.cuenta_company_id <> g.company_id');
    if (q.q) {
      const t = '%' + recortar(q.q, 60) + '%';
      w.push('(g.proveedor LIKE ? OR g.descripcion LIKE ? OR g.ruc LIKE ? OR g.comp_numero LIKE ?)'); p.push(t, t, t, t);
    }
    return { where: w.join(' AND '), params: p, desde: esFecha(desde) ? desde : null, hasta: esFecha(hasta) ? hasta : null, empresa: emp };
  }
  const SELECT_GASTO = `
    SELECT g.id, DATE_FORMAT(g.fecha, '%Y-%m-%d') AS fecha, g.company_id, g.cuenta_ref, g.cuenta_nombre, g.cuenta_company_id,
      g.categoria_id, c.nombre AS categoria, c.en_resultado, g.proveedor, g.ruc, g.descripcion, g.moneda, g.monto,
      g.tipo_cambio, g.monto_pen, g.comp_tipo, g.comp_numero, g.fijo, g.fijo_id, g.fijo_mes, g.cpe_id,
      g.creado_por, g.creado_en, g.actualizado_por, g.actualizado_en
    FROM gas_gastos g LEFT JOIN gas_categorias c ON c.id = g.categoria_id`;

  async function obtenerGastos(q) {
    await prepararTablas();
    const f = filtros(q);
    const [rows] = await portalPool.query(`${SELECT_GASTO} WHERE ${f.where} ORDER BY g.fecha DESC, g.id DESC LIMIT 5000`, f.params);
    return { f, gastos: rows.map(r => ({ ...r, monto: +r.monto, monto_pen: +r.monto_pen, tipo_cambio: r.tipo_cambio == null ? null : +r.tipo_cambio,
      en_resultado: r.en_resultado == null ? 1 : +r.en_resultado, fijo: +r.fijo })) };
  }

  function resumir(gastos) {
    const tot = { total: 0, en_resultado: 0, no_resultado: 0, fijos: 0, n: gastos.length };
    const porEmpresa = {}, porCategoria = {}, porCuenta = {};
    const entre = {}; // "pagadora>beneficiaria" → monto
    gastos.forEach(g => {
      const m = g.monto_pen;
      tot.total += m;
      if (g.en_resultado) tot.en_resultado += m; else tot.no_resultado += m;
      if (g.fijo) tot.fijos += m;
      porEmpresa[g.company_id] = (porEmpresa[g.company_id] || 0) + m;
      const kc = g.categoria_id; const c = porCategoria[kc] = porCategoria[kc] || { categoria_id: kc, categoria: g.categoria || '(sin categoría)', en_resultado: g.en_resultado, total: 0, n: 0, por_empresa: {} };
      c.total += m; c.n++; c.por_empresa[g.company_id] = (c.por_empresa[g.company_id] || 0) + m;
      const cu = porCuenta[g.cuenta_ref] = porCuenta[g.cuenta_ref] || { cuenta_ref: g.cuenta_ref, cuenta: g.cuenta_nombre, company_id: g.cuenta_company_id, total: 0, n: 0 };
      cu.total += m; cu.n++;
      if (g.cuenta_company_id && g.cuenta_company_id !== g.company_id) {
        const k = g.cuenta_company_id + '>' + g.company_id; entre[k] = (entre[k] || 0) + m;
      }
    });
    Object.keys(tot).forEach(k => { if (k !== 'n') tot[k] = r2(tot[k]); });
    return {
      totales: tot,
      por_empresa: Object.entries(porEmpresa).map(([id, total]) => ({ company_id: +id, total: r2(total) })),
      por_categoria: Object.values(porCategoria).map(c => ({ ...c, total: r2(c.total) })).sort((a, b) => b.total - a.total),
      por_cuenta: Object.values(porCuenta).map(c => ({ ...c, total: r2(c.total) })).sort((a, b) => b.total - a.total),
      // Gastos de una empresa pagados con la cuenta de la otra: la beneficiaria le debe a la pagadora
      entre_empresas: Object.entries(entre).map(([k, total]) => { const [paga, de] = k.split('>').map(Number); return { pagadora: paga, beneficiaria: de, total: r2(total) }; })
    };
  }

  app.get('/api/gastos', authAdmin, mGas, async (req, res) => {
    try {
      const { f, gastos } = await obtenerGastos(req.query);
      res.json({ desde: f.desde, hasta: f.hasta, gastos, resumen: resumir(gastos) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Totales por mes y empresa (para la tabla de 12 meses y, luego, "Resultado")
  // ── Compras de mercadería (entradas de stock del ERP, solo lectura) ─────────
  // Las columnas opcionales de stock_entries (proveedor, ref. de importación)
  // se detectan una vez: si no existen, la consulta funciona igual sin ellas.
  let _colsEntradas = null;
  async function colsEntradas() {
    if (_colsEntradas) return _colsEntradas;
    try { const [c] = await prodPool.query(`SHOW COLUMNS FROM stock_entries`); _colsEntradas = new Set(c.map(x => x.Field)); }
    catch (e) { _colsEntradas = new Set(); }
    return _colsEntradas;
  }
  const LOTE_DE_ENTRADA = `LEFT JOIN stock_batches sb ON sb.id = (
      SELECT b.id FROM stock_batches b
      WHERE b.stock_entry_id = se.id AND b.product_variation_id = sm.product_variation_id
      ORDER BY b.id LIMIT 1)`;

  app.get('/api/gastos/mercaderia', authAdmin, mGas, async (req, res) => {
    try {
      const f = filtros(req.query);
      if (!f.desde || !f.hasta) return res.status(400).json({ error: 'Elige el mes o el rango de fechas' });
      const cols = await colsEntradas();
      const colProv = ['supplier_id', 'provider_id', 'party_id'].find(c => cols.has(c));
      const selImp = cols.has('importacion_ref') ? 'se.importacion_ref' : `''`;
      const cfd = await colFechaDoc();
      const selProv = colProv ? `COALESCE(NULLIF(TRIM(pr.business_name),''), TRIM(CONCAT(COALESCE(pr.first_name,''),' ',COALESCE(pr.last_name,''))))` : `''`;
      const joinProv = colProv ? `LEFT JOIN parties pr ON pr.id = se.${colProv}` : '';
      const extraGroup = (cols.has('importacion_ref') ? ', se.importacion_ref' : '') + (colProv ? ', pr.id, pr.business_name, pr.first_name, pr.last_name' : '')
        + ((await colFechaDoc()) ? ', se.' + (await colFechaDoc()) : '');
      const fe = f.empresa ? `AND sb.company_id = ${f.empresa}` : '';
      const p = [REF_ENTRADA, f.desde, f.hasta + ' 23:59:59'];
      const [entradas] = await prodPool.query(`
        SELECT se.id, DATE_FORMAT(MIN(sm.movement_date), '%Y-%m-%d') AS fecha, se.operation_type_code AS codigo,
          COALESCE(se.reference_number, '') AS documento, ${selImp} AS importacion, ${selProv} AS proveedor,
          ${cfd ? `DATE_FORMAT(se.${cfd}, '%Y-%m-%d')` : 'NULL'} AS fecha_doc,
          sb.company_id, COUNT(DISTINCT sm.product_variation_id) AS productos,
          SUM(ABS(sm.quantity)) AS unidades, COALESCE(SUM(ABS(sm.quantity) * sb.cost_price), 0) AS total,
          SUM(CASE WHEN sb.cost_price IS NULL OR sb.cost_price = 0 THEN 1 ELSE 0 END) AS sin_costo
        FROM stock_movements sm
        JOIN stock_entries se ON se.id = sm.reference_id
        ${LOTE_DE_ENTRADA}
        ${joinProv}
        WHERE sm.reference_type = ? AND sm.movement_date BETWEEN ? AND ?
          AND se.operation_type_code IN (?) ${fe}
        GROUP BY se.id, se.operation_type_code, se.reference_number, sb.company_id${extraGroup}
        ORDER BY fecha DESC, se.id DESC`, [...p, CODIGOS_COMPRA]);
      // Otras entradas del período que NO son compra (saldo inicial, devoluciones…)
      const [otras] = await prodPool.query(`
        SELECT COALESCE(se.operation_type_code, '(sin código)') AS codigo, COUNT(DISTINCT se.id) AS n,
          COALESCE(SUM(ABS(sm.quantity) * sb.cost_price), 0) AS total
        FROM stock_movements sm
        JOIN stock_entries se ON se.id = sm.reference_id
        ${LOTE_DE_ENTRADA}
        WHERE sm.reference_type = ? AND sm.movement_date BETWEEN ? AND ?
          AND (se.operation_type_code IS NULL OR se.operation_type_code NOT IN (?)) ${fe}
        GROUP BY codigo ORDER BY total DESC`, [...p, CODIGOS_COMPRA]);
      const cuentas = await listarCuentas(true);
      const met = await metodosEntradas(entradas.map(e => e.id));
      const fc = await fechasCompra(entradas, met);
      const lista = entradas.map(e => {
        const cid = e.company_id == null ? null : +e.company_id;
        const f = fc[e.id];
        const pago = resolverPago(met[e.id], cid, cuentas, f.fecha_compra);
        return { ...e, company_id: cid, productos: +e.productos, unidades: +e.unidades, total: r2(e.total), sin_costo: +e.sin_costo,
          fecha_compra: f.fecha_compra, fecha_compra_origen: f.origen, pago };
      });
      const porEmp = {};
      lista.forEach(e => { const k = e.company_id || 0; porEmp[k] = r2((porEmp[k] || 0) + e.total); });
      res.json({ desde: f.desde, hasta: f.hasta, entradas: lista, total: r2(lista.reduce((a, e) => a + e.total, 0)),
        por_empresa: porEmp, codigos_compra: CODIGOS_COMPRA,
        tarjetas: cuentas.filter(c => c.tipo === 'tarjeta' && c.activo).map(c => ({ ref: c.ref, nombre: c.nombre, company_id: c.company_id })),
        otras: otras.map(o => ({ codigo: o.codigo, n: +o.n, total: r2(o.total) })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Detalle de una entrada: productos, cantidad y costo
  app.get('/api/gastos/mercaderia/:id', authAdmin, mGas, async (req, res) => {
    try {
      const [rows] = await prodPool.query(`
        SELECT pv.sku, p.name AS producto, pv.name AS variacion, SUM(ABS(sm.quantity)) AS cantidad,
          MAX(sb.cost_price) AS costo_unit, COALESCE(SUM(ABS(sm.quantity) * sb.cost_price), 0) AS subtotal
        FROM stock_movements sm
        JOIN stock_entries se ON se.id = sm.reference_id
        JOIN product_variations pv ON pv.id = sm.product_variation_id
        JOIN products p ON p.id = pv.product_id
        ${LOTE_DE_ENTRADA}
        WHERE sm.reference_type = ? AND se.id = ?
        GROUP BY pv.id, pv.sku, p.name, pv.name ORDER BY subtotal DESC`, [REF_ENTRADA, parseInt(req.params.id, 10) || 0]);
      res.json(rows.map(r => ({ ...r, cantidad: +r.cantidad, costo_unit: r.costo_unit == null ? null : +r.costo_unit, subtotal: r2(r.subtotal) })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Medio de pago de la mercadería y tarjetas de crédito ───────────────────
  async function metodosEntradas(ids) {
    await prepararTablas();
    if (!ids.length) return {};
    const [rows] = await portalPool.query(`SELECT stock_entry_id, metodo, cuenta_ref, DATE_FORMAT(fecha_compra, '%Y-%m-%d') AS fecha_compra
      FROM gas_entrada_pago WHERE stock_entry_id IN (?)`, [ids]);
    return Object.fromEntries(rows.map(r => [r.stock_entry_id, r]));
  }

  // ── Fecha de COMPRA de cada entrada ──
  // La mercadería se ingresa al sistema cuando llega (≈ 1 mes después), pero la
  // tarjeta se carga (y el contado se paga) en la fecha de la factura. Orden:
  //   1) la fecha anotada a mano en Compras de mercadería
  //   2) una columna de fecha de documento en stock_entries, si el ERP la tiene
  //   3) la fecha en que se subió la factura a Seguimiento (seg_envios), cruzando
  //      su N° de factura con la referencia de la entrada
  //   4) si nada de eso existe, la fecha de ingreso al sistema
  const COLS_FECHA_DOC = ['document_date', 'invoice_date', 'issue_date', 'purchase_date', 'reference_date', 'emission_date', 'fecha_documento', 'fecha_emision', 'fecha_compra'];
  async function colFechaDoc() { const c = await colsEntradas(); return COLS_FECHA_DOC.find(x => c.has(x)) || null; }
  const tokensDoc = v => String(v || '').toUpperCase().split(/[,;|/\s]+/).map(t => t.replace(/[^A-Z0-9-]/g, '')).filter(t => t.length >= 3);
  async function fechasSeguimiento() {
    try {
      const [rows] = await portalPool.query(`SELECT n_factura, DATE_FORMAT(creado_en, '%Y-%m-%d') AS f FROM seg_envios
        WHERE n_factura <> '' ORDER BY creado_en DESC LIMIT 5000`);
      const m = {};
      rows.forEach(r => tokensDoc(r.n_factura).forEach(t => { if (!m[t] || r.f < m[t]) m[t] = r.f; }));
      return m;
    } catch (e) { return {}; }   // Seguimiento aún sin tablas
  }
  // Módulo Importaciones: cada factura subida queda en imp_importaciones (portal).
  // Se enlaza con la entrada por código (stock_entries.importacion_ref = meta.codigo)
  // o por N° de factura (meta.invoice ↔ reference_number).
  //   fecha  = fecha de la factura leída por la IA (meta.fecha_factura) → exacta
  //   subida = día en que se subió la factura (aproximación)
  const fechaValida = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').slice(0, 10)) ? String(v).slice(0, 10) : null;
  async function fechasImportaciones() {
    try {
      const [rows] = await portalPool.query(`SELECT codigo, rec, DATE_FORMAT(created_at, '%Y-%m-%d') AS creado FROM imp_importaciones LIMIT 5000`);
      const porCodigo = {}, porToken = {};
      const mejor = (a, b) => !a ? b : ((!!b.fecha > !!a.fecha) || (!!b.fecha === !!a.fecha && b.compra > a.compra) ? b : a);
      rows.forEach(r => {
        let rec = r.rec; if (typeof rec === 'string') { try { rec = JSON.parse(rec); } catch (e) { rec = {}; } }
        const meta = (rec && rec.meta) || {};
        const x = { fecha: fechaValida(meta.fecha_factura), subida: fechaValida(rec && rec.savedAt) || fechaValida(r.creado),
          compra: /compra/i.test((rec && rec.tipo) || '') ? 1 : 0 };
        if (!x.fecha && !x.subida) return;
        const cod = String(r.codigo || meta.codigo || '').trim().toUpperCase();
        if (cod) porCodigo[cod] = mejor(porCodigo[cod], x);
        tokensDoc(meta.invoice).forEach(t => { porToken[t] = mejor(porToken[t], x); });
      });
      return { porCodigo, porToken };
    } catch (e) { return { porCodigo: {}, porToken: {} }; }   // módulo Importaciones sin tabla
  }
  function deImportacion(imp, e) {
    const c = String(e.importacion || '').trim().toUpperCase();
    if (c && imp.porCodigo[c]) return imp.porCodigo[c];
    const xs = tokensDoc(e.documento).map(t => imp.porToken[t]).filter(Boolean);
    return xs.find(x => x.fecha) || xs[0] || null;
  }
  // entradas: [{id, fecha (ingreso), documento, importacion, fecha_doc}] → {id: {fecha_compra, origen}}
  // Prioridad: anotada a mano > fecha del documento en el ERP > fecha de la factura en Importaciones
  //            > día en que se subió a Importaciones > Seguimiento > fecha de ingreso
  async function fechasCompra(entradas, met) {
    const faltan = entradas.filter(e => !(met[e.id] && met[e.id].fecha_compra) && !e.fecha_doc);
    const imp = faltan.some(e => e.documento || e.importacion) ? await fechasImportaciones() : { porCodigo: {}, porToken: {} };
    const seg = faltan.some(e => e.documento) ? await fechasSeguimiento() : {};
    const out = {};
    entradas.forEach(e => {
      const m = met[e.id];
      let f = null, origen = 'ingreso';
      if (m && m.fecha_compra) { f = m.fecha_compra; origen = 'manual'; }
      else if (e.fecha_doc) { f = e.fecha_doc; origen = 'documento'; }
      else {
        const x = deImportacion(imp, e);
        const fs = tokensDoc(e.documento).map(t => seg[t]).filter(Boolean).sort();
        if (x && x.fecha) { f = x.fecha; origen = 'importacion'; }
        else if (x && x.subida && (!fs.length || x.subida <= fs[0])) { f = x.subida; origen = 'importacion_subida'; }
        else if (fs.length) { f = fs[0]; origen = 'seguimiento'; }
      }
      // Una compra no puede ser posterior a su ingreso
      if (!f || f > e.fecha) { f = e.fecha; origen = 'ingreso'; }
      out[e.id] = { fecha_compra: f, origen };
    });
    return out;
  }
  const tarjetasDe = (cuentas, cid) => cuentas.filter(c => c.tipo === 'tarjeta' && c.activo && (!cid || c.company_id === cid));
  const tarjetaPrincipal = (cuentas, cid) => tarjetasDe(cuentas, cid).sort((a, b) => (b.limite || 0) - (a.limite || 0))[0] || null;
  // Devuelve {metodo, cuenta_ref, tarjeta, fecha_pago, por_defecto}
  function resolverPago(marcado, cid, cuentas, fecha) {
    let metodo, ref, porDefecto = false;
    if (marcado && marcado.metodo) { metodo = marcado.metodo; ref = marcado.cuenta_ref; }
    else {
      porDefecto = true;
      const t = MERC_TARJETA_POR_DEFECTO[cid] ? tarjetaPrincipal(cuentas, cid) : null;
      metodo = t ? 'tarjeta' : 'contado'; ref = t ? t.ref : null;
    }
    const t = metodo === 'tarjeta' ? cuentas.find(c => c.ref === ref && c.tipo === 'tarjeta') : null;
    if (metodo === 'tarjeta' && !t) metodo = 'contado';
    return { metodo, cuenta_ref: t ? t.ref : null, tarjeta: t ? t.nombre : null, por_defecto: porDefecto,
      fecha_pago: t ? fechaPagoTarjeta(fecha, t.corte_dia, t.pago_meses) : fecha };
  }

  // Medio de pago y/o fecha de compra de una entrada.
  //   metodo: 'auto' (vuelve al automático) | 'contado' | 'tarjeta' (con cuenta_ref)
  //   fecha_compra: 'AAAA-MM-DD' o '' para volver a la fecha automática
  app.post('/api/gastos/mercaderia/:id/pago', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const id = parseInt(req.params.id, 10) || 0;
      const b = req.body || {};
      const [[act]] = await portalPool.query(`SELECT metodo, cuenta_ref, DATE_FORMAT(fecha_compra, '%Y-%m-%d') AS fecha_compra FROM gas_entrada_pago WHERE stock_entry_id = ?`, [id]);
      let metodo = act ? act.metodo : null, cuenta_ref = act ? act.cuenta_ref : null, fecha_compra = act ? act.fecha_compra : null;
      if ('metodo' in b) {
        if (b.metodo === 'auto') { metodo = null; cuenta_ref = null; }
        else if (b.metodo === 'tarjeta') {
          const t = (await listarCuentas(true)).find(c => c.ref === b.cuenta_ref && c.tipo === 'tarjeta');
          if (!t) return res.status(400).json({ error: 'Elige la tarjeta' });
          metodo = 'tarjeta'; cuenta_ref = t.ref;
        } else { metodo = 'contado'; cuenta_ref = null; }
      }
      if ('fecha_compra' in b) {
        if (b.fecha_compra === '' || b.fecha_compra == null) fecha_compra = null;
        else if (!esFecha(b.fecha_compra) || b.fecha_compra > hoyLima()) return res.status(400).json({ error: 'Fecha de compra inválida' });
        else fecha_compra = b.fecha_compra;
      }
      if (!metodo && !fecha_compra) await portalPool.query(`DELETE FROM gas_entrada_pago WHERE stock_entry_id = ?`, [id]);
      else await portalPool.query(`INSERT INTO gas_entrada_pago (stock_entry_id, metodo, cuenta_ref, fecha_compra, actualizado_por) VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE metodo = VALUES(metodo), cuenta_ref = VALUES(cuenta_ref), fecha_compra = VALUES(fecha_compra), actualizado_por = VALUES(actualizado_por)`,
        [id, metodo, cuenta_ref, fecha_compra, usuarioDe(req)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Entradas de mercadería (todas las empresas) con su medio y fecha de pago
  // fecha = fecha de COMPRA (la que cuenta para la tarjeta y la caja); fecha_ingreso = cuando entró al sistema.
  // La ventana se amplía 2 meses hacia adelante por fecha de ingreso, porque una compra
  // del período puede haberse ingresado después.
  async function mercaderiaConPago({ desde, hasta }) {
    const cfd = await colFechaDoc();
    const imp = (await colsEntradas()).has('importacion_ref');
    const hastaIngreso = finDeMes(sumarMeses(hasta.slice(0, 7), 2));
    const [rows] = await prodPool.query(`
      SELECT se.id, DATE_FORMAT(MIN(sm.movement_date), '%Y-%m-%d') AS fecha, sb.company_id,
        COALESCE(se.reference_number, '') AS documento, ${cfd ? `DATE_FORMAT(se.${cfd}, '%Y-%m-%d')` : 'NULL'} AS fecha_doc,
        ${imp ? 'se.importacion_ref' : `''`} AS importacion,
        COALESCE(SUM(ABS(sm.quantity) * sb.cost_price), 0) AS total
      FROM stock_movements sm
      JOIN stock_entries se ON se.id = sm.reference_id
      ${LOTE_DE_ENTRADA}
      WHERE sm.reference_type = ? AND sm.movement_date BETWEEN ? AND ? AND se.operation_type_code IN (?)
      GROUP BY se.id, sb.company_id, se.reference_number${cfd ? ', se.' + cfd : ''}${imp ? ', se.importacion_ref' : ''}`, [REF_ENTRADA, desde, hastaIngreso + ' 23:59:59', CODIGOS_COMPRA]);
    const cuentas = await listarCuentas(true);
    const met = await metodosEntradas([...new Set(rows.map(r => r.id))]);
    const fc = await fechasCompra(rows, met);
    return rows.map(r => { const cid = r.company_id == null ? null : +r.company_id; const f = fc[r.id];
      return { id: r.id, fecha: f.fecha_compra, fecha_ingreso: r.fecha, fecha_origen: f.origen, company_id: cid, total: r2(r.total),
        ...resolverPago(met[r.id], cid, cuentas, f.fecha_compra) }; })
      .filter(m => m.fecha <= hasta);
  }
  // Gastos pagados con tarjeta (cuenta propia tipo tarjeta) con su fecha de pago real
  async function gastosConTarjeta({ desde, hasta }) {
    const tarjetas = (await listarCuentas(true)).filter(c => c.tipo === 'tarjeta');
    if (!tarjetas.length) return [];
    const [rows] = await portalPool.query(`
      SELECT id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, company_id, cuenta_ref, cuenta_company_id, monto_pen
      FROM gas_gastos WHERE borrado_en IS NULL AND fecha BETWEEN ? AND ? AND cuenta_ref IN (?)`,
      [desde, hasta, tarjetas.map(t => t.ref)]);
    return rows.map(r => { const t = tarjetas.find(x => x.ref === r.cuenta_ref);
      return { ...r, monto_pen: +r.monto_pen, fecha_pago: fechaPagoTarjeta(r.fecha, t.corte_dia, t.pago_meses), tarjeta: t.nombre }; });
  }

  // ── Saldos de las cuentas (foto del dinero disponible en una fecha) ─────────
  app.get('/api/gastos/saldos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const cuentas = await listarCuentas(false);
      const [ult] = await portalPool.query(`
        SELECT s.cuenta_ref, DATE_FORMAT(s.fecha, '%Y-%m-%d') AS fecha, s.monto, s.por_pagar, DATE_FORMAT(s.fecha_pago, '%Y-%m-%d') AS fecha_pago,
          s.monto_usd, s.por_pagar_usd FROM gas_saldos s
        JOIN (SELECT cuenta_ref, MAX(fecha) AS f FROM gas_saldos GROUP BY cuenta_ref) m ON m.cuenta_ref = s.cuenta_ref AND m.f = s.fecha`);
      const [hist] = await portalPool.query(`
        SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, company_id, SUM(monto) AS total, COUNT(*) AS cuentas
        FROM gas_saldos WHERE fecha_pago IS NULL AND por_pagar IS NULL GROUP BY fecha, company_id ORDER BY fecha DESC LIMIT 40`);
      const u = Object.fromEntries(ult.map(r => [r.cuenta_ref, { fecha: r.fecha, monto: +r.monto,
        por_pagar: r.por_pagar == null ? null : +r.por_pagar, fecha_pago: r.fecha_pago,
        monto_usd: r.monto_usd == null ? null : +r.monto_usd, por_pagar_usd: r.por_pagar_usd == null ? null : +r.por_pagar_usd }]));
      res.json({ cuentas: cuentas.map(c => ({ ...c, ultimo: u[c.ref] || null })), tipo_cambio: await tipoCambio().catch(() => null),
        historial: hist.map(h => ({ ...h, total: r2(h.total) })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/gastos/saldos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const { fecha, saldos } = req.body || {};
      if (!esFecha(fecha)) return res.status(400).json({ error: 'Fecha inválida' });
      if (fecha > hoyLima()) return res.status(400).json({ error: 'La fecha no puede ser futura' });
      const cuentas = await listarCuentas(true);
      let n = 0;
      for (const x of Array.isArray(saldos) ? saldos : []) {
        const c = cuentas.find(k => k.ref === x.cuenta_ref);
        const vacio = v => v === '' || v == null || !isFinite(+v);
        if (!c || (vacio(x.monto) && (c.tipo !== 'tarjeta' || vacio(x.monto_usd)))) continue;
        let porPagar = null, fechaPago = null, montoUsd = null, porPagarUsd = null;
        if (c.tipo !== 'tarjeta' && c.moneda === 'USD') { montoUsd = r2(+x.monto); x.monto = 0; }   // cuenta en dólares
        if (c.tipo === 'tarjeta') {
          // Tarjeta bimoneda: parte en dólares aparte (se convierte al leerla)
          if (!vacio(x.monto_usd)) {
            montoUsd = r2(Math.abs(+x.monto_usd));
            porPagarUsd = vacio(x.por_pagar_usd) ? montoUsd : r2(Math.abs(+x.por_pagar_usd));
            if (porPagarUsd > montoUsd) return res.status(400).json({ error: `${c.nombre}: el próximo pago en dólares no puede ser mayor que la deuda en dólares` });
          }
          if (vacio(x.monto)) x.monto = 0;
          // Deuda de la tarjeta: cuánto vence en el próximo pago y cuándo
          const deuda = r2(Math.abs(+x.monto));
          porPagar = x.por_pagar === '' || x.por_pagar == null ? deuda : r2(Math.abs(+x.por_pagar));
          if (porPagar > deuda) return res.status(400).json({ error: `${c.nombre}: el próximo pago no puede ser mayor que la deuda total` });
          fechaPago = esFecha(x.fecha_pago) ? x.fecha_pago : finDeMes(fecha.slice(0, 7));
          if (fechaPago < fecha) return res.status(400).json({ error: `${c.nombre}: la fecha del próximo pago no puede ser anterior a la fecha del saldo` });
          x.monto = deuda;
        }
        await portalPool.query(`INSERT INTO gas_saldos (fecha, cuenta_ref, company_id, monto, por_pagar, fecha_pago, monto_usd, por_pagar_usd, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE monto = VALUES(monto), por_pagar = VALUES(por_pagar), fecha_pago = VALUES(fecha_pago),
            monto_usd = VALUES(monto_usd), por_pagar_usd = VALUES(por_pagar_usd), company_id = VALUES(company_id), creado_por = VALUES(creado_por)`,
          [fecha, c.ref, c.company_id, r2(x.monto), porPagar, fechaPago, montoUsd, porPagarUsd, usuarioDe(req)]);
        n++;
      }
      if (!n) return res.status(400).json({ error: 'Pon el saldo de al menos una cuenta' });
      res.json({ ok: true, guardados: n });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Cargos de tarjeta de una empresa (mercadería + gastos con tarjeta).
  // Si se anotó la deuda de una tarjeta, esa deuda reemplaza a todo lo cargado
  // hasta esa fecha: vence "por_pagar" en "fecha_pago" y el resto en el pago
  // siguiente; solo se suman los cargos posteriores a la fecha del saldo.
  function cargosDeTarjetas(cid, cuentas, ult, merc, gasT) {
    const tarjetas = tarjetasDe(cuentas, cid);
    const tRefs = new Set(tarjetas.map(t => t.ref));
    const deudaTarjeta = {};
    ult.filter(u => tRefs.has(u.cuenta_ref)).forEach(u => { deudaTarjeta[u.cuenta_ref] = u; });
    const despuesDeDeuda = c => !deudaTarjeta[c.ref] || c.fecha > deudaTarjeta[c.ref].fecha;
    const cargos = [
      ...merc.filter(m => m.metodo === 'tarjeta' && tRefs.has(m.cuenta_ref)).map(m => ({ fecha: m.fecha, fecha_pago: m.fecha_pago, monto: m.total, ref: m.cuenta_ref, tipo: 'mercadería' })),
      ...gasT.filter(g => tRefs.has(g.cuenta_ref)).map(g => ({ fecha: g.fecha, fecha_pago: g.fecha_pago, monto: g.monto_pen, ref: g.cuenta_ref, tipo: 'gasto' }))
    ].filter(despuesDeDeuda);
    Object.values(deudaTarjeta).forEach(u => {
      const deuda = +u.monto, prox = u.por_pagar == null ? deuda : +u.por_pagar;
      const fp = u.fecha_pago || finDeMes(u.fecha.slice(0, 7));
      if (prox > 0) cargos.push({ fecha: u.fecha, fecha_pago: fp, monto: r2(prox), ref: u.cuenta_ref, tipo: 'deuda anotada' });
      if (deuda - prox > 0) cargos.push({ fecha: u.fecha, fecha_pago: finDeMes(sumarMeses(fp.slice(0, 7), 1)), monto: r2(deuda - prox), ref: u.cuenta_ref, tipo: 'deuda anotada' });
    });
    return { tarjetas, tRefs, deudaTarjeta, cargos };
  }
  // ── Tipo de cambio del día, guardado en gas_tc. Fuentes, en orden:
  //   1) BCRP (venta interbancaria, serie PD04640PD)  2) SUNAT (apis.net.pe)
  //   3) open.er-api.com (mercado). Si ninguna responde: el último guardado y, si no
  //   hay, el último usado en un gasto. Un fallo se recuerda 1 hora para no hacer
  //   esperar cada carga de la página.
  let _tc = null, _tcAt = 0, _tcErr = [];
  const FUENTES_TC = [
    { nombre: 'BCRP', leer: async hoy => {
      const ini = new Date(Date.parse(hoy + 'T00:00:00Z') - 15 * 864e5).toISOString().slice(0, 10);
      const r = await fetch(`https://estadisticas.bcrp.gob.pe/estadisticas/series/api/PD04640PD/json/${ini}/${hoy}`,
        { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0 (portal Kuranko)', Accept: 'application/json' } });
      const j = JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
      const v = (j.periods || []).map(p => parseFloat((p.values || [])[0])).filter(x => isFinite(x));
      return v.length ? v[v.length - 1] : null; } },
    { nombre: 'SUNAT', leer: async () => {
      const r = await fetch('https://api.apis.net.pe/v1/tipo-cambio-sunat', { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
      const j = await r.json(); return parseFloat(j.venta); } },
    { nombre: 'mercado', leer: async () => {
      const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(6000) });
      const j = await r.json(); return j && j.rates ? parseFloat(j.rates.PEN) : null; } }
  ];
  async function tipoCambio() {
    const hoy = hoyLima();
    if (_tc && (_tc.fecha === hoy || Date.now() - _tcAt < 3600e3)) return _tc;
    await prepararTablas();
    const [[g]] = await portalPool.query(`SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, valor, fuente FROM gas_tc ORDER BY fecha DESC LIMIT 1`);
    if (g && g.fecha === hoy) { _tc = { valor: +g.valor, fecha: g.fecha, fuente: g.fuente }; _tcAt = Date.now(); return _tc; }
    _tcErr = [];
    for (const f of FUENTES_TC) {
      try {
        const v = await f.leer(hoy);
        if (isFinite(v) && v > 2 && v < 10) {
          await portalPool.query(`INSERT INTO gas_tc (fecha, valor, fuente) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor), fuente = VALUES(fuente)`, [hoy, v, f.nombre]);
          _tc = { valor: +v.toFixed(4), fecha: hoy, fuente: f.nombre }; _tcAt = Date.now(); return _tc;
        }
        _tcErr.push(f.nombre + ': respuesta sin valor');
      } catch (e) { _tcErr.push(f.nombre + ': ' + (e.name === 'TimeoutError' ? 'no respondió' : e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : ''))); }
    }
    if (g) _tc = { valor: +g.valor, fecha: g.fecha, fuente: g.fuente + ' (último disponible)' };
    else {
      const [[x]] = await portalPool.query(`SELECT tipo_cambio, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha FROM gas_gastos WHERE borrado_en IS NULL AND moneda = 'USD' AND tipo_cambio > 0 ORDER BY fecha DESC, id DESC LIMIT 1`);
      _tc = x ? { valor: +x.tipo_cambio, fecha: x.fecha, fuente: 'último gasto en dólares' } : null;
    }
    if (_tc) _tc.errores = _tcErr;
    _tcAt = Date.now();
    return _tc;
  }
  const tcNumero = async () => { const t = await tipoCambio().catch(() => null); return t ? t.valor : null; };
  app.get('/api/gastos/tipo-cambio', authAdmin, mGas, async (req, res) => {
    try { res.json(await tipoCambio() || { valor: null }); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  async function ultimosSaldos(hoy) {
    const [ult] = await portalPool.query(`
      SELECT s.cuenta_ref, DATE_FORMAT(s.fecha, '%Y-%m-%d') AS fecha, s.monto, s.por_pagar, DATE_FORMAT(s.fecha_pago, '%Y-%m-%d') AS fecha_pago,
        s.monto_usd, s.por_pagar_usd FROM gas_saldos s
      JOIN (SELECT cuenta_ref, MAX(fecha) AS f FROM gas_saldos WHERE fecha <= ? GROUP BY cuenta_ref) m ON m.cuenta_ref = s.cuenta_ref AND m.f = s.fecha`, [hoy]);
    // La parte en dólares se pasa a soles con el tipo de cambio del día
    if (!ult.some(u => u.monto_usd != null)) return ult;
    const tc = await tcNumero() || 0;
    return ult.map(u => {
      if (u.monto_usd == null) return u;
      const usd = +u.monto_usd, pen = +u.monto;
      const ppPen = u.por_pagar == null ? pen : +u.por_pagar, ppUsd = u.por_pagar_usd == null ? usd : +u.por_pagar_usd;
      return { ...u, monto: r2(pen + usd * tc), por_pagar: u.por_pagar == null && u.por_pagar_usd == null ? null : r2(ppPen + ppUsd * tc), tc };
    });
  }

  // ── El mes en curso, día a día (para Rendimiento) ────────────────────────────
  // Ingresos (cobros) acumulados vs egresos acumulados en CAJA, y la proyección al
  // cierre del mes:
  //   ingreso proyectado = cobrado hasta hoy + promedio diario de los últimos 90
  //                        días × días que faltan
  //   egresos proyectados = salido hasta hoy + gastos fijos pendientes (en su día
  //                        de vencimiento) + pagos de tarjeta que vencen este mes
  //                        + promedio diario de gastos variables × días que faltan
  //   te queda para comprar = ingreso proyectado − egresos proyectados
  // Egresos = gastos pagados (no los cargados a tarjeta) + mercadería al contado +
  // pagos de tarjeta (mercadería, gastos y deuda anotada) en su fecha de pago.
  async function mesEnCurso({ empresa }) {
    await prepararTablas();
    const hoy = hoyLima(), mes = hoy.slice(0, 7), fin = finDeMes(mes), ini = mes + '-01';
    const emps = empresaValida(empresa) ? [empresaValida(empresa)] : Object.keys(EMPRESAS_BI).map(Number);
    const enEmp = cid => emps.includes(+cid);
    const cuentas = await listarCuentas(true);
    const ult = await ultimosSaldos(hoy);
    const desdeCargos = sumarMeses(mes, -3) + '-01';
    const minFoto = ult.reduce((a, r) => r.fecha < a ? r.fecha : a, desdeCargos);
    const [merc, gasT] = await Promise.all([mercaderiaConPago({ desde: minFoto, hasta: fin }), gastosConTarjeta({ desde: minFoto, hasta: fin })]);
    const tcUsd = await tcNumero();
    const fijosMes = await fijosDelMes({ mes, emp: null });
    const listaEmp = emps.join(',');

    // Cobros por día del mes y promedio diario de los últimos 90 días
    const [cobDia] = await prodPool.query(`
      SELECT DATE_FORMAT(sp.paid_at, '%Y-%m-%d') AS dia, COALESCE(SUM(sp.amount), 0) AS t
      FROM sale_payments sp LEFT JOIN sales s ON s.id = sp.sale_id LEFT JOIN bank_accounts ba ON ba.id = sp.bank_account_id
      WHERE ${COBRO_VALIDO} AND sp.paid_at >= ? AND sp.paid_at < DATE_ADD(?, INTERVAL 1 DAY)
        AND COALESCE(ba.party_id, s.company_id) IN (${listaEmp})
      GROUP BY dia`, [ini, hoy]);
    const [[prom]] = await prodPool.query(`
      SELECT COALESCE(SUM(sp.amount), 0) AS t FROM sale_payments sp
      LEFT JOIN sales s ON s.id = sp.sale_id LEFT JOIN bank_accounts ba ON ba.id = sp.bank_account_id
      WHERE ${COBRO_VALIDO} AND sp.paid_at >= DATE_SUB(?, INTERVAL 90 DAY) AND sp.paid_at < ?
        AND COALESCE(ba.party_id, s.company_id) IN (${listaEmp})`, [ini, ini]);
    const [[mesPas]] = await prodPool.query(`
      SELECT COALESCE(SUM(sp.amount), 0) AS t FROM sale_payments sp
      LEFT JOIN sales s ON s.id = sp.sale_id LEFT JOIN bank_accounts ba ON ba.id = sp.bank_account_id
      WHERE ${COBRO_VALIDO} AND sp.paid_at >= ? AND sp.paid_at < ?
        AND COALESCE(ba.party_id, s.company_id) IN (${listaEmp})`, [sumarMeses(mes, -1) + '-01', ini]);
    // Promedio diario: últimos 90 días antes de este mes (más estable que el ritmo de pocos días)
    const promDia = +prom.t / 90;
    // Gastos variables (no fijos, sin tarjeta) por día en los mismos 90 días: también
    // salen de caja aunque no estén programados (fletes, comisiones, publicidad…)
    const tarjetasRefs = cuentas.filter(c => c.tipo === 'tarjeta').map(c => c.ref);
    const [[gv]] = await portalPool.query(`
      SELECT COALESCE(SUM(monto_pen), 0) AS t FROM gas_gastos
      WHERE borrado_en IS NULL AND fijo_id IS NULL AND fijo = 0 AND company_id IN (${listaEmp})
        AND fecha >= DATE_SUB(?, INTERVAL 90 DAY) AND fecha < ?
        ${tarjetasRefs.length ? 'AND cuenta_ref NOT IN (?)' : ''}`, tarjetasRefs.length ? [ini, ini, tarjetasRefs] : [ini, ini]);
    const promGastoDia = +gv.t / 90;

    // Egresos del mes por día
    const tarjetaRefs = new Set(cuentas.filter(c => c.tipo === 'tarjeta').map(c => c.ref));
    const [gas] = await portalPool.query(`
      SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS dia, cuenta_ref, SUM(monto_pen) AS t FROM gas_gastos
      WHERE borrado_en IS NULL AND fecha BETWEEN ? AND ? AND COALESCE(cuenta_company_id, company_id) IN (${listaEmp})
      GROUP BY dia, cuenta_ref`, [ini, fin]);   // por la empresa cuya cuenta pagó (es caja)
    const egr = {};   // dia → {gastos, mercaderia, tarjeta}
    const add = (dia, k, v) => { const e = egr[dia] = egr[dia] || { gastos: 0, mercaderia: 0, tarjeta: 0 }; e[k] += v; };
    gas.filter(g => !tarjetaRefs.has(g.cuenta_ref) && g.dia <= hoy).forEach(g => add(g.dia, 'gastos', +g.t));
    merc.filter(m => enEmp(m.company_id) && m.metodo === 'contado' && m.fecha >= ini && m.fecha <= hoy).forEach(m => add(m.fecha, 'mercaderia', m.total));
    const pendientes = [];   // egresos que faltan este mes
    for (const cid of emps) {
      const { cargos } = cargosDeTarjetas(cid, cuentas, ult, merc, gasT);
      cargos.filter(c => c.fecha_pago >= ini && c.fecha_pago <= fin).forEach(c => {
        if (c.fecha_pago <= hoy) add(c.fecha_pago, 'tarjeta', c.monto);
        else pendientes.push({ dia: c.fecha_pago, concepto: 'Pago de tarjeta', monto: c.monto });
      });
    }
    fijosMes.fijos.filter(f => enEmp(f.company_id) && f.activo && !f.pagado && !tarjetaRefs.has(f.cuenta_ref)).forEach(f => {
      const monto = f.moneda === 'USD' ? (tcUsd ? f.monto * tcUsd : 0) : f.monto;
      pendientes.push({ dia: f.vence < hoy ? hoy : f.vence, concepto: f.nombre, monto, vencido: f.vence < hoy });
    });

    // Series acumuladas por día
    const dias = [];
    for (let d = 1; d <= ultimoDia(mes); d++) dias.push(`${mes}-${String(d).padStart(2, '0')}`);
    const cobMap = Object.fromEntries(cobDia.map(r => [r.dia, +r.t]));
    let accI = 0, accE = 0, accIp = null, accEp = null;
    const serie = dias.map(dia => {
      const real = dia <= hoy;
      if (real) {
        accI += cobMap[dia] || 0;
        const e = egr[dia]; accE += e ? e.gastos + e.mercaderia + e.tarjeta : 0;
      }
      if (dia >= hoy) {
        if (accIp == null) { accIp = accI; accEp = accE; }
        else { accIp += promDia; accEp += promGastoDia; }
        accEp += pendientes.filter(p => p.dia === dia).reduce((a, p) => a + p.monto, 0);
      }
      return { dia, ingresos: real ? r2(accI) : null, egresos: real ? r2(accE) : null,
        ingresos_proy: dia >= hoy ? r2(accIp) : null, egresos_proy: dia >= hoy ? r2(accEp) : null };
    });
    const ultimo = serie[serie.length - 1];
    const totEgr = Object.values(egr).reduce((a, e) => ({ gastos: a.gastos + e.gastos, mercaderia: a.mercaderia + e.mercaderia, tarjeta: a.tarjeta + e.tarjeta }), { gastos: 0, mercaderia: 0, tarjeta: 0 });
    return {
      hoy, mes, fin, dias_mes: dias.length, dia_hoy: +hoy.slice(8, 10), prom_dia: r2(promDia), prom_gasto_dia: r2(promGastoDia), mes_pasado: r2(mesPas.t),
      ingresos_hoy: r2(accI), egresos_hoy: r2(accE),
      egresos_detalle: { gastos: r2(totEgr.gastos), mercaderia: r2(totEgr.mercaderia), tarjeta: r2(totEgr.tarjeta) },
      ingresos_cierre: ultimo.ingresos_proy, egresos_cierre: ultimo.egresos_proy,
      queda_para_comprar: r2(ultimo.ingresos_proy - ultimo.egresos_proy),
      pendientes: pendientes.sort((a, b) => a.dia.localeCompare(b.dia)).map(p => ({ ...p, monto: r2(p.monto) })),
      serie
    };
  }

  // ── ¿Cuánto puedo comprar hoy? ──────────────────────────────────────────────
  // Por empresa:
  //   Saldo estimado hoy = saldos anotados (última foto de cada cuenta)
  //       + cobros que entraron a esas cuentas desde la foto (ERP)
  //       − gastos pagados desde esas cuentas desde la foto
  //       − mercadería al contado desde la foto (de la empresa)
  //       − pagos de tarjeta que vencieron desde la foto
  //   Comprometido hasta fin de mes = gastos fijos pendientes + tarjeta que vence este fin de mes
  //   Puedes comprar hoy (contado) = saldo estimado − comprometido
  //   Escenario "si cobras lo pendiente" = + ventas por cobrar (últimos 120 días)
  //   Tarjeta: línea disponible, pagos próximos y cuánto podrías cargar hoy para
  //   poder pagarlo en su fecha (saldo proyectado a esa fecha).
  // "¿Cuánto puedo comprar hoy?" por empresa. Función aparte para que Rendimiento
  // (tablero de KPIs) use los mismos números (gastosMensuales.capacidad).
  async function capacidadDatos(empresaQ) {
      await prepararTablas();
      await registrarAutomaticos().catch(() => {});
      const hoy = hoyLima(), mes = hoy.slice(0, 7), fin = finDeMes(mes);
      const emps = empresaValida(empresaQ) ? [empresaValida(empresaQ)] : Object.keys(EMPRESAS_BI).map(Number);
      const cuentas = await listarCuentas(true);
      const ult = await ultimosSaldos(hoy);
      // Ventana amplia para cargos de tarjeta todavía no pagados (hasta 3 meses atrás)
      const desdeCargos = sumarMeses(mes, -3) + '-01';
      const minFoto = ult.reduce((a, r) => r.fecha < a ? r.fecha : a, desdeCargos);
      const [merc, gasT] = await Promise.all([mercaderiaConPago({ desde: minFoto, hasta: finDeMes(sumarMeses(mes, 1)) }),
        gastosConTarjeta({ desde: minFoto, hasta: finDeMes(sumarMeses(mes, 1)) })]);
      const tcUsd = await tcNumero();
      const [fijosMes, fijosSig] = await Promise.all([fijosDelMes({ mes, emp: null }), fijosDelMes({ mes: sumarMeses(mes, 1), emp: null })]);
      const enSoles = f => f.moneda === 'USD' ? (tcUsd ? f.monto * tcUsd : 0) : f.monto;
      // Costo MENSUAL de los gastos fijos activos (un anual cuenta 1/12), para los indicadores
      const [fijosAct] = await portalPool.query(`SELECT company_id, moneda, monto, frecuencia FROM gas_fijos WHERE activo = 1`);
      const fijoMensual = cid => r2(fijosAct.filter(f => +f.company_id === cid).reduce((a, f) => a + enSoles({ moneda: f.moneda, monto: +f.monto }) / (+f.frecuencia || 1), 0));

      const prestamos = await prestamosEntreEmpresas(cuentas);
      const tcInfo = await tipoCambio().catch(() => null);
      const out = [];
      for (const cid of emps) {
        const ctas = cuentas.filter(c => c.company_id === cid && c.tipo !== 'tarjeta');
        const fotos = ctas.map(c => ({ c, f: ult.find(u => u.cuenta_ref === c.ref) })).filter(x => x.f);
        const { tarjetas, tRefs, deudaTarjeta, cargos } = cargosDeTarjetas(cid, cuentas, ult, merc, gasT);
        const fijosPend = fijosMes.fijos.filter(f => f.company_id === cid && f.activo && !f.pagado && !tRefs.has(f.cuenta_ref));
        const fijosPendTot = r2(fijosPend.reduce((a, f) => a + enSoles(f), 0));
        const fijosSigTot = r2(fijosSig.fijos.filter(f => f.company_id === cid && f.activo && !tRefs.has(f.cuenta_ref)).reduce((a, f) => a + enSoles(f), 0));
        const tarjetaEsteMes = r2(cargos.filter(c => c.fecha_pago >= hoy && c.fecha_pago <= fin).reduce((a, c) => a + c.monto, 0));

        // Ventas por cobrar (últimos 120 días) e ingreso promedio diario (últimos 90)
        const [[pc]] = await prodPool.query(`
          SELECT COALESCE(SUM(GREATEST(s.total - COALESCE(p.pagado, 0), 0)), 0) AS por_cobrar
          FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) AS pagado FROM sale_payments WHERE voided_at IS NULL GROUP BY sale_id) p ON p.sale_id = s.id
          WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.company_id = ? AND s.created_at >= DATE_SUB(?, INTERVAL 120 DAY)`, [cid, hoy]);
        const [[ip]] = await prodPool.query(`
          SELECT COALESCE(SUM(sp.amount), 0) AS cobrado FROM sale_payments sp
          LEFT JOIN sales s ON s.id = sp.sale_id LEFT JOIN bank_accounts ba ON ba.id = sp.bank_account_id
          WHERE ${COBRO_VALIDO} AND COALESCE(ba.party_id, s.company_id) = ? AND sp.paid_at >= DATE_SUB(?, INTERVAL 90 DAY) AND sp.paid_at < ?`, [cid, hoy, hoy]);
        const porCobrar = r2(pc.por_cobrar), ingresoDia = r2(+ip.cobrado / 90);

        const r = { company_id: cid, empresa: EMPRESAS_BI[cid], hoy, fin_mes: fin, necesita_saldo: !fotos.length,
          cuentas_sin_saldo: ctas.filter(c => !fotos.find(x => x.c.ref === c.ref)).map(c => c.nombre),
          comprometido: { fijos: fijosPend.map(f => ({ nombre: f.nombre, vence: f.vence, monto: r2(enSoles(f)), usd: f.moneda === 'USD' })),
            fijos_total: fijosPendTot, tarjeta: tarjetaEsteMes, total: r2(fijosPendTot + tarjetaEsteMes) },
          por_cobrar: porCobrar, ingreso_dia: ingresoDia, fijos_usd_sin_tc: !tcUsd && fijosMes.fijos.some(f => f.moneda === 'USD'),
          // Para el calendario de pagos: los fijos del mes siguiente
          fijos_mensual: fijoMensual(cid),
          fijos_siguiente: fijosSig.fijos.filter(f => f.company_id === cid && f.activo && !f.pagado && !tRefs.has(f.cuenta_ref))
            .map(f => ({ nombre: f.nombre, vence: f.vence, monto: r2(enSoles(f)), usd: f.moneda === 'USD' })) };

        r.prestamo_neto = prestamos[cid] || 0;   // + le deben a esta empresa; − esta empresa debe
        // Flujo del mes (lo mismo que "Este mes" de Rendimiento): entra vs sale
        try { const mc = await mesEnCurso({ empresa: cid });
          r.mes_caja = { ingresos: mc.ingresos_hoy, egresos: mc.egresos_hoy, ingresos_cierre: mc.ingresos_cierre, egresos_cierre: mc.egresos_cierre };
        } catch (e) { r.mes_caja = null; }
        if (fotos.length) {
          // Movimientos desde la foto de CADA cuenta
          let base = 0, cobros = 0, gastos = 0, traspasos = 0, efectivoContado = false;
          for (const { c, f } of fotos) {
            base += +f.monto;
            if (c.origen === 'erp') {
              const [[x]] = await prodPool.query(`SELECT COALESCE(SUM(sp.amount), 0) AS t FROM sale_payments sp
                LEFT JOIN sales s ON s.id = sp.sale_id
                WHERE ${COBRO_VALIDO} AND sp.bank_account_id = ? AND sp.paid_at >= DATE_ADD(?, INTERVAL 1 DAY) AND sp.paid_at < DATE_ADD(?, INTERVAL 1 DAY)`,
                [c.ref.slice(3), f.fecha, hoy]);
              cobros += +x.t;
            } else if (c.tipo === 'efectivo' && !efectivoContado) {
              // Cobros sin cuenta bancaria (efectivo) de la empresa: entran a su caja de efectivo
              const [[x]] = await prodPool.query(`SELECT COALESCE(SUM(sp.amount), 0) AS t FROM sale_payments sp
                JOIN sales s ON s.id = sp.sale_id
                WHERE ${COBRO_VALIDO} AND sp.bank_account_id IS NULL AND s.company_id = ?
                  AND sp.paid_at >= DATE_ADD(?, INTERVAL 1 DAY) AND sp.paid_at < DATE_ADD(?, INTERVAL 1 DAY)`,
                [cid, f.fecha, hoy]);
              cobros += +x.t; efectivoContado = true;
            }
            const [[g]] = await portalPool.query(`SELECT COALESCE(SUM(monto_pen), 0) AS t FROM gas_gastos
              WHERE borrado_en IS NULL AND cuenta_ref = ? AND fecha > ? AND fecha <= ?`, [c.ref, f.fecha, hoy]);
            gastos += +g.t;
            // Dinero movido desde o hacia esta cuenta (traspasos y préstamos)
            const [[mv]] = await portalPool.query(`SELECT COALESCE(SUM(CASE WHEN a_ref = ? THEN monto_pen ELSE 0 END), 0) AS entra,
              COALESCE(SUM(CASE WHEN de_ref = ? THEN monto_pen ELSE 0 END), 0) AS sale FROM gas_movimientos
              WHERE borrado_en IS NULL AND (a_ref = ? OR de_ref = ?) AND fecha > ? AND fecha <= ?`, [c.ref, c.ref, c.ref, c.ref, f.fecha, hoy]);
            traspasos += +mv.entra - +mv.sale;
          }
          // Mercadería al contado y pagos de tarjeta desde la foto más antigua de la empresa
          const desdeFoto = fotos.reduce((a, x) => x.f.fecha < a ? x.f.fecha : a, '9999');
          const mercContado = merc.filter(m => m.company_id === cid && m.metodo === 'contado' && m.fecha > desdeFoto && m.fecha <= hoy).reduce((a, m) => a + m.total, 0);
          const pagosTarjeta = cargos.filter(c => c.fecha_pago > desdeFoto && c.fecha_pago < hoy).reduce((a, c) => a + c.monto, 0);
          const estimado = base + cobros - gastos - mercContado - pagosTarjeta + traspasos;
          r.saldo = { fecha_foto: desdeFoto, base: r2(base), cobros: r2(cobros), gastos: r2(gastos), merc_contado: r2(mercContado), traspasos: r2(traspasos),
            pagos_tarjeta: r2(pagosTarjeta), estimado: r2(estimado),
            cuentas: fotos.map(({ c, f }) => ({ nombre: c.nombre, fecha: f.fecha, monto: +f.monto })) };
          r.puede_hoy = r2(estimado - r.comprometido.total);
          r.puede_con_cobros = r2(r.puede_hoy + porCobrar);
        }

        // Tarjetas: línea usada (cargos aún no pagados), próximos pagos y cuánto cargar hoy
        r.tarjetas = tarjetas.map(t => {
          const cs = cargos.filter(c => c.ref === t.ref);
          const usado = r2(cs.filter(c => c.fecha <= hoy && c.fecha_pago >= hoy).reduce((a, c) => a + c.monto, 0));
          const pagos = {};
          cs.filter(c => c.fecha_pago >= hoy).forEach(c => { pagos[c.fecha_pago] = r2((pagos[c.fecha_pago] || 0) + c.monto); });
          const pagoHoy = fechaPagoTarjeta(hoy, t.corte_dia, t.pago_meses);
          const du = deudaTarjeta[t.ref];
          const x = { ref: t.ref, nombre: t.nombre, limite: t.limite, corte_dia: t.corte_dia, pago_meses: t.pago_meses,
            deuda_anotada: du ? { fecha: du.fecha, monto: +du.monto, por_pagar: du.por_pagar == null ? +du.monto : +du.por_pagar, fecha_pago: du.fecha_pago } : null,
            usado, disponible: t.limite == null ? null : r2(t.limite - usado),
            proximos_pagos: Object.entries(pagos).sort().map(([fecha, monto]) => ({ fecha, monto })),
            compra_hoy_se_paga: pagoHoy };
          // Saldo proyectado a la fecha en que se pagaría una compra de hoy
          if (r.saldo) {
            const mesPago = pagoHoy.slice(0, 7);
            const fijosHasta = mesPago > mes ? fijosSigTot * Math.max(0, difMeses(mes, mesPago)) : 0;
            const tarjetaHasta = cargos.filter(c => c.fecha_pago >= hoy && c.fecha_pago <= pagoHoy).reduce((a, c) => a + c.monto, 0);
            const proy = r.saldo.estimado - fijosPendTot - fijosHasta - tarjetaHasta;
            const dias = Math.max(0, Math.round((new Date(pagoHoy) - new Date(hoy)) / 864e5));
            // "Con ventas" = lo que entra al ritmo de cobro de los últimos 90 días. No se
            // suma además lo por cobrar: ese ritmo ya incluye cobrar ventas a crédito.
            x.proyeccion = { fecha: pagoHoy, sin_ventas: r2(proy), con_ventas: r2(proy + ingresoDia * dias), dias,
              fijos_hasta: r2(fijosHasta), tarjeta_hasta: r2(tarjetaHasta) };
            const tope = v => r2(Math.max(0, x.disponible == null ? v : Math.min(v, x.disponible)));
            x.puedes_cargar = { sin_ventas: tope(proy), con_ventas: tope(x.proyeccion.con_ventas) };
          }
          return x;
        });
        out.push(r);
      }
      return { hoy, empresas: out, tipo_cambio: tcInfo };
  }
  app.get('/api/gastos/capacidad', authAdmin, mGas, async (req, res) => {
    try { res.json(await capacidadDatos(req.query.empresa)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/gastos/mensual', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const hasta = esMes(req.query.hasta) ? req.query.hasta : new Date().toISOString().slice(0, 7);
      const [a, m] = hasta.split('-').map(Number);
      const ini = new Date(Date.UTC(a, m - 12, 1)).toISOString().slice(0, 10);
      const fin = hasta + '-' + ultimoDia(hasta);
      const emp = empresaValida(req.query.empresa);
      const [rows] = await portalPool.query(`
        SELECT DATE_FORMAT(g.fecha, '%Y-%m') AS mes, g.company_id, COALESCE(c.en_resultado, 1) AS en_resultado,
          g.categoria_id, COALESCE(c.nombre, '(sin categoría)') AS categoria,
          SUM(g.monto_pen) AS total, SUM(CASE WHEN g.fijo = 1 THEN g.monto_pen ELSE 0 END) AS fijos
        FROM gas_gastos g LEFT JOIN gas_categorias c ON c.id = g.categoria_id
        WHERE g.borrado_en IS NULL AND g.fecha BETWEEN ? AND ? ${emp ? 'AND g.company_id = ' + emp : ''}
        GROUP BY mes, g.company_id, COALESCE(c.en_resultado, 1), g.categoria_id, c.nombre ORDER BY mes`, [ini, fin]);
      res.json({ desde: ini.slice(0, 7), hasta, filas: rows.map(r => ({ ...r, total: r2(r.total), fijos: r2(r.fijos), en_resultado: +r.en_resultado })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/gastos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const b = req.body || {};
      const g = await validarGasto(b);
      // "Repetir cada mes": crea el gasto fijo a partir de este pago y los enlaza
      if (b.crear_fijo && !g.fijo_id) {
        const [rf] = await portalPool.query(`INSERT INTO gas_fijos SET ?`, [{
          nombre: g.descripcion || g.proveedor || 'Gasto fijo', company_id: g.company_id, categoria_id: g.categoria_id,
          proveedor: g.proveedor, ruc: g.ruc, moneda: g.moneda, monto: g.monto, dia: +g.fecha.slice(8, 10),
          frecuencia: FRECUENCIAS.includes(+b.frecuencia) ? +b.frecuencia : 1,
          cuenta_ref: g.cuenta_ref, desde_mes: g.fecha.slice(0, 7), creado_por: usuarioDe(req) }]);
        g.fijo_id = rf.insertId; g.fijo = 1; g.fijo_mes = g.fecha.slice(0, 7);
      }
      const [r] = await portalPool.query(`INSERT INTO gas_gastos SET ?`, [{ ...g, creado_por: usuarioDe(req) }]);
      res.json({ ok: true, id: r.insertId, fijo_id: g.fijo_id });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  app.put('/api/gastos/:id', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const id = parseInt(req.params.id, 10) || 0;
      const g = await validarGasto(req.body || {});
      const [r] = await portalPool.query(`UPDATE gas_gastos SET ?, actualizado_por = ? WHERE id = ? AND borrado_en IS NULL`, [g, usuarioDe(req), id]);
      if (!r.affectedRows) return res.status(404).json({ error: 'El gasto no existe o fue eliminado' });
      res.json({ ok: true });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // Borrado lógico: queda quién y cuándo lo eliminó
  app.delete('/api/gastos/:id', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const [r] = await portalPool.query(`UPDATE gas_gastos SET borrado_en = NOW(), borrado_por = ? WHERE id = ? AND borrado_en IS NULL`,
        [usuarioDe(req), parseInt(req.params.id, 10) || 0]);
      if (!r.affectedRows) return res.status(404).json({ error: 'El gasto no existe o ya fue eliminado' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Gastos fijos ──────────────────────────────────────────────────────────
  // Lista de gastos fijos con su estado en el mes: pendiente o pagado (con la
  // cuenta, fecha y monto reales del pago).
  async function fijosDelMes({ mes, emp, todos }) {
      await prepararTablas();
      const [fijos] = await portalPool.query(`
        SELECT f.*, c.nombre AS categoria FROM gas_fijos f LEFT JOIN gas_categorias c ON c.id = f.categoria_id
        WHERE ${todos ? '1=1' : 'f.activo = 1 AND f.desde_mes <= ?'} ${emp ? 'AND f.company_id = ' + emp : ''}
        ORDER BY f.activo DESC, f.dia, f.nombre`, todos ? [] : [mes]);
      // Los no mensuales (anual, semestral…) se pueden pagar hasta 2 meses antes
      // de su mes: el pago adelantado también los marca como pagados.
      // Un pago cuenta para el mes al que CORRESPONDE (fijo_mes), no para el mes en
      // que se pagó; los pagos antiguos sin fijo_mes se ubican por su fecha.
      const [pagos] = await portalPool.query(`
        SELECT id, fijo_id, fijo_mes, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, monto_pen, cuenta_nombre, cuenta_company_id, company_id
        FROM gas_gastos WHERE borrado_en IS NULL AND fijo_id IS NOT NULL
          AND ((fijo_mes IS NOT NULL AND fijo_mes BETWEEN ? AND ?) OR (fijo_mes IS NULL AND fecha BETWEEN ? AND ?))`,
        [sumarMeses(mes, -2), mes, sumarMeses(mes, -2) + '-01', mes + '-' + ultimoDia(mes)]);
      const dmax = ultimoDia(mes);
      const lista = fijos.filter(f => todos || tocaEnMes(f, mes)).map(f => {
        const frec = +f.frecuencia || 1;
        const desdeVentana = frec === 1 ? mes : sumarMeses(mes, -Math.min(2, frec - 1));
        const ps = pagos.filter(p => p.fijo_id === f.id && (p.fijo_mes || p.fecha.slice(0, 7)) >= desdeVentana).map(p => ({ ...p, monto_pen: +p.monto_pen }));
        return { id: f.id, nombre: f.nombre, company_id: f.company_id, categoria_id: f.categoria_id, categoria: f.categoria,
          proveedor: f.proveedor, ruc: f.ruc, moneda: f.moneda, monto: +f.monto, dia: f.dia, frecuencia: frec, cuenta_ref: f.cuenta_ref,
          proximo: todos ? (() => { let m = f.desde_mes; while (difMeses(m, mes) > 0) m = sumarMeses(m, frec); return m; })() : mes,
          desde_mes: f.desde_mes, activo: +f.activo, auto: +f.auto || 0,
          vence: `${mes}-${String(Math.min(f.dia, dmax)).padStart(2, '0')}`,
          pagos: ps, pagado: ps.length > 0, pagado_monto: r2(ps.reduce((a, p) => a + p.monto_pen, 0)) };
      });
      const activos = lista.filter(f => f.activo);
      return { mes, fijos: lista, resumen: {
        n: activos.length, pagados: activos.filter(f => f.pagado).length,
        pagado: r2(activos.reduce((a, f) => a + f.pagado_monto, 0)),
        // Pendiente estimado en soles (los fijos en dólares se cuentan aparte)
        pendiente: r2(activos.filter(f => !f.pagado && f.moneda === 'PEN').reduce((a, f) => a + f.monto, 0)),
        pendiente_usd: r2(activos.filter(f => !f.pagado && f.moneda === 'USD').reduce((a, f) => a + f.monto, 0))
      } };
  }
  // ── Registrar pagos de gastos fijos sin tener que acordarse ──
  // Crea el gasto con el monto estimado, la cuenta habitual y la fecha de vencimiento
  // (descripción "registrado automáticamente"). Se puede editar o borrar como cualquier gasto.
  async function pagarFijoAuto(f, mes, usuario, cuentas, tc) {
    const c = cuentas.find(x => x.ref === f.cuenta_ref); if (!c) return false;
    const [[ya]] = await portalPool.query(`SELECT id FROM gas_gastos WHERE borrado_en IS NULL AND fijo_id = ? AND (fijo_mes = ? OR (fijo_mes IS NULL AND DATE_FORMAT(fecha, '%Y-%m') = ?)) LIMIT 1`, [f.id, mes, mes]);
    if (ya) return false;
    const usd = f.moneda === 'USD'; if (usd && !tc) return false;
    await portalPool.query(`INSERT INTO gas_gastos SET ?`, [{ fecha: f.vence, company_id: f.company_id, cuenta_ref: c.ref, cuenta_nombre: c.nombre,
      cuenta_company_id: c.company_id, categoria_id: f.categoria_id, proveedor: recortar(f.proveedor, 120), ruc: f.ruc || '',
      descripcion: recortar(f.nombre + ' · registrado automáticamente', 255), moneda: f.moneda, monto: f.monto,
      tipo_cambio: usd ? tc : null, monto_pen: usd ? r2(f.monto * tc) : f.monto, comp_tipo: 'ninguno', comp_numero: '',
      fijo: 1, fijo_id: f.id, fijo_mes: mes, creado_por: usuario }]);
    return true;
  }
  // Los de débito automático (auto = 1) se registran solos al llegar su fecha (este mes y el anterior)
  let _autoAt = 0;
  async function registrarAutomaticos() {
    if (Date.now() - _autoAt < 30 * 60e3) return; _autoAt = Date.now();
    const hoy = hoyLima(), cuentas = await listarCuentas(true), tc = await tcNumero();
    for (const mes of [sumarMeses(hoy.slice(0, 7), -1), hoy.slice(0, 7)]) {
      const { fijos } = await fijosDelMes({ mes, emp: null });
      for (const f of fijos.filter(f => f.activo && f.auto && !f.pagado && f.cuenta_ref && f.vence <= hoy && mes >= f.desde_mes))
        await pagarFijoAuto(f, mes, 'automático', cuentas, tc).catch(() => {});
    }
  }
  // Botón "Marcar vencidos como pagados": todos los vencidos del mes con su monto estimado
  app.post('/api/gastos/fijos/pagar-vencidos', authAdmin, mGas, async (req, res) => {
    try {
      const mes = esMes((req.body || {}).mes) ? req.body.mes : hoyLima().slice(0, 7), hoy = hoyLima();
      const emp = empresaValida((req.body || {}).empresa);
      const { fijos } = await fijosDelMes({ mes, emp });
      const venc = fijos.filter(f => f.activo && !f.pagado && f.vence <= hoy);
      const cuentas = await listarCuentas(true), tc = await tcNumero();
      const pagados = [], sin_cuenta = [];
      for (const f of venc) {
        if (!f.cuenta_ref) { sin_cuenta.push(f.nombre); continue; }
        if (await pagarFijoAuto(f, mes, usuarioDe(req), cuentas, tc)) pagados.push(f.nombre); else sin_cuenta.push(f.nombre);
      }
      res.json({ ok: true, pagados, sin_cuenta });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/gastos/fijos', authAdmin, mGas, async (req, res) => {
    try {
      await registrarAutomaticos().catch(() => {});
      const mes = esMes(req.query.mes) ? req.query.mes : hoyLima().slice(0, 7);
      res.json(await fijosDelMes({ mes, emp: empresaValida(req.query.empresa), todos: req.query.todos === '1' }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Crear o editar un gasto fijo (cualquiera con el permiso 'gastos')
  app.post('/api/gastos/fijos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const b = req.body || {};
      const nombre = recortar(b.nombre, 120); if (!nombre) return res.status(400).json({ error: 'Pon un nombre (ej. Alquiler tienda)' });
      const company_id = empresaValida(b.company_id); if (!company_id) return res.status(400).json({ error: 'Elige la empresa' });
      const [[cat]] = await portalPool.query(`SELECT id FROM gas_categorias WHERE id = ?`, [parseInt(b.categoria_id, 10) || 0]);
      if (!cat) return res.status(400).json({ error: 'Elige una categoría' });
      const monto = r2(b.monto); if (!(monto > 0)) return res.status(400).json({ error: 'Pon el monto estimado' });
      const dia = Math.min(31, Math.max(1, parseInt(b.dia, 10) || 1));
      const frecuencia = FRECUENCIAS.includes(+b.frecuencia) ? +b.frecuencia : 1;
      let cuenta_ref = null;
      if (b.cuenta_ref) {
        const c = (await listarCuentas(true)).find(x => x.ref === b.cuenta_ref);
        if (!c) return res.status(400).json({ error: 'La cuenta no existe' });
        cuenta_ref = c.ref;
      }
      const vals = { nombre, company_id, categoria_id: cat.id, proveedor: recortar(b.proveedor, 120),
        ruc: recortar(b.ruc, 11).replace(/\D/g, ''), moneda: b.moneda === 'USD' ? 'USD' : 'PEN', monto, dia, frecuencia, cuenta_ref,
        desde_mes: esMes(b.desde_mes) ? b.desde_mes : new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 7),
        activo: b.activo === 0 || b.activo === false ? 0 : 1, auto: b.auto ? 1 : 0 };
      if (vals.auto && !cuenta_ref) return res.status(400).json({ error: 'Para que se registre solo, elige la cuenta o tarjeta de la que se cobra' });
      if (b.id) {
        const [r] = await portalPool.query(`UPDATE gas_fijos SET ? WHERE id = ?`, [vals, parseInt(b.id, 10) || 0]);
        if (!r.affectedRows) return res.status(404).json({ error: 'El gasto fijo no existe' });
        res.json({ ok: true, id: +b.id });
      } else {
        const [r] = await portalPool.query(`INSERT INTO gas_fijos SET ?`, [{ ...vals, creado_por: usuarioDe(req) }]);
        res.json({ ok: true, id: r.insertId });
      }
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Categorías y cuentas propias (solo maestro) ───────────────────────────
  app.post('/api/gastos/categorias', authAdmin, mGas, soloMaestro, async (req, res) => {
    try {
      await prepararTablas();
      const b = req.body || {};
      const nombre = recortar(b.nombre, 80); if (!nombre) return res.status(400).json({ error: 'Pon un nombre' });
      const vals = { nombre, en_resultado: b.en_resultado ? 1 : 0, fijo_sugerido: b.fijo_sugerido ? 1 : 0, activo: b.activo === 0 || b.activo === false ? 0 : 1 };
      if (b.id) await portalPool.query(`UPDATE gas_categorias SET ? WHERE id = ?`, [vals, parseInt(b.id, 10) || 0]);
      else {
        const [[{ o }]] = await portalPool.query(`SELECT COALESCE(MAX(orden),0)+1 AS o FROM gas_categorias`);
        await portalPool.query(`INSERT INTO gas_categorias SET ?`, [{ ...vals, orden: o }]);
      }
      res.json({ ok: true });
    } catch (e) { res.status(e.code === 'ER_DUP_ENTRY' ? 400 : 500).json({ error: e.code === 'ER_DUP_ENTRY' ? 'Ya existe una categoría con ese nombre' : e.message }); }
  });

  app.post('/api/gastos/cuentas', authAdmin, mGas, soloMaestro, async (req, res) => {
    try {
      await prepararTablas();
      const b = req.body || {};
      const nombre = recortar(b.nombre, 80); if (!nombre) return res.status(400).json({ error: 'Pon un nombre' });
      const company_id = empresaValida(b.company_id); if (!company_id) return res.status(400).json({ error: 'Elige la empresa dueña de la cuenta' });
      const tipo = ['efectivo', 'tarjeta', 'banco', 'otro'].includes(b.tipo) ? b.tipo : 'otro';
      const vals = { nombre, company_id, tipo, activo: b.activo === 0 || b.activo === false ? 0 : 1 };
      if (tipo === 'tarjeta') {
        vals.limite = b.limite === '' || b.limite == null ? null : r2(b.limite);
        vals.corte_dia = Math.min(31, Math.max(1, parseInt(b.corte_dia, 10) || 11));
        vals.pago_meses = +b.pago_meses === 1 ? 1 : 0;
      }
      if (b.id) await portalPool.query(`UPDATE gas_cuentas SET ? WHERE id = ?`, [vals, parseInt(b.id, 10) || 0]);
      else await portalPool.query(`INSERT INTO gas_cuentas SET ?`, [vals]);
      res.json({ ok: true });
    } catch (e) { res.status(e.code === 'ER_DUP_ENTRY' ? 400 : 500).json({ error: e.code === 'ER_DUP_ENTRY' ? 'Ya existe una cuenta con ese nombre' : e.message }); }
  });

  // ── Excel ─────────────────────────────────────────────────────────────────
  app.get('/api/gastos-excel', authAdmin, mGas, async (req, res) => {
    try {
      const { f, gastos } = await obtenerGastos(req.query);
      const emp = id => EMPRESAS_BI[id] || (id ? 'Empresa ' + id : '');
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Gastos');
      const cab = [['Desde', f.desde || ''], ['Hasta', f.hasta || ''], ['Empresa', f.empresa ? emp(f.empresa) : 'Todas']];
      const n = cabeceraExcel(ws, 'Compras y gastos', cab, 16);
      const cols = [['Fecha', 11], ['Empresa', 24], ['Cuenta de salida', 26], ['Dueña de la cuenta', 24], ['Categoría', 30],
        ['Proveedor', 28], ['RUC', 13], ['Descripción', 36], ['Moneda', 8], ['Monto', 12], ['T. cambio', 9], ['Monto S/', 13],
        ['Comprobante', 14], ['N° comprobante', 16], ['Fijo', 6], ['En resultado', 11], ['Registrado por', 16]];
      cols.forEach((c, i) => ws.getColumn(i + 1).width = c[1]);
      const hr = ws.addRow(cols.map(c => c[0]));
      hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      hr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF000726' } };
      ws.views = [{ state: 'frozen', ySplit: n + 1 }];
      ws.autoFilter = { from: { row: n + 1, column: 1 }, to: { row: n + 1, column: cols.length } };
      gastos.slice().reverse().forEach(g => {
        const row = ws.addRow([new Date(g.fecha + 'T00:00:00Z'), emp(g.company_id), g.cuenta_nombre, emp(g.cuenta_company_id), g.categoria,
          g.proveedor, g.ruc, g.descripcion, g.moneda, g.monto, g.tipo_cambio || '', g.monto_pen,
          g.comp_tipo === 'ninguno' ? '' : g.comp_tipo, g.comp_numero, g.fijo ? 'Sí' : '', g.en_resultado ? 'Sí' : 'No', g.creado_por]);
        if (g.cuenta_company_id && g.cuenta_company_id !== g.company_id) row.getCell(4).font = { color: { argb: 'FFB45309' }, bold: true };
      });
      ws.getColumn(1).numFmt = 'dd/mm/yyyy';
      [10, 12].forEach(c => ws.getColumn(c).numFmt = '#,##0.00');
      const tr = ws.addRow(['', '', '', '', '', '', '', 'TOTAL', '', '', '', { formula: `SUM(L${n + 2}:L${n + 1 + gastos.length})`, result: r2(gastos.reduce((a, g) => a + g.monto_pen, 0)) }]);
      tr.font = { bold: true };
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${nombreTrazable('gastos')}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (e) { res.status(500).json({ error: 'Error al generar el Excel: ' + e.message }); }
  });

  // Para Rendimiento: gastos por mes, empresa y categoría, y lo pagado entre empresas
  async function gastosMensuales({ desde, hasta, empresa }) {
    await prepararTablas();
    const emp = empresaValida(empresa);
    const p = [desde, hasta];
    const fe = emp ? 'AND g.company_id = ' + emp : '';
    // Resultado: cada gasto en el mes al que CORRESPONDE (un fijo pagado tarde va a su
    // mes, fijo_mes); la caja (por_cuenta, más abajo) sigue yendo por la fecha de pago.
    const MES_RES = `COALESCE(g.fijo_mes, DATE_FORMAT(g.fecha, '%Y-%m'))`;
    const [porCat] = await portalPool.query(`
      SELECT ${MES_RES} AS mes, g.company_id, g.categoria_id, c.nombre AS categoria,
        COALESCE(c.en_resultado, 1) AS en_resultado,
        SUM(g.monto_pen) AS total, SUM(CASE WHEN g.fijo = 1 THEN g.monto_pen ELSE 0 END) AS fijos,
        SUM(CASE WHEN g.fijo_id IS NOT NULL THEN g.monto_pen ELSE 0 END) AS fijos_plantilla,
        SUM(CASE WHEN g.comp_tipo = 'factura' THEN g.monto_pen ELSE 0 END) AS total_factura
      FROM gas_gastos g LEFT JOIN gas_categorias c ON c.id = g.categoria_id
      WHERE g.borrado_en IS NULL AND ${MES_RES} BETWEEN ? AND ? ${fe}
      GROUP BY mes, g.company_id, g.categoria_id, c.nombre, COALESCE(c.en_resultado, 1)`, [desde.slice(0, 7), hasta.slice(0, 7)]);
    const [entre] = await portalPool.query(`
      SELECT DATE_FORMAT(g.fecha, '%Y-%m') AS mes, g.cuenta_company_id AS pagadora, g.company_id AS beneficiaria, SUM(g.monto_pen) AS total
      FROM gas_gastos g
      WHERE g.borrado_en IS NULL AND g.fecha BETWEEN ? AND ? AND g.cuenta_company_id IS NOT NULL
        AND g.cuenta_company_id <> g.company_id ${fe}
      GROUP BY mes, g.cuenta_company_id, g.company_id`, p);
    const [[primero]] = await portalPool.query(`SELECT DATE_FORMAT(MIN(fecha), '%Y-%m') AS mes FROM gas_gastos WHERE borrado_en IS NULL`);
    // Primer mes con gastos de CADA empresa: una empresa que aún no anota gastos no
    // debe salir con utilidad = margen completo
    const [primeros] = await portalPool.query(`SELECT company_id, DATE_FORMAT(MIN(fecha), '%Y-%m') AS mes
      FROM gas_gastos WHERE borrado_en IS NULL GROUP BY company_id`);
    // Caja: lo que salió de cada empresa (la dueña de la cuenta que pagó)
    const [porCuenta] = await portalPool.query(`
      SELECT DATE_FORMAT(g.fecha, '%Y-%m') AS mes, COALESCE(g.cuenta_company_id, g.company_id) AS company_id, SUM(g.monto_pen) AS total
      FROM gas_gastos g WHERE g.borrado_en IS NULL AND g.fecha BETWEEN ? AND ?
        ${emp ? 'AND COALESCE(g.cuenta_company_id, g.company_id) = ' + emp : ''}
      GROUP BY mes, COALESCE(g.cuenta_company_id, g.company_id)`, p);
    // Gastos fijos activos llevados a su costo MENSUAL (un anual de S/ 1,200 =
    // S/ 100 al mes), para el punto de equilibrio. Los de dólares se convierten
    // con el último tipo de cambio usado en un gasto.
    const [fijos] = await portalPool.query(`
      SELECT f.company_id, f.moneda, f.monto, f.frecuencia FROM gas_fijos f
      LEFT JOIN gas_categorias c ON c.id = f.categoria_id
      WHERE f.activo = 1 AND COALESCE(c.en_resultado, 1) = 1 ${fe.replace('g.company_id', 'f.company_id')}`);
    const tcUsd = await tcNumero();
    const fijosMes = {};
    let sinTc = false;
    fijos.forEach(f => {
      let m = +f.monto / (+f.frecuencia || 1);
      if (f.moneda === 'USD') { if (!tcUsd) { sinTc = true; return; } m *= tcUsd; }
      fijosMes[f.company_id] = (fijosMes[f.company_id] || 0) + m;
    });
    return {
      por_categoria: porCat.map(r => ({ ...r, total: r2(r.total), fijos: r2(r.fijos), fijos_plantilla: r2(r.fijos_plantilla),
        total_factura: r2(r.total_factura), en_resultado: +r.en_resultado })),
      primer_mes_empresa: Object.fromEntries(primeros.map(r => [r.company_id, r.mes])),
      por_cuenta: porCuenta.map(r => ({ mes: r.mes, company_id: +r.company_id, total: r2(r.total) })),
      entre: entre.map(r => ({ ...r, total: r2(r.total) })),
      primer_mes: primero && primero.mes,
      fijos_mensuales: Object.fromEntries(Object.entries(fijosMes).map(([k, v]) => [k, r2(v)])),
      fijos_definidos: fijos.length, fijos_usd_sin_tc: sinTc,
      caja: await cajaMensual({ desde, hasta, emp })
    };
  }

  // Ajustes de CAJA por mes y empresa para el flujo de Rendimiento:
  //   merc_caja      mercadería en el mes en que sale el dinero (contado = fecha de
  //                  compra; tarjeta = fecha de pago de la tarjeta)
  //   gastos_tarjeta gastos cargados a tarjeta en el mes (se restan: aún no sale dinero)
  //   (por la empresa dueña de la cuenta o tarjeta que pagó, no la del gasto)
  //   pagos_tarjeta  esos gastos en el mes en que se paga la tarjeta
  async function cajaMensual({ desde, hasta, emp }) {
    const desdeAmplio = sumarMeses(desde.slice(0, 7), -3) + '-01';
    let merc = [], gasT = [];
    try { [merc, gasT] = await Promise.all([mercaderiaConPago({ desde: desdeAmplio, hasta }), gastosConTarjeta({ desde: desdeAmplio, hasta })]); }
    catch (e) { return null; }   // si el ERP no responde, Rendimiento usa la fecha de compra
    const acc = {};
    const fila = (mes, cid) => { const k = mes + '|' + cid; return acc[k] = acc[k] || { mes, company_id: cid, merc_caja: 0, gastos_tarjeta: 0, pagos_tarjeta: 0 }; };
    const dentro = f => f >= desde && f <= hasta;
    merc.forEach(m => { if ((!emp || m.company_id === emp) && dentro(m.fecha_pago)) fila(m.fecha_pago.slice(0, 7), m.company_id || 0).merc_caja += m.total; });
    gasT.forEach(g => {
      const cid = g.cuenta_company_id || g.company_id;   // la empresa dueña de la tarjeta
      if (emp && cid !== emp) return;
      if (dentro(g.fecha)) fila(g.fecha.slice(0, 7), cid).gastos_tarjeta += g.monto_pen;
      if (dentro(g.fecha_pago)) fila(g.fecha_pago.slice(0, 7), cid).pagos_tarjeta += g.monto_pen;
    });
    return Object.values(acc).map(x => ({ ...x, merc_caja: r2(x.merc_caja), gastos_tarjeta: r2(x.gastos_tarjeta), pagos_tarjeta: r2(x.pagos_tarjeta) }));
  }

  // Rendimiento recibe solo gastosMensuales desde index.js; se le cuelga mesEnCurso
  // para no tener que tocar index.js (archivo compartido por todos los módulos).
  // Moneda de una cuenta (bancos y efectivo; las tarjetas son bimoneda)
  app.post('/api/gastos/cuentas/moneda', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const { cuenta_ref, moneda } = req.body || {};
      const c = (await listarCuentas(true)).find(k => k.ref === cuenta_ref);
      if (!c || c.tipo === 'tarjeta') return res.status(400).json({ error: 'Cuenta inválida' });
      if (!['PEN', 'USD'].includes(moneda)) return res.status(400).json({ error: 'Moneda inválida' });
      await portalPool.query(`INSERT INTO gas_cuenta_cfg (cuenta_ref, moneda) VALUES (?, ?) ON DUPLICATE KEY UPDATE moneda = VALUES(moneda)`, [cuenta_ref, moneda]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Mover dinero: traspasos entre cuentas y préstamos entre empresas ──────
  // Un movimiento resta de una cuenta y suma a otra (en soles al tipo de cambio del día
  // si es en dólares). Si las cuentas son de empresas distintas y se marca "préstamo",
  // cuenta para el saldo de préstamos: lo que una empresa le debe a la otra.
  async function prestamosEntreEmpresas(cuentas) {
    const emp = Object.fromEntries(cuentas.map(c => [c.ref, c.company_id]));
    const [rows] = await portalPool.query(`SELECT de_ref, a_ref, monto_pen FROM gas_movimientos WHERE borrado_en IS NULL AND prestamo = 1`);
    const neto = {};   // neto[a] = lo que la empresa a le prestó a la otra (positivo: le deben)
    rows.forEach(r => { const de = emp[r.de_ref], a = emp[r.a_ref]; if (!de || !a || de === a) return;
      neto[de] = (neto[de] || 0) + +r.monto_pen; neto[a] = (neto[a] || 0) - +r.monto_pen; });
    return Object.fromEntries(Object.entries(neto).map(([k, v]) => [k, r2(v)]));
  }
  app.get('/api/gastos/movimientos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const cuentas = await listarCuentas(true);
      const nom = Object.fromEntries(cuentas.map(c => [c.ref, c]));
      const [rows] = await portalPool.query(`SELECT id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, de_ref, a_ref, monto, moneda, monto_pen, prestamo, nota, creado_por
        FROM gas_movimientos WHERE borrado_en IS NULL ORDER BY fecha DESC, id DESC LIMIT 100`);
      res.json({ movimientos: rows.map(r => ({ ...r, monto: +r.monto, monto_pen: +r.monto_pen, prestamo: !!r.prestamo,
        de: nom[r.de_ref] ? nom[r.de_ref].nombre : r.de_ref, a: nom[r.a_ref] ? nom[r.a_ref].nombre : r.a_ref,
        de_company: nom[r.de_ref] ? nom[r.de_ref].company_id : null, a_company: nom[r.a_ref] ? nom[r.a_ref].company_id : null })),
        prestamos: await prestamosEntreEmpresas(cuentas) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/gastos/movimientos', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const b = req.body || {};
      if (!esFecha(b.fecha) || b.fecha > hoyLima()) return res.status(400).json({ error: 'Fecha inválida' });
      const cuentas = await listarCuentas(true);
      const de = cuentas.find(c => c.ref === b.de_ref), a = cuentas.find(c => c.ref === b.a_ref);
      if (!de || !a) return res.status(400).json({ error: 'Elige la cuenta de origen y la de destino' });
      if (de.ref === a.ref) return res.status(400).json({ error: 'El origen y el destino son la misma cuenta' });
      const monto = r2(+b.monto); if (!(monto > 0)) return res.status(400).json({ error: 'Monto inválido' });
      const moneda = b.moneda === 'USD' ? 'USD' : 'PEN';
      let montoPen = monto;
      if (moneda === 'USD') { const tc = await tcNumero(); if (!tc) return res.status(400).json({ error: 'No hay tipo de cambio para convertir los dólares' }); montoPen = r2(monto * tc); }
      const prestamo = b.prestamo && de.company_id && a.company_id && de.company_id !== a.company_id ? 1 : 0;
      const [r] = await portalPool.query(`INSERT INTO gas_movimientos SET ?`, [{ fecha: b.fecha, de_ref: de.ref, a_ref: a.ref, monto, moneda, monto_pen: montoPen,
        prestamo, nota: String(b.nota || '').slice(0, 200), creado_por: usuarioDe(req) }]);
      res.json({ ok: true, id: r.insertId });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/gastos/movimientos/:id', authAdmin, mGas, async (req, res) => {
    try {
      await prepararTablas();
      const [r] = await portalPool.query(`UPDATE gas_movimientos SET borrado_en = NOW() WHERE id = ? AND borrado_en IS NULL`, [+req.params.id]);
      if (!r.affectedRows) return res.status(404).json({ error: 'No existe' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Leer un estado de cuenta (PDF sin clave, foto o Excel) con IA ──────────
  // POST /api/gastos/estado-cuenta { archivo_base64, mime, nombre }
  // Devuelve los números leídos y la cuenta o tarjeta que mejor coincide. NO guarda
  // nada: la página llena "Actualizar saldos" y la persona revisa y guarda.
  // Usa GEMINI_API_KEY (la de Importaciones) y, si falla o no está, ANTHROPIC_API_KEY.
  const CATS_MOV = ['cobro_venta', 'transferencia', 'pago_tarjeta', 'cambio_moneda', 'comision', 'interes', 'impuesto', 'planilla', 'proveedor', 'servicio', 'retiro_efectivo', 'compra', 'otro'];
  const PROMPT_ESTADO = `Eres un asistente contable en Perú. Este archivo es un estado de cuenta bancario (cuenta de ahorros/corriente) o de tarjeta de crédito. Devuelve ÚNICAMENTE un objeto JSON con esta forma:
{"tipo":"tarjeta" o "cuenta","banco":string,"titular":string,"ultimos_digitos":string (últimos 4 dígitos),"moneda":"PEN" o "USD","fecha":"AAAA-MM-DD" (fecha de corte o del saldo final),"periodo_desde":"AAAA-MM-DD" o null,
"saldo_inicial":number o null,"saldo_final":number o null (cuentas),"total_abonos":number o null,"total_cargos":number o null,
"deuda_total":number o null (tarjetas: deuda total a la fecha de corte),"pago_minimo":number o null,"pago_total_mes":number o null,"fecha_pago":"AAAA-MM-DD" o null (último día de pago: la fecha límite para pagar el mes sin intereses),"linea_credito":number o null,"disponible":number o null,"tea_pct":number o null (tasa efectiva anual de compras),
"intereses":number o null (intereses cobrados en el periodo),"comisiones":number o null (comisiones, membresía, portes, seguros, ITF del periodo),
"deuda_usd":number o null,"pago_total_usd":number o null (si la tarjeta tiene deuda en dólares; deuda_total y pago_total_mes van en soles),
"movimientos":[{"fecha":"AAAA-MM-DD","descripcion":string,"monto":number (positivo),"tipo":"abono" o "cargo","moneda":"PEN" o "USD","categoria":una de ${CATS_MOV.join(', ')}}]}
En movimientos pon TODAS las líneas del periodo (no los subtotales). categoria: cobro_venta = abono de un cliente o pasarela (Izipay, Openpay, Niubiz, Yape/Plin de clientes); transferencia = entre cuentas propias o a/de terceros sin otra categoría clara; pago_tarjeta = pago de tarjeta de crédito; cambio_moneda = compra/venta de dólares; comision = comisiones, mantenimiento, ITF, portes, membresía, seguros; interes = intereses; impuesto = SUNAT, detracciones, tributos; planilla = sueldos; proveedor = pago a proveedor o importación; servicio = luz, agua, internet, teléfono, alquiler, suscripciones; retiro_efectivo = retiro en cajero o ventanilla; compra = consumo con tarjeta en comercios; otro = lo demás. Números sin separador de miles, punto decimal. Si un dato no aparece, null.`;
  async function textoDeExcel(buf, nombre) {
    if (/\.csv$/i.test(nombre || '')) return buf.toString('utf8').slice(0, 60000);
    const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    const out = [];
    wb.eachSheet(ws => { out.push('# Hoja ' + ws.name); ws.eachRow((row, n) => { if (n <= 400) out.push(row.values.slice(1).map(v => v && typeof v === 'object' ? (v.text || v.result || (v instanceof Date ? v.toISOString().slice(0, 10) : '')) : (v ?? '')).join(' | ')); }); });
    return out.join('\n').slice(0, 60000);
  }
  async function leerEstadoIA({ b64, mime, texto }) {
    const errores = [];
    const gk = process.env.GEMINI_API_KEY, ak = process.env.ANTHROPIC_API_KEY;
    if (gk) try {
      const parts = texto ? [{ text: PROMPT_ESTADO + '\n\nContenido del archivo:\n' + texto }] : [{ inline_data: { mime_type: mime, data: b64 } }, { text: PROMPT_ESTADO }];
      const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GASTOS_GEMINI_MODEL || 'gemini-3.6-flash'}:generateContent?key=${encodeURIComponent(gk)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, response_mime_type: 'application/json' } }) });
      const j = await g.json();
      if (!g.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + g.status);
      const t = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      return { datos: JSON.parse(t.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')), ia: 'gemini' };
    } catch (e) { errores.push('Gemini: ' + e.message); }
    if (ak) try {
      const bloque = texto ? { type: 'text', text: 'Contenido del archivo:\n' + texto }
        : mime === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: mime, data: b64 } }
        : { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } };
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': ak, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.GASTOS_CLAUDE_MODEL || 'claude-sonnet-5-5', max_tokens: 16000,
          messages: [{ role: 'user', content: [bloque, { type: 'text', text: PROMPT_ESTADO + '\nResponde solo con el JSON.' }] }] }) });
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
      const t = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      return { datos: JSON.parse(t.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')), ia: 'claude' };
    } catch (e) { errores.push('Claude: ' + e.message); }
    if (!gk && !ak) throw Object.assign(new Error('Falta GEMINI_API_KEY o ANTHROPIC_API_KEY en el servidor (Railway → Variables)'), { status: 500 });
    throw Object.assign(new Error('No se pudo leer el estado de cuenta. ' + errores.join(' · ')), { status: 502 });
  }
  // Busca la cuenta o tarjeta que coincide: últimos dígitos, banco y titular
  function cuentaDelEstado(d, cuentas) {
    const tipoT = String(d.tipo || '').toLowerCase().startsWith('tarj');
    const dig = String(d.ultimos_digitos || '').replace(/\D/g, '').slice(-4);
    const banco = String(d.banco || '').toUpperCase().replace(/[^A-Z]/g, ' ').split(' ').filter(w => w.length >= 3);
    const tit = String(d.titular || '').toUpperCase();
    const cid = /DISE[ÑN]OS/.test(tit) ? 1 : /VILLASANTE|CHRISTOPHER/.test(tit) ? 2 : null;
    const cands = cuentas.filter(c => c.activo !== 0 && (tipoT ? c.tipo === 'tarjeta' : c.tipo !== 'tarjeta')).map(c => {
      const nom = c.nombre.toUpperCase(); let p = 0;
      if (dig && nom.replace(/\D/g, '').endsWith(dig)) p += 5; else if (dig && nom.includes(dig)) p += 4;
      if (banco.some(w => nom.includes(w))) p += 2;
      if (cid && c.company_id === cid) p += 2;
      return { ref: c.ref, nombre: c.nombre, company_id: c.company_id, puntos: p };
    }).sort((a, b) => b.puntos - a.puntos);
    return { sugerida: cands[0] && cands[0].puntos >= 2 ? cands[0].ref : null, candidatos: cands };
  }
  // Estados de cuenta leídos y sus movimientos: solo el maestro los sube y los ve; los
  // movimientos se borran a los 6 meses (quedan los datos de cabecera: saldos, intereses…).
  async function tablasEstados() {
    await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_estados (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, cuenta_ref VARCHAR(20) NULL, tipo VARCHAR(10) NOT NULL, banco VARCHAR(60) NOT NULL DEFAULT '',
      ultimos VARCHAR(4) NOT NULL DEFAULT '', fecha DATE NULL, moneda CHAR(3) NOT NULL DEFAULT 'PEN', datos JSON NOT NULL,
      archivo VARCHAR(120) NOT NULL DEFAULT '', creado_por VARCHAR(60) NOT NULL DEFAULT '', creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX (cuenta_ref), INDEX (fecha))`);
    await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_estado_mov (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, estado_id INT UNSIGNED NOT NULL, cuenta_ref VARCHAR(20) NULL, fecha DATE NOT NULL,
      descripcion VARCHAR(200) NOT NULL DEFAULT '', monto DECIMAL(14,2) NOT NULL, tipo VARCHAR(6) NOT NULL, moneda CHAR(3) NOT NULL DEFAULT 'PEN',
      categoria VARCHAR(20) NOT NULL DEFAULT 'otro', huella CHAR(40) NOT NULL, UNIQUE KEY (huella), INDEX (cuenta_ref, fecha))`);
  }
  const resumirMovs = movs => {
    const r = {}; movs.forEach(m => { const k = m.categoria + ':' + m.tipo; r[k] = r2((r[k] || 0) + m.monto); }); return r;
  };
  async function guardarEstado(d, movs, ref, archivo, usuario) {
    await tablasEstados();
    const [r] = await portalPool.query(`INSERT INTO gas_estados SET ?`, [{ cuenta_ref: ref || null, tipo: d.tipo, banco: d.banco, ultimos: d.ultimos_digitos,
      fecha: d.fecha, moneda: d.moneda, datos: JSON.stringify(d), archivo: String(archivo || '').slice(0, 120), creado_por: usuario }]);
    const crypto = require('crypto');
    for (const m of movs) {
      // Huella: el mismo movimiento en dos estados que se solapan se guarda una sola vez
      const huella = crypto.createHash('sha1').update([d.banco, d.ultimos_digitos, m.fecha, m.monto, m.tipo, m.descripcion].join('|')).digest('hex');
      await portalPool.query(`INSERT IGNORE INTO gas_estado_mov (estado_id, cuenta_ref, fecha, descripcion, monto, tipo, moneda, categoria, huella) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [r.insertId, ref || null, m.fecha, m.descripcion, m.monto, m.tipo, m.moneda, m.categoria, huella]);
    }
    await portalPool.query(`DELETE FROM gas_estado_mov WHERE fecha < DATE_SUB(CURDATE(), INTERVAL 6 MONTH)`);
    return r.insertId;
  }
  // Cambiar a qué cuenta corresponde un estado ya leído (cuando la sugerencia no era la correcta)
  app.post('/api/gastos/estado-cuenta/:id/cuenta', authAdmin, mGas, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro' });
      await tablasEstados();
      const ref = String((req.body || {}).cuenta_ref || '') || null;
      if (ref && !(await listarCuentas(true)).some(c => c.ref === ref)) return res.status(400).json({ error: 'Cuenta inválida' });
      await portalPool.query(`UPDATE gas_estados SET cuenta_ref = ? WHERE id = ?`, [ref, +req.params.id]);
      await portalPool.query(`UPDATE gas_estado_mov SET cuenta_ref = ? WHERE estado_id = ?`, [ref, +req.params.id]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Resumen de bancos para el tablero: por empresa, últimos 90 días de movimientos por
  // categoría, y de cada tarjeta su último estado (intereses, comisiones, línea, TEA)
  async function resumenBancos() {
    await tablasEstados();
    const cuentas = await listarCuentas(true), emp = Object.fromEntries(cuentas.map(c => [c.ref, c.company_id]));
    const nom = Object.fromEntries(cuentas.map(c => [c.ref, c.nombre]));
    const tc = await tcNumero() || 0;
    const [movs] = await portalPool.query(`SELECT cuenta_ref, DATE_FORMAT(fecha, '%Y-%m') AS mes, categoria, tipo, moneda, SUM(monto) AS t, COUNT(*) AS n
      FROM gas_estado_mov WHERE cuenta_ref IS NOT NULL AND fecha >= DATE_SUB(CURDATE(), INTERVAL 90 DAY) GROUP BY cuenta_ref, mes, categoria, tipo, moneda`);
    const [ests] = await portalPool.query(`SELECT e.id, e.cuenta_ref, e.tipo, DATE_FORMAT(e.fecha, '%Y-%m-%d') AS fecha, e.datos FROM gas_estados e
      JOIN (SELECT cuenta_ref, MAX(id) AS id FROM gas_estados WHERE cuenta_ref IS NOT NULL GROUP BY cuenta_ref) u ON u.id = e.id`);
    const out = { 1: { categorias: {}, estados: [] }, 2: { categorias: {}, estados: [] } };
    movs.forEach(m => { const c = emp[m.cuenta_ref]; if (!out[c]) return; const k = m.categoria + ':' + m.tipo;
      const v = m.moneda === 'USD' ? +m.t * tc : +m.t; out[c].categorias[k] = r2((out[c].categorias[k] || 0) + v); });
    ests.forEach(e => { const c = emp[e.cuenta_ref]; if (!out[c]) return; let d = e.datos; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (x) { d = {}; } }
      out[c].estados.push({ cuenta: nom[e.cuenta_ref] || e.cuenta_ref, tipo: e.tipo, fecha: e.fecha, intereses: d.intereses, comisiones: d.comisiones,
        linea_credito: d.linea_credito, disponible: d.disponible, tea_pct: d.tea_pct, pago_minimo: d.pago_minimo, total_abonos: d.total_abonos, total_cargos: d.total_cargos }); });
    return out;
  }
  // Movimientos guardados de una cuenta (para revisar), solo maestro
  app.get('/api/gastos/estado-cuenta/movimientos', authAdmin, mGas, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro' });
      await tablasEstados();
      const ref = String(req.query.cuenta_ref || '');
      const [rows] = await portalPool.query(`SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, descripcion, monto, tipo, moneda, categoria, cuenta_ref FROM gas_estado_mov
        WHERE ${ref ? 'cuenta_ref = ?' : '1 = 1'} ORDER BY fecha DESC, id DESC LIMIT 500`, ref ? [ref] : []);
      res.json({ movimientos: rows.map(r => ({ ...r, monto: +r.monto })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/gastos/estado-cuenta', authAdmin, mGas, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro puede subir estados de cuenta' });
      const { archivo_base64, mime, nombre } = req.body || {};
      if (!archivo_base64) return res.status(400).json({ error: 'Falta el archivo' });
      const buf = Buffer.from(String(archivo_base64), 'base64');
      if (buf.length > 15 * 1024 * 1024) return res.status(400).json({ error: 'El archivo pesa más de 15 MB' });
      const esPdf = mime === 'application/pdf' || buf.slice(0, 5).toString() === '%PDF-';
      if (esPdf && buf.includes('/Encrypt')) return res.status(400).json({ error: 'Este PDF tiene clave. Quítasela (ábrelo e imprímelo como PDF, o usa "Guardar sin contraseña") y vuelve a subirlo.' });
      const esImg = /^image\/(png|jpe?g|webp)$/.test(mime || '');
      const esHoja = /\.(xlsx|csv)$/i.test(nombre || '') || /spreadsheet|csv/.test(mime || '');
      if (!esPdf && !esImg && !esHoja) return res.status(400).json({ error: 'Sube un PDF, una foto (JPG/PNG) o un Excel (.xlsx / .csv)' });
      const texto = esHoja ? await textoDeExcel(buf, nombre) : null;
      const { datos, ia } = await leerEstadoIA({ b64: esHoja ? null : buf.toString('base64'), mime: esPdf ? 'application/pdf' : mime, texto });
      const num = v => v == null || v === '' || !isFinite(+v) ? null : Math.round(+v * 100) / 100;
      const fecha = v => esFecha(String(v || '')) ? String(v) : null;
      const d = { tipo: String(datos.tipo || '').toLowerCase().startsWith('tarj') ? 'tarjeta' : 'cuenta', banco: String(datos.banco || '').slice(0, 60),
        titular: String(datos.titular || '').slice(0, 80), ultimos_digitos: String(datos.ultimos_digitos || '').replace(/\D/g, '').slice(-4),
        moneda: datos.moneda === 'USD' ? 'USD' : 'PEN', fecha: fecha(datos.fecha), saldo_final: num(datos.saldo_final), deuda_total: num(datos.deuda_total),
        pago_minimo: num(datos.pago_minimo), pago_total_mes: num(datos.pago_total_mes), fecha_pago: fecha(datos.fecha_pago), linea_credito: num(datos.linea_credito),
        deuda_usd: num(datos.deuda_usd), pago_total_usd: num(datos.pago_total_usd),
        periodo_desde: fecha(datos.periodo_desde), saldo_inicial: num(datos.saldo_inicial), total_abonos: num(datos.total_abonos), total_cargos: num(datos.total_cargos),
        disponible: num(datos.disponible), tea_pct: num(datos.tea_pct), intereses: num(datos.intereses), comisiones: num(datos.comisiones) };
      const movs = (Array.isArray(datos.movimientos) ? datos.movimientos : []).slice(0, 2000).map(m => ({ fecha: fecha(m.fecha), descripcion: String(m.descripcion || '').slice(0, 200),
        monto: num(Math.abs(+m.monto)), tipo: /abono|cr[eé]dito|ingreso/i.test(m.tipo || '') ? 'abono' : 'cargo', moneda: m.moneda === 'USD' ? 'USD' : d.moneda,
        categoria: CATS_MOV.includes(m.categoria) ? m.categoria : 'otro' })).filter(m => m.fecha && m.monto > 0);
      const match = cuentaDelEstado(d, await listarCuentas(true));
      const estado_id = await guardarEstado(d, movs, match.sugerida, nombre, usuarioDe(req));
      res.json({ ok: true, ia, datos: d, estado_id, movimientos: movs.length, resumen: resumirMovs(movs), ...match });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // ── Para el tablero de KPIs (Rendimiento) ────────────────────────────────
  // Inventario al costo del lote (con impuestos), por empresa dueña del lote
  async function inventarioValor() {
    const [rows] = await prodPool.query(`SELECT company_id, COALESCE(SUM(quantity * cost_price), 0) AS costo, COALESCE(SUM(quantity), 0) AS unidades
      FROM stock_batches WHERE quantity > 0 GROUP BY company_id`);
    return Object.fromEntries(rows.map(r => [+r.company_id || 0, { costo: r2(r.costo), unidades: +r.unidades }]));
  }
  // Mercadería en camino: importaciones tipo Compra de los últimos 6 meses que aún no
  // tienen entrada de stock (stock_entries.importacion_ref = código). Valor APROXIMADO:
  // cantidad × precio de la factura (US$) × tipo de cambio, sin flete ni impuestos.
  async function mercaderiaEnCamino() {
    const out = { 1: 0, 2: 0, items: [] };
    try {
      const [imps] = await portalPool.query(`SELECT codigo, rec FROM imp_importaciones WHERE created_at >= DATE_SUB(NOW(), INTERVAL 6 MONTH)`);
      const cols = await colsEntradas();
      let ingresadas = new Set();
      if (cols.has('importacion_ref')) {
        const [r] = await prodPool.query(`SELECT DISTINCT importacion_ref AS c FROM stock_entries WHERE importacion_ref IS NOT NULL AND importacion_ref <> ''`);
        ingresadas = new Set(r.map(x => String(x.c).trim().toUpperCase()));
      }
      const tc = await tcNumero() || 0;
      imps.forEach(row => {
        let rec = row.rec; if (typeof rec === 'string') { try { rec = JSON.parse(rec); } catch (e) { return; } }
        if (!rec || !/compra/i.test(rec.tipo || '')) return;
        const cod = String(row.codigo || (rec.meta || {}).codigo || '').trim().toUpperCase();
        if (!cod || ingresadas.has(cod)) return;
        const usd = (rec.fac || []).reduce((a, l) => a + (+l.qty || 0) * (+l.exw || 0), 0);
        if (!(usd > 0)) return;
        const cid = String((rec.meta || {}).empresa || '') === '20514359661' ? 1 : 2;
        out[cid] += usd * tc;
        out.items.push({ codigo: cod, factura: (rec.meta || {}).invoice || '', company_id: cid, usd: r2(usd), soles: r2(usd * tc) });
      });
      out[1] = r2(out[1]); out[2] = r2(out[2]);
    } catch (e) { out.error = e.message; }
    return out;
  }
  // Inventario por marca y empresa, con lo vendido en 90 días y el margen de 12 meses
  // (al costo del lote, con impuestos). La marca: texto antes del primer "-" del nombre.
  const MARCA_P = `TRIM(CASE WHEN LOCATE('-', p.name) > 0 THEN SUBSTRING_INDEX(p.name, '-', 1) ELSE SUBSTRING_INDEX(TRIM(p.name), ' ', 1) END)`;
  async function inventarioMarcas() {
    const [stock] = await prodPool.query(`SELECT sb.company_id, ${MARCA_P} AS marca, SUM(sb.quantity * sb.cost_price) AS stock
      FROM stock_batches sb JOIN product_variations pv ON pv.id = sb.product_variation_id JOIN products p ON p.id = pv.product_id
      WHERE sb.quantity > 0 GROUP BY sb.company_id, marca`);
    const [vend] = await prodPool.query(`SELECT s.company_id, ${MARCA_P} AS marca,
        SUM(CASE WHEN s.created_at >= DATE_SUB(NOW(), INTERVAL 90 DAY) THEN si.quantity * sb.cost_price ELSE 0 END) AS costo90,
        SUM(si.total - si.quantity * sb.cost_price) AS margen12
      FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN stock_batches sb ON sb.id = si.stock_batch_id
      JOIN product_variations pv ON pv.id = si.product_variation_id JOIN products p ON p.id = pv.product_id
      WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= DATE_SUB(NOW(), INTERVAL 12 MONTH)
      GROUP BY s.company_id, marca`);
    const m = {};
    const k = (c, mar) => { const key = c + '|' + String(mar || '').toUpperCase(); return m[key] = m[key] || { company_id: +c, marca: mar || '(sin marca)', stock: 0, costo90: 0, margen12: 0 }; };
    stock.forEach(r => { k(r.company_id, r.marca).stock += +r.stock; });
    vend.forEach(r => { const x = k(r.company_id, r.marca); x.costo90 += +r.costo90; x.margen12 += +r.margen12; });
    return Object.values(m).map(x => ({ ...x, stock: r2(x.stock), costo90: r2(x.costo90), margen12: r2(x.margen12) }));
  }
  // Ventas con deuda (últimos 120 días), las más grandes primero
  async function porCobrarLista() {
    const [rows] = await prodPool.query(`SELECT s.id, s.company_id, DATE_FORMAT(s.created_at, '%Y-%m-%d') AS fecha,
        COALESCE(NULLIF(TRIM(pa.business_name), ''), TRIM(CONCAT(COALESCE(pa.first_name, ''), ' ', COALESCE(pa.last_name, '')))) AS cliente,
        GREATEST(s.total - COALESCE(p.pagado, 0), 0) AS deuda
      FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) AS pagado FROM sale_payments WHERE voided_at IS NULL GROUP BY sale_id) p ON p.sale_id = s.id
      LEFT JOIN parties pa ON pa.id = s.customer_id
      WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= DATE_SUB(NOW(), INTERVAL 120 DAY) AND s.total - COALESCE(p.pagado, 0) > 0.5
      ORDER BY deuda DESC LIMIT 150`);
    return rows.map(r => ({ id: r.id, company_id: +r.company_id, fecha: r.fecha, cliente: r.cliente || '—', deuda: r2(r.deuda) }));
  }
  // ── Desglose de un KPI: por marca, producto o cliente, en un periodo, con el periodo
  // anterior del mismo largo para comparar. Ventas con IGV; margen = venta − costo del lote
  // (con IGV); cobrado = parte de la venta ya pagada, repartida en proporción.
  const NOM_CLIENTE = `COALESCE(NULLIF(TRIM(pa.business_name), ''), NULLIF(TRIM(CONCAT(COALESCE(pa.first_name, ''), ' ', COALESCE(pa.last_name, ''))), ''), 'Sin cliente')`;
  const DIMS = {
    marca: { clave: MARCA_P, nombre: `MAX(${MARCA_P})`, stock: true },
    producto: { clave: 'pv.id', nombre: `MAX(CONCAT(p.name, IF(pv.name IS NOT NULL AND pv.name <> p.name, CONCAT(' · ', pv.name), '')))`, marca: `MAX(${MARCA_P})`, stock: true },
    cliente: { clave: 'COALESCE(s.customer_id, 0)', nombre: `MAX(${NOM_CLIENTE})` }
  };
  async function desglose({ desde, hasta, empresa, dim, marca, cliente }) {
    const D = DIMS[dim] || DIMS.marca;
    const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 864e5) + 1;
    const antDesde = new Date(Date.parse(desde) - dias * 864e5).toISOString().slice(0, 10);
    const finX = new Date(Date.parse(hasta) + 864e5).toISOString().slice(0, 10);
    const fEmp = (col = 's.company_id') => empresa ? `AND ${col} = ${prodPool.escape(+empresa)}` : '';
    const fMar = marca ? `AND ${MARCA_P} = ${prodPool.escape(String(marca))}` : '';
    const fCli = cliente != null && cliente !== '' ? `AND COALESCE(s.customer_id, 0) = ${prodPool.escape(+cliente)}` : '';
    const EN = `s.created_at >= ${prodPool.escape(desde)}`;
    const [ventas] = await prodPool.query(`
      SELECT ${D.clave} AS clave, ${D.nombre} AS nombre${D.marca ? `, ${D.marca} AS marca` : ''},
        SUM(CASE WHEN ${EN} THEN si.total ELSE 0 END) AS ventas,
        SUM(CASE WHEN ${EN} THEN 0 ELSE si.total END) AS ventas_ant,
        SUM(CASE WHEN ${EN} THEN si.quantity ELSE 0 END) AS unidades,
        SUM(CASE WHEN ${EN} THEN si.quantity * COALESCE(sb.cost_price, 0) ELSE 0 END) AS costo,
        SUM(CASE WHEN ${EN} AND sb.id IS NULL THEN si.total ELSE 0 END) AS sin_costo,
        SUM(CASE WHEN ${EN} THEN si.total * LEAST(1, COALESCE(pg.pagado, 0) / NULLIF(s.total, 0)) ELSE 0 END) AS cobrado,
        COUNT(DISTINCT CASE WHEN ${EN} THEN s.id END) AS num_ventas,
        COUNT(DISTINCT CASE WHEN ${EN} THEN s.customer_id END) AS clientes
      FROM sale_items si JOIN sales s ON s.id = si.sale_id
      JOIN product_variations pv ON pv.id = si.product_variation_id JOIN products p ON p.id = pv.product_id
      LEFT JOIN stock_batches sb ON sb.id = si.stock_batch_id
      LEFT JOIN parties pa ON pa.id = s.customer_id
      LEFT JOIN (SELECT sale_id, SUM(amount) AS pagado FROM sale_payments WHERE voided_at IS NULL GROUP BY sale_id) pg ON pg.sale_id = s.id
      WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= ? AND s.created_at < ? ${fEmp()} ${fMar} ${fCli}
      GROUP BY clave`, [antDesde, finX]);
    const m = {};
    const fila = r => m[r.clave] = m[r.clave] || { clave: r.clave, nombre: r.nombre || '(sin nombre)', marca: r.marca || null, ventas: 0, ventas_ant: 0, unidades: 0, costo: 0, sin_costo: 0, cobrado: 0, num_ventas: 0, clientes: 0, stock: null, stock_und: null, costo90: null, ultima_venta: null };
    ventas.forEach(r => { const x = fila(r); ['ventas', 'ventas_ant', 'unidades', 'costo', 'sin_costo', 'cobrado', 'num_ventas', 'clientes'].forEach(k => { x[k] = +r[k] || 0; }); });
    if (D.stock && (cliente == null || cliente === '')) {
      const [st] = await prodPool.query(`SELECT ${D.clave} AS clave, ${D.nombre} AS nombre${D.marca ? `, ${D.marca} AS marca` : ''},
          SUM(sb.quantity * sb.cost_price) AS stock, SUM(sb.quantity) AS und
        FROM stock_batches sb JOIN product_variations pv ON pv.id = sb.product_variation_id JOIN products p ON p.id = pv.product_id
        WHERE sb.quantity > 0 ${fEmp('sb.company_id')} ${fMar} GROUP BY clave`);
      st.forEach(r => { const x = fila(r); x.stock = r2(+r.stock); x.stock_und = +r.und; });
      const [rot] = await prodPool.query(`SELECT ${D.clave} AS clave,
          SUM(CASE WHEN s.created_at >= DATE_SUB(NOW(), INTERVAL 90 DAY) THEN si.quantity * COALESCE(sb.cost_price, 0) ELSE 0 END) AS costo90,
          DATE_FORMAT(MAX(s.created_at), '%Y-%m-%d') AS ultima
        FROM sale_items si JOIN sales s ON s.id = si.sale_id
        JOIN product_variations pv ON pv.id = si.product_variation_id JOIN products p ON p.id = pv.product_id
        LEFT JOIN stock_batches sb ON sb.id = si.stock_batch_id
        WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= DATE_SUB(NOW(), INTERVAL 24 MONTH) ${fEmp()} ${fMar}
        GROUP BY clave`);
      rot.forEach(r => { if (m[r.clave]) { m[r.clave].costo90 = r2(+r.costo90); m[r.clave].ultima_venta = r.ultima; } });
    }
    if (dim === 'cliente') {
      const [dd] = await prodPool.query(`SELECT COALESCE(s.customer_id, 0) AS clave, SUM(GREATEST(s.total - COALESCE(pg.pagado, 0), 0)) AS deuda,
          DATE_FORMAT(MAX(s.created_at), '%Y-%m-%d') AS ultima
        FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) AS pagado FROM sale_payments WHERE voided_at IS NULL GROUP BY sale_id) pg ON pg.sale_id = s.id
        WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= DATE_SUB(NOW(), INTERVAL 24 MONTH) ${fEmp()} ${fCli}
        GROUP BY clave`);
      dd.forEach(r => { if (m[r.clave]) { m[r.clave].deuda = r2(+r.deuda); m[r.clave].ultima_venta = r.ultima; } });
    }
    const filas = Object.values(m).map(x => ({ ...x, ventas: r2(x.ventas), ventas_ant: r2(x.ventas_ant), costo: r2(x.costo), cobrado: r2(x.cobrado),
      margen: r2(x.ventas - x.sin_costo - x.costo) }))
      .sort((a, b) => b.ventas - a.ventas || (b.stock || 0) - (a.stock || 0)).slice(0, 400);
    return { desde, hasta, ant_desde: antDesde, dias, dim: DIMS[dim] ? dim : 'marca', filas };
  }

  // ── Consultor: IA de texto (Gemini primero, Claude si falla) y su historial ──
  async function consultarIA(prompt) {
    const errores = [], gk = process.env.GEMINI_API_KEY, ak = process.env.ANTHROPIC_API_KEY;
    const limpiar = t => JSON.parse(String(t).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
    if (gk) try {
      const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.CONSULTOR_GEMINI_MODEL || process.env.GASTOS_GEMINI_MODEL || 'gemini-3.6-flash'}:generateContent?key=${encodeURIComponent(gk)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, response_mime_type: 'application/json' } }) });
      const j = await g.json();
      if (!g.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + g.status);
      return { datos: limpiar((((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || ''), ia: 'gemini' };
    } catch (e) { errores.push('Gemini: ' + e.message); }
    if (ak) try {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': ak, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.CONSULTOR_CLAUDE_MODEL || process.env.GASTOS_CLAUDE_MODEL || 'claude-sonnet-5-5', max_tokens: 8000,
          messages: [{ role: 'user', content: prompt + '\nResponde solo con el JSON.' }] }) });
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
      return { datos: limpiar((j.content || []).filter(c => c.type === 'text').map(c => c.text).join('')), ia: 'claude' };
    } catch (e) { errores.push('Claude: ' + e.message); }
    if (!gk && !ak) throw Object.assign(new Error('Falta GEMINI_API_KEY o ANTHROPIC_API_KEY en el servidor (Railway → Variables)'), { status: 500 });
    throw Object.assign(new Error('El consultor no respondió. ' + errores.join(' · ')), { status: 502 });
  }
  async function tablaConsultor() {
    await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_consultor (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      creado_por VARCHAR(60) NOT NULL DEFAULT '', ia VARCHAR(10) NOT NULL DEFAULT '', pregunta VARCHAR(500) NOT NULL DEFAULT '', resultado MEDIUMTEXT NOT NULL)`);
  }
  async function guardarConsulta(c) {
    await tablaConsultor();
    const [r] = await portalPool.query(`INSERT INTO gas_consultor (creado_por, ia, pregunta, resultado) VALUES (?, ?, ?, ?)`,
      [String(c.creado_por || '').slice(0, 60), c.ia, String(c.pregunta || '').slice(0, 500), JSON.stringify(c.resultado)]);
    await portalPool.query(`DELETE FROM gas_consultor WHERE id <= ?`, [r.insertId - 30]);
    return r.insertId;
  }
  async function consultas(id) {
    await tablaConsultor();
    const [rows] = await portalPool.query(`SELECT id, DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i') AS fecha, creado_por, ia, pregunta${id ? ', resultado' : ''}
      FROM gas_consultor ${id ? 'WHERE id = ?' : ''} ORDER BY id DESC LIMIT 30`, id ? [+id] : []);
    return rows.map(r => r.resultado ? { ...r, resultado: JSON.parse(r.resultado) } : r);
  }
  // Lo que el consultor mira además del tablero: productos estancados (para liquidar),
  // productos que se agotan, clientes que dejaron de comprar y ventas por cobrar viejas
  async function contextoConsultor() {
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    const hace = d => new Date(Date.parse(hoy) - d * 864e5).toISOString().slice(0, 10);
    const [marcas3, marcas12, prods] = await Promise.all([
      desglose({ desde: hace(90), hasta: hoy, dim: 'marca' }), desglose({ desde: hace(365), hasta: hoy, dim: 'marca' }),
      desglose({ desde: hace(90), hasta: hoy, dim: 'producto' })]);
    const pct = (a, b) => b > 0 ? Math.round(a / b * 1000) / 10 : null;
    const dCob = x => x.costo90 > 0 && x.stock ? Math.round(x.stock / (x.costo90 / 90)) : null;
    const m12 = Object.fromEntries(marcas12.filas.map(x => [x.clave, x]));
    const marcas = marcas3.filas.filter(x => x.ventas > 0 || x.stock > 0).slice(0, 45).map(x => ({ marca: x.nombre,
      ventas_90d: x.ventas, ventas_90d_anteriores: x.ventas_ant, margen_pct: pct(x.margen, x.ventas - x.sin_costo), cobrado_pct: pct(x.cobrado, x.ventas),
      unidades_90d: x.unidades, stock_costo: x.stock, dias_de_stock: dCob(x), ventas_12m: (m12[x.clave] || {}).ventas || 0, ultima_venta: x.ultima_venta }));
    const estancados = prods.filas.filter(x => x.stock > 0 && (!x.ultima_venta || x.ultima_venta < hace(120)))
      .sort((a, b) => b.stock - a.stock).slice(0, 30).map(x => ({ producto: x.nombre, marca: x.marca, stock_costo: x.stock, unidades: x.stock_und, ultima_venta: x.ultima_venta || 'nunca (24 meses)' }));
    const lentos = prods.filas.filter(x => x.stock > 0 && x.costo90 > 0 && dCob(x) > 240)
      .sort((a, b) => b.stock - a.stock).slice(0, 20).map(x => ({ producto: x.nombre, marca: x.marca, stock_costo: x.stock, dias_de_stock: dCob(x) }));
    const agotandose = prods.filas.filter(x => x.costo90 > 0 && (x.stock || 0) / (x.costo90 / 90) < 20)
      .sort((a, b) => b.costo90 - a.costo90).slice(0, 20).map(x => ({ producto: x.nombre, marca: x.marca, vendido_90d_costo: x.costo90, stock_costo: x.stock || 0, dias_de_stock: dCob(x) || 0, margen_pct: pct(x.margen, x.ventas - x.sin_costo) }));
    const [cli] = await prodPool.query(`SELECT COALESCE(s.customer_id, 0) AS id, MAX(${NOM_CLIENTE}) AS cliente,
        SUM(CASE WHEN s.created_at >= ? THEN s.total ELSE 0 END) AS ult90, SUM(CASE WHEN s.created_at < ? THEN s.total ELSE 0 END) AS antes,
        COUNT(DISTINCT CASE WHEN s.created_at < ? THEN s.id END) AS compras_antes, DATE_FORMAT(MAX(s.created_at), '%Y-%m-%d') AS ultima
      FROM sales s LEFT JOIN parties pa ON pa.id = s.customer_id
      WHERE s.deleted_at IS NULL AND s.status IN ${VV_SQL} AND s.created_at >= ? AND s.customer_id IS NOT NULL GROUP BY id`, [hace(90), hace(90), hace(90), hace(455)]);
    const perdidos = cli.filter(c => +c.ult90 === 0 && +c.compras_antes >= 2).sort((a, b) => b.antes - a.antes).slice(0, 20)
      .map(c => ({ cliente: c.cliente, compro_antes: r2(+c.antes), compras: +c.compras_antes, ultima_compra: c.ultima }));
    const top = cli.filter(c => +c.ult90 > 0).sort((a, b) => b.ult90 - a.ult90).slice(0, 15).map(c => ({ cliente: c.cliente, compro_90d: r2(+c.ult90), compro_antes_12m: r2(+c.antes) }));
    const cobrar = (await porCobrarLista()).slice(0, 25).map(v => ({ cliente: v.cliente, fecha: v.fecha, debe: v.deuda, empresa: v.company_id }));
    return { marcas_90_dias: marcas, productos_estancados: estancados, productos_lentos: lentos, productos_que_se_agotan: agotandose,
      clientes_que_dejaron_de_comprar: perdidos, mejores_clientes_90d: top, ventas_por_cobrar: cobrar };
  }

  // Ajustes del tablero (portal)
  const CFG_TABLERO = { dias_inventario: 90, utilidad_min_pct: 10, promo_max_pct: 5, crecimiento_meta_pct: 10,
    renta_tasa_pct: 10, renta_anual_ultima: null, meta_1: null, meta_2: null, deuda_max_x_utilidad: 1, cuota_max_pct: 35 };
  async function leerCfgTablero() {
    await portalPool.query(`CREATE TABLE IF NOT EXISTS gas_config (clave VARCHAR(40) PRIMARY KEY, valor VARCHAR(255) NOT NULL)`);
    const [rows] = await portalPool.query(`SELECT clave, valor FROM gas_config`);
    const c = { ...CFG_TABLERO };
    rows.forEach(r => { if (r.clave in c) c[r.clave] = r.valor === '' ? null : +r.valor; });
    return c;
  }
  async function guardarCfgTablero(b) {
    for (const k of Object.keys(CFG_TABLERO)) {
      if (!(k in (b || {}))) continue;
      const v = b[k] === '' || b[k] == null ? '' : +b[k];
      if (v !== '' && !(isFinite(v) && v >= 0 && v < 1e9)) throw Object.assign(new Error('Valor inválido en ' + k), { status: 400 });
      await portalPool.query(`INSERT INTO gas_config (clave, valor) VALUES (?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)`, [k, String(v)]);
    }
    return leerCfgTablero();
  }

  gastosMensuales.mesEnCurso = mesEnCurso;
  gastosMensuales.capacidad = capacidadDatos;
  gastosMensuales.inventario = inventarioValor;
  gastosMensuales.enCamino = mercaderiaEnCamino;
  gastosMensuales.inventarioMarcas = inventarioMarcas;
  gastosMensuales.porCobrarLista = porCobrarLista;
  gastosMensuales.resumenBancos = resumenBancos;
  gastosMensuales.desglose = desglose;
  gastosMensuales.consultarIA = consultarIA;
  gastosMensuales.contextoConsultor = contextoConsultor;
  gastosMensuales.guardarConsulta = guardarConsulta;
  gastosMensuales.consultas = consultas;
  gastosMensuales.leerCfgTablero = leerCfgTablero;
  gastosMensuales.guardarCfgTablero = guardarCfgTablero;
  return { prepararTablas, gastosMensuales, _test: { resumir, filtros } };
};
