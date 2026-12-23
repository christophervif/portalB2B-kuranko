// ============================================================================
// PORTAL B2B KURANKO — Backend (clientes + panel de administración)
// Todo en la nube. Cada cliente ve SOLO sus datos. Admin protegido por login.
// ============================================================================
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');
// Funciones compartidas (antes duplicadas en este archivo)
const { EMPRESAS_BI, fechaHoraLima, fechaLima, nombreTrazable, rango, cabeceraExcel } = require('./modulos/comunes');

const app = express();
// Compresión gzip: reduce MUCHO el egress de Railway (las páginas pesan cientos
// de KB). Si el paquete no está instalado, sigue funcionando sin comprimir.
try { const compression = require('compression'); app.use(compression()); }
catch (e) { console.warn('[perf] compression no disponible (npm i compression):', e.message); }
app.use(cors({ origin: '*' }));
// Límite amplio: el módulo de Importaciones reenvía PDFs (base64) a la IA.
app.use(express.json({ limit: '25mb' }));
// bikes.kuranko.pe → tienda pública de bicis a pedido (public/bikes.html).
// El resto de rutas (/api, /admin.html…) funciona igual en ese dominio.
app.use((req, res, next) => {
  if (/^bikes\./i.test(req.hostname || '') && (req.path === '/' || req.path === '/index.html'))
    return res.set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, 'public', 'bikes.html'));
  next();
});
// portal.kuranko.pe: direcciones limpias.
//   /b2b   → portal del cliente (public/index.html)
//   /admin → panel de administración (public/admin.html)
//   /      → redirige a /b2b (en bikes.kuranko.pe el middleware de arriba ya respondió con la tienda)
// /index.html y /admin.html siguen funcionando para no romper enlaces ni marcadores viejos.
// Solo GET: las rutas de la API /admin/... (login, accesos…) no se ven afectadas.
const paginaHtml = (archivo) => (req, res) =>
  res.set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, 'public', archivo));
