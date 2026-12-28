// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Rendimiento (cruce de Ventas e ingresos con Compras y gastos)
//
//  No guarda datos propios. Pide los números a los otros dos módulos para que
//  las tres pestañas muestren siempre lo mismo:
//    · ventas-bi.serieAgrupada → ventas, ingresos, n° ventas, margen FIFO y
//      compras de mercadería por mes y empresa (incluye el histórico del Excel)
//    · gastos.gastosMensuales  → gastos por mes, empresa y categoría
//
//  Cálculos por mes y empresa (estado de resultados SIN IGV; flujo de caja con IGV,
//  porque es el dinero que entra y sale):
//    Ventas netas = ventas sin IGV (÷ 1.18 en las empresas que cobran IGV)
//    Margen bruto = ventas netas × margen % (el margen % sale de las líneas con costo
//                   conocido, con venta y costo sin impuesto, y se aplica a toda la
//                   venta; la "cobertura" dice qué parte de lo vendido tiene costo)
//    Costo de lo vendido = ventas netas − margen bruto
//    Gastos       = gastos de categorías que cuentan en el resultado; en las facturas
//                   de empresas con IGV se descuenta el IGV (crédito fiscal)
//    Utilidad operativa = margen bruto − gastos (antes de impuesto a la renta). Solo
//                   desde el primer mes con gastos anotados DE ESA EMPRESA (el total,
//                   desde que todas anotan); antes no se puede saber y es null.
//    Flujo de caja = cobros − gastos y retiros pagados (por la empresa dueña de la
//                   cuenta que pagó) − mercadería pagada
//    Punto de equilibrio = gastos fijos (costo mensual de los gastos fijos
//                   definidos; un anual cuenta 1/12 por mes) ÷ margen bruto %
//
//  Permiso: módulo 'rendimiento'.
// ═══════════════════════════════════════════════════════════════════════════

const { EMPRESAS_BI } = require('./comunes');

const esMes = v => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
const r2 = n => Math.round((+n || 0) * 100) / 100;
const ultimoDia = mes => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };
const mesMenos = (mes, n) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m - 1 - n, 1)).toISOString().slice(0, 7); };
const CAMPOS_VENTA = ['ventas', 'num_ventas', 'ingresos', 'margen', 'base_margen', 'ingreso_items', 'compras', 'ventas_netas', 'margen_neto', 'base_neta'];
const IGV_DE_FACTURA = 0.18 / 1.18;   // parte de un monto con IGV que es IGV

