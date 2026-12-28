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

// ═══ TABLERO DE KPIs ═══════════════════════════════════════════════════════
// El servidor entrega el DETALLE (meses, marcas, cuentas, tarjetas, ventas por cobrar,
// bancos) y la página calcula los KPIs: así se puede quitar un mes atípico, una marca
// o una cuenta con un clic y ver el resultado al instante (también al imprimir).
function detalleTablero({ hoy, meses, serie, rend, gastos, cap, marcas, cobrar, bancos, camino }) {
  const mes = hoy.slice(0, 7), fin = mes + '-' + ultimoDia(mes);
  const esMkt = r => r.en_resultado && /marketing|publicidad|promoci/i.test(r.categoria || '');
  const out = {};
  for (const g of Object.keys(EMPRESAS_BI)) {
    const filas = serie.filas.filter(f => String(f.company_id) === g);
    const res = rend.resultado[g] || [];
    const c = (cap.empresas || []).find(e => String(e.company_id) === g) || null;
    const tjs = (c && c.tarjetas) || [];
    const conP = tjs.filter(t => t.puedes_cargar && t.proyeccion);
    const disp = conP.reduce((a, t) => a + (t.disponible == null ? Infinity : Math.max(0, t.disponible)), 0);
    out[g] = {
      meses: meses.map(m => {
        const f = filas.filter(x => x.periodo === m), sum = k => r2(f.reduce((a, x) => a + (+x[k] || 0), 0));
        const rr = res.find(x => x.mes === m) || {};
        return { mes: m, en_curso: m === mes, ventas: sum('ventas'), ventas_netas: sum('ventas_netas'), margen: sum('margen'), base_margen: sum('base_margen'),
          margen_neto: sum('margen_neto'), base_neta: sum('base_neta'), compras: sum('compras'), ingresos: sum('ingresos'),
          gastos: rr.gastos ?? null, utilidad: rr.utilidad ?? null,
          promo: r2((gastos.por_categoria || []).filter(r => esMkt(r) && r.mes === m && String(r.company_id) === g).reduce((a, r) => a + (+r.total || 0), 0)) };
      }),
      marcas: marcas.filter(x => String(x.company_id) === g).sort((a, b) => b.stock - a.stock),
      cuentas: c && c.saldo ? (c.saldo.cuentas || []).map(x => ({ nombre: x.nombre, fecha: x.fecha, monto: x.monto })) : [],
      dinero: c && c.saldo ? c.saldo.estimado : null, saldo_fecha: c && c.saldo ? c.saldo.fecha_foto : null,
      puede_hoy: c ? (c.puede_hoy ?? null) : null,
      tarjetas: tjs.map(t => ({ nombre: t.nombre, usado: t.usado || 0, limite: t.limite,
        pago_mes: r2((t.proximos_pagos || []).filter(p => p.fecha <= fin).reduce((a, p) => a + p.monto, 0)) })),
      cargar_tarjeta: conP.length ? r2(Math.min(disp, Math.max(0, Math.min(...conP.map(t => t.proyeccion.con_ventas))))) : 0,
      prestamo_neto: c ? (c.prestamo_neto || 0) : 0,
      fijos_mes: c ? (c.fijos_mensual || 0) : 0,
      por_cobrar: cobrar.filter(x => String(x.company_id) === g),
      por_cobrar_total: c ? (c.por_cobrar || 0) : 0,
      en_camino: r2((camino || {})[g] || 0),
      bancos: (bancos || {})[g] || null
    };
  }
  return out;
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

  // ── Tablero de KPIs: detalle para calcular en la página ──
  async function armarTablero() {
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), mes = hoy.slice(0, 7);
    const meses = []; for (let i = 15; i >= 0; i--) meses.push(mesMenos(mes, i));
    const desde = meses[0] + '-01', fin = mes + '-' + ultimoDia(mes);
    const [serie, gastos, cap, marcas, cobrar, camino, cfg, bancos] = await Promise.all([
      serieAgrupada({ desde, hasta: fin, empresa: null, agrupar: 'mes' }),
      gastosMensuales({ desde, hasta: fin, empresa: null }),
      gastosMensuales.capacidad(null), gastosMensuales.inventarioMarcas(), gastosMensuales.porCobrarLista(),
      gastosMensuales.enCamino(), gastosMensuales.leerCfgTablero(), gastosMensuales.resumenBancos().catch(() => null)
    ]);
    const cfgIgv = serie.config_igv || null;
    const rend = calcularRendimiento({ meses, filasVentas: serie.filas, gastos, empresa: null, mesEnCurso: mes, empresasIGV: cfgIgv ? cfgIgv.empresas_igv : null });
    return { hoy, mes, dia: +hoy.slice(8, 10), dias_mes: ultimoDia(mes), meses, cfg, gastos,
      detalle: detalleTablero({ hoy, meses, serie, rend, gastos, cap, marcas, cobrar, bancos, camino }),
      empresas: Object.entries(EMPRESAS_BI).map(([id, nombre]) => ({ id: +id, nombre })),
      en_camino: camino.items || [], tipo_cambio: cap.tipo_cambio || null };
  }
  app.get('/api/rendimiento/tablero', authAdmin, mRend, async (req, res) => {
    try {
      if (!gastosMensuales.capacidad || !gastosMensuales.inventarioMarcas) return res.status(501).json({ error: 'Actualiza modulos/gastos.js' });
      const { gastos, ...t } = await armarTablero();
      res.json({ ...t, maestro: !!(req.admin && req.admin.maestro), consultor: !!(gastosMensuales.consultarIA) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // ── Desglose de un KPI por marca / producto / cliente ──
  app.get('/api/rendimiento/desglose', authAdmin, mRend, async (req, res) => {
    try {
      if (!gastosMensuales.desglose) return res.status(501).json({ error: 'Actualiza modulos/gastos.js' });
      const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), mes = hoy.slice(0, 7);
      const p = String(req.query.periodo || 'mes');
      let desde, hasta = hoy;
      if (p === 'mes') desde = mes + '-01';
      else if (p === 'mes_ant') { const m = mesMenos(mes, 1); desde = m + '-01'; hasta = m + '-' + ultimoDia(m); }
      else if (p === '3m') { desde = mesMenos(mes, 3) + '-01'; const m = mesMenos(mes, 1); hasta = m + '-' + ultimoDia(m); }
      else if (p === '12m') desde = new Date(Date.parse(hoy) - 364 * 864e5).toISOString().slice(0, 10);
      else return res.status(400).json({ error: 'Periodo inválido' });
      const empresa = ['1', '2'].includes(String(req.query.empresa)) ? +req.query.empresa : null;
      const marca = req.query.marca ? String(req.query.marca).slice(0, 80) : null;
      const cliente = req.query.cliente != null && req.query.cliente !== '' ? +req.query.cliente : null;
      res.json({ periodo: p, ...(await gastosMensuales.desglose({ desde, hasta, empresa, dim: String(req.query.dim || 'marca'), marca, cliente })) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // ── Consultor de IA: revisa el tablero y lo que hay detrás y propone acciones ──
  const PROMPT_CONSULTOR = `Eres un consultor de negocios y finanzas para pymes del Perú. Asesoras a Christopher, dueño de dos empresas que venden bicicletas, componentes y accesorios de ciclismo (marca comercial Kuranko; tienda y venta a talleres/tiendas B2B): "Diseños Corporativos SAC" (paga IGV y renta anual) y "Christopher Villasante F." (persona natural). Christopher no retira dinero; a veces una empresa le presta a la otra. Las compras son en buena parte importaciones (pagadas en dólares, con tarjeta o transferencia).
Te paso en JSON: los indicadores del tablero (ya calculados, en soles; ventas con IGV), los ajustes (metas), 16 meses de ventas/margen/gastos por empresa, tarjetas y cuentas, gastos por categoría, resúmenes de bancos, y el detalle de marcas, productos estancados, lentos y que se agotan, clientes que dejaron de comprar, mejores clientes y ventas por cobrar. "excluidos" son datos que el usuario quitó a propósito del tablero (meses atípicos, etc.): no los uses para conclusiones.
Analiza todo y responde ÚNICAMENTE un JSON con esta forma:
{"resumen":string (3 a 5 frases, directo, cómo está el negocio y lo más urgente),
"semaforo":[{"tema":"Ventas"|"Rentabilidad"|"Inventario"|"Deuda"|"Caja"|"Cobranza","estado":"bien"|"atento"|"mal","nota":string corta con el número clave}],
"acciones":[{"prioridad":1|2|3 (1 = esta semana),"tipo":"vender"|"liquidar"|"comprar"|"no_comprar"|"cobrar"|"precios"|"promocion"|"deuda"|"gastos"|"clientes","empresa":"Diseños"|"Christopher"|"Ambas","titulo":string (acción concreta, con nombres de marcas, productos o clientes),"por_que":string (con los números de los datos que la justifican),"como":[string] (2 a 4 pasos prácticos),"impacto":string (estimado en soles o en el indicador, prudente),"kpi":string (indicador que mejora)}],
"no_hacer":[string] (1 a 3 cosas que conviene evitar ahora, con razón),
"datos_que_faltan":[string] (lo que falta registrar para asesorar mejor)}
Reglas: entre 5 y 9 acciones ordenadas por prioridad. Usa solo los datos que te paso; no inventes cifras; si estimas, dilo ("aprox."). Para liquidar, propone descuento razonable sin vender bajo el costo salvo que el producto lleve más de un año sin venderse. Considera la caja y la deuda antes de recomendar comprar. Escribe en español de Perú, simple y sin tecnicismos.`;
  const redondear = v => Array.isArray(v) ? v.map(redondear) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => [k, redondear(x)])) : typeof v === 'number' ? Math.round(v * 100) / 100 : v;
  app.get('/api/rendimiento/consultor', authAdmin, mRend, async (req, res) => {
    try {
      if (!gastosMensuales.consultas) return res.json({ consultas: [] });
      if (req.query.id) { const [c] = await gastosMensuales.consultas(+req.query.id); return c ? res.json(c) : res.status(404).json({ error: 'No existe' }); }
      res.json({ consultas: await gastosMensuales.consultas() });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post('/api/rendimiento/consultor', authAdmin, mRend, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro puede pedir una consulta' });
      if (!gastosMensuales.consultarIA) return res.status(501).json({ error: 'Actualiza modulos/gastos.js' });
      const b = req.body || {}, pregunta = String(b.pregunta || '').slice(0, 500);
      const [t, ctx] = await Promise.all([armarTablero(), gastosMensuales.contextoConsultor()]);
      const excl = b.excluidos && typeof b.excluidos === 'object' ? b.excluidos : {};
      const mesesEx = new Set(Array.isArray(excl.mes) ? excl.mes : []);
      const emp = {};
      for (const [g, D] of Object.entries(t.detalle)) {
        emp[EMPRESAS_BI[g]] = {
          meses: D.meses.filter(m => !mesesEx.has(m.mes)).map(m => ({ mes: m.mes + (m.en_curso ? ' (en curso, día ' + t.dia + ' de ' + t.dias_mes + ')' : ''), ventas: m.ventas,
            margen_pct: m.base_neta > 0 ? Math.round(m.margen_neto / m.base_neta * 1000) / 10 : null, compras: m.compras, cobrado: m.ingresos, gastos: m.gastos, utilidad: m.utilidad, promocion: m.promo })),
          dinero_en_cuentas: D.dinero, fecha_saldos: D.saldo_fecha, gastos_fijos_mes: D.fijos_mes, prestamo_neto_con_la_otra_empresa: D.prestamo_neto,
          tarjetas: D.tarjetas, mercaderia_en_camino: D.en_camino, por_cobrar_total: D.por_cobrar_total,
          bancos_90_dias: D.bancos ? { por_tipo: D.bancos.categorias, ultimos_estados: D.bancos.estados } : null };
      }
      const cats = {};
      (t.gastos.por_categoria || []).filter(r => r.mes >= mesMenos(t.mes, 3)).forEach(r => { const k = EMPRESAS_BI[r.company_id] || 'Sin empresa'; cats[k] = cats[k] || {}; cats[k][r.categoria] = Math.round(((cats[k][r.categoria] || 0) + (+r.total || 0)) * 100) / 100; });
      const datos = redondear({ hoy: t.hoy, ajustes: t.cfg, indicadores_tablero: b.kpis || null, excluidos: excl, empresas: emp,
        gastos_por_categoria_ultimos_3_meses: cats, tipo_de_cambio: t.tipo_cambio && t.tipo_cambio.valor, ...ctx });
      const prompt = PROMPT_CONSULTOR + (pregunta ? `\n\nAdemás, el usuario pregunta: "${pregunta}". Responde a eso dentro del resumen y las acciones.` : '') + '\n\nDATOS:\n' + JSON.stringify(datos);
      const r = await gastosMensuales.consultarIA(prompt);
      const id = await gastosMensuales.guardarConsulta({ creado_por: (req.admin && (req.admin.usuario || req.admin.nombre || req.admin.email)) || '', ia: r.ia, pregunta, resultado: r.datos });
      res.json({ id, ia: r.ia, pregunta, resultado: r.datos });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.put('/api/rendimiento/tablero-config', authAdmin, mRend, async (req, res) => {
    try {
      if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro cambia los ajustes del tablero' });
      res.json({ ok: true, cfg: await gastosMensuales.guardarCfgTablero(req.body || {}) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  return { _test: { calcularRendimiento, detalleTablero } };
};