app.get('/b2b', paginaHtml('index.html'));
app.get('/admin', paginaHtml('admin.html'));
app.get('/', (req, res) => {
  const q = req.url.indexOf('?');
  res.redirect(302, '/b2b' + (q >= 0 ? req.url.slice(q) : ''));
});
// Estáticos: el HTML SIEMPRE revalida (no-cache + etag) para no servir versiones
// viejas tras un deploy; los demás recursos sí se cachean 1h. La compresión gzip
// (arriba) es la que ahorra egress, no la caché.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  setHeaders: (res, filePath) => {
    if (/\.html?$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

// ─── Conexiones (usan URLs públicas completas de Railway) ────────────────────
// PROD_URL    = MYSQL_PUBLIC_URL de la base de producción (se fuerza readonly por usuario)
// PORTAL_URL  = MYSQL_PUBLIC_URL de la base del portal
const prodPool = mysql.createPool(process.env.PROD_URL + '?connectionLimit=5');
const portalPool = mysql.createPool(process.env.PORTAL_URL + '?connectionLimit=5');
// Cuenta del portal con permisos de ESCRITURA limitados en la base del sistema (ERP).
// Es una sola cuenta para todos los módulos; se le van dando permisos tabla por tabla (ver railway-cuenta-portal-erp.sql).
const ERP_ESCRITURA_URL = process.env.ERP_ESCRITURA_URL || process.env.ERP_FACTURACION_URL; // el 2.º nombre es el antiguo
// Se lee la URL a mano (la clave puede tener símbolos como % # @ /) y, si algo falla, el portal sigue
// funcionando igual, solo que sin escribir en el sistema.
function poolDesdeUrl(url, limite) {
  try {
    const m = String(url).trim().match(/^mysql:\/\/([^:@\/]+):(.*)@([^@:\/]+)(?::(\d+))?\/([^?\/]+)/);
    if (!m) throw new Error('formato esperado mysql://usuario:clave@host:puerto/base');
    let clave = m[2]; try { clave = decodeURIComponent(clave); } catch (e) { /* clave con % literal */ }
    return mysql.createPool({ user: m[1], password: clave, host: m[3], port: Number(m[4] || 3306), database: m[5], connectionLimit: limite });
  } catch (e) { console.error('[ERP_ESCRITURA_URL] no se pudo usar:', e.message); return null; }
}
const erpWritePool = ERP_ESCRITURA_URL ? poolDesdeUrl(ERP_ESCRITURA_URL, 3) : null;

const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD; // contraseña admin (variable Railway, encriptada)
const VENTAS_VALIDAS = "('paid','confirmed','pending_payment')";

// ════════════════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════════════════

// Devuelve el correo de empresa registrado en el ERP, o null si no tiene.
// Lee de producción en SOLO LECTURA. Si la columna en tu ERP no es
// `parties.email`, cámbiala únicamente aquí (ej: email_address).

// ════════════════════════════════════════════════════════════════════════════
// AUTENTICACIÓN
// ════════════════════════════════════════════════════════════════════════════

// Cliente B2B: el customer_id/location_id viven en el token firmado (no manipulable)

// Admin: token con rol admin
function authAdmin(req, res, next) {
  const h = req.headers['authorization'];
  if (!h || !h.startsWith('Bearer ')) return res.status(401).json({ error: 'No autorizado' });
  try {
    const p = jwt.verify(h.split(' ')[1], JWT_SECRET);
    if (p.rol !== 'admin') return res.status(403).json({ error: 'Acceso solo para administrador' });
    req.admin = p;
    next();
  } catch (e) { return res.status(401).json({ error: 'Sesión inválida o expirada' }); }
}

// Exige que el admin tenga acceso a un módulo concreto (el maestro siempre pasa)
function requiereModulo(modulo) {
  return function (req, res, next) {
    const a = req.admin || {};
    if (a.maestro) return next();
    const mods = Array.isArray(a.modulos) ? a.modulos : [];
    if (!mods.includes(modulo))
      return res.status(403).json({ error: 'No tienes acceso a este módulo' });
    next();
  };
}

// Exige ser admin maestro (para la gestión de accesos)
function soloMaestro(req, res, next) {
  if (!req.admin || !req.admin.maestro)
    return res.status(403).json({ error: 'Solo el administrador maestro puede gestionar accesos' });
  next();
}

// ════════════════════════════════════════════════════════════════════════════
// LOGIN CLIENTE
// ════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════
// ENDPOINTS CLIENTE (solo sus datos)
// ════════════════════════════════════════════════════════════════════════════




// Detalle de una venta: productos + boletas/facturas (validando que sea del cliente)

// Consignación enriquecida: disponible + precio regular + vendido histórico + indicadores recientes

// Pestaña Transferencias: entregadas (04) y devueltas (03) con detalle de items

// Detalle de items de una transferencia (validando que sea de la consignación del cliente)


// ════════════════════════════════════════════════════════════════════════════
// LOGIN ADMIN
// ════════════════════════════════════════════════════════════════════════════
// Lista de módulos (pestañas) del admin. Debe coincidir con las pestañas del HTML.
const MODULOS_ADMIN = ['clientes_gestion', 'sync', 'auditoria', 'resumen', 'rentabilidad', 'inventario', 'conteo', 'restock', 'clientes_bi', 'caja_bi', 'crm', 'reportes', 'pagos', 'importaciones', 'recepciones', 'seguimiento', 'conciliacion', 'cuentas_cobrar', 'saldo_favor', 'cotizador', 'precio_importado', 'asistencia', 'facturacion', 'bikes', 'gastos', 'rendimiento', 'auditoria_vc', 'woo_creador'];

// Usuarios admin secundarios definidos en variables de entorno (Railway).
// Formato por usuario (numeradas del 2 en adelante):
//   ADMIN2_USER, ADMIN2_PASSWORD, ADMIN2_MODULOS (módulos separados por coma)
// Ejemplo: ADMIN2_MODULOS = usuarios,vincular,crear
function leerAdminsSecundarios() {
  const lista = [];
  for (let i = 2; i <= 10; i++) {
    const u = process.env[`ADMIN${i}_USER`];
    const p = process.env[`ADMIN${i}_PASSWORD`];
    if (!u || !p) continue;
    const mods = (process.env[`ADMIN${i}_MODULOS`] || '')
      .split(',').map(s => s.trim()).filter(m => MODULOS_ADMIN.includes(m));
    lista.push({ usuario: u.trim(), password: p, modulos: mods });
  }
  return lista;
}

app.post('/admin/login', async (req, res) => {
  const { usuario, password } = req.body;
  if (!usuario || !password) return res.status(400).json({ error: 'Ingresa usuario y contraseña' });
  try {
    // 1) Admin maestro (acceso total + gestión de accesos)
    if (usuario.trim() === ADMIN_USER && password === ADMIN_PASSWORD) {
      const token = jwt.sign(
        { rol: 'admin', usuario: ADMIN_USER, maestro: true, modulos: MODULOS_ADMIN },
        JWT_SECRET, { expiresIn: '7d' });
      return res.json({ token, maestro: true, modulos: MODULOS_ADMIN });
    }
    // 2) Admin secundario (definido en variables de Railway) — sin tocar la base de datos
    const secundarios = leerAdminsSecundarios();
    const match = secundarios.find(a => a.usuario === usuario.trim() && a.password === password);
    if (match) {
      const token = jwt.sign(
        { rol: 'admin', usuario: match.usuario, maestro: false, modulos: match.modulos },
        JWT_SECRET, { expiresIn: '7d' });
      return res.json({ token, maestro: false, modulos: match.modulos });
    }
    return res.status(401).json({ error: 'Credenciales de administrador incorrectas' });
  } catch (e) { res.status(500).json({ error: 'Error del servidor' }); }
});

// ════════════════════════════════════════════════════════════════════════════
// ENDPOINTS ADMIN
// ════════════════════════════════════════════════════════════════════════════

// Lista de clientes empresa de producción (para elegir y vincular)
// ── Módulo Accesos (gestión de usuarios) en modulos/accesos.js ──
// Se carga más abajo, tras definir las piezas de login.

// ─── Reporte de venta de consignación (NO toca la BD, solo notifica) ─────────

// ─── Métodos de pago (el admin los edita, el cliente los ve) ─────────────────
// Se guardan en la base del portal (no toca el ERP). Una sola fila de config.

// Cliente: leer métodos de pago (solo lectura)

// Admin: leer métodos de pago (para el formulario de edición)

// Admin: guardar métodos de pago


// ============================================================================
const https = require('https');
const VV = "('paid','confirmed','pending_payment')";

// Arma "Producto — extra" evitando repetir el nombre cuando la variación ya lo contiene.
// Ej: producto "Crafty Carbon RR 2026" + variación "Crafty Carbon RR 2026, Admiral Blue, M/L"
//     → "Crafty Carbon RR 2026 — Admiral Blue, M/L"

// Referencia a módulos que exponen funciones de arranque (se asigna dentro de la IIFE)
let modSync = null;
let modAuditoria = null;
let modPortal = null;
let modCatalogoB2B = null;
let modImportacion = null;
let modRecepciones = null;
let modSeguimiento = null;
let modKits = null;
let modAsistencia = null;
let modGestion = null;
let modPropuestas = null;
let modBikes = null;
let modPromos = null;
let modConteo = null;

// Registro de endpoints del dashboard (inyectado directamente)
(function(){

  const mResumen = requiereModulo('resumen');
  const mRent = requiereModulo('rentabilidad');
  const mInv = requiereModulo('inventario');
  const mRestock = requiereModulo('restock');



  const mClientes = requiereModulo('clientes_bi');
  const mCxc = requiereModulo('cuentas_cobrar');   // Cuentas por cobrar (deudas), módulo aislado
  const mSaldo = requiereModulo('saldo_favor');    // Saldo a favor (créditos), módulo aislado
  const mConc = requiereModulo('conciliacion');    // Conciliación de pagos online, módulo aislado

  // ── CRÉDITOS A FAVOR DEL CLIENTE (saldo a favor / anticipos) ──
  // Se guardan en la base del PORTAL (no en el ERP de Renzo). Cada crédito nace
  // de una venta cancelada que recibió pago (ese pago quedó a favor del cliente).

  // Buscar ventas canceladas que recibieron pago (candidatas a generar crédito)

  // Registrar un crédito a partir de una venta cancelada

  // Listar créditos registrados (con su saldo disponible)

  // Anular un crédito (solo el maestro, deja rastro de quién y cuándo)

  const mCaja = requiereModulo('caja_bi');
  const mCrm = requiereModulo('crm');

  // ── Módulo CRM Kommo (separado en modulos/crm-kommo.js) ──
  require('./modulos/crm-kommo')({ app, authAdmin, mCrm, prodPool, VV });

  // ── Módulo Gestión de clientes del portal (accesos, consignaciones, RUC agrupados) ──
  //    Frontend propio en public/clientes-gestion.html (iframe dentro del panel).
  //    Expone los "grupos de RUC" que usan el portal del cliente y Clientes BI.
  modGestion = require('./modulos/clientes-gestion')({ app, authAdmin, requiereModulo, prodPool, portalPool, JWT_SECRET });

  // ── Módulo Portal del cliente (B2B) ──
  modPortal = require('./modulos/portal-cliente')({ app, authAdmin, requiereModulo, prodPool, portalPool, JWT_SECRET, grupos: modGestion });

  // ── Módulo Ventas-BI (KPIs, rentabilidad, top productos) ──
  const modVentasBI = require('./modulos/ventas-bi')({ app, authAdmin, mResumen, mRent, mCaja, prodPool, portalPool, VV });

  // ── "Ventas y compras": Compras y gastos (public/gastos.html, permiso 'gastos') y
  //    Rendimiento (public/rendimiento.html, permiso 'rendimiento'). Rendimiento no
  //    guarda datos: cruza ventas-bi con gastos.
  const modGastos = require('./modulos/gastos')({ app, authAdmin, requiereModulo, prodPool, portalPool });
  require('./modulos/rendimiento')({ app, authAdmin, requiereModulo,
    serieAgrupada: modVentasBI.serieAgrupada, gastosMensuales: modGastos.gastosMensuales });
  //    Auditoría (public/auditoria-ventas.html, permiso 'auditoria_vc'): incongruencias
  //    de ventas, cobros, stock, compras y gastos, con marcas de "revisado" en el portal.
  require('./modulos/auditoria-ventas')({ app, authAdmin, requiereModulo, prodPool, portalPool, VV });

  // ── Módulo Inventario (foto del stock: salud, antigüedad, ubicaciones, capital parado) ──
  //    Frontend propio en public/inventario.html (iframe dentro del panel).
  require('./modulos/inventario')({ app, authAdmin, mInv, prodPool, VV });

  // ── Conteo físico (Inventario → Conteo físico; permiso 'conteo' para contar, maestro para aprobar) ──
  //    Frontend propio en public/conteo.html (iframe). Solo lectura sobre el ERP.
  modConteo = require('./modulos/conteo')({ app, authAdmin, requiereModulo, soloMaestro, prodPool, portalPool });

  // ── Módulo Restock (qué reponer y cuánto) ──
  //    Frontend propio en public/restock.html (iframe dentro del panel).
  require('./modulos/restock')({ app, authAdmin, mRestock, prodPool, portalPool, VV });

  // ── Módulo Promociones recomendadas (candidatos a descuento/liquidación) ──
  //    Frontend propio en public/promociones.html (iframe dentro del panel).
  //    Campañas de oferta (precio de oferta temporal en el ERP, solo maestro): modulos/promociones-campanas.js
  modPromos = require('./modulos/promociones')({ app, authAdmin, mInv, prodPool, portalPool, erpWritePool, VV,
    authCliente: modPortal && modPortal.authCliente, portal: modPortal, grupos: modGestion });

  // ── Módulo Clientes BI (retención, estados, top, riesgo) ──
  //    Frontend propio en public/clientes-bi.html (iframe dentro del panel).
  require('./modulos/clientes-bi')({ app, authAdmin, mClientes, mResumen, prodPool, VV, grupos: modGestion });

  // ── Módulo Cuentas por cobrar (deudas) — public/cuentas-por-cobrar.html ──
  //    (portalPool: lee el saldo a favor y guarda los recordatorios de cobranza)
  require('./modulos/cuentas-cobrar')({ app, authAdmin, mCxc, prodPool, portalPool });

  // ── Módulo Créditos (saldo a favor del cliente y de la empresa) — public/creditos.html ──
  require('./modulos/creditos')({ app, authAdmin, mSaldo, prodPool, portalPool });

  // ── Módulo Conciliación de pagos online (módulo aislado: conciliacion) ──
  require('./modulos/conciliacion')({ app, authAdmin, mConc, prodPool, VV });

  // ── Módulo Accesos (gestión de usuarios) ──
  require('./modulos/accesos')({
    app, authAdmin, requiereModulo, soloMaestro,
    prodPool, portalPool, JWT_SECRET, MODULOS_ADMIN, leerAdminsSecundarios
  });

  // ── Módulo Contabilidad (kardex + reporte de pagos + comprobantes SUNAT vs sistema) ──
  //    (portalPool: guarda los listados de SUNAT y sus marcas de "anotado")
  require('./modulos/contabilidad')({ app, authAdmin, requiereModulo, prodPool, portalPool, VV });

  // ── Módulo Facturación electrónica (emitir facturas/boletas/NC vía NubeFacT) ──
  //    Frontend en public/facturacion.html. El vendedor elige qué ventas facturar.
  //    Variables: NUBEFACT_RUTA_<empresa>, NUBEFACT_TOKEN_<empresa>, ERP_ESCRITURA_URL (opcional, cuenta portal_erp).
  require('./modulos/facturacion')({ app, authAdmin, requiereModulo, prodPool, portalPool, erpWritePool, grupos: modGestion });

  // ── Módulo Importaciones (costeo / landed cost) ──
  // Catálogo desde producción (Renzo, solo lectura); tasas/importaciones/memoria
  // en la base del portal; IA (Gemini) con la clave protegida en el servidor.
  modImportacion = require('./modulos/importacion')({ app, authAdmin, requiereModulo, prodPool, portalPool });

  // ── Módulo Recepción de mercadería (paso intermedio compra: almacén valida) ──
  modRecepciones = require('./modulos/recepciones')({ app, authAdmin, requiereModulo, prodPool, portalPool });

  // ── Módulo Seguimiento (trackings de envíos + gestión de backorders) ──
  //    El maestro sube facturas (IA lee y traduce), asigna tracking y gestiona
  //    backorders; el supervisor con el módulo 'seguimiento' solo visualiza.
  modSeguimiento = require('./modulos/seguimiento')({ app, authAdmin, requiereModulo, prodPool, portalPool, recepciones: modRecepciones });

  // ── Kits canibalizados (recetas, costo/precio recomendado por pieza y cuadre físico) ──
  //    Pestaña 🧩 Kits dentro de Seguimiento (mismo permiso). Solo lectura sobre el ERP.
  modKits = require('./modulos/kits')({ app, authAdmin, requiereModulo, prodPool, portalPool });

  // ── Módulo Cotizador rápido (vendedores: buscador + precio mínimo FIFO) ──
  const modCotizador = require('./modulos/cotizador')({ app, authAdmin, requiereModulo, prodPool });

  // ── Propuestas de reposición de consignación (Gestión de clientes → Propuestas; portal → Propuestas) ──
  //    Usa el catálogo del cotizador (stock propio) y el login del portal del cliente.
  modPropuestas = require('./modulos/propuestas-consignacion')({ app, authAdmin, requiereModulo, prodPool, portalPool,
    authCliente: modPortal.authCliente, catalogo: modCotizador.catalogo, grupos: modGestion, portal: modPortal });

  // ── Catálogo B2B para las tiendas (Gestión de clientes → Catálogo; portal → Catálogo) ──
  //    Marcas habilitadas a mano, % desde el PVP por marca y por categoría; pedidos por WhatsApp + correo.
  modCatalogoB2B = require('./modulos/catalogo-cliente')({ app, authAdmin, requiereModulo, prodPool, portalPool, promos: modPromos,
    authCliente: modPortal.authCliente, catalogo: modCotizador.catalogo, grupos: modGestion, portal: modPortal });
  // Precio de consignación para la tienda: % del Catálogo B2B (o 15 %) con piso de costo de Promociones
  if (modPortal.usarPrecios && modCatalogoB2B.descuentosConsignacion && modPromos && modPromos.costosPiso)
    modPortal.usarPrecios({ descuentos: modCatalogoB2B.descuentosConsignacion, costos: modPromos.costosPiso });

  // Precio importado: calculadora de pedidos especiales a tiendas online (reemplaza la hoja de Google)
  require('./modulos/precio-importado')({ app, authAdmin, requiereModulo, prodPool, VV, catalogo: modCotizador.catalogo,
    buscarInternet: modCotizador._test && modCotizador._test.buscarInternet });

  // ── Módulo Asistencia (entrada/salida del personal) — public/asistencia.html ──
  //    Todos los usuarios marcan su jornada; el módulo 'asistencia' da acceso al control.
  modAsistencia = require('./modulos/asistencia')({ app, authAdmin, requiereModulo, prodPool, portalPool, leerAdminsSecundarios });

  // ── Módulo Bikes a pedido (bikes.kuranko.pe) — public/bikes.html (tienda) + public/bikes-admin.html (panel) ──
  modBikes = require('./modulos/bikes')({ app, authAdmin, requiereModulo, portalPool });

  // ── Módulo Sincronización web ──
  modSync = require('./modulos/sincronizacion')({ app, authAdmin, requiereModulo, prodPool, portalPool });

  // ── Módulo Auditoría de catálogo + chequeo de empresa en ventas ──
  //    Frontend propio en public/auditoria.html (iframe dentro del panel).
  modAuditoria = require('./modulos/auditoria')({ app, authAdmin, requiereModulo, prodPool, portalPool, erpWritePool });

  // ── Módulo Creador WooCommerce (permiso 'woo_creador'): lista de precios de una marca →
  //    Excel con la plantilla CREACIÓN PRODUCTOS WOOCOMMERCE. Frontend: public/woo-creador.html (iframe).
  require('./modulos/woo-creador')({ app, authAdmin, requiereModulo, prodPool, portalPool });
  const rango = (desde, hasta, campo='s.created_at') =>
    desde && hasta ? `AND ${campo} BETWEEN '${desde}' AND '${hasta} 23:59:59'` : '';

  // ── RESUMEN / KPIs ──

  // ── INVENTARIO ──

  // ── ANÁLISIS DE CAPITAL INMOVILIZADO (Inventario) ──
  // Solo stock, capital y rotación. NO incluye márgenes ni ganancias:
  // esta pestaña la ve el supervisor y esos datos son de Rentabilidad.



  // ── CLIENTES ──



  // ── CLIENTES QUE DEBEN (cuentas por cobrar) ──



  // Envío de correos de cobranza a deudores seleccionados (con CC a info@kuranko.pe)



  // Pagos del sistema agrupados por empresa + código de método (para conciliar con el Sheet)


  // ── PAGOS Y CAJA ──

  app.get('/api/cierres-caja', authAdmin, mCaja, async (req, res) => {
    const { desde, hasta } = req.query;
    const f = desde && hasta ? `WHERE closure_date BETWEEN '${desde}' AND '${hasta}'`
      : `WHERE closure_date >= DATE_SUB(NOW(), INTERVAL 30 DAY)`;
    try {
      const [rows] = await prodPool.query(`
        SELECT id, closure_date, status, total_general, totals, notes
        FROM cash_closures ${f} ORDER BY closure_date DESC LIMIT 30`);
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

})();

// ─── Health ──────────────────────────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ ok: true, servicio: 'portal-b2b' }));

const PORT = process.env.PORT || 3000;
// Express 4 no captura errores de rutas async: sin esto, una promesa rechazada en
// cualquier módulo tumba el proceso y Railway responde "Application failed to respond"
// a todos los clientes (en el portal se veía solo "Error"). Se registra y el servidor sigue.
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e && e.stack || e));

const server = app.listen(PORT, async () => {
  console.log(`Portal B2B en puerto ${PORT}`);
  // Preparar tablas una vez al arrancar (evita que el primer login pague la espera)
  try {
    if (modGestion && modGestion.prepararTablas) await modGestion.prepararTablas();
    if (modPropuestas && modPropuestas.prepararTablas) await modPropuestas.prepararTablas();
    if (modPortal && modPortal.prepararTablas) await modPortal.prepararTablas();
    if (modCatalogoB2B && modCatalogoB2B.prepararTablas) await modCatalogoB2B.prepararTablas();
    if (modAuditoria && modAuditoria.prepararTablas) await modAuditoria.prepararTablas();
    if (modImportacion && modImportacion.prepararTablas) await modImportacion.prepararTablas();
    if (modRecepciones && modRecepciones.prepararTablas) await modRecepciones.prepararTablas();
    if (modSeguimiento && modSeguimiento.prepararTablas) await modSeguimiento.prepararTablas();
    if (modKits && modKits.prepararTablas) await modKits.prepararTablas();
    if (modAsistencia && modAsistencia.prepararTablas) await modAsistencia.prepararTablas();
    if (modBikes && modBikes.prepararTablas) await modBikes.prepararTablas();
    if (modConteo && modConteo.prepararTablas) await modConteo.prepararTablas();
    console.log('Tablas del portal listas.');
  } catch (e) { console.error('No se pudieron preparar las tablas al arrancar:', e.message); }
  // Campañas de oferta: tablas + revisión automática (inicia/termina campañas y devuelve precios)
  try { if (modPromos && modPromos.prepararTablas) await modPromos.prepararTablas(); }
  catch (e) { console.error('[promociones] no se pudieron preparar las tablas:', e.message); }
});

// Railway reutiliza conexiones hacia el servidor (keep-alive). Node las cierra a los 5 s
// de inactividad; si el proxy manda una petición justo sobre una conexión que se está
// cerrando, llega cortada ("Error: Parse Error" en los logs) y el cliente recibe un 502.
// Los GET el proxy los reintenta, los POST no: por eso fallaba "Reportar venta".
// Se mantiene la conexión abierta más tiempo que el proxy.
server.keepAliveTimeout = 120000;
server.headersTimeout = 121000;
server.on('clientError', (err, socket) => {
  console.error('[http] petición cortada:', err.code || err.message, 'bytes:', err.bytesParsed || 0);
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