// Arma la tabla de rendimiento a partir de las filas de ventas y de gastos.
// Función pura (sin base de datos) para poder probarla.
function calcularRendimiento({ meses, filasVentas, gastos, empresa, mesEnCurso, empresasIGV }) {
  const empresas = empresa ? [empresa] : Object.keys(EMPRESAS_BI).map(Number);
  const grupos = empresa ? [String(empresa)] : [...empresas.map(String), 'T'];
  const conIGV = new Set((empresasIGV || Object.keys(EMPRESAS_BI)).map(Number));
  // Primer mes con gastos por empresa (si el módulo de gastos es antiguo, el global)
  const pm = gastos.primer_mes_empresa || null;
  const primerMes = cid => pm ? (pm[cid] || null) : (gastos.primer_mes || null);
  const primerMesGrupo = g => {
    if (g !== 'T') return primerMes(+g);
    const ms = Object.keys(EMPRESAS_BI).map(c => primerMes(+c));
    return ms.some(m => !m) ? null : ms.sort().at(-1);   // el total: desde que TODAS anotan
  };
  const conGastos = (mes, g) => { const p = primerMesGrupo(g); return !!p && mes >= p; };

  const base = () => ({ ...Object.fromEntries(CAMPOS_VENTA.map(c => [c, 0])), gastos: 0, gastos_brutos: 0, no_resultado: 0, fijos: 0, fijos_plantilla: 0,
    merc_caja: 0, gastos_tarjeta: 0, pagos_tarjeta: 0, salidas_cuenta: 0 });
  const celdas = {}; // grupo → mes → valores
  grupos.forEach(g => { celdas[g] = {}; meses.forEach(m => { celdas[g][m] = base(); }); });
  const sumar = (mes, cid, fn) => {
    const destinos = [];
    if (celdas[String(cid)]) destinos.push(String(cid));
    if (celdas.T) destinos.push('T');
    destinos.forEach(g => { if (celdas[g][mes]) fn(celdas[g][mes]); });
  };
  filasVentas.forEach(f => sumar(f.periodo, f.company_id, c => CAMPOS_VENTA.forEach(k => { c[k] += +f[k] || 0; })));
  // Filas antiguas sin montos netos: se usa el bruto
  Object.values(celdas).forEach(porMes => Object.values(porMes).forEach(c => {
    if (!c.ventas_netas && c.ventas) c.ventas_netas = c.ventas;
    if (!c.base_neta && c.base_margen) { c.base_neta = c.base_margen; c.margen_neto = c.margen; }
  }));
  const netoGasto = r => r.total - (conIGV.has(+r.company_id) ? (+r.total_factura || 0) * IGV_DE_FACTURA : 0);
  gastos.por_categoria.forEach(r => sumar(r.mes, r.company_id, c => {
    if (r.en_resultado) { c.gastos += netoGasto(r); c.gastos_brutos += r.total; c.fijos += r.fijos; c.fijos_plantilla += r.fijos_plantilla || 0; }
    else c.no_resultado += r.total;
  }));
  // Caja: lo que salió de cada empresa (cuenta que pagó)
  const porCuenta = Array.isArray(gastos.por_cuenta);
  (gastos.por_cuenta || []).forEach(x => sumar(x.mes, x.company_id, c => { c.salidas_cuenta += x.total; }));
  // Caja: mercadería y gastos con tarjeta en el mes en que realmente sale el dinero
  const conCaja = Array.isArray(gastos.caja);
  (gastos.caja || []).forEach(x => sumar(x.mes, x.company_id, c => {
    c.merc_caja += x.merc_caja; c.gastos_tarjeta += x.gastos_tarjeta; c.pagos_tarjeta += x.pagos_tarjeta; }));

  const resultado = {};
  grupos.forEach(g => {
    resultado[g] = meses.map(mes => {
      const c = celdas[g][mes];
      const margenPct = c.base_neta > 0 ? c.margen_neto / c.base_neta : null;
      const margenBruto = margenPct == null ? null : c.ventas_netas * margenPct;
      const tiene = conGastos(mes, g);
      const utilidad = tiene && margenBruto != null ? margenBruto - c.gastos : null;
      const salidas = porCuenta ? c.salidas_cuenta : c.gastos_brutos + c.no_resultado;
      const gastosCaja = salidas - (conCaja ? c.gastos_tarjeta - c.pagos_tarjeta : 0);
      const comprasCaja = conCaja ? c.merc_caja : c.compras;
      return {
        mes, en_curso: mes === mesEnCurso,
        ventas: r2(c.ventas), ventas_netas: r2(c.ventas_netas), num_ventas: c.num_ventas, ingresos: r2(c.ingresos), compras: r2(c.compras),
        cobertura: c.ingreso_items > 0 ? Math.round(c.base_margen / c.ingreso_items * 1000) / 10 : null,
        margen_pct: margenPct == null ? null : Math.round(margenPct * 1000) / 10,
        margen_bruto: margenBruto == null ? null : r2(margenBruto),
        costo_ventas: margenBruto == null ? null : r2(c.ventas_netas - margenBruto),
        con_gastos: tiene,
        gastos: tiene ? r2(c.gastos) : null,
        no_resultado: tiene ? r2(c.no_resultado) : null,
        fijos: tiene ? r2(c.fijos) : null,
        fijos_plantilla: tiene ? r2(c.fijos_plantilla) : null,
        utilidad: utilidad == null ? null : r2(utilidad),
        utilidad_pct: utilidad != null && c.ventas_netas > 0 ? Math.round(utilidad / c.ventas_netas * 1000) / 10 : null,
        // Flujo de caja: si hay datos de caja, la mercadería y los gastos con tarjeta
        // cuentan cuando se pagan (contado = al comprar; tarjeta = fecha de pago)
        gastos_caja: tiene ? r2(gastosCaja) : null,
        compras_caja: tiene ? r2(comprasCaja) : null,
        flujo: tiene ? r2(c.ingresos - gastosCaja - comprasCaja) : null
      };
    });
  });

  // Gastos por categoría en la ventana (solo meses con gastos) y su % de las ventas netas
  const categorias = {};
  grupos.forEach(g => {
    const mesesG = new Set(meses.filter(m => conGastos(m, g)));
    const ventasG = resultado[g].filter(x => mesesG.has(x.mes)).reduce((a, x) => a + x.ventas_netas, 0);
    const acc = {};
    gastos.por_categoria.forEach(r => {
      if (!mesesG.has(r.mes) || (g !== 'T' && String(r.company_id) !== g)) return;
      const k = r.categoria_id; const a = acc[k] = acc[k] || { categoria: r.categoria || '(sin categoría)', en_resultado: r.en_resultado, total: 0 };
      a.total += r.en_resultado ? netoGasto(r) : r.total;
    });
    categorias[g] = Object.values(acc).map(a => ({ ...a, total: r2(a.total),
      pct_ventas: ventasG > 0 ? Math.round(a.total / ventasG * 1000) / 10 : null })).sort((a, b) => b.total - a.total);
  });

  // Punto de equilibrio: gastos fijos promedio de los últimos 3 meses con gastos
  // (sin contar el mes en curso si hay meses cerrados) ÷ margen bruto %
  // de esos mismos meses.
  const equilibrio = {};
  grupos.forEach(g => {
    const conG = resultado[g].filter(x => x.con_gastos && x.margen_pct != null);
    const cerrados = conG.filter(x => x.mes !== mesEnCurso);
    const ref = (cerrados.length ? cerrados : conG).slice(-3);
    if (!ref.length) { equilibrio[g] = null; return; }
    const fijosPagados = ref.reduce((a, x) => a + x.fijos, 0) / ref.length;
    // Pagos de gastos fijos definidos (se reemplazan por su costo mensual)
    const fijosPlantillaPagados = ref.reduce((a, x) => a + (x.fijos_plantilla || 0), 0) / ref.length;
    const gastosPagados = ref.reduce((a, x) => a + x.gastos, 0) / ref.length;
    // Si hay gastos fijos definidos, se usa su costo MENSUAL (un anual repartido
    // en 12 meses) en vez de lo pagado esos meses, para que un pago anual no
    // dispare ni esconda el punto de equilibrio.
    const fm = gastos.fijos_mensuales || {};
    const usaDefinidos = (gastos.fijos_definidos || 0) > 0;
    const fijosDefinidos = g === 'T' ? Object.values(fm).reduce((a, v) => a + v, 0) : (fm[g] || 0);
    // fijos = costo mensual de los definidos + fijos marcados a mano sin definición
    const fijos = usaDefinidos ? fijosDefinidos + Math.max(0, fijosPagados - fijosPlantillaPagados) : fijosPagados;
    const gastosProm = usaDefinidos ? Math.max(0, gastosPagados - fijosPlantillaPagados) + fijosDefinidos : gastosPagados;
    const ventas = ref.reduce((a, x) => a + x.ventas_netas, 0) / ref.length;
    const mb = ref.reduce((a, x) => a + x.margen_bruto, 0);
    const vt = ref.reduce((a, x) => a + x.ventas_netas, 0);
    const pct = vt > 0 ? mb / vt : null;
    equilibrio[g] = {
      meses: ref.map(x => x.mes), fijos_prom: r2(fijos), gastos_prom: r2(gastosProm), ventas_prom: r2(ventas),
      fijos_origen: usaDefinidos ? 'definidos' : 'pagados', fijos_usd_sin_tc: !!gastos.fijos_usd_sin_tc,
      margen_pct: pct == null ? null : Math.round(pct * 1000) / 10,
      ventas_equilibrio_fijos: pct > 0 ? r2(fijos / pct) : null,
      ventas_equilibrio_total: pct > 0 ? r2(gastosProm / pct) : null
    };
  });

  // Lo pagado entre empresas en la ventana y el saldo neto
  const entre = {};
  gastos.entre.forEach(e => { const k = e.pagadora + '>' + e.beneficiaria; entre[k] = (entre[k] || 0) + e.total; });
  return {
    meses, grupos, resultado, categorias, equilibrio,
    primer_mes_gastos: gastos.primer_mes || null,
    primer_mes_grupo: Object.fromEntries(grupos.map(g => [g, primerMesGrupo(g)])),
    empresas_sin_gastos: Object.keys(EMPRESAS_BI).map(Number).filter(c => !primerMes(c)),
    entre_empresas: Object.entries(entre).map(([k, total]) => { const [p, b] = k.split('>').map(Number); return { pagadora: p, beneficiaria: b, total: r2(total) }; })
  };
}

