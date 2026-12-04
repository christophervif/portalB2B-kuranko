// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Bikes a pedido (bikes.kuranko.pe)
//  Tienda pública multimarca de bicicletas a pedido + panel de administración.
//
//  · Página pública: public/bikes.html (se sirve en "/" cuando el dominio es
//    bikes.kuranko.pe; ver index.js). También en /bikes.html para probar.
//  · Panel: public/bikes-admin.html (iframe "bikes-frame" en admin.html),
//    permiso 'bikes'. Las reglas de precio solo las cambia el maestro.
//  · Datos en la base del PORTAL (no toca el ERP, que es solo lectura):
//      bk_skus      una fila por SKU (marca+modelo+montaje+talla+color)
//      bk_config    reglas de precio/entrega (JSON)
//      bk_reservas  reservas de clientes (precio congelado al reservar)
//      bk_imports   historial de cargas de Excel
//  · El COSTO nunca sale en los endpoints públicos: el precio se calcula aquí.
//
//  Variables (opcionales): BIKES_EMAIL (aviso interno, def. info@kuranko.pe,ventas@kuranko.pe),
//  BIKES_GA_ID (Google Analytics 4, ej. G-XXXX), BIKES_META_PIXEL (ID del píxel de Meta),
//  BIKES_WHATSAPP (def. 51963358335), BIKES_GEMINI_MODEL (opcional; si falla se prueban otros y el que sugiera Google),
//  RESEND_API_KEY / RESEND_FROM (mismo correo que el resto del portal),
//  GEMINI_API_KEY (la misma de Importaciones; solo para leer Excel raros).
// ═══════════════════════════════════════════════════════════════════════════

const ESTADOS_SKU = ['A pedido', 'Pre-orden', 'Stock Lima'];
// Sin límite: stock -1, o 0 en una bici a pedido/pre-orden (se pide a la marca). Solo «Stock Lima» o un cupo > 0 limita.
const sinLimite = s => num(s.stock) < 0 || (num(s.stock) === 0 && s.estado !== 'Stock Lima');
// Pre-owned: cada SKU es una bici física en Lima (por defecto 1 unidad). Se vende tal cual: sin importación ni envío en grupo,
// su costo es lo que pagó Kuranko (ya en Perú) y el descuento puede bajar del margen mínimo, incluso a pérdida.
const esUsado = md => !!md && md.etiqueta === 'usado';
const unidadesUsado = s => Math.max(1, num(s.stock), num(s.stock_kuranko));
const CATEGORIAS = ['MTB', 'XC', 'Trail', 'Enduro', 'Downhill', 'Dirt / Pump', 'E-MTB', 'Gravel', 'Ruta', 'Urbana', 'Niños'];
const ESTADOS_RESERVA = ['Nueva', 'Confirmada con marca', 'Adelanto pagado', 'En tránsito', 'En Lima', 'Entregada', 'Cancelada'];
const MARCAS_BASE = ['Mondraker', 'Forestal', 'Atherton', 'Thömus', 'Crestline', 'Forbidden', 'Megamo', 'Steppenwolf', 'Revel'];
const TALLAS_ORDEN = ['XXS', 'XS', 'S', 'S/M', 'M', 'M/L', 'L', 'L/XL', 'XL', 'XXL', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6'];

const REGLAS_BASE = {
  tc_modo: 'auto',            // 'auto' = mercado + recargo · 'manual' = valores fijos
  recargo_usd: 1, recargo_eur: 1.5,
  tc_usd_manual: 3.49, tc_eur_manual: 4.20,
  // Calibrado con importaciones reales de Mondraker (Compras): aéreo IMP-73 y IMP-82, marítimo IMP-70.
  // Aéreo: (EXW + seguro + flete por bici) + ad valorem. Ej. Summum R: (2931+564)×1.06 ≈ US$ 3,706 real.
  // Marítimo: el flete es barato, pero el envío tiene gastos fijos (pick up, EUR.1, almacén, agente, visto bueno,
  // transporte…) que se reparten entre las bicis del envío; las e-bikes además pagan recargo IMO (baterías).
  flete_maritimo: 35, flete_aereo: 540,    // US$ por bici
  mar_fijos_envio: 1250, mar_bicis_envio: 7, mar_exw_ref: 3300, imo_envio: 200,
  // IMP-70 desglosado: el retiro de almacén (US$ 826 con IGV ≈ 700 sin IGV por 181.6 kg ≈ 3.85 US$/kg) depende del peso bruto
  // (bici + caja + su parte del pallet); el resto (pick up 120, EUR.1 150, handling, desconsolidación, agente, operativos,
  // transporte, visto bueno ≈ 390 sin IGV) es fijo por envío. Reemplaza a mar_fijos_envio.
  mar_fijos: 660, mar_almacen_kg: 3.85, peso_caja_kg: 6, peso_pallet_kg: 25, bicis_pallet: 6, peso_ref: 16, peso_ref_ebike: 25,
  // Orígenes: cada marca puede despachar desde otro lugar (UE, Reino Unido, EE. UU., Taiwán…) con su propia logística,
  // ad valorem (según tratado y certificado de origen) y días de tránsito. Lo que se deja vacío usa los valores generales.
  origenes: {
    // E-bikes fabricadas en la UE (ej. Mondraker) entran con EUR.1 y el TLC Perú-UE: ad valorem 0 (IMP-70: Crafty sin A/V).
    // Las bicis sin motor de Mondraker sí pagan 6% (no califican como origen UE).
    'Europa (UE)': { arancel_ebike: 0 },
    'Reino Unido': {},
    'Estados Unidos': { mar_min: 25, mar_max: 40, aereo_min: 5, aereo_max: 10 },
    'Taiwán': { mar_min: 40, mar_max: 55 }
  },
  marca_origen: { Mondraker: 'Europa (UE)' }, // { Marca: 'Estados Unidos' } · sin asignar = valores generales // US$ sin IGV por envío marítimo · bicis que comparten un envío · recargo IMO por envío con e-bikes
  seguro: 1.75, arancel: 6, arancel_ebike: 6, aduana: 0, // % seguro · % ad valorem bicis (8712: 6%) y e-bikes (8711.60: 6%, salvo origen con tratado) · otros gastos US$ por bici
  // Cuadros / framesets (8714.91.00.00 «Cuadros y horquillas, y sus partes»): ad valorem 0% en el Arancel de Perú.
  // Se detectan por «frame», «frameset» o «cuadro» en el modelo o el montaje (ej. Kavenz VHP X FRAME, Mondraker FRAMESET ANARK XR).
  arancel_cuadro: 0,
  // IGV 16% + IPM 2% y percepción 3.5% de la importación son crédito fiscal: no van al costo
  igv: 18, adelanto: 30,                   // %
  margen_defecto: 25,
  // Cómo se calcula el precio de cada marca: 'costo' = costo + flete + aduana + margen;
  // 'pvp' = PVP sugerido de la marca × factor (IGV incluido), como hoy con Mondraker (× 1.03).
  modos: { Mondraker: 'pvp' }, factores_pvp: { Mondraker: 1.03 }, factor_pvp_defecto: 1.03,
  margenes: { Mondraker: 24, Forestal: 22, Atherton: 22, 'Thömus': 22, Crestline: 25, Forbidden: 23, Megamo: 26, Steppenwolf: 26, Revel: 23 },
  aereo_activo: true,
  // Envíos: aéreo solo si el precio final (marítimo) no pasa este tope en US$ y la marca lo acepta. Las e-bikes no vuelan (baterías).
  aereo_max_usd: 6000, aereo_marcas: {},
  // E-bikes por aéreo: solo marcas que lo aceptan (ej. BH lo ofrece; baterías como carga peligrosa) con su propio flete por e-bike
  aereo_ebike_marcas: {}, flete_aereo_ebike: 900,
  // E-bikes por mar: envío individual (flete_unidad) si el margen queda ≥ margen_minimo; si no, envío en grupo (flete_grupo, mínimo grupo_min unidades por marca).
  flete_unidad: 650, flete_grupo: 300, grupo_min: 3, margen_minimo: 20,
  armado_pen: 150, // armado y ajuste en el taller (S/ con IGV); en provincia no se arma y ese dinero cubre el envío

  // Cuotas sin intereses con tarjeta: % que cobra el banco por número de cuotas (lo asume Kuranko si el margen sigue ≥ margen_minimo)
  cuotas: { 3: 5, 6: 7, 9: 9, 12: 11 },
  tarjeta_pct: 4.3, // comisión del link de pago / POS cuando pagan al contado con tarjeta
  cuotas_bancos: 'BBVA, Scotiabank y Diners Club',
  // Powerpay: acepta cualquier tarjeta de crédito; a Kuranko le cobra un % fijo y al cliente le cobra su propio interés
  powerpay_pct: 5,
  // Los costos de importación son aproximados: el margen se muestra como rango con flete/seguro/aduana ± este % y el TC ± 2%
  variacion_costos: 25,
  // Tienda: mostrar solo modelos con ficha completa (foto + descripción + especificaciones)
  solo_completos: true,
  moneda_principal: 'USD', // 'USD' = precios en dólares (saldo fijo en US$) con soles al lado; 'PEN' = en soles
  prep: 7, mar_min: 45, mar_max: 60, aereo_min: 10, aereo_max: 16, aduana_min: 4, aduana_max: 8, lima_min: 2, lima_max: 4,
  validez_horas: 48,
  // ── Logística por marca (v4). Montos en US$ sin IGV. Ver calcRuta(). ──
  // Si traer una unidad sola sube el precio más de este % frente a traerla con el envío lleno, solo se ofrece en grupo (editable por marca)
  tope_grupo: 15,
  // Operadores: lo que cobran en Lima (desaduanaje, almacén, agente…). Se cargan una vez y sirven para todas las marcas.
  operadores: {
    'dhl-express': { nombre: 'DHL Express', modo: 'courier', lima: [{ c: 'Nacionalización DHL', usd: 164, por: 'envio' }], nota: 'Tarifa DHL Express Aduanas. Almacenaje solo si pasa 3 días libres: 9 × días + 0.24 × kg × días.' },
    'ups-courier': { nombre: 'UPS (courier)', modo: 'courier', lima: [{ c: 'Desaduanaje UPS', usd: 295, por: 'envio' }, { c: 'Almacén', usd: 76, por: 'envio' }], nota: 'Supuesto: mismos montos que la carga aérea UPS de IMP-73. Confirmar con un recibo de courier UPS.' },
    'ups-scs': { nombre: 'UPS SCS (carga aérea)', modo: 'aereo', lima: [{ c: 'Desaduanaje UPS (agente)', usd: 295, por: 'envio' }, { c: 'Almacén depósito temporal', usd: 76, por: 'envio' }], nota: 'Real IMP-73: desaduanaje US$ 348 con IGV, almacén US$ 90 con IGV (volante 35572).' },
    'dhl-gf': { nombre: 'DHL Global Forwarding (carga aérea)', modo: 'aereo', lima: [{ c: 'Desaduanaje / agente', usd: 295, por: 'envio' }, { c: 'Depósito temporal (por kg)', usd: 150, por: 'envio' }], nota: 'Por confirmar: la cotización SPOT_MAD_182049 es CPT aeropuerto Lima (no incluye Lima). Montos de referencia.' },
    'agente-maritimo': { nombre: 'Agente marítimo (IMP-70)', modo: 'maritimo', lima: [{ c: 'Handling', usd: 30, por: 'envio' }, { c: 'Desconsolidación', usd: 30, por: 'envio' }, { c: 'Retiro de almacén', usd: 700, por: 'envio' },
      { c: 'Comisión agente de aduana', usd: 100, por: 'envio' }, { c: 'Gastos operativos', usd: 30, por: 'envio' }, { c: 'Transporte local', usd: 90, por: 'envio' }, { c: 'Visto bueno', usd: 110, por: 'envio' }], nota: 'Real IMP-70 (7 bicis, 181.6 kg), montos sin IGV.' }
  },
  // Ficha de cada marca: país, preparación (días) y rutas. flete = hasta Perú por unidad (vacío = no trae ese tipo). seguro en el peor caso (1.75%).
  logistica: {
    Mondraker: { pais: 'España', prep: [7, 7], rutas: [
      { id: 'mon-mar', modo: 'maritimo', op: 'agente-maritimo', activo: true, flete: { bici: 0, cuadro: 0, ebike: 0 }, unidades: 7, seguro: 1.75, eur1: 150, libera: { bici: 0, cuadro: 0, ebike: 100 },
        costos: [{ c: 'Flete marítimo', usd: 220, donde: 'origen', por: 'envio' }, { c: 'Pick up', usd: 120, donde: 'origen', por: 'envio' }, { c: 'Recargo IMO (baterías)', usd: 200, donde: 'origen', por: 'envio', solo: 'ebike' }],
        dias: [45, 60], aduana: [4, 8], nota: 'Real IMP-70.' },
      { id: 'mon-ups', modo: 'aereo', op: 'ups-scs', activo: true, flete: { bici: 564, cuadro: 250, ebike: '' }, unidades: 3, seguro: 1.75, eur1: 0, libera: { bici: 0, cuadro: 0, ebike: 0 }, costos: [],
        dias: [7, 12], aduana: [2, 4], nota: 'Real IMP-73 (Summum R 28.1 kg): flete US$ 564. Cuadro estimado.' },
      { id: 'mon-dhl-eb', modo: 'aereo', op: 'dhl-gf', activo: true, flete: { bici: '', cuadro: '', ebike: 357 }, unidades: 6, seguro: 1.75, eur1: 150, libera: { bici: 0, cuadro: 0, ebike: 100 },
        costos: [{ c: 'Fijos DHL del envío (admin., exportación, carga peligrosa, energía)', usd: 204, donde: 'origen', por: 'envio' }],
        dias: [4, 7], aduana: [3, 6], nota: 'Cotización DHL SPOT_MAD_182049: pallet de 6 e-bikes €2,090.76 (492 kg cobrables). €182 fijos + €3.88/kg.' },
      { id: 'mon-dhlx', modo: 'courier', op: 'dhl-express', activo: false, flete: { bici: '', cuadro: '', ebike: '' }, unidades: 1, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [3, 6], aduana: [1, 3], nota: 'Falta cotización de DHL Express desde Mondraker.' }
    ] },
    Kavenz: { pais: 'Alemania', prep: [70, 84], rutas: [
      { id: 'kav-dhl', modo: 'courier', op: 'dhl-express', activo: true, flete: { bici: '', cuadro: 112, ebike: '' }, no: ['Pinion'], unidades: 1, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [3, 6], aduana: [1, 3], nota: 'Kavenz: €100 por DHL (no lleva cuadros con Pinion).' },
      { id: 'kav-ups', modo: 'courier', op: 'ups-courier', activo: true, flete: { bici: '', cuadro: 269, ebike: '' }, unidades: 1, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [3, 6], aduana: [2, 4], nota: 'Kavenz: €240 por UPS (también con Pinion).' },
      { id: 'kav-mar', modo: 'maritimo', op: 'agente-maritimo', activo: false, flete: { bici: '', cuadro: 0, ebike: '' }, unidades: 15, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [45, 60], aduana: [4, 8], nota: 'Mínimo 1 pallet (hasta 15 cuadros). Precio a pedir.' }
    ] },
    Zerode: { pais: 'Nueva Zelanda', prep: [14, 21], rutas: [
      { id: 'zrd-cou', modo: 'courier', op: 'dhl-express', activo: true, flete: { bici: 568, cuadro: 398, ebike: '' }, unidades: 1, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [7, 7], aduana: [2, 2], nota: 'Zerode: NZ$ 900–1,100 bici completa, NZ$ 700 frameset (≈ 0.568 US$/NZ$: 0.56 + 1.5%). Operador a confirmar.' },
      { id: 'zrd-mar', modo: 'maritimo', op: 'agente-maritimo', activo: false, flete: { bici: 0, cuadro: 0, ebike: '' }, unidades: 10, seguro: 1.75, eur1: 0, libera: {}, costos: [], dias: [30, 45], aduana: [4, 8], nota: 'Zerode solo lo usa desde 10 bicis o 20 cuadros. Precio a pedir.' }
    ] }
  },
  extras: [
    { id: 'armado', nombre: 'Armado, ajuste de suspensión y fitting básico', precio: 0, incluido: true },
    { id: 'pedales', nombre: 'Pedales de plataforma', precio: 190 },
    { id: 'mant', nombre: 'Mantenimiento prepagado 12 meses (3 servicios)', precio: 450 }
  ]
};

// ── Fotos optimizadas (opcional) ─────────────────────────────────────────────
// Con «sharp» instalado las fotos se reducen al tamaño en que se muestran y se envían en WebP.
// Sin él, todo sigue funcionando con las fotos originales.
let sharp = null;
try { sharp = require('sharp'); sharp.cache(false); sharp.concurrency(2); }
catch (e) { console.warn('[bikes] sharp no instalado: las fotos se sirven originales (npm i sharp)'); }
const ANCHOS_IMG = [160, 480, 960, 1400];
const ANCHO_FOTO_PAGINA = { hero: 960, taller: 960, taller2: 960, asesor: 160 };
async function optimizarImg(buf, w, webp) {
  const t = sharp(buf, { failOn: 'none' }).rotate().resize({ width: w, withoutEnlargement: true });
  return webp ? { buf: await t.webp({ quality: 78 }).toBuffer(), tipo: 'image/webp' }
    : { buf: await t.jpeg({ quality: 80, mozjpeg: true }).toBuffer(), tipo: 'image/jpeg' };
}

// ── Utilidades puras ──────────────────────────────────────────────────────────
const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const ceil10 = x => Math.ceil(x / 10) * 10;
const horaLima = ts => ts ? new Date(Number(ts) * 1000).toLocaleString('sv-SE', { timeZone: 'America/Lima' }).slice(0, 16) : '';
const hoyLima = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
function sumarDias(iso, d) { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); }
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const slug = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const escH = t => String(t == null ? '' : t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const soles = n => 'S/ ' + Math.round(n).toLocaleString('es-PE');

function mezclarReglas(guardadas) {
  const g = guardadas || {};
  const r = { ...REGLAS_BASE, ...g, margenes: { ...REGLAS_BASE.margenes, ...(g.margenes || {}) },
    modos: { ...REGLAS_BASE.modos, ...(g.modos || {}) }, cuotas: g.cuotas && typeof g.cuotas === 'object' ? g.cuotas : REGLAS_BASE.cuotas, aereo_marcas: { ...(g.aereo_marcas || {}) }, aereo_ebike_marcas: { ...(g.aereo_ebike_marcas || {}) }, factores_pvp: { ...REGLAS_BASE.factores_pvp, ...(g.factores_pvp || {}) } };
  if (!Array.isArray(r.extras)) r.extras = REGLAS_BASE.extras;
  r.origenes = { ...REGLAS_BASE.origenes, ...(g.origenes || {}) }; r.marca_origen = { ...REGLAS_BASE.marca_origen, ...(g.marca_origen || {}) };
  r.operadores = { ...REGLAS_BASE.operadores, ...(g.operadores || {}) }; r.logistica = { ...REGLAS_BASE.logistica, ...(g.logistica || {}) }; // v4: lo guardado manda por marca / operador
  if (r.moneda_principal !== 'PEN') r.moneda_principal = 'USD';
  return r;
}

// Reglas con la logística del origen de la marca (si tiene uno asignado). Idempotente.
const CLAVES_ORIGEN = ['flete_aereo', 'flete_aereo_ebike', 'flete_maritimo', 'mar_fijos', 'mar_almacen_kg', 'mar_fijos_envio', 'mar_bicis_envio', 'mar_exw_ref', 'imo_envio', 'seguro', 'arancel', 'arancel_ebike', 'arancel_cuadro', 'aduana', 'prep', 'mar_min', 'mar_max', 'aereo_min', 'aereo_max', 'aduana_min', 'aduana_max'];
function reglasMarca(R, marca) {
  if (R._origen !== undefined) return R;
  const o = (R.origenes || {})[(R.marca_origen || {})[marca]] || {};
  const x = { ...R, _origen: (R.marca_origen || {})[marca] || '' };
  for (const k of CLAVES_ORIGEN) if (o[k] !== undefined && o[k] !== null && o[k] !== '' && isFinite(+o[k])) x[k] = +o[k];
  return x;
}
// Precio final en soles (IGV incluido) de un SKU para un tipo de envío.
// tc = { usd, eur } en soles (ya con recargo). Devuelve también el desglose (solo admin).
function calcularPrecio(sku, envio, R, tc, margenForzado = null) {
  { const x = precioLogistica(sku, envio, R, tc, margenForzado); if (x) return x; } // marca con ficha de logística (v4)
  R = reglasMarca(R, sku.marca);
  // Precio final: en dólares redondeado a US$ 5 (moneda principal USD) o en soles redondeado a S/ 10
  const fin = usdx => R.moneda_principal === 'PEN' ? ceil10(usdx * tc.usd) : Math.round(Math.ceil(usdx / 5) * 5 * tc.usd);
  const lima = sku.estado === 'Stock Lima';
  const costoUSD = sku.moneda === 'EUR' ? num(sku.costo) * tc.eur / tc.usd : num(sku.costo);
  const ebike = esEbike(sku), aereo = envio === 'aereo';
  const yaPuesto = !!num(sku.costo_puesto); // costo ya puesto en Perú (sin IGV): no se suma importación
  const flete = lima || yaPuesto ? 0 : num(aereo ? (ebike && R.flete_aereo_ebike != null ? R.flete_aereo_ebike : R.flete_aereo) : R.flete_maritimo);
  const av = yaPuesto ? 0 : num(ebike && R.arancel_ebike != null ? R.arancel_ebike : !ebike && esCuadro(sku) && R.arancel_cuadro != null ? R.arancel_cuadro : R.arancel) / 100;
  // Gastos fijos del envío marítimo repartidos por bici; el recargo IMO de las e-bikes se reparte entre las e-bikes del envío
  const nEnv = Math.max(1, num(R.mar_bicis_envio) || 1);
  // Reparto como en el cotizador: 40% igual por bici y 60% según su valor (una bici cara absorbe más que una barata)
  const pesoValor = num(R.mar_exw_ref) > 0 ? 0.4 + 0.6 * costoUSD / num(R.mar_exw_ref) : 1;
  // Peso bruto para el almacén: peso de la bici (Excel o ficha; si no, referencial) + caja + su parte del pallet
  const pesoBici = (String(sku.peso || sku._peso_ficha || '').match(/\d+(?:[.,]\d+)?/) || [])[0];
  const pesoNeto = pesoBici ? +String(pesoBici).replace(',', '.') : num(ebike ? R.peso_ref_ebike : R.peso_ref) || 16;
  const pesoBruto = pesoNeto + num(R.peso_caja_kg ?? 8) + num(R.peso_pallet_kg ?? 25) / Math.max(1, num(R.bicis_pallet) || 6);
  const almacen = lima || yaPuesto || aereo ? 0 : pesoBruto * num(R.mar_almacen_kg ?? 3.85);
  const fijoEnvio = R.mar_fijos != null ? num(R.mar_fijos) : num(R.mar_fijos_envio);
  const fijos = lima || yaPuesto ? 0 : num(R.aduana) + (aereo ? 0 : fijoEnvio / nEnv * pesoValor + almacen + (ebike ? num(R.imo_envio) / (envio === 'grupo' ? Math.max(1, num(R.grupo_min) || 1) : 1) : 0));
  const igv = 1 + num(R.igv) / 100;
  const armado = num(R.armado_pen ?? 150) / igv / tc.usd; // S/ 150 con IGV → US$ sin IGV (así ganancia con IGV = precio − costo con IGV)
  const puesto = (costoUSD * (1 + (yaPuesto ? 0 : num(R.seguro)) / 100) + flete) * (1 + av) + fijos + armado;
  const modo = num(sku.pvp) > 0 ? 'pvp' : 'costo'; // con PVP siempre PVP × factor (precio mínimo); sin PVP, costo + margen de la marca
  let pen;
  if (margenForzado != null) {
    pen = fin(puesto / (1 - margenForzado / 100) * igv);
  } else if (num(sku.pvp) > 0) {
    // Con PVP de la marca: precio = PVP × factor (es el precio mínimo; si no deja el margen mínimo neto sobre el costo, sube en opcionesEnvio)
    // PVP de la marca × factor = precio final con IGV (igual para marítimo y aéreo).
    const f = num(R.factores_pvp && R.factores_pvp[sku.marca] != null ? R.factores_pvp[sku.marca] : R.factor_pvp_defecto) || 1;
    const pvpUSD = sku.moneda === 'EUR' ? num(sku.pvp) * tc.eur / tc.usd : num(sku.pvp);
    // Aéreo/courier: mismo PVP × factor; si el flete más caro deja el margen bajo el mínimo, el precio mínimo lo sube (opcionesEnvio)
    pen = fin(pvpUSD * f);
  } else {
    const m = Math.min(90, num(R.margenes && R.margenes[sku.marca] != null ? R.margenes[sku.marca] : R.margen_defecto)) / 100;
    pen = fin(puesto / (1 - m) * igv);
  }
  const sinIGV = pen / igv / tc.usd;
  const ganancia = sinIGV - puesto;
  // Rango de margen: logística (todo lo que no es el costo de la bici) ± variacion_costos, y el costo de la bici ± 2% por tipo de cambio
  const v = num(R.variacion_costos ?? 25) / 100, logist = puesto - costoUSD - armado;
  const mg = pu => sinIGV > 0 ? (sinIGV - pu) / sinIGV * 100 : 0;
  const margen_bajo = mg(costoUSD * 1.02 + logist * (1 + v) + armado), margen_alto = mg(costoUSD * 0.98 + logist * Math.max(0, 1 - v) + armado);
  const cw = costoUSD * 1.02 + logist * (1 + v) + armado; // costo en el peor caso (para el precio mínimo)
  return { pen, cw, armado, almacen, peso_bruto: Math.round(pesoBruto * 10) / 10, peso_ref: !pesoBici, usd: pen / tc.usd, costoUSD, flete, fijos, av: av * 100, puesto, margen: sinIGV > 0 ? ganancia / sinIGV * 100 : 0, ganancia, margen_bajo, margen_alto, modo: margenForzado != null ? 'minimo' : modo === 'pvp' && num(sku.pvp) > 0 ? 'pvp' : 'costo' };
}

// Ficha completa = al menos una foto, descripción y especificaciones
function fichaCompleta(md = {}, skus = []) {
  const falta = [];
  if (!((md.imgs || []).length || skus.some(s => s.url_imagen))) falta.push('foto');
  if (!String(md.desc || '').trim()) falta.push('descripción');
  if (!(md.specs || []).length) falta.push('especificaciones');
  return falta;
}

// Opciones de envío de un SKU (lo que ve el cliente). mod = ajustes del modelo { aereo: 'auto'|'si'|'no' }.
// Motor de e-bike: torque (Nm), velocidad asistida (km/h) y batería (Wh). Lo escrito a mano en el editor manda («-» = no mostrar);
// si no, se busca en el texto del motor, las especificaciones (motor / batería) y la descripción.
function datosMotor(motor, specs, desc, d = {}) {
  const sp = (specs || []).filter(x => /motor|drive|bater|battery|akku|unidad motriz/i.test(x.k)).map(x => x.v).join(' · ');
  const txt = [motor, sp, desc].filter(Boolean).join(' · ');
  const auto = { mnm: +((txt.match(/(\d{2,3})\s*N\.?m\b/i) || [])[1] || 0), mkmh: +((txt.match(/(\d{2})\s*km\s*\/\s*h/i) || [])[1] || 0), mwh: +((txt.match(/(\d{3,4})\s*Wh\b/i) || [])[1] || 0) };
  const out = {};
  for (const [k, c] of [['mnm', 'motor_nm'], ['mkmh', 'motor_kmh'], ['mwh', 'bateria_wh']]) { const v = String(d[c] ?? '').trim(); const n = v === '-' ? 0 : num(v) || auto[k]; if (n > 0) out[k] = n; }
  return out;
}
// Nombre del motor sin la velocidad ni la batería (se muestran aparte): «Bosch Performance Line CX (25Km/h) · 800 Wh» → «Bosch Performance Line CX»
// Categoría → slug de URL: «E-MTB» → e-mtb, «Cross Country» → cross-country (igual que en la tienda)
const slugCat = c => String(c || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const limpiarMotor = t => String(t || '').replace(/\s*\(\s*\d{2}\s*km\s*\/\s*h\s*\)/ig, '').replace(/\s*[·,]\s*\d{3,4}\s*Wh\b/ig, '').replace(/\s{2,}/g, ' ').trim();
const esEbike = s => s.categoria === 'E-MTB' || !!(s.motor && String(s.motor).trim());
// Cuadro o frameset (sin bici completa): «frame», «frameset», «cuadro» o «rahmen» en el modelo o el montaje
const esCuadro = s => /\b(frame|frameset|frame ?kit|cuadro|rahmen(set)?)\b/i.test(String(s.modelo || '') + ' ' + String(s.montaje || ''));

// ── Opciones sin costo del modelo (texto del panel → JSON) ───────────────────
// Una por línea: «Grupo {palabra}: valor [S,M] !{225|Pinion} "nota"*, valor2, …»
//   {palabra} tras el grupo = el grupo solo se muestra si el montaje la contiene (ej. bielas solo con Pinion)
//   [tallas] = recomendado para esas tallas · * = recomendado por defecto
//   !{a|b}   = no disponible si el montaje contiene «a» o «b» (ej. dropout +0 no va con 225 ni con Pinion)
//   "nota"   = texto corto que se muestra bajo el valor (ej. "corto y ágil")
function partirValores(txt) { // separa por comas que no estén dentro de [], {} ni comillas
  const out = []; let cur = '', prof = 0, com = false;
  for (const ch of String(txt)) {
    if (ch === '"' || ch === '“' || ch === '”') com = !com;
    else if (!com && (ch === '[' || ch === '{')) prof++;
    else if (!com && (ch === ']' || ch === '}')) prof = Math.max(0, prof - 1);
    if (ch === ',' && !prof && !com) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map(v => v.trim()).filter(Boolean);
}
function parsearOpciones(texto) {
  return String(texto || '').split('\n').map(l => l.trim()).filter(l => l.includes(':')).slice(0, 4).map(l => {
    const i = l.indexOf(':');
    let g = l.slice(0, i).trim(); const si = (g.match(/\{([^}]+)\}/) || [])[1]; g = g.replace(/\{[^}]*\}/, '').trim().slice(0, 40);
    const rec = {}, no = {}, txt = {}; let d = null;
    const v = partirValores(l.slice(i + 1)).slice(0, 8).map(x => {
      let t = x;
      const nota = (t.match(/["“]([^"”]*)["”]/) || [])[1]; t = t.replace(/["“][^"”]*["”]/, ' ');
      const ex = (t.match(/!\s*\{([^}]+)\}/) || [])[1]; t = t.replace(/!\s*\{[^}]*\}/, ' ');
      const tl = (t.match(/\[([^\]]+)\]/) || [])[1]; t = t.replace(/\[[^\]]*\]/, ' ');
      t = t.replace(/\s+/g, ' ').trim(); const def = t.endsWith('*'); t = t.replace(/\*$/, '').trim().slice(0, 40);
      if (def) d = t;
      if (tl) rec[t] = tl.split(/[,\s]+/).map(z => z.trim().toUpperCase()).filter(Boolean);
      if (ex) no[t] = ex.split('|').map(z => z.trim().slice(0, 30)).filter(Boolean);
      if (nota && nota.trim()) txt[t] = nota.trim().slice(0, 90);
      return t;
    }).filter(Boolean);
    return { g, v, ...(si ? { si: si.trim().slice(0, 30) } : {}), ...(d ? { d } : {}), ...(Object.keys(rec).length ? { rec } : {}),
      ...(Object.keys(no).length ? { no } : {}), ...(Object.keys(txt).length ? { txt } : {}) };
  }).filter(o => o.g && o.v.length > 1);
}
// ¿El valor está disponible con este montaje? (regla !{…})
const opcionPermitida = (o, v, montaje) => !((o.no || {})[v] || []).some(w => String(montaje || '').toLowerCase().includes(String(w).toLowerCase()));
// Notas del montaje: «valor: nota [URL de foto]» por línea (ej. «Trail 185: recorrido más corto, más reactiva»). Se muestran bajo ese valor en la ficha;
// con foto, el botón lleva la miniatura. Si la clave es el nombre de un grupo (ej. «Bielas»), la nota y la foto van como tarjeta bajo el título del grupo.
function parsearNotas(texto) {
  return String(texto || '').split('\n').map(l => l.trim()).filter(l => l.includes(':')).slice(0, 16).map(l => {
    const i = l.indexOf(':'); let t = l.slice(i + 1).trim();
    const img = (t.match(/https?:\/\/\S+/) || [])[0] || ''; t = t.replace(/https?:\/\/\S+/, '').replace(/\s{2,}/g, ' ').replace(/[\s·|-]+$/, '').trim(); // una foto opcional: la URL en la misma línea
    return { k: l.slice(0, i).trim().slice(0, 60), t: t.slice(0, 140), ...(img ? { img: img.slice(0, 500) } : {}) };
  }).filter(n => n.k && (n.t || n.img));
}
// Precio final redondeado igual que calcularPrecio (US$ 5 o S/ 10), a partir de un valor en US$ con IGV
const finPrecio = (usdx, R, tc) => R.moneda_principal === 'PEN' ? ceil10(usdx * tc.usd) : Math.round(Math.ceil(usdx / 5) * 5 * tc.usd);
// Marítimo: cuántas bicis deben compartir el envío para que, con este precio, el margen en el peor caso no baje del mínimo.
// Los gastos fijos del envío se reparten entre las bicis; el almacén va por peso de cada bici. Se muestra al cliente para animar a traer 2 o más.
// En e-bikes el recargo IMO (baterías) también se reparte entre las bicis del envío.
function bicisMinimas(sku, R, tc, precio, p0, envio = 'maritimo') {
  const igv = 1 + num(R.igv) / 100, sinI = precio / igv / tc.usd, L = p0.pen / igv / tc.usd, min = num(R.margen_minimo) / 100;
  for (let n = 1; n <= 12; n++) { const p = calcularPrecio(sku, envio === 'maritimo' ? 'maritimo' : 'grupo', { ...R, mar_bicis_envio: n, grupo_min: n }, tc); if ((sinI - p.cw) / sinI >= min) return n; }
  return 13;
}
function opcionesEnvio(sku, R, tc, mod = {}, hoy = hoyLima()) {
  const MARCAS = R._marcas || {}, PREV = R._preventa || {};
  R = reglasMarca(R, sku.marca);
  const min = num(R.margen_minimo) / 100, igv = 1 + num(R.igv) / 100;
  // El margen siempre se mide contra el precio de lista (PVP × factor, o costo + margen si la marca no tiene PVP):
  // margen = (precio cobrado − comisión − costo) / precio de lista. Ej.: lista 40, costo 20, descuento 10 → (30 − 20) / 40 = 25%.
  // Precio mínimo para que, en el peor caso de costos y pagando la comisión f del medio de pago, quede el margen mínimo sobre la lista
  // Margen neto = (precio sin IGV × (1 − comisión) − costo) / precio sin IGV. Precio mínimo para que, en el peor caso de costos de esa opción
  // y pagando la comisión f del medio de pago, quede el margen mínimo: costo ÷ (1 − f − mínimo).
  const piso = (p, f) => 1 - f - min > 0.05 ? finPrecio(p.cw / (1 - f - min) * igv, R, tc) : Infinity;
  // Peso de la ficha (para el almacén del marítimo) y descuento vigente: el del modelo manda sobre el de la marca
  const usado = esUsado(mod);
  let skuP = sku._peso_ficha || sku.peso ? sku : { ...sku, _peso_ficha: (mod.datos || {}).peso || datosDeSpecs(mod.specs || []).peso || '' };
  if (usado) skuP = { ...skuP, estado: 'Stock Lima', costo_puesto: 1 }; // pre-owned: ya está en Lima y su costo ya es puesto
  const vig = (pct, hasta) => num(pct) > 0 && (!hasta || String(hasta) >= hoy) ? Math.min(usado ? 90 : 60, num(pct)) / 100 : 0;
  const dm = MARCAS[sku.marca] || {};
  const descM = num(mod.descuento) > 0 ? vig(mod.descuento, mod.descuento_hasta) : vig(dm.descuento, dm.descuento_hasta);
  const op = (k, forzado = null, dx = 0) => {
    const desc = 1 - (1 - descM) * (1 - dx); // descuento del modelo/marca, y encima el de preventa
    const p = calcularPrecio(skuP, k, R, tc, forzado);
    const lista = Math.max(p.pen, piso(p, 0));
    // Con descuento: el precio baja ese % de la lista, pero nunca por debajo del mínimo (margen mínimo sobre la lista en el peor caso)
    const base = usado ? (desc > 0 ? finPrecio(p.pen / tc.usd * (1 - desc), R, tc) : p.pen) // pre-owned: el descuento manda, aunque quede a pérdida
      : desc > 0 && !forzado ? Math.min(lista, Math.max(finPrecio(p.pen / tc.usd * (1 - desc), R, tc), piso(p, 0))) : lista;
    // Pre-owned: la comisión del banco / Powerpay / tarjeta se traslada tal cual (lo que entra a Kuranko es el precio de contado)
    const pisoX = usado ? (pp, f) => (1 - f > 0.05 ? finPrecio(base / tc.usd / (1 - f), R, tc) : Infinity) : piso;
    // Precio según cuántas cuotas elija: si la comisión del banco baja el margen del mínimo, el precio sube lo justo
    const cq = {}; let cu = 0;
    for (const [n, pct] of Object.entries(R.cuotas || {})) { const pn = Math.max(base, pisoX(p, num(pct) / 100)); if (isFinite(pn)) { cq[n] = pn; if (pn === base && +n > cu) cu = +n; } }
    const ppPct = num(R.powerpay_pct) / 100, ppP = ppPct > 0 ? Math.max(base, pisoX(p, ppPct)) : 0;
    const tjPct = num(R.tarjeta_pct) / 100, tjP = tjPct > 0 ? Math.max(base, pisoX(p, tjPct)) : 0; // contado con tarjeta
    const sinI = base / igv / tc.usd, L = p.pen / igv / tc.usd;
    return { k, p: base, f: p.f || calcularEntrega(sku, k, R, hoy), margen: sinI > 0 ? Math.round((sinI - p.puesto) / sinI * 1000) / 10 : 0, m0: p.margen,
      mb: sinI > 0 ? (sinI - p.cw) / sinI * 100 : 0, ma: sinI > 0 ? (sinI - (p.pen / igv / tc.usd) * (1 - p.margen_alto / 100)) / sinI * 100 : 0,
      cu, cq, pp: !!ppP, ...(ppP ? { ppp: ppP } : {}), ...(tjP ? { tj: tjP } : {}), ...(base > p.pen ? { sub: 1 } : {}),
      ...(usado ? { uso: 1 } : {}),
      ...(base < lista ? { pl: lista, dc: Math.round((1 - base / lista) * 100), ...(desc * 100 > Math.round((1 - base / lista) * 100) + 0.5 ? { dtope: 1 } : {}) } : {}),
      ...(p.nb != null ? (p.nb > 1 ? { nb: p.nb, g: 1 } : {}) : ['maritimo', 'unidad', 'grupo'].includes(k) && forzado == null ? { nb: bicisMinimas(skuP, R, tc, base, p, k) } : {}) }; // v4: nb = unidades de la marca que deben ir en el envío
  };
  if (sku.estado === 'Stock Lima' || usado) return [op('lima')];
  const out = [];
  if (logDe(R, sku.marca)) { // v4: una opción por modo (courier, aéreo, marítimo) con la mejor ruta de la marca; primero las que viajan solas, luego por precio
    for (const k of Object.keys(MODOS_LOG)) if (!(k === 'aereo' && mod.aereo === 'no') && mejorRuta(skuP, k, R, tc)) out.push(op(k)); // «aéreo: nunca» en el modelo se respeta
    out.sort((a, b) => (a.nb > 1) - (b.nb > 1) || a.p - b.p);
  } else if (esEbike(sku)) { // las e-bikes no viajan en avión
    const u = op('unidad');
    if (mod.unidad === 'si' || (mod.unidad !== 'no' && u.m0 >= num(R.margen_minimo))) out.push(u);
    else {
      out.push(op('grupo'));
      // Quien no quiere esperar al grupo: envío individual pagando un adicional, con el margen en el mínimo
      if (mod.unidad !== 'no') { const x = op('unidad', num(R.margen_minimo)); x.adicional = true; out.push(x); }
    }
    // Algunas marcas sí envían e-bikes por avión (ej. BH): se ofrece si la marca está marcada o el modelo lo fuerza; el precio nunca baja del mínimo
    if (mod.aereo === 'si' || (mod.aereo !== 'no' && !!R.aereo_activo && (R.aereo_ebike_marcas || {})[sku.marca] === true)) out.push(op('aereo'));
  } else {
    out.push(op('maritimo'));
    // Aéreo para toda bici que no sea eléctrica, salvo que se apague para la marca o el modelo; el precio nunca baja del mínimo
    const marcaOk = !!R.aereo_activo && (R.aereo_marcas || {})[sku.marca] !== false;
    if (mod.aereo === 'si' || (mod.aereo !== 'no' && marcaOk)) out.push(op('aereo'));
  }
  // Si Kuranko tiene esa bici en tienda (stock del ERP), se ofrece entrega inmediata al mismo precio que el envío más barato
  if (num(sku.stock_kuranko) > 0 && out.length) {
    const b = out.reduce((a, o) => o.p < a.p ? o : a, out[0]);
    out.unshift({ ...b, k: 'lima', f: calcularEntrega(sku, 'lima', R, hoy), adicional: false, tienda: num(sku.stock_kuranko) });
  }
  // Preventa: bicis que Kuranko ya pidió para stock. Precio del envío más barato con un % menos (nunca bajo el margen mínimo), llegan en la fecha tentativa
  if (num(sku.preventa) > 0 && out.length) {
    const pv = PREV, pct = Math.min(30, Math.max(0, num(pv.pct ?? 5))) / 100;
    const ba = out.filter(o => o.k !== 'lima'), b = ba.length ? ba.reduce((a, o) => o.p < a.p ? o : a, ba[0]) : out[0];
    const x = op(b.k === 'lima' ? 'maritimo' : b.k, null, pct), ll = sku.preventa_fecha && sku.preventa_fecha > hoy ? sku.preventa_fecha : hoy;
    delete x.nb;
    out.splice(out[0].k === 'lima' ? 1 : 0, 0, { ...x, k: 'preventa', f: [sumarDias(ll, num(R.lima_min)), sumarDias(ll, num(R.lima_max))], adicional: false, pv: num(sku.preventa), ...(pct ? { ppct: Math.round(pct * 100) } : {}) });
  }
  return out;
}

// Rango de fechas estimadas de entrega en Lima (AAAA-MM-DD).
function calcularEntrega(sku, envio, R, hoy = hoyLima()) {
  { const L = logDe(R, sku.marca); if (L && sku.estado !== 'Stock Lima' && envio !== 'lima') { const r = L.rutas.find(x => x && x.activo !== false && x.modo === envio) || L.rutas.find(x => x && x.activo !== false); if (r) return entregaRuta(sku, L, r, hoy); } }
  R = reglasMarca(R, sku.marca);
  if (sku.estado === 'Stock Lima' || envio === 'lima') return [sumarDias(hoy, num(R.lima_min)), sumarDias(hoy, num(R.lima_max))];
  const disp = sku.fecha_disponible && sku.fecha_disponible > hoy ? sku.fecha_disponible : hoy;
  const t = envio === 'aereo' ? [num(R.aereo_min), num(R.aereo_max)] : [num(R.mar_min), num(R.mar_max)];
  return [sumarDias(disp, num(R.prep) + t[0] + num(R.aduana_min)), sumarDias(disp, num(R.prep) + t[1] + num(R.aduana_max))];
}

// ═══ Logística por marca (v4) ════════════════════════════════════════════════
// Lo único común a todas las marcas son las partidas (las fija la ley) y el armado (interno). Todo lo demás está en la ficha de
// logística de cada marca (R.logistica[marca]): país, preparación y «rutas». Una ruta = modo (courier, aéreo carga o marítimo carga)
// + operador (DHL, UPS, agente marítimo…, con sus gastos en Lima en R.operadores) + flete hasta Perú por unidad (bici, cuadro,
// e-bike; vacío = no se puede) + otros costos (de origen o de Lima, por envío o por unidad, para todos o solo e-bikes) + EUR.1 y
// % del ad valorem que se libera + seguro + días. Todos los montos en US$ sin IGV (el IGV de importación y de servicios es crédito fiscal).
// Una ruta se ofrece sola (1 unidad) si deja el margen mínimo y traerla sola no sube el precio más del «tope» frente a traerla en
// grupo; si no, se ofrece en grupo (sale cuando se junten N de la marca); si ni así, no se ofrece.
const PARTIDAS = {
  bici: { cod: '8712.00.00.00', nom: 'Bicicleta', av: 6 },
  ebike: { cod: '8711.60.00.00', nom: 'Bicicleta eléctrica', av: 6 },
  cuadro: { cod: '8714.91.00.00', nom: 'Cuadro / frame kit', av: 0 },
  courier: { cod: '9809.00.00.20', nom: 'Courier hasta US$ 2,000', av: 4, tope: 2000 }
};
const MODOS_LOG = { courier: 'Courier', aereo: 'Aéreo', maritimo: 'Marítimo' };
const tipoSku = s => esEbike(s) ? 'ebike' : esCuadro(s) ? 'cuadro' : 'bici';
const TIPO_NOM = { bici: 'bici completa', cuadro: 'cuadro / frame kit', ebike: 'e-bike' };
// Ficha de la marca si tiene al menos una ruta activa (si no, la marca sigue con las reglas generales anteriores)
const logDe = (R, marca) => { const L = (R.logistica || {})[marca]; return L && Array.isArray(L.rutas) && L.rutas.some(r => r && r.activo !== false) ? L : null; };
// Limpia lo que llega del panel (montos ≥ 0, textos cortos, listas acotadas)
const txt = (v, n = 80) => String(v == null ? '' : v).trim().slice(0, n);
const monto = v => v === '' || v == null ? '' : Math.max(0, Math.round(num(v) * 100) / 100);
const limpiarCostos = (arr, conDonde = true) => (Array.isArray(arr) ? arr : []).slice(0, 25).map(c => ({ c: txt(c && c.c, 80) || 'Gasto', usd: Math.max(0, num(c && c.usd)),
  por: c && c.por === 'unidad' ? 'unidad' : 'envio', ...(conDonde ? { donde: c && c.donde === 'lima' ? 'lima' : 'origen' } : {}), ...(c && ['bici', 'cuadro', 'ebike'].includes(c.solo) ? { solo: c.solo } : {}) }));
function limpiarOperadores(o) {
  const out = {};
  for (const [id, v] of Object.entries(o || {}).slice(0, 30)) { const k = slug(id).slice(0, 40); if (!k || !v) continue;
    out[k] = { nombre: txt(v.nombre, 60) || k, modo: MODOS_LOG[v.modo] ? v.modo : 'aereo', lima: limpiarCostos(v.lima, false), nota: txt(v.nota, 300) }; }
  return out;
}
function limpiarLogistica(l) {
  const out = {}, dias = v => { const a = Array.isArray(v) ? v : [v, v]; const x = Math.max(0, Math.round(num(a[0]))), y = Math.max(x, Math.round(num(a[1] ?? a[0]))); return [x, Math.min(y, 365)]; };
  for (const [marca, v] of Object.entries(l || {}).slice(0, 60)) { if (!v) continue;
    out[txt(marca, 60)] = { pais: txt(v.pais, 40), prep: dias(v.prep), ...(v.margen_minimo !== '' && v.margen_minimo != null && isFinite(+v.margen_minimo) ? { margen_minimo: Math.min(80, Math.max(0, +v.margen_minimo)) } : {}),
      ...(v.tope_grupo !== '' && v.tope_grupo != null && isFinite(+v.tope_grupo) ? { tope_grupo: Math.min(500, Math.max(0, +v.tope_grupo)) } : {}),
      rutas: (Array.isArray(v.rutas) ? v.rutas : []).slice(0, 12).map((r, i) => ({ id: slug(r.id || (marca + '-' + r.modo + '-' + i)).slice(0, 40), modo: MODOS_LOG[r.modo] ? r.modo : 'aereo', op: slug(r.op || '').slice(0, 40),
        activo: r.activo !== false, flete: { bici: monto((r.flete || {}).bici), cuadro: monto((r.flete || {}).cuadro), ebike: monto((r.flete || {}).ebike) },
        no: (Array.isArray(r.no) ? r.no : String(r.no || '').split(',')).map(w => txt(w, 30)).filter(Boolean).slice(0, 6),
        unidades: Math.min(60, Math.max(1, Math.round(num(r.unidades)) || 1)), seguro: Math.min(20, Math.max(0, num(r.seguro ?? 1.75))), eur1: Math.max(0, num(r.eur1)),
        libera: { bici: Math.min(100, Math.max(0, num((r.libera || {}).bici))), cuadro: Math.min(100, Math.max(0, num((r.libera || {}).cuadro))), ebike: Math.min(100, Math.max(0, num((r.libera || {}).ebike))) },
        costos: limpiarCostos(r.costos), dias: dias(r.dias), aduana: dias(r.aduana), nota: txt(r.nota, 300) })) };
  }
  return out;
}
const rangoDias = (v, d) => Array.isArray(v) && v.length ? [num(v[0]), num(v[1] ?? v[0])] : d;

// Costo puesto en Lima de un SKU por una ruta, con n unidades en el envío (los costos «por envío» se reparten entre n)
function calcRuta(sku, ruta, R, tc, n = 1) {
  if (!ruta || ruta.activo === false) return null;
  const tipo = tipoSku(sku), fl = (ruta.flete || {})[tipo];
  if (fl == null || fl === '') return null; // esta ruta no trae ese tipo (ej. e-bikes por courier)
  const texto = (String(sku.modelo || '') + ' ' + String(sku.montaje || '')).toLowerCase();
  const no = (ruta.no || []).find(w => w && texto.includes(String(w).toLowerCase())); if (no) return null; // ej. DHL no lleva cuadros con Pinion
  const op = (R.operadores || {})[ruta.op] || { nombre: ruta.op || '—', lima: [] };
  n = Math.max(1, Math.round(num(n)) || 1);
  const igv = 1 + num(R.igv) / 100;
  const costoUSD = sku.moneda === 'EUR' ? num(sku.costo) * tc.eur / tc.usd : num(sku.costo);
  const armado = num(R.armado_pen ?? 150) / igv / tc.usd;
  if (num(sku.costo_puesto)) return { ruta, op, n, tipo, costoUSD, flete: 0, origen: 0, seguro: 0, cif: costoUSD, partida: PARTIDAS[tipo], libera: 0, avPct: 0, av: 0, lima: 0, armado, puesto: costoUSD + armado, logist: 0, detalle: [] };
  const aplica = c => !c.solo || c.solo === tipo;
  const items = [...(ruta.costos || []).map(c => ({ ...c, donde: c.donde === 'lima' ? 'lima' : 'origen' })), ...(op.lima || []).map(c => ({ ...c, donde: 'lima', op: 1 }))].filter(aplica);
  const parte = c => num(c.usd) / ((c.por || 'envio') === 'envio' ? n : 1);
  const flete = num(fl), eur1 = num(ruta.eur1) / n;
  const origen = items.filter(c => c.donde === 'origen').reduce((a, c) => a + parte(c), 0) + eur1;
  const lima = items.filter(c => c.donde === 'lima').reduce((a, c) => a + parte(c), 0);
  const segPct = num(ruta.seguro ?? 1.75), seguro = costoUSD * segPct / 100;
  const cif = costoUSD + flete + origen + seguro;
  const partida = ruta.modo === 'courier' && cif <= PARTIDAS.courier.tope ? PARTIDAS.courier : PARTIDAS[tipo];
  const libera = partida === PARTIDAS.courier ? 0 : Math.min(100, Math.max(0, num((ruta.libera || {})[tipo])));
  const avPct = partida.av * (1 - libera / 100), av = cif * avPct / 100;
  const puesto = cif + av + lima + armado;
  const detalle = [['Costo de la bici (' + TIPO_NOM[tipo] + ')', costoUSD], ['Flete hasta Perú', flete],
    ...items.filter(c => c.donde === 'origen').map(c => [c.c + ((c.por || 'envio') === 'envio' && n > 1 ? ` (÷ ${n})` : ''), parte(c)]),
    ...(num(ruta.eur1) ? [['EUR.1' + (n > 1 ? ` (÷ ${n})` : ''), eur1]] : []), ['Seguro (' + segPct + '%)', seguro], ['= Valor en aduana (CIF)', cif],
    ['Ad valorem ' + partida.cod + ' (' + partida.av + '%' + (libera ? `, ${libera}% liberado` : '') + ')', av],
    ...items.filter(c => c.donde === 'lima').map(c => [c.c + (c.op ? ' · ' + op.nombre : '') + ((c.por || 'envio') === 'envio' && n > 1 ? ` (÷ ${n})` : ''), parte(c)]),
    ['Armado (interno)', armado], ['= Costo puesto en Lima (sin IGV)', puesto]];
  return { ruta, op, n, tipo, costoUSD, flete, origen, seguro, cif, partida, libera, avPct, av, lima, armado, puesto, logist: puesto - costoUSD - armado, detalle };
}
// Precio de lista (S/, con IGV) para un costo puesto: PVP × factor (igual para cualquier envío) o costo ÷ (1 − margen)
// Precio = PVP de la marca × factor (precio mínimo), pero nunca menos de lo que deja el margen mínimo neto sobre el costo puesto de esa
// opción: (precio sin IGV − costo puesto) / precio sin IGV ≥ margen mínimo. Sin PVP: costo puesto ÷ (1 − margen de la marca), con el mismo piso.
function precioLista(sku, puesto, R, tc) {
  const fin = usdx => R.moneda_principal === 'PEN' ? ceil10(usdx * tc.usd) : Math.round(Math.ceil(usdx / 5) * 5 * tc.usd);
  const igv = 1 + num(R.igv) / 100, L = (R.logistica || {})[sku.marca] || {};
  const min = Math.min(90, num(L.margen_minimo ?? R.margen_minimo)) / 100, piso = fin(puesto / (1 - min) * igv);
  let base, modo;
  if (num(sku.pvp) > 0) {
    const f = num(R.factores_pvp && R.factores_pvp[sku.marca] != null ? R.factores_pvp[sku.marca] : R.factor_pvp_defecto) || 1;
    base = fin((sku.moneda === 'EUR' ? num(sku.pvp) * tc.eur / tc.usd : num(sku.pvp)) * f); modo = 'pvp';
  } else {
    const m = Math.min(90, num(R.margenes && R.margenes[sku.marca] != null ? R.margenes[sku.marca] : R.margen_defecto)) / 100;
    base = fin(puesto / (1 - m) * igv); modo = 'costo';
  }
  return piso > base ? { pen: piso, modo: 'minimo', base } : { pen: base, modo };
}
// Evalúa una ruta: con cuántas unidades en el envío se puede ofrecer (1 = sola; >1 = en grupo) o null si no se puede
function evaluarRuta(sku, ruta, R, tc) {
  const L = (R.logistica || {})[sku.marca] || {}, igv = 1 + num(R.igv) / 100;
  const min = num(L.margen_minimo ?? R.margen_minimo) / 100, tope = num(L.tope_grupo ?? R.tope_grupo ?? 15) / 100;
  const nMax = Math.max(1, Math.round(num(ruta.unidades)) || 1);
  const lleno = calcRuta(sku, ruta, R, tc, nMax); if (!lleno) return null;
  const pLleno = precioLista(sku, lleno.puesto, R, tc).pen;
  // 1.º: el menor N con el que el PVP × factor ya deja el margen mínimo (precio sin subir) y no sube más del tope frente al envío lleno.
  // 2.º: si con ningún N el PVP alcanza, el menor N que no pase el tope, con el precio subido lo justo para dejar el margen mínimo.
  const evals = [];
  for (let n = 1; n <= nMax; n++) {
    const c = calcRuta(sku, ruta, R, tc, n), pr = precioLista(sku, c.puesto, R, tc), sin = pr.pen / igv / tc.usd;
    const margen = sin > 0 ? (sin - c.puesto) / sin : 0;
    const e = { c, n, pen: pr.pen, modo: pr.modo, margen, sube: pLleno > 0 ? pr.pen / pLleno - 1 : 0 };
    if (pr.modo !== 'minimo' && margen + 1e-9 >= min && e.sube <= tope + 1e-9) return { ...e, ok: true, grupo: n > 1 };
    evals.push(e);
  }
  const x = evals.find(e => e.margen + 1e-9 >= min && e.sube <= tope + 1e-9);
  return x ? { ...x, ok: true, grupo: x.n > 1 } : { ...evals[evals.length - 1], ok: false };
}
// Mejor ruta de un modo: primero las que se pueden traer solas (la más barata), luego en grupo (la que pide menos unidades)
function mejorRuta(sku, modo, R, tc) {
  const L = logDe(R, sku.marca); if (!L) return null;
  const ev = L.rutas.filter(r => r && r.modo === modo && r.activo !== false).map(r => evaluarRuta(sku, r, R, tc)).filter(e => e && e.ok);
  if (!ev.length) return null;
  ev.sort((a, b) => (a.n > 1) - (b.n > 1) || a.n - b.n || a.pen - b.pen);
  return ev[0];
}
function entregaRuta(sku, L, ruta, hoy = hoyLima()) {
  const disp = sku.fecha_disponible && sku.fecha_disponible > hoy ? sku.fecha_disponible : hoy;
  const prep = rangoDias(L.prep, [7, 7]), t = rangoDias(ruta.dias, [10, 16]), a = rangoDias(ruta.aduana, [2, 4]);
  return [sumarDias(disp, prep[0] + t[0] + a[0]), sumarDias(disp, prep[1] + t[1] + a[1])];
}
// Lo que devuelve calcularPrecio para una marca con ficha de logística (misma forma que el cálculo anterior)
function precioLogistica(sku, envio, R, tc, margenForzado = null) {
  if (sku.estado === 'Stock Lima' || envio === 'lima') return null; // en tienda: sin importación (cálculo de siempre)
  const L = logDe(R, sku.marca); if (!L) return null;
  const modos = MODOS_LOG[envio] ? [envio, ...Object.keys(MODOS_LOG).filter(k => k !== envio)] : Object.keys(MODOS_LOG);
  let e = null, k = null; for (const m of modos) { e = mejorRuta(sku, m, R, tc); if (e) { k = m; break; } }
  if (!e) return null;
  const c = e.c, igv = 1 + num(R.igv) / 100;
  const pen = margenForzado != null ? Math.round(Math.ceil(c.puesto / (1 - margenForzado / 100) * igv / 5) * 5 * tc.usd) : e.pen;
  const sin = pen / igv / tc.usd, margen = sin > 0 ? (sin - c.puesto) / sin * 100 : 0;
  return { pen, cw: c.puesto, armado: c.armado, almacen: 0, peso_bruto: 0, peso_ref: false, usd: pen / tc.usd, costoUSD: c.costoUSD, flete: c.flete + c.origen, fijos: c.lima, av: c.avPct,
    puesto: c.puesto, margen, ganancia: sin - c.puesto, margen_bajo: margen, margen_alto: margen, modo: margenForzado != null ? 'minimo' : e.modo,
    envio: k, nb: e.n, ruta: c.ruta.id || '', operador: c.op.nombre, partida: c.partida.cod, f: entregaRuta(sku, L, c.ruta),
    pasos: c.detalle.map(([kk, v]) => ({ k: kk, v: Math.round(v) })) };
}

// ── Lectura de Excel de marcas: reconocimiento de columnas ────────────────────
const CAMPOS = {
  marca: ['marca', 'brand', 'manufacturer', 'fabricante', 'hersteller'],
  modelo: ['modelo', 'model', 'modelname', 'modelo nombre', 'producto', 'product', 'bike', 'bikemodel', 'familia modelo'],
  nombre: ['nombre', 'name', 'itemname', 'productname', 'descripcion', 'description', 'bezeichnung', 'articulo'],
  montaje: ['montaje', 'version', 'kit', 'build', 'buildkit', 'spec', 'specification', 'grupo', 'variant', 'variante', 'ausstattung'],
  anio: ['anio', 'ano', 'year', 'my', 'modelyear', 'temporada', 'season', 'modelljahr'],
  categoria: ['categoria', 'category', 'segment', 'segmento', 'familia', 'family', 'type', 'tipo', 'discipline', 'disciplina', 'kategorie'],
  aro: ['aro', 'wheel', 'wheelsize', 'rueda', 'tamanorueda', 'wheels', 'laufrad', 'llanta'],
  recorrido: ['recorrido', 'travel', 'reartravel', 'suspension', 'federweg'],
  material: ['material', 'frame', 'framematerial', 'cuadro', 'rahmen'],
  motor: ['motor', 'drive', 'motorbateria', 'motor bateria', 'battery', 'bateria', 'akku', 'antrieb'],
  talla: ['talla', 'size', 'framesize', 'tamano', 'tallacuadro', 'grosse', 'rahmengrosse'],
  color: ['color', 'colour', 'colorway', 'farbe', 'colores'],
  color_hex: ['colorhex', 'hex'],
  sku: ['sku', 'ref', 'referencia', 'code', 'codigo', 'articleno', 'article', 'articulo', 'artnr', 'ean', 'upc', 'itemno', 'itemnumber', 'partnumber', 'mpn'],
  costo: ['costo', 'cost', 'dealerprice', 'dealer', 'precioneto', 'net', 'netprice', 'wholesale', 'b2b', 'pvd', 'preciocompra', 'distributorprice', 'distributor', 'distribuidor', 'preciodistribuidor', 'ek', 'ekpreis', 'haendlerpreis', 'precio dealer', 'fob', 'fobprice'],
  moneda: ['moneda', 'currency', 'divisa', 'curr', 'wahrung'],
  pvp: ['pvp', 'msrp', 'rrp', 'retail', 'retailprice', 'precioventa', 'pvpr', 'uvp', 'pvpsugerido', 'srp'],
  stock: ['stock', 'qty', 'quantity', 'cantidad', 'disponible', 'units', 'unidades', 'qtyavailable', 'inventory', 'bestand', 'existencias'],
  estado: ['estado', 'status'],
  fecha_disponible: ['fechadisponible', 'eta', 'available', 'fecha', 'date', 'disponibilidad', 'availability', 'delivery', 'entrega', 'availabledate', 'etadate', 'arrival', 'llegada', 'liefertermin', 'verfugbarkeit', 'shipdate'],
  peso: ['peso', 'pesokg', 'weight', 'gewicht'],
  url_imagen: ['urlimagen', 'imagen', 'image', 'imageurl', 'foto', 'picture', 'bild'],
  url_ficha: ['urlficha', 'ficha', 'link', 'url', 'specsheet', 'datasheet'],
  notas: ['notas', 'notes', 'nota', 'comentario', 'comments', 'bemerkung']
};
const RE_TALLA = /^(xxs|xs|s|m|l|xl|xxl|s\/m|m\/l|l\/xl|s[1-6]|4[0-9]|5[0-9]|6[0-2])$/i;

function reconocerColumnas(headers) {
  const map = {}, conf = {}, usados = new Set();
  // Columnas que son tallas (S, M, L…) con cantidades → "tallas en columnas"
  const tallasCols = [];
  headers.forEach((h, i) => { const t = String(h || '').trim(); if (RE_TALLA.test(t)) tallasCols.push({ i, talla: t.toUpperCase() }); });
  if (tallasCols.length && tallasCols.every(t => /^S[1-6]$/.test(t.talla))) tallasCols.length = 0; // ej. Mondraker: S1–S4 = trimestres
  if (tallasCols.length >= 2) tallasCols.forEach(t => usados.add(t.i));
  // Todas las parejas (campo, columna) con su puntaje; se asignan de mayor a menor
  const pares = [];
  for (const [campo, sin] of Object.entries(CAMPOS)) {
    headers.forEach((h, i) => {
      if (usados.has(i)) return;
      const n = norm(h); if (!n) return;
      let s = 0;
      for (const [k, w] of sin.entries()) {
        const nw = norm(w);
        if (n === nw) { s = 1 - k * 0.001; break; }
        if (nw.length >= 3 && (n.startsWith(nw) || n.endsWith(nw))) s = Math.max(s, 0.8);
        else if (nw.length > 3 && n.includes(nw)) s = Math.max(s, 0.6);
      }
      if (s >= 0.6) pares.push({ campo, i, s });
    });
  }
  pares.sort((a, b) => b.s - a.s);
  for (const p of pares) {
    if (map[p.campo] != null || usados.has(p.i)) continue;
    map[p.campo] = p.i; conf[p.campo] = p.s; usados.add(p.i);
  }
  return { map, conf, tallas_cols: tallasCols.length >= 2 ? tallasCols : [] };
}

function aNumero(v) {
  if (typeof v === 'number') return v;
  let s = String(v == null ? '' : v).replace(/[^\d,.\-]/g, '');
  if (!s) return 0;
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');       // 3.999 / 12.500 → miles
  else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');  // 4,650 → miles
  const c = s.lastIndexOf(','), p = s.lastIndexOf('.');
  if (c > p) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
  const n = parseFloat(s); return isFinite(n) ? n : 0;
}

const MESES = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9, oct: 10, okt: 10, nov: 11, dic: 12, dec: 12, dez: 12 };
function aFecha(v, hoy = hoyLima()) {
  if (v == null || v === '') return hoy;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  if (/inmediat|en stock|in stock|^stock$|now|ready|available|sofort|lager|disponible/i.test(s)) return hoy;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = s.match(/(?:kw|cw|wk|week|sem(?:ana)?)\s*\.?\s*(\d{1,2})(?:\D+(\d{2,4}))?/i);
  if (m) {
    let y = m[2] ? (+m[2] < 100 ? 2000 + +m[2] : +m[2]) : +hoy.slice(0, 4);
    let iso = sumarDias(`${y}-01-04`, (+m[1] - 1) * 7);
    if (!m[2] && iso < hoy) iso = sumarDias(`${y + 1}-01-04`, (+m[1] - 1) * 7);
    return iso;
  }
  m = norm(s).match(/^([a-z]{3})[a-z]*(\d{2,4})?$/) || s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/([a-z]{3})[a-z]*[\s\-\/.]*(\d{2,4})?/);
  if (m && MESES[m[1]]) {
    let y = m[2] ? (+m[2] < 100 ? 2000 + +m[2] : +m[2]) : +hoy.slice(0, 4);
    let iso = `${y}-${String(MESES[m[1]]).padStart(2, '0')}-01`;
    if (!m[2] && iso.slice(0, 7) < hoy.slice(0, 7)) {
      // Mes ya pasado sin año: si fue hace 6 meses o menos, ya está disponible; si no, es del próximo año
      const meses = (+hoy.slice(0, 4) - y) * 12 + (+hoy.slice(5, 7) - MESES[m[1]]);
      return meses <= 6 ? hoy : `${y + 1}-${iso.slice(5)}`;
    }
    return iso;
  }
  return null; // no reconocida
}

function aCategoria(s, motor) {
  const n = norm(s) + ' ' + norm(motor);
  if (/ebike|emtb|electr|pedelec|motor|wh/.test(n) && (motor || /ebike|emtb|electr|pedelec/.test(n))) return 'E-MTB';
  if (/enduro|superenduro/.test(n)) return 'Enduro';
  if (/downhill|dh|gravity/.test(n)) return 'Downhill';
  if (/hardtail|ht/.test(n)) return 'Hardtail';
  if (/xc|crosscountry|marathon|race/.test(n)) return 'XC';
  if (/gravel/.test(n)) return 'Gravel';
  if (/road|ruta|carretera/.test(n)) return 'Ruta';
  if (/trail|allmountain|am/.test(n)) return 'Trail';
  if (/kid|youth|junior|nino/.test(n)) return 'Kids';
  if (/dirt|bikepark|park|slope/.test(n)) return n.includes('dirt') ? 'Dirt' : 'Bike Park';
  const t = String(s || '').trim().toLowerCase().replace(/(^|[\s\-\/])\p{L}/gu, c => c.toUpperCase());
  return t.slice(0, 40) || 'Trail';
}
function aTalla(s) {
  let t = String(s == null ? '' : s).trim().toUpperCase();
  t = t.replace(/^SMALL$/, 'S').replace(/^MEDIUM$/, 'M').replace(/^LARGE$/, 'L').replace(/^X-?LARGE$/, 'XL').replace(/^X-?SMALL$/, 'XS');
  return t.slice(0, 10);
}

// Normaliza una fila ya mapeada (valores crudos por campo) al formato Kuranko.
function normalizarFila(r, def = {}, hoy = hoyLima()) {
  const errores = [];
  const monedaTxt = String(r.moneda || '') + ' ' + String(r.costo || '');
  const moneda = /eur|€/i.test(monedaTxt) ? 'EUR' : /usd|us\$|\$/i.test(String(r.moneda || '')) ? 'USD' : (def.moneda === 'EUR' ? 'EUR' : 'USD');
  const motor = String(r.motor || '').trim().slice(0, 120);
  const marcaTxt = String(r.marca || def.marca || '').trim();
  const marca = MARCAS_BASE.find(b => norm(b) === norm(marcaTxt)) || marcaTxt.slice(0, 60);
  let estado = String(r.estado || '').trim();
  estado = ESTADOS_SKU.find(e => norm(e) === norm(estado)) || (/lima|tienda/i.test(estado) ? 'Stock Lima' : /pre/i.test(estado) ? 'Pre-orden' : '');
  const fd = aFecha(r.fecha_disponible, hoy);
  if (r.fecha_disponible !== undefined && r.fecha_disponible !== '' && fd === null) errores.push(`fecha «${r.fecha_disponible}» no reconocida (se usa hoy)`);
  const fecha = fd || hoy;
  if (!estado) estado = fecha > hoy ? 'Pre-orden' : 'A pedido';
  // Talla al final del nombre (ej. "SUMMUM R Mullet Quasar Blue M")
  const nombre = String(r.nombre || '').trim();
  const mTalla = nombre.match(/\s(XXS|XS|S|M|L|XL|XXL|SM|ML|LXL|S\/M|M\/L|L\/XL|S[1-6])$/i);
  if (!r.talla && mTalla) r.talla = ({ SM: 'S/M', ML: 'M/L', LXL: 'L/XL' })[mTalla[1].toUpperCase()] || mTalla[1];
  if (!r.modelo && nombre) r.modelo = mTalla ? nombre.slice(0, -mTalla[0].length) : nombre;
  const f = {
    marca, modelo: String(r.modelo || '').trim().slice(0, 120), montaje: String(r.montaje || '').trim().slice(0, 160) || 'Base',
    anio: Math.round(aNumero(r.anio)) || null, categoria: aCategoria(r.categoria, motor), aro: String(r.aro || (/mullet|\bMX\b/i.test(nombre + ' ' + (r.modelo || '')) ? 'Mullet' : '29')).replace(/["”'']/g, '').trim().slice(0, 20) || '29',
    recorrido: String(r.recorrido || '').trim().slice(0, 40), material: String(r.material || '').trim().slice(0, 60), motor,
    talla: aTalla(r.talla) || 'Única', color: String(r.color || '').trim().slice(0, 80) || 'Único',
    color_hex: /^#?[0-9a-f]{6}$/i.test(String(r.color_hex || '').trim()) ? '#' + String(r.color_hex).trim().replace('#', '') : null,
    sku: String(r.sku || '').trim().slice(0, 80), costo: Math.round(aNumero(r.costo) * 100) / 100, moneda,
    pvp: Math.round(aNumero(r.pvp) * 100) / 100 || null, stock: Math.max(0, Math.round(aNumero(r.stock))),  // -1 = sin límite (a pedido)
    estado, fecha_disponible: fecha, peso: String(r.peso || '').trim().slice(0, 20),
    url_imagen: /^https?:\/\//i.test(String(r.url_imagen || '')) ? String(r.url_imagen).trim().slice(0, 500) : null,
    url_ficha: /^https?:\/\//i.test(String(r.url_ficha || '')) ? String(r.url_ficha).trim().slice(0, 500) : null,
    notas: String(r.notas || '').trim().slice(0, 500)
  };
  // Sin columna de stock (ej. order forms de marcas): la bici se pide a la marca, sin límite de unidades
  if (r.stock === undefined || r.stock === '' || r.stock === null) f.stock = def.stock_defecto != null && def.stock_defecto !== '' ? num(def.stock_defecto) : -1;
  if (!f.marca) errores.push('falta la marca');
  if (!f.modelo) errores.push('falta el modelo');
  if (!(f.costo > 0)) errores.push('falta el costo');
  return { fila: f, errores, valida: !!(f.marca && f.modelo && f.costo > 0) };
}

const claveSku = f => f.sku ? `${norm(f.marca)}|sku|${norm(f.sku)}` : `${norm(f.marca)}|${norm(f.modelo)}|${norm(f.montaje)}|${norm(f.talla)}|${norm(f.color)}`;

// Tabla de tallas por altura del ciclista (cm). Si la web de la marca la trae (IA), se usa esa; si no, una referencial.
const TALLAS_REF = { XS: [150, 162], S: [160, 170], M: [168, 178], 'M/L': [174, 183], L: [178, 188], 'L/XL': [184, 192], XL: [186, 198], XXL: [194, 205] };
function tablaTallas(tallas, datos = {}) {
  const ia = Array.isArray(datos.tallas) ? datos.tallas.filter(x => x && x.t && num(x.min) > 100 && num(x.max) > num(x.min)) : [];
  const out = [];
  for (const t of tallas) {
    const k = String(t).toUpperCase().replace(/\s+/g, ''), kk = k.replace(/\//g, ''); // «M/L» en Kuranko = «ML» en la web de la marca
    const de = ia.find(x => String(x.t).toUpperCase().replace(/\s+/g, '') === k) || ia.find(x => String(x.t).toUpperCase().replace(/[\s/]+/g, '') === kk);
    if (de) out.push({ t, min: Math.round(num(de.min)), max: Math.round(num(de.max)) });
    else if (TALLAS_REF[k]) out.push({ t, min: TALLAS_REF[k][0], max: TALLAS_REF[k][1], ref: 1 });
  }
  return out.length ? out : null;
}

// Datos clave a partir de las especificaciones de la marca: recorrido delantero/trasero, material, aro (Mullet) y peso
function datosDeSpecs(specs = []) {
  const v = re => (specs.find(x => re.test(x.k)) || {}).v || '';
  const mm = t => { for (const m of String(t).matchAll(/(?<![x×\d,.])(\d{2,3})\s?mm\b(?!\s?[x×])/gi)) { const n = +m[1]; if (n >= 60 && n <= 230) return n; } return 0; };
  const cuadro = v(/^(cuadro|frame)/i), horq = v(/^(horquilla|fork)/i);
  const del = mm(horq), tras = (String(cuadro).match(/(\d{2,3})\s?mm\s*(?:de\s*)?(?:recorrido|travel)|(?:recorrido|travel)[^0-9]{0,12}(\d{2,3})\s?mm/i) || []).slice(1).find(Boolean);
  const c = /carbon|carbono/i.test(cuadro), a = /alloy|alumin|\balu\b|6061|6066|7005|7050/i.test(cuadro);
  const nd = v(/^(neum[aá]tico delantero|front tire|cubierta delantera)/i), nt = v(/^(neum[aá]tico trasero|rear tire|cubierta trasera)/i);
  const mullet = /mullet/i.test(cuadro) || (/\b29\b/.test(nd) && /27[.,]5/.test(nt));
  const peso = (v(/^(peso|weight)/i).match(/\d+[.,]?\d*\s?kg/i) || [])[0] || '';
  return { ...(del ? { rec_del: del } : {}), ...(tras ? { rec_tras: +tras } : {}), ...(c || a ? { material: c && a ? 'Carbono/Aluminio' : c ? 'Carbono' : 'Aluminio' } : {}), ...(mullet ? { aro: 'Mullet' } : {}), ...(peso ? { peso: peso.replace(',', '.') } : {}) };
}

// Adivina el color de una foto por su nombre de archivo (p. ej. …arid-carbon-r-atmos-blue_2000.jpg → «Atmos»).
const sinTildes = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function colorDeFoto(url, colores) {
  if (colores.length < 2) return '';
  const arch = sinTildes(decodeURIComponent(String(url).split('?')[0].split('/').slice(-2).join(' '))).replace(/[^a-z0-9]+/g, ' ');
  const pal = new Set(arch.split(' '));
  let mejor = '', pts = 0;
  for (const c of colores) {
    const tk = sinTildes(c).split(/[^a-z0-9]+/).filter(t => t.length >= 3);
    const n = tk.filter(t => pal.has(t) || (t.length >= 5 && arch.includes(t))).length;
    if (n > pts) { pts = n; mejor = c; } else if (n && n === pts) mejor = ''; // empate: no adivina
  }
  return mejor;
}

// Versión compacta del catálogo para la página: las opciones de envío/pago se repiten casi iguales en
// cada talla y color (921 SKU → ~80 combinaciones distintas). Se mandan una vez por modelo en «ops» y cada
// SKU apunta con «oi»; el montaje va como índice «mi» en m.montajes. bikes.html lo reconstruye al cargar.
// (646 KB → ~370 KB sin comprimir: menos datos que el celular tiene que leer.)
function compactarCatalogo(data) {
  return { ...data, compacto: 1, modelos: data.modelos.map(m => {
    const ops = [], idx = new Map();
    const skus = (m.skus || []).map(x => {
      const { op, mo, ...r } = x, k = JSON.stringify(op || []);
      if (!idx.has(k)) { idx.set(k, ops.length); ops.push(op || []); }
      const mi = (m.montajes || []).indexOf(mo);
      return { ...r, oi: idx.get(k), ...(mi >= 0 ? { mi } : { mo }) };
    });
    return { ...m, ops, skus };
  }) };
}

// Agrupa SKUs (ya con precios) en modelos para la tienda pública.
function armarCatalogo(skus, R, tc, hoy = hoyLima(), mods = {}) {
  const g = new Map();
  for (const s of skus) {
    const k = s.marca + '|' + s.modelo;
    let m = g.get(k);
    if (!m) {
      m = { id: slug(s.marca + ' ' + s.modelo), marca: s.marca, modelo: s.modelo, anio: s.anio, cat: s.categoria, aro: s.aro, rec: s.recorrido, mat: s.material,
        motor: s.motor || null, peso: s.peso || null, img: s.url_imagen || null, ficha: s.url_ficha || null, montajes: [], colores: [], tallas: [], skus: [] };
      g.set(k, m);
    }
    const md = mods[k] || {};
    if (md.imgs && md.imgs.length && !m.gal) { m.gal = md.imgs; m.img = md.imgs[0]; }
    if (md.desc && !m.desc) m.desc = md.desc;
    if (md.desc_en && !m.desc_en) m.desc_en = md.desc_en;
    if (md.specs && md.specs.length && !m.specs) m.specs = md.specs;
    const dSp = datosDeSpecs(md.specs || []);
    const dt = { ...dSp, ...Object.fromEntries(Object.entries(md.datos || {}).filter(([, x]) => x)) };
    if (dSp.aro || (dt.aro && /mullet/i.test(dt.aro))) m.aro = 'Mullet'; // la ficha de la marca manda sobre el Excel
    if (dt.rec_del && !m.rd) { m.rd = dt.rec_del; if (dt.rec_tras) m.rt = dt.rec_tras; }
    else if (dt.rec_tras && !m.rd && !m.rt) m.rt = dt.rec_tras; // frameset: solo el recorrido trasero
    if (dt.material && !m.matx) m.matx = dt.material;
    if (dt.geo && !m.geo) m.geo = dt.geo;
    if (Array.isArray((md.datos || {}).opciones) && md.datos.opciones.length && !m.opc) m.opc = md.datos.opciones; // opciones sin costo (ej. largo de dropout)
    if (Array.isArray((md.datos || {}).notas) && md.datos.notas.length && !m.notas) m.notas = md.datos.notas; // notas bajo cada valor del montaje (ej. «Trail 185: más reactiva»)
    if (dt.geometria && !m.geom) m.geom = dt.geometria;
    if (dt.recorrido && !m.rec) m.rec = dt.recorrido; if (dt.material && !m.mat) m.mat = dt.material; if (dt.peso && !m.peso) m.peso = dt.peso; if (dt.motor && !m.motor) m.motor = dt.motor;
    if (md.url_ficha && !m.ficha) m.ficha = md.url_ficha;
    if (md.confirmado) m.conf = 1;
    if (md.destacado) m.dest = 1;
    if (md.etiqueta) m.tag = md.etiqueta;
    if (md.testdrive && md.etiqueta !== 'proximamente') m.td = 1; // se puede agendar un test drive
    if (!m.img && s.url_imagen) m.img = s.url_imagen;
    if (s.url_imagen) { m._ci = m._ci || {}; m._ci[s.url_imagen] = m._ci[s.url_imagen] || s.color; }
    m._md = md;
    (m._cats = m._cats || new Set()).add(s.categoria || ''); // un modelo puede estar en varias categorías (ej. Kavenz VHP X: Trail, Enduro y Downhill)
    if (!m.ficha && s.url_ficha) m.ficha = s.url_ficha;
    if (!m.motor && s.motor) m.motor = s.motor;
    if (!m.montajes.includes(s.montaje)) m.montajes.push(s.montaje);
    if (!m.colores.find(c => c.n === s.color)) m.colores.push({ n: s.color, h: s.color_hex || null });
    if (!m.tallas.includes(s.talla)) m.tallas.push(s.talla);
    const ops = opcionesEnvio(s, R, tc, md, hoy).filter(o => !o.bajo);
    if (!ops.length) { // no llega al margen mínimo: no se publica (salvo «próximamente», que solo muestra la silueta)
      if (md.etiqueta === 'proximamente') m.skus.push({ id: s.id, mo: s.montaje, t: s.talla, c: s.color, d: 0, pm: 0, fm: [hoy, hoy], op: [] });
      continue;
    }
    const base = ops.reduce((a, o) => o.p < a.p ? o : a, ops[0]);
    const it = { id: s.id, mo: s.montaje, t: s.talla, c: s.color, d: esUsado(md) ? Math.max(0, unidadesUsado(s) - num(s.reservado)) : sinLimite(s) ? 99 : Math.max(0, num(s.stock) - num(s.reservado)) + num(s.preventa), e: s.estado, ...(num(s.stock_kuranko) > 0 ? { tk: num(s.stock_kuranko), ...(s.stock_ciudad && s.stock_ciudad !== 'Lima' ? { tkc: s.stock_ciudad } : {}) } : {}),
      ...(s.categoria ? { ct: s.categoria } : {}), pm: base.p, fm: base.f, ...(base.pl ? { pml: base.pl, dc: base.dc } : {}), op: ops.map(o => ({ k: o.k, p: o.p, f: o.f, cu: o.cu, cq: o.cq, ...(o.tj ? { tj: o.tj } : {}), ...(o.pp ? { pp: o.ppp } : {}), ...(o.adicional ? { ad: 1 } : {}), ...(o.pl ? { pl: o.pl, dc: o.dc } : {}), ...(o.nb ? { nb: o.nb } : {}), ...(o.g ? { g: 1 } : {}), ...(o.pv ? { pv: o.pv, ...(o.ppct ? { ppct: o.ppct } : {}) } : {}) })) };
    if (s.pvp > 0) it.ref = Math.ceil(s.pvp * (s.moneda === 'EUR' ? tc.eur : tc.usd) / 10) * 10; // PVP de la marca en soles, referencia
    m.skus.push(it);
  }
  const ordT = t => { const i = TALLAS_ORDEN.indexOf(t); return i < 0 ? 99 : i; };
  return [...g.values()].filter(m => m.skus.length).map(m => {
    m.tallas = m.tallas.filter(t => m.skus.some(x => x.t === t)); m.colores = m.colores.filter(c => m.skus.some(x => x.c === c.n)); m.montajes = m.montajes.filter(mo => m.skus.some(x => x.mo === mo));
    m.tallas.sort((a, b) => ordT(a) - ordT(b));
    // Fotos por color: lo asignado a mano en «Modelos», si no el nombre del color en el archivo de la foto, si no la foto del Excel de ese color.
    const gal = (m.gal || []).slice(), man = (m._md && m._md.imgc) || {}, ci = m._ci || {};
    for (const u of Object.keys(ci)) if (!gal.includes(u)) gal.push(u);
    if (gal.length) {
      const gc = gal.map(u => man[u] !== undefined ? man[u] : ci[u] || colorDeFoto(u, m.colores.map(c => c.n)));
      if (gc.some(Boolean)) m.gc = gc;
      m.gal = gal; m.img = m.img || gal[0];
    }
    const tt = tablaTallas(m.tallas, (m._md && m._md.datos) || {}); if (tt) m.tt = tt;
    if (m._md && m._md.datos && m._md.datos.garantia) m.gar = String(m._md.datos.garantia).slice(0, 200);
    { const cs = [...(m._cats || [])].filter(Boolean); if (cs.length > 1) m.cats = cs; else m.skus.forEach(x => delete x.ct); }
    if (m.motor || m.cat === 'E-MTB') { const d = (m._md && m._md.datos) || {};
      if (!m.motor) { const sp = (m.specs || []).find(x => /^(motor|drive unit|unidad motriz)/i.test(x.k)); m.motor = (sp && sp.v) || ((String(m.desc || '').match(/\bmotor\s+([A-Z][^,.;:]{3,60})/) || [])[1] || '').trim() || null; }
      Object.assign(m, datosMotor(m.motor, m.specs, m.desc, d));
      if (m.motor) m.motor = limpiarMotor(m.motor); }
    delete m._ci; delete m._md; delete m._cats;
    // «Próximamente»: solo la silueta de la foto principal, sin nombre, precio ni ficha (no se puede reservar)
    if (m.tag === 'proximamente') return { id: 'pronto-' + slug(m.marca) + '-' + m.id.length + m.skus.length, marca: m.marca, cat: m.cat, aro: m.aro, tag: m.tag, img: (m.gal || [])[0] || m.img || null,
      modelo: 'Próximamente', montajes: [], colores: [], tallas: [], skus: [{ id: 0, mo: '', t: '', c: '', d: 0, pm: 0, fm: [hoy, hoy], op: [] }] };
    return m;
  });
}

// ── Tipo de cambio (misma fuente que Precio importado, caché propia) ──────────
const TC_TTL = 3 * 60 * 60 * 1000;
let tcCache = null;
const FUENTES_TC = [
  { nombre: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD', leer: d => ({ pen: +(d.rates || {}).PEN, eur: +(d.rates || {}).EUR }) },
  { nombre: 'currency-api (jsDelivr)', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', leer: d => ({ pen: +(d.usd || {}).pen, eur: +(d.usd || {}).eur }) },
  { nombre: 'currency-api (Cloudflare)', url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.json', leer: d => ({ pen: +(d.usd || {}).pen, eur: +(d.usd || {}).eur }) }
];
async function tcMercado() {
  if (tcCache && Date.now() - tcCache.t < TC_TTL) return tcCache;
  for (const f of FUENTES_TC) {
    try {
      const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(f.url, { signal: ctrl.signal }); clearTimeout(to);
      const x = f.leer(await r.json());
      if (!(x.pen > 0 && x.eur > 0)) throw new Error('sin PEN/EUR');
      tcCache = { usd: x.pen, eur: x.pen / x.eur, fuente: f.nombre, t: Date.now() };
      return tcCache;
    } catch (e) { console.warn(`[bikes] tipo de cambio (${f.nombre}):`, e.message); }
  }
  if (!tcCache) tcCache = { usd: 3.45, eur: 3.95, fuente: 'respaldo', t: Date.now() - TC_TTL + 10 * 60 * 1000 };
  return tcCache;
}
async function tcEfectivo(R) {
  if (R.tc_modo === 'manual') return { usd: num(R.tc_usd_manual) || 3.49, eur: num(R.tc_eur_manual) || 4.2, fuente: 'manual', mercado: null };
  const m = await tcMercado();
  return { usd: Math.round(m.usd * (1 + num(R.recargo_usd) / 100) * 10000) / 10000, eur: Math.round(m.eur * (1 + num(R.recargo_eur) / 100) * 10000) / 10000, fuente: m.fuente, mercado: { usd: m.usd, eur: m.eur } };
}

// ── Cabecera igual a kuranko.pe ───────────────────────────────────────────────
// El menú se lee de la portada de kuranko.pe (cada 6 h) para que, si cambias el
// menú en WordPress, bikes.kuranko.pe lo muestre igual. Si no se puede leer, se
// usa este respaldo (copiado de kuranko.pe el 04/10/2026).
const K = 'https://kuranko.pe';
const MENU_RESPALDO = [
  { t: 'TECNOLOGÍAS FIDLOCK', h: K + '/fidlock/', mega: true, hijos: [
    { t: 'TWIST', h: K + '/tecnologia-twist/', d: '¡TWIST es el comienzo de la revolución que liberó a la botella de su antigua jaula!' },
    { t: 'VACUUM', h: K + '/tecnologia-vacuum/', d: 'Conexión segura e ingeniosa para conectar su teléfono a la bicicleta.' },
    { t: 'HERMETIC', h: K + '/tecnologia-hermetic/', d: 'Bolsas secas con cierre magnético automático.' },
    { t: 'PINCLIP', h: K + '/tecnologia-pinclip/', d: 'Cambia la cámara de acción en segundos sin cambiar el ángulo.' },
    { t: 'SNAPSNAP', h: K + '/tecnologia-snapsnap/', d: 'El equipo adecuado en el momento adecuado.' },
    { t: 'FIDGUARD', h: K + '/tecnologia-fidguard/', d: 'Inhibe el crecimiento bacteriano dentro de la botella.' }] },
  { t: 'NAVES', h: K + '/categoria-producto/ciclismo/bicicletas/', hijos: [
    ['Cross Country', 'cross-country'], ['Cuadros', 'cuadros-bicicletas'], ['Downhill', 'downhill'], ['e-Bike Enduro / Trail', 'e-bike-enduro-trail'],
    ['e-Bike Light', 'e-bike-light'], ['Enduro / Trail', 'enduro-trail'], ['Superenduro', 'superenduro']].map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/bicicletas/${c}/` }))
    .concat([{ t: 'De fábrica a pedido', h: 'https://bikes.kuranko.pe/' }]) },
  { t: 'COMPONENTES', h: K + '/categoria-producto/ciclismo/', mega: true, hijos: [
    ['SUSPENSIONES Y SHOCKS', 'amortiguador'], ['DIRECCIÓN', 'direccion'], ['FRENOS', 'frenos'], ['TRANSMISIÓN', 'transmision'], ['RUEDAS', 'ruedas'],
    ['SILLINES Y TIJAS', 'sillines-y-tijas'], ['PARTES DEL CUADRO', 'partes-para-cuadros']].map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/${c}/` })) },
  { t: 'ACCESORIOS', h: K + '/categoria-producto/ciclismo/accesorios/', hijos: [
    ['Bidones & portabidones', 'bidones-portabidones'], ['Equipamiento para celulares', 'equipamiento-para-celulares-accesorios'],
    ['Equipamiento para grabar y fotografiar', 'equipamiento-para-grabar-y-fotografiar-accesorios'], ['Iluminación', 'iluminacion'],
    ['Mochilas, Bolsas y Bolsas de hidratación', 'mochilas-bolsas']].map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/accesorios/${c}/` })) },
  { t: 'TALLER', h: K + '/categoria-producto/ciclismo/taller/', hijos: [
    ['Herramientas generales', 'herramientas-generales'], ['Herramientas según módulos', 'herramientas-segun-modulos'], ['Herramientas para frenos', 'herramientas-para-frenos'],
    ['Minitools', 'minitools'], ['Productos de mantenimiento & lubricantes', 'productos-de-mantenimiento-lubricantes'], ['Soportes de montaje', 'soportes-de-montaje']]
    .map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/taller/${c}/` })) },
  { t: 'ROPA', h: K + '/categoria-producto/ciclismo/ropa/', hijos: [['Coderas', 'coderas'], ['Culote', 'culote'], ['Medias', 'medias'], ['Rodilleras', 'rodilleras'], ['Zapatillas', 'zapatillas']]
    .map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/ropa/${c}/` })) },
  { t: 'A PEDIDO', h: K + '/categoria-producto/ciclismo/?filter_disponibilidad=a-pedido', hijos: [
    ['SUSPENSIONES Y SHOCKS', 'amortiguador'], ['DIRECCIÓN', 'direccion'], ['FRENOS', 'frenos'], ['TRANSMISIÓN', 'transmision'], ['RUEDAS', 'ruedas'], ['SILLINES Y TIJAS', 'sillines-y-tijas'],
    ['ACCESORIOS', 'accesorios'], ['ROPA', 'ropa'], ['TALLER', 'taller'], ['NAVES', 'bicicletas']].map(([t, c]) => ({ t, h: `${K}/categoria-producto/ciclismo/${c}/?filter_disponibilidad=a-pedido` })) },
  { t: 'MARKETPLACE', h: K + '/categoria-producto/marketplace/ciclismo-marketplace/', hijos: [] }
];
const ENTIDADES = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–', mdash: '—', iexcl: '¡', reg: '®' };
const decodificar = t => String(t).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENTIDADES[e.toLowerCase()] ?? m));
const attr = (a, n) => { const m = a.match(new RegExp('\\b' + n + '="([^"]*)"')); return m ? decodificar(m[1]) : ''; };
// Lee el <ul id="menu-main"> de la portada de kuranko.pe (tema Goya) sin dependencias.
function leerMenuKuranko(html) {
  const ini = html.indexOf('id="menu-main"'); if (ini < 0) return null;
  const desde = html.lastIndexOf('<ul', ini);
  const re = /<(\/?)([a-z][a-z0-9]*)\b([^>]*)>|<!--[\s\S]*?-->|([^<]+)/gi;
  re.lastIndex = desde;
  const raiz = []; const pilaListas = []; const pilaLi = []; let lista = null, enA = null, enLabel = 0, spans = [];
  let m;
  while ((m = re.exec(html))) {
    const [, cierre, tag0, at, texto] = m;
    if (tag0 === undefined && texto === undefined) continue; // comentario
    if (texto !== undefined) {
      const tx = decodificar(texto).replace(/\s+/g, ' ');
      if (enA && tx.trim()) { if (enLabel) enA.d = (enA.d + tx).trimStart(); else enA.t = (enA.t + tx).trimStart(); }
      continue;
    }
    const tag = tag0.toLowerCase();
    if (tag === 'ul') {
      if (!cierre) { const nueva = lista === null ? raiz : (pilaLi.length ? pilaLi[pilaLi.length - 1].hijos : raiz); pilaListas.push(lista); lista = nueva; }
      else { lista = pilaListas.pop(); if (lista === null) break; }
    } else if (tag === 'li') {
      if (!cierre) { const it = { t: '', h: '', d: '', img: '', mega: /menu-item-mega-parent/.test(attr(at, 'class')), hijos: [] }; (lista || raiz).push(it); pilaLi.push(it); }
      else pilaLi.pop();
    } else if (tag === 'a') {
      if (!cierre && pilaLi.length) { enA = pilaLi[pilaLi.length - 1]; enA.h = attr(at, 'href'); } else if (cierre) enA = null;
    } else if (tag === 'span') {
      if (!cierre) { const lab = /menu-label/.test(attr(at, 'class')); spans.push(lab); if (lab) enLabel++; }
      else if (spans.pop()) enLabel--;
    } else if (tag === 'img' && enA && !enA.img) enA.img = attr(at, 'data-src') || attr(at, 'src');
    // otras etiquetas (i, svg, b…) se ignoran
  }
  const limpiar = arr => arr.filter(i => i.t.trim() && i.h).map(i => ({ t: i.t.trim(), h: i.h, ...(i.d.trim() ? { d: i.d.trim().slice(0, 160) } : {}), ...(i.img ? { img: i.img } : {}), ...(i.mega ? { mega: true } : {}), hijos: limpiar(i.hijos) }));
  const menu = limpiar(raiz);
  return menu.length >= 3 ? menu : null;
}
let cabeceraCache = null;
async function cabeceraKuranko() {
  if (cabeceraCache && Date.now() - cabeceraCache.t < 6 * 3600e3) return cabeceraCache;
  try {
    const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 12000);
    const r = await fetch(K + '/', { signal: ctrl.signal, headers: { 'User-Agent': 'KurankoBikes/1.0 (+https://bikes.kuranko.pe)' } }); clearTimeout(to);
    const menu = leerMenuKuranko(await r.text());
    if (!menu) throw new Error('no se encontró el menú');
    cabeceraCache = { menu, fuente: 'kuranko.pe', t: Date.now() };
  } catch (e) {
    console.warn('[bikes] menú de kuranko.pe:', e.message);
    cabeceraCache = { menu: (cabeceraCache && cabeceraCache.fuente === 'kuranko.pe') ? cabeceraCache.menu : MENU_RESPALDO, fuente: cabeceraCache?.fuente === 'kuranko.pe' ? 'kuranko.pe (anterior)' : 'respaldo', t: Date.now() - 5.5 * 3600e3 };
  }
  return cabeceraCache;
}
// Archivos de kuranko.pe que se sirven desde bikes.kuranko.pe (las fuentes necesitan el mismo dominio)
const ACTIVOS = {
  'URW-DIN-normal.woff2': ['/wp-content/uploads/2023/06/URW-DIN-normal.woff2', 'font/woff2'],
  'Unvidia-Bold.woff2': ['/wp-content/uploads/2023/06/Unvidia-Bold.woff2', 'font/woff2'],
  'logo.png': ['/wp-content/uploads/2024/03/Imagotipo-2-color-1.png', 'image/png'],
  'whatsapp.png': ['/wp-content/uploads/2023/11/boton-whastapp.png', 'image/png'],
  'ubicacion.png': ['/wp-content/uploads/2023/11/geo_location_map_marker_icon_208543-1.png', 'image/png']
};
const activosCache = new Map();

// ── Leer la ficha de un modelo en la web de la marca (fotos y descripción) ─────
const dnsP = require('dns').promises;
let ipPrivada = () => false;
try { ipPrivada = require('./precio-importado')._interno.ipPrivada; } catch (e) { /* sin bloqueo extra */ }
function leerFichaHtml(html, base) {
  const meta = n => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*content=["']([^"']*)["']`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${n}["']`, 'i')); return m ? decodificar(m[1]).trim() : ''; };
  const abs = u => { try { return new URL(decodificar(u), base).href; } catch (e) { return null; } };
  const imgs = [], add = u => { const a = u && abs(String(u).split(' ')[0]); if (a && /^https?:/i.test(a) && !/\.svg(\?|$)|logo|icon|sprite|favicon|placeholder|blank|pixel|badge|flag|payment|[-_]geo[-_.]|geometr|size-?guide|sizing/i.test(a) && !imgs.includes(a)) imgs.push(a); };
  let titulo = meta('og:title'), desc = '';
  // JSON-LD Product: nombre, descripción e imágenes
  for (const b of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const visitar = o => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(visitar);
        if (/Product/i.test([].concat(o['@type'] || []).join())) { if (!titulo && o.name) titulo = decodificar(o.name); if (!desc && o.description) desc = decodificar(String(o.description)); [].concat(o.image || []).forEach(i => add(typeof i === 'string' ? i : i && (i.url || i.contentUrl))); }
        if (o['@graph']) visitar(o['@graph']); };
      visitar(JSON.parse(b[1].trim()));
    } catch (e) {}
  }
  // og:image suele ser una imagen genérica de la marca (logo o «share»): solo se usa si no hay otras fotos
  const og = [...html.matchAll(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/gi)].map(m => abs(m[1])).filter(u => u && !/share|default|logo/i.test(u));
  // Fotos grandes de la página (src, data-src, srcset: se toma la de mayor tamaño)
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const srcset = (tag.match(/\b(?:data-)?srcset=["']([^"']+)["']/i) || [])[1];
    if (srcset) { const ult = srcset.split(',').map(x => x.trim().split(/\s+/)).sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0))[0]; if (ult) add(ult[0]); }
    add((tag.match(/\b(?:data-src|data-lazy-src|data-original|src)=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i) || [])[1]);
    if (imgs.length >= 400) break;
  }
  if (!desc) desc = meta('og:description') || meta('description');
  desc = desc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500);
  let imagenes = elegirImagenes(imgs, base);
  if (!imagenes.length) imagenes = elegirImagenes(og, base);
  const todas = [...html.matchAll(/\b(?:data-src|data-lazy-src|src)=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/gi)].map(m => abs(m[1])).filter(Boolean);
  return { titulo: titulo.slice(0, 200), descripcion: desc, imagenes: imagenes.slice(0, 16), geo: fotoGeometria(todas) };
}
// De todas las fotos de la página: si varias llevan el nombre del modelo en el archivo, solo esas;
// y de cada foto repetida en varios tamaños, la más grande (ej. Mondraker: 366x250_ vs 2000_).
function elegirImagenes(imgs, base) {
  // Slug de la página sin el código final que agregan algunas marcas (ej. f-trick-26 + 6a509abeb8840)
  const slugPag = (String(base).split('?')[0].split('/').filter(Boolean).pop() || '').toLowerCase().replace(/[0-9a-f]{13}$/, '');
  const tam = u => { let m = u.match(/[-_/](\d{1,4})x(\d{1,4})_/); if (m) return Math.max(+m[1], +m[2]);
    m = u.match(/[-_/](\d{3,4})_/) || u.match(/[-_](\d{3,4})w\b/) || u.match(/[?&](?:w|width)=(\d+)/); return m ? +m[1] : 800; };
  // Clave de cada foto sin el tamaño, pero con su código único: así el mismo archivo en 366x250 y 2000 cuenta una vez,
  // y dos colores con el mismo nombre (ej. Kaoz: kaoz.jpg en dos colores, códigos distintos) cuentan como fotos distintas
  const cola = u => u.split('?')[0].split('/').pop().replace(/^\d+-[\dx]+_/i, '').replace(/[-_]\d{2,4}x\d{2,4}(?=\.)/, '').toLowerCase();
  let lista = imgs;
  if (slugPag.length > 3) { const del = imgs.filter(u => cola(u).includes(slugPag)); if (del.length >= 2) lista = del; }
  const mejor = new Map();
  for (const u of lista) { const k = cola(u); const prev = mejor.get(k); if (!prev || tam(u) > tam(prev)) mejor.set(k, u); }
  // Solo las fotos grandes: las miniaturas de menús y «otros modelos» quedan fuera (ej. 2000_ sí, 366x250_ y 300_ no)
  const vals = [...mejor.values()], max = Math.max(0, ...vals.map(tam));
  return vals.filter(u => tam(u) >= Math.max(400, Math.min(1000, max * 0.6)));
}
// HTML → texto con saltos de línea (para leer especificaciones)
function htmlATexto(html) {
  return decodificar(String(html).replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h\d|dt|dd|section|table)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
// Especificaciones sin IA: pares "Título corto" + "valor" a partir de la sección de especificaciones
function specsSimples(texto) {
  const i = inicioSpecs(texto);
  if (i < 0) return [];
  let bloque = texto.slice(i, i + 12000);
  const fin = bloque.slice(200).search(/\n\s*(Guía de tallas|Geometr[íi]a(?:\s*\/\s*\w+)?|Geometry(?:\s*\/\s*\w+)?|Size guide|Spare parts|Repuestos)\s*\n/i); // hasta donde empieza la geometría
  if (fin > 0) bloque = bloque.slice(0, fin + 200);
  const lineas = bloque.split('\n').map(l => l.trim()).filter(Boolean);
  const out = [];
  // Formato "Horquilla · Fox 38…" en una sola línea
  for (const l of lineas) { const m = l.match(/^([A-ZÁÉÍÓÚÑ][\wÁÉÍÓÚÑáéíóúñ ]{1,30}?)\s*[·:]\s+(.{3,300})$/); if (m) out.push({ k: m[1].trim(), v: m[2].trim() }); if (out.length >= 30) break; }
  if (out.length >= 4) return out;
  out.length = 0; lineas.shift();
  for (let k = 0; k < lineas.length - 1 && out.length < 30; k++) {
    const a = lineas[k], b = lineas[k + 1];
    if (a.length <= 32 && /^[A-ZÁÉÍÓÚÑa-z]/.test(a) && !/[.:]$/.test(a) && (b.length > a.length || /\d/.test(b)) && b.length < 400) { out.push({ k: a, v: b }); k++; }
  }
  return out;
}
// Descripción sin IA (si la página no trae una): se arma con las especificaciones clave
function descDeSpecs(nombre, specs) {
  const v = re => { const x = specs.find(s => re.test(s.k)); return x ? x.v.split(/[,.]/)[0].trim() : ''; };
  const partes = [[/cuadro|frame/i, 'cuadro'], [/horquilla|fork/i, 'horquilla'], [/amortiguador|shock/i, 'amortiguador'], [/motor/i, 'motor'], [/bater/i, 'batería'], [/cambio|transmisi|derailleur/i, 'transmisión'], [/freno|brake/i, 'frenos'], [/direcci[oó]n|headset/i, 'dirección'], [/potencia|stem/i, 'potencia']]
    .map(([re, n]) => { const x = v(re); return x ? `${n} ${x}` : ''; }).filter(Boolean).slice(0, 5);
  // Los framesets traen solo cuadro (y a veces amortiguador, dirección o potencia): basta con una parte
  return partes.length >= (/frameset|cuadro|frame\b/i.test(nombre) ? 1 : 2) ? `${nombre}: ${partes.join(', ')}.` : '';
}
// Con IA (Gemini): resumen de venta y datos clave a partir del texto de la página
// Dónde empiezan las especificaciones: título, o la zona donde aparecen horquilla y frenos juntos
function inicioSpecs(texto) {
  // El título de la sección, seguido de cerca por cuadro/horquilla (así no se confunde con un menú)
  for (const m of texto.matchAll(/ESPECIFICACIONES|SPECIFICATIONS|FICHA T[ÉE]CNICA|TECHNISCHE DATEN|SPECS\b/gi))
    if (/Cuadro|Frame|Rahmen|Horquilla|Fork|Gabel/i.test(texto.slice(m.index, m.index + 700))) return m.index;
  for (const m of texto.matchAll(/Horquilla|Fork\b|Gabel/g)) { const w = texto.slice(Math.max(0, m.index - 2500), m.index + 2500); if (/Freno|Brake|Bremse/.test(w) && /Cuadro|Frame|Rahmen/.test(w)) return Math.max(0, w.search(/Cuadro|Frame|Rahmen/) + Math.max(0, m.index - 2500) - 50); }
  return -1;
}
let ultimoErrorIA = '', modeloIAok = '', modeloIAelegido = '';
// Llama a Gemini probando modelos: el que funcionó la última vez, el configurado, los conocidos y el que sugiera Google
// en su mensaje de error («use models/gemini-x.y-flash»). Devuelve el texto, o '' y deja el motivo en ultimoErrorIA.
// Modelos de Gemini que la clave puede usar (lista oficial de Google), los «flash» más nuevos primero. Se refresca cada 6 h.
let modelosIA = { t: 0, lista: [], todos: [] }, pruebasIA = null;
async function modelosDisponibles(key) {
  if (Date.now() - modelosIA.t < 6 * 3600e3 && modelosIA.lista.length) return modelosIA.lista;
  try {
    const j = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`).then(r => r.json());
    const ver = n => (String(n).match(/(\d+(?:\.\d+)?)/) || [0, 0])[1] * 1;
    // todos: cualquier Gemini que genere texto (para elegir a mano); lista: los estables, para el modo automático
    const orden = (a, b) => (/flash/.test(b.id) - /flash/.test(a.id)) || (/lite/.test(a.id) - /lite/.test(b.id)) || ver(b.id) - ver(a.id);
    const todos = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name) && !/embedding|tts|image-gen|audio|live/i.test(m.name))
      .map(m => ({ id: m.name.replace(/^models\//, ''), nombre: m.displayName || m.name })).sort(orden);
    const lista = todos.filter(m => !/thinking-exp|exp-|preview|image|vision/i.test(m.id));
    if (todos.length) modelosIA = { t: Date.now(), lista, todos };
  } catch (e) {}
  return modelosIA.lista;
}
// Prueba un solo modelo (sin pasar a otros): para que el usuario vea cuáles funcionan con su clave
async function probarModelo(key, mdl) {
  const t0 = Date.now();
  try {
    const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 20000);
    const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`, { method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: 'Responde solo este JSON: {"ok": true}' }] }], generationConfig: { temperature: 0, response_mime_type: 'application/json' } }) });
    clearTimeout(to);
    const j = await g.json().catch(() => ({}));
    if (!g.ok || j.error) { const msg = String((j.error && j.error.message) || 'HTTP ' + g.status);
      return { id: mdl, ok: false, error: g.status === 429 || /exhausted|quota/i.test(msg) ? 'cuota agotada o límite por minuto' : g.status === 503 || /overload|high demand/i.test(msg) ? 'saturado ahora' : /no longer available|not found|not supported/i.test(msg) ? 'no disponible para tu clave' : msg.split('.')[0].slice(0, 80) }; }
    return { id: mdl, ok: true, ms: Date.now() - t0 };
  } catch (e) { return { id: mdl, ok: false, error: e.name === 'AbortError' ? 'tardó demasiado' : e.message }; }
}
// Llama a Gemini probando modelos: el elegido en el panel, el que funcionó la última vez, los de la lista de Google
// y el que sugiera Google en su mensaje de error. Devuelve el texto, o '' y deja en ultimoErrorIA el motivo de cada intento.
async function llamarGemini(prompt, temperatura = 0.2, espera = 40000, adjunto = null) {
  const key = process.env.GEMINI_API_KEY; if (!key) { ultimoErrorIA = 'Falta GEMINI_API_KEY'; return ''; }
  const limpio = m => String(m || '').replace(/^models\//, '').replace(/[^a-zA-Z0-9.\-]/g, '');
  const lista = (await modelosDisponibles(key)).map(m => m.id);
  const cola = [modeloIAelegido, modeloIAok, process.env.BIKES_GEMINI_MODEL, ...lista.slice(0, 6), 'gemini-3.8-flash', 'gemini-3.6-flash'].map(limpio).filter(Boolean);
  const probados = new Set(), reintentos = {}, errores = [];
  ultimoErrorIA = '';
  while (cola.length && probados.size < 8) {
    const mdl = cola.shift(); if (probados.has(mdl)) continue; probados.add(mdl);
    try {
      const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), espera);
      const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`, { method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [...(adjunto ? [{ inline_data: { mime_type: adjunto.mime, data: adjunto.data } }] : []), { text: prompt }] }], generationConfig: { temperature: temperatura, response_mime_type: 'application/json' } }) });
      clearTimeout(to);
      const j = await g.json().catch(() => ({}));
      if (!g.ok || j.error) {
        const msg = (j.error && j.error.message) || 'HTTP ' + g.status;
        // Saturado (429/503/«overloaded»): espera y reintenta el mismo modelo hasta 2 veces antes de pasar a otro
        if ((g.status === 429 || g.status === 503 || /overload|exhausted|try again|high demand/i.test(msg)) && (reintentos[mdl] || 0) < 2) {
          reintentos[mdl] = (reintentos[mdl] || 0) + 1; probados.delete(mdl); cola.unshift(mdl);
          await new Promise(r => setTimeout(r, reintentos[mdl] * 3000)); continue;
        }
        errores.push(`${mdl}: ${String(msg).split('.')[0].slice(0, 90)}`);
        for (const m of String(msg).matchAll(/models\/([a-z0-9.\-]+)/gi)) if (!probados.has(limpio(m[1]))) cola.unshift(limpio(m[1])); // el que recomienda Google
        continue;
      }
      const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(x => x.text).join('') || '';
      if (txt) { modeloIAok = mdl; ultimoErrorIA = ''; return txt; }
      errores.push(`${mdl}: respuesta vacía`);
    } catch (e) { errores.push(`${mdl}: ${e.name === 'AbortError' ? 'tardó demasiado' : e.message}`.slice(0, 120)); }
  }
  ultimoErrorIA = ('IA sin respuesta · ' + errores.join(' · ')).slice(0, 600);
  return '';
}
async function fichaIA(texto, nombre) {
  const key = process.env.GEMINI_API_KEY; if (!key) return null;
  const i = inicioSpecs(texto);
  const trozo = i >= 0 ? texto.slice(Math.max(0, i - 2500), i + 9000) : texto.slice(Math.min(3000, texto.length / 4), Math.min(3000, texto.length / 4) + 11000);
  const prompt = `Eres redactor de una tienda de bicicletas en Perú. Con el texto de la página oficial de la bicicleta «${nombre}», responde SOLO JSON:
{"descripcion": "2 a 3 frases en español neutro, para vender, sin inventar nada que no esté en el texto",
 "categoria": "Downhill|Bike Park|Enduro|Trail|XC|Gravel|E-MTB|Dirt|Kids|Ruta u otra breve",
 "recorrido": "ej. 165/170 mm o vacío", "rec_del": 170, "rec_tras": 165, "material": "Carbono, Aluminio o Carbono/Aluminio", "aro": "29, 27.5 o Mullet (si usa 29 adelante y 27.5 atrás)",
 "motor": "solo e-bikes, ej. Bosch CX Gen5 · 800 Wh", "peso": "ej. 23.5 kg o vacío",
 "specs": [{"k": "Cuadro", "v": "valor resumido (máx. 120 caracteres)"}],
 "tallas": [{"t": "M", "min": 170, "max": 180}],
 "garantia": "solo si el texto la menciona, ej. Cuadro: 5 años · Componentes: 2 años; si no, vacío"}
En "tallas" pon la altura recomendada del ciclista en cm por talla SOLO si el texto trae esa tabla; si no, [].
En "specs" pon hasta 18 filas en español (Cuadro, Horquilla, Amortiguador, Motor, Batería, Transmisión, Frenos, Ruedas, Neumáticos, Tija, Tallas…), con valores resumidos.
TEXTO:
${trozo}`;
  ultimoErrorIA = '';
  const txt = await llamarGemini(prompt, 0.2, 40000);
  if (!txt) { console.warn('[bikes] ficha IA', ultimoErrorIA); return null; }
  try {
    const o = JSON.parse(txt);
    const corto = (v, n) => String(v || '').trim().slice(0, n);
    return { descripcion: corto(o.descripcion, 900), categoria: corto(o.categoria, 40), recorrido: corto(o.recorrido, 40), material: corto(o.material, 60), aro: corto(o.aro, 20),
      motor: corto(o.motor, 120), peso: corto(o.peso, 20), specs: (Array.isArray(o.specs) ? o.specs : []).slice(0, 20).map(x => ({ k: corto(x.k, 40), v: corto(x.v, 160) })).filter(x => x.k && x.v),
      rec_del: Math.round(num(o.rec_del)) || 0, rec_tras: Math.round(num(o.rec_tras)) || 0,
      tallas: (Array.isArray(o.tallas) ? o.tallas : []).slice(0, 10).map(x => ({ t: corto(x.t, 10), min: Math.round(num(x.min)), max: Math.round(num(x.max)) })).filter(x => x.t && x.min > 100 && x.max > x.min && x.max < 230),
      garantia: corto(o.garantia, 200) };
  } catch (e) { console.warn('[bikes] ficha IA', e.message); return null; }
}
// Lee una o varias páginas de la marca (separadas por espacio, coma o salto) y junta sus links de modelos.
// Si no encuentra ninguno, explica qué recibió el servidor (bloqueo, redirección, página vacía).
async function linksDeVarias(urls) {
  const lista = String(urls || '').split(/[\s,]+/).filter(u => /^https?:\/\//i.test(u)).slice(0, 5);
  if (!lista.length) throw new Error('Pega un link de la marca');
  const todos = [], vistos = new Set(), diag = [];
  for (const url of lista) {
    try {
      const pag = await leerFicha(url, { soloHtml: true });
      const ls = linksDeModelos(pag.html, pag.url);
      for (const l of ls) if (!vistos.has(l.slug)) { vistos.add(l.slug); todos.push(l); }
      if (pag.url !== url) diag.push(`${url} redirigió a ${pag.url}`);
      if (!ls.length) diag.push(`${url} → ${pag.url !== url ? 'redirigió a ' + pag.url + ', ' : ''}${Math.round(pag.html.length / 1024)} KB, título «${((pag.html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim().slice(0, 80)}»`);
    } catch (e) { diag.push(`${url} → ${e.message}`); }
  }
  return { links: todos, diag };
}
// Links de modelos en una página de la marca (mismo dominio e idioma), para la carga masiva
function linksDeModelos(html, base) {
  // href y también data-url / data-href (ej. el histórico de temporadas de Mondraker)
  return filtrarLinks([...html.matchAll(/(?:href|data-url|data-href)=["']([^"'#?]+)["']/gi)].map(m => decodificar(m[1])), base);
}
function filtrarLinks(urls, base) {
  const b = new URL(base); const pref = b.pathname.split('/').filter(Boolean).slice(0, 2).join('/');
  const out = new Map();
  for (const x of urls) {
    let u; try { u = new URL(String(x).split('#')[0].split('?')[0], b); } catch (e) { continue; }
    if (u.hostname !== b.hostname) continue;
    const partes = u.pathname.split('/').filter(Boolean);
    if (partes.length < 1 || (pref && !u.pathname.slice(1).startsWith(pref))) continue;
    const sl = partes[partes.length - 1].toLowerCase();
    if (!/[a-z]/.test(sl) || sl.length < 3 || /\.(jpe?g|png|pdf|css|js)$/.test(sl)) continue;
    const det = h => /season-history\/detail|\/detail\//.test(h);
    if (!out.has(sl) || (!det(out.get(sl)) && det(u.href))) out.set(sl, u.href); // mejor la ficha de temporada que la del menú
  }
  // Primero las fichas de temporada (season-history/detail), que traen fotos grandes y especificaciones
  return [...out.entries()].map(([slug, url]) => ({ slug, url })).sort((a, c) => (/season-history\/detail|\/detail\//.test(c.url) ? 1 : 0) - (/season-history\/detail|\/detail\//.test(a.url) ? 1 : 0));
}
const IGNORAR_TOK = new Set(['mx', 'mullet', '29', '275', '27', '5', '2025', '2026', '2027', 'my26', 'my27']);
// Tokens de un nombre o slug; quita códigos pegados al final (ej. "foxy-carbon-rr68f09832861fb" → foxy carbon rr)
const VERSION_TOK = new Set(['s', 'r', 'rr', 'x', 'xr', 'rx', 'rs', 'sl', 'lt', 'e', 'flat', 'unlimited', 'axs', 'grx', 'team', 'pro', 'comp', 'race']);
const tokensDe = t => slug(t).replace(/(.)[0-9a-f]{13}$/, '$1').replace(/^(.*?[a-z])(?:[0-9a-f]{8,}|\d{6,})$/, '$1').split('-').filter(x => x && !IGNORAR_TOK.has(x));
// Empareja cada modelo del catálogo con el link más parecido: uno debe contener todas las palabras del otro
// (ej. "SUMMUM R MX" ↔ summum-r-quasar-blue), gana el de mayor parecido.
function emparejarModelos(modelos, links) {
  const out = {};
  for (const mo of modelos) {
    const mt = tokensDe(mo); if (!mt.length) continue; const ms = new Set(mt); let best = null, bs = 0;
    for (const l of links) {
      const lt = tokensDe(l.slug); if (!lt.length) continue; const ls = new Set(lt);
      if (!(lt.every(t => ms.has(t)) || mt.every(t => ls.has(t)))) continue;
      // Las palabras que distinguen versiones no pueden sobrar: ZENDIT S ≠ zendit-rr-s, ZENDIT LT RR ≠ zendit-rr, KAOZ ≠ kaoz-frameset
      if (lt.some(t => !ms.has(t) && (VERSION_TOK.has(t) || t === 'frameset' || /^\d+$/.test(t))) || mt.some(t => !ls.has(t) && (VERSION_TOK.has(t) || t === 'frameset' || /^\d+$/.test(t)))) continue;
      const inter = mt.filter(t => ls.has(t)).length, union = new Set([...mt, ...lt]).size, sc = inter / union;
      const minimo = mt.every(t => ls.has(t)) ? 0.3 : 0.5; // si el link contiene todo el nombre del modelo, basta menos parecido
      if (inter >= Math.min(2, mt.length) && sc >= minimo && sc > bs) { bs = sc; best = l; }
    }
    if (best) out[mo] = best.url;
  }
  return out;
}

// Tiendas Shopify (ej. Zerode): la galería se carga con JavaScript y en el HTML no salen las fotos del producto.
// Shopify publica el producto en /products/<handle>.json con todas sus fotos en orden: se usan esas.
async function fotosShopify(url) {
  let u; try { u = new URL(url); } catch (e) { return []; }
  const m = u.pathname.match(/\/products\/([^/?#.]+)/); if (!m || !/^https?:$/.test(u.protocol)) return [];
  const ips = await dnsP.lookup(u.hostname, { all: true }).catch(() => []);
  if (!ips.length || ips.some(x => ipPrivada(x.address))) return [];
  try {
    const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 10000);
    const r = await fetch(`${u.origin}${u.pathname.slice(0, u.pathname.indexOf('/products/'))}/products/${m[1]}.json`, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'application/json' } });
    clearTimeout(to);
    if (!r.ok) return [];
    const j = await r.json(); const imgs = ((j && j.product && j.product.images) || []).map(x => x && x.src).filter(Boolean)
      .map(x => String(x).replace(/^\/\//, 'https://')).filter(x => /^https:\/\//i.test(x) && !EXCLUIR_IMG.test(x));
    return [...new Set(imgs)].slice(0, 16);
  } catch (e) { return []; }
}
async function leerFicha(url, opciones = {}) {
  let u; try { u = new URL(url); } catch (e) { throw new Error('El link no es válido'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Solo links http(s)');
  const ips = await dnsP.lookup(u.hostname, { all: true }).catch(() => []);
  if (!ips.length || ips.some(x => ipPrivada(x.address))) throw new Error('No se pudo abrir ese dominio');
  const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 15000);
  const r = await fetch(u.href, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'es,en;q=0.8' } });
  clearTimeout(to);
  if (!r.ok) throw new Error(`La página respondió ${r.status}`);
  const html = (await r.text()).slice(0, 4e6);
  if (opciones.soloHtml) return { html, url: r.url || u.href };
  const f = leerFichaHtml(html, r.url || u.href);
  if (/\/products\//.test(u.pathname) && /cdn\.shopify|\/cdn\/shop\/|Shopify\./.test(html)) { const sh = await fotosShopify(u.href); if (sh.length) f.imagenes = sh; }
  return { ...(await completarFicha(f, htmlATexto(html), opciones)), url: u.href };
}
// Ficha leída en el navegador del usuario (lector): fotos y texto ya extraídos allá
const EXCLUIR_IMG = /\.svg(\?|$)|logo|share|icon|sprite|favicon|placeholder|blank|pixel|badge|flag|payment|[-_]geo[-_.]|geometr|size-?guide|sizing/i;
async function fichaDesdeNavegador(url, imgs, texto, nombre) {
  const todas = (Array.isArray(imgs) ? imgs : []).map(String).filter(u => /^https?:\/\//i.test(u));
  const lista = [...new Set(todas.filter(u => !EXCLUIR_IMG.test(u)))].slice(0, 400);
  const f = { titulo: nombre, descripcion: '', imagenes: elegirImagenes(lista, url).slice(0, 16), geo: fotoGeometria(todas) };
  if (/\/products\//.test(String(url)) && todas.some(u => /cdn\.shopify|\/cdn\/shop\//.test(u))) { const sh = await fotosShopify(url); if (sh.length) f.imagenes = sh; }
  return { ...(await completarFicha(f, String(texto || '').slice(0, 200000), { nombre })), url };
}
// Tabla de geometría a partir del texto de la ficha (filas A, B, C… con un valor por talla, en mm o grados)
const RE_TALLA_GEO = /^(XXS|XS|S|S\/M|SM|M|M\/L|ML|L|L\/XL|LXL|XL|XXL|S[1-6]|[1-6]|\d{2}(?:\.\d)?|One size|Única|Unica)$/i;
function geometriaDeTexto(texto) {
  const t = String(texto || ''); const i = t.search(/\n\s*(Frame size|Talla(?: de cuadro)?|Size)\s*\n/i);
  if (i < 0) return null;
  const L = t.slice(i, i + 20000).split('\n').map(x => x.trim()).filter(x => x && x !== '&nbsp;').slice(1);
  let k = 0; const tallas = [];
  while (k < L.length && RE_TALLA_GEO.test(L[k])) tallas.push(L[k++].toUpperCase().replace('ML', 'M/L'));
  if (!tallas.length && L[0] && /^[A-Z]{1,2}$/.test(L[1] || '')) { tallas.push('Única'); k = 1; } // talla única (ej. F-Trick 26)
  if (!tallas.length) return null;
  // Algunas marcas repiten las tallas para dos configuraciones (ej. vainas estándar y cortas): se usa la primera
  let n = tallas.length; if (n % 2 === 0 && tallas.slice(0, n / 2).join() === tallas.slice(n / 2).join()) n = n / 2;
  const esValor = x => /^[-–]?\s?\d+(?:[.,]\d+)?\s?(mm|°|º)?$/i.test(x), esPulg = x => /^[-–]?\s?\d+(?:[.,]\d+)?\s?("|”|in)$/i.test(x);
  const filas = [];
  while (k < L.length && filas.length < 30) {
    let letra = '';
    if (/^[A-Z]{1,2}$/.test(L[k])) letra = L[k++];
    const nombre = L[k];
    if (!nombre || esValor(nombre) || nombre.length > 60) break;
    k++;
    const vals = [];
    while (k < L.length && (esValor(L[k]) || esPulg(L[k]))) { if (esValor(L[k])) vals.push(L[k].replace(/^([-–])\s+/, '-').replace(/\s+/g, ' ')); k++; }
    if (vals.length < n) break;
    filas.push({ l: letra, n: nombre.slice(0, 50), v: vals.slice(0, n) });
  }
  // Valores sin unidad: si la fila no es de ángulo, son milímetros
  for (const f of filas) f.v = f.v.map(v => /mm|°|º/.test(v) ? v : v + (/[áa]ngulo|angle/i.test(f.n) ? '°' : ' mm'));
  return filas.length >= 3 ? { tallas: tallas.slice(0, n), filas } : null;
}
// Geometría escrita por talla, en bloques (ej. Zerode): «MEDIUM» y debajo «Reach: 455 mm», «HT Angle: 63,5°»…
// Las tallas sin datos («Under construction») se omiten. Los nombres comunes en inglés se pasan a español.
const TALLA_BLOQUE = { SHORT: 'S', LONG: 'L', 'EXTRA LONG': 'XL', 'EXTRA SMALL': 'XS', 'X-SMALL': 'XS', XSMALL: 'XS', SMALL: 'S', MEDIUM: 'M', LARGE: 'L', 'EXTRA LARGE': 'XL', 'X-LARGE': 'XL', XLARGE: 'XL', 'XX-LARGE': 'XXL', 'XXL': 'XXL', XL: 'XL', XS: 'XS', S: 'S', M: 'M', L: 'L' };
const GEO_ES = [[/^reach$/i, 'Reach'], [/^stack$/i, 'Stack'], [/^(st|seat ?tube) angle$/i, 'Ángulo del tubo de sillín'], [/^(ht|head ?tube) angle$/i, 'Ángulo de dirección'],
  [/^(st|seat ?tube) length$/i, 'Largo del tubo de sillín'], [/^(ht|head ?tube) length$/i, 'Largo del tubo de dirección'], [/^(top tube effective|effective top tube|ett)$/i, 'Tubo superior efectivo'],
  [/^front[- ]?cent(er|re)$/i, 'Front center'], [/^(cs|chain ?stay) length$|^chain ?stays?$/i, 'Largo de vainas'], [/^bb height$/i, 'Altura del pedalier'], [/^bb drop$/i, 'Caída del pedalier'],
  [/^wheel ?base$/i, 'Distancia entre ejes'], [/^stand ?over( height)?$/i, 'Altura libre (standover)'], [/^fork (length|travel)$/i, 'Horquilla'], [/^offset$/i, 'Offset']];
function geometriaPorBloques(texto) {
  // Se prueba desde cada mención de «Geometry»/«Sizes» (la palabra puede salir antes en el menú o la descripción)
  const t = String(texto || '');
  for (const m of t.matchAll(/GEOMETR(Y|ÍA|IA)\b|\bSIZES\b/gi)) { const g = geoBloquesDesde(t.slice(m.index, m.index + 15000)); if (g) return g; }
  return null;
}
function geoBloquesDesde(trozo) {
  const L = trozo.split('\n').map(x => x.trim()).filter(Boolean);
  const talla = x => TALLA_BLOQUE[x.toUpperCase().replace(/\s+/g, ' ').replace(/:$/, '')] || null;
  const bloques = []; let act = null;
  for (const l of L.slice(0, 400)) {
    const tl = talla(l);
    if (tl) { act = { t: tl, f: {} }; bloques.push(act); continue; }
    const m = l.match(/^([A-Za-zÁÉÍÓÚáéíóúñ][\w '’\-\/().áéíóúñ]{1,40}?)\s*:\s*(.{1,80})$/);
    if (act && m && /\d/.test(m[2])) { act.f[m[1].trim()] = m[2].trim(); continue; }
    act = null; // «Under construction», «Frame specs»…: se cierra la talla
    if (bloques.some(b => Object.keys(b.f).length >= 3)) break; // y si ya hay tallas con datos, terminó la geometría
  }
  const con = bloques.filter(b => Object.keys(b.f).length >= 3);
  if (!con.length) return null;
  const nombres = [...new Set(con.flatMap(b => Object.keys(b.f)))].slice(0, 30);
  const val = v => { if (v == null) return '—'; v = v.replace(/(\d),(\d)/g, '$1.$2').replace(/\.\s+(?=\D)/g, ' · ').replace(/\s+/g, ' ').trim();
    return /^\d+(\.\d+)?$/.test(v) ? v : v.slice(0, 40); };
  const filas = nombres.map(n => { const es = (GEO_ES.find(([re]) => re.test(n)) || [])[1] || n;
    return { l: '', n: es.slice(0, 50), v: con.map(b => val(b.f[n])).map(v => /^\d+(\.\d+)?$/.test(v) ? v + (/[áa]ngulo|angle/i.test(es) ? '°' : ' mm') : v) }; });
  return filas.length >= 3 ? { tallas: con.map(b => b.t), filas } : null;
}
// Dibujo de geometría de la marca (la foto con «geo»/«geometry» en el nombre, la más grande)
function fotoGeometria(imgs) {
  const g = imgs.filter(u => /[-_]geo[-_.]|geometr/i.test(u) && !/\.svg/i.test(u));
  const t = u => +((u.match(/[-_/](\d{3,4})_/) || [])[1] || 800);
  return g.sort((a, b) => t(b) - t(a))[0] || null;
}
async function completarFicha(f, texto, opciones = {}) {
  const ia = opciones.ia === false ? null : await fichaIA(texto, opciones.nombre || f.titulo);
  if (ia) { f.ia = true; if (ia.descripcion) f.descripcion = ia.descripcion; f.specs = ia.specs; f.datos = { categoria: ia.categoria, recorrido: ia.recorrido, material: ia.material, aro: ia.aro, motor: ia.motor, peso: ia.peso, tallas: ia.tallas, garantia: ia.garantia, rec_del: ia.rec_del, rec_tras: ia.rec_tras }; }
  else { f.specs = specsSimples(texto); if (ultimoErrorIA) f.ia_error = ultimoErrorIA;
    const peso = (f.specs.find(x => /^peso|weight/i.test(x.k)) || {}).v; if (peso) f.datos = { peso: peso.slice(0, 20) }; }
  if (!f.descripcion && f.specs && f.specs.length) f.descripcion = descDeSpecs(opciones.nombre || f.titulo, f.specs);
  const geometria = geometriaDeTexto(texto) || geometriaPorBloques(texto);
  f.datos = { ...datosDeSpecs(f.specs || []), ...Object.fromEntries(Object.entries(f.datos || {}).filter(([, x]) => x)), ...(f.geo ? { geo: f.geo } : {}), ...(geometria ? { geometria } : {}) };
  if (!f.imagenes.length && !f.descripcion) throw new Error('No encontré fotos ni descripción en esa página. Si la marca bloquea al servidor, usa el «Lector desde tu navegador».');
  return f;
}

// ── Registro de rutas ─────────────────────────────────────────────────────────
module.exports = function registrarBikes({ app, authAdmin, requiereModulo, portalPool }) {
  // sendBeacon manda text/plain; express.json global no lo lee
  const express_text_o_json = require('express').text({ type: ['text/plain', 'application/json'], limit: '20kb' });
  const mBikes = requiereModulo('bikes');
  const usuarioDe = req => (req.admin && req.admin.usuario) || 'admin';

  let _listo = null;
  // En los ALTER TABLE del arranque solo se ignora «la columna ya existe»; cualquier otro error queda en el log
  const colYaExiste = e => { if (!/ER_DUP_FIELDNAME|Duplicate column/i.test(`${e.code} ${e.message}`)) console.warn('[bikes] preparar tablas:', e.message); };
  function prepararTablas() {
    if (_listo) return _listo;
    _listo = (async () => {
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS bk_skus (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          marca VARCHAR(60) NOT NULL, modelo VARCHAR(120) NOT NULL, montaje VARCHAR(80) NOT NULL DEFAULT 'Base',
          anio SMALLINT NULL, categoria VARCHAR(40) NULL, aro VARCHAR(20) NULL, recorrido VARCHAR(40) NULL,
          material VARCHAR(60) NULL, motor VARCHAR(120) NULL, talla VARCHAR(10) NOT NULL, color VARCHAR(80) NOT NULL,
          color_hex VARCHAR(9) NULL, sku VARCHAR(80) NULL, costo DECIMAL(12,2) NOT NULL, moneda CHAR(3) NOT NULL DEFAULT 'USD',
          pvp DECIMAL(12,2) NULL, stock INT NOT NULL DEFAULT 0, reservado INT NOT NULL DEFAULT 0,
          estado VARCHAR(20) NOT NULL DEFAULT 'A pedido', fecha_disponible DATE NULL, peso VARCHAR(20) NULL,
          url_imagen VARCHAR(500) NULL, url_ficha VARCHAR(500) NULL, notas VARCHAR(500) NULL,
          activo TINYINT(1) NOT NULL DEFAULT 1, import_id INT UNSIGNED NULL,
          creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, actualizado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          KEY (marca, modelo), KEY (activo)
        ) DEFAULT CHARSET=utf8mb4`);
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_config (clave VARCHAR(40) PRIMARY KEY, valor MEDIUMTEXT NOT NULL,
          actualizado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, actualizado_por VARCHAR(80) NULL) DEFAULT CHARSET=utf8mb4`);
      await portalPool.query(`
        CREATE TABLE IF NOT EXISTS bk_reservas (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, codigo VARCHAR(12) NOT NULL UNIQUE,
          creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, sku_id INT UNSIGNED NOT NULL,
          marca VARCHAR(60) NOT NULL, modelo VARCHAR(120) NOT NULL, montaje VARCHAR(80) NOT NULL, talla VARCHAR(10) NOT NULL, color VARCHAR(80) NOT NULL,
          sku VARCHAR(80) NULL, envio VARCHAR(12) NOT NULL, extras MEDIUMTEXT NULL,
          precio_bici DECIMAL(12,2) NOT NULL, extras_total DECIMAL(12,2) NOT NULL DEFAULT 0, total DECIMAL(12,2) NOT NULL, adelanto DECIMAL(12,2) NOT NULL,
          tc_usd DECIMAL(8,4) NOT NULL, costo_usd DECIMAL(12,2) NULL, valido_hasta DATETIME NULL,
          fecha_min DATE NULL, fecha_max DATE NULL,
          nombre VARCHAR(120) NOT NULL, doc VARCHAR(11) NOT NULL, tel VARCHAR(15) NOT NULL, email VARCHAR(120) NULL, ciudad VARCHAR(60) NULL,
          ref VARCHAR(60) NULL, estado VARCHAR(30) NOT NULL DEFAULT 'Nueva', nota_interna TEXT NULL, venta_erp VARCHAR(40) NULL,
          ip VARCHAR(45) NULL, actualizado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, actualizado_por VARCHAR(80) NULL,
          KEY (estado), KEY (doc)
        ) DEFAULT CHARSET=utf8mb4`);
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_imports (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, usuario VARCHAR(80) NULL, archivo VARCHAR(200) NULL,
          marcas VARCHAR(300) NULL, modo VARCHAR(20) NULL, nuevas INT NOT NULL DEFAULT 0, actualizadas INT NOT NULL DEFAULT 0, desactivadas INT NOT NULL DEFAULT 0) DEFAULT CHARSET=utf8mb4`);
      // Datos por modelo: fotos y descripción traídas del link de la marca, y ajustes de envío
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_modelos (marca VARCHAR(60) NOT NULL, modelo VARCHAR(120) NOT NULL,
          descripcion TEXT NULL, imagenes MEDIUMTEXT NULL, url_ficha VARCHAR(500) NULL, aereo VARCHAR(5) NOT NULL DEFAULT 'auto', unidad VARCHAR(5) NOT NULL DEFAULT 'auto',
          specs MEDIUMTEXT NULL, datos TEXT NULL, manual TINYINT(1) NOT NULL DEFAULT 0,
          actualizado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (marca, modelo)) DEFAULT CHARSET=utf8mb4`);
      for (const col of ['specs MEDIUMTEXT NULL', 'datos TEXT NULL', 'manual TINYINT(1) NOT NULL DEFAULT 0', 'img_colores MEDIUMTEXT NULL', 'confirmado TINYINT(1) NOT NULL DEFAULT 0', 'destacado TINYINT(1) NOT NULL DEFAULT 0', "etiqueta VARCHAR(15) NOT NULL DEFAULT ''", 'testdrive TINYINT(1) NOT NULL DEFAULT 0'])
        await portalPool.query(`ALTER TABLE bk_modelos ADD COLUMN ${col}`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_reservas ADD COLUMN pago VARCHAR(4) NULL`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_reservas ADD COLUMN consulta_marca DATETIME NULL`).catch(colYaExiste);
      // Consultas de stock que Kuranko envía a la marca sin que haya reserva (desde el panel)
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_consultas (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, codigo VARCHAR(12) NOT NULL, creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          marca VARCHAR(60) NOT NULL, items TEXT NOT NULL, nota VARCHAR(500) NULL, para VARCHAR(400) NULL, usuario VARCHAR(80) NULL, KEY (creado)) DEFAULT CHARSET=utf8mb4`);
      // Preventa: unidades que Kuranko ya pidió para stock (vienen en camino) y su fecha tentativa de llegada a Lima
      await portalPool.query(`ALTER TABLE bk_skus ADD COLUMN preventa INT NOT NULL DEFAULT 0`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_skus ADD COLUMN preventa_fecha DATE NULL`).catch(colYaExiste); // cuándo se pidió disponibilidad a la marca
      await portalPool.query(`ALTER TABLE bk_skus ADD COLUMN stock_kuranko INT NOT NULL DEFAULT 0`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_skus ADD COLUMN stock_ciudad VARCHAR(120) NULL`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_skus MODIFY montaje VARCHAR(160) NOT NULL DEFAULT 'Base'`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_reservas MODIFY montaje VARCHAR(240) NOT NULL`).catch(colYaExiste); // montaje + opciones sin costo elegidas (ej. Dropout) // montajes con opciones «Grupo: valor · Grupo: valor»
      await portalPool.query(`ALTER TABLE bk_modelos ADD COLUMN descripcion_en TEXT NULL`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_modelos ADD COLUMN descuento DECIMAL(5,2) NULL`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_modelos ADD COLUMN descuento_hasta DATE NULL`).catch(colYaExiste);
      await portalPool.query(`ALTER TABLE bk_skus ADD COLUMN costo_puesto TINYINT(1) NOT NULL DEFAULT 0`).catch(colYaExiste);
      try { const [[ia]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='ia'`); if (ia) modeloIAelegido = (JSON.parse(ia.valor) || {}).modelo || ''; } catch (e) {}
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_llamadas (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          nombre VARCHAR(120) NOT NULL, tel VARCHAR(15) NOT NULL, fecha DATE NULL, franja VARCHAR(30) NULL, tema VARCHAR(300) NULL, ref VARCHAR(60) NULL,
          estado VARCHAR(20) NOT NULL DEFAULT 'Pendiente', nota TEXT NULL, ip VARCHAR(45) NULL) DEFAULT CHARSET=utf8mb4`);
      // Test drive: bicis (pre-owned o de exhibición) que se pueden probar en tienda, con cita
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_testdrives (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          marca VARCHAR(60) NOT NULL, modelo VARCHAR(120) NOT NULL, talla VARCHAR(10) NULL, nombre VARCHAR(80) NOT NULL, apellido VARCHAR(80) NOT NULL,
          email VARCHAR(120) NOT NULL, tel VARCHAR(15) NOT NULL, fecha DATE NULL, franja VARCHAR(30) NULL, comentario VARCHAR(300) NULL, ref VARCHAR(60) NULL,
          estado VARCHAR(20) NOT NULL DEFAULT 'Pendiente', nota TEXT NULL, ip VARCHAR(45) NULL, KEY (estado)) DEFAULT CHARSET=utf8mb4`);
      // Métricas propias: clics y embudo (visita → modelo → configura → carrito → reserva)
      await portalPool.query(`CREATE TABLE IF NOT EXISTS bk_eventos (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, sesion VARCHAR(24) NOT NULL, tipo VARCHAR(16) NOT NULL,
          marca VARCHAR(60) NULL, modelo VARCHAR(120) NULL, sku_id INT UNSIGNED NULL, valor DECIMAL(12,2) NULL,
          ref VARCHAR(60) NULL, origen VARCHAR(120) NULL, movil TINYINT(1) NULL,
          KEY (creado), KEY (tipo, creado)) DEFAULT CHARSET=utf8mb4`);
    })().catch(e => { _listo = null; throw e; });
    return _listo;
  }

  async function leerReglas() {
    await prepararTablas();
    const [[row]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='reglas'`);
    let g = null; try { g = row ? JSON.parse(row.valor) : null; } catch (e) { g = null; }
    const R = mezclarReglas(g);
    try { const [[mr]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='marcas'`); Object.defineProperty(R, '_marcas', { value: mr ? JSON.parse(mr.valor) : {}, enumerable: false }); } catch (e) {}
    try { const [[pv]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='preventa'`); Object.defineProperty(R, '_preventa', { value: pv ? JSON.parse(pv.valor) : {}, enumerable: false }); } catch (e) {}
    return R;
  }
  const COLS = `id, marca, modelo, montaje, anio, categoria, aro, recorrido, material, motor, talla, color, color_hex, sku,
    costo, moneda, pvp, stock, reservado, stock_kuranko, stock_ciudad, preventa, DATE_FORMAT(preventa_fecha,'%Y-%m-%d') AS preventa_fecha, costo_puesto, estado, DATE_FORMAT(fecha_disponible,'%Y-%m-%d') AS fecha_disponible, peso, url_imagen, url_ficha, notas, activo,
    DATE_FORMAT(actualizado,'%Y-%m-%d %H:%i') AS actualizado`;
  async function leerSkus(soloActivos = true) {
    await prepararTablas();
    const [rows] = await portalPool.query(`SELECT ${COLS} FROM bk_skus ${soloActivos ? 'WHERE activo=1' : ''} ORDER BY marca, modelo, montaje, id`);
    return rows.map(r => ({ ...r, costo: num(r.costo), pvp: r.pvp == null ? null : num(r.pvp) }));
  }

  async function leerModelos() {
    await prepararTablas();
    const [rows] = await portalPool.query("SELECT marca, modelo, descripcion, descripcion_en, descuento, DATE_FORMAT(descuento_hasta,'%Y-%m-%d') descuento_hasta, imagenes, img_colores, confirmado, destacado, etiqueta, testdrive, url_ficha, aereo, unidad, specs, datos, manual FROM bk_modelos");
    const out = {}, js = (t, d) => { try { return JSON.parse(t || '') ?? d; } catch (e) { return d; } };
    for (const r of rows) out[r.marca + '|' + r.modelo] = { desc: r.descripcion || '', desc_en: r.descripcion_en || '', descuento: r.descuento != null ? num(r.descuento) : null, descuento_hasta: r.descuento_hasta || null, imgs: js(r.imagenes, []), url_ficha: r.url_ficha || null, aereo: r.aereo, unidad: r.unidad,
      specs: js(r.specs, []), datos: js(r.datos, {}), manual: !!r.manual, imgc: js(r.img_colores, {}), confirmado: !!r.confirmado, destacado: !!r.destacado, etiqueta: r.etiqueta || '', testdrive: !!r.testdrive };
    // Framesets: si la marca no publica sus especificaciones o su geometría (ej. Anark XR Frameset), se toman las del
    // cuadro de la bici completa del mismo modelo (cuadro, tallas, amortiguador, dirección…), solo para lo que falte
    try {
      const [fs] = await portalPool.query(`SELECT DISTINCT marca, modelo FROM bk_skus WHERE activo=1 AND (modelo LIKE '%frameset%' OR modelo LIKE '%cuadro%')`);
      const DEL_CUADRO = /^(cuadro|frame|tallas?|sizes?|amortiguador|shock|ajuste del amortiguador|direcci[oó]n|headset|eje|pedalier|bottom bracket|tija|abrazadera|peso)/i;
      for (const f of fs) {
        const k = f.marca + '|' + f.modelo; const md = out[k] || (out[k] = { desc: '', imgs: [], specs: [], datos: {}, imgc: {} });
        if ((md.specs || []).length && (md.datos || {}).geometria) continue;
        const sin = tokensDe(f.modelo).filter(t => !['frameset', 'cuadro', 'frame'].includes(t)).join(' ');
        const base = Object.keys(out).find(x => x.startsWith(f.marca + '|') && x !== k && !/frameset|cuadro/i.test(x) && tokensDe(x.split('|')[1]).join(' ') === sin && ((out[x].specs || []).length || (out[x].datos || {}).geometria));
        if (!base) continue;
        const b = out[base];
        if (!(md.specs || []).length) md.specs = (b.specs || []).filter(x => DEL_CUADRO.test(x.k));
        md.datos = { ...(md.datos || {}) };
        for (const c of ['geometria', 'geo', 'rec_tras', 'material', 'aro', 'tallas']) if (!md.datos[c] && (b.datos || {})[c]) md.datos[c] = b.datos[c];
        md.heredado = base.split('|')[1];
      }
    } catch (e) { console.warn('[bikes] framesets', e.message); }
    return out;
  }
  // Envíos en grupo (e-bikes): reservas activas con envío "grupo", por marca
  async function gruposPorMarca(R, conn = portalPool) {
    const [rows] = await conn.query(`SELECT marca, COUNT(*) n FROM bk_reservas WHERE envio='grupo' AND estado NOT IN ('Cancelada','Entregada') GROUP BY marca`);
    const min = Math.max(2, num(R.grupo_min) || 3), out = {};
    for (const r of rows) out[r.marca] = { min, actual: r.n % min, completos: Math.floor(r.n / min) };
    return out;
  }

  // Caché corta del catálogo público (se limpia al importar o cambiar reglas)
  let catCache = null;
  const limpiarCache = () => { catCache = null; };

  // ── PÚBLICO ─────────────────────────────────────────────────────────────────
  // ── Cabecera de kuranko.pe (menú y archivos) ───────────────────────────────
  app.get('/api/bikes/cabecera', async (req, res) => {
    const c = await cabeceraKuranko();
    res.set('Cache-Control', 'public, max-age=600');
    let menu = c.menu;
    if (req.query.lang === 'en' && menu) { // menú de kuranko.pe en inglés (palabras frecuentes)
      const M = [[/tecnolog[ií]as/gi, 'Technologies'], [/\bnaves\b/gi, 'Bikes'], [/bicicletas?/gi, 'Bikes'], [/componentes/gi, 'Components'], [/accesorios/gi, 'Accessories'], [/\btaller\b/gi, 'Workshop'], [/\bropa\b/gi, 'Apparel'], [/a pedido/gi, 'To order'],
        [/repuestos/gi, 'Parts'], [/ofertas/gi, 'Deals'], [/contacto/gi, 'Contact'], [/nosotros/gi, 'About us'], [/servicios?/gi, 'Service'], [/zapatillas/gi, 'Shoes'], [/cascos/gi, 'Helmets'], [/llantas/gi, 'Tires'], [/ruedas/gi, 'Wheels'], [/frenos/gi, 'Brakes'], [/suspensi[oó]n/gi, 'Suspension'], [/transmisi[oó]n/gi, 'Drivetrain'], [/herramientas/gi, 'Tools'], [/nutrici[oó]n/gi, 'Nutrition'], [/el[eé]ctricas/gi, 'Electric'], [/monta[ñn]a/gi, 'Mountain'], [/ni[ñn]os/gi, 'Kids']];
      const tr = t => { const o = String(t), x = M.reduce((a, [re, en]) => a.replace(re, en), o); return o === o.toUpperCase() ? x.toUpperCase() : x; }; // respeta las mayúsculas del menú original
      const rec = x => Array.isArray(x) ? x.map(rec) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, /^(t|texto|nombre|label|titulo|name)$/i.test(k) && typeof v === 'string' ? tr(v) : rec(v)])) : x;
      menu = rec(menu);
    }
    res.json({ menu, fuente: c.fuente });
  });
  app.get('/bikes-assets/:archivo', async (req, res) => {
    const a = ACTIVOS[req.params.archivo];
    if (!a) return res.status(404).end();
    try {
      let x = activosCache.get(req.params.archivo);
      if (!x || Date.now() - x.t > 24 * 3600e3) {
        const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 15000);
        const r = await fetch(K + a[0], { signal: ctrl.signal }); clearTimeout(to);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        x = { buf: Buffer.from(await r.arrayBuffer()), t: Date.now() };
        activosCache.set(req.params.archivo, x);
      }
      res.set({ 'Content-Type': a[1], 'Cache-Control': 'public, max-age=604800', 'Access-Control-Allow-Origin': '*' });
      res.send(x.buf);
    } catch (e) { console.warn('[bikes] activo', req.params.archivo, e.message); res.redirect(302, K + a[0]); }
  });

  // Si la caché venció y llegan varias visitas a la vez, todas esperan el mismo cálculo (no lo repiten)
  let catEnCurso = null;
  async function catalogoPublico() {
    if (catCache && Date.now() - catCache.t <= 60000) return catCache.data;
    if (!catEnCurso) catEnCurso = armarCatalogoPublico().finally(() => { catEnCurso = null; });
    return catEnCurso;
  }
  // Versión en español sin descripciones en inglés (ahorra peso en cada visita)
  async function catalogoPublicoEs() {
    const data = await catalogoPublico();
    if (!catCache || catCache.data !== data) return { ...data, modelos: data.modelos.map(({ desc_en, ...m }) => m) };
    return catCache.es || (catCache.es = { ...data, modelos: data.modelos.map(({ desc_en, ...m }) => m) });
  }
  // Lo que recibe la página en español: sin desc_en y compacto (se calcula una vez por caché)
  async function catalogoPaginaEs() {
    const es = await catalogoPublicoEs();
    if (!catCache || catCache.es !== es) return compactarCatalogo(es);
    return catCache.esC || (catCache.esC = compactarCatalogo(es));
  }
  async function armarCatalogoPublico() {
      {
        const R = await leerReglas(); const tc = await tcEfectivo(R);
        const infoMarcas = await leerMarcas();
        let skus = (await leerSkus(true)).filter(s => (infoMarcas[s.marca] || {}).visible !== false);
        const mods = await leerModelos();
        // Test drive: todas las bicis marcadas en el panel, aunque no salgan en la vitrina (sin ficha completa, sin precio, etc.)
        const testdrive = (() => { const out = new Map();
          for (const s of skus) { const md = mods[s.marca + '|' + s.modelo]; if (!md || !md.testdrive || md.etiqueta === 'proximamente') continue;
            const k = s.marca + '|' + s.modelo, x = out.get(k) || { marca: s.marca, modelo: s.modelo, cat: s.categoria || '', tag: md.etiqueta || '', img: (md.imgs || [])[0] || s.url_imagen || null, tallas: [] };
            if (!x.img && s.url_imagen) x.img = s.url_imagen; if (s.talla && !x.tallas.includes(s.talla)) x.tallas.push(s.talla); out.set(k, x); }
          return [...out.values()].sort((a, b) => a.marca.localeCompare(b.marca) || a.modelo.localeCompare(b.modelo)); })();
        if (R.solo_completos !== false) {
          const porMod = {}; skus.forEach(s => (porMod[s.marca + '|' + s.modelo] ||= []).push(s));
          skus = skus.filter(s => (mods[s.marca + '|' + s.modelo] || {}).etiqueta === 'proximamente' || !fichaCompleta(mods[s.marca + '|' + s.modelo], porMod[s.marca + '|' + s.modelo]).length); // «próximamente» no necesita ficha
        }
        const modelos = armarCatalogo(skus, R, tc, hoyLima(), mods);
        // «Próximamente»: la foto real no se publica (delataría el modelo); se sirve desde /api/bikes/silueta/:id y la página la convierte en silueta
        siluetas.clear();
        for (const m of modelos) if (m.tag === 'proximamente') { if (m.img) { siluetas.set(m.id, m.img); m.img = '/api/bikes/silueta/' + m.id; } else m.img = null; }
        catCache = { t: Date.now(), data: {
          modelos, testdrive,
          cuotas: R.cuotas || {}, cuotas_bancos: R.cuotas_bancos || '', franjas: FRANJAS,
          mar: await (async () => { // envío marítimo consolidado: bicis ya reservadas por marítimo + bicis propias del próximo envío
            const out = {}; const [rs] = await portalPool.query(`SELECT marca, COUNT(*) n FROM bk_reservas WHERE envio IN ('maritimo','unidad','grupo') AND estado IN ('Nueva','Confirmada con marca','Adelanto pagado') GROUP BY marca`).catch(() => [[]]);
            rs.forEach(x => { out[x.marca] = { van: num(x.n) }; });
            for (const [mk, v] of Object.entries(infoMarcas)) if (v && (num(v.mar_stock) > 0 || v.mar_fecha)) out[mk] = { van: (out[mk] ? out[mk].van : 0) + num(v.mar_stock), ...(v.mar_fecha && v.mar_fecha >= hoyLima() ? { fecha: v.mar_fecha } : {}) };
            return out; })(),
          grupos: await gruposPorMarca(R), grupo_min: Math.max(2, num(R.grupo_min) || 3),
          grp: await (async () => { // v4: reservas activas por marca y tipo de envío (para los envíos en grupo de la ficha de logística)
            const out = {}; const [rs] = await portalPool.query(`SELECT marca, envio, COUNT(*) n FROM bk_reservas WHERE estado IN ('Nueva','Confirmada con marca','Adelanto pagado') GROUP BY marca, envio`).catch(() => [[]]);
            rs.forEach(x => { (out[x.marca] ||= {})[x.envio] = num(x.n); }); return out; })(),
          pagina: await (async () => { const pg = await leerPagina(); const f = pg.fotos || {};
            return { asesor_nombre: pg.asesor_nombre || 'Jean Pierre', asesor_cargo: pg.asesor_cargo || 'Asesor de bicicletas', asesor_whatsapp: (pg.asesor_whatsapp || '').replace(/\D/g, '') || null,
              soporte_url: pg.soporte_url || null, soporte_texto: pg.soporte_texto || null,
              ...(pg.aviso && pg.aviso.activo && pg.aviso.titulo && (!pg.aviso.hasta || pg.aviso.hasta >= hoyLima())
                ? { aviso: { titulo: pg.aviso.titulo, texto: pg.aviso.texto, boton: pg.aviso.boton, link: pg.aviso.link, img: pg.aviso.img || '', v: pg.aviso.v, frec: pg.aviso.frec || 'dia',
                    ...(pg.aviso.titulo_en ? { titulo_en: pg.aviso.titulo_en } : {}), ...(pg.aviso.texto_en ? { texto_en: pg.aviso.texto_en } : {}), ...(pg.aviso.boton_en ? { boton_en: pg.aviso.boton_en } : {}) } } : {}),
              fotos: Object.fromEntries(CLAVES_FOTO.map(k => [k, f[k] ? `/api/bikes/foto/${k}?v=${f[k]}${sharp ? '&w=' + ANCHO_FOTO_PAGINA[k] : ''}` : null])) }; })(),
          img_proxy: !!sharp, // la página pide las fotos de producto por /api/bikes/img en el tamaño que necesita
          logos: Object.fromEntries(Object.entries(infoMarcas).filter(([, v]) => v && v.logo).map(([k, v]) => [k, v.logo])),
          marcas: [...new Set([...MARCAS_BASE, ...skus.map(s => s.marca)])].filter(m => skus.some(s => s.marca === m)),
          distribuidor: Object.keys(infoMarcas).filter(k => infoMarcas[k] && infoMarcas[k].distribuidor),
          link_oficial: Object.fromEntries(Object.entries(infoMarcas).filter(([, v]) => v && v.distribuidor && v.link_oficial).map(([k, v]) => [k, v.link_oficial])), // página de la marca donde sale Kuranko
          moneda: R.moneda_principal, garantias: Object.fromEntries(Object.entries(infoMarcas).filter(([, v]) => v && v.garantia).map(([k, v]) => [k, v.garantia])),
          adelanto: num(R.adelanto), tc_usd: tc.usd, aereo: !!R.aereo_activo, validez_horas: num(R.validez_horas),
          extras: (R.extras || []).map(e => ({ id: e.id, nombre: e.nombre, precio: num(e.precio), incluido: !!e.incluido })),
          whatsapp: process.env.BIKES_WHATSAPP || '51963358335', hoy: hoyLima(), ts_key: (process.env.TURNSTILE_SITE_KEY || '').replace(/[^\w-]/g, '') || null,
          ga: (process.env.BIKES_GA_ID || '').replace(/[^\w-]/g, '') || null, pixel: (process.env.BIKES_META_PIXEL || '').replace(/\D/g, '') || null,
          actualizado: skus.reduce((a, s) => s.actualizado > a ? s.actualizado : a, '')
        } };
      }
      return catCache.data;
  }
  const siluetas = new Map(), siluetasBuf = new Map();
  app.get('/api/bikes/silueta/:id', async (req, res) => {
    try {
      await catalogoPublico(); const u = siluetas.get(req.params.id); if (!u) return res.status(404).end();
      let x = siluetasBuf.get(u);
      if (!x) {
        const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 15000);
        const r = await fetch(u, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } }); clearTimeout(to);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const tipo = r.headers.get('content-type') || 'image/jpeg'; if (!/^image\//.test(tipo)) throw new Error('no es imagen');
        x = { tipo, buf: Buffer.from(await r.arrayBuffer()) }; if (x.buf.length > 8e6) throw new Error('muy grande');
        if (siluetasBuf.size > 30) siluetasBuf.clear(); siluetasBuf.set(u, x);
      }
      res.set({ 'Content-Type': x.tipo, 'Cache-Control': 'public, max-age=3600' }).send(x.buf);
    } catch (e) { res.status(404).end(); }
  });
  // ── Versión en inglés (bikes.kuranko.pe/en): para mostrar la propuesta a las marcas ──
  const SPEC_EN = { cuadro: 'Frame', horquilla: 'Fork', amortiguador: 'Shock', 'ajuste del amortiguador': 'Shock setup', 'dirección': 'Headset', direccion: 'Headset', potencia: 'Stem', manillar: 'Handlebar',
    'puños': 'Grips', punos: 'Grips', frenos: 'Brakes', freno: 'Brakes', 'freno delantero': 'Front brake', 'freno trasero': 'Rear brake', discos: 'Rotors', 'disco delantero': 'Front rotor', 'disco trasero': 'Rear rotor', rotores: 'Rotors',
    cambio: 'Rear derailleur', 'cambio trasero': 'Rear derailleur', desviador: 'Derailleur', mando: 'Shifter', 'mando de cambio': 'Shifter', palanca: 'Shifter', bielas: 'Crankset', platos: 'Chainrings', plato: 'Chainring', pedalier: 'Bottom bracket',
    cadena: 'Chain', cassette: 'Cassette', 'piñón': 'Cassette', 'piñones': 'Cassette', 'buje delantero': 'Front hub', 'buje trasero': 'Rear hub', bujes: 'Hubs', llantas: 'Rims', aros: 'Rims', ruedas: 'Wheels', 'rueda delantera': 'Front wheel', 'rueda trasera': 'Rear wheel',
    'neumático delantero': 'Front tire', 'neumatico delantero': 'Front tire', 'neumático trasero': 'Rear tire', 'neumatico trasero': 'Rear tire', 'neumáticos': 'Tires', 'cubierta delantera': 'Front tire', 'cubierta trasera': 'Rear tire',
    'tija': 'Seatpost', 'tija telescópica': 'Dropper post', sillín: 'Saddle', sillin: 'Saddle', 'abrazadera': 'Seat clamp', 'abrazadera de sillín': 'Seat clamp', motor: 'Motor', 'batería': 'Battery', bateria: 'Battery', pantalla: 'Display', display: 'Display', cargador: 'Charger', mando_motor: 'Remote',
    peso: 'Weight', tallas: 'Sizes', talla: 'Size', color: 'Color', colores: 'Colors', eje: 'Axle', 'eje trasero': 'Rear axle', 'eje delantero': 'Front axle', recorrido: 'Travel', pedales: 'Pedals', 'guía de cadena': 'Chain guide' };
  const CAT_EN = { 'Niños': 'Kids', Ruta: 'Road', Urbana: 'Urban' };
  const specEn = k => SPEC_EN[sinTildes(k).trim()] || SPEC_EN[String(k).toLowerCase().trim()] || k;
  let tradEnCorriendo = 0;
  async function traducirDescripciones() { // en segundo plano, de a 12 por vez, máximo una vez cada 5 minutos
    if (Date.now() - tradEnCorriendo < 5 * 60e3 || !process.env.GEMINI_API_KEY) return; tradEnCorriendo = Date.now();
    try {
      const [rows] = await portalPool.query(`SELECT marca, modelo, descripcion FROM bk_modelos WHERE descripcion<>'' AND (descripcion_en IS NULL OR descripcion_en='') LIMIT 12`);
      if (!rows.length) return;
      const txt = await llamarGemini('Translate each bicycle description from Spanish to natural, concise English for a bike shop. Keep brand and component names unchanged. Reply only JSON: {"t":[{"i":0,"en":"..."}]}\n' + JSON.stringify(rows.map((r, i) => ({ i, es: r.descripcion }))), 0.2, 40000);
      const j = JSON.parse(String(txt || '{}').replace(/^```json|```$/g, '')); for (const x of (j.t || [])) { const r = rows[x.i]; if (r && x.en) await portalPool.query('UPDATE bk_modelos SET descripcion_en=? WHERE marca=? AND modelo=?', [String(x.en).slice(0, 4000), r.marca, r.modelo]); }
      limpiarCache();
    } catch (e) { console.warn('[bikes] traducción', e.message); }
  }
  let htmlEn = null;
  app.get(['/en', '/en/'], (req, res) => {
    try {
      if (!htmlEn) {
        let h = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'bikes.html'), 'utf8');
        const pares = require('./bikes-en.js').slice().sort((a, b) => b[0].length - a[0].length);
        for (const [es, en] of pares) h = h.split(es).join(en);
        h = h.replace('<html lang="es">', '<html lang="en">').replace(/'es-PE'/g, "'en-US'").replace("fetch('/api/bikes/catalogo'", "fetch('/api/bikes/catalogo?lang=en'")
          .replace('<head>', '<head><meta name="robots" content="noindex">');
        htmlEn = h;
      }
      res.set('Cache-Control', 'no-cache').type('html').send(htmlEn);
    } catch (e) { res.status(500).send('Could not load'); }
  });
  app.get('/api/bikes/catalogo', async (req, res) => {
    try {
      if (req.query.lang !== 'en') { res.set('Cache-Control', 'public, max-age=30'); return res.json(await catalogoPaginaEs()); }
      let data = await catalogoPublico();
      {
        traducirDescripciones();
        const MAT_EN = t => String(t || '').replace(/Carbono/g, 'Carbon').replace(/Aluminio/g, 'Aluminum');
        const GAR_EN = t => String(t || '').replace(/Cuadro/gi, 'Frame').replace(/Componentes/gi, 'Components').replace(/Amortiguador(es)?/gi, 'Shock').replace(/Motor/gi, 'Motor').replace(/Bater[ií]a/gi, 'Battery').replace(/de por vida|vitalicia/gi, 'lifetime').replace(/años/g, 'years').replace(/año/g, 'year').replace(/\by\b/g, 'and');
        const EXT_EN = { 'Armado, ajuste de suspensión y fitting básico': 'Assembly, suspension setup and basic fitting', 'Pedales de plataforma': 'Flat pedals', 'Mantenimiento prepagado 12 meses (3 servicios)': 'Prepaid 12-month maintenance (3 services)' };
        const MO_EN = t => String(t || '').replace(/Plataforma:/g, 'Platform:').replace(/Transmisión:/g, 'Drivetrain:').replace(/Amortiguador:/g, 'Shock:').replace(/Pedalier /g, 'Bottom bracket ').replace(/Para caja Pinion \(no incluida\)/g, 'For Pinion gearbox (not included)').replace(/Sin amortiguador/g, 'No shock').replace(/Cambios con desviador \(pedalier BSA 73\)/g, 'Derailleur drivetrain (BSA 73 bottom bracket)').replace(/Caja Pinion/g, 'Pinion gearbox').replace(/Smart-Shift completo/g, 'Smart-Shift complete');
        const pg = data.pagina || {};
        data = { ...data, extras: (data.extras || []).map(e => ({ ...e, nombre: EXT_EN[e.nombre] || e.nombre })), pagina: { ...pg, asesor_cargo: pg.asesor_cargo === 'Asesor de bicicletas' ? 'Bike advisor' : pg.asesor_cargo },
          garantias: Object.fromEntries(Object.entries(data.garantias || {}).map(([k, v]) => [k, GAR_EN(v)])),
          modelos: data.modelos.map(m => ({ ...m, ...(m.cats ? { cats: m.cats.map(c => CAT_EN[c] || c) } : {}), montajes: (m.montajes || []).map(MO_EN), skus: (m.skus || []).map(x => ({ ...x, mo: MO_EN(x.mo) })), desc: m.desc_en || m.desc, cat: CAT_EN[m.cat] || m.cat, specs: (m.specs || []).map(x => ({ ...x, k: specEn(x.k) })),
          ...(m.mat ? { mat: MAT_EN(m.mat) } : {}), ...(m.matx ? { matx: MAT_EN(m.matx) } : {}), ...(m.gar ? { gar: GAR_EN(m.gar) } : {}),
          ...(m.modelo === 'Próximamente' ? { modelo: 'Coming soon' } : {}) })) };
      }
      res.set('Cache-Control', 'public, max-age=30');
      res.json(compactarCatalogo(data));
    } catch (e) { console.error('[bikes] catalogo', e.message); res.status(500).json({ error: 'No se pudo cargar el catálogo. Intenta en un momento.' }); }
  });

  // Límite simple anti-spam por IP (en memoria)
  const intentos = new Map();
  function demasiados(clave, max = 6) {
    const ahora = Date.now(), lista = (intentos.get(clave) || []).filter(t => ahora - t < 3600e3);
    lista.push(ahora); intentos.set(clave, lista);
    if (intentos.size > 5000) intentos.clear();
    return lista.length > max;
  }
  // IP real del cliente: index.js activa «trust proxy», así que req.ip no se puede falsear con X-Forwarded-For
  const ipDe = req => String(req.ip || (req.socket && req.socket.remoteAddress) || '').slice(0, 45);

  async function nuevoCodigo(conn) {
    for (let i = 0; i < 8; i++) {
      const c = 'KB-' + Array.from({ length: 6 }, () => '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'[require('crypto').randomInt(36)]).join('');
      const [[x]] = await conn.query('SELECT id FROM bk_reservas WHERE codigo=?', [c]);
      if (!x) return c;
    }
    throw new Error('no se pudo generar código');
  }

  async function enviarCorreo(para, asunto, html, texto, extra = {}) {
    const key = process.env.RESEND_API_KEY;
    if (!key || !para || !para.length) return { correo: false };
    try {
      const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 10000);
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', signal: ctrl.signal,
        headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.RESEND_FROM || 'Kuranko Bikes <noreply@kuranko.pe>', to: para, subject: asunto, html, text: texto,
          ...(extra.cc && extra.cc.length ? { cc: extra.cc } : {}), ...(extra.reply_to && extra.reply_to.length ? { reply_to: extra.reply_to } : {}) }) });
      clearTimeout(to);
      return { correo: r.ok };
    } catch (e) { console.warn('[bikes] correo', e.message); return { correo: false }; }
  }
  // ── Correo a la marca consultando la disponibilidad de la bici reservada (modelo, configuración, talla y color; sin datos del cliente) ──
  // Va a los correos de la marca (Datos por marca), con copia y respuesta a c.villasante@kuranko.pe (editables en Datos por marca).
  const COPIA_CONSULTA = 'c.villasante@kuranko.pe';
  const correosDe = t => String(t || '').split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(x => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(x)).slice(0, 6);
  const OPC_EN = t => String(t || '').replace(/Plataforma:/g, 'Platform:').replace(/Transmisión:/g, 'Drivetrain:').replace(/Amortiguador:/g, 'Shock:').replace(/Bielas:/g, 'Cranks:')
    .replace(/Sin amortiguador/g, 'No shock').replace(/Cambios con desviador \(pedalier BSA 73\)/g, 'Derailleur drivetrain (BSA 73 bottom bracket)').replace(/Caja Pinion/g, 'Pinion gearbox').replace(/Smart-Shift completo/g, 'Smart-Shift complete');
  function correoConsulta(r, info = {}) {
    const es = info.consulta_idioma === 'es', conf = r.montaje && r.montaje !== 'Base' ? (es ? r.montaje : OPC_EN(r.montaje)) : '';
    const firma = `Kuranko · ${es ? 'Lima, Perú' : 'Lima, Peru'} · ${COPIA_CONSULTA}`;
    const asunto = es ? `Consulta de disponibilidad · ${r.marca} ${r.modelo} · talla ${r.talla} · ${r.color} · ref. ${r.codigo}`
      : `Availability request · ${r.marca} ${r.modelo} · size ${r.talla} · ${r.color} · ref. ${r.codigo}`;
    const lineas = es ? [['Modelo', r.modelo], ...(conf ? [['Configuración', conf]] : []), ['Talla', r.talla], ['Color', r.color], ...(r.sku ? [['Su referencia', r.sku]] : []), ['Cantidad', '1']]
      : [['Model', r.modelo], ...(conf ? [['Configuration', conf]] : []), ['Size', r.talla], ['Color', r.color], ...(r.sku ? [['Your item no.', r.sku]] : []), ['Quantity', '1']];
    const p1 = es ? `Hola equipo de ${r.marca}:` : `Hello ${r.marca} team,`;
    const p2 = es ? 'Tenemos un nuevo pedido de un cliente en Perú y queremos confirmar la disponibilidad de:' : 'We have a new customer order in Peru and would like to confirm availability for:';
    const p3 = es ? '¿Nos podrían confirmar si hay unidad disponible y la fecha estimada de salida? Si esta talla o color no está disponible, por favor indíquennos la alternativa más cercana (otro color o la próxima fecha de llegada).'
      : "Could you please confirm availability and the estimated ship date? If this exact configuration isn't available, please let us know the closest alternative.";
    const p4 = es ? `Nuestra referencia: ${r.codigo}. Pueden responder directamente a este correo.` : `Our reference: ${r.codigo}. Just reply to this email.`;
    const p5 = es ? 'Saludos cordiales,' : 'Best regards,';
    const texto = [p1, '', p2, '', ...lineas.map(([k, v]) => `• ${k}: ${v}`), '', p3, '', p4, '', p5, firma].join('\n');
    const P = t => `<p style="margin:0 0 12px;font-size:14px;color:#222">${escH(t)}</p>`;
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;line-height:1.5">${P(p1)}${P(p2)}<ul style="margin:0 0 12px;padding-left:20px;font-size:14px;color:#222">${lineas.map(([k, v]) => `<li>${escH(k)}: <b>${escH(v)}</b></li>`).join('')}</ul>${P(p3)}${P(p4)}<p style="margin:0;font-size:14px;color:#222">${escH(p5)}<br>${escH(firma)}</p></div>`;
    return { asunto, html, texto };
  }
  async function consultarMarca(r, auto = false, soloVer = false) {
    const info = (await leerMarcas())[r.marca] || {}, pg = await leerPagina();
    const para = correosDe(info.consulta_correos);
    if (auto && (info.consulta_auto === false || !para.length)) return { enviado: false };
    if (!para.length) throw new Error(`Falta el correo de pedidos de ${r.marca} (panel de Bicis → pestaña Marcas)`);
    const cc = correosDe(pg.consulta_cc ?? COPIA_CONSULTA), reply_to = correosDe(pg.consulta_responder ?? COPIA_CONSULTA);
    const c = correoConsulta(r, info);
    if (soloVer) return { para, cc, reply_to, ...c };
    const x = await enviarCorreo(para, c.asunto, c.html, c.texto, { cc, reply_to });
    if (!x.correo) throw new Error(process.env.RESEND_API_KEY ? 'No se pudo enviar el correo' : 'Falta configurar RESEND_API_KEY para enviar correos');
    await portalPool.query('UPDATE bk_reservas SET consulta_marca=NOW() WHERE codigo=?', [r.codigo]);
    return { enviado: true, para, cc };
  }
  // Consulta interna de stock (sin reserva): varias bicis de una marca en un solo correo, con la misma copia y respuesta que la consulta por reserva
  function correoConsultaVarias(marca, items, codigo, info = {}, nota = '') {
    const es = info.consulta_idioma === 'es';
    const firma = `Kuranko · ${es ? 'Lima, Perú' : 'Lima, Peru'} · ${COPIA_CONSULTA}`;
    const n = items.reduce((a, x) => a + x.cantidad, 0);
    const asunto = es ? `Consulta de disponibilidad · ${marca} · ${items.length === 1 ? `${items[0].modelo} · talla ${items[0].talla} · ${items[0].color}` : n + ' unidades'} · ref. ${codigo}`
      : `Availability request · ${marca} · ${items.length === 1 ? `${items[0].modelo} · size ${items[0].talla} · ${items[0].color}` : n + ' units'} · ref. ${codigo}`;
    const linea = x => { const conf = x.montaje && x.montaje !== 'Base' ? (es ? x.montaje : OPC_EN(x.montaje)) : '';
      return [x.modelo, conf, (es ? 'talla ' : 'size ') + x.talla, x.color, x.sku ? (es ? 'ref. ' : 'item no. ') + x.sku : '', (es ? 'cantidad ' : 'qty ') + x.cantidad].filter(Boolean).join(' · '); };
    const p1 = es ? `Hola equipo de ${marca}:` : `Hello ${marca} team,`;
    const p2 = es ? 'Queremos confirmar la disponibilidad de:' : "We'd like to check availability for:";
    const p3 = es ? '¿Nos podrían indicar qué hay disponible y la fecha estimada de salida de cada una? Si alguna talla o color no está, por favor indíquennos la alternativa más cercana.'
      : "Could you please let us know what's available and the estimated ship date for each? If any size or color isn't available, please suggest the closest alternative.";
    const p4 = es ? `Nuestra referencia: ${codigo}. Pueden responder directamente a este correo.` : `Our reference: ${codigo}. Just reply to this email.`;
    const p5 = es ? 'Saludos cordiales,' : 'Best regards,';
    const texto = [p1, '', p2, '', ...items.map(x => '• ' + linea(x)), '', ...(nota ? [nota, ''] : []), p3, '', p4, '', p5, firma].join('\n');
    const P = t => `<p style="margin:0 0 12px;font-size:14px;color:#222;white-space:pre-line">${escH(t)}</p>`;
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;line-height:1.5">${P(p1)}${P(p2)}<ul style="margin:0 0 12px;padding-left:20px;font-size:14px;color:#222">${items.map(x => `<li><b>${escH(linea(x))}</b></li>`).join('')}</ul>${nota ? P(nota) : ''}${P(p3)}${P(p4)}<p style="margin:0;font-size:14px;color:#222">${escH(p5)}<br>${escH(firma)}</p></div>`;
    return { asunto, html, texto };
  }
  app.post('/api/bikes/admin/consulta-stock', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try {
      await prepararTablas();
      const pedidos = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map(x => ({ id: num(x.id), cantidad: Math.max(1, Math.min(99, Math.round(num(x.cantidad) || 1))) })).filter(x => x.id);
      if (!pedidos.length) return res.status(400).json({ error: 'Agrega al menos una bici a la consulta' });
      const [rows] = await portalPool.query('SELECT id, marca, modelo, montaje, talla, color, sku FROM bk_skus WHERE id IN (?)', [pedidos.map(x => x.id)]);
      const items = pedidos.map(p => { const s = rows.find(r => r.id === p.id); return s && { ...s, cantidad: p.cantidad }; }).filter(Boolean);
      const marcas = [...new Set(items.map(x => x.marca))];
      if (marcas.length !== 1) return res.status(400).json({ error: 'Una consulta va a una sola marca' });
      const marca = marcas[0], info = (await leerMarcas())[marca] || {}, pg = await leerPagina();
      const para = correosDe(info.consulta_correos);
      if (!para.length) throw new Error(`Falta el correo de pedidos de ${marca} (pestaña Marcas)`);
      const cc = correosDe(pg.consulta_cc ?? COPIA_CONSULTA), reply_to = correosDe(pg.consulta_responder ?? COPIA_CONSULTA);
      const nota = String(b.nota || '').trim().slice(0, 500);
      const codigo = 'KC-' + require('crypto').randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
      const c = correoConsultaVarias(marca, items, b.ver ? 'KC-XXXXXX' : codigo, info, nota);
      if (b.ver) return res.json({ para, cc, reply_to, ...c });
      const x = await enviarCorreo(para, c.asunto, c.html, c.texto, { cc, reply_to });
      if (!x.correo) throw new Error(process.env.RESEND_API_KEY ? 'No se pudo enviar el correo' : 'Falta configurar RESEND_API_KEY para enviar correos');
      await portalPool.query('INSERT INTO bk_consultas (codigo, marca, items, nota, para, usuario) VALUES (?,?,?,?,?,?)',
        [codigo, marca, JSON.stringify(items.map(i => ({ modelo: i.modelo, montaje: i.montaje, talla: i.talla, color: i.color, cantidad: i.cantidad }))), nota || null, para.join(', '), usuarioDe(req)]);
      res.json({ enviado: true, codigo, para, cc });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.get('/api/bikes/admin/consultas', authAdmin, mBikes, async (req, res) => {
    try { await prepararTablas(); const [r] = await portalPool.query("SELECT codigo, DATE_FORMAT(creado,'%Y-%m-%d %H:%i') creado, marca, items, nota, para, usuario FROM bk_consultas ORDER BY id DESC LIMIT 30");
      res.json(r.map(x => ({ ...x, items: (() => { try { return JSON.parse(x.items); } catch (e) { return []; } })() }))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/consultar-marca', authAdmin, mBikes, async (req, res) => {
    try {
      const [[r]] = await portalPool.query('SELECT codigo, marca, modelo, montaje, talla, color, sku FROM bk_reservas WHERE id=?', [num((req.body || {}).id)]);
      if (!r) return res.status(404).json({ error: 'Reserva no encontrada' });
      res.json(await consultarMarca(r, false, !!(req.body || {}).ver));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  const fechaCorta = iso => iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString('es-PE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '') : '';

  // Anti-spam: campo trampa + tiempo mínimo en la página + Cloudflare Turnstile (si TURNSTILE_SITE_KEY / TURNSTILE_SECRET están configurados)
  async function antiSpam(req, b) {
    if (b.web) return 'bot';
    if (b.dt !== undefined && num(b.dt) < 2500) return 'bot'; // envió el formulario a menos de 2.5 s de abrir la página
    const secret = process.env.TURNSTILE_SECRET; if (!secret) return null;
    if (!b.ts) return 'fail';
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: String(b.ts).slice(0, 2048), remoteip: ipDe(req) }) });
      const j = await r.json(); return j.success ? null : 'fail';
    } catch (e) { console.warn('[bikes] turnstile', e.message); return null; } // si Cloudflare no responde, no se bloquea al cliente
  }
  app.post('/api/bikes/reservar', async (req, res) => {
    const b = req.body || {};
    const spam = await antiSpam(req, b);
    if (spam === 'bot') return res.json({ ok: true, codigo: 'KB-000000' }); // a los bots se les responde como si funcionara
    if (spam === 'fail') return res.status(400).json({ error: 'No pudimos verificar que no eres un robot. Recarga la página e intenta otra vez.' });
    const ip = ipDe(req);
    // Hasta 20 intentos y 4 reservas guardadas por hora desde la misma conexión
    const yaHechas = (intentos.get('ok:' + ip) || []).filter(t => Date.now() - t < 3600e3).length;
    if (demasiados('try:' + ip, 20) || yaHechas >= 4) return res.status(429).json({ error: 'Hiciste varias reservas seguidas. Escríbenos por WhatsApp y te ayudamos.' });
    const nombre = String(b.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const doc = String(b.doc || '').replace(/\D/g, '');
    let tel = String(b.tel || '').replace(/\D/g, ''); if (tel.length === 11 && tel.startsWith('51')) tel = tel.slice(2);
    const email = String(b.email || '').trim().slice(0, 120);
    const ciudad = String(b.ciudad || 'Lima').trim().slice(0, 60);
    const ref = String(b.ref || '').trim().replace(/[^\w.\-]/g, '').slice(0, 60) || null;
    const err = [];
    if (nombre.length < 3) err.push('escribe tu nombre completo');
    if (!/^(\d{8}|\d{11})$/.test(doc)) err.push('el DNI tiene 8 dígitos y el RUC 11');
    if (!/^9\d{8}$/.test(tel)) err.push('el WhatsApp debe ser un celular de 9 dígitos que empiece con 9');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) err.push('el correo no es válido');
    if (err.length) return res.status(400).json({ error: 'Revisa: ' + err.join('; ') + '.' });

    let conn;
    try {
      const R = await leerReglas(); const tc = await tcEfectivo(R);
      conn = await portalPool.getConnection();
      await conn.beginTransaction();
      const [[s]] = await conn.query(`SELECT ${COLS} FROM bk_skus WHERE id=? AND activo=1 FOR UPDATE`, [num(b.sku_id)]);
      if (!s) { await conn.rollback(); return res.status(404).json({ error: 'Esa combinación ya no está disponible. Actualiza la página.' }); }
      s.costo = num(s.costo);
      const mods = await leerModelos(); const usadoR = esUsado(mods[s.marca + '|' + s.modelo]);
      if (usadoR ? unidadesUsado(s) - num(s.reservado) <= 0 : !sinLimite(s) && num(s.stock) - num(s.reservado) <= 0) { await conn.rollback(); return res.status(409).json({ error: usadoR ? 'Esta bici pre-owned ya fue reservada. Escríbenos por WhatsApp por si se libera.' : `La talla ${s.talla} en ${s.color} se acaba de agotar. Elige otra o escríbenos por WhatsApp.` }); }
      const ops = opcionesEnvio(s, R, tc, mods[s.marca + '|' + s.modelo] || {}).filter(o => !o.bajo);
      if (!ops.length) { await conn.rollback(); return res.status(409).json({ error: 'Esta bici ya no está disponible a pedido. Escríbenos por WhatsApp y te ayudamos.' }); }
      const op = ops.find(o => o.k === String(b.envio || '')) || ops[0];
      const env = op.k;
      const pago = String(b.pago || '0'); // '0' contado, '3'/'6'/… cuotas, 'pp' Powerpay
      const precioBici = pago === 'pp' && op.ppp ? op.ppp : pago === 't' && op.tj ? op.tj : (op.cq && op.cq[pago]) || op.p;
      const p = { ...calcularPrecio(s, env, R, tc, op.adicional ? num(R.margen_minimo) : null), pen: precioBici };
      const fechas = op.f;
      const pedidos = Array.isArray(b.extras) ? b.extras.map(String) : [];
      const extras = (R.extras || []).filter(e => e.incluido || pedidos.includes(e.id)).map(e => ({ id: e.id, nombre: e.nombre, precio: num(e.precio) }));
      const extrasTotal = extras.reduce((a, e) => a + e.precio, 0);
      const total = p.pen + extrasTotal;
      const usdM = R.moneda_principal !== 'PEN';
      const stk = env === 'lima'; // unidad en stock: sin adelanto, se paga el 100% al recibir
      const ciuStk = String(s.stock_ciudad || 'Lima').split(/\s*,\s*/).filter(Boolean).join(' y ');
      const adelanto = stk ? 0 : usdM ? Math.round(Math.ceil(total / tc.usd * num(R.adelanto) / 100 / 10) * 10 * tc.usd) : ceil10(total * num(R.adelanto) / 100);
      const $ = v => usdM ? `US$ ${Math.round(v / tc.usd).toLocaleString('en-US')} (${soles(v)})` : soles(v);
      // Si la página mostró otro precio (cambió el TC o las reglas), avisar antes de guardar
      if (b.total_visto && Math.abs(num(b.total_visto) - total) >= 1 && !b.acepto_nuevo) {
        await conn.rollback();
        return res.status(409).json({ error: `El precio se actualizó a ${soles(total)}. Revisa y vuelve a confirmar.`, total_nuevo: total, cambio_precio: true });
      }
      // Opciones sin costo del modelo (ej. «Dropout: +10 mm»): se validan contra las del modelo y se guardan junto al montaje
      let montajeRes = s.montaje;
      try {
        const md = (await leerModelos())[s.marca + '|' + s.modelo] || {}; const elegidas = b.opc && typeof b.opc === 'object' ? b.opc : {};
        const txt = ((md.datos || {}).opciones || []).filter(o => !o.si || String(s.montaje).toLowerCase().includes(String(o.si).toLowerCase()))
          .map(o => { const v = String(elegidas[o.g] || ''); return (o.v || []).includes(v) && opcionPermitida(o, v, s.montaje) ? `${o.g}: ${v}` : null; }).filter(Boolean);
        if (txt.length) montajeRes = [s.montaje !== 'Base' ? s.montaje : '', ...txt].filter(Boolean).join(' · ').slice(0, 240);
      } catch (e) {}
      const codigo = await nuevoCodigo(conn);
      const validoHasta = new Date(Date.now() + num(R.validez_horas || 48) * 3600e3);
      await conn.query(`INSERT INTO bk_reservas (codigo, sku_id, marca, modelo, montaje, talla, color, sku, envio, extras, precio_bici, extras_total, total, adelanto,
          tc_usd, costo_usd, valido_hasta, fecha_min, fecha_max, nombre, doc, tel, email, ciudad, ref, ip, pago)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [codigo, s.id, s.marca, s.modelo, montajeRes, s.talla, s.color, s.sku || null, env, JSON.stringify(extras), p.pen, extrasTotal, total, adelanto,
          tc.usd, Math.round(p.costoUSD * 100) / 100, validoHasta, fechas[0], fechas[1], nombre, doc, tel, email || null, ciudad, ref, ip, pago.slice(0, 4)]);
      if (env === 'preventa') await conn.query('UPDATE bk_skus SET preventa = GREATEST(preventa - 1, 0) WHERE id=?', [s.id]); // una unidad menos en camino
      else await conn.query('UPDATE bk_skus SET reservado = reservado + 1 WHERE id=?', [s.id]);
      await conn.commit();
      limpiarCache();
      intentos.set('ok:' + ip, [...(intentos.get('ok:' + ip) || []), Date.now()]);

      const ENV_TXT = { courier: 'courier (puerta a puerta)', preventa: 'preventa (unidad ya en camino a Lima)', lima: 'stock en ' + ciuStk, aereo: 'aéreo', maritimo: 'marítimo', unidad: 'marítimo individual', grupo: 'marítimo en grupo' };
      let envTxt = ENV_TXT[env] || env;
      if (env === 'grupo') {
        const g = (await gruposPorMarca(R))[s.marca] || { min: Math.max(2, num(R.grupo_min) || 3), actual: 0, completos: 0 };
        envTxt += g.actual === 0 ? ` (¡grupo completo de ${g.min}!)` : ` (${g.actual} de ${g.min}; faltan ${g.min - g.actual})`;
      }
      const fechasTxt = `${fechaCorta(fechas[0])} – ${fechaCorta(fechas[1])}`;
      envTxt += pago === 'pp' ? ' · pago con Powerpay' : pago === 't' ? ' · tarjeta en 1 pago' : +pago > 1 ? ` · ${pago} cuotas sin intereses` : '';
      const msg = `Hola Kuranko, envié la solicitud de reserva ${codigo}: ${s.marca} ${s.modelo}${montajeRes && montajeRes !== 'Base' ? ' ' + montajeRes : ''}, talla ${s.talla}, color ${s.color}, envío ${envTxt}.\n` +
        `Precio final: ${$(total)} · ${stk ? 'Pago del 100% al recibir' : 'Adelanto al confirmar: ' + $(adelanto)}\nEntrega estimada: ${fechasTxt}\nNombre: ${nombre} · DNI/RUC: ${doc}\n¿Me confirman la disponibilidad?`;
      const fila = (a, v) => `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee;color:#666;font-size:14px">${escH(a)}</td><td style="padding:6px 10px;border-bottom:1px solid #eee;font-size:14px;color:#111"><b>${escH(v)}</b></td></tr>`;
      const tabla = [['Bici', `${s.marca} ${s.modelo} ${s.montaje}`], ['Talla / color', `${s.talla} · ${s.color}`], ['Envío', envTxt], ['Entrega estimada', fechasTxt],
        ['Extras', extras.map(e => e.nombre).join(', ') || '—'], ['Precio final', $(total)], ...(stk ? [['Pago', 'El 100% al recibir la bici']] : [[`Adelanto (${R.adelanto}%)`, $(adelanto)], ['Saldo al recibir', $(total - adelanto) + (usdM ? ' · fijo en dólares' : '')]])].map(x => fila(...x)).join('');
      const caja = (titulo, extra) => `<div style="background:#f3f4f6;padding:16px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:600px;margin:auto;background:#fff;border-radius:10px;padding:20px">
        <div style="font-size:20px;font-weight:bold;color:#111">${titulo}</div>${extra}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:12px">${tabla}</table></div></div>`;
      const wa = process.env.BIKES_WHATSAPP || '51963358335';
      const interno = caja(`Nueva solicitud de reserva ${escH(codigo)}`, `<p style="color:#444;font-size:14px">${escH(nombre)} · DNI/RUC ${escH(doc)} · WhatsApp ${escH(tel)}${email ? ' · ' + escH(email) : ''} · ${escH(ciudad)}${ref ? ' · vendedor: ' + escH(ref) : ''}</p>
        <p><a href="https://wa.me/51${escH(tel)}" style="background:#25d366;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:bold;font-size:14px">Escribir al cliente</a></p>`);
      enviarCorreo((process.env.BIKES_EMAIL || 'info@kuranko.pe,ventas@kuranko.pe').split(',').map(x => x.trim()).filter(Boolean), `Solicitud ${codigo}: ${s.marca} ${s.modelo} ${s.talla} · ${$(total)} · ${stk ? 'en stock en ' + ciuStk : 'confirmar con la marca'}`, interno, msg);
      if (email) enviarCorreo([email], `Tu solicitud de reserva ${codigo} en Kuranko Bikes`, caja(`Recibimos tu solicitud ${escH(codigo)}`,
        `<p style="color:#444;font-size:14px">Hola ${escH(nombre.split(' ')[0])}, no tienes que pagar nada todavía. ${stk ? `Tu bici está en stock en ${escH(ciuStk)}: coordinaremos la entrega` : `Vamos a confirmar la disponibilidad con ${escH(s.marca)}`} y te escribiremos por WhatsApp al ${escH(tel)}, normalmente en menos de 24 horas hábiles.</p>
         <p style="color:#444;font-size:14px">${stk ? 'Pagas el 100% al recibirla (link de pago, Yape, transferencia o en tienda; también en cuotas).' : `Cuando esté confirmada, separas tu bici con el adelanto de ${escH($(adelanto))} (link de pago, Yape, transferencia o en tienda; también en cuotas). El saldo lo pagas al recibirla.`} El precio se mantiene ${escH(R.validez_horas)} horas.</p>
         <p style="color:#444;font-size:14px"><a href="https://bikes.kuranko.pe/bikes/proforma/${escH(codigo)}?doc=${escH(doc)}">Descarga tu proforma</a>. Consulta el estado en bikes.kuranko.pe con tu código y DNI. WhatsApp: +${escH(wa)}</p>`), msg);

      // Consulta de disponibilidad a la marca (correo automático), salvo que la bici esté en stock o la marca lo tenga apagado
      if (!stk && env !== 'preventa') consultarMarca({ codigo, marca: s.marca, modelo: s.modelo, montaje: montajeRes, talla: s.talla, color: s.color, sku: s.sku }, true).catch(e => console.warn('[bikes] consulta marca', e.message));
      res.json({ ok: true, codigo, doc, total, adelanto, saldo: total - adelanto, tc: tc.usd, fechas, envio: env, mensaje: msg, whatsapp: wa });
    } catch (e) {
      if (conn) { try { await conn.rollback(); } catch (_) {} }
      console.error('[bikes] reservar', e.message);
      res.status(500).json({ error: 'No pudimos guardar la reserva. Intenta otra vez o escríbenos por WhatsApp.' });
    } finally { if (conn) conn.release(); }
  });

  // Agendar una llamada con el asesor
  const FRANJAS = ['10:00–12:00', '12:00–14:00', '14:00–16:00', '16:00–19:00'];
  const TD_ESTADOS = ['Pendiente', 'Confirmado', 'Realizado', 'No vino', 'Cancelado'];
  app.post('/api/bikes/llamada', async (req, res) => {
    const b = req.body || {}; const spam = await antiSpam(req, b);
    if (spam === 'bot') return res.json({ ok: true });
    if (spam === 'fail') return res.status(400).json({ error: 'No pudimos verificar que no eres un robot. Recarga la página e intenta otra vez.' });
    const ip = ipDe(req);
    if (demasiados('ll:' + ip, 5)) return res.status(429).json({ error: 'Ya agendaste varias llamadas. Escríbenos por WhatsApp.' });
    const nombre = String(b.nombre || '').trim().slice(0, 120); let tel = String(b.tel || '').replace(/\D/g, ''); if (tel.length === 11 && tel.startsWith('51')) tel = tel.slice(2);
    const aviso = !!b.aviso; // «Avísame cuando llegue» (próximos lanzamientos): solo nombre y celular
    const fecha = aviso ? null : /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') && b.fecha >= hoyLima() ? b.fecha : null;
    const franja = aviso ? 'Avísame' : FRANJAS.includes(b.franja) ? b.franja : null;
    if (aviso && (nombre.length < 3 || !/^9\d{8}$/.test(tel))) return res.status(400).json({ error: 'Escribe tu nombre y un celular de 9 dígitos.' });
    if (nombre.length < 3 || !/^9\d{8}$/.test(tel) || (!aviso && !fecha) || !franja) return res.status(400).json({ error: 'Completa tu nombre, un celular de 9 dígitos, el día y la hora.' });
    try {
      await prepararTablas();
      const tema = String(b.tema || '').slice(0, 300), ref = String(b.ref || '').replace(/[^\w.\-]/g, '').slice(0, 60) || null;
      await portalPool.query('INSERT INTO bk_llamadas (nombre, tel, fecha, franja, tema, ref, ip) VALUES (?,?,?,?,?,?,?)', [nombre, tel, fecha, franja, tema, ref, ip]);
      if (aviso) {
        enviarCorreo((process.env.BIKES_EMAIL || 'info@kuranko.pe,ventas@kuranko.pe').split(',').map(x => x.trim()).filter(Boolean), `Avísame cuando llegue: ${nombre}`,
          `<div style="font-family:Arial,sans-serif;font-size:15px"><b>${escH(nombre)}</b> quiere que le avisen.<br>Celular: ${escH(tel)}${tema ? '<br>' + escH(tema) : ''}</div>`).catch(() => {});
        return res.json({ ok: true });
      }
      const txt = `Llamada agendada: ${nombre} · ${tel} · ${fechaCorta(fecha)} ${franja}${tema ? ' · ' + tema : ''}`;
      enviarCorreo((process.env.BIKES_EMAIL || 'info@kuranko.pe,ventas@kuranko.pe').split(',').map(x => x.trim()).filter(Boolean), `Llamada agendada: ${nombre} · ${fechaCorta(fecha)} ${franja}`,
        `<div style="font-family:Arial,sans-serif;font-size:15px"><b>${escH(nombre)}</b> quiere una llamada el <b>${escH(fechaCorta(fecha))}</b> entre <b>${escH(franja)}</b>.<br>Celular: ${escH(tel)}${tema ? '<br>Tema: ' + escH(tema) : ''}${ref ? '<br>Vendedor: ' + escH(ref) : ''}<br><br><a href="https://wa.me/51${escH(tel)}">Escribir por WhatsApp</a></div>`, txt);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'No se pudo agendar. Escríbenos por WhatsApp.' }); }
  });

  // Test drive: nombre, apellido, correo y celular + bici (solo las marcadas «Test drive» en el panel) + día y hora
  app.post('/api/bikes/testdrive', async (req, res) => {
    const b = req.body || {}; const spam = await antiSpam(req, b);
    if (spam === 'bot') return res.json({ ok: true });
    if (spam === 'fail') return res.status(400).json({ error: 'No pudimos verificar que no eres un robot. Recarga la página e intenta otra vez.' });
    const ip = ipDe(req);
    if (demasiados('td:' + ip, 5)) return res.status(429).json({ error: 'Ya agendaste varios test drives. Escríbenos por WhatsApp.' });
    const t = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const nombre = t(b.nombre, 80), apellido = t(b.apellido, 80), email = t(b.email, 120).toLowerCase();
    let tel = String(b.tel || '').replace(/\D/g, ''); if (tel.length === 11 && tel.startsWith('51')) tel = tel.slice(2);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') && b.fecha >= hoyLima() ? b.fecha : null;
    const franja = FRANJAS.includes(b.franja) ? b.franja : null;
    if (nombre.length < 2 || apellido.length < 2) return res.status(400).json({ error: 'Escribe tu nombre y tu apellido.' });
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ error: 'Escribe un correo válido.' });
    if (!/^9\d{8}$/.test(tel)) return res.status(400).json({ error: 'Escribe un celular de 9 dígitos que empiece con 9.' });
    if (!fecha) return res.status(400).json({ error: 'Elige el día del test drive.' }); // la hora se coordina por WhatsApp (va en el comentario si la indica)
    try {
      await prepararTablas();
      const [[md]] = await portalPool.query('SELECT marca, modelo FROM bk_modelos WHERE marca=? AND modelo=? AND testdrive=1', [t(b.marca, 60), t(b.modelo, 120)]);
      if (!md) return res.status(400).json({ error: 'Esa bici ya no está disponible para test drive. Elige otra.' });
      const talla = t(b.talla, 10) || null, comentario = t(b.comentario, 300) || null, ref = String(b.ref || '').replace(/[^\w.\-]/g, '').slice(0, 60) || null;
      await portalPool.query('INSERT INTO bk_testdrives (marca, modelo, talla, nombre, apellido, email, tel, fecha, franja, comentario, ref, ip) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [md.marca, md.modelo, talla, nombre, apellido, email, tel, fecha, franja, comentario, ref, ip]);
      const bici = `${md.marca} ${md.modelo}${talla ? ' talla ' + talla : ''}`, quien = `${nombre} ${apellido}`, cuando = fechaCorta(fecha) + (franja ? ' ' + franja : '');
      enviarCorreo((process.env.BIKES_EMAIL || 'info@kuranko.pe,ventas@kuranko.pe').split(',').map(x => x.trim()).filter(Boolean), `Test drive: ${quien} · ${bici} · ${cuando}`,
        `<div style="font-family:Arial,sans-serif;font-size:15px"><b>${escH(quien)}</b> quiere probar la <b>${escH(bici)}</b> el <b>${escH(cuando)}</b>.<br>Celular: ${escH(tel)}<br>Correo: ${escH(email)}${comentario ? '<br>Comentario: ' + escH(comentario) : ''}${ref ? '<br>Vendedor: ' + escH(ref) : ''}<br><br><a href="https://wa.me/51${escH(tel)}">Escribir por WhatsApp para confirmar</a></div>`,
        `Test drive: ${quien} · ${tel} · ${bici} · ${cuando}`).catch(() => {});
      enviarCorreo([email], `Recibimos tu solicitud de test drive · ${bici}`,
        `<div style="font-family:Arial,sans-serif;font-size:15px;color:#141414">Hola ${escH(nombre)}:<br><br>Recibimos tu solicitud para probar la <b>${escH(bici)}</b> el <b>${escH(fechaCorta(fecha))}</b>.<br>Te escribiremos al ${escH(tel)} para confirmar la hora y el lugar. Trae zapatillas cómodas y, si tienes, tu casco y tus pedales.<br><br>Kuranko Bikes</div>`).catch(() => {});
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'No se pudo agendar. Escríbenos por WhatsApp.' }); }
  });

  app.get('/api/bikes/pedido', async (req, res) => {
    try {
      await prepararTablas();
      const codigo = String(req.query.codigo || '').trim().toUpperCase().slice(0, 12);
      const doc = String(req.query.doc || '').replace(/\D/g, '');
      if (demasiados('ped:' + ipDe(req), 30)) return res.status(429).json({ error: 'Demasiadas consultas. Intenta en una hora.' });
      const [[r]] = await portalPool.query(`SELECT codigo, marca, modelo, montaje, talla, color, envio, total, adelanto, estado,
          DATE_FORMAT(fecha_min,'%Y-%m-%d') fecha_min, DATE_FORMAT(fecha_max,'%Y-%m-%d') fecha_max,
          UNIX_TIMESTAMP(creado) creado, UNIX_TIMESTAMP(actualizado) actualizado
        FROM bk_reservas WHERE codigo=? AND doc=?`, [codigo, doc]);
      if (r) { r.creado = horaLima(r.creado).slice(0, 10); r.actualizado = horaLima(r.actualizado).slice(0, 10); }
      if (!r) return res.status(404).json({ error: 'No encontramos una reserva con ese código y documento.' });
      res.json({ ...r, total: num(r.total), adelanto: num(r.adelanto), estados: ESTADOS_RESERVA });
    } catch (e) { res.status(500).json({ error: 'No se pudo consultar. Intenta en un momento.' }); }
  });

  // ── Link propio por bici (/bici/<id>) con la foto y el precio para compartir por WhatsApp ──
  //    Reemplaza las meta de la portada (no las duplica) y agrega datos estructurados Product
  //    para que Google muestre el precio y la disponibilidad.
  let htmlTienda = null;
  // ── Textos de cada categoría para buscadores (lo que la gente busca: «bicicletas downhill», «bicicletas xco», «bicicletas enduro perú»…) ──
  const CAT_ALIAS = { xco: 'xc', 'cross-country': 'xc', crosscountry: 'xc', 'xc-xco': 'xc', 'xc-cross-country': 'xc', dh: 'downhill', 'down-hill': 'downhill',
    ebike: 'e-mtb', 'e-bike': 'e-mtb', 'e-bikes': 'e-mtb', emtb: 'e-mtb', electricas: 'e-mtb', 'bicicletas-electricas': 'e-mtb', electrica: 'e-mtb',
    bikepark: 'bike-park', 'dirt-jump': 'dirt', 'dirt-pump': 'dirt', ninos: 'kids', infantiles: 'kids' };
  const CAT_SEO = {
    downhill: { nombre: 'de downhill', intro: 'Bicicletas de descenso (DH) de fábrica: doble suspensión de unos 200 mm de recorrido, para bike park y carreras. Ves el precio final en Perú antes de reservar.',
      h2: 'Bicicletas de downhill (DH) en Perú', texto: ['Las bicicletas de downhill están hechas para bajar: geometría larga y lanzada, horquilla de doble pletina y alrededor de 200 mm de recorrido trasero. Son la opción para bike park, pistas de descenso y carreras de DH.',
      'Encuentras modelos completos y cuadros (frameset) para armar a tu medida, en aro 29 o mullet 29/27.5, con amortiguador de aire o de resorte (coil).'] },
    enduro: { nombre: 'de enduro', intro: 'Bicicletas de enduro de fábrica: 160 a 180 mm de recorrido para subir pedaleando y bajar rápido por senderos técnicos. Precio final en Perú, sin sorpresas.',
      texto: ['El enduro combina subidas pedaleando con bajadas cronometradas en terreno técnico. Una bici de enduro tiene entre 160 y 180 mm de recorrido, geometría moderna y componentes reforzados.',
      'Es la bici más versátil para quien quiere bajar fuerte sin renunciar a pedalear: sirve para rutas largas, bike park y carreras de enduro.'] },
    trail: { nombre: 'de trail', intro: 'Bicicletas de trail de fábrica: doble suspensión de 130 a 160 mm, ágiles para subir y divertidas para bajar. Precio final en Perú con envío, aduana e IGV.',
      texto: ['La bici de trail es la todoterreno del MTB: entre 130 y 160 mm de recorrido, buena para subir pedaleando y para bajar con confianza por senderos de montaña.',
      'Es la opción ideal si sales a rodar por los cerros de Lima, Cieneguilla, Pachacámac o el Valle Sagrado y quieres una sola bici para todo.'] },
    xc: { nombre: 'XC y XCO (cross country)', intro: 'Bicicletas de cross country (XC y XCO) de fábrica: livianas y rápidas, rígidas o de doble suspensión de 100 a 120 mm. Precio final en Perú antes de reservar.',
      h2: 'Bicicletas XC y XCO (cross country) en Perú', texto: ['Las bicicletas de cross country (XC) priorizan el peso y la eficiencia al pedalear. Las de XCO (cross country olímpico) están pensadas para competir: cuadros de carbono, 100 a 120 mm de recorrido y geometría de carrera.',
      'También sirven para maratones (XCM) y rutas largas de montaña. Encuentras rígidas (hardtail) y de doble suspensión.'] },
    'e-mtb': { nombre: 'eléctricas de montaña (e-MTB)', intro: 'Bicicletas eléctricas de montaña de fábrica, con motores Bosch o DJI y baterías de hasta 800 Wh. Precio final en Perú con envío, aduana, IGV y armado.',
      h2: 'Bicicletas eléctricas de montaña (e-MTB) en Perú', texto: ['Una e-MTB es una bicicleta de montaña con motor de asistencia al pedaleo: subes más, llegas más lejos y bajas con la misma geometría de una bici de trail o enduro.',
      'Compara motor (torque en Nm), batería (Wh) y recorrido de suspensión. Las e-bikes viajan por vía marítima por sus baterías.'] },
    gravel: { nombre: 'gravel', intro: 'Bicicletas gravel de fábrica, de aluminio o carbono, para carretera y caminos de tierra. Precio final en Perú con envío, aduana e IGV.',
      texto: ['La bicicleta gravel une la posición de una bici de ruta con llantas más anchas y geometría estable: sirve para asfalto, trocha y caminos de tierra.',
      'Es ideal para viajes largos, bikepacking y para salir de la ciudad sin preocuparte por el terreno.'] },
    'bike-park': { nombre: 'de bike park', intro: 'Bicicletas de bike park de fábrica, robustas y con mucho recorrido para saltos y pistas de descenso. Precio final en Perú.',
      texto: ['Las bicicletas de bike park están hechas para aguantar saltos, peraltes y pistas de descenso, con cuadros reforzados y suspensión de mucho recorrido a un precio más accesible que una de downhill.'] },
    dirt: { nombre: 'de dirt jump', intro: 'Bicicletas de dirt jump y pump track de fábrica: cuadros rígidos y resistentes para saltar. Precio final en Perú.',
      texto: ['Las bicicletas de dirt jump son rígidas, compactas y muy resistentes, pensadas para saltos de tierra, pump track y skatepark.'] },
    kids: { nombre: 'para niños', intro: 'Bicicletas de montaña para niños de fábrica, en aro 24 y 26, con la misma calidad de las bicis de adulto. Precio final en Perú.',
      texto: ['Bicicletas de montaña para niños y jóvenes, en aro 24 y 26, con componentes de verdad y geometría pensada para su tamaño.'] }
  };
  const catSeo = cat => CAT_SEO[slugCat(cat)] || { nombre: String(cat), intro: `Bicicletas ${cat} de fábrica con precio final en Perú: envío, aduana, IGV y armado incluidos.`, texto: [`Modelos de ${cat} a pedido, con fecha estimada de llegada y reserva gratis.`] };
  const SIN_META_PORTADA = /<meta (?:name="description"|property="og:[a-z:_]+"|name="twitter:[a-z:_]+")[^>]*>\s*|<link rel="canonical"[^>]*>\s*/g;
  app.get('/bici/:id', async (req, res) => {
    try {
      if (!htmlTienda) htmlTienda = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'bikes.html'), 'utf8');
      const D = await catalogoPublicoEs();
      const m = D.modelos.find(x => x.id === String(req.params.id || '').slice(0, 160) && x.tag !== 'proximamente');
      let h = htmlTienda;
      if (m) {
        const precios = m.skus.map(x => x.pm).filter(x => x > 0);
        const min = precios.length ? Math.min(...precios) : 0;
        const usdM = D.moneda !== 'PEN';
        const precio = !min ? '' : usdM ? `US$ ${Math.round(min / D.tc_usd).toLocaleString('en-US')}` : soles(min);
        const titulo = `${m.marca} ${m.modelo}${precio ? ' · desde ' + precio : ''} · Kuranko`;
        const desc = ((D.distribuidor || []).includes(m.marca) ? `Distribuidor oficial ${m.marca} en Perú. ` : '') + String(m.desc || `${m.marca} ${m.modelo} a pedido, precio final en Lima con envío, aduana e IGV.`).replace(/\s+/g, ' ').slice(0, 180);
        const url = `https://${req.hostname}/bici/${encodeURIComponent(m.id)}`;
        const enTienda = m.skus.some(x => x.d > 0 && (x.e === 'Stock Lima' || x.tk > 0));
        const oficial = (D.distribuidor || []).includes(m.marca);
        const ld = { '@context': 'https://schema.org', '@type': 'Product', name: `${m.marca} ${m.modelo}`, brand: { '@type': 'Brand', name: m.marca },
          description: desc, url, ...(m.img ? { image: [m.img] } : {}), ...(m.cat ? { category: m.cat } : {}),
          ...(min ? { offers: { '@type': 'Offer', url, priceCurrency: usdM ? 'USD' : 'PEN', price: usdM ? Math.round(min / D.tc_usd) : Math.round(min),
            availability: enTienda ? 'https://schema.org/InStock' : 'https://schema.org/PreOrder', itemCondition: m.tag === 'usado' ? 'https://schema.org/UsedCondition' : 'https://schema.org/NewCondition',
            seller: { '@type': 'Organization', name: 'Kuranko', url: 'https://kuranko.pe', ...(oficial ? { description: `Distribuidor oficial de ${m.marca} en Perú` } : {}) } } } : {}) };
        if ((m.gal || []).length > 1) ld.image = m.gal.slice(0, 6);
        // Varias ofertas (tallas/colores/envíos): rango de precios. Envío a todo el Perú incluido en el precio.
        if (min && ld.offers) { const max = Math.max(...precios), cv = v => usdM ? Math.round(v / D.tc_usd) : Math.round(v);
          ld.offers = { ...ld.offers, '@type': 'AggregateOffer', lowPrice: cv(min), highPrice: cv(max), offerCount: m.skus.filter(x => x.d > 0).length || 1,
            shippingDetails: { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: 0, currency: usdM ? 'USD' : 'PEN' }, shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'PE' } } };
          delete ld.offers.price; }
        const migas = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Bicis a pedido', item: `https://${req.hostname}/` },
          { '@type': 'ListItem', position: 2, name: m.marca, item: `https://${req.hostname}/marca/${slugCat(m.marca)}` }, { '@type': 'ListItem', position: 3, name: m.modelo, item: url }] };
        const datos = [m.aro && (m.aro === 'Mullet' ? 'Mullet 29/27.5' : 'Aro ' + m.aro), m.rd ? m.rd + (m.rt ? '/' + m.rt : '') + ' mm' : m.rec, m.matx || m.mat, m.motor, m.peso].filter(Boolean);
        h = seoBloque(h, `<nav><a href="/">Bicis a pedido</a> › <a href="/marca/${escH(slugCat(m.marca))}">${escH(m.marca)}</a>${m.cat ? ` › <a href="/categoria/${escH(slugCat(m.cat))}">${escH(m.cat)}</a>` : ''}</nav>
          <h1>${escH(m.marca)} ${escH(m.modelo)}</h1>${m.img ? `<img src="${escH(m.img)}" alt="${escH(m.marca + ' ' + m.modelo)}" width="800" style="max-width:100%;height:auto">` : ''}
          ${oficial ? `<p>Kuranko, distribuidor oficial de ${escH(m.marca)} en Perú. Garantía oficial y soporte técnico en Lima.${(D.link_oficial || {})[m.marca] ? ` <a href="${escH(D.link_oficial[m.marca])}" rel="noopener">Ver en la web de ${escH(m.marca)}</a>` : ''}</p>` : ''}${precio ? `<p><b>Desde ${escH(precio)}</b> · precio final en Perú con envío, aduana, IGV y armado.</p>` : ''}
          ${datos.length ? `<p>${datos.map(escH).join(' · ')}</p>` : ''}<p>${escH(String(m.desc || '').slice(0, 1200))}</p>
          ${m.tallas && m.tallas.length ? `<p>Tallas: ${m.tallas.map(escH).join(', ')}${(m.colores || []).length ? ' · Colores: ' + m.colores.map(c => escH(c.n)).join(', ') : ''}</p>` : ''}
          ${(m.specs || []).length ? `<ul>${m.specs.slice(0, 20).map(x => `<li>${escH(x.k)}: ${escH(x.v)}</li>`).join('')}</ul>` : ''}`);
        const meta = `<meta name="description" content="${escH(desc)}"><link rel="canonical" href="${escH(url)}">` +
          `<script type="application/ld+json">${JSON.stringify(migas).replace(/</g, '\\u003c')}</script>` +
          `<meta property="og:type" content="product"><meta property="og:title" content="${escH(titulo)}"><meta property="og:description" content="${escH(desc)}">` +
          `${m.img ? `<meta property="og:image" content="${escH(m.img)}">` : ''}<meta property="og:url" content="${escH(url)}"><meta name="twitter:card" content="summary_large_image">` +
          `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
        h = h.replace(/<div class="hero-txt">[\s\S]*?<\/div>/, `<div class="hero-txt" data-bici="1"><h1>${escH(m.marca)} ${escH(m.modelo)} <em>en Perú</em></h1><p>${escH(desc)}</p></div>`);
        h = h.replace(SEO_TXT_PORTADA, '').replace(SIN_META_PORTADA, '').replace(/<title>[^<]*<\/title>/, `<title>${escH(titulo)}</title>${meta}`);
      } else res.status(404);
      res.set('Cache-Control', 'no-cache').type('html').send(h);
    } catch (e) { res.status(500).send('No se pudo cargar'); }
  });

  // ── Ícono del sitio: /favicon.ico, /icono-48.png, /icono-180.png y /icono-192.png son archivos de public/
  //    (los mismos del portal) y los sirve express.static en ambos dominios. Google los toma del propio dominio.

  // ── Buscadores ──
  // Bloque de texto para buscadores que no ejecutan JavaScript (Bing, redes sociales…). Con JS la tienda lo oculta (clase .js en <html>).
  const seoBloque = (h, interior) => h.replace('<main>', `<main><section id="ssr" class="ssr wrap">${interior}</section>`);
  // Texto visible al pie de las páginas de categoría y marca (antes de «Cómo funciona la reserva»)
  const SEO_TXT_PORTADA = /<section class="seo-txt" id="seoTxt">[\s\S]*?<\/section>\s*/;
  const textoSeo = (h, interior) => h.replace(SEO_TXT_PORTADA, '').replace('<div class="terms" id="terminos">', `<section class="seo-txt" id="seoTxt">${interior}</section><div class="terms" id="terminos">`);
  // Enlaces a las demás categorías (buscadores y clientes llegan a todas desde cualquiera)
  const enlacesCat = (D, actual) => { const cs = [...new Set(D.modelos.filter(m => m.tag !== 'proximamente').flatMap(m => m.cats || [m.cat]).filter(Boolean))].filter(c => c !== actual);
    return cs.length ? `<p class="seo-cats">Otras categorías: ${cs.map(c => `<a href="/categoria/${escH(slugCat(c))}">Bicicletas ${escH(catSeo(c).nombre)}</a>`).join(' · ')}</p>` : ''; };
  const listaSeo = (D, ms) => { const usd = D.moneda !== 'PEN'; return `<ul>${ms.filter(m => m.tag !== 'proximamente').map(m => { const p = Math.min(...m.skus.map(x => x.pm).filter(x => x > 0));
    return `<li><a href="/bici/${escH(encodeURIComponent(m.id))}">${escH(m.marca)} ${escH(m.modelo)}</a>${isFinite(p) ? ' · desde ' + escH(usd ? 'US$ ' + Math.round(p / D.tc_usd).toLocaleString('en-US') : soles(p)) : ''}</li>`; }).join('')}</ul>`; };

  // Feed de productos para Google Merchant Center (fichas gratuitas en Google Shopping / pestaña Productos): un ítem por modelo y color
  app.get('/feed/google.xml', async (req, res) => {
    try {
      const D = await catalogoPublicoEs(), base = `https://${req.hostname}`, hoy = hoyLima(), items = [];
      const x = t => escH(String(t == null ? '' : t).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''));
      for (const m of D.modelos.filter(m => m.tag !== 'proximamente')) {
        for (const c of (m.colores || [{ n: '' }])) {
          const sk = m.skus.filter(s => s.d > 0 && (!c.n || s.c === c.n)); if (!sk.length) continue;
          const b = sk.reduce((a, s) => s.pm < a.pm ? s : a, sk[0]);
          const stock = sk.some(s => s.e === 'Stock Lima' || s.tk > 0), pre = sk.some(s => (s.op || []).some(o => o.k === 'preventa'));
          const gi = (m.gc || []).findIndex(z => z === c.n), img = gi >= 0 ? m.gal[gi] : m.img; if (!img) continue;
          const extra = (m.gal || []).filter(u => u !== img).slice(0, 5);
          items.push(`<item><g:id>${x((m.id + (c.n ? '-' + slugCat(c.n) : '')).slice(0, 50))}</g:id><g:item_group_id>${x(m.id.slice(0, 50))}</g:item_group_id>
<g:title>${x(`${m.marca} ${m.modelo}${c.n ? ' · ' + c.n : ''}`.slice(0, 150))}</g:title><g:description>${x(String(m.desc || `${m.marca} ${m.modelo}`).slice(0, 4900))}</g:description>
<g:link>${x(base + '/bici/' + encodeURIComponent(m.id))}</g:link><g:image_link>${x(img)}</g:image_link>${extra.map(u => `<g:additional_image_link>${x(u)}</g:additional_image_link>`).join('')}
<g:availability>${stock ? 'in_stock' : 'preorder'}</g:availability>${stock ? '' : `<g:availability_date>${x((b.fm || [hoy])[0] > hoy ? b.fm[0] : sumarDias(hoy, 30))}T12:00-05:00</g:availability_date>`}
<g:price>${Math.round(b.pml || b.pm).toFixed(2)} PEN</g:price>${b.pml && b.pml > b.pm ? `<g:sale_price>${Math.round(b.pm).toFixed(2)} PEN</g:sale_price>` : ''}
<g:brand>${x(m.marca)}</g:brand><g:condition>${m.tag === 'usado' ? 'used' : 'new'}</g:condition><g:identifier_exists>no</g:identifier_exists>
<g:google_product_category>1026</g:google_product_category><g:product_type>${x(['Bicicletas', m.cat, m.marca].filter(Boolean).join(' > '))}</g:product_type>${c.n ? `<g:color>${x(c.n)}</g:color>` : ''}
<g:shipping><g:country>PE</g:country><g:price>0.00 PEN</g:price></g:shipping>${pre ? '<g:custom_label_0>preventa</g:custom_label_0>' : ''}</item>`);
        }
      }
      res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>Kuranko Bikes</title><link>${base}/</link><description>Bicicletas a pedido con precio final en Perú</description>
${items.join('\n')}
</channel></rss>`);
    } catch (e) { res.status(500).end(); }
  });

  // Verificación de Google Search Console (archivo googleXXXX.html) y Bing Webmaster (BingSiteAuth.xml), configurables en Página
  app.get(/^\/(google[0-9a-z]+\.html)$/i, async (req, res, next) => {
    try { const pg = await leerPagina(); if (pg.verif_google && pg.verif_google === req.params[0]) return res.type('text/html').send(`google-site-verification: ${pg.verif_google}`); } catch (e) {}
    next();
  });
  app.get('/BingSiteAuth.xml', async (req, res, next) => {
    try { const pg = await leerPagina(); if (pg.verif_bing) return res.type('application/xml').send(`<?xml version="1.0"?>\n<users>\n\t<user>${escH(pg.verif_bing)}</user>\n</users>`); } catch (e) {}
    next();
  });
  // IndexNow (Bing, Yandex, Seznam, Naver…): avisa al instante qué páginas cambiaron. La clave se crea sola y se publica en /<clave>.txt
  async function claveIndexNow() {
    const pg = await leerPagina(); if (pg.indexnow) return pg.indexnow;
    pg.indexnow = require('crypto').randomBytes(16).toString('hex');
    await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('pagina', ?, 'sistema') ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW()`, [JSON.stringify(pg)]);
    return pg.indexnow;
  }
  app.get(/^\/([0-9a-f]{32})\.txt$/, async (req, res, next) => {
    try { const pg = await leerPagina(); if (pg.indexnow && pg.indexnow === req.params[0]) return res.type('text/plain').send(pg.indexnow); } catch (e) {}
    next();
  });
  app.post('/api/bikes/admin/avisar-buscadores', authAdmin, mBikes, async (req, res) => {
    try {
      const host = 'bikes.kuranko.pe', key = await claveIndexNow(), D = await catalogoPublicoEs();
      const urlList = [`https://${host}/`, ...(D.marcas || []).map(b => `https://${host}/marca/${slugCat(b)}`),
        ...[...new Set(D.modelos.flatMap(m => m.cats || [m.cat]).filter(Boolean))].map(c => `https://${host}/categoria/${slugCat(c)}`),
        ...D.modelos.filter(m => m.tag !== 'proximamente').map(m => `https://${host}/bici/${encodeURIComponent(m.id)}`)].slice(0, 10000);
      const r = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList }) });
      if (![200, 202].includes(r.status)) throw new Error(`IndexNow respondió ${r.status}${r.status === 403 ? ' (aún no puede leer la clave; espera unos minutos tras subir los cambios)' : ''}`);
      res.json({ ok: true, enviadas: urlList.length });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ── Página por categoría: bikes.kuranko.pe/categoria/enduro abre la tienda filtrada (para el menú de kuranko.pe, anuncios y Google) ──
  app.get('/categoria/:slug', async (req, res) => {
    try {
      if (!htmlTienda) htmlTienda = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'bikes.html'), 'utf8');
      const slug = String(req.params.slug || '').toLowerCase().slice(0, 60);
      // Lo que la gente escribe (xco, dh, eléctricas…) → la página de la categoría (301: Google junta todo en una URL)
      if (CAT_ALIAS[slug]) return res.redirect(301, '/categoria/' + CAT_ALIAS[slug] + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
      const D = await catalogoPublicoEs();
      const cat = [...new Set(D.modelos.flatMap(m => m.cats || [m.cat]).filter(Boolean))].find(c => slugCat(c) === slug);
      let h = htmlTienda;
      if (cat) {
        const ms = D.modelos.filter(m => m.tag !== 'proximamente' && (m.cats || [m.cat]).includes(cat));
        const sx = catSeo(cat), url = `https://${req.hostname}/categoria/${slug}`, usd = D.moneda !== 'PEN';
        const pMin = Math.min(...ms.flatMap(m => m.skus.map(x => x.pm)).filter(x => x > 0));
        const desde = isFinite(pMin) ? (usd ? 'US$ ' + Math.round(pMin / D.tc_usd).toLocaleString('en-US') : soles(pMin)) : '';
        const marcas = [...new Set(ms.map(m => m.marca))], ejemplos = [...new Set(ms.map(m => m.marca + ' ' + m.modelo.replace(/^FRAMESET\s+/i, '')))].slice(0, 3);
        const oficiales = marcas.filter(b => (D.distribuidor || []).includes(b));
        const titulo = `Bicicletas ${sx.nombre} en Perú${desde ? ' desde ' + desde : ''} · Kuranko`;
        const desc = `${ms.length} ${ms.length === 1 ? 'modelo' : 'modelos'} de bicicletas ${sx.nombre}${ejemplos.length ? ' (' + ejemplos.join(', ') + ')' : ''} con precio final en Perú: envío, aduana, IGV y armado incluidos.${oficiales.length ? ' Distribuidor oficial ' + oficiales.join(' y ') + '.' : ''}`;
        // Encabezado visible (no solo para buscadores): reemplaza el título de la portada
        h = h.replace(/<div class="hero-txt">[\s\S]*?<\/div>/, `<div class="hero-txt" data-cat="${escH(cat)}"><h1>Bicicletas ${escH(sx.nombre)} <em>en Perú</em></h1><p>${escH(sx.intro)}</p></div>`);
        h = seoBloque(h, `<h2>Bicicletas ${escH(sx.nombre)} en Perú</h2><p>${escH(desc)}</p>${listaSeo(D, ms)}`);
        h = textoSeo(h, `<h2>${escH(sx.h2 || 'Bicicletas ' + sx.nombre + ' en Perú')}</h2>${sx.texto.map(t => `<p>${escH(t)}</p>`).join('')}
          <p>Precio final en Perú, con flete, seguro, desaduanaje, IGV y armado incluidos. ${oficiales.length ? `Kuranko es distribuidor oficial de ${escH(oficiales.join(' y '))} en Perú, con garantía oficial y taller en Lima.` : 'Garantía oficial del fabricante y taller en Lima.'} Envío a todo el Perú.</p>
          ${enlacesCat(D, cat)}`);
        const ld = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: `Bicicletas ${sx.nombre} en Perú`, description: desc, url, inLanguage: 'es-PE',
            isPartOf: { '@type': 'WebSite', name: 'Kuranko Bikes', url: `https://${req.hostname}/` },
            mainEntity: { '@type': 'ItemList', numberOfItems: ms.length, itemListElement: ms.slice(0, 30).map((m, i) => ({ '@type': 'ListItem', position: i + 1, url: `https://${req.hostname}/bici/${encodeURIComponent(m.id)}`, name: `${m.marca} ${m.modelo}` })) } },
          { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Bicicletas en Perú', item: `https://${req.hostname}/` }, { '@type': 'ListItem', position: 2, name: `Bicicletas ${sx.nombre}`, item: url }] }];
        h = h.replace(SIN_META_PORTADA, '').replace(/<title>[^<]*<\/title>/, `<title>${escH(titulo)}</title><meta name="description" content="${escH(desc.slice(0, 300))}"><link rel="canonical" href="${escH(url)}">` +
          `<meta property="og:title" content="${escH(titulo)}"><meta property="og:description" content="${escH(desc.slice(0, 300))}"><meta property="og:url" content="${escH(url)}">` +
          `${(ms.find(m => m.img) || {}).img ? `<meta property="og:image" content="${escH(ms.find(m => m.img).img)}">` : ''}` +
          ld.map(x => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`).join(''));
      } else res.status(404);
      res.set('Cache-Control', 'no-cache').type('html').send(h);
    } catch (e) { res.status(500).send('No se pudo cargar'); }
  });

  // ── Preventa: bicis que Kuranko pidió para stock (vienen en camino). Se cargan a mano o leyendo la factura/proforma de la marca con IA ──
  app.post('/api/bikes/admin/preventa', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try {
      await prepararTablas();
      if (b.pct !== undefined) await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('preventa', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`,
        [JSON.stringify({ pct: Math.min(30, Math.max(0, num(b.pct))) }), usuarioDe(req)]);
      let n = 0;
      for (const f of (Array.isArray(b.filas) ? b.filas : []).slice(0, 500)) {
        const id = num(f.id), u = Math.max(0, Math.min(999, Math.round(num(f.n)))), fe = /^\d{4}-\d{2}-\d{2}$/.test(f.fecha || '') ? f.fecha : null;
        if (!id) continue;
        if (f.sumar) await portalPool.query('UPDATE bk_skus SET preventa=preventa+?, preventa_fecha=COALESCE(?, preventa_fecha), actualizado=NOW() WHERE id=?', [u, fe, id]);
        else await portalPool.query('UPDATE bk_skus SET preventa=?, preventa_fecha=?, actualizado=NOW() WHERE id=?', [u, u ? fe : null, id]);
        n++;
      }
      limpiarCache(); res.json({ ok: true, actualizadas: n });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/preventa/leer', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}, m = String(b.archivo || '').match(/^data:(application\/pdf|image\/(?:png|jpe?g|webp));base64,(.+)$/);
    if (!m) return res.status(400).json({ error: 'Sube la factura en PDF o como foto (JPG o PNG)' });
    if (m[2].length > 14e6) return res.status(400).json({ error: 'El archivo pesa mucho (máx. 10 MB)' });
    if (!process.env.GEMINI_API_KEY) return res.status(400).json({ error: 'Falta GEMINI_API_KEY para leer la factura' });
    try {
      const marca = String(b.marca || '').trim();
      const prompt = `Eres asistente de importación de bicicletas. Lee esta factura, proforma o confirmación de pedido de una marca de bicicletas${marca ? ' (' + marca + ')' : ''}.
Devuelve SOLO JSON: {"marca":"", "fecha_llegada":"YYYY-MM-DD o vacío (solo si el documento dice fecha de entrega/llegada)", "lineas":[{"ref":"código o item no. del producto","descripcion":"texto de la línea","modelo":"nombre del modelo","talla":"S/M/L/XL…","color":"","cantidad":1}]}
Incluye solo bicicletas y cuadros (no repuestos sueltos, flete, seguro ni impuestos). Si una línea trae varias tallas, sepárala en una línea por talla. No inventes datos que no estén.`;
      const txt = await llamarGemini(prompt, 0.1, 90000, { mime: m[1], data: m[2] });
      if (!txt) return res.status(502).json({ error: ultimoErrorIA || 'La IA no respondió' });
      let j; try { j = JSON.parse(txt.replace(/^```json|```$/g, '')); } catch (e) { return res.status(502).json({ error: 'La IA devolvió algo que no se pudo leer. Intenta de nuevo.' }); }
      const mk = marca || j.marca || '';
      const skus = (await leerSkus(true)).filter(s => !mk || norm(s.marca) === norm(mk) || norm(mk).includes(norm(s.marca)));
      const al = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const tok = t => new Set(String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(x => x.length > 1));
      const lineas = (Array.isArray(j.lineas) ? j.lineas : []).slice(0, 300).map(l => {
        const ref = al(l.ref), talla = String(l.talla || '').trim().toUpperCase(), color = norm(l.color || '');
        let mejor = null, pts = 0;
        for (const s of skus) {
          let p = 0; const sr = al(s.sku);
          if (ref && sr && (sr === ref)) p += 100; else if (ref && sr && ref.length >= 5 && (sr.startsWith(ref) || ref.startsWith(sr) || sr.includes(ref))) p += 60;
          const tm = tok(s.modelo), tl = tok((l.modelo || '') + ' ' + (l.descripcion || '')); let c = 0; tm.forEach(x => { if (tl.has(x)) c++; }); if (tm.size) p += 30 * c / tm.size;
          if (talla && String(s.talla).toUpperCase() === talla) p += 20; else if (talla) p -= 15;
          if (color && norm(s.color) && (color.includes(norm(s.color)) || norm(s.color).includes(color))) p += 15;
          if (p > pts) { pts = p; mejor = s; }
        }
        return { ref: String(l.ref || '').slice(0, 60), descripcion: String(l.descripcion || '').slice(0, 160), modelo: String(l.modelo || '').slice(0, 80), talla, color: String(l.color || '').slice(0, 60),
          cantidad: Math.max(1, Math.round(num(l.cantidad) || 1)), sku_id: pts >= 45 ? mejor.id : null, seguro: pts >= 90 };
      });
      res.json({ marca: mk, fecha_llegada: /^\d{4}-\d{2}-\d{2}$/.test(j.fecha_llegada || '') ? j.fecha_llegada : '', lineas });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Página por marca: bikes.kuranko.pe/marca/kavenz abre la tienda con esa marca (para mostrársela a la marca, anuncios y Google) ──
  app.get('/marca/:slug', async (req, res) => {
    try {
      if (!htmlTienda) htmlTienda = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'bikes.html'), 'utf8');
      const D = await catalogoPublicoEs(), slug = String(req.params.slug || '').toLowerCase().slice(0, 60);
      const marca = (D.marcas || []).find(x => slugCat(x) === slug);
      let h = htmlTienda;
      if (marca) {
        const ms = D.modelos.filter(m => m.marca === marca && m.tag !== 'proximamente'), img = (ms.find(m => m.img) || {}).img;
        const of = (D.distribuidor || []).includes(marca);
        const titulo = `${marca} en Perú · ${of ? 'distribuidor oficial' : 'bicicletas a pedido'} · Kuranko`, url = `https://${req.hostname}/marca/${slug}`;
        const desc = `${of ? `Kuranko, distribuidor oficial de ${marca} en Perú. ` : ''}${ms.length} ${ms.length === 1 ? 'modelo' : 'modelos'} de ${marca} con precio final en Perú: envío, aduana, IGV y armado incluidos. Garantía oficial y soporte en Lima.`;
        h = h.replace(/<div class="hero-txt">[\s\S]*?<\/div>/, `<div class="hero-txt" data-marca="${escH(marca)}"><h1>${escH(marca)} <em>en Perú</em></h1><p>${escH(desc)}</p></div>`);
        h = seoBloque(h, `<h2>${escH(marca)} en Perú${of ? ' · distribuidor oficial' : ' · bicicletas a pedido'}</h2><p>${escH(desc)}</p>${listaSeo(D, ms)}`);
        const csM = [...new Set(ms.flatMap(m => m.cats || [m.cat]).filter(Boolean))];
        h = textoSeo(h, `<h2>Bicicletas ${escH(marca)} en Perú</h2><p>${escH(desc)}</p>${csM.length ? `<p class="seo-cats">${escH(marca)} por tipo: ${csM.map(c => `<a href="/categoria/${escH(slugCat(c))}">Bicicletas ${escH(catSeo(c).nombre)}</a>`).join(' · ')}</p>` : ''}`);
        h = h.replace(SIN_META_PORTADA, '').replace(/<title>[^<]*<\/title>/, `<title>${escH(titulo)}</title><meta name="description" content="${escH(desc)}"><link rel="canonical" href="${escH(url)}">` +
          `<meta property="og:title" content="${escH(titulo)}"><meta property="og:description" content="${escH(desc)}"><meta property="og:url" content="${escH(url)}">${img ? `<meta property="og:image" content="${escH(img)}">` : ''}`);
      } else res.status(404);
      res.set('Cache-Control', 'no-cache').type('html').send(h);
    } catch (e) { res.status(500).send('No se pudo cargar'); }
  });

  // ── robots.txt y sitemap.xml: la tienda se indexa; el portal y el panel, no ──
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=86400');
    if (!/^bikes\./i.test(req.hostname || '')) return res.send('User-agent: *\nDisallow: /\n');
    // Google dibuja la tienda con JavaScript: si no puede leer /api/bikes/catalogo ve la página vacía
    res.send(`User-agent: *\nAllow: /\nAllow: /api/bikes/catalogo\nAllow: /api/bikes/cabecera\nAllow: /api/bikes/img\nAllow: /api/bikes/foto/\nAllow: /api/bikes/silueta/\nDisallow: /api/\nDisallow: /bikes/proforma/\nDisallow: /admin\nDisallow: /bikes-admin.html\nDisallow: /en\n\nSitemap: https://${req.hostname}/sitemap.xml\n`);
  });
  app.get('/sitemap.xml', async (req, res) => {
    if (!/^bikes\./i.test(req.hostname || '')) return res.status(404).end();
    try {
      const D = await catalogoPublico(), base = `https://${req.hostname}`;
      const urls = [`<url><loc>${base}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
        ...(D.marcas || []).map(b => `<url><loc>${base}/marca/${slugCat(b)}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`),
        ...[...new Set(D.modelos.flatMap(m => m.cats || [m.cat]).filter(Boolean))].map(c => `<url><loc>${base}/categoria/${slugCat(c)}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`),
        ...D.modelos.filter(m => m.tag !== 'proximamente').map(m => `<url><loc>${base}/bici/${escH(encodeURIComponent(m.id))}</loc><changefreq>weekly</changefreq>${(m.gal || (m.img ? [m.img] : [])).slice(0, 5).map(u => `<image:image><image:loc>${escH(u)}</image:loc></image:image>`).join('')}</url>`)];
      res.type('application/xml').set('Cache-Control', 'public, max-age=3600')
        .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls.join('\n')}\n</urlset>\n`);
    } catch (e) { res.status(500).end(); }
  });

  // ── Proforma imprimible / PDF de una reserva (código + DNI/RUC) ──
  app.get('/bikes/proforma/:codigo', async (req, res) => {
    try {
      const codigo = String(req.params.codigo || '').toUpperCase().slice(0, 20), doc = String(req.query.doc || '').replace(/\D/g, '');
      if (demasiados('pf:' + ipDe(req), 60)) return res.status(429).send('Demasiadas consultas. Intenta en una hora.');
      await prepararTablas();
      const [[r]] = await portalPool.query(`SELECT codigo, UNIX_TIMESTAMP(creado) creado, UNIX_TIMESTAMP(valido_hasta) valido, marca, modelo, montaje, talla, color, envio, extras,
          precio_bici, extras_total, total, adelanto, tc_usd, DATE_FORMAT(fecha_min,'%Y-%m-%d') fmin, DATE_FORMAT(fecha_max,'%Y-%m-%d') fmax, nombre, doc, tel, email, ciudad, estado
        FROM bk_reservas WHERE codigo=? AND doc=?`, [codigo, doc]);
      if (!r) return res.status(404).send('No encontramos una reserva con ese código y documento.');
      const R = await leerReglas(), pg = await leerPagina(), info = await leerMarcas(), mods = await leerModelos();
      const tc = num(r.tc_usd) || 1, usdM = R.moneda_principal !== 'PEN';
      const $ = v => usdM ? `US$ ${Math.round(num(v) / tc).toLocaleString('en-US')}` : soles(v);
      const $2 = v => usdM ? `<span class="s">${soles(v)}</span>` : '';
      const fc = iso => iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
      const ENV = { courier: 'Courier', preventa: 'Preventa (unidad en camino)', lima: 'Unidad en stock', aereo: 'Aéreo', maritimo: 'Marítimo', unidad: 'Marítimo individual', grupo: 'Marítimo en grupo' };
      let extras = []; try { extras = JSON.parse(r.extras || '[]'); } catch (e) {}
      const gar = (info[r.marca] || {}).garantia || ((mods[r.marca + '|' + r.modelo] || {}).datos || {}).garantia || 'Garantía oficial del fabricante, gestionada por Kuranko en Lima.';
      const fila = (a, b, c = '') => `<tr><td>${a}</td><td class="n">${b}${c}</td></tr>`;
      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Proforma ${escH(r.codigo)} · Kuranko</title><style>
*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#141414;background:#eee;margin:0;padding:24px 12px}
.hoja{max-width:800px;margin:auto;background:#fff;padding:36px 40px;border-radius:6px}
.top{display:flex;justify-content:space-between;gap:16px;border-bottom:3px solid #FBB911;padding-bottom:14px;flex-wrap:wrap}
.marca{font-size:26px;font-weight:900;letter-spacing:.04em}.chico{font-size:12px;color:#555;line-height:1.5}
h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.06em;color:#555;margin:22px 0 8px}
table{width:100%;border-collapse:collapse;font-size:14px}td{padding:7px 4px;border-bottom:1px solid #e5e5e5;vertical-align:top}.n{text-align:right;white-space:nowrap}
.tot td{font-weight:900;font-size:17px;border-top:2px solid #141414}.s{display:block;font-size:12px;color:#666;font-weight:400}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;font-size:14px}.grid b{display:block;font-size:11px;color:#666;text-transform:uppercase;letter-spacing:.05em}
ul{margin:0;padding-left:18px;font-size:13px;line-height:1.55;color:#333}.bar{max-width:800px;margin:0 auto 12px;display:flex;gap:8px;justify-content:flex-end}
button{background:#FBB911;border:0;padding:10px 16px;font-weight:700;border-radius:6px;cursor:pointer;font-size:14px}
@media print{body{background:#fff;padding:0}.hoja{padding:0}.bar{display:none}}@media(max-width:600px){.hoja{padding:22px 18px}.grid{grid-template-columns:1fr}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Descargar PDF / Imprimir</button></div>
<div class="hoja">
<div class="top"><div><div class="marca">KURANKO</div><div class="chico">${escH(pg.empresa || 'Kuranko')}${pg.ruc ? ' · RUC ' + escH(pg.ruc) : ''}<br>${escH(pg.direccion || 'Jr José Gálvez 476 Of 204, Magdalena del Mar, Lima')}<br>+${escH(process.env.BIKES_WHATSAPP || '51963358335')} · info@kuranko.pe</div></div>
<div style="text-align:right"><h1>Proforma ${escH(r.codigo)}</h1><div class="chico">Emitida: ${escH(horaLima(r.creado).slice(0, 10))}<br>Precio válido hasta: ${escH(horaLima(r.valido))}<br>Estado: ${escH(r.estado)}</div></div></div>
<h2>Cliente</h2><div class="grid"><div><b>Nombre</b>${escH(r.nombre)}</div><div><b>DNI / RUC</b>${escH(r.doc)}</div><div><b>WhatsApp</b>${escH(r.tel)}</div><div><b>Entrega</b>${escH(r.ciudad || 'Lima')}</div></div>
<h2>Bicicleta</h2><div class="grid"><div><b>Modelo</b>${escH(r.marca)} ${escH(r.modelo)}${r.montaje && r.montaje !== 'Base' ? ' ' + escH(r.montaje) : ''}</div><div><b>Talla / color</b>${escH(r.talla)} · ${escH(r.color)}</div>
<div><b>Envío</b>${escH(ENV[r.envio] || r.envio)}</div><div><b>Entrega estimada en Lima</b>${escH(fc(r.fmin))} – ${escH(fc(r.fmax))}</div></div>
<h2>Precio</h2><table>
${fila(`${escH(r.marca)} ${escH(r.modelo)} · incluye flete, seguro, desaduanaje, IGV y armado`, $(r.precio_bici), $2(r.precio_bici))}
${extras.map(e => fila(escH(e.nombre), e.precio ? $(e.precio) : 'incluido', e.precio ? $2(e.precio) : '')).join('')}
<tr class="tot"><td>Precio final</td><td class="n">${$(r.total)}${$2(r.total)}</td></tr>
${num(r.adelanto) ? fila(`Adelanto (${num(R.adelanto)}%) para separar la unidad, al confirmar con la marca`, $(r.adelanto), $2(r.adelanto)) + fila(`Saldo al recibir la bicicleta${usdM ? ' (fijo en dólares)' : ''}`, $(num(r.total) - num(r.adelanto)), $2(num(r.total) - num(r.adelanto))) : fila('Unidad en stock: pagas el 100% al recibir la bicicleta', $(r.total), $2(r.total))}
</table>${usdM ? `<p class="chico">Tipo de cambio referencial: S/ ${tc.toFixed(3)} por dólar. Puedes pagar en dólares o en soles al tipo de cambio del día del pago.</p>` : ''}
<h2>Formas de pago</h2><ul><li>Link de pago con tarjeta de crédito o débito${R.cuotas_bancos ? `; cuotas sin intereses con ${escH(R.cuotas_bancos)}` : ''}${num(R.powerpay_pct) > 0 ? '; otras tarjetas en cuotas con Powerpay' : ''}.</li><li>Yape, transferencia bancaria o pago en nuestra tienda.</li>${pg.cuentas ? `<li>${escH(pg.cuentas)}</li>` : ''}</ul>
<h2>Garantía y soporte</h2><ul><li>${escH(gar)}</li><li>Bicicleta nueva, con comprobante de pago. Armado, ajuste de suspensión y fitting básico en nuestro taller de Magdalena.</li></ul>
<h2>Condiciones</h2><ul>${num(r.adelanto) ? `<li>Esta proforma no obliga al pago: la unidad se separa recién con el adelanto, después de que la marca confirme la disponibilidad.</li>
<li>Si la marca no puede entregar la unidad, devolvemos el 100% del adelanto.</li>` : '<li>Esta proforma no obliga al pago. La unidad está en stock y se paga completa al recibirla.</li>'}<li>Las fechas son estimadas y dependen de la marca, el transporte y la aduana. Te avisamos cualquier cambio.</li>
<li>El precio se mantiene hasta la fecha indicada arriba; luego puede actualizarse.</li></ul>
</div></body></html>`;
      res.set('Cache-Control', 'no-store').type('html').send(html);
    } catch (e) { console.error('[bikes] proforma', e.message); res.status(500).send('No se pudo generar la proforma.'); }
  });

  // Evento de métricas (lo manda la página con sendBeacon). Sin datos personales.
  const TIPOS_EV = ['visita', 'modelo', 'config', 'carrito', 'reserva', 'whatsapp', 'filtro', 'testdrive'];
  app.post('/api/bikes/evento', express_text_o_json, async (req, res) => {
    res.status(204).end();
    try {
      let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { return; } }
      const lista = (Array.isArray(b && b.ev) ? b.ev : [b]).slice(0, 20);
      if (demasiados('ev:' + ipDe(req), 600)) return;
      await prepararTablas();
      const filas = lista.filter(e => e && TIPOS_EV.includes(e.tipo) && /^[\w-]{6,24}$/.test(String(e.sesion || ''))).map(e => [
        String(e.sesion), e.tipo, e.marca ? String(e.marca).slice(0, 60) : null, e.modelo ? String(e.modelo).slice(0, 120) : null,
        num(e.sku_id) || null, num(e.valor) || null, e.ref ? String(e.ref).replace(/[^\w.\-]/g, '').slice(0, 60) : null,
        e.origen ? String(e.origen).slice(0, 120) : null, e.movil ? 1 : 0]);
      if (filas.length) await portalPool.query('INSERT INTO bk_eventos (sesion, tipo, marca, modelo, sku_id, valor, ref, origen, movil) VALUES ?', [filas]);
    } catch (e) { console.warn('[bikes] evento', e.message); }
  });

  // ── ADMIN ───────────────────────────────────────────────────────────────────
  // ── Stock de Kuranko desde el ERP (solo lectura): detecta las bicis que hay en tienda y las empareja con el catálogo ──
  let erpPool = null;
  const erp = () => erpPool || (process.env.PROD_URL ? (erpPool = require('mysql2/promise').createPool(process.env.PROD_URL + (process.env.PROD_URL.includes('?') ? '&' : '?') + 'connectionLimit=2')) : null);
  const NO_VENDIBLES = new Set((process.env.COTIZADOR_OTROS || process.env.COTIZADOR_NO_VENDIBLES || 'CUARENTENA,EN EXHIBICION,EMBAJADOR').split(',').map(x => norm(x)));
  // «Mondraker - bicicleta - Arid S 2026, 700c, Bronze, M/L» → { marca, modelo, color, talla }
  const tallaNorm = x => { const t = aTalla(x).replace(/\s+/g, ''); const u = { ML: 'M/L', SM: 'S/M', LXL: 'L/XL' }[t] || t; return RE_TALLA.test(u) ? u : ''; };
  function leerNombreERP(nombre) {
    const m = String(nombre).match(/^(.+?)\s*-?\s*(?:bicicletas?|e-?bikes?|bicicleta el[eé]ctrica)\s*-?\s*(.+)$/i);
    if (!m) return null;
    const partes = m[2].split(',').map(x => x.trim()).filter(Boolean);
    const modelo = (partes.shift() || '').replace(/\b(19|20)\d{2}\b/g, '').trim();
    let talla = '', color = '';
    if (partes.length && tallaNorm(partes[partes.length - 1])) talla = tallaNorm(partes.pop());
    const resto = partes.filter(x => !/^(\d{2}(?:[.,]5)?|700c|29|27[.,]5|mullet|mx)$/i.test(x));
    color = resto.join(' ');
    return { marca: m[1].trim(), modelo, talla, color };
  }
  async function sincronizarStockERP() {
    const db = erp(); if (!db) return { error: 'Sin conexión al ERP (PROD_URL)' };
    await prepararTablas();
    // Solo productos de la subcategoría «Bicicletas» (o «Bicicletas …», ej. eléctricas) del ERP; así no entran accesorios como «Fidlock … para bicicleta»
    const SEL0 = `SELECT pv.id AS vid, pv.sku, pv.name AS variacion, p.name AS producto, l.name AS loc, l.type AS tipo, ls.quantity AS q, IFNULL(ls.reserved_quantity, 0) AS r__CIU__
      FROM location_stocks ls JOIN locations l ON l.id = ls.location_id
      JOIN product_variations pv ON pv.id = ls.product_variation_id LEFT JOIN products p ON p.id = pv.product_id
      WHERE ls.quantity > 0 AND pv.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)`;
    const SEL_ = () => SEL0.replace('__CIU__', colCiudad ? `, l.\`${colCiudad}\` AS ciu` : '');
    // Ciudad de cada ubicación: columna de ciudad del ERP si existe; si no, se reconoce en el nombre (ej. «Puntobike Cusco» → Cusco); por defecto Lima
    let colCiudad = null;
    try { const [cols] = await db.query('SHOW COLUMNS FROM locations'); const n = cols.map(c => String(c.Field || '')); colCiudad = ['city', 'ciudad', 'province', 'provincia', 'department', 'departamento', 'region'].map(x => n.find(y => y.toLowerCase() === x)).find(Boolean) || null; } catch (e) {}
    const CIUDADES = ['Lima', 'Cusco', 'Arequipa', 'Trujillo', 'Piura', 'Chiclayo', 'Huaraz', 'Cajamarca', 'Ica', 'Tacna', 'Puno', 'Juliaca', 'Huancayo', 'Ayacucho', 'Iquitos', 'Tarapoto', 'Pucallpa', 'Chachapoyas', 'Moquegua', 'Tumbes', 'Abancay', 'Huánuco', 'Chimbote', 'Oxapampa', 'Urubamba', 'Callao'];
    const ciudadDe = (nombre, col) => { const c = String(col || '').trim(); if (c) return c.charAt(0).toUpperCase() + c.slice(1).toLowerCase(); const n = sinTildes(nombre); return CIUDADES.find(x => new RegExp('\\b' + sinTildes(x) + '\\b').test(n)) || 'Lima'; };
    let filas;
    try {
      [filas] = await db.query(SEL_() + ` AND EXISTS (SELECT 1 FROM product_product_category ppc JOIN product_categories c ON c.id = ppc.product_category_id LEFT JOIN product_categories pa ON pa.id = c.parent_id
        WHERE ppc.product_id = p.id AND (c.name LIKE 'bicicleta%' OR c.name LIKE 'e-bike%' OR c.name LIKE 'ebike%' OR pa.name LIKE 'bicicleta%'))`);
    } catch (e) { // ERP sin tabla de categorías: por nombre
      [filas] = await db.query(SEL_() + ` AND (p.name LIKE '%bicicleta%' OR pv.name LIKE '%bicicleta%' OR p.name LIKE '%e-bike%' OR p.name LIKE '%ebike%')`);
    }
    const porVid = new Map();
    for (const f of filas) {
      if (NO_VENDIBLES.has(norm(f.loc))) continue; // las consignadas sí cuentan (se indica la ciudad)
      const nombre = f.variacion && String(f.variacion).toLowerCase().startsWith(String(f.producto || '').toLowerCase()) ? f.variacion : [f.producto, f.variacion].filter(Boolean).join(', ');
      const x = porVid.get(f.vid) || { vid: f.vid, sku: f.sku, nombre, qty: 0, locs: [], ciudades: [] };
      const q = Math.max(0, num(f.q) - num(f.r)); if (q <= 0) continue;
      const ciu = ciudadDe(f.loc, f.ciu), et = f.loc + (f.tipo === 'consignment' ? ' (consignación)' : '');
      x.qty += q; if (!x.locs.includes(et)) x.locs.push(et); if (!x.ciudades.includes(ciu)) x.ciudades.push(ciu); porVid.set(f.vid, x);
    }
    const [skus] = await portalPool.query('SELECT id, marca, modelo, talla, color, sku FROM bk_skus WHERE activo=1');
    // Correcciones a mano: { id de variación del ERP: id del SKU del catálogo, o 0 = «no está en el catálogo» }
    const [[cm]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='erp_map'`); let mapa = {}; try { mapa = JSON.parse(cm ? cm.valor : '{}') || {}; } catch (e) {}
    const stock = new Map(), ciuSku = new Map(), emparejadas = [], sin = [], todas = [];
    for (const x of porVid.values()) {
      if (x.qty <= 0) continue;
      const n = leerNombreERP(x.nombre);
      const fila = { vid: x.vid, erp: x.nombre, marca: n ? n.marca : '', modelo: n ? n.modelo : '', talla: n ? n.talla : '', color: n ? n.color : '', qty: x.qty, locs: x.locs.join(', '), ciudad: x.ciudades.join(', '), sku_id: null, modo: '' };
      const sumar = id => { stock.set(id, (stock.get(id) || 0) + x.qty); const c = ciuSku.get(id) || new Set(); x.ciudades.forEach(z => c.add(z)); ciuSku.set(id, c); };
      todas.push(fila);
      if (mapa[x.vid] !== undefined) {
        const s = skus.find(k => k.id === num(mapa[x.vid]));
        fila.modo = 'manual';
        if (s) { fila.sku_id = s.id; fila.bici = `${s.marca} ${s.modelo} · ${s.talla} · ${s.color}`; sumar(s.id); emparejadas.push({ erp: x.nombre, qty: x.qty, sku_id: s.id, bici: fila.bici, manual: true }); }
        else sin.push({ erp: x.nombre, qty: x.qty, locs: fila.locs });
        continue;
      }
      // 1) Por SKU de la marca si coincide; 2) por marca + modelo + talla (+ color)
      let cand = skus.filter(s => s.sku && x.sku && norm(s.sku) === norm(x.sku));
      if (!cand.length && n) {
        // El modelo del ERP se empareja con los modelos del catálogo de esa marca con la misma regla que las fichas (ALU/CARBON, MX, etc.)
        const deMarca = skus.filter(s => norm(s.marca) === norm(n.marca));
        const mods = [...new Set(deMarca.map(s => s.modelo))];
        const exacto = mods.find(mo => tokensDe(mo).join(' ') === tokensDe(n.modelo).join(' '));
        const modelo = exacto || emparejarModelos([n.modelo], mods.map(mo => ({ slug: slug(mo), url: mo })))[n.modelo];
        cand = modelo ? deMarca.filter(s => s.modelo === modelo && (!n.talla || tallaNorm(s.talla) === n.talla)) : [];
        if (cand.length > 1 && n.color) { const tc = new Set(sinTildes(n.color).split(/[^a-z0-9]+/).filter(t => t.length > 2)); const c2 = cand.filter(s => sinTildes(s.color).split(/[^a-z0-9]+/).some(t => tc.has(t))); if (c2.length) cand = c2; }
      }
      if (cand.length) { const s = cand[0]; sumar(s.id); fila.sku_id = s.id; fila.bici = `${s.marca} ${s.modelo} · ${s.talla} · ${s.color}`; fila.modo = cand.length > 1 ? 'dudoso' : 'auto';
        emparejadas.push({ erp: x.nombre, qty: x.qty, sku_id: s.id, bici: fila.bici, dudoso: cand.length > 1 }); }
      else sin.push({ erp: x.nombre, qty: x.qty, locs: x.locs.join(', ') });
    }
    todas.sort((a, b) => (a.marca + a.modelo + a.erp).localeCompare(b.marca + b.modelo + b.erp));
    await portalPool.query('UPDATE bk_skus SET stock_kuranko=0, stock_ciudad=NULL WHERE stock_kuranko<>0 OR stock_ciudad IS NOT NULL');
    for (const [id, q] of stock) await portalPool.query('UPDATE bk_skus SET stock_kuranko=?, stock_ciudad=? WHERE id=?', [q, [...(ciuSku.get(id) || [])].join(', ').slice(0, 120) || null, id]);
    const estado = { t: Date.now(), en_tienda: [...stock.values()].reduce((a, b) => a + b, 0), emparejadas, sin_emparejar: sin, todas };
    await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('erp_stock', ?, 'sistema') ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW()`, [JSON.stringify(estado)]);
    limpiarCache();
    return estado;
  }
  if (process.env.PROD_URL) { // cada 15 minutos
    setTimeout(() => sincronizarStockERP().catch(e => console.warn('[bikes] stock ERP', e.message)), 20000);
    setInterval(() => sincronizarStockERP().catch(e => console.warn('[bikes] stock ERP', e.message)), 15 * 60 * 1000);
  }
  app.get('/api/bikes/admin/stock-erp', authAdmin, mBikes, async (req, res) => {
    try { await prepararTablas(); const [[r]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='erp_stock'`); res.json(r ? JSON.parse(r.valor) : { t: 0, emparejadas: [], sin_emparejar: [] }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/stock-erp', authAdmin, mBikes, async (req, res) => {
    try { res.json(await sincronizarStockERP()); } catch (e) { res.status(500).json({ error: 'No se pudo leer el ERP: ' + e.message }); }
  });

  // Corrige a mano el emparejamiento de una bici del ERP (sku_id: id del catálogo, 0 = no está, null = volver a automático)
  app.post('/api/bikes/admin/stock-erp/emparejar', authAdmin, mBikes, async (req, res) => {
    try {
      await prepararTablas(); const b = req.body || {}; const vid = String(num(b.vid)); if (vid === '0') return res.status(400).json({ error: 'Falta la bici del ERP' });
      const [[cm]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='erp_map'`); let mapa = {}; try { mapa = JSON.parse(cm ? cm.valor : '{}') || {}; } catch (e) {}
      if (b.sku_id === null || b.sku_id === '' || b.sku_id === undefined) delete mapa[vid]; else mapa[vid] = num(b.sku_id);
      await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('erp_map', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW()`, [JSON.stringify(mapa), 'admin']);
      res.json(await sincronizarStockERP());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Simulador de precios: muestra paso a paso cómo se llega al precio de una bici (para validar las reglas)
  // Logística por marca: prueba la ficha (sin guardar) con los modelos de la marca. Por ruta: sola / en grupo de N / no se ofrece.
  app.post('/api/bikes/admin/logistica/probar', authAdmin, mBikes, async (req, res) => {
    try {
      const b = req.body || {}, marca = String(b.marca || '').slice(0, 60); const R0 = await leerReglas(); const tc = await tcEfectivo(R0);
      const R = { ...R0, ...(b.operadores ? { operadores: { ...R0.operadores, ...limpiarOperadores(b.operadores) } } : {}), ...(b.logistica ? { logistica: { ...R0.logistica, [marca]: limpiarLogistica({ [marca]: b.logistica })[marca] } } : {}),
        ...(b.tope_grupo != null && b.tope_grupo !== '' ? { tope_grupo: num(b.tope_grupo) } : {}) };
      const L = (R.logistica || {})[marca]; if (!L) throw new Error('Esa marca no tiene ficha de logística');
      const vistos = new Set(), skus = (await leerSkus(true)).filter(s => s.marca === marca && !vistos.has(s.modelo + '|' + s.montaje) && vistos.add(s.modelo + '|' + s.montaje)).slice(0, 60);
      const igv = 1 + num(R.igv) / 100, usd = pen => Math.round(pen / tc.usd);
      const filas = skus.map(s => {
        const rutas = L.rutas.map(r => { const e = r.activo === false ? null : evaluarRuta(s, r, R, tc);
          if (!e) return { id: r.id, estado: r.activo === false ? 'inactiva' : 'no aplica' };
          const c = e.c; return { id: r.id, estado: e.ok ? (e.n > 1 ? 'grupo' : 'sola') : 'no da', n: e.n, puesto: Math.round(c.puesto), logistica: Math.round(c.logist), precio: usd(e.pen), margen: Math.round(e.margen * 1000) / 10, partida: c.partida.cod, f: entregaRuta(s, L, r) }; });
        const ops = opcionesEnvio(s, R, tc, {}).filter(o => !['lima', 'preventa'].includes(o.k));
        return { modelo: s.modelo, montaje: s.montaje, tipo: tipoSku(s), costo: Math.round(s.moneda === 'EUR' ? num(s.costo) * tc.eur / tc.usd : num(s.costo)), rutas, ofrece: ops.map(o => ({ k: o.k, usd: usd(o.p), nb: o.nb || 1, g: !!o.g })) };
      });
      res.json({ marca, tc: tc.usd, margen_minimo: num(L.margen_minimo ?? R.margen_minimo), tope_grupo: num(L.tope_grupo ?? R.tope_grupo), filas, sin_skus: !skus.length });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/simular', authAdmin, mBikes, async (req, res) => {
    try {
      const b = req.body || {}; const R = await leerReglas(); const tc = await tcEfectivo(R);
      let sku;
      if (b.sku_id) { const [[x]] = await portalPool.query(`SELECT ${COLS} FROM bk_skus WHERE id=?`, [num(b.sku_id)]); if (!x) throw new Error('SKU no encontrado'); sku = { ...x, costo: num(x.costo), pvp: num(x.pvp) }; }
      else sku = { marca: String(b.marca || ''), modelo: 'Simulación', categoria: b.ebike ? 'E-MTB' : 'MTB', motor: b.ebike ? 'sí' : '', costo: num(b.costo), pvp: num(b.pvp), moneda: b.moneda === 'EUR' ? 'EUR' : 'USD', estado: 'A pedido' };
      const mods = await leerModelos(); const md = mods[sku.marca + '|' + sku.modelo] || {}; const RM = reglasMarca(R, sku.marca);
      if (!sku.peso) sku._peso_ficha = (md.datos || {}).peso || datosDeSpecs(md.specs || []).peso || '';
      if (esUsado(md)) sku = { ...sku, estado: 'Stock Lima', costo_puesto: 1 }; // pre-owned: en Lima, costo ya puesto
      const igv = 1 + num(R.igv) / 100, usd = pen => Math.round(pen / tc.usd);
      const ops = opcionesEnvio(sku, R, tc, md).map(o => {
        const p = calcularPrecio(sku, o.k, R, tc, o.adicional ? num(R.margen_minimo) : null);
        const seguro = num(sku.costo_puesto) ? 0 : p.costoUSD * num(RM.seguro) / 100, arancel = (p.costoUSD + seguro + p.flete) * p.av / 100;
        // Margen sobre el precio de lista (PVP × factor): (precio cobrado − comisión − costo) / lista. Ganancia en US$ con IGV (precio con IGV − costo con IGV).
        const L = p.pen / igv / tc.usd, desc = Math.min(90, Math.max(0, num(b.descuento))) / 100;
        const margenCon = (precio, pct) => { const sin = precio / igv / tc.usd; return { real: sin > 0 ? Math.round((sin * (1 - pct) - p.puesto) / sin * 1000) / 10 : 0, peor: sin > 0 ? Math.round((sin * (1 - pct) - p.cw) / sin * 1000) / 10 : 0, ganancia: Math.round((sin * (1 - pct) - p.puesto) * igv) }; };
        // Con descuento: el precio de lista baja ese %; por medio de pago se muestra el margen que queda y el precio mínimo para no bajar del margen mínimo
        const minimo = pct => { if (esUsado(md)) return 0; const pm = p.cw / Math.max(0.05, 1 - pct - num(R.margen_minimo) / 100) * igv * tc.usd; return Math.round(pm / tc.usd); }; // pre-owned: sin piso
        const conDesc = desc > 0 ? (() => { const pd = p.pen * (1 - desc), fila = (nombre, pct) => ({ nombre, pct: Math.round(pct * 1000) / 10, usd: usd(pd), pen: Math.round(pd), minimo_usd: minimo(pct), ...margenCon(pd, pct) });
          return { pct: desc * 100, filas: [fila('Contado (Yape / transferencia)', 0), ...(num(R.tarjeta_pct) ? [fila('Tarjeta en 1 pago', num(R.tarjeta_pct) / 100)] : []),
            ...Object.entries(R.cuotas || {}).map(([n, pc]) => fila(n + ' cuotas', num(pc) / 100)), ...(num(R.powerpay_pct) ? [fila('Powerpay', num(R.powerpay_pct) / 100)] : [])] }; })() : null;
        return { envio: o.k, ...(p.operador ? { operador: p.operador, unidades: p.nb, partida: p.partida } : {}), pasos: p.pasos || [['Costo de la bici', p.costoUSD], ['Seguro (' + num(RM.seguro) + '%)', seguro], ['Flete', p.flete], ['Ad valorem (' + p.av + '%, no recuperable)', arancel], [o.k === 'aereo' ? 'Otros gastos' : 'Gastos fijos del envío por bici (pick up, EUR.1, agente, visto bueno, transporte' + (esEbike(sku) ? ', IMO' : '') + ')', p.fijos - p.almacen], ...(p.almacen ? [['Retiro de almacén: ' + p.peso_bruto + ' kg con caja y pallet' + (p.peso_ref ? ' (peso referencial)' : '') + ' × US$ ' + num(RM.mar_almacen_kg ?? 3.85) + '/kg', p.almacen]] : []), ['Armado y ajuste en taller (S/ ' + num(RM.armado_pen ?? 150) + '; en provincia cubre el envío)', p.armado], ['= Costo puesto en Lima (sin IGV)', p.puesto], ['Peor caso (+' + num(RM.variacion_costos ?? 25) + '% logística, +2% TC)', p.cw]].map(([k, v]) => ({ k, v: Math.round(v) })),
          modo: p.modo, precio_regla: usd(p.pen), lista_pen: p.pen, descuento: conDesc, precio_minimo: o.sub ? usd(o.p) : null, contado: { usd: usd(o.p), pen: o.p, ...margenCon(o.p, 0) },
          cuotas: Object.entries(o.cq || {}).map(([n, v]) => ({ n: +n, pct: num((R.cuotas || {})[n]), usd: usd(v), pen: v, ...margenCon(v, num((R.cuotas || {})[n]) / 100) })),
          tarjeta: o.tj ? { pct: num(R.tarjeta_pct), usd: usd(o.tj), pen: o.tj, ...margenCon(o.tj, num(R.tarjeta_pct) / 100) } : null,
          powerpay: o.ppp ? { pct: num(R.powerpay_pct), usd: usd(o.ppp), pen: o.ppp, ...margenCon(o.ppp, num(R.powerpay_pct) / 100) } : null };
      });
      // Validación: el modelo contra costos reales de importaciones de Mondraker (costo sin impuestos deducibles, US$)
      const REALES = [['Arid S · marítimo (IMP-70)', 1250, false, 'maritimo', 1427], ['Chrono Carbon DC · marítimo (IMP-70)', 1085.4, false, 'maritimo', 1243],
        ['F-Podium RR · marítimo (IMP-70)', 4058.56, false, 'maritimo', 4544], ['Crafty Carbon RR e-bike · marítimo (IMP-70)', 4351.6, true, 'maritimo', 4781],
        ['Crafty Carbon XR e-bike · marítimo (IMP-70)', 6594, true, 'maritimo', 7203], ['Arid S · aéreo (IMP-82)', 1250, false, 'aereo', 1870], ['Summum R · aéreo (IMP-73)', 2931, false, 'aereo', 3706]];
      const validacion = REALES.map(([nombre, exw, eb, env, real]) => { const x = calcularPrecio({ marca: 'Mondraker', costo: exw, moneda: 'USD', categoria: eb ? 'E-MTB' : 'MTB', motor: eb ? 'sí' : '', estado: 'A pedido' }, env, R, tc);
        return { nombre, exw, real, modelo: Math.round(x.puesto - x.armado), dif: Math.round((x.puesto - x.armado - real) / real * 1000) / 10 }; });
      res.json({ usado: esUsado(md), armado_pen: num(R.armado_pen ?? 150), validacion, origen: (R.marca_origen || {})[sku.marca] || 'General', tc: tc.usd, igv: num(R.igv), margen_minimo: num(R.margen_minimo), pvp: sku.pvp, factor: (R.factores_pvp || {})[sku.marca] ?? R.factor_pvp_defecto, modo: (R.modos || {})[sku.marca] || 'costo', sku: { marca: sku.marca, modelo: sku.modelo, costo: sku.costo }, ops });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/metricas/reiniciar', authAdmin, mBikes, async (req, res) => {
    try { await prepararTablas(); const [r] = await portalPool.query('DELETE FROM bk_eventos'); res.json({ ok: true, borrados: r.affectedRows }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/bikes/admin/metricas', authAdmin, mBikes, async (req, res) => {
    try {
      await prepararTablas();
      const dias = Math.min(365, Math.max(1, Math.round(num(req.query.dias) || 30)));
      const desde = `DATE_SUB(NOW(), INTERVAL ${dias} DAY)`;
      const [embudo] = await portalPool.query(`SELECT tipo, COUNT(*) eventos, COUNT(DISTINCT sesion) sesiones FROM bk_eventos WHERE creado >= ${desde} GROUP BY tipo`);
      const [modelos] = await portalPool.query(`SELECT marca, modelo,
          SUM(tipo='modelo') clics, COUNT(DISTINCT IF(tipo='modelo', sesion, NULL)) personas,
          COUNT(DISTINCT IF(tipo='carrito', sesion, NULL)) carrito, COUNT(DISTINCT IF(tipo='reserva', sesion, NULL)) reservas,
          COUNT(DISTINCT IF(tipo='whatsapp', sesion, NULL)) whatsapp
        FROM bk_eventos WHERE creado >= ${desde} AND modelo IS NOT NULL GROUP BY marca, modelo ORDER BY clics DESC LIMIT 200`);
      const [diario] = await portalPool.query(`SELECT DATE_FORMAT(CONVERT_TZ(creado,'+00:00','-05:00'),'%Y-%m-%d') dia,
          COUNT(DISTINCT IF(tipo='visita', sesion, NULL)) visitas, COUNT(DISTINCT IF(tipo='modelo', sesion, NULL)) modelo,
          COUNT(DISTINCT IF(tipo='carrito', sesion, NULL)) carrito, COUNT(DISTINCT IF(tipo='reserva', sesion, NULL)) reservas
        FROM bk_eventos WHERE creado >= ${desde} GROUP BY dia ORDER BY dia`);
      const [refs] = await portalPool.query(`SELECT COALESCE(ref,'(directo)') ref, COUNT(DISTINCT IF(tipo='visita', sesion, NULL)) visitas,
          COUNT(DISTINCT IF(tipo='carrito', sesion, NULL)) carrito, COUNT(DISTINCT IF(tipo='reserva', sesion, NULL)) reservas
        FROM bk_eventos WHERE creado >= ${desde} GROUP BY ref ORDER BY visitas DESC LIMIT 50`);
      const [origenes] = await portalPool.query(`SELECT COALESCE(origen,'(directo)') origen, COUNT(DISTINCT sesion) visitas FROM bk_eventos
        WHERE creado >= ${desde} AND tipo='visita' GROUP BY origen ORDER BY visitas DESC LIMIT 20`);
      const [[mov]] = await portalPool.query(`SELECT COUNT(DISTINCT IF(movil=1, sesion, NULL)) movil, COUNT(DISTINCT sesion) total FROM bk_eventos WHERE creado >= ${desde} AND tipo='visita'`);
      res.json({ dias, embudo, modelos, diario, refs, origenes, movil: mov });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/bikes/admin/estado', authAdmin, mBikes, async (req, res) => {
    try {
      const R = await leerReglas(); const tc = await tcEfectivo(R);
      const skus = await leerSkus(false);
      const mods = await leerModelos();
      const conPrecio = skus.map(s => {
        const ops = opcionesEnvio(s, R, tc, mods[s.marca + '|' + s.modelo] || {}).filter(o => o.k !== 'preventa'); // el catálogo del panel muestra el precio normal
        if (!ops.length) return { ...s, precio: 0, puesto: 0, ganancia: 0, margen: 0, envios: [], margen_min: 0, margen_max: 0, sin_envio: 1, pvp_pen: s.pvp > 0 ? ceil10(s.pvp * (s.moneda === 'EUR' ? tc.eur : tc.usd)) : null, pvp_usd: s.pvp > 0 ? Math.round(s.pvp * (s.moneda === 'EUR' ? tc.eur / tc.usd : 1) * 100) / 100 : null }; // v4: ninguna ruta deja el margen
        const p = calcularPrecio(s, ops[0].k, R, tc);
        const ms = ops.flatMap(o => [o.mb, o.ma]);
        const pf = ops[0].p, gan = pf / (1 + num(R.igv) / 100) / tc.usd - p.puesto;
        return { ...s, precio: pf, puesto: Math.round(p.puesto), ganancia: Math.round(gan), margen: ops[0].margen,
          envios: ops.map(o => ({ k: o.k, p: o.p, margen: o.margen, mb: Math.floor(o.mb), ma: Math.ceil(o.ma), ...(o.sub ? { sub: 1 } : {}) })), margen_min: Math.min(...ms), margen_max: Math.max(...ms),
          pvp_pen: s.pvp > 0 ? ceil10(s.pvp * (s.moneda === 'EUR' ? tc.eur : tc.usd)) : null, pvp_usd: s.pvp > 0 ? Math.round(s.pvp * (s.moneda === 'EUR' ? tc.eur / tc.usd : 1) * 100) / 100 : null };
      });
      const [reservas] = await portalPool.query(`SELECT id, codigo, UNIX_TIMESTAMP(creado) creado, sku_id, marca, modelo, montaje, talla, color, envio, extras,
          total, adelanto, tc_usd, DATE_FORMAT(fecha_min,'%Y-%m-%d') fecha_min, DATE_FORMAT(fecha_max,'%Y-%m-%d') fecha_max, nombre, doc, tel, email, ciudad, ref,
          estado, nota_interna, venta_erp, UNIX_TIMESTAMP(consulta_marca) consulta_marca, UNIX_TIMESTAMP(valido_hasta) valido_hasta, UNIX_TIMESTAMP(actualizado) actualizado, actualizado_por
        FROM bk_reservas ORDER BY id DESC LIMIT 500`);
      const [imports] = await portalPool.query(`SELECT id, UNIX_TIMESTAMP(creado) creado, usuario, archivo, marcas, modo, nuevas, actualizadas, desactivadas FROM bk_imports ORDER BY id DESC LIMIT 20`);
      res.json({ reglas: R, partidas: PARTIDAS, preventa_cfg: R._preventa || {}, tc, maestro: !!(req.admin && req.admin.maestro), skus: conPrecio, reservas: reservas.map(r => ({ ...r, total: num(r.total), adelanto: num(r.adelanto),
          creado: horaLima(r.creado), actualizado: horaLima(r.actualizado), valido_hasta: horaLima(r.valido_hasta), vencida: r.estado === 'Nueva' && r.valido_hasta && r.valido_hasta * 1000 < Date.now() })),
        modelos: mods, marcas_info: await leerMarcas(), pagina: await leerPagina(),
        testdrives: (await portalPool.query(`SELECT id, UNIX_TIMESTAMP(creado) creado, marca, modelo, talla, nombre, apellido, email, tel, DATE_FORMAT(fecha,'%Y-%m-%d') fecha, franja, comentario, ref, estado, nota FROM bk_testdrives ORDER BY (estado IN ('Pendiente','Confirmado')) DESC, fecha, id DESC LIMIT 200`).catch(() => [[]]))[0].map(l => ({ ...l, creado: horaLima(l.creado) })),
        llamadas: (await portalPool.query(`SELECT id, UNIX_TIMESTAMP(creado) creado, nombre, tel, DATE_FORMAT(fecha,'%Y-%m-%d') fecha, franja, tema, ref, estado, nota FROM bk_llamadas ORDER BY (estado='Pendiente') DESC, fecha, id DESC LIMIT 200`))[0].map(l => ({ ...l, creado: horaLima(l.creado) })), grupos: await gruposPorMarca(R),
        imports: imports.map(i => ({ ...i, creado: horaLima(i.creado) })), estados_reserva: ESTADOS_RESERVA, categorias: CATEGORIAS, estados_sku: ESTADOS_SKU, marcas_base: MARCAS_BASE });
    } catch (e) { console.error('[bikes] estado', e.message); res.status(500).json({ error: e.message }); }
  });

  app.put('/api/bikes/admin/reglas', authAdmin, mBikes, async (req, res) => {
    if (!(req.admin && req.admin.maestro)) return res.status(403).json({ error: 'Solo el administrador maestro puede cambiar las reglas de precio' });
    try {
      const actual = await leerReglas();
      const b = req.body || {};
      const nuevo = { ...actual };
      for (const k of Object.keys(REGLAS_BASE)) {
        if (b[k] === undefined) continue;
        if (k === 'margenes') { nuevo.margenes = {}; for (const [m, v] of Object.entries(b.margenes || {})) if (isFinite(+v) && +v >= 0 && +v < 90) nuevo.margenes[String(m).slice(0, 60)] = +v; }
        else if (k === 'modos') { nuevo.modos = {}; for (const [m, v] of Object.entries(b.modos || {})) nuevo.modos[String(m).slice(0, 60)] = v === 'pvp' ? 'pvp' : 'costo'; }
        else if (k === 'factores_pvp') { nuevo.factores_pvp = {}; for (const [m, v] of Object.entries(b.factores_pvp || {})) if (+v > 0.5 && +v < 3) nuevo.factores_pvp[String(m).slice(0, 60)] = +v; }
        else if (k === 'extras') nuevo.extras = (Array.isArray(b.extras) ? b.extras : []).slice(0, 12).map((e, i) => ({ id: slug(e.id || e.nombre) || 'x' + i, nombre: String(e.nombre || '').slice(0, 120), precio: Math.max(0, num(e.precio)), incluido: !!e.incluido })).filter(e => e.nombre);
        else if (k === 'tc_modo') nuevo.tc_modo = b.tc_modo === 'manual' ? 'manual' : 'auto';
        else if (k === 'aereo_activo') nuevo.aereo_activo = !!b.aereo_activo;
        else if (k === 'cuotas_bancos') nuevo.cuotas_bancos = String(b.cuotas_bancos || '').slice(0, 120);
        else if (k === 'solo_completos') nuevo.solo_completos = !!b.solo_completos;
        else if (k === 'origenes') { nuevo.origenes = {}; for (const [n, o] of Object.entries(b.origenes || {}).slice(0, 20)) { const nom = String(n).trim().slice(0, 40); if (!nom) continue; nuevo.origenes[nom] = {};
            for (const c of CLAVES_ORIGEN) if (o && o[c] !== '' && o[c] != null && isFinite(+o[c]) && +o[c] >= 0) nuevo.origenes[nom][c] = +o[c]; } }
        else if (k === 'marca_origen') { nuevo.marca_origen = {}; for (const [m, o] of Object.entries(b.marca_origen || {})) if (o) nuevo.marca_origen[String(m).slice(0, 60)] = String(o).slice(0, 40); }
        else if (k === 'aereo_marcas' || k === 'aereo_ebike_marcas') { nuevo[k] = {}; for (const [m, v] of Object.entries(b[k] || {})) if (typeof v === 'boolean') nuevo[k][String(m).slice(0, 60)] = v; }
        else if (k === 'operadores') nuevo.operadores = limpiarOperadores(b.operadores);
        else if (k === 'logistica') nuevo.logistica = limpiarLogistica(b.logistica);
        else if (k === 'moneda_principal') nuevo.moneda_principal = b.moneda_principal === 'PEN' ? 'PEN' : 'USD';
        else if (k === 'cuotas') { nuevo.cuotas = {}; for (const [n, v] of Object.entries(b.cuotas || {})) if (+n >= 2 && +n <= 36 && +v >= 0 && +v < 40) nuevo.cuotas[+n] = +v; }
        else if (isFinite(+b[k]) && +b[k] >= 0) nuevo[k] = +b[k];
      }
      if (nuevo.margen_defecto >= 90 || nuevo.adelanto > 100 || nuevo.mar_min > nuevo.mar_max || nuevo.aereo_min > nuevo.aereo_max || nuevo.aduana_min > nuevo.aduana_max || nuevo.lima_min > nuevo.lima_max)
        return res.status(400).json({ error: 'Revisa los valores: el margen debe ser menor a 90%, el adelanto hasta 100% y cada mínimo no puede superar su máximo.' });
      await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('reglas', ?, ?)
        ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`, [JSON.stringify(nuevo), usuarioDe(req)]);
      limpiarCache();
      res.json({ ok: true, reglas: mezclarReglas(nuevo) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Reconoce columnas: primero por nombre; si faltan las clave, pregunta a la IA.
  app.post('/api/bikes/admin/mapear', authAdmin, mBikes, async (req, res) => {
    // Si llegan las primeras filas del Excel, se elige como encabezado la que más columnas reconoce
    let fila_encabezado = null;
    if (Array.isArray(req.body && req.body.primeras)) {
      let mejor = -1;
      req.body.primeras.slice(0, 25).forEach((f, i) => { const n = Object.keys(reconocerColumnas((f || []).map(c => String(c == null ? '' : c))).map).length; if (n > mejor) { mejor = n; fila_encabezado = i; } });
      req.body.headers = req.body.primeras[fila_encabezado];
      req.body.muestra = req.body.primeras.slice(fila_encabezado + 1).filter(f => (f || []).filter(c => c !== '' && c != null).length > 2).slice(0, 5);
    }
    const headers = (Array.isArray(req.body && req.body.headers) ? req.body.headers : []).slice(0, 80).map(h => String(h == null ? '' : h).slice(0, 80));
    const muestra = (Array.isArray(req.body && req.body.muestra) ? req.body.muestra : []).slice(0, 6).map(r => (Array.isArray(r) ? r : []).slice(0, 80).map(c => String(c == null ? '' : c).slice(0, 60)));
    const r = reconocerColumnas(headers);
    if (r.map.stock != null && r.map.fecha_disponible == null && muestra.length && muestra.filter(f => /[a-z]/i.test(String(f[r.map.stock] || ''))).length > muestra.length / 2) {
      r.map.fecha_disponible = r.map.stock; r.conf.fecha_disponible = 0.8; delete r.map.stock; delete r.conf.stock;
    }
    const faltan = ['modelo', 'costo'].filter(k => r.map[k] == null).concat(r.map.talla == null && !r.tallas_cols.length ? ['talla'] : []);
    let fuente = 'nombres';
    const key = process.env.GEMINI_API_KEY;
    if ((faltan.length || req.body.forzar_ia) && key) {
      try {
        const campos = Object.keys(CAMPOS).join(', ');
        const prompt = `Eres un asistente que lee listas de precios de bicicletas enviadas por marcas o distribuidores.
Columnas (índice: encabezado): ${headers.map((h, i) => `${i}: ${h}`).join(' | ')}
Filas de ejemplo: ${JSON.stringify(muestra)}
Asigna a cada campo el índice de la columna que corresponde, o null si no existe. Campos: ${campos}.
"costo" es el precio que paga la tienda/distribuidor (dealer, net, EK, FOB), NO el precio sugerido al público (que es "pvp").
Si las tallas están como columnas separadas con cantidades (S, M, L…), devuélvelas en "tallas_cols" como [{"i": índice, "talla": "M"}].
Responde solo JSON: {"map": {"campo": índice|null}, "tallas_cols": [], "moneda": "USD"|"EUR"|null, "nota": "breve"}`;
        const txt = await llamarGemini(prompt, 0, 25000);
        if (!txt) throw new Error(ultimoErrorIA || 'sin respuesta');
        const ia = JSON.parse(txt);
        for (const [k, v] of Object.entries(ia.map || {})) {
          if (CAMPOS[k] && Number.isInteger(v) && v >= 0 && v < headers.length && r.map[k] == null) { r.map[k] = v; r.conf[k] = 0.7; }
        }
        if (!r.tallas_cols.length && Array.isArray(ia.tallas_cols)) r.tallas_cols = ia.tallas_cols.filter(t => Number.isInteger(t.i) && t.i < headers.length).map(t => ({ i: t.i, talla: aTalla(t.talla) }));
        if (ia.moneda === 'EUR' || ia.moneda === 'USD') r.moneda = ia.moneda;
        r.nota = String(ia.nota || '').slice(0, 300);
        fuente = 'nombres + IA';
      } catch (e) { console.warn('[bikes] mapear IA', e.message); r.nota = 'La IA no respondió; revisa las columnas a mano.'; }
    } else if (faltan.length && !key) r.nota = 'Falta GEMINI_API_KEY para que la IA ayude; elige las columnas a mano.';
    res.json({ ...r, fuente, campos: Object.keys(CAMPOS), fila_encabezado });
  });

  // Importar filas (ya mapeadas por campo). simular=true solo devuelve la vista previa.
  app.post('/api/bikes/admin/importar', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    const crudas = Array.isArray(b.filas) ? b.filas.slice(0, 5000) : [];
    if (!crudas.length) return res.status(400).json({ error: 'No hay filas para importar' });
    const def = { marca: String(b.marca || '').trim(), moneda: b.moneda === 'EUR' ? 'EUR' : 'USD', stock_defecto: b.stock_defecto != null && b.stock_defecto !== '' ? num(b.stock_defecto) : null };
    const modo = b.modo === 'reemplazar' ? 'reemplazar' : 'actualizar';
    const hoy = hoyLima();
    const norms = crudas.map(r => normalizarFila(r || {}, def, hoy));
    const validas = norms.filter(n => n.valida).map(n => n.fila);
    const conErrores = norms.map((n, i) => ({ i, errores: n.errores, valida: n.valida })).filter(x => x.errores.length);
    // Duplicados dentro del archivo: se suma el stock
    const porClave = new Map();
    for (const f of validas) { const k = claveSku(f); const prev = porClave.get(k); if (prev) prev.stock = (prev.stock < 0 || f.stock < 0) ? -1 : prev.stock + f.stock; else porClave.set(k, { ...f }); }
    const filas = [...porClave.values()];
    const marcas = [...new Set(filas.map(f => f.marca))];
    try {
      const R = await leerReglas(); const tc = await tcEfectivo(R);
      await prepararTablas();
      const [exist] = marcas.length ? await portalPool.query(`SELECT id, marca, modelo, montaje, talla, color, sku, activo, reservado, notas FROM bk_skus WHERE marca IN (?)`, [marcas]) : [[]];
      const mapa = new Map(exist.map(e => [claveSku(e), e]));
      const nuevas = filas.filter(f => !mapa.has(claveSku(f))).length;
      const actualizadas = filas.length - nuevas;
      const vistas = new Set(filas.map(claveSku));
      const desactivar = modo === 'reemplazar' ? exist.filter(e => e.activo && !vistas.has(claveSku(e)) && !String(e.notas || '').startsWith('Creada desde la web')) : []; // las creadas a mano no se apagan
      if (b.simular) {
        return res.json({ simulacion: true, total: crudas.length, validas: filas.length, nuevas, actualizadas, desactivadas: desactivar.length, marcas,
          errores: conErrores.slice(0, 200), marcas_nuevas: marcas.filter(m => !MARCAS_BASE.includes(m)),
          vista: filas.slice(0, 300).map(f => ({ ...f, precio: calcularPrecio(f, 'maritimo', R, tc).pen, entrega: calcularEntrega(f, 'maritimo', R, hoy), nueva: !mapa.has(claveSku(f)) })) });
      }
      const conn = await portalPool.getConnection();
      try {
        await conn.beginTransaction();
        const [ins] = await conn.query(`INSERT INTO bk_imports (usuario, archivo, marcas, modo, nuevas, actualizadas, desactivadas) VALUES (?,?,?,?,?,?,?)`,
          [usuarioDe(req), String(b.archivo || '').slice(0, 200), marcas.join(', ').slice(0, 300), modo, nuevas, actualizadas, desactivar.length]);
        const impId = ins.insertId;
        const campos = ['marca', 'modelo', 'montaje', 'anio', 'categoria', 'aro', 'recorrido', 'material', 'motor', 'talla', 'color', 'color_hex', 'sku', 'costo', 'moneda', 'pvp', 'stock', 'estado', 'fecha_disponible', 'peso', 'url_imagen', 'url_ficha', 'notas'];
        for (const f of filas) {
          const e = mapa.get(claveSku(f));
          if (e) await conn.query(`UPDATE bk_skus SET ${campos.map(c => c + '=?').join(', ')}, activo=1, import_id=?, actualizado=NOW() WHERE id=?`, [...campos.map(c => f[c]), impId, e.id]);
          else await conn.query(`INSERT INTO bk_skus (${campos.join(', ')}, import_id) VALUES (${campos.map(() => '?').join(', ')}, ?)`, [...campos.map(c => f[c]), impId]);
        }
        if (desactivar.length) await conn.query(`UPDATE bk_skus SET activo=0, actualizado=NOW() WHERE id IN (?)`, [desactivar.map(d => d.id)]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
      limpiarCache();
      res.json({ ok: true, nuevas, actualizadas, desactivadas: desactivar.length, marcas, errores: conErrores.length });
    } catch (e) { console.error('[bikes] importar', e.message); res.status(500).json({ error: e.message }); }
  });

  // Editar un SKU (activar/desactivar, stock, estado, fecha)
  app.post('/api/bikes/admin/sku', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(num).filter(x => x > 0).slice(0, 2000);
    if (!ids.length) return res.status(400).json({ error: 'Falta el SKU' });
    const sets = [], vals = [];
    if (b.activo !== undefined) { sets.push('activo=?'); vals.push(b.activo ? 1 : 0); }
    if (b.stock !== undefined && isFinite(+b.stock) && +b.stock >= -1) { sets.push('stock=?'); vals.push(Math.round(+b.stock)); }
    if (b.estado !== undefined && ESTADOS_SKU.includes(b.estado)) { sets.push('estado=?'); vals.push(b.estado); }
    if (b.fecha_disponible !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(b.fecha_disponible)) { sets.push('fecha_disponible=?'); vals.push(b.fecha_disponible); }
    if (b.costo !== undefined && +b.costo > 0) { sets.push('costo=?'); vals.push(+b.costo); }
    if (b.pvp !== undefined) { sets.push('pvp=?'); vals.push(+b.pvp > 0 ? +b.pvp : null); }
    if (b.moneda !== undefined && ['USD', 'EUR'].includes(b.moneda)) { sets.push('moneda=?'); vals.push(b.moneda); }
    if (b.costo_puesto !== undefined) { sets.push('costo_puesto=?'); vals.push(b.costo_puesto ? 1 : 0); }
    if (b.categoria !== undefined && CATEGORIAS.includes(b.categoria)) { sets.push('categoria=?'); vals.push(b.categoria); }
    if (b.url_imagen !== undefined) { sets.push('url_imagen=?'); vals.push(/^https?:\/\//i.test(b.url_imagen) ? String(b.url_imagen).slice(0, 500) : null); }
    if (!sets.length) return res.status(400).json({ error: 'Nada que cambiar' });
    try {
      await prepararTablas();
      await portalPool.query(`UPDATE bk_skus SET ${sets.join(', ')}, actualizado=NOW() WHERE id IN (?)`, [...vals, ids]);
      limpiarCache(); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/bikes/admin/testdrive', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try { await portalPool.query('UPDATE bk_testdrives SET estado=?, nota=? WHERE id=?', [TD_ESTADOS.includes(b.estado) ? b.estado : 'Pendiente', String(b.nota || '').slice(0, 1000), num(b.id)]); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/llamada', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try { await portalPool.query('UPDATE bk_llamadas SET estado=?, nota=? WHERE id=?', [['Pendiente', 'Hecha', 'No contestó', 'Cancelada'].includes(b.estado) ? b.estado : 'Pendiente', String(b.nota || '').slice(0, 1000), num(b.id)]); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Cambiar estado / nota / N° de venta del ERP de una reserva
  app.post('/api/bikes/admin/reserva', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    let conn;
    try {
      await prepararTablas();
      conn = await portalPool.getConnection();
      await conn.beginTransaction();
      const [[r]] = await conn.query('SELECT id, sku_id, estado, envio, marca, modelo FROM bk_reservas WHERE id=? FOR UPDATE', [num(b.id)]);
      if (!r) { await conn.rollback(); return res.status(404).json({ error: 'Reserva no encontrada' }); }
      const sets = ['actualizado=NOW()', 'actualizado_por=?'], vals = [usuarioDe(req)];
      if (b.estado !== undefined) {
        if (!ESTADOS_RESERVA.includes(b.estado)) { await conn.rollback(); return res.status(400).json({ error: 'Estado no válido' }); }
        sets.push('estado=?'); vals.push(b.estado);
        // Libera o vuelve a tomar la unidad reservada
        if (r.envio === 'preventa') { // la unidad era de preventa: se devuelve o se vuelve a tomar de las que vienen en camino
          if (b.estado === 'Cancelada' && r.estado !== 'Cancelada') await conn.query('UPDATE bk_skus SET preventa=preventa+1 WHERE id=?', [r.sku_id]);
          if (b.estado !== 'Cancelada' && r.estado === 'Cancelada') await conn.query('UPDATE bk_skus SET preventa=GREATEST(preventa-1,0) WHERE id=?', [r.sku_id]);
        } else {
        if (b.estado === 'Cancelada' && r.estado !== 'Cancelada') await conn.query('UPDATE bk_skus SET reservado=GREATEST(reservado-1,0) WHERE id=?', [r.sku_id]);
        if (b.estado !== 'Cancelada' && r.estado === 'Cancelada') await conn.query('UPDATE bk_skus SET reservado=reservado+1 WHERE id=?', [r.sku_id]);
        // Al entregar, la unidad deja de contar como stock de la marca
        if (b.estado === 'Entregada' && r.estado !== 'Entregada') await conn.query('UPDATE bk_skus SET reservado=GREATEST(reservado-1,0), stock=IF(stock<0, stock, GREATEST(stock-1,0)) WHERE id=?', [r.sku_id]);
        if (r.estado === 'Entregada' && b.estado !== 'Entregada') await conn.query('UPDATE bk_skus SET reservado=reservado+(?), stock=IF(stock<0, stock, stock+1) WHERE id=?', [b.estado === 'Cancelada' ? 0 : 1, r.sku_id]);
        }
        // Pre-owned: es una bici física; al entregar la última unidad, el SKU sale de la tienda (y vuelve si se deshace la entrega)
        if ((b.estado === 'Entregada') !== (r.estado === 'Entregada')) {
          const [[mu]] = await conn.query("SELECT etiqueta FROM bk_modelos WHERE marca=? AND modelo=?", [r.marca, r.modelo]);
          if (mu && mu.etiqueta === 'usado') await conn.query(b.estado === 'Entregada' ? 'UPDATE bk_skus SET activo=IF(GREATEST(stock, stock_kuranko) <= 0, 0, activo) WHERE id=?' : 'UPDATE bk_skus SET activo=1 WHERE id=?', [r.sku_id]);
        }
      }
      if (b.nota_interna !== undefined) { sets.push('nota_interna=?'); vals.push(String(b.nota_interna).slice(0, 2000)); }
      if (b.venta_erp !== undefined) { sets.push('venta_erp=?'); vals.push(String(b.venta_erp).trim().slice(0, 40) || null); }
      await conn.query(`UPDATE bk_reservas SET ${sets.join(', ')} WHERE id=?`, [...vals, r.id]);
      await conn.commit(); limpiarCache();
      res.json({ ok: true });
    } catch (e) { if (conn) { try { await conn.rollback(); } catch (_) {} } res.status(500).json({ error: e.message }); }
    finally { if (conn) conn.release(); }
  });

  // Datos de cada marca para la tienda: logo (link o imagen subida) y si acepta envío aéreo
  async function leerMarcas() {
    await prepararTablas();
    const [[row]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='marcas'`);
    try { return row ? JSON.parse(row.valor) : {}; } catch (e) { return {}; }
  }
  app.post('/api/bikes/admin/marca', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').trim().slice(0, 60);
    if (!marca) return res.status(400).json({ error: 'Falta la marca' });
    const logo = String(b.logo || '');
    if (logo && !/^https?:\/\//i.test(logo) && !/^data:image\/(png|jpe?g|webp|svg\+xml);base64,/i.test(logo)) return res.status(400).json({ error: 'El logo debe ser un link o una imagen PNG, JPG, WEBP o SVG' });
    if (logo.length > 400000) return res.status(400).json({ error: 'El logo pesa mucho (máx. 300 KB)' });
    try {
      const m = await leerMarcas();
      m[marca] = { ...(m[marca] || {}) };
      if (b.logo !== undefined) m[marca].logo = logo || null;
      if (b.visible !== undefined) m[marca].visible = !!b.visible; // false = la marca no se muestra en la tienda
      if (b.garantia !== undefined) m[marca].garantia = String(b.garantia || '').trim().slice(0, 200) || null;
      const fecha = x => /^\d{4}-\d{2}-\d{2}$/.test(x || '') ? x : null;
      if (b.descuento !== undefined) m[marca].descuento = Math.min(60, Math.max(0, num(b.descuento))) || null; // % de descuento para toda la marca (el del modelo manda)
      if (b.descuento_hasta !== undefined) m[marca].descuento_hasta = fecha(b.descuento_hasta);
      if (b.mar_stock !== undefined) m[marca].mar_stock = Math.min(200, Math.max(0, Math.round(num(b.mar_stock)))) || 0; // bicis propias (pedido de stock) en el próximo envío marítimo
      if (b.mar_fecha !== undefined) m[marca].mar_fecha = fecha(b.mar_fecha);
      if (b.distribuidor !== undefined) m[marca].distribuidor = !!b.distribuidor;
      if (b.link_oficial !== undefined) m[marca].link_oficial = /^https?:\/\//i.test(b.link_oficial || '') ? String(b.link_oficial).trim().slice(0, 300) : null; // Kuranko es distribuidor oficial de la marca en Perú
      if (b.consulta_correos !== undefined) m[marca].consulta_correos = correosDe(b.consulta_correos).join(', ') || null; // a quién se pide disponibilidad
      if (b.consulta_idioma !== undefined) m[marca].consulta_idioma = b.consulta_idioma === 'es' ? 'es' : 'en';
      if (b.consulta_auto !== undefined) m[marca].consulta_auto = !!b.consulta_auto;
      if (b.url_modelos !== undefined) m[marca].url_modelos = /^https?:\/\//i.test(b.url_modelos || '') ? String(b.url_modelos).trim().slice(0, 1200) : null;
      await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('marcas', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`, [JSON.stringify(m), usuarioDe(req)]);
      limpiarCache(); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Traer fotos y descripción desde el link del modelo en la web de la marca
  app.post('/api/bikes/admin/ficha', authAdmin, mBikes, async (req, res) => {
    try { res.json(await leerFicha(String((req.body && req.body.url) || '').trim(), { nombre: String((req.body && req.body.nombre) || '') })); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post('/api/bikes/admin/modelo', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    const marca = String(b.marca || '').slice(0, 60), modelo = String(b.modelo || '').slice(0, 120);
    if (!marca || !modelo) return res.status(400).json({ error: 'Falta el modelo' });
    const imgs = (Array.isArray(b.imagenes) ? b.imagenes : []).filter(u => /^https?:\/\//i.test(u)).slice(0, 40).map(u => String(u).slice(0, 600)); // hasta 40 fotos por modelo
    const ok = v => ['auto', 'si', 'no'].includes(v) ? v : 'auto';
    try {
      await prepararTablas();
      const specs = (Array.isArray(b.specs) ? b.specs : null);
      await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, descripcion, imagenes, url_ficha, aereo, unidad, specs, img_colores, manual) VALUES (?,?,?,?,?,?,?,?,?,1)
        ON DUPLICATE KEY UPDATE descripcion=VALUES(descripcion), imagenes=VALUES(imagenes), url_ficha=VALUES(url_ficha), aereo=VALUES(aereo), unidad=VALUES(unidad),
          specs=IFNULL(VALUES(specs), specs), img_colores=VALUES(img_colores), manual=1, actualizado=NOW()`,
        [marca, modelo, String(b.descripcion || '').slice(0, 4000), JSON.stringify(imgs), /^https?:\/\//i.test(b.url_ficha || '') ? String(b.url_ficha).slice(0, 500) : null, ok(b.aereo), ok(b.unidad),
          specs ? JSON.stringify(specs.slice(0, 25).map(x => ({ k: String(x.k || '').slice(0, 40), v: String(x.v || '').slice(0, 200) })).filter(x => x.k && x.v)) : null,
          JSON.stringify(Object.fromEntries(Object.entries(b.img_colores && typeof b.img_colores === 'object' ? b.img_colores : {}).filter(([u]) => imgs.includes(u)).map(([u, c]) => [u, String(c || '').slice(0, 80)])))]);
      limpiarCache(); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Datos del modelo editables a mano: nombre, tallas, colores, aro, recorrido, material, motor, año y peso (en todas sus variantes)
  app.post('/api/bikes/admin/modelo-datos', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').slice(0, 60), modelo = String(b.modelo || '').slice(0, 120);
    const nuevo = String(b.nuevo_nombre || modelo).trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 120);
    const lista = (x, may) => [...new Set((Array.isArray(x) ? x : String(x || '').split(',')).map(t => String(t).trim()).filter(Boolean).map(t => may ? t.toUpperCase().replace(/\s+/g, '') : t))].slice(0, 15);
    const tallas = lista(b.tallas, true), colores = lista(b.colores, false);
    if (!marca || !modelo || nuevo.length < 2) return res.status(400).json({ error: 'Falta el nombre del modelo' });
    if (!tallas.length || !colores.length) return res.status(400).json({ error: 'Deja al menos una talla y un color' });
    const conn = await portalPool.getConnection();
    try {
      await prepararTablas(); await conn.beginTransaction();
      const [skus] = await conn.query(`SELECT * FROM bk_skus WHERE marca=? AND modelo=?`, [marca, modelo]);
      if (!skus.length) throw new Error('No encontré ese modelo');
      if (nuevo !== modelo) {
        const [[x]] = await conn.query('SELECT COUNT(*) n FROM bk_skus WHERE marca=? AND modelo=?', [marca, nuevo]);
        if (x.n) throw new Error(`Ya existe otro modelo llamado ${nuevo} en ${marca}`);
      }
      const act = skus.filter(k => k.activo), base = act[0] || skus[0];
      const tAct = [...new Set(act.map(k => k.talla))], cAct = [...new Set(act.map(k => k.color))], montajes = [...new Set((act.length ? act : skus).map(k => k.montaje))];
      // Tallas o colores nuevos: se crean copiando los datos de una variante existente (costo, PVP, estado…); los quitados se ocultan (no se borran)
      const crear = [];
      for (const mo of montajes) for (const t of tallas) for (const c of colores) {
        if (tAct.includes(t) && cAct.includes(c)) continue; // combinación ya existente (o que nunca existió en el Excel): no se toca
        const e = skus.find(k => k.montaje === mo && k.talla === t && k.color === c);
        if (e) await conn.query('UPDATE bk_skus SET activo=1, actualizado=NOW() WHERE id=?', [e.id]); else crear.push([mo, t, c]);
      }
      const COPIA = ['anio', 'categoria', 'aro', 'recorrido', 'material', 'motor', 'costo', 'moneda', 'pvp', 'estado', 'fecha_disponible', 'peso', 'url_ficha', 'costo_puesto'];
      for (const [mo, t, c] of crear) await conn.query(`INSERT INTO bk_skus (marca, modelo, montaje, talla, color, stock, notas, ${COPIA.join(', ')}) VALUES (?,?,?,?,?,0,?,${COPIA.map(() => '?').join(',')})`,
        [marca, modelo, mo, t, c, 'Creada desde la web de la marca', ...COPIA.map(k => base[k])]);
      const quitar = act.filter(k => !tallas.includes(k.talla) || !colores.includes(k.color)).map(k => k.id);
      if (quitar.length) await conn.query('UPDATE bk_skus SET activo=0, actualizado=NOW() WHERE id IN (?)', [quitar]);
      const campos = { aro: [b.aro, 20], recorrido: [b.recorrido, 40], material: [b.material, 60], motor: [b.motor, 120], peso: [b.peso, 20] }, sets = [], vals = [];
      for (const [k, [v, n]] of Object.entries(campos)) if (v !== undefined) { sets.push(k + '=?'); vals.push(String(v).trim().slice(0, n) || null); }
      if (b.anio !== undefined) { sets.push('anio=?'); vals.push(num(b.anio) > 2000 ? num(b.anio) : null); }
      if (sets.length) await conn.query(`UPDATE bk_skus SET ${sets.join(', ')}, actualizado=NOW() WHERE marca=? AND modelo=?`, [...vals, marca, modelo]);
      if (b.motor_nm !== undefined || b.motor_kmh !== undefined || b.bateria_wh !== undefined) { // torque, velocidad y batería del motor («-» = no mostrar)
        const [[row]] = await conn.query('SELECT datos FROM bk_modelos WHERE marca=? AND modelo=?', [marca, modelo]); let dat = {}; try { dat = JSON.parse((row && row.datos) || '{}') || {}; } catch (e) {}
        for (const k of ['motor_nm', 'motor_kmh', 'bateria_wh']) if (b[k] !== undefined) { const v = String(b[k]).trim(); if (v === '-') dat[k] = '-'; else if (num(v) > 0) dat[k] = num(v); else delete dat[k]; }
        await conn.query('INSERT INTO bk_modelos (marca, modelo, datos) VALUES (?,?,?) ON DUPLICATE KEY UPDATE datos=VALUES(datos)', [marca, modelo, JSON.stringify(dat)]); }
      if (b.opciones !== undefined) { // «Grupo: valor1, valor2*» por línea (* = recomendado)
        // «Grupo {palabra}: valor [S,M], valor2*» → {palabra} = solo si el montaje la contiene · [tallas] = recomendado para esas tallas · * = recomendado por defecto
        const ops = parsearOpciones(b.opciones);
        const [[row]] = await conn.query('SELECT datos FROM bk_modelos WHERE marca=? AND modelo=?', [marca, modelo]); let dat = {}; try { dat = JSON.parse((row && row.datos) || '{}') || {}; } catch (e) {}
        if (ops.length) dat.opciones = ops; else delete dat.opciones;
        await conn.query('INSERT INTO bk_modelos (marca, modelo, datos) VALUES (?,?,?) ON DUPLICATE KEY UPDATE datos=VALUES(datos)', [marca, modelo, JSON.stringify(dat)]); }
      if (b.notas !== undefined) { // notas por valor del montaje: «Trail 185: recorrido más corto, más reactiva»
        const notas = parsearNotas(b.notas);
        const [[row]] = await conn.query('SELECT datos FROM bk_modelos WHERE marca=? AND modelo=?', [marca, modelo]); let dat = {}; try { dat = JSON.parse((row && row.datos) || '{}') || {}; } catch (e) {}
        if (notas.length) dat.notas = notas; else delete dat.notas;
        await conn.query('INSERT INTO bk_modelos (marca, modelo, datos) VALUES (?,?,?) ON DUPLICATE KEY UPDATE datos=VALUES(datos)', [marca, modelo, JSON.stringify(dat)]); }
      if (b.descuento !== undefined) { const d = Math.min(90, Math.max(0, num(b.descuento))) || null /* hasta 60%; pre-owned hasta 90% (se aplica según la etiqueta) */, h = /^\d{4}-\d{2}-\d{2}$/.test(b.descuento_hasta || '') ? b.descuento_hasta : null;
        await conn.query(`INSERT INTO bk_modelos (marca, modelo, descuento, descuento_hasta) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE descuento=VALUES(descuento), descuento_hasta=VALUES(descuento_hasta)`, [marca, modelo, d, h]); }
      if (nuevo !== modelo) {
        await conn.query('UPDATE bk_skus SET modelo=?, actualizado=NOW() WHERE marca=? AND modelo=?', [nuevo, marca, modelo]);
        await conn.query('DELETE FROM bk_modelos WHERE marca=? AND modelo=?', [marca, nuevo]);
        await conn.query('UPDATE bk_modelos SET modelo=? WHERE marca=? AND modelo=?', [nuevo, marca, modelo]);
      }
      await conn.commit(); limpiarCache();
      res.json({ ok: true, modelo: nuevo, creadas: crear.length, ocultas: quitar.length });
    } catch (e) { await conn.rollback(); res.status(400).json({ error: e.message }); } finally { conn.release(); }
  });

  // Vitrina del modelo: destacado, etiqueta (novedad / lanzamiento / próximamente) y stock confirmado
  app.post('/api/bikes/admin/modelo-vitrina', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    const marca = String(b.marca || '').slice(0, 60), modelo = String(b.modelo || '').slice(0, 120);
    if (!marca || !modelo) return res.status(400).json({ error: 'Falta el modelo' });
    const sets = [], vals = [];
    if (b.destacado !== undefined) { sets.push('destacado'); vals.push(b.destacado ? 1 : 0); }
    if (b.confirmado !== undefined) { sets.push('confirmado'); vals.push(b.confirmado ? 1 : 0); }
    if (b.testdrive !== undefined) { sets.push('testdrive'); vals.push(b.testdrive ? 1 : 0); }
    if (b.etiqueta !== undefined) { sets.push('etiqueta'); vals.push(['novedad', 'lanzamiento', 'proximamente', 'usado'].includes(b.etiqueta) ? b.etiqueta : ''); }
    if (!sets.length) return res.status(400).json({ error: 'Nada que cambiar' });
    try {
      await prepararTablas();
      await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, ${sets.join(', ')}) VALUES (?,?,${sets.map(() => '?').join(',')}) ON DUPLICATE KEY UPDATE ${sets.map(c => `${c}=VALUES(${c})`).join(', ')}`, [marca, modelo, ...vals]);
      limpiarCache(); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Modelo de IA elegido desde el panel (sin tocar Railway) y lista de modelos disponibles en Google
  app.get('/api/bikes/admin/ia', authAdmin, mBikes, async (req, res) => {
    const key = process.env.GEMINI_API_KEY;
    if (key) modelosIA.t = 0; // refresca la lista al abrir el panel
    if (key) await modelosDisponibles(key);
    res.json({ elegido: modeloIAelegido, ultimo_ok: modeloIAok, lista: modelosIA.todos, clave: !!key, pruebas: pruebasIA });
  });
  app.post('/api/bikes/admin/ia', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try {
      if (b.modelo !== undefined) {
        modeloIAelegido = String(b.modelo || '').replace(/^models\//, '').replace(/[^a-zA-Z0-9.\-]/g, '').slice(0, 60);
        await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('ia', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`, [JSON.stringify({ modelo: modeloIAelegido }), usuarioDe(req)]);
      }
      if (b.probar_todos) { // prueba cada modelo disponible y devuelve cuáles funcionan
        const key = process.env.GEMINI_API_KEY; if (!key) return res.json({ pruebas: [] });
        await modelosDisponibles(key);
        const ids = modelosIA.todos.map(m => m.id).slice(0, 16), out = [];
        for (let i = 0; i < ids.length; i += 4) out.push(...await Promise.all(ids.slice(i, i + 4).map(id => probarModelo(key, id))));
        pruebasIA = { t: Date.now(), r: out };
        return res.json({ pruebas: pruebasIA });
      }
      if (b.probar) {
        const t0 = Date.now(); const txt = await llamarGemini('Responde solo este JSON: {"ok": true}', 0, 20000);
        return res.json({ ok: !!txt, modelo: txt ? modeloIAok : null, ms: Date.now() - t0, error: txt ? null : ultimoErrorIA });
      }
      res.json({ ok: true, elegido: modeloIAelegido });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Disponibilidad confirmada por la marca (sello en la tienda)
  app.post('/api/bikes/admin/modelo-confirmado', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    const marca = String(b.marca || '').slice(0, 60), modelo = String(b.modelo || '').slice(0, 120);
    if (!marca || !modelo) return res.status(400).json({ error: 'Falta el modelo' });
    try {
      await prepararTablas();
      await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, confirmado) VALUES (?,?,?) ON DUPLICATE KEY UPDATE confirmado=VALUES(confirmado)`, [marca, modelo, b.confirmado ? 1 : 0]);
      limpiarCache(); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Carga masiva de fichas: un link de la web de la marca → todos los modelos ──
  // 1) Busca en esa página los links de modelos y los empareja con los modelos del catálogo de esa marca.
  // 2) Recorre cada link (uno cada ~1.5 s) y guarda fotos, descripción y especificaciones (con IA si hay GEMINI_API_KEY).
  //    Los modelos editados a mano no se pisan, salvo que se pida "sobrescribir".
  let trabajo = null;
  app.post('/api/bikes/admin/fichas-masivo', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').trim();
    if (trabajo && trabajo.corriendo) return res.status(409).json({ error: 'Ya hay una carga en curso', trabajo });
    if (b.todas) return completarTodas(req, res, !!b.sobrescribir);
    if (!marca) return res.status(400).json({ error: 'Elige la marca' });
    try {
      await prepararTablas();
      const info = await leerMarcas();
      if (!b.url && !b.pares && (info[marca] || {}).url_modelos) b.url = info[marca].url_modelos;
      if (b.url && !b.iniciar && /^https?:\/\//i.test(b.url)) { // recordar el link de la marca para la próxima vez
        info[marca] = { ...(info[marca] || {}), url_modelos: String(b.url).trim().slice(0, 1200) };
        await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('marcas', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor)`, [JSON.stringify(info), usuarioDe(req)]);
      }
      const [mods] = await portalPool.query('SELECT DISTINCT modelo FROM bk_skus WHERE marca=? AND activo=1 ORDER BY modelo', [marca]);
      const modelos = mods.map(r => r.modelo);
      let pares = b.pares && typeof b.pares === 'object' ? b.pares : null;
      if (!pares) {
        const { links, diag } = await linksDeVarias(b.url);
        pares = emparejarModelos(modelos, links);
        if (!links.length) return res.status(400).json({ error: 'No encontré links de modelos en esa página. Lo que recibió el servidor: ' + diag.join(' · ') });
        if (!Object.keys(pares).length) return res.status(400).json({ error: `Leí ${links.length} links pero ninguno coincide con tus modelos. Ejemplos de lo que encontré: ${links.slice(0, 8).map(l => l.slug).join(', ')}. ${diag.join(' · ')}` });
      }
      const sin = modelos.filter(m => !pares[m]);
      if (!b.iniciar) return res.json({ pares, sin, total: modelos.length });
      const existentes = await leerModelos();
      const lista = Object.entries(pares).filter(([m, u]) => modelos.includes(m) && /^https?:\/\//.test(u) && (b.sobrescribir || !(existentes[marca + '|' + m] || {}).manual));
      trabajo = { marca, total: lista.length, hechos: 0, ok: 0, errores: [], corriendo: true, inicio: Date.now() };
      res.json({ iniciado: true, trabajo });
      await procesarFichas(lista.map(([modelo, url]) => [marca, modelo, url]));
    } catch (e) {
      if (trabajo && trabajo.corriendo) { trabajo.corriendo = false; trabajo.errores.push(e.message); }
      if (!res.headersSent) res.status(400).json({ error: e.message });
    }
  });
  app.get('/api/bikes/admin/fichas-masivo', authAdmin, mBikes, (req, res) => res.json({ trabajo }));

  // ── Lector desde el navegador: para marcas que bloquean al servidor ──
  // 1) La ventana del lector manda los links de la página de la marca → se emparejan con los modelos del catálogo
  app.post('/api/bikes/admin/lector/emparejar', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').trim();
    try {
      await prepararTablas();
      const [mods] = await portalPool.query('SELECT DISTINCT modelo FROM bk_skus WHERE marca=? AND activo=1 ORDER BY modelo', [marca]);
      const existentes = await leerModelos();
      const modelos = mods.map(x => x.modelo).filter(m => b.sobrescribir || !(existentes[marca + '|' + m] || {}).manual);
      const links = filtrarLinks((Array.isArray(b.links) ? b.links : []).slice(0, 3000), String(b.origen || ''));
      const pares = emparejarModelos(modelos, links);
      // Lo que ya tiene cada modelo guardado (para no volver a traer lo que está completo)
      const previo = {};
      for (const m of modelos) { const md = existentes[marca + '|' + m] || {}, d = { ...datosDeSpecs(md.specs || []), ...(md.datos || {}) };
        previo[m] = { fotos: (md.imgs || []).length, specs: (md.specs || []).length, descripcion: !!String(md.desc || '').trim(), geometria: d.geometria ? d.geometria.filas.length : 0,
          geo_img: !!d.geo, recorrido: !!d.rec_del, material: !!d.material, peso: !!d.peso }; }
      const completo = p => p.fotos > 0 && p.specs > 0 && p.descripcion && (p.geometria > 0 || p.geo_img);
      // ¿La página donde se tocó el marcador es la ficha de un modelo? (para traer solo esa)
      let actual = null;
      try { const o = new URL(String(b.origen || '')); const sl = o.pathname.split('/').filter(Boolean).pop() || '';
        const todos = mods.map(x => x.modelo); const pm = emparejarModelos(todos, [{ slug: sl, url: o.href }]);
        const m1 = Object.keys(pm).sort((x, y) => tokensDe(y).length - tokensDe(x).length)[0];
        if (m1) actual = { modelo: m1, url: o.href, manual: !!(existentes[marca + '|' + m1] || {}).manual }; } catch (e) {}
      res.json({ actual, todos_modelos: mods.map(x => x.modelo), pares, sin: modelos.filter(m => !pares[m]), total: modelos.length, links: links.length, previo,
        completos: modelos.filter(m => completo(previo[m])) });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  // 2) Por cada modelo, la ventana manda fotos y texto leídos en el navegador → IA → se guarda
  app.post('/api/bikes/admin/lector/ficha', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').trim().slice(0, 60), modelo = String(b.modelo || '').trim().slice(0, 120), url = String(b.url || '').slice(0, 500);
    if (!marca || !modelo || !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Faltan datos' });
    try {
      const f = await fichaDesdeNavegador(url, b.imgs, b.texto, marca + ' ' + modelo);
      await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, descripcion, imagenes, url_ficha, specs, datos, manual) VALUES (?,?,?,?,?,?,?,0)
        ON DUPLICATE KEY UPDATE descripcion=VALUES(descripcion), imagenes=IF(VALUES(imagenes)='[]', imagenes, VALUES(imagenes)), url_ficha=VALUES(url_ficha),
          specs=VALUES(specs), datos=VALUES(datos), manual=0, actualizado=NOW()`,
        [marca, modelo, String(f.descripcion || '').slice(0, 4000), JSON.stringify(f.imagenes || []), url, JSON.stringify(f.specs || []), JSON.stringify(f.datos || {})]);
      limpiarCache();
      const d = f.datos || {};
      res.json({ ok: true, fotos: f.imagenes.length, specs: (f.specs || []).length, descripcion: !!f.descripcion, ia: !!f.ia, ia_error: f.ia_error || null,
        geometria: d.geometria ? d.geometria.filas.length : 0, geo_img: !!d.geo, recorrido: !!d.rec_del, material: !!d.material, tallas: Array.isArray(d.tallas) && d.tallas.length > 0, peso: !!d.peso });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ── Crear una bici nueva desde una página de la marca (link o Lector) ──
  // 1) /crear/leer lee la página y propone nombre, tallas, aro, recorrido, material, motor y colores; 2) /crear guarda los SKU (talla × color) y la ficha.
  const borradores = new Map();
  function propuestaDe(f, marca, url) {
    const d = { ...datosDeSpecs(f.specs || []), ...Object.fromEntries(Object.entries(f.datos || {}).filter(([, x]) => x)) };
    const slugUrl = decodeURIComponent(String(url).split('?')[0].split('/').filter(Boolean).pop() || '').replace(/[0-9a-f]{13}$/i, '').replace(/[-_]+/g, ' ');
    const limpiar = t => String(t || '').split(/\s[|–—]\s|\s-\s/)[0].replace(new RegExp(marca.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '').replace(/\b(19|20)\d{2}\b/g, '').replace(/\s+/g, ' ').trim();
    const nombre = (limpiar(f.titulo) && limpiar(f.titulo).length >= 3 && !/^(bikes?|bicicletas?|home|inicio)$/i.test(limpiar(f.titulo)) ? limpiar(f.titulo) : limpiar(slugUrl)).toUpperCase().slice(0, 120);
    const geo = d.geometria || {};
    let tallas = (Array.isArray(geo.tallas) && geo.tallas.length ? geo.tallas : Array.isArray(d.tallas) ? d.tallas.map(x => x && x.t) : []).filter(Boolean).map(t => String(t).toUpperCase().replace(/\s+/g, '')).slice(0, 10);
    const sp = re => ((f.specs || []).find(x => re.test(x.k)) || {}).v || '';
    const motor = d.motor || sp(/^(motor|drive unit|unidad motriz)/i);
    const colores = sp(/^(colou?r(es|s)?|acabado|finish)/i).split(/\s*[\/,;]\s*|\s+y\s+|\s+and\s+/).map(x => x.trim()).filter(x => x && x.length < 40).slice(0, 4);
    const aro = d.aro === 'Mullet' ? 'Mullet' : (/(^|\D)29(?!\d)/.test(sp(/^(neum[aá]tico|tire|rueda|wheel|llanta)/i)) ? '29' : /27[.,]5/.test(sp(/^(neum[aá]tico|tire|rueda|wheel|llanta)/i)) ? '27.5' : d.aro || '');
    const txt = (f.titulo || '') + ' ' + url + ' ' + (f.descripcion || '').slice(0, 300);
    const catAd = motor ? 'E-MTB' : /downhill|\bdh\b|descenso/i.test(txt) ? 'Downhill' : /enduro/i.test(txt) ? 'Enduro' : /\btrail\b/i.test(txt) ? 'Trail' : /cross.?country|\bxc\b/i.test(txt) ? 'XC' : /gravel/i.test(txt) ? 'Gravel' : /dirt|pump/i.test(txt) ? 'Dirt / Pump' : 'MTB';
    return { modelo: nombre, categoria: catAd, aro: String(aro || ''), recorrido: d.rec_tras ? d.rec_tras + ' mm' : d.rec_del ? d.rec_del + ' mm' : '', material: d.material || '', motor: String(motor || '').slice(0, 120),
      peso: d.peso || '', tallas, colores, anio: (String(url + ' ' + (f.titulo || '')).match(/\b(20[2-3]\d)\b/) || [])[1] || '',
      fotos: (f.imagenes || []).length, specs: (f.specs || []).length, descripcion: !!f.descripcion, geometria: !!(d.geometria && d.geometria.filas), foto: (f.imagenes || [])[0] || null };
  }
  app.post('/api/bikes/admin/crear/leer', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const marca = String(b.marca || '').trim().slice(0, 60), url = String(b.url || '').trim().slice(0, 500);
    if (!marca || !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Elige la marca y pega el link de la bici' });
    try {
      const f = Array.isArray(b.imgs) || b.texto ? await fichaDesdeNavegador(url, b.imgs, b.texto, '') : await leerFicha(url, { nombre: marca });
      if (!(f.imagenes || []).length && !(f.specs || []).length) throw new Error('No se encontraron fotos ni especificaciones en esa página' + (b.texto ? '' : '. Si la marca bloquea al portal, usa el Lector Kuranko'));
      const token = require('crypto').randomBytes(8).toString('hex'); if (borradores.size > 50) borradores.clear();
      borradores.set(token, { f, url, marca, t: Date.now() });
      const [[ex]] = await portalPool.query('SELECT COUNT(*) n FROM bk_skus WHERE marca=? AND activo=1', [marca]);
      res.json({ token, ...propuestaDe(f, marca, url), skus_marca: ex.n, categorias: CATEGORIAS });
    } catch (e) { res.status(400).json({ error: e.message + (b.texto || /Lector/.test(e.message) ? '' : '. Si la marca bloquea al portal, ábrela en tu navegador y usa el Lector Kuranko → «Crear como bici nueva».') }); }
  });
  app.post('/api/bikes/admin/crear', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {}; const br = borradores.get(String(b.token || ''));
    const marca = String(b.marca || (br && br.marca) || '').trim().slice(0, 60), modelo = String(b.modelo || '').trim().toUpperCase().slice(0, 120);
    const tallas = [...new Set((Array.isArray(b.tallas) ? b.tallas : String(b.tallas || '').split(/[,\s]+/)).map(t => String(t).trim().toUpperCase()).filter(Boolean))].slice(0, 12);
    const colores = [...new Set((Array.isArray(b.colores) ? b.colores : String(b.colores || '').split(',')).map(c => String(c).trim()).filter(Boolean))].slice(0, 6);
    const costo = num(b.costo), pvp = num(b.pvp), moneda = b.moneda === 'EUR' ? 'EUR' : 'USD';
    if (!marca || modelo.length < 2) return res.status(400).json({ error: 'Falta la marca o el nombre del modelo' });
    if (!tallas.length) return res.status(400).json({ error: 'Pon al menos una talla (ej. S, M, L, XL)' });
    if (!(costo > 0)) return res.status(400).json({ error: 'Pon el costo (precio de compra a la marca)' });
    if (!colores.length) colores.push('Único');
    const cat = CATEGORIAS.includes(b.categoria) ? b.categoria : 'MTB';
    const enStock = !!b.en_stock; // ya está en Perú: el costo es el costo puesto (sin IGV) y se vende como entrega inmediata
    const corto = (x, n) => String(x || '').trim().slice(0, n) || null;
    try {
      await prepararTablas();
      const f = br ? br.f : null, url = br ? br.url : (/^https?:\/\//i.test(b.url || '') ? String(b.url).slice(0, 500) : null);
      let nuevas = 0, act = 0;
      for (const talla of tallas) for (const color of colores) {
        const fila = { categoria: cat, aro: corto(b.aro, 20), recorrido: corto(b.recorrido, 40), material: corto(b.material, 60), motor: cat === 'E-MTB' ? corto(b.motor, 120) || 'sí' : null,
          anio: num(b.anio) > 2000 ? num(b.anio) : null, costo, moneda, pvp: pvp > 0 ? pvp : null, stock: enStock ? Math.max(1, Math.round(num(b.stock))) : Math.round(num(b.stock)), estado: enStock ? 'Stock Lima' : 'A pedido', costo_puesto: enStock ? 1 : 0, peso: corto(b.peso, 20), url_ficha: url, notas: 'Creada desde la web de la marca' };
        const [[e]] = await portalPool.query('SELECT id FROM bk_skus WHERE marca=? AND modelo=? AND talla=? AND color=? LIMIT 1', [marca, modelo, talla, color]);
        const c = Object.keys(fila);
        if (e) { await portalPool.query(`UPDATE bk_skus SET ${c.map(k => k + '=?').join(', ')}, activo=1, actualizado=NOW() WHERE id=?`, [...c.map(k => fila[k]), e.id]); act++; }
        else { await portalPool.query(`INSERT INTO bk_skus (marca, modelo, montaje, talla, color, ${c.join(', ')}) VALUES (?,?,?,?,?,${c.map(() => '?').join(',')})`, [marca, modelo, 'Base', talla, color, ...c.map(k => fila[k])]); nuevas++; }
      }
      if (f) await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, descripcion, imagenes, url_ficha, specs, datos, manual) VALUES (?,?,?,?,?,?,?,0)
        ON DUPLICATE KEY UPDATE descripcion=VALUES(descripcion), imagenes=IF(VALUES(imagenes)='[]', imagenes, VALUES(imagenes)), url_ficha=VALUES(url_ficha), specs=VALUES(specs), datos=VALUES(datos), manual=0, actualizado=NOW()`,
        [marca, modelo, String(f.descripcion || '').slice(0, 4000), JSON.stringify(f.imagenes || []), url, JSON.stringify(f.specs || []), JSON.stringify(f.datos || {})]);
      if (br) borradores.delete(String(b.token));
      limpiarCache();
      res.json({ ok: true, nuevas, actualizadas: act, skus: tallas.length * colores.length, modelo, marca });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Lee cada ficha con IA y la guarda. lista = [[marca, modelo, url]]
  async function procesarFichas(lista) {
    for (const [marca, modelo, url] of lista) {
      try {
        const f = await leerFicha(url, { nombre: marca + ' ' + modelo });
        await portalPool.query(`INSERT INTO bk_modelos (marca, modelo, descripcion, imagenes, url_ficha, specs, datos, manual) VALUES (?,?,?,?,?,?,?,0)
          ON DUPLICATE KEY UPDATE descripcion=VALUES(descripcion), imagenes=IF(VALUES(imagenes)='[]', imagenes, VALUES(imagenes)), url_ficha=VALUES(url_ficha),
            specs=VALUES(specs), datos=VALUES(datos), manual=0, actualizado=NOW()`,
          [marca, modelo, String(f.descripcion || '').slice(0, 4000), JSON.stringify(f.imagenes || []), url.slice(0, 500), JSON.stringify(f.specs || []), JSON.stringify(f.datos || {})]);
        trabajo.ok++;
        if (f.ia_error && !trabajo.errores.some(x => x.startsWith('IA'))) trabajo.errores.unshift(`${f.ia_error} · se completó sin IA (descripción armada con las especificaciones)`);
      } catch (e) { trabajo.errores.push(`${marca} ${modelo}: ${e.message}`.slice(0, 200)); }
      trabajo.hechos++;
      await new Promise(r => setTimeout(r, 1500));
    }
    trabajo.corriendo = false; limpiarCache();
  }

  // Un clic: todas las marcas con link guardado, solo los modelos con ficha incompleta
  async function completarTodas(req, res, sobrescribir) {
    try {
      await prepararTablas();
      const info = await leerMarcas(), existentes = await leerModelos();
      const [rows] = await portalPool.query('SELECT marca, modelo, MAX(url_imagen) url_imagen FROM bk_skus WHERE activo=1 GROUP BY marca, modelo');
      const porMarca = {}; rows.forEach(r => (porMarca[r.marca] ||= []).push(r));
      const lista = [], sinLink = [];
      for (const [marca, mods] of Object.entries(porMarca)) {
        const falta = mods.filter(r => { const md = existentes[r.marca + '|' + r.modelo] || {}; return (sobrescribir || !md.manual) && fichaCompleta(md, r.url_imagen ? [r] : []).length; }).map(r => r.modelo);
        if (!falta.length) continue;
        const url = (info[marca] || {}).url_modelos;
        if (!url) { sinLink.push(marca); continue; }
        try {
          const { links, diag } = await linksDeVarias(url);
          if (!links.length) { sinLink.push(`${marca} (${diag.join(' · ')})`); continue; }
          const pares = emparejarModelos(falta, links);
          for (const m of falta) if (pares[m]) lista.push([marca, m, pares[m]]); else sinLink.push(`${marca} ${m}`);
        } catch (e) { sinLink.push(`${marca} (${e.message})`); }
      }
      if (!lista.length) return res.json({ trabajo: null, sin: sinLink, nota: 'No hay modelos por completar con link encontrado.' });
      trabajo = { marca: 'Todas', total: lista.length, hechos: 0, ok: 0, errores: sinLink.length ? [`Sin link (complétalos a mano o pon el link de la marca): ${sinLink.join(', ')}`.slice(0, 600)] : [], corriendo: true, inicio: Date.now() };
      res.json({ iniciado: true, trabajo });
      await procesarFichas(lista);
    } catch (e) {
      if (trabajo && trabajo.corriendo) { trabajo.corriendo = false; trabajo.errores.push(e.message); }
      if (!res.headersSent) res.status(400).json({ error: e.message });
    }
  }

  // ── Página: fotos reales (portada, asesor, taller) y datos del asesor ──
  const CLAVES_FOTO = ['hero', 'asesor', 'taller', 'taller2'];
  async function leerPagina() {
    await prepararTablas();
    const [[row]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave='pagina'`);
    try { return row ? JSON.parse(row.valor) : {}; } catch (e) { return {}; }
  }
  app.post('/api/bikes/admin/pagina', authAdmin, mBikes, async (req, res) => {
    const b = req.body || {};
    try {
      const pg = await leerPagina();
      for (const k of ['asesor_nombre', 'asesor_cargo', 'asesor_whatsapp', 'soporte_url', 'soporte_texto', 'empresa', 'ruc', 'direccion', 'cuentas']) if (b[k] !== undefined) pg[k] = String(b[k]).trim().slice(0, k === 'soporte_texto' || k === 'cuentas' ? 400 : 120);
      for (const k of ['consulta_cc', 'consulta_responder']) if (b[k] !== undefined) pg[k] = correosDe(b[k]).join(', ');
      if (b.verif_google !== undefined) { const g = String(b.verif_google || '').trim().split('/').pop(); pg.verif_google = /^google[0-9a-z]+\.html$/i.test(g) ? g : ''; }
      if (b.verif_bing !== undefined) pg.verif_bing = String(b.verif_bing || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 64);
      if (b.aviso && typeof b.aviso === 'object') { // ventana de novedades: se ve una vez por visitante (vuelve a salir si cambias el texto)
        const a = b.aviso, t = (v, n) => String(v || '').trim().slice(0, n), ant = pg.aviso || {};
        const nuevo = { activo: !!a.activo, titulo: t(a.titulo, 90), texto: t(a.texto, 500), titulo_en: t(a.titulo_en, 90), texto_en: t(a.texto_en, 500), boton: t(a.boton, 40), boton_en: t(a.boton_en, 40),
          frec: ['una', 'dia', 'visita'].includes(a.frec) ? a.frec : 'dia', link: /^(https?:\/\/|\/|#)/.test(t(a.link, 300)) ? t(a.link, 300) : '', img: /^https?:\/\//.test(t(a.img, 400)) ? t(a.img, 400) : '', hasta: /^\d{4}-\d{2}-\d{2}$/.test(a.hasta || '') ? a.hasta : '' };
        const cambio = ['titulo', 'texto', 'img', 'link'].some(k => nuevo[k] !== (ant[k] || ''));
        pg.aviso = { ...nuevo, v: cambio || !ant.v ? Date.now() : ant.v };
      }
      if (b.foto && CLAVES_FOTO.includes(b.foto.clave)) {
        const d = String(b.foto.dato || '');
        if (d && !/^data:image\/(png|jpe?g|webp);base64,/i.test(d)) return res.status(400).json({ error: 'La foto debe ser JPG, PNG o WEBP' });
        if (d.length > 1.6e6) return res.status(400).json({ error: 'La foto pesa mucho (máx. 1.2 MB). Redúcela antes de subirla.' });
        await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`, ['foto_' + b.foto.clave, d, usuarioDe(req)]);
        pg.fotos = { ...(pg.fotos || {}), [b.foto.clave]: d ? Date.now() : null };
      }
      await portalPool.query(`INSERT INTO bk_config (clave, valor, actualizado_por) VALUES ('pagina', ?, ?) ON DUPLICATE KEY UPDATE valor=VALUES(valor), actualizado=NOW(), actualizado_por=VALUES(actualizado_por)`, [JSON.stringify(pg), usuarioDe(req)]);
      limpiarCache(); res.json({ ok: true, pagina: pg });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ── Fotos de producto desde el propio dominio, reducidas (/api/bikes/img?u=<foto de la marca>&w=480) ──
  //    Solo se aceptan fotos que están en el catálogo publicado (no es un proxy abierto).
  //    Caché en memoria de hasta 60 MB (las menos usadas salen primero) + 30 días en el navegador.
  const imgCache = new Map(), imgEnCurso = new Map(); let imgBytes = 0;
  const IMG_MAX_BYTES = 60e6;
  function leerImg(k) { const x = imgCache.get(k); if (x) { imgCache.delete(k); imgCache.set(k, x); } return x; }
  function guardarImg(k, x) {
    if (imgCache.has(k)) return; imgCache.set(k, x); imgBytes += x.buf.length;
    while (imgBytes > IMG_MAX_BYTES && imgCache.size) { const [k0, v0] = imgCache.entries().next().value; imgCache.delete(k0); imgBytes -= v0.buf.length; }
  }
  async function imgsPermitidas() {
    const D = await catalogoPublico();
    const armar = () => { const set = new Set(); for (const m of D.modelos) for (const u of [m.img, ...(m.gal || [])]) if (/^https?:\/\//i.test(u || '')) set.add(u); return set; };
    if (catCache && catCache.data === D) return catCache.imgs || (catCache.imgs = armar());
    return armar();
  }
  app.get('/api/bikes/img', async (req, res) => {
    const u = String(req.query.u || '').slice(0, 1000), w = ANCHOS_IMG.includes(+req.query.w) ? +req.query.w : 480;
    let permitida = false;
    try {
      permitida = /^https?:\/\//i.test(u) && (await imgsPermitidas()).has(u);
      if (!permitida) return res.status(404).end();
      if (!sharp) return res.redirect(302, u);
      const webp = /image\/webp/.test(req.headers.accept || ''), k = `${w}|${webp ? 'w' : 'j'}|${u}`;
      let x = leerImg(k);
      if (!x) {
        if (!imgEnCurso.has(k)) imgEnCurso.set(k, (async () => {
          const ctrl = new AbortController(), to = setTimeout(() => ctrl.abort(), 15000);
          try {
            const r = await fetch(u, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (KurankoBikes)' } });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            if (!/^image\//i.test(r.headers.get('content-type') || '')) throw new Error('no es imagen');
            const orig = Buffer.from(await r.arrayBuffer()); if (orig.length > 20e6) throw new Error('muy grande');
            const o = await optimizarImg(orig, w, webp); guardarImg(k, o); return o;
          } finally { clearTimeout(to); }
        })().finally(() => imgEnCurso.delete(k)));
        x = await imgEnCurso.get(k);
      }
      res.set({ 'Content-Type': x.tipo, 'Cache-Control': 'public, max-age=2592000', Vary: 'Accept' }).send(x.buf);
    } catch (e) {
      console.warn('[bikes] img', e.message);
      if (res.headersSent) return;
      if (permitida) res.redirect(302, u); else res.status(404).end(); // si falla, la foto original (nunca se rompe)
    }
  });

  // Foto pública (se sirve como imagen, con caché)
  app.get('/api/bikes/foto/:clave', async (req, res) => {
    if (!CLAVES_FOTO.includes(req.params.clave)) return res.status(404).end();
    try {
      await prepararTablas();
      const [[row]] = await portalPool.query(`SELECT valor FROM bk_config WHERE clave=?`, ['foto_' + req.params.clave]);
      const m = row && String(row.valor).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
      if (!m) return res.status(404).end();
      // Con ?v= (cambia al subir otra foto) la URL nunca se reutiliza: caché de un año
      const cc = req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
      const w = ANCHOS_IMG.includes(+req.query.w) ? +req.query.w : 0;
      if (sharp && w) { // reducida al ancho en que se muestra, en WebP si el navegador lo acepta
        const webp = /image\/webp/.test(req.headers.accept || ''), k = `foto|${req.params.clave}|${req.query.v || ''}|${w}|${webp ? 'w' : 'j'}`;
        let x = leerImg(k);
        if (!x) { try { x = await optimizarImg(Buffer.from(m[2], 'base64'), w, webp); guardarImg(k, x); } catch (e) { x = null; } }
        if (x) return res.set({ 'Content-Type': x.tipo, 'Cache-Control': cc, Vary: 'Accept' }).send(x.buf);
      }
      res.set({ 'Content-Type': m[1], 'Cache-Control': cc }).send(Buffer.from(m[2], 'base64'));
    } catch (e) { res.status(500).end(); }
  });

  // Exportar el catálogo en el formato de la plantilla (para editar en Excel y volver a subir)
  app.get('/api/bikes/admin/exportar', authAdmin, mBikes, async (req, res) => {
    try {
      const ExcelJS = require('exceljs');
      const R = await leerReglas(); const tc = await tcEfectivo(R);
      const skus = await leerSkus(req.query.todos !== '1');
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Bicis');
      const cols = ['marca', 'modelo', 'montaje', 'anio', 'categoria', 'aro', 'recorrido', 'material', 'motor_bateria', 'talla', 'color', 'color_hex', 'sku', 'costo', 'moneda',
        'pvp_sugerido', 'stock', 'estado', 'fecha_disponible', 'peso_kg', 'url_imagen', 'url_ficha', 'notas', 'reservado', 'precio_final_PEN', 'activo'];
      ws.columns = cols.map(c => ({ header: c, key: c, width: Math.max(12, c.length + 3) }));
      skus.forEach(s => ws.addRow({ ...s, motor_bateria: s.motor, pvp_sugerido: s.pvp, peso_kg: s.peso, precio_final_PEN: calcularPrecio(s, 'maritimo', R, tc).pen, activo: s.activo ? 'sí' : 'no' }));
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4A3A' } };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="bikes-catalogo-${hoyLima()}.xlsx"`);
      await wb.xlsx.write(res); res.end();
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return { prepararTablas };
};

module.exports._test = { parsearOpciones, parsearNotas, opcionPermitida, esCuadro, fichaCompleta, elegirImagenes, htmlATexto, specsSimples, linksDeModelos, emparejarModelos, leerFichaHtml, opcionesEnvio, leerMenuKuranko, MENU_RESPALDO, calcularPrecio, calcularEntrega, reconocerColumnas, normalizarFila, aFecha, aNumero, armarCatalogo, mezclarReglas, claveSku, REGLAS_BASE };
// IA compartida (Promociones la usa para proponer descuentos)
module.exports.ia = { llamarGemini, ultimoError: () => ultimoErrorIA };