// ═══ TABLERO DE KPIs (una hoja) ═══════════════════════════════════════════
// Función pura: recibe los datos ya leídos y devuelve los números de cada KPI por
// grupo ('1' Diseños, '2' Christopher, 'T' total). La página pone colores y textos.
//   serie:  filas de ventas-bi por mes y empresa (ventas, ingresos, margen, compras…)
//   rend:   calcularRendimiento (utilidad por mes, punto de equilibrio)
//   gastos: gastosMensuales (por categoría, para el gasto en promoción)
//   cap:    capacidad de Compras y gastos (saldos, tarjetas, por cobrar, préstamos)
//   inv:    inventario al costo por empresa; camino: mercadería en camino (aprox.)
function calcularTablero({ hoy, serie, rend, gastos, cap, inv, camino, cfg }) {
  const mes = hoy.slice(0, 7), diasMes = ultimoDia(mes), diaHoy = +hoy.slice(8, 10);
  const m = k => mesMenos(mes, k);
  const full3 = [1, 2, 3].map(m), prev3 = [4, 5, 6].map(m), ly3 = [13, 14, 15].map(m), full12 = [...Array(12)].map((_, i) => m(i + 1));
  const suma = (g, meses, campo) => serie.filas.filter(f => meses.includes(f.periodo) && (g === 'T' || String(f.company_id) === g))
    .reduce((a, f) => a + (+f[campo] || 0), 0);
  const res = g => rend.resultado[g] || [];
  const capE = g => (cap.empresas || []).find(e => String(e.company_id) === g) || null;
  const pct = (a, b) => b > 0 ? Math.round(a / b * 1000) / 10 : null;
  const out = {};
  const grupos = ['1', '2'];
  for (const g of grupos) {
    const x = {};
    // ── Ventas ──
    x.ventas_mes = r2(suma(g, [mes], 'ventas'));
    const avg3 = suma(g, full3, 'ventas') / 3, ly = suma(g, [m(12)], 'ventas');
    const metaAuto = (ly > 0 ? (ly + avg3) / 2 : avg3) * (1 + (+cfg.crecimiento_meta_pct || 0) / 100);
    x.meta = r2(cfg['meta_' + g] > 0 ? +cfg['meta_' + g] : metaAuto); x.meta_manual = cfg['meta_' + g] > 0;
    x.meta_base = { mismo_mes_ano_pasado: r2(ly), promedio_3_meses: r2(avg3) };
    x.esperado_hoy = r2(x.meta * diaHoy / diasMes);
    x.avance_pct = pct(x.ventas_mes, x.meta);
    x.falta_por_dia = r2(Math.max(0, x.meta - x.ventas_mes) / Math.max(1, diasMes - diaHoy + 1));
    const eq = (rend.equilibrio || {})[g] || {};
    const v3 = suma(g, full3, 'ventas'), vn3 = suma(g, full3, 'ventas_netas');
    x.piso = eq.ventas_equilibrio_total ? r2(eq.ventas_equilibrio_total * (vn3 > 0 ? v3 / vn3 : 1)) : null;   // en ventas con IGV
    x.crec_ano_pct = pct(v3 - suma(g, ly3, 'ventas'), suma(g, ly3, 'ventas'));
    x.crec_trim_pct = pct(v3 - suma(g, prev3, 'ventas'), suma(g, prev3, 'ventas'));
    x.ventas_3m = r2(v3);
    // ── Margen y utilidad ──
    x.margen_pct = pct(suma(g, full3, 'margen_neto'), suma(g, full3, 'base_neta'));
    x.margen_pct_antes = pct(suma(g, prev3, 'margen_neto'), suma(g, prev3, 'base_neta'));
    const r3 = res(g).filter(r => full3.includes(r.mes) && r.utilidad != null);
    x.utilidad_prom = r3.length ? r2(r3.reduce((a, r) => a + r.utilidad, 0) / r3.length) : null;
    x.ventas_netas_prom = r2(vn3 / 3);
    x.utilidad_pct = x.utilidad_prom != null ? pct(x.utilidad_prom, x.ventas_netas_prom) : null;
    const r12 = res(g).filter(r => full12.includes(r.mes) && r.utilidad != null);
    x.utilidad_12m = r12.length ? r2(r12.reduce((a, r) => a + r.utilidad, 0) / r12.length * 12) : null;   // anualizada
    x.meses_con_gastos = r12.length;
    // ── Inventario y compras ──
    x.inventario = r2(((inv || {})[g] || {}).costo || 0);
    x.en_camino = r2((camino || {})[g] || 0);
    const costo3 = suma(g, full3, 'base_margen') - suma(g, full3, 'margen');
    x.costo_dia = r2(costo3 / 90);
    x.dias_inventario = x.costo_dia > 0 ? Math.round(x.inventario / x.costo_dia) : null;
    x.compras_3m = r2(suma(g, full3, 'compras'));
    x.compras_vs_costo = costo3 > 0 ? Math.round(x.compras_3m / costo3 * 100) / 100 : null;
    x.gmroi = x.inventario > 0 ? Math.round(suma(g, full12, 'margen') / x.inventario * 100) / 100 : null;
    // ── Caja y deuda ──
    const c = capE(g);
    const tjs = (c && c.tarjetas) || [];
    x.deuda_tarjetas = r2(tjs.reduce((a, t) => a + (t.usado || 0), 0));
    x.prestamo_neto = c ? (c.prestamo_neto || 0) : 0;
    x.deuda_total = r2(x.deuda_tarjetas + Math.max(0, -x.prestamo_neto));
    x.pagos_deuda_mes = c ? r2((c.comprometido || {}).tarjeta || 0) : 0;
    x.cobros_mes = r2(suma(g, full3, 'ingresos') / 3);
    x.cuota_pct = pct(x.pagos_deuda_mes, x.cobros_mes);
    x.deuda_x_utilidad = x.utilidad_12m > 0 ? Math.round(x.deuda_total / x.utilidad_12m * 100) / 100 : null;
    x.deuda_tolerable = x.utilidad_12m > 0 ? r2(x.utilidad_12m * (+cfg.deuda_max_x_utilidad || 1)) : null;
    x.deuda_margen = x.deuda_tolerable != null ? r2(x.deuda_tolerable - x.deuda_total) : null;
    x.cuota_margen = r2((+cfg.cuota_max_pct || 35) / 100 * x.cobros_mes - x.pagos_deuda_mes);
    x.dinero = c && c.saldo ? r2(c.saldo.estimado) : null;
    x.saldo_fecha = c && c.saldo ? c.saldo.fecha_foto : null;
    x.fijos_mes = c ? r2(c.fijos_mensual || 0) : 0;
    x.colchon_meses = x.dinero != null && x.fijos_mes > 0 ? Math.round(x.dinero / x.fijos_mes * 10) / 10 : null;
    // ── Cobro ──
    x.cobro_pct = pct(suma(g, full3, 'ingresos'), v3);
    x.por_cobrar = c ? r2(c.por_cobrar || 0) : 0;
    x.dias_cobro = v3 > 0 ? Math.round(x.por_cobrar / (v3 / 90)) : null;
    // ── Promoción ──
    const esMkt = r => r.en_resultado && /marketing|publicidad|promoci/i.test(r.categoria || '');
    const mkt3 = (gastos.por_categoria || []).filter(r => esMkt(r) && full3.includes(r.mes) && String(r.company_id) === g).reduce((a, r) => a + (+r.total || 0), 0);
    x.promo_prom = r2(mkt3 / 3);
    x.promo_ventas_por_sol = mkt3 > 0 ? Math.round(v3 / mkt3 * 10) / 10 : null;
    const tope = (+cfg.promo_max_pct || 5) / 100 * x.ventas_netas_prom;
    const holgura = x.utilidad_prom != null ? x.utilidad_prom + x.promo_prom - (+cfg.utilidad_min_pct || 0) / 100 * x.ventas_netas_prom : null;
    x.promo_presupuesto = holgura == null ? null : r2(Math.max(0, Math.min(tope, holgura)));
    x.promo_limita = holgura == null ? null : holgura < tope ? 'utilidad' : 'tope';
    // ── Reserva para renta (solo Diseños) ──
    x.reserva_renta = 0;
    if (g === '1') {
      const anio = mes.slice(0, 4), mesesAnio = +mes.slice(5, 7);
      if (cfg.renta_anual_ultima > 0) x.reserva_renta = r2(cfg.renta_anual_ultima / 12 * mesesAnio);
      else {
        const uAnio = res(g).filter(r => r.mes.startsWith(anio) && r.utilidad != null).reduce((a, r) => a + r.utilidad, 0);
        x.reserva_renta = r2(Math.max(0, uAnio) * (+cfg.renta_tasa_pct || 0) / 100);
      }
    }
    // ── Compra sugerida del mes ──
    // Necesidad: costo de lo que se vende en los días de cobertura − stock − en camino.
    // Tope: dinero libre (puede comprar al contado − reserva de renta) + lo que se puede
    // cargar a tarjetas contando lo que cobra hasta el pago.
    x.necesidad = r2(Math.max(0, x.costo_dia * (+cfg.dias_inventario || 90) - x.inventario - x.en_camino));
    const conP = tjs.filter(t => t.puedes_cargar && t.proyeccion);
    const disp = conP.reduce((a, t) => a + (t.disponible == null ? Infinity : Math.max(0, t.disponible)), 0);
    x.cargar_tarjeta = conP.length ? r2(Math.min(disp, Math.max(0, Math.min(...conP.map(t => t.proyeccion.con_ventas))))) : 0;
    x.dinero_libre = c && c.puede_hoy != null ? r2(Math.max(0, c.puede_hoy - x.reserva_renta)) : null;
    x.tope_compra = x.dinero_libre == null ? null : r2(x.dinero_libre + x.cargar_tarjeta);
    x.compra_sugerida = x.tope_compra == null ? null : r2(Math.min(x.necesidad, x.tope_compra));
    x.compra_limita = x.tope_compra == null ? null : x.necesidad <= x.tope_compra ? 'demanda' : 'dinero';
    out[g] = x;
  }
  // ── Total: suma de montos y ratios recalculados ──
  const A = out['1'], B = out['2'], T = {};
  const sum = k => (A[k] == null && B[k] == null) ? null : r2((A[k] || 0) + (B[k] || 0));
  ['ventas_mes', 'meta', 'esperado_hoy', 'falta_por_dia', 'piso', 'ventas_3m', 'utilidad_prom', 'ventas_netas_prom', 'utilidad_12m', 'inventario', 'en_camino',
    'costo_dia', 'compras_3m', 'deuda_tarjetas', 'deuda_total', 'pagos_deuda_mes', 'cobros_mes', 'dinero', 'fijos_mes', 'por_cobrar', 'promo_prom',
    'promo_presupuesto', 'reserva_renta', 'necesidad', 'cargar_tarjeta', 'dinero_libre', 'tope_compra', 'compra_sugerida', 'deuda_tolerable', 'deuda_margen', 'cuota_margen']
    .forEach(k => { T[k] = sum(k); });
  T.deuda_total = r2(A.deuda_tarjetas + B.deuda_tarjetas);   // los préstamos entre empresas se anulan en el total
  T.avance_pct = pct(T.ventas_mes, T.meta);
  const v3T = suma('T', full3, 'ventas');
  T.crec_ano_pct = pct(v3T - suma('T', ly3, 'ventas'), suma('T', ly3, 'ventas'));
  T.crec_trim_pct = pct(v3T - suma('T', prev3, 'ventas'), suma('T', prev3, 'ventas'));
  T.margen_pct = pct(suma('T', full3, 'margen_neto'), suma('T', full3, 'base_neta'));
  T.margen_pct_antes = pct(suma('T', prev3, 'margen_neto'), suma('T', prev3, 'base_neta'));
  T.utilidad_pct = T.utilidad_prom != null ? pct(T.utilidad_prom, T.ventas_netas_prom) : null;
  T.dias_inventario = T.costo_dia > 0 ? Math.round(T.inventario / T.costo_dia) : null;
  const costo3T = suma('T', full3, 'base_margen') - suma('T', full3, 'margen');
  T.compras_vs_costo = costo3T > 0 ? Math.round(T.compras_3m / costo3T * 100) / 100 : null;
  T.gmroi = T.inventario > 0 ? Math.round(suma('T', full12, 'margen') / T.inventario * 100) / 100 : null;
  T.cuota_pct = pct(T.pagos_deuda_mes, T.cobros_mes);
  T.deuda_x_utilidad = T.utilidad_12m > 0 ? Math.round(T.deuda_total / T.utilidad_12m * 100) / 100 : null;
  T.colchon_meses = T.dinero != null && T.fijos_mes > 0 ? Math.round(T.dinero / T.fijos_mes * 10) / 10 : null;
  T.cobro_pct = pct(suma('T', full3, 'ingresos'), v3T);
  T.dias_cobro = v3T > 0 ? Math.round(T.por_cobrar / (v3T / 90)) : null;
  T.promo_ventas_por_sol = T.promo_prom > 0 ? Math.round(v3T / (T.promo_prom * 3) * 10) / 10 : null;
  out.T = T;
  return { hoy, mes, dia: diaHoy, dias_mes: diasMes, meses_ref: { ultimos_3: full3, anteriores_3: prev3, ano_pasado_3: ly3 }, grupos: out };
}

module.exports = function registrarRendimiento({ app, authAdmin, requiereModulo, serieAgrupada, gastosMensuales }) {
  const mRend = requiereModulo('rendimiento');

  app.get('/api/rendimiento', authAdmin, mRend, async (req, res) => {
    try {
      const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 7);
      const hasta = esMes(req.query.hasta) ? req.query.hasta : hoy;
      const n = [6, 12, 24, 36].includes(+req.query.meses) ? +req.query.meses : 12;
      const meses = []; for (let i = n - 1; i >= 0; i--) meses.push(mesMenos(hasta, i));
      const desde = meses[0] + '-01', fin = hasta + '-' + ultimoDia(hasta);
      const empresa = EMPRESAS_BI[parseInt(req.query.empresa, 10)] ? parseInt(req.query.empresa, 10) : null;
      const [serie, gastos] = await Promise.all([
        serieAgrupada({ desde, hasta: fin, empresa, agrupar: 'mes' }),
        gastosMensuales({ desde, hasta: fin, empresa })
      ]);
      const cfg = serie.config_igv || null;
      const r = calcularRendimiento({ meses, filasVentas: serie.filas, gastos, empresa, mesEnCurso: hoy,
        empresasIGV: cfg ? cfg.empresas_igv : null });
      res.json({ ...r, hasta, mes_en_curso: meses.includes(hoy) ? hoy : null, config_igv: cfg,
        empresas: Object.entries(EMPRESAS_BI).map(([id, nombre]) => ({ id: +id, nombre })),
        historico: serie.historico });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // Mes en curso día a día: ingresos vs egresos acumulados y proyección al cierre
  app.get('/api/rendimiento/mes', authAdmin, mRend, async (req, res) => {
    try {
      if (!gastosMensuales.mesEnCurso) return res.status(501).json({ error: 'Actualiza modulos/gastos.js' });
      res.json(await gastosMensuales.mesEnCurso({ empresa: req.query.empresa }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Tablero de KPIs: una hoja con lo esencial (ventas, margen, compras, deuda, caja, promoción) ──
  app.get('/api/rendimiento/tablero', authAdmin, mRend, async (req, res) => {
    try {
      if (!gastosMensuales.capacidad) return res.status(501).json({ error: 'Actualiza modulos/gastos.js' });
      const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), mes = hoy.slice(0, 7);
      const meses = []; for (let i = 15; i >= 0; i--) meses.push(mesMenos(mes, i));
      const desde = meses[0] + '-01', fin = mes + '-' + ultimoDia(mes);
      const [serie, gastos, cap, inv, camino, cfg] = await Promise.all([
        serieAgrupada({ desde, hasta: fin, empresa: null, agrupar: 'mes' }),
        gastosMensuales({ desde, hasta: fin, empresa: null }),
        gastosMensuales.capacidad(null), gastosMensuales.inventario(), gastosMensuales.enCamino(), gastosMensuales.leerCfgTablero()
      ]);
      const cfgIgv = serie.config_igv || null;
      const rend = calcularRendimiento({ meses, filasVentas: serie.filas, gastos, empresa: null, mesEnCurso: mes, empresasIGV: cfgIgv ? cfgIgv.empresas_igv : null });
      res.json({ ...calcularTablero({ hoy, serie, rend, gastos, cap, inv, camino, cfg }), cfg,
        empresas: Object.entries(EMPRESAS_BI).map(([id, nombre]) => ({ id: +id, nombre })),
        en_camino: camino.items || [], tipo_cambio: cap.tipo_cambio || null, maestro: !!(req.admin && req.admin.maestro) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.put('/api/rendimiento/tablero-config', authAdmin, mRend, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro cambia los ajustes del tablero' });
      res.json({ ok: true, cfg: await gastosMensuales.guardarCfgTablero(req.body || {}) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  return { _test: { calcularRendimiento, calcularTablero } };
};
