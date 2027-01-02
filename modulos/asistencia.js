// ═══════════════════════════════════════════════════════════════════════════
//  MÓDULO: Asistencia (control de llegada y salida del personal)
//
//  Cómo marca el trabajador:
//    Entra al panel con su usuario de siempre (ADMIN2, ADMIN3…) → botón
//    "Iniciar jornada" / "Terminar jornada". Una sola marca de entrada y una de
//    salida por día. La hora SIEMPRE es la del servidor (no la del celular).
//
//  Cómo se valida que esté en el local (sin rastreo, sin gastar batería):
//    1) IP: si se conecta desde el internet del local (PC o celular en el Wi-Fi)
//       → válida al instante, sin pedir GPS.
//    2) GPS: si no, se pide la ubicación SOLO en el momento de marcar y se
//       compara con el radio de la sede.
//    3) Equipo: cada trabajador puede tener hasta 2 equipos registrados (p. ej.
//       la PC del local y su celular). Uno nuevo → la marca queda "observada".
//    Si algo no cuadra, la marca NO se bloquea: se guarda como "observada" para
//    que el administrador la apruebe o rechace.
//
//  Celular de empresa (opcional, el trabajador no hace nada): una app de
//  automatización (Automate/Tasker) con geocerca llama a /api/asistencia/geo
//  al salir o volver al local. El reporte muestra "Fuera del local 11:20–12:40".
//
//  Horario por día (p. ej. lun–vie 09:00–18:00 y sábado 09:00–13:00) y SALDO
//  DE HORAS: si llega 30 min tarde y se queda 30 min más, queda compensado. Lo
//  que falte o sobre en la semana se cuadra normalmente el sábado (el reporte
//  sugiere a qué hora salir). El saldo se cuenta por mes.
//
//  Ubicación periódica (opcional, celular de empresa): la app envía su posición
//  cada ~10 min SOLO dentro de la jornada (el servidor descarta lo de fuera de
//  horario). Con eso el reporte arma la línea de tiempo del día: en el local /
//  fuera / sin señal, y un mapa con el recorrido.
//
//  Feriados: los días marcados como feriado no cuentan como falta ni exigen
//  horas; si trabaja ese día, todo lo trabajado va a su saldo a favor. Se
//  precargan los feriados nacionales de Perú (2026 y 2027) y se editan en Ajustes.
//
//  Modo "solo computadoras autorizadas" (Sedes): si está activo, únicamente se
//  puede marcar desde los equipos que el administrador autorizó (p. ej. la PC de
//  la tienda). Desde cualquier otro dispositivo la marca se rechaza con
//  "Error de validación, prueba en otro dispositivo.".
//
//  Ausencias justificadas (descanso médico, permiso, vacaciones…): por días
//  completos o por unas horas. No son falta y no hay que compensarlas: el día
//  completo no se exige; las horas justificadas cancelan la deuda de ese día y
//  la tardanza no cuenta.
//
//  Vacaciones (MYPE 15 días o régimen general 30, por año de servicio desde la
//  fecha de ingreso): se cuentan en días CALENDARIO. Con horario lun–sáb, 15 días
//  seguidos = 11 de lun–vie + 2 sábados + 2 domingos. Si las toma por partes, no
//  puede usar más días de lun–vie que esa cuota (le tocan sus sábados) y los
//  domingos incluidos se descuentan solos. Se registran como ausencia "Vacaciones".
//
//  Control cruzado (pasivo): lee del sistema principal (solo lectura) la primera
//  y la última acción de cada usuario en el día (ventas, movimientos de stock…)
//  para comparar "marcó a las 8:55" con "empezó a trabajar a las 9:30".
//
//  Datos en la base del PORTAL (tablas asist_*). El ERP solo se lee.
// ═══════════════════════════════════════════════════════════════════════════

const { nombreTrazable, cabeceraExcel } = require('./comunes');

// Lima no tiene horario de verano: UTC-5 fijo.
const OFFSET_LIMA_MS = 5 * 3600 * 1000;
const MAX_EQUIPOS = 3;
const MAX_DIAS_REPORTE = 93;
const MIN_FUERA = 5;
const GAP_SENAL_MIN = 30;     // con ubicación periódica: más de 30 min sin datos = "sin señal"
const MARGEN_UBIC_MIN = 60;
const TIPOS_JUST = { medico: 'Descanso médico', permiso: 'Permiso', vacaciones: 'Vacaciones', licencia: 'Licencia', otro: 'Justificado' };
// Feriados nacionales de Perú (Ley 31301 y modificatorias). Se precargan una vez.
const FERIADOS_PERU = [
  ['2026-01-01', 'Año Nuevo'], ['2026-04-02', 'Jueves Santo'], ['2026-04-03', 'Viernes Santo'], ['2026-05-01', 'Día del Trabajo'],
  ['2026-06-07', 'Batalla de Arica y Día de la Bandera'], ['2026-06-29', 'San Pedro y San Pablo'], ['2026-07-23', 'Día de la Fuerza Aérea del Perú'],
  ['2026-07-28', 'Fiestas Patrias'], ['2026-07-29', 'Fiestas Patrias'], ['2026-08-06', 'Batalla de Junín'], ['2026-08-30', 'Santa Rosa de Lima'],
  ['2026-10-08', 'Combate de Angamos'], ['2026-11-01', 'Día de Todos los Santos'], ['2026-12-08', 'Inmaculada Concepción'],
  ['2026-12-09', 'Batalla de Ayacucho'], ['2026-12-25', 'Navidad'],
  ['2027-01-01', 'Año Nuevo'], ['2027-03-25', 'Jueves Santo'], ['2027-03-26', 'Viernes Santo'], ['2027-05-01', 'Día del Trabajo'],
  ['2027-06-07', 'Batalla de Arica y Día de la Bandera'], ['2027-06-29', 'San Pedro y San Pablo'], ['2027-07-23', 'Día de la Fuerza Aérea del Perú'],
  ['2027-07-28', 'Fiestas Patrias'], ['2027-07-29', 'Fiestas Patrias'], ['2027-08-06', 'Batalla de Junín'], ['2027-08-30', 'Santa Rosa de Lima'],
  ['2027-10-08', 'Combate de Angamos'], ['2027-11-01', 'Día de Todos los Santos'], ['2027-12-08', 'Inmaculada Concepción'],
  ['2027-12-09', 'Batalla de Ayacucho'], ['2027-12-25', 'Navidad']
];   // la ubicación periódica solo se guarda dentro de la jornada (± margen)          // salidas más cortas se ignoran (rebote del GPS en el borde)

// ── Fechas / horas ─────────────────────────────────────────────────────────
const p2 = n => String(n).padStart(2, '0');
const fechaLimaDe = d => new Date(d.getTime() - OFFSET_LIMA_MS).toISOString().slice(0, 10);
const horaLimaDe = d => new Date(d.getTime() - OFFSET_LIMA_MS).toISOString().slice(11, 16);
const utcSql = d => d.toISOString().slice(0, 19).replace('T', ' ');
const deUtcSql = s => s ? new Date(String(s).replace(' ', 'T') + 'Z') : null;
const sumarDias = (f, n) => { const d = new Date(f + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diaSemana = f => { const w = new Date(f + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; }; // 1=lun … 7=dom
const fechaValida = f => /^\d{4}-\d{2}-\d{2}$/.test(f || '') && !isNaN(new Date(f + 'T00:00:00Z'));
const horaValida = h => /^([01]\d|2[0-3]):[0-5]\d$/.test(h || '');
const aMin = h => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
// Minutos del día (hora Lima) de un instante
const minDelDia = d => { const x = new Date(d.getTime() - OFFSET_LIMA_MS); return x.getUTCHours() * 60 + x.getUTCMinutes(); };

// Distancia en metros entre dos coordenadas (fórmula de haversine)
function distanciaM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

// IP real del cliente. Railway agrega la IP de quien se conecta al FINAL de
// X-Forwarded-For; tomamos la última para que nadie la falsifique enviando la
// cabecera a mano. (El botón "Usar mi IP actual" muestra lo que ve el servidor.)
function ipCliente(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  let ip = xff.length ? xff[xff.length - 1] : (req.socket && req.socket.remoteAddress) || '';
  return ip.replace(/^::ffff:/, '');
}

const listaIps = s => String(s || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
const listaDias = s => String(s || '').split(',').map(Number).filter(n => n >= 1 && n <= 7);
// Observaciones técnicas → frase entendible (también para marcas antiguas ya guardadas)
function explicarMotivo(m) {
  const t = String(m || '').trim(); let x;
  if (!t) return null;
  if (/corregida manualmente|marca manual/i.test(t)) return 'Hora puesta o corregida a mano por el administrador';
  if (t === 'Equipo no registrado') return 'Marcó desde un equipo que no es su celular ni su PC habituales';
  if (t === 'Equipo sin identificar') return 'No se pudo reconocer el equipo desde el que marcó';
  if ((x = t.match(/^Sin ubicación: (.*)$/i)) || t === 'Sin ubicación') {
    const c = x ? x[1] : '';
    const por = /denegado/i.test(c) ? 'no permitió compartir su ubicación' : /tiempo/i.test(c) ? 'el GPS no respondió a tiempo' : 'no se pudo obtener su ubicación';
    return 'No se pudo comprobar que estaba en el local: no estaba conectado al internet de la tienda y ' + por;
  }
  if ((x = t.match(/^Fuera del local: a (\d+) m de (.*)$/i))) return `Marcó a ${x[1]} m de ${x[2]} (fuera del local)`;
  if ((x = t.match(/^GPS impreciso \(±(\d+) m\)$/i))) return `Su ubicación era poco precisa (±${x[1]} m)`;
  return t;
}
const explicarMotivos = s => [...new Set(String(s || '').split(' · ').map(explicarMotivo).filter(Boolean))];

const recortar = (s, n) => String(s == null ? '' : s).trim().slice(0, n);

module.exports = function registrarAsistencia({
  app, authAdmin, requiereModulo, prodPool, portalPool, leerAdminsSecundarios
}) {
  const mAsis = requiereModulo('asistencia');
  const quien = req => (req.admin && req.admin.usuario) || 'admin';
  const puedeControlar = a => !!(a && (a.maestro || (Array.isArray(a.modulos) && a.modulos.includes('asistencia'))));

  // ── Tablas (una sola vez por arranque) ───────────────────────────────────
  let _tablas = null;
  function asegurarTablas() {
    if (!_tablas) _tablas = crearTablas().catch(e => { _tablas = null; throw e; });
    return _tablas;
  }
  async function crearTablas() {
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_config (
        id TINYINT PRIMARY KEY,
        hora_entrada CHAR(5) NOT NULL DEFAULT '09:00',
        hora_salida CHAR(5) NOT NULL DEFAULT '18:00',
        dias VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5,6',
        tolerancia_min INT NOT NULL DEFAULT 10,
        precision_max_m INT NOT NULL DEFAULT 150,
        min_jornada_min INT NOT NULL DEFAULT 30,
        prod_tz VARCHAR(6) NOT NULL DEFAULT '+00:00'
      )`);
    await portalPool.query(`INSERT IGNORE INTO asist_config (id) VALUES (1)`);
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_sedes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        nombre VARCHAR(100) NOT NULL,
        lat DECIMAL(10,7) NULL,
        lng DECIMAL(10,7) NULL,
        radio_m INT NOT NULL DEFAULT 100,
        ips VARCHAR(500) NOT NULL DEFAULT '',
        activo TINYINT NOT NULL DEFAULT 1
      )`);
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_personal (
        usuario VARCHAR(80) PRIMARY KEY,
        nombre VARCHAR(120) NULL,
        controlar TINYINT NOT NULL DEFAULT 1,
        hora_entrada CHAR(5) NULL,
        hora_salida CHAR(5) NULL,
        dias VARCHAR(20) NULL,
        prod_user_id BIGINT NULL,
        equipos TEXT NULL,
        creado DATE NULL,
        geo_token VARCHAR(48) NULL,
        UNIQUE KEY uq_geo (geo_token)
      )`);
    // Horario por día (JSON {"1":["09:00","18:00"],…,"6":["09:00","13:00"]})
    for (const t of ['asist_config', 'asist_personal'])
      try { await portalPool.query(`ALTER TABLE ${t} ADD COLUMN horario_json TEXT NULL`); } catch (e) { /* ya existe */ }
    // Feriados (se precargan los nacionales una sola vez; luego los maneja el administrador)
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_ajustes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        usuario VARCHAR(80) NOT NULL,
        fecha DATE NOT NULL,
        minutos INT NOT NULL,
        nota VARCHAR(300) NULL,
        creado_por VARCHAR(80) NULL,
        KEY ix_usu (usuario)
      )`);
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_justificaciones (
        id INT AUTO_INCREMENT PRIMARY KEY,
        usuario VARCHAR(80) NOT NULL,
        desde DATE NOT NULL,
        hasta DATE NOT NULL,
        tipo VARCHAR(20) NOT NULL,
        minutos INT NULL,
        nota VARCHAR(300) NULL,
        creado_por VARCHAR(80) NULL,
        creado_ts DATETIME NULL,
        KEY ix_usu (usuario, desde, hasta)
      )`);
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_feriados (
        fecha DATE PRIMARY KEY,
        nombre VARCHAR(120) NOT NULL,
        creado_por VARCHAR(80) NULL
      )`);
    try { await portalPool.query(`ALTER TABLE asist_config ADD COLUMN feriados_ini TINYINT NOT NULL DEFAULT 0`); } catch (e) { /* ya existe */ }
    // Solo marcar desde equipos autorizados (lista global, p. ej. la PC de la tienda)
    try { await portalPool.query(`ALTER TABLE asist_config ADD COLUMN solo_equipos TINYINT NOT NULL DEFAULT 0, ADD COLUMN equipos_marcado TEXT NULL`); } catch (e) { /* ya existen */ }
    // Vacaciones: días por año (15 MYPE / 30 general), fecha de ingreso y días ya tomados antes del sistema
    try { await portalPool.query(`ALTER TABLE asist_config ADD COLUMN vac_dias INT NOT NULL DEFAULT 15`); } catch (e) { /* ya existe */ }
    try { await portalPool.query(`ALTER TABLE asist_personal ADD COLUMN fecha_ingreso DATE NULL, ADD COLUMN vac_previas INT NOT NULL DEFAULT 0`); } catch (e) { /* ya existen */ }
    const [[ini]] = await portalPool.query(`SELECT feriados_ini FROM asist_config WHERE id=1`);
    if (ini && !ini.feriados_ini) {
      for (const [f, n] of FERIADOS_PERU) await portalPool.query(`INSERT IGNORE INTO asist_feriados (fecha, nombre, creado_por) VALUES (?,?,'precarga')`, [f, n]);
      await portalPool.query(`UPDATE asist_config SET feriados_ini=1 WHERE id=1`);
    }
    // Para quien ya tenía la tabla creada (versión anterior del módulo)
    try { await portalPool.query(`ALTER TABLE asist_personal ADD COLUMN geo_token VARCHAR(48) NULL, ADD UNIQUE KEY uq_geo (geo_token)`); } catch (e) { /* ya existe */ }
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_geo (
        id INT AUTO_INCREMENT PRIMARY KEY,
        usuario VARCHAR(80) NOT NULL,
        ts DATETIME NOT NULL,
        evento VARCHAR(8) NOT NULL,
        ip VARCHAR(64) NULL,
        KEY ix_usu_ts (usuario, ts)
      )`);
    // Ubicación periódica: coordenadas en cada aviso
    try {
      await portalPool.query(`ALTER TABLE asist_geo ADD COLUMN lat DECIMAL(10,7) NULL, ADD COLUMN lng DECIMAL(10,7) NULL,
        ADD COLUMN precision_m INT NULL, ADD COLUMN distancia_m INT NULL, ADD COLUMN sede_id INT NULL,
        ADD COLUMN dentro TINYINT NULL, ADD COLUMN simulada TINYINT NULL`);
    } catch (e) { /* ya existen */ }
    await portalPool.query(`
      CREATE TABLE IF NOT EXISTS asist_marcas (
        id INT AUTO_INCREMENT PRIMARY KEY,
        usuario VARCHAR(80) NOT NULL,
        fecha DATE NOT NULL,
        tipo VARCHAR(8) NOT NULL,
        ts DATETIME NOT NULL,
        metodo VARCHAR(10) NOT NULL,
        sede_id INT NULL,
        lat DECIMAL(10,7) NULL,
        lng DECIMAL(10,7) NULL,
        precision_m INT NULL,
        distancia_m INT NULL,
        ip VARCHAR(64) NULL,
        equipo VARCHAR(64) NULL,
        agente VARCHAR(200) NULL,
        estado VARCHAR(12) NOT NULL DEFAULT 'ok',
        motivos VARCHAR(400) NULL,
        nota_trabajador VARCHAR(300) NULL,
        revisado_por VARCHAR(80) NULL,
        revisado_ts DATETIME NULL,
        nota_revision VARCHAR(300) NULL,
        creado_por VARCHAR(80) NULL,
        UNIQUE KEY uq_dia (usuario, fecha, tipo),
        KEY ix_fecha (fecha),
        KEY ix_estado (estado)
      )`);
  }

  async function leerConfig() {
    const [[c]] = await portalPool.query(`SELECT * FROM asist_config WHERE id=1`);
    return c;
  }
  async function leerSedes(soloActivas = true) {
    const [r] = await portalPool.query(`SELECT * FROM asist_sedes ${soloActivas ? 'WHERE activo=1' : ''} ORDER BY nombre`);
    return r.map(s => ({ ...s, lat: s.lat == null ? null : Number(s.lat), lng: s.lng == null ? null : Number(s.lng), ips: listaIps(s.ips) }));
  }
  const ERROR_EQUIPO = 'Error de validación, prueba en otro dispositivo.';
  const equipoValido = x => /^[A-Za-z0-9-]{8,64}$/.test(x || '') ? x : null;
  const parsearEquipos = t => { try { const a = JSON.parse(t || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

  // Ficha del trabajador (se crea sola la primera vez que la necesita)
  // (el maestro se crea SIN control: es el dueño, no aparece como falta)
  async function fichaDe(usuario, controlar = 1) {
    await portalPool.query(`INSERT IGNORE INTO asist_personal (usuario, nombre, controlar, creado) VALUES (?, ?, ?, ?)`, [usuario, usuario, controlar ? 1 : 0, fechaLimaDe(new Date())]);
    const [[p]] = await portalPool.query(`SELECT * FROM asist_personal WHERE usuario=?`, [usuario]);
    return p;
  }
  // Agrega a la lista a todos los usuarios secundarios definidos en Railway
  async function sincronizarPersonal() {
    const sec = (leerAdminsSecundarios ? leerAdminsSecundarios() : []).map(a => a.usuario);
    for (const u of sec) await portalPool.query(`INSERT IGNORE INTO asist_personal (usuario, nombre, creado) VALUES (?, ?, ?)`, [u, u, fechaLimaDe(new Date())]);
    return new Set(sec);
  }
  // Horario por día de la semana: { 1: {entrada, salida}, …, 6: {…} } (día ausente = no laborable)
  function parsearHorario(txt) {
    let o; try { o = JSON.parse(txt || 'null'); } catch (e) { return null; }
    if (!o || typeof o !== 'object') return null;
    const h = {};
    for (let d = 1; d <= 7; d++) {
      const v = o[d];
      if (Array.isArray(v) && horaValida(v[0]) && horaValida(v[1]) && aMin(v[1]) > aMin(v[0])) h[d] = { entrada: v[0], salida: v[1] };
    }
    return Object.keys(h).length ? h : null;
  }
  const horarioSimple = (ent, sal, dias) => { const h = {}; listaDias(dias).forEach(d => { h[d] = { entrada: ent, salida: sal }; }); return h; };
  const horarioGeneral = c => parsearHorario(c.horario_json) || horarioSimple(c.hora_entrada, c.hora_salida, c.dias);
  // Propio si lo tiene; si no, el general (compatible con la versión anterior: entrada/salida/días sueltos)
  function horarioPropio(p, c) {
    const j = parsearHorario(p.horario_json);
    if (j) return j;
    if (p.hora_entrada || p.hora_salida || p.dias) {
      const g = horarioGeneral(c), g1 = g[1] || Object.values(g)[0] || { entrada: c.hora_entrada, salida: c.hora_salida };
      return horarioSimple(p.hora_entrada || g1.entrada, p.hora_salida || g1.salida, p.dias || Object.keys(g).join(','));
    }
    return null;
  }
  const horarioDe = (p, c) => horarioPropio(p, c) || horarioGeneral(c);
  const aJson = h => JSON.stringify(Object.fromEntries(Object.entries(h).map(([d, v]) => [d, [v.entrada, v.salida]])));
  // Valida lo que manda la pantalla: { "1": ["09:00","18:00"], … }
  function horarioDeBody(o) {
    if (!o || typeof o !== 'object') return null;
    const h = {};
    for (const [d, v] of Object.entries(o)) {
      const n = Number(d);
      if (!(n >= 1 && n <= 7) || !Array.isArray(v)) continue;
      if (!horaValida(v[0]) || !horaValida(v[1])) throw new Error('Hora inválida (usa HH:MM)');
      if (aMin(v[1]) <= aMin(v[0])) throw new Error('La salida debe ser después de la entrada');
      h[n] = { entrada: v[0], salida: v[1] };
    }
    return Object.keys(h).length ? h : null;
  }
  const minEsperados = hd => hd ? aMin(hd.salida) - aMin(hd.entrada) : 0;
  const lunesDe = f => sumarDias(f, 1 - diaSemana(f));

  // Saldo de horas de la semana y del mes en curso (+ sugerencia para el sábado)
  async function saldosActuales(usuario = null) {
    const hoy = fechaLimaDe(new Date());
    const lunes = lunesDe(hoy), mes1 = hoy.slice(0, 8) + '01';
    const r = await construirResumen(lunes < mes1 ? lunes : mes1, hoy, { usuario, conActividad: false });
    const ferSab = await feriadosEntre(sumarDias(lunes, 5), sumarDias(lunes, 5));
    const out = {};
    r.totales.forEach(t => { out[t.usuario] = { usuario: t.usuario, nombre: t.nombre, semana: 0, mes: 0, dias_semana: 0 }; });
    // Deuda acumulada: saldo de cada mes desde que empezó el control (máx. 12 meses) + ajustes ("saldar")
    const mesAntIni = sumarDias(mes1, -1).slice(0, 8) + '01';
    const [[mc]] = await portalPool.query(
      `SELECT DATE_FORMAT(MIN(creado),'%Y-%m-%d') AS c FROM asist_personal WHERE controlar=1 ${usuario ? 'AND usuario=?' : ''}`, usuario ? [usuario] : []);
    let ini = (mc && mc.c) || mesAntIni;
    const tope = sumarDias(mes1, -366).slice(0, 8) + '01';
    if (ini < tope) ini = tope;
    if (ini > mesAntIni) ini = mesAntIni;
    const ra = ini < mes1 ? await construirResumen(ini, sumarDias(mes1, -1), { usuario, conActividad: false }) : { filas: [], totales: [] };
    const porMes = {};
    ra.filas.forEach(f => { if (f.saldo == null) return; const k = f.usuario + '|' + f.fecha.slice(0, 7); porMes[k] = (porMes[k] || 0) + f.saldo; });
    const [aj] = await portalPool.query(
      `SELECT usuario, SUM(minutos) AS m, MAX(DATE_FORMAT(fecha,'%Y-%m-%d')) AS ult FROM asist_ajustes ${usuario ? 'WHERE usuario=?' : ''} GROUP BY usuario`, usuario ? [usuario] : []);
    const ajDe = {}; aj.forEach(x => { ajDe[x.usuario] = { m: Number(x.m) || 0, ult: x.ult }; });
    const ant = {}; ra.totales.forEach(t => { ant[t.usuario] = { saldo: porMes[t.usuario + '|' + mesAntIni.slice(0, 7)] ?? null }; });
    r.filas.forEach(f => {
      if (f.saldo == null) return;
      const o = out[f.usuario]; if (!o) return;
      if (f.fecha >= lunes) { o.semana += f.saldo; o.dias_semana++; if (f.dia !== 6) o.semana_lv = (o.semana_lv || 0) + f.saldo; }
      if (f.fecha >= mes1) o.mes += f.saldo;
    });
    Object.values(out).forEach(o => {
      const a = ant[o.usuario]; o.mes_anterior = a ? a.saldo : null; o.mes_anterior_nombre = mesAntIni.slice(0, 7);
      // Meses con saldo (los anteriores + el actual) y total
      o.meses = Object.keys(porMes).filter(k => k.startsWith(o.usuario + '|')).sort().map(k => ({ mes: k.split('|')[1], saldo: porMes[k] }))
        .filter(x => x.saldo !== 0);
      if (o.mes) o.meses.push({ mes: mes1.slice(0, 7), saldo: o.mes, en_curso: true });
      o.ajustes = ajDe[o.usuario] ? ajDe[o.usuario].m : 0;
      o.ajuste_ult = ajDe[o.usuario] ? ajDe[o.usuario].ult : null;
      o.total = o.meses.reduce((x, m) => x + m.saldo, 0) + o.ajustes;
    });
    // Sábado de esta semana: a qué hora debería salir para cuadrar la semana
    const sab = sumarDias(lunes, 5);
    for (const t of r.totales) {
      const o = out[t.usuario], hs = r.horarios[t.usuario] || {};
      const hd = ferSab[sab] ? null : hs[6];
      if (hd && sab >= hoy) {
        const sug = aMin(hd.salida) - (o.semana_lv || 0); // debe (saldo negativo) → sale más tarde
        const fmt = m => p2(Math.floor(((m % 1440) + 1440) % 1440 / 60)) + ':' + p2(((m % 60) + 60) % 60);
        o.sabado = { fecha: sab, entrada: hd.entrada, salida_base: hd.salida, salida_sugerida: fmt(Math.max(aMin(hd.entrada), sug)) };
      }
    }
    return Object.values(out);
  }

  async function feriadosEntre(desde, hasta) {
    const [r] = await portalPool.query(`SELECT DATE_FORMAT(fecha,'%Y-%m-%d') AS f, nombre FROM asist_feriados WHERE fecha BETWEEN ? AND ?`, [desde, hasta]);
    const m = {}; r.forEach(x => { m[x.f] = x.nombre; }); return m;
  }

  async function marcasDelDia(usuario, fecha) {
    const [r] = await portalPool.query(
      `SELECT id, tipo, DATE_FORMAT(ts,'%Y-%m-%d %H:%i:%s') AS ts, metodo, estado, motivos, nota_trabajador
       FROM asist_marcas WHERE usuario=? AND fecha=?`, [usuario, fecha]);
    const out = {};
    r.forEach(m => { out[m.tipo] = { id: m.id, hora: horaLimaDe(deUtcSql(m.ts)), metodo: m.metodo, estado: m.estado, motivos: m.motivos || '', nota: m.nota_trabajador || '' }; });
    return out;
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  TRABAJADOR
  // ═════════════════════════════════════════════════════════════════════════

  // Estado de hoy: qué le toca marcar y si ya está en la red del local
  app.get('/api/asistencia/mi-estado', authAdmin, async (req, res) => {
    try {
      await asegurarTablas();
      const usuario = quien(req);
      const ahora = new Date();
      const hoy = fechaLimaDe(ahora);
      const esMaestro = !!(req.admin && req.admin.maestro);
      const [p, c, sedes, marcas] = await Promise.all([fichaDe(usuario, !esMaestro), leerConfig(), leerSedes(), marcasDelDia(usuario, hoy)]);
      const ip = ipCliente(req);
      const sedeIp = sedes.find(s => s.ips.includes(ip));
      let siguiente = null;
      if (p.controlar) siguiente = !marcas.entrada ? 'entrada' : (!marcas.salida ? 'salida' : null);
      res.json({
        usuario, nombre: p.nombre || usuario, controlar: !!p.controlar,
        maestro: !!(req.admin && req.admin.maestro), puede_controlar: puedeControlar(req.admin),
        hoy, servidor_ts: ahora.getTime(),
        entrada: marcas.entrada || null, salida: marcas.salida || null, siguiente,
        ...(await (async () => {
          const fer = (await feriadosEntre(hoy, hoy))[hoy] || null;
          const hd = fer ? null : (horarioDe(p, c)[diaSemana(hoy)] || null);
          return { horario: hd, laborable: !!hd, feriado: fer };
        })()),
        saldo: p.controlar ? ((await saldosActuales(usuario))[0] || null) : null,
        ip, ip_local: !!sedeIp, sede_ip: sedeIp ? sedeIp.nombre : null,
        solo_equipos: !!c.solo_equipos,
        equipo_autorizado: !!equipoValido(req.query.equipo) && parsearEquipos(c.equipos_marcado).some(x => x.id === req.query.equipo),
        hay_sedes: sedes.length > 0
      });
    } catch (e) { res.status(500).json({ error: 'Error al leer tu estado: ' + e.message }); }
  });

  // Marcar entrada o salida (el servidor decide cuál toca)
  app.post('/api/asistencia/marcar', authAdmin, async (req, res) => {
    try {
      await asegurarTablas();
      const usuario = quien(req);
      const ahora = new Date();
      const hoy = fechaLimaDe(ahora);
      const [p, c, sedes, marcas] = await Promise.all([fichaDe(usuario, !(req.admin && req.admin.maestro)), leerConfig(), leerSedes(), marcasDelDia(usuario, hoy)]);
      if (!p.controlar) return res.status(400).json({ error: 'Tu usuario no tiene control de asistencia.' });

      // Modo "solo computadoras autorizadas": cualquier otro dispositivo se rechaza
      const b0 = req.body || {};
      const soloEquipos = !!c.solo_equipos;
      if (soloEquipos) {
        const eq = equipoValido(b0.equipo);
        if (!eq || !parsearEquipos(c.equipos_marcado).some(x => x.id === eq))
          return res.status(403).json({ error: ERROR_EQUIPO, codigo: 'equipo_no_autorizado' });
      }
      // Una computadora autorizada de la tienda siempre vale (aunque cambie el wifi/IP y aunque
      // el modo "solo computadoras" esté apagado): no pide GPS ni queda observada por el equipo.
      const pcTienda = soloEquipos || (!!equipoValido(b0.equipo) && parsearEquipos(c.equipos_marcado).some(x => x.id === b0.equipo));

      let tipo;
      if (!marcas.entrada) tipo = 'entrada';
      else if (!marcas.salida) {
        tipo = 'salida';
        const desde = new Date(hoy + 'T' + marcas.entrada.hora + ':00Z').getTime() + OFFSET_LIMA_MS;
        const mins = (ahora.getTime() - desde) / 60000;
        if (mins < c.min_jornada_min)
          return res.status(400).json({ error: `Marcaste tu entrada hace ${Math.max(0, Math.floor(mins))} min. La salida se habilita después de ${c.min_jornada_min} min.` });
      } else return res.status(400).json({ error: 'Ya registraste tu entrada y tu salida de hoy.' });

      const b = req.body || {};
      const motivos = [];
      const ip = ipCliente(req);
      let metodo = 'ninguno', sedeId = null, lat = null, lng = null, prec = null, dist = null;

      // 1) Red del local
      const sedeIp = sedes.find(s => s.ips.includes(ip));
      if (sedeIp) { metodo = 'ip'; sedeId = sedeIp.id; }
      // Equipo autorizado: ya prueba que está en la tienda (no se pide GPS ni se observa)
      if (pcTienda && !sedeIp) { metodo = 'equipo'; sedeId = sedes[0] ? sedes[0].id : null; }

      // 2) GPS (se guarda siempre que venga, aunque la IP ya valide)
      const g = b.gps;
      if (pcTienda) { /* computadora autorizada de la tienda: no hace falta GPS */ }
      else if (g && isFinite(g.lat) && isFinite(g.lng) && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180) {
        lat = Number(g.lat); lng = Number(g.lng); prec = isFinite(g.precision) ? Math.round(g.precision) : null;
        const conCoord = sedes.filter(s => s.lat != null && s.lng != null);
        let cerca = null;
        conCoord.forEach(s => { const d = distanciaM(lat, lng, s.lat, s.lng); if (!cerca || d < cerca.d) cerca = { s, d }; });
        if (cerca) dist = cerca.d;
        if (!sedeIp) {
          metodo = 'gps';
          if (cerca) {
            sedeId = cerca.s.id;
            if (prec != null && prec > c.precision_max_m) motivos.push(`GPS impreciso (±${prec} m)`);
            if (cerca.d > cerca.s.radio_m) motivos.push(`Fuera del local: a ${cerca.d} m de ${cerca.s.nombre}`);
          }
        }
      } else if (!sedeIp && sedes.length) {
        motivos.push(b.gps_error ? 'Sin ubicación: ' + recortar(b.gps_error, 80) : 'Sin ubicación');
      }

      // 3) Equipo registrado (en modo "solo computadoras autorizadas" ya se validó arriba)
      const equipo = equipoValido(b.equipo);
      const equipos = parsearEquipos(p.equipos);
      if (pcTienda) { /* equipo compartido de la tienda: no se liga al trabajador */ }
      else if (!equipo) motivos.push('Equipo sin identificar');
      else if (!equipos.some(e => e.id === equipo)) {
        if (equipos.length < MAX_EQUIPOS) {
          equipos.push({ id: equipo, etiqueta: recortar(b.equipo_nombre, 60) || 'Equipo ' + (equipos.length + 1), desde: hoy });
          await portalPool.query(`UPDATE asist_personal SET equipos=? WHERE usuario=?`, [JSON.stringify(equipos), usuario]);
        } else motivos.push('Equipo no registrado');
      }

      const estado = motivos.length ? 'observada' : 'ok';
      try {
        const [r] = await portalPool.query(
          `INSERT INTO asist_marcas (usuario, fecha, tipo, ts, metodo, sede_id, lat, lng, precision_m, distancia_m, ip, equipo, agente, estado, motivos, creado_por)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [usuario, hoy, tipo, utcSql(ahora), metodo, sedeId, lat, lng, prec, dist, ip, equipo,
            recortar(req.headers['user-agent'], 200), estado, motivos.join(' · ') || null, usuario]);
        res.json({ ok: true, id: r.insertId, tipo, hora: horaLimaDe(ahora), estado, motivos, metodo });
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Esa marca ya estaba registrada.' });
        throw e;
      }
    } catch (e) { res.status(500).json({ error: 'No se pudo registrar la marca: ' + e.message }); }
  });

  // El trabajador explica una marca observada de hoy
  app.post('/api/asistencia/nota', authAdmin, async (req, res) => {
    try {
      await asegurarTablas();
      const { id, nota } = req.body || {};
      const [r] = await portalPool.query(
        `UPDATE asist_marcas SET nota_trabajador=? WHERE id=? AND usuario=? AND fecha=?`,
        [recortar(nota, 300) || null, Number(id) || 0, quien(req), fechaLimaDe(new Date())]);
      if (!r.affectedRows) return res.status(404).json({ error: 'Marca no encontrada' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Geocerca del celular de empresa ──
  // La app del celular llama a esta URL al salir / volver al local:
  //   /api/asistencia/geo?k=CLAVE&e=salida   |   &e=entrada   |   &e=latido
  // La clave identifica al trabajador (se genera en Personal). Sin login.
  app.all('/api/asistencia/geo', async (req, res) => {
    try {
      await asegurarTablas();
      const q = { ...(req.query || {}), ...(typeof req.body === 'object' ? req.body : {}) };
      // Tolerante a espacios, mayúsculas o signos pegados al copiar el link
      const k = String(q.k || '').toLowerCase().replace(/[^a-f0-9]/g, '');
      const eTxt = String(q.e || q['amp;e'] || '').toLowerCase().replace(/[^a-z]/g, '');
      const e = { salida: 'salida', sale: 'salida', out: 'salida', exit: 'salida',
        entrada: 'entrada', vuelve: 'entrada', in: 'entrada', enter: 'entrada', latido: 'latido', ping: 'latido',
        pos: 'pos', ubicacion: 'pos', ubic: 'pos', location: 'pos' }[eTxt];
      if (!k) return res.status(400).send('Falta la clave (k=...) en el link');
      if (k.length < 32) return res.status(400).send(`Clave incompleta: tiene ${k.length} caracteres y debe tener 40. Copia el link completo.`);
      if (!e) return res.status(400).send('El link debe terminar en &e=salida, &e=entrada o &e=pos');
      const [[p]] = await portalPool.query(`SELECT * FROM asist_personal WHERE geo_token=?`, [k]);
      if (!p) return res.status(403).send('Clave no válida');

      // Coordenadas (obligatorias en "pos", opcionales en salida/entrada)
      const num = v => { const n = Number(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; };
      const lat = num(q.lat), lng = num(q.lng != null ? q.lng : (q.lon != null ? q.lon : q.long));
      const prec = num(q.acc != null ? q.acc : q.accuracy);
      const conCoord = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
      if (e === 'pos' && !conCoord) return res.status(400).send('Faltan lat y lng en el link de ubicación');

      const ahora = new Date();
      if (e === 'pos') {
        // Solo se guarda dentro de la jornada (protección de datos: nada fuera de horario)
        const c = await leerConfig();
        const hoy = fechaLimaDe(ahora), hd = horarioDe(p, c)[diaSemana(hoy)] || null;
        const marcas = await marcasDelDia(p.usuario, hoy);
        const mAhora = minDelDia(ahora);
        let ini = hd ? aMin(hd.entrada) - MARGEN_UBIC_MIN : null, fin = hd ? aMin(hd.salida) + MARGEN_UBIC_MIN : null;
        if (marcas.entrada) { const me = aMin(marcas.entrada.hora) - 30; ini = ini == null ? me : Math.min(ini, me); if (fin == null) fin = 24 * 60; }
        if (marcas.salida) fin = aMin(marcas.salida.hora) + 10;
        if (ini == null || mAhora < ini || mAhora > fin) return res.send('ok (fuera de la jornada: no se guarda)');
        const [[ult]] = await portalPool.query(
          `SELECT id FROM asist_geo WHERE usuario=? AND evento='pos' AND ts > UTC_TIMESTAMP() - INTERVAL 60 SECOND LIMIT 1`, [p.usuario]);
        if (ult) return res.send('ok');
      } else {
        // Evita duplicados si la app reintenta (mismo evento en los últimos 2 min)
        const [[dup]] = await portalPool.query(
          `SELECT id FROM asist_geo WHERE usuario=? AND evento=? AND ts > UTC_TIMESTAMP() - INTERVAL 2 MINUTE LIMIT 1`, [p.usuario, e]);
        if (dup) return res.send('ok');
      }
      let dist = null, sedeId = null, dentro = null;
      if (conCoord) {
        const sedes = (await leerSedes()).filter(x => x.lat != null && x.lng != null);
        let cerca = null;
        sedes.forEach(x => { const d = distanciaM(lat, lng, x.lat, x.lng); if (!cerca || d < cerca.d) cerca = { x, d }; });
        if (cerca) {
          dist = cerca.d; sedeId = cerca.x.id;
          // Se le da el beneficio de la duda por la imprecisión del GPS (máx. 100 m)
          dentro = (cerca.d - Math.min(prec || 0, 100)) <= cerca.x.radio_m ? 1 : 0;
        }
      }
      const simulada = (Number(q.mock || q.flags || 0) & 1) ? 1 : 0;
      await portalPool.query(
        `INSERT INTO asist_geo (usuario, ts, evento, ip, lat, lng, precision_m, distancia_m, sede_id, dentro, simulada)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [p.usuario, utcSql(ahora), e, ipCliente(req), conCoord ? lat : null, conCoord ? lng : null,
          prec == null ? null : Math.round(prec), dist, sedeId, dentro, simulada]);
      res.send('ok');
    } catch (err) { res.status(500).send('error'); }
  });

  // Historial propio del mes (el trabajador debe poder ver sus marcas)
  // ═════════════════════════════════════════════════════════════════════════
  //  VACACIONES
  // ═════════════════════════════════════════════════════════════════════════
  const sumarAnios = (f, n) => { const y = +f.slice(0, 4) + n, m = f.slice(5, 7), d = f.slice(8, 10);
    const ult = new Date(Date.UTC(y, +m, 0)).getUTCDate(); return y + '-' + m + '-' + p2(Math.min(+d, ult)); };
  // Tipo de día según su horario: lun–vie laborable, sábado laborable, o descanso (domingo, y sábado si no trabaja)
  const tipoDia = (h, f) => { const d = diaSemana(f); return h[d] ? (d === 6 ? 'sab' : 'lv') : 'desc'; };
  // Cuota de cada tipo en N días seguidos empezando lunes (15 con lun–sáb → 11 lv, 2 sab, 2 desc)
  function cuotas(h, N) { const q = { lv: 0, sab: 0, desc: 0 }; for (let i = 0; i < N; i++) q[tipoDia(h, sumarDias('2024-01-01', i))]++; return q; } // 2024-01-01 es lunes

  async function vacacionesDe(usuario, extra = null) {
    const c = await leerConfig();
    const [[p]] = await portalPool.query(`SELECT *, DATE_FORMAT(fecha_ingreso,'%Y-%m-%d') AS ingreso FROM asist_personal WHERE usuario=?`, [usuario]);
    if (!p) return null;
    const N = [15, 30].includes(Number(c.vac_dias)) ? Number(c.vac_dias) : 15;
    const h = horarioDe(p, c), q = cuotas(h, N), hoy = fechaLimaDe(new Date());
    const out = { usuario, nombre: p.nombre || usuario, dias_por_anio: N, cuota_anual: q, ingreso: p.ingreso || null, previas: Number(p.vac_previas) || 0 };
    // Días tomados: ausencias "Vacaciones" de día completo (todos los días del rango, incluidos domingos y feriados)
    const [jr] = await portalPool.query(
      `SELECT id, DATE_FORMAT(desde,'%Y-%m-%d') AS desde, DATE_FORMAT(hasta,'%Y-%m-%d') AS hasta, nota FROM asist_justificaciones
       WHERE usuario=? AND tipo='vacaciones' AND minutos IS NULL ORDER BY desde`, [usuario]);
    const tomas = jr.map(j => ({ ...j }));
    if (extra) tomas.push({ id: null, desde: extra.desde, hasta: extra.hasta, nueva: true });
    const dias = [];
    tomas.forEach(t => {
      const det = { lv: 0, sab: 0, desc: 0 };
      for (let f = t.desde; f <= t.hasta; f = sumarDias(f, 1)) { const k = tipoDia(h, f); det[k]++; dias.push({ f, k, nueva: !!t.nueva }); }
      t.dias = det.lv + det.sab + det.desc; t.detalle = det;
    });
    out.tomadas = tomas.filter(t => !t.nueva);
    if (!p.ingreso) { out.configurado = false; return out; }
    out.configurado = true;
    // Periodos: cada año completo de servicio da N días; se gozan dentro del año siguiente
    const periodos = [];
    for (let k = 1; k <= 60; k++) {
      const gana = sumarAnios(p.ingreso, k);
      if (gana > hoy) { out.proximo = { fecha: gana, dias: N }; break; }
      periodos.push({ n: k, desde: sumarAnios(p.ingreso, k - 1), gana, vence: sumarDias(sumarAnios(p.ingreso, k + 1), -1), dias: N, usados: 0 });
    }
    const anios = periodos.length;
    const Q = { lv: q.lv * anios, sab: q.sab * anios, desc: q.desc * anios };
    const usados = { lv: 0, sab: 0, desc: 0 };
    dias.forEach(d => { usados[d.k]++; });
    const total = usados.lv + usados.sab + usados.desc + out.previas;
    // Cada día usado se asigna al periodo más antiguo con saldo (los "ya tomados antes" van primero)
    let porAsignar = total;
    periodos.forEach(pe => { const u = Math.min(pe.dias, porAsignar); pe.usados = u; porAsignar -= u; });
    const ganados = anios * N, rem = ganados - total;
    const dom = Math.max(0, Math.min(Math.max(0, Q.desc - usados.desc), rem));
    const sab = Math.max(0, Math.min(Math.max(0, Q.sab - usados.sab), rem - dom));
    const lv = Math.max(0, rem - dom - sab);
    out.periodos = periodos;
    out.ganados = ganados;
    out.usados = { ...usados, total, previas: out.previas };
    out.quedan = { total: Math.max(0, rem), lv, sab, dom, exceso: rem < 0 ? -rem : 0, dom_auto: 0 };
    // Si ya solo le quedan domingos (usó todos sus días laborables), esos domingos se descuentan solos
    if (!lv && !sab && dom) { out.quedan.dom_auto = dom; out.quedan.dom = 0; out.quedan.total = 0; out.usados.desc += dom; out.usados.total += dom;
      let r2 = out.usados.total; periodos.forEach(pe => { const u = Math.min(pe.dias, r2); pe.usados = u; r2 -= u; }); }
    out.vencidos = periodos.filter(pe => pe.vence < hoy && pe.usados < pe.dias).map(pe => ({ n: pe.n, vence: pe.vence, pendientes: pe.dias - pe.usados }));
    return out;
  }

  // ¿Se puede registrar este pedido? Devuelve la lista de problemas (vacía = ok)
  async function validarVacaciones(usuario, desde, hasta) {
    const v0 = await vacacionesDe(usuario);
    if (!v0) return ['Trabajador no encontrado'];
    if (!v0.configurado) return ['Primero pon su fecha de ingreso en Personal, para saber cuántos días le corresponden.'];
    const c = await leerConfig();
    const [[p]] = await portalPool.query(`SELECT * FROM asist_personal WHERE usuario=?`, [usuario]);
    const h = horarioDe(p, c);
    const det = { lv: 0, sab: 0, desc: 0 };
    for (let f = desde; f <= hasta; f = sumarDias(f, 1)) det[tipoDia(h, f)]++;
    const n = det.lv + det.sab + det.desc, probs = [];
    if (n > v0.quedan.total) probs.push(`Pide ${n} días y solo le quedan ${v0.quedan.total}${v0.proximo ? ` (el ${v0.proximo.fecha.split('-').reverse().join('/')} gana ${v0.proximo.dias} más)` : ''}.`);
    else if (n < 7 && det.lv > v0.quedan.lv)
      probs.push(`Ya no le quedan días sueltos de lunes a viernes (le quedan ${v0.quedan.lv}). Los días que le faltan son ${v0.quedan.sab} sábado(s) y ${v0.quedan.dom} domingo(s): debe tomar sus sábados.`);
    return probs;
  }

  app.get('/api/asistencia/mis-vacaciones', authAdmin, async (req, res) => {
    try { await asegurarTablas(); res.json(await vacacionesDe(quien(req)) || {}); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/asistencia/mis-marcas', authAdmin, async (req, res) => {
    try {
      await asegurarTablas();
      const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : fechaLimaDe(new Date()).slice(0, 7);
      const desde = mes + '-01';
      let hasta = sumarDias(sumarDias(desde, 32).slice(0, 7) + '-01', -1);
      const hoy = fechaLimaDe(new Date());
      if (hasta > hoy) hasta = hoy;
      if (hasta < desde) return res.json({ mes, filas: [], totales: {} });
      const r = await construirResumen(desde, hasta, { usuario: quien(req), conActividad: false });
      res.json({ mes, filas: r.filas, totales: r.totales[0] || {} });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ═════════════════════════════════════════════════════════════════════════
  //  ACTIVIDAD EN EL SISTEMA PRINCIPAL (solo lectura)
  // ═════════════════════════════════════════════════════════════════════════
  // Busca qué tablas del ERP guardan "quién" y "cuándo" (se detecta una vez).
  const CANDIDATAS = ['sales', 'stock_movements', 'stock_entries', 'stock_transfers', 'sale_payments', 'payments', 'cash_closures', 'quotations'];
  let _fuentes = null;
  async function fuentesActividad() {
    if (_fuentes) return _fuentes;
    const [cols] = await prodPool.query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) AND COLUMN_NAME IN ('created_by','user_id','seller_id','created_at','movement_date')`,
      [CANDIDATAS]);
    const porTabla = {};
    cols.forEach(x => { (porTabla[x.t] = porTabla[x.t] || new Set()).add(x.c); });
    const out = [];
    for (const t of CANDIDATAS) {
      const s = porTabla[t]; if (!s) continue;
      const u = ['created_by', 'user_id', 'seller_id'].find(c => s.has(c));
      const tc = s.has('created_at') ? 'created_at' : (t === 'stock_movements' && s.has('movement_date') ? 'movement_date' : null);
      if (u && tc) out.push({ tabla: t, u, tc });
    }
    _fuentes = out;
    return out;
  }

  // { 'prodId|fecha': { primera:'HH:MM', ultima:'HH:MM', acciones:n } }
  async function actividad(desde, hasta, prodIds, tz) {
    const res = {};
    if (!prodIds.length) return res;
    const off = /^[+-]\d{2}:\d{2}$/.test(tz || '') ? tz : '+00:00';
    // Rango del día Lima expresado en la zona en que guarda el ERP
    const offMin = (off[0] === '-' ? -1 : 1) * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6)));
    const ini = new Date(Date.parse(desde + 'T00:00:00Z') + OFFSET_LIMA_MS + offMin * 60000);
    const fin = new Date(Date.parse(sumarDias(hasta, 1) + 'T00:00:00Z') + OFFSET_LIMA_MS + offMin * 60000);
    const fuentes = await fuentesActividad();
    await Promise.all(fuentes.map(async f => {
      try {
        const [r] = await prodPool.query(
          `SELECT \`${f.u}\` AS uid,
             DATE_FORMAT(CONVERT_TZ(MIN(\`${f.tc}\`), ?, '-05:00'), '%Y-%m-%d %H:%i') AS mi,
             DATE_FORMAT(CONVERT_TZ(MAX(\`${f.tc}\`), ?, '-05:00'), '%Y-%m-%d %H:%i') AS ma,
             COUNT(*) AS n
           FROM \`${f.tabla}\`
           WHERE \`${f.tc}\` >= ? AND \`${f.tc}\` < ? AND \`${f.u}\` IN (?)
           GROUP BY \`${f.u}\`, DATE(CONVERT_TZ(\`${f.tc}\`, ?, '-05:00'))`,
          [off, off, utcSql(ini), utcSql(fin), prodIds, off]);
        r.forEach(x => {
          if (!x.mi) return;
          const k = x.uid + '|' + x.mi.slice(0, 10);
          const a = res[k] || (res[k] = { primera: null, ultima: null, acciones: 0 });
          const hmi = x.mi.slice(11), hma = x.ma.slice(11);
          if (!a.primera || hmi < a.primera) a.primera = hmi;
          if (!a.ultima || hma > a.ultima) a.ultima = hma;
          a.acciones += Number(x.n) || 0;
        });
      } catch (e) { console.warn('[asistencia] actividad', f.tabla, e.message); }
    }));
    return res;
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  RESUMEN (lo usan el reporte, el Excel y "mis marcas")
  // ═════════════════════════════════════════════════════════════════════════
  // ¿La marca prueba que estaba en el local? (internet de la tienda, GPS dentro, o puesta a mano)
  // (una marca aprobada por el administrador también cuenta: él confirmó que era válida)
  const marcaEnLocal = m => !!m && m.estado !== 'rechazada' &&
    (m.metodo === 'ip' || m.metodo === 'equipo' || m.metodo === 'manual' || m.estado === 'aprobada' || (m.metodo === 'gps' && !/Fuera del local/i.test(m.motivos || '')));

  // Línea de tiempo de un día: tramos "local" / "fuera" / "incierto" / "sin_senal" / "desconocido"
  //   eventos: geo del trabajador (ordenados) {e:'salida'|'entrada'|'pos', t:Date, dentro, dist}
  //   evidencias de marcas: [{t:Date}] cuando la marca prueba que estaba en el local
  function lineaDia(eventos, marcasLocal, desdeT, hastaT, iniDiaT = null) {
    if (!(hastaT > desdeT)) return { tramos: [], conUbicacion: false };
    const conUbicacion = eventos.some(x => x.e === 'pos' && x.t.getTime() >= desdeT && x.t.getTime() <= hastaT);
    const lugarDe = x => x.e === 'salida' ? 'fuera' : x.e === 'entrada' ? 'local' : (x.dentro == null ? null : (x.dentro ? 'local' : 'fuera'));
    // Estado al inicio: último evento anterior (de geocerca o ubicación)
    let estado = 'desconocido', fuente = null;
    // (solo eventos del mismo día: lo de la noche anterior no dice nada de hoy)
    for (const x of eventos) { const t = x.t.getTime(); if (t > desdeT) break; if (iniDiaT != null && t < iniDiaT) continue; const l = lugarDe(x); if (l) { estado = l; fuente = x.e === 'pos' ? 'gps' : 'geocerca'; } }
    const ev = [];
    eventos.forEach(x => { const t = x.t.getTime(); const l = lugarDe(x); if (l && t > desdeT && t <= hastaT) ev.push({ t, lugar: l, fuente: x.e === 'pos' ? 'gps' : 'geocerca', dist: x.dist }); });
    marcasLocal.forEach(t => { const tt = t.getTime(); if (tt >= desdeT && tt <= hastaT) ev.push({ t: tt, lugar: 'local', fuente: 'marca' }); });
    ev.sort((a, b) => a.t - b.t);
    if (ev.length && ev[0].t === desdeT) { estado = ev[0].lugar; fuente = ev[0].fuente; }

    const tramos = [];
    const push = (a, b, e, extra) => { if (b > a) tramos.push({ a, b, estado: e, ...(extra || {}) }); };
    let cur = desdeT, ultimaSenal = desdeT, distMax = null;
    const gap = GAP_SENAL_MIN * 60000;
    const cerrarHasta = (t, siguiente) => {
      // Con ubicación periódica, un hueco largo sin datos es "sin señal"
      if (conUbicacion && t - ultimaSenal > gap) {
        const corte = Math.max(cur, ultimaSenal + 10 * 60000);
        push(cur, corte, estado, estado === 'fuera' ? { dist: distMax } : null);
        push(corte, t, 'sin_senal');
      } else if (estado === 'fuera' && siguiente && siguiente.fuente === 'marca') {
        // Salió y no hubo aviso de regreso: a esta hora ya estaba en el local, pero no se sabe desde cuándo
        push(cur, t, 'incierto', { dist: distMax });
      } else push(cur, t, estado, estado === 'fuera' ? { dist: distMax } : null);
      cur = t;
    };
    for (const x of ev) {
      if (x.lugar !== estado || (conUbicacion && x.t - ultimaSenal > gap)) {
        cerrarHasta(x.t, x);
        if (x.lugar !== estado) distMax = null;
        estado = x.lugar;
      }
      if (x.lugar === 'fuera' && x.dist != null) distMax = Math.max(distMax || 0, x.dist);
      ultimaSenal = x.t;
    }
    cerrarHasta(hastaT, null);
    // Unir tramos iguales y descartar salidas muy cortas (rebote del GPS)
    const out = [];
    for (const t of tramos) {
      if (t.estado === 'fuera' && (t.b - t.a) < MIN_FUERA * 60000) t.estado = out.length ? out[out.length - 1].estado : 'local';
      const u = out[out.length - 1];
      if (u && u.estado === t.estado && u.b === t.a) { u.b = t.b; if (t.dist != null) u.dist = Math.max(u.dist || 0, t.dist); }
      else out.push({ ...t });
    }
    return { tramos: out, conUbicacion };
  }
  const tramoJson = t => ({ desde: horaLimaDe(new Date(t.a)), hasta: horaLimaDe(new Date(t.b)), min: Math.round((t.b - t.a) / 60000), estado: t.estado, dist: t.dist == null ? null : t.dist });

  // Eventos de geocerca/ubicación de varios trabajadores en un rango de días (Lima)
  async function geoDe(usuarios, desde, hasta) {
    const geo = {};
    if (!usuarios.length) return geo;
    const [g] = await portalPool.query(
      `SELECT usuario, evento, DATE_FORMAT(ts,'%Y-%m-%d %H:%i:%s') AS ts, lat, lng, precision_m, distancia_m, dentro, simulada, sede_id
       FROM asist_geo WHERE usuario IN (?) AND evento IN ('salida','entrada','pos') AND ts >= ? AND ts < ? ORDER BY ts`,
      [usuarios, utcSql(new Date(Date.parse(sumarDias(desde, -1) + 'T00:00:00Z') + OFFSET_LIMA_MS)),
        utcSql(new Date(Date.parse(sumarDias(hasta, 1) + 'T00:00:00Z') + OFFSET_LIMA_MS))]);
    g.forEach(x => (geo[x.usuario] = geo[x.usuario] || []).push({
      e: x.evento, t: deUtcSql(x.ts), lat: x.lat == null ? null : Number(x.lat), lng: x.lng == null ? null : Number(x.lng),
      prec: x.precision_m, dist: x.distancia_m, dentro: x.dentro == null ? null : !!x.dentro, simulada: !!x.simulada
    }));
    return geo;
  }

  // Ventana del día para la línea de tiempo
  function ventanaDia(f, hd, de, ds, hoy, ahora) {
    const iniDia = Date.parse(f + 'T00:00:00Z') + OFFSET_LIMA_MS;
    const desdeT = de ? de.getTime() : (hd ? iniDia + aMin(hd.entrada) * 60000 : null);
    let hastaT = ds ? ds.getTime() : (f === hoy ? ahora.getTime() : (hd ? iniDia + aMin(hd.salida) * 60000 : (de ? de.getTime() + 12 * 3600000 : null)));
    if (f === hoy && hastaT != null) hastaT = Math.min(hastaT, ahora.getTime());
    return { desdeT, hastaT };
  }

  async function construirResumen(desde, hasta, { usuario = null, conActividad = true } = {}) {
    const c = await leerConfig();
    const feriados = await feriadosEntre(desde, hasta);
    // Ausencias justificadas: { 'usuario|fecha': {tipo, nombre, minutos, nota, id} }
    const just = {};
    {
      const [jr] = await portalPool.query(
        `SELECT id, usuario, DATE_FORMAT(desde,'%Y-%m-%d') AS d, DATE_FORMAT(hasta,'%Y-%m-%d') AS h, tipo, minutos, nota
         FROM asist_justificaciones WHERE hasta >= ? AND desde <= ? ${usuario ? 'AND usuario=?' : ''}`,
        usuario ? [desde, hasta, usuario] : [desde, hasta]);
      jr.forEach(j => {
        for (let f = j.d < desde ? desde : j.d; f <= j.h && f <= hasta; f = sumarDias(f, 1)) {
          const k = j.usuario + '|' + f, prev = just[k];
          const x = { id: j.id, tipo: j.tipo, nombre: TIPOS_JUST[j.tipo] || 'Justificado', minutos: j.minutos == null ? null : Number(j.minutos), nota: j.nota || '' };
          // un día completo manda sobre un permiso por horas; dos permisos por horas se suman
          if (!prev) just[k] = x;
          else if (x.minutos == null) just[k] = x;
          else if (prev.minutos != null) just[k] = { ...prev, minutos: prev.minutos + x.minutos, nota: [prev.nota, x.nota].filter(Boolean).join(' · ') };
        }
      });
    }
    const [pers] = await portalPool.query(
      `SELECT *, DATE_FORMAT(creado,'%Y-%m-%d') AS creado_f FROM asist_personal ${usuario ? 'WHERE usuario=?' : 'WHERE controlar=1'} ORDER BY nombre, usuario`,
      usuario ? [usuario] : []);
    const [mar] = await portalPool.query(
      `SELECT id, usuario, DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha, tipo, DATE_FORMAT(ts,'%Y-%m-%d %H:%i:%s') AS ts,
         metodo, estado, motivos, nota_trabajador, nota_revision, revisado_por
       FROM asist_marcas WHERE fecha BETWEEN ? AND ? ${usuario ? 'AND usuario=?' : ''}`,
      usuario ? [desde, hasta, usuario] : [desde, hasta]);
    const idx = {};
    mar.forEach(m => { idx[m.usuario + '|' + m.fecha + '|' + m.tipo] = m; });

    // Eventos de geocerca / ubicación (desde un día antes, para saber si ya estaba fuera)
    const geo = await geoDe(pers.filter(p => p.geo_token).map(p => p.usuario), desde, hasta);

    const prodIds = [...new Set(pers.map(p => p.prod_user_id).filter(Boolean))];
    const act = conActividad ? await actividad(desde, hasta, prodIds, c.prod_tz) : {};

    const ahora = new Date();
    const hoy = fechaLimaDe(ahora), minAhora = minDelDia(ahora);
    const filas = [], totales = [], horarios = {};
    for (const p of pers) {
      const h = horarioDe(p, c);
      horarios[p.usuario] = h;
      const t = { usuario: p.usuario, nombre: p.nombre || p.usuario, dias_lab: 0, asistidos: 0, faltas: 0, tardanzas: 0, min_tardanza: 0, min_trabajados: 0, sin_salida: 0, observadas: 0, salidas: 0, min_fuera: 0, saldo: 0, compensadas: 0, min_esperado: 0, min_falta: 0, dias_trab: 0, feriados: 0, justificadas: 0, min_justificados: 0 };
      for (let f = desde; f <= hasta && f <= hoy; f = sumarDias(f, 1)) {
        const fer = feriados[f] || null;
        const hdBase = h[diaSemana(f)] || null;
        const hd = fer ? null : hdBase;   // feriado: no se exigen horas
        const lab = !!hd;
        const en = idx[p.usuario + '|' + f + '|entrada'], sa = idx[p.usuario + '|' + f + '|salida'];
        if (!en && !sa && (!(lab || (fer && hdBase)) || (p.creado_f && f < p.creado_f))) continue; // sin faltas antes de entrar al control
        const valida = m => m && m.estado !== 'rechazada' ? m : null;
        const e = valida(en), s = valida(sa);
        const de = e ? deUtcSql(e.ts) : null, ds = s ? deUtcSql(s.ts) : null;
        const fila = {
          fecha: f, dia: diaSemana(f), usuario: p.usuario, nombre: p.nombre || p.usuario, laborable: lab,
          horario: hd ? hd.entrada + '–' + hd.salida : '—', feriado: fer,
          entrada: de ? horaLimaDe(de) : null, salida: ds ? horaLimaDe(ds) : null,
          entrada_estado: en ? en.estado : null, salida_estado: sa ? sa.estado : null,
          entrada_id: en ? en.id : null, salida_id: sa ? sa.id : null,
          motivos: [en && en.motivos, sa && sa.motivos].filter(Boolean).join(' · '),
          observaciones: [...explicarMotivos(en && en.motivos).map(x => ({ marca: 'entrada', texto: x, estado: en.estado, por: en.revisado_por })),
            ...explicarMotivos(sa && sa.motivos).map(x => ({ marca: 'salida', texto: x, estado: sa.estado, por: sa.revisado_por }))],
          notas: [en && en.nota_trabajador, sa && sa.nota_trabajador].filter(Boolean).join(' · '),
          min_trabajados: de && ds ? Math.max(0, Math.round((ds - de) / 60000)) : null,
          min_tardanza: 0, min_salida_antes: 0, estado: '',
          min_esperado: minEsperados(hd)
        };
        if (de && lab) {
          const tarde = minDelDia(de) - aMin(hd.entrada);
          if (tarde > c.tolerancia_min) fila.min_tardanza = tarde;
        }
        if (ds && lab) { const antes = aMin(hd.salida) - minDelDia(ds); if (antes > 0) fila.min_salida_antes = antes; }
        // Saldo del día: trabajado − esperado (en día no laborable, todo es a favor)
        const ju = just[p.usuario + '|' + f] || null;
        if (ju) fila.justificacion = ju;
        if (fila.min_trabajados != null) {
          fila.saldo = fila.min_trabajados - minEsperados(hd);
          // Permiso por horas: cancela la deuda del día (hasta esos minutos) y la tardanza no cuenta
          if (ju && ju.minutos != null && lab) {
            if (fila.saldo < 0) { const usa = Math.min(ju.minutos, -fila.saldo); fila.saldo += usa; fila.min_justificados = usa; }
            if (fila.min_tardanza) fila.tardanza_justificada = true;
          }
          if (fila.min_tardanza && fila.saldo >= 0 && !fila.tardanza_justificada) fila.tardanza_compensada = true;
        }
        if (e && s) fila.estado = 'completo';
        else if (e && !s) fila.estado = f === hoy ? 'en_curso' : 'sin_salida';
        else if (!e && lab && ju && ju.minutos == null) fila.estado = 'justificada';
        else if (!e && lab) fila.estado = (f === hoy && minAhora < aMin(hd.salida)) ? 'pendiente' : 'falta';
        else if (!e && !s && fer) fila.estado = 'feriado';
        else fila.estado = 'sin_entrada';
        if ([en, sa].some(m => m && m.estado === 'observada')) fila.observada = true;
        // Dónde estuvo durante la jornada (celular de empresa: geocerca y/o ubicación periódica)
        if (geo[p.usuario] && (e || lab)) {
          const { desdeT, hastaT } = ventanaDia(f, hd, de, ds, hoy, ahora);
          if (desdeT != null && hastaT != null) {
            const ev = [];
            if (marcaEnLocal(e)) ev.push(de);
            if (marcaEnLocal(s)) ev.push(ds);
            const iniDiaT = Date.parse(f + 'T00:00:00Z') + OFFSET_LIMA_MS;
            // Sin marca de entrada, solo se dibuja si ese día hubo avisos del celular
            const hayDelDia = geo[p.usuario].some(x => x.t.getTime() >= iniDiaT && x.t.getTime() <= hastaT);
            const { tramos, conUbicacion } = (e || hayDelDia) ? lineaDia(geo[p.usuario], ev, desdeT, hastaT, iniDiaT) : { tramos: [], conUbicacion: false };
            fila.tramos = tramos.map(tramoJson);
            fila.con_ubicacion = conUbicacion;
            fila.fuera = fila.tramos.filter(x => x.estado === 'fuera' || x.estado === 'incierto');
            fila.min_fuera = fila.tramos.filter(x => x.estado === 'fuera').reduce((a, x) => a + x.min, 0);
            fila.min_sin_senal = fila.tramos.filter(x => x.estado === 'sin_senal').reduce((a, x) => a + x.min, 0);
            t.salidas += fila.fuera.length; t.min_fuera += fila.min_fuera;
          }
        }
        if (p.prod_user_id) {
          const a = act[p.prod_user_id + '|' + f];
          if (a) {
            fila.act_primera = a.primera; fila.act_ultima = a.ultima; fila.act_acciones = a.acciones;
            if (fila.entrada) fila.min_hasta_actividad = aMin(a.primera) - aMin(fila.entrada);
            if (fila.salida) fila.min_despues_actividad = aMin(fila.salida) - aMin(a.ultima);
          }
        }
        filas.push(fila);
        if (lab && fila.estado !== 'justificada') t.dias_lab++;
        if (fila.estado === 'justificada') { t.justificadas++; }
        if (fila.min_justificados) t.min_justificados += fila.min_justificados;
        if (e) t.asistidos++;
        if (fila.estado === 'falta') t.faltas++;
        if (fila.estado === 'sin_salida') t.sin_salida++;
        if (fila.min_tardanza && fila.tardanza_justificada) { /* con permiso: no cuenta */ }
        else if (fila.min_tardanza && fila.tardanza_compensada) t.compensadas++;
        else if (fila.min_tardanza) { t.tardanzas++; t.min_tardanza += fila.min_tardanza; }
        if (fila.saldo != null) { t.saldo += fila.saldo; t.min_esperado += fila.min_esperado; t.dias_trab++; }
        if (fila.estado === 'falta') t.min_falta += fila.min_esperado;
        if (fila.estado === 'feriado') t.feriados++;
        if (fila.min_trabajados) t.min_trabajados += fila.min_trabajados;
        if (fila.observada) t.observadas++;
      }
      totales.push(t);
    }
    filas.sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0) || a.nombre.localeCompare(b.nombre));
    return { filas, totales, horarios, feriados, config: c };
  }

  function rangoDe(q) {
    const hoy = fechaLimaDe(new Date());
    let desde = fechaValida(q.desde) ? q.desde : sumarDias(hoy, -6);
    let hasta = fechaValida(q.hasta) ? q.hasta : hoy;
    if (hasta < desde) [desde, hasta] = [hasta, desde];
    if (sumarDias(desde, MAX_DIAS_REPORTE) < hasta) desde = sumarDias(hasta, -MAX_DIAS_REPORTE);
    return { desde, hasta };
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  ADMINISTRACIÓN (módulo 'asistencia'; el maestro siempre entra)
  // ═════════════════════════════════════════════════════════════════════════

  app.get('/api/asistencia/admin/reporte', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      await sincronizarPersonal();
      const { desde, hasta } = rangoDe(req.query);
      const usuario = recortar(req.query.usuario, 80) || null;
      const r = await construirResumen(desde, hasta, { usuario });
      const [[obs]] = await portalPool.query(`SELECT COUNT(*) AS n FROM asist_marcas WHERE estado='observada'`);
      const sedes = await leerSedes();
      const saldos = await saldosActuales(usuario);
      res.json({ desde, hasta, filas: r.filas, totales: r.totales, saldos, observadas_pendientes: obs.n, hay_sedes: sedes.length > 0 });
    } catch (e) { res.status(500).json({ error: 'Error al armar el reporte: ' + e.message }); }
  });

  // ── Historial de un día: todo lo que pasó, en orden, + recorrido para el mapa ──
  const NOMBRE_TABLA = { sales: 'venta', stock_movements: 'movimiento de stock', stock_entries: 'ingreso de mercadería',
    stock_transfers: 'transferencia', sale_payments: 'pago', payments: 'pago', cash_closures: 'cierre de caja', quotations: 'cotización' };
  app.get('/api/asistencia/admin/dia', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const usuario = recortar(req.query.usuario, 80), f = req.query.fecha;
      if (!usuario || !fechaValida(f)) return res.status(400).json({ error: 'Falta trabajador o fecha' });
      const r = await construirResumen(f, f, { usuario });
      const fila = r.filas[0] || null;
      const [[p]] = await portalPool.query(`SELECT * FROM asist_personal WHERE usuario=?`, [usuario]);
      if (!p) return res.status(404).json({ error: 'Trabajador no encontrado' });
      const sedes = await leerSedes();
      const items = [];
      const hora = d => horaLimaDe(d);

      // Marcas
      const [mar] = await portalPool.query(
        `SELECT m.*, DATE_FORMAT(m.ts,'%Y-%m-%d %H:%i:%s') AS ts_s, s.nombre AS sede FROM asist_marcas m
         LEFT JOIN asist_sedes s ON s.id=m.sede_id WHERE m.usuario=? AND m.fecha=? ORDER BY m.ts`, [usuario, f]);
      mar.forEach(m => {
        const d = deUtcSql(m.ts_s);
        const como = m.metodo === 'ip' ? 'desde el internet de ' + (m.sede || 'la tienda')
          : m.metodo === 'equipo' ? 'desde la computadora autorizada de ' + (m.sede || 'la tienda')
          : m.metodo === 'gps' ? (m.distancia_m != null ? `con GPS, a ${m.distancia_m} m de ${m.sede || 'la tienda'}` : 'con GPS')
          : m.metodo === 'manual' ? 'puesta a mano por ' + (m.revisado_por || m.creado_por || 'el administrador')
          : 'sin poder comprobar dónde estaba';
        items.push({ t: d.getTime(), hora: hora(d), tipo: 'marca', icono: m.tipo === 'entrada' ? '▶' : '■',
          texto: (m.tipo === 'entrada' ? 'Marcó entrada ' : 'Marcó salida ') + como,
          detalle: [...explicarMotivos(m.motivos), m.nota_trabajador ? 'Explicación del trabajador: ' + m.nota_trabajador : null,
            m.estado === 'aprobada' ? 'Aprobada por ' + (m.revisado_por || 'admin') : m.estado === 'rechazada' ? 'Rechazada por ' + (m.revisado_por || 'admin') : null].filter(Boolean),
          estado: m.estado, lat: m.lat == null ? null : Number(m.lat), lng: m.lng == null ? null : Number(m.lng) });
      });

      // Geocerca y ubicaciones (solo del día)
      const geo = (await geoDe([usuario], f, f))[usuario] || [];
      const iniDia = Date.parse(f + 'T00:00:00Z') + OFFSET_LIMA_MS, finDia = iniDia + 86400000;
      const delDia = geo.filter(x => x.t.getTime() >= iniDia && x.t.getTime() < finDia);
      const sedeNom = sedes[0] ? sedes[0].nombre : 'la tienda';
      let grupo = null;
      const cerrarGrupo = () => {
        if (!grupo) return;
        const n = grupo.n, rango = grupo.a === grupo.b ? grupo.a : grupo.a + '–' + grupo.b;
        items.push({ t: grupo.t, hora: rango, tipo: 'ubic', icono: grupo.dentro ? '●' : '○',
          texto: grupo.dentro ? `En el local (${n > 1 ? n + ' ubicaciones' : '1 ubicación'} del celular)`
            : `Fuera del local: hasta ${grupo.dist >= 1000 ? (grupo.dist / 1000).toFixed(1) + ' km' : grupo.dist + ' m'} de ${sedeNom} (${n > 1 ? n + ' ubicaciones' : '1 ubicación'})`,
          lat: grupo.lat, lng: grupo.lng, fuera: !grupo.dentro, simulada: grupo.simulada });
        grupo = null;
      };
      delDia.forEach(x => {
        const h = hora(x.t);
        if (x.e === 'pos') {
          const dentro = x.dentro !== false;
          if (grupo && grupo.dentro === dentro && x.t.getTime() - grupo.ult < (GAP_SENAL_MIN * 60000)) {
            grupo.b = h; grupo.n++; grupo.ult = x.t.getTime(); grupo.dist = Math.max(grupo.dist, x.dist || 0);
            if (!dentro) { grupo.lat = x.lat; grupo.lng = x.lng; } grupo.simulada = grupo.simulada || x.simulada;
          } else {
            cerrarGrupo();
            grupo = { t: x.t.getTime(), a: h, b: h, n: 1, ult: x.t.getTime(), dentro, dist: x.dist || 0, lat: x.lat, lng: x.lng, simulada: x.simulada };
          }
        } else {
          cerrarGrupo();
          items.push({ t: x.t.getTime(), hora: h, tipo: 'geocerca', icono: x.e === 'salida' ? '↗' : '↙',
            texto: x.e === 'salida' ? 'Salió del local (aviso automático del celular)' : 'Volvió al local (aviso automático del celular)' });
        }
      });
      cerrarGrupo();
      // Huecos sin señal (solo si ese día hubo ubicación periódica)
      (fila && fila.tramos || []).filter(x => x.estado === 'sin_senal').forEach(x => items.push({
        t: Date.parse(f + 'T' + x.desde + ':00Z') + OFFSET_LIMA_MS, hora: x.desde + '–' + x.hasta, tipo: 'sin_senal', icono: '⋯',
        texto: `Sin señal del celular durante ${x.min} min (apagado, sin datos o sin ubicación)` }));
      (fila && fila.tramos || []).filter(x => x.estado === 'incierto').forEach(x => items.push({
        t: Date.parse(f + 'T' + x.desde + ':00Z') + OFFSET_LIMA_MS + 1, hora: x.desde + '–' + x.hasta, tipo: 'incierto', icono: '?',
        texto: `Salió del local a las ${x.desde} y no llegó el aviso de regreso. A las ${x.hasta} ya estaba en el local.` }));

      // Actividad en el sistema, agrupada en bloques
      if (p.prod_user_id) {
        const c = r.config, off = /^[+-]\d{2}:\d{2}$/.test(c.prod_tz || '') ? c.prod_tz : '+00:00';
        const offMin = (off[0] === '-' ? -1 : 1) * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6)));
        const ini = new Date(iniDia + offMin * 60000), fin = new Date(finDia + offMin * 60000);
        const acc = [];
        for (const fu of await fuentesActividad()) {
          try {
            const [rows] = await prodPool.query(
              `SELECT DATE_FORMAT(CONVERT_TZ(\`${fu.tc}\`, ?, '-05:00'), '%Y-%m-%d %H:%i:%s') AS t FROM \`${fu.tabla}\`
               WHERE \`${fu.u}\`=? AND \`${fu.tc}\` >= ? AND \`${fu.tc}\` < ? ORDER BY \`${fu.tc}\` LIMIT 500`,
              [off, p.prod_user_id, utcSql(ini), utcSql(fin)]);
            rows.forEach(x => acc.push({ t: Date.parse(x.t.replace(' ', 'T') + 'Z') + OFFSET_LIMA_MS, que: NOMBRE_TABLA[fu.tabla] || fu.tabla }));
          } catch (e) { /* tabla sin acceso */ }
        }
        acc.sort((a, b) => a.t - b.t);
        let b = null;
        const cerrar = () => {
          if (!b) return;
          const cuenta = Object.entries(b.que).map(([k, n]) => n + ' ' + k + (n > 1 ? (k.endsWith('n') ? 'es' : 's') : '')).join(', ');
          items.push({ t: b.a, hora: b.a === b.b ? hora(new Date(b.a)) : hora(new Date(b.a)) + '–' + hora(new Date(b.b)), tipo: 'sistema', icono: '⌨',
            texto: 'Trabajó en el sistema: ' + cuenta });
          b = null;
        };
        acc.forEach(x => {
          if (b && x.t - b.b <= 45 * 60000) { b.b = x.t; b.que[x.que] = (b.que[x.que] || 0) + 1; }
          else { cerrar(); b = { a: x.t, b: x.t, que: { [x.que]: 1 } }; }
        });
        cerrar();
      }
      items.sort((a, b) => a.t - b.t);
      res.json({
        fila, items,
        puntos: delDia.filter(x => x.lat != null).map(x => ({ hora: hora(x.t), lat: x.lat, lng: x.lng, dentro: x.dentro, e: x.e, prec: x.prec })),
        sedes: sedes.filter(x => x.lat != null).map(x => ({ nombre: x.nombre, lat: x.lat, lng: x.lng, radio: x.radio_m })),
        tiene_geo: !!p.geo_token
      });
    } catch (e) { res.status(500).json({ error: 'Error al armar el historial: ' + e.message }); }
  });

  // Marcas por revisar (observadas) o historial de revisadas
  app.get('/api/asistencia/admin/marcas', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const estado = ['observada', 'aprobada', 'rechazada', 'manual'].includes(req.query.estado) ? req.query.estado : 'observada';
      const [r] = await portalPool.query(
        `SELECT m.id, m.usuario, p.nombre, DATE_FORMAT(m.fecha,'%Y-%m-%d') AS fecha, m.tipo,
           DATE_FORMAT(m.ts,'%Y-%m-%d %H:%i:%s') AS ts, m.metodo, m.lat, m.lng, m.precision_m, m.distancia_m,
           m.ip, m.equipo, m.agente, m.estado, m.motivos, m.nota_trabajador, m.revisado_por, m.nota_revision,
           m.creado_por, s.nombre AS sede
         FROM asist_marcas m LEFT JOIN asist_personal p ON p.usuario=m.usuario LEFT JOIN asist_sedes s ON s.id=m.sede_id
         WHERE m.estado=? ORDER BY m.fecha DESC, m.ts DESC LIMIT 300`, [estado]);
      // Para ofrecer "registrar equipo" / "agregar IP a la sede" al aprobar
      const [pers] = await portalPool.query(`SELECT usuario, equipos FROM asist_personal`);
      const eqDe = {}; pers.forEach(x => { eqDe[x.usuario] = parsearEquipos(x.equipos).map(q => q.id); });
      const sedes = await leerSedes();
      res.json(r.map(m => ({ ...m, hora: horaLimaDe(deUtcSql(m.ts)), lat: m.lat == null ? null : Number(m.lat), lng: m.lng == null ? null : Number(m.lng),
        observaciones: explicarMotivos(m.motivos),
        puede_registrar_equipo: !!(m.equipo && !(eqDe[m.usuario] || []).includes(m.equipo)),
        puede_agregar_ip: !!(m.ip && m.metodo !== 'ip' && sedes.length && !sedes.some(x => x.ips.includes(m.ip))),
        sede_ip: sedes.length ? { id: sedes[0].id, nombre: sedes[0].nombre } : null })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Aprobar o rechazar una marca observada
  app.post('/api/asistencia/admin/revisar', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { id, estado, nota, registrar_equipo, agregar_ip_sede } = req.body || {};
      if (!['aprobada', 'rechazada'].includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
      if (estado === 'aprobada' && (registrar_equipo || agregar_ip_sede)) {
        const [[m]] = await portalPool.query(`SELECT usuario, equipo, ip, agente, DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha FROM asist_marcas WHERE id=?`, [Number(id) || 0]);
        if (m && registrar_equipo && m.equipo) {
          const p = await fichaDe(m.usuario);
          const lista = parsearEquipos(p.equipos).filter(q => q.id !== m.equipo);
          const ag = String(m.agente || '');
          const etq = /iPhone/.test(ag) ? 'iPhone' : /Android/.test(ag) ? (/Mobile/.test(ag) ? 'Celular Android' : 'Tablet Android') : /Windows/.test(ag) ? 'PC Windows' : /Mac OS X/.test(ag) ? 'Mac' : 'Equipo';
          lista.push({ id: m.equipo, etiqueta: etq, desde: m.fecha });
          while (lista.length > MAX_EQUIPOS) lista.shift(); // se reemplaza el más antiguo
          await portalPool.query(`UPDATE asist_personal SET equipos=? WHERE usuario=?`, [JSON.stringify(lista), m.usuario]);
        }
        if (m && agregar_ip_sede && m.ip) {
          const [[sd]] = await portalPool.query(`SELECT ips FROM asist_sedes WHERE id=?`, [Number(agregar_ip_sede) || 0]);
          if (sd) {
            const ips = listaIps(sd.ips); if (!ips.includes(m.ip)) ips.push(m.ip);
            await portalPool.query(`UPDATE asist_sedes SET ips=? WHERE id=?`, [ips.join(', ').slice(0, 500), Number(agregar_ip_sede)]);
          }
        }
      }
      const [r] = await portalPool.query(
        `UPDATE asist_marcas SET estado=?, revisado_por=?, revisado_ts=UTC_TIMESTAMP(), nota_revision=? WHERE id=?`,
        [estado, quien(req), recortar(nota, 300) || null, Number(id) || 0]);
      if (!r.affectedRows) return res.status(404).json({ error: 'Marca no encontrada' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Marca manual (olvidó marcar, se le cayó el celular…). Queda registrado quién la puso.
  app.post('/api/asistencia/admin/marca-manual', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { usuario, fecha, hora, tipo, nota } = req.body || {};
      if (!usuario || !fechaValida(fecha) || !horaValida(hora) || !['entrada', 'salida'].includes(tipo))
        return res.status(400).json({ error: 'Completa trabajador, fecha, hora y tipo.' });
      if (!recortar(nota, 300)) return res.status(400).json({ error: 'Escribe el motivo de la marca manual.' });
      const ts = new Date(Date.parse(fecha + 'T' + hora + ':00Z') + OFFSET_LIMA_MS);
      if (ts > new Date()) return res.status(400).json({ error: 'No se puede marcar una hora futura.' });
      await fichaDe(usuario);
      await portalPool.query(
        `INSERT INTO asist_marcas (usuario, fecha, tipo, ts, metodo, estado, motivos, nota_revision, revisado_por, revisado_ts, creado_por)
         VALUES (?,?,?,?,'manual','manual','Marca manual',?,?,UTC_TIMESTAMP(),?)
         ON DUPLICATE KEY UPDATE ts=VALUES(ts), metodo='manual', estado='manual', motivos='Corregida manualmente',
           nota_revision=VALUES(nota_revision), revisado_por=VALUES(revisado_por), revisado_ts=UTC_TIMESTAMP()`,
        [usuario, fecha, tipo, utcSql(ts), recortar(nota, 300), quien(req), quien(req)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Personal ──
  app.get('/api/asistencia/admin/personal', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const activos = await sincronizarPersonal();
      const [r] = await portalPool.query(
        `SELECT p.*, (SELECT DATE_FORMAT(MAX(g.ts),'%Y-%m-%d %H:%i:%s') FROM asist_geo g WHERE g.usuario=p.usuario) AS ult_geo,
           (SELECT g.evento FROM asist_geo g WHERE g.usuario=p.usuario AND g.evento<>'latido' ORDER BY g.ts DESC LIMIT 1) AS ult_evento
         FROM asist_personal p ORDER BY p.controlar DESC, p.nombre, p.usuario`);
      const c = await leerConfig();
      r.forEach(p => {
        p.horario_propio = horarioPropio(p, c);
        p.horario = horarioDe(p, c);
        p.fecha_ingreso = p.fecha_ingreso ? fechaLimaDe(new Date(p.fecha_ingreso.getTime ? p.fecha_ingreso.getTime() + 12 * 3600000 : Date.parse(p.fecha_ingreso))) : null;
        if (p.ult_geo) { const d = deUtcSql(p.ult_geo); p.ult_geo = fechaLimaDe(d) + ' ' + horaLimaDe(d); }
        p.tiene_geo = !!p.geo_token; delete p.geo_token; // la clave solo se muestra al generarla
      });
      res.json(r.map(p => ({ ...p, equipos: parsearEquipos(p.equipos), en_railway: activos.has(p.usuario) || p.usuario === process.env.ADMIN_USER })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/asistencia/admin/personal', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const b = req.body || {};
      if (!b.usuario) return res.status(400).json({ error: 'Falta el usuario' });
      let h = null;
      try { h = horarioDeBody(b.horario); } catch (err) { return res.status(400).json({ error: err.message }); }
      if (b.horario && !h) return res.status(400).json({ error: 'Marca al menos un día laborable' });
      await fichaDe(b.usuario);
      // horario null = usa el general. Se limpian los campos sueltos de la versión anterior.
      await portalPool.query(
        `UPDATE asist_personal SET nombre=?, controlar=?, horario_json=?, hora_entrada=NULL, hora_salida=NULL, dias=NULL, prod_user_id=?,
           fecha_ingreso=?, vac_previas=? WHERE usuario=?`,
        [recortar(b.nombre, 120) || b.usuario, b.controlar ? 1 : 0, h ? aJson(h) : null, Number(b.prod_user_id) || null,
          fechaValida(b.fecha_ingreso) ? b.fecha_ingreso : null, Math.max(0, Math.min(365, Math.round(Number(b.vac_previas) || 0))), b.usuario]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Quitar un equipo registrado (cambió de celular, etc.)
  app.post('/api/asistencia/admin/personal/quitar-equipo', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { usuario, equipo } = req.body || {};
      const p = await fichaDe(usuario);
      const lista = equipo ? parsearEquipos(p.equipos).filter(e => e.id !== equipo) : [];
      await portalPool.query(`UPDATE asist_personal SET equipos=? WHERE usuario=?`, [JSON.stringify(lista), usuario]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Generar (o quitar) la clave del celular de empresa para la geocerca
  app.post('/api/asistencia/admin/personal/geo-token', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { usuario, quitar } = req.body || {};
      if (!usuario) return res.status(400).json({ error: 'Falta el usuario' });
      await fichaDe(usuario);
      const token = quitar ? null : require('crypto').randomBytes(20).toString('hex');
      await portalPool.query(`UPDATE asist_personal SET geo_token=? WHERE usuario=?`, [token, usuario]);
      res.json({ ok: true, token });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Usuarios del sistema principal (para vincular la actividad)
  app.get('/api/asistencia/admin/usuarios-sistema', authAdmin, mAsis, async (req, res) => {
    try {
      const [r] = await prodPool.query(`SELECT id, name FROM users ORDER BY name`);
      const fuentes = await fuentesActividad().catch(() => []);
      res.json({ usuarios: r, fuentes: fuentes.map(f => f.tabla) });
    } catch (e) { res.status(500).json({ error: 'No se pudo leer usuarios del sistema: ' + e.message }); }
  });

  // ── Sedes ──
  // ── Computadoras autorizadas para marcar ──
  app.get('/api/asistencia/admin/equipos-marcado', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const c = await leerConfig();
      res.json({ solo_equipos: !!c.solo_equipos, equipos: parsearEquipos(c.equipos_marcado) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/equipos-marcado', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const b = req.body || {};
      const c = await leerConfig();
      let lista = parsearEquipos(c.equipos_marcado);
      let solo = !!c.solo_equipos;
      if (b.accion === 'autorizar') {
        const eq = equipoValido(b.equipo);
        if (!eq) return res.status(400).json({ error: 'No se pudo identificar este equipo' });
        lista = lista.filter(x => x.id !== eq);
        lista.push({ id: eq, etiqueta: recortar(b.etiqueta, 60) || 'Computadora', desde: fechaLimaDe(new Date()), por: quien(req) });
      } else if (b.accion === 'quitar') {
        lista = lista.filter(x => x.id !== b.equipo);
        if (!lista.length) solo = false; // sin equipos no se podría marcar desde ningún lado
      } else if (b.accion === 'modo') {
        if (b.activo && !lista.length) return res.status(400).json({ error: 'Primero autoriza la computadora de la tienda (ábrela desde esa PC y pulsa "Autorizar esta computadora").' });
        solo = !!b.activo;
      } else return res.status(400).json({ error: 'Acción inválida' });
      await portalPool.query(`UPDATE asist_config SET equipos_marcado=?, solo_equipos=? WHERE id=1`, [JSON.stringify(lista), solo ? 1 : 0]);
      res.json({ ok: true, solo_equipos: solo, equipos: lista });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/asistencia/admin/sedes', authAdmin, mAsis, async (req, res) => {
    try { await asegurarTablas(); res.json({ sedes: await leerSedes(false), mi_ip: ipCliente(req) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/asistencia/admin/sedes', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const b = req.body || {};
      const nombre = recortar(b.nombre, 100);
      if (!nombre) return res.status(400).json({ error: 'Ponle un nombre a la sede' });
      const lat = b.lat === '' || b.lat == null ? null : Number(b.lat);
      const lng = b.lng === '' || b.lng == null ? null : Number(b.lng);
      if ((lat != null && (!isFinite(lat) || Math.abs(lat) > 90)) || (lng != null && (!isFinite(lng) || Math.abs(lng) > 180)))
        return res.status(400).json({ error: 'Coordenadas inválidas' });
      const radio = Math.min(2000, Math.max(20, Number(b.radio_m) || 100));
      const ips = listaIps(b.ips).join(', ').slice(0, 500);
      const vals = [nombre, lat, lng, radio, ips, b.activo === false || b.activo === 0 ? 0 : 1];
      if (b.id) await portalPool.query(`UPDATE asist_sedes SET nombre=?, lat=?, lng=?, radio_m=?, ips=?, activo=? WHERE id=?`, [...vals, Number(b.id)]);
      else await portalPool.query(`INSERT INTO asist_sedes (nombre, lat, lng, radio_m, ips, activo) VALUES (?,?,?,?,?,?)`, vals);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/asistencia/admin/sedes/eliminar', authAdmin, mAsis, async (req, res) => {
    try { await asegurarTablas(); await portalPool.query(`DELETE FROM asist_sedes WHERE id=?`, [Number((req.body || {}).id) || 0]); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Ajustes del saldo acumulado (p. ej. "ya lo compensó" o "se le descontó") ──
  app.post('/api/asistencia/admin/ajustes', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { usuario, minutos, nota } = req.body || {};
      const m = Math.round(Number(minutos));
      if (!usuario || !isFinite(m) || m === 0 || Math.abs(m) > 100000) return res.status(400).json({ error: 'Datos inválidos' });
      await portalPool.query(`INSERT INTO asist_ajustes (usuario, fecha, minutos, nota, creado_por) VALUES (?,?,?,?,?)`,
        [usuario, fechaLimaDe(new Date()), m, recortar(nota, 300) || null, quien(req)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/asistencia/admin/ajustes', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const [r] = await portalPool.query(`SELECT id, usuario, DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha, minutos, nota, creado_por FROM asist_ajustes WHERE usuario=? ORDER BY id DESC`, [recortar(req.query.usuario, 80)]);
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/ajustes/eliminar', authAdmin, mAsis, async (req, res) => {
    try { await asegurarTablas(); await portalPool.query(`DELETE FROM asist_ajustes WHERE id=?`, [Number((req.body || {}).id) || 0]); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Vacaciones de todos (o de uno) ──
  app.get('/api/asistencia/admin/vacaciones', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const u = recortar(req.query.usuario, 80);
      const [pers] = await portalPool.query(`SELECT usuario FROM asist_personal WHERE controlar=1 ${u ? 'AND usuario=?' : ''} ORDER BY nombre`, u ? [u] : []);
      const out = [];
      for (const x of pers) out.push(await vacacionesDe(x.usuario));
      res.json(out.filter(Boolean));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Ausencias justificadas ──
  app.get('/api/asistencia/admin/justificaciones', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { desde, hasta } = rangoDe(req.query);
      const usuario = recortar(req.query.usuario, 80) || null;
      const [r] = await portalPool.query(
        `SELECT j.id, j.usuario, p.nombre, DATE_FORMAT(j.desde,'%Y-%m-%d') AS desde, DATE_FORMAT(j.hasta,'%Y-%m-%d') AS hasta,
           j.tipo, j.minutos, j.nota, j.creado_por
         FROM asist_justificaciones j LEFT JOIN asist_personal p ON p.usuario=j.usuario
         WHERE j.hasta >= ? AND j.desde <= ? ${usuario ? 'AND j.usuario=?' : ''} ORDER BY j.desde`,
        usuario ? [desde, hasta, usuario] : [desde, hasta]);
      res.json(r.map(x => ({ ...x, tipo_nombre: TIPOS_JUST[x.tipo] || 'Justificado' })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/justificaciones', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const b = req.body || {};
      if (!b.usuario) return res.status(400).json({ error: 'Elige el trabajador' });
      if (!TIPOS_JUST[b.tipo]) return res.status(400).json({ error: 'Elige el tipo' });
      if (!fechaValida(b.desde)) return res.status(400).json({ error: 'Fecha inválida' });
      const hasta = fechaValida(b.hasta) ? b.hasta : b.desde;
      if (hasta < b.desde) return res.status(400).json({ error: 'La fecha final es anterior a la inicial' });
      if (sumarDias(b.desde, 366) < hasta) return res.status(400).json({ error: 'Rango demasiado largo' });
      let minutos = null;
      if (b.minutos != null && b.minutos !== '') {
        minutos = Math.round(Number(b.minutos));
        if (!(minutos > 0 && minutos <= 24 * 60)) return res.status(400).json({ error: 'Horas del permiso inválidas' });
        if (hasta !== b.desde) return res.status(400).json({ error: 'Un permiso por horas es de un solo día' });
      }
      await fichaDe(b.usuario);
      if (b.tipo === 'vacaciones' && minutos == null && !b.forzar) {
        const probs = await validarVacaciones(b.usuario, b.desde, hasta);
        if (probs.length) return res.status(409).json({ error: probs.join(' '), puede_forzar: true });
      }
      await portalPool.query(
        `INSERT INTO asist_justificaciones (usuario, desde, hasta, tipo, minutos, nota, creado_por, creado_ts) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
        [b.usuario, b.desde, hasta, b.tipo, minutos, recortar(b.nota, 300) || null, quien(req)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/justificaciones/eliminar', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      await portalPool.query(`DELETE FROM asist_justificaciones WHERE id=?`, [Number((req.body || {}).id) || 0]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Feriados ──
  app.get('/api/asistencia/admin/feriados', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const anio = /^\d{4}$/.test(req.query.anio || '') ? req.query.anio : fechaLimaDe(new Date()).slice(0, 4);
      const [r] = await portalPool.query(
        `SELECT DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha, nombre, creado_por FROM asist_feriados WHERE YEAR(fecha)=? ORDER BY fecha`, [anio]);
      res.json({ anio, feriados: r.map(x => ({ ...x, dia: diaSemana(x.fecha) })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/feriados', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { fecha, nombre } = req.body || {};
      if (!fechaValida(fecha)) return res.status(400).json({ error: 'Fecha inválida' });
      await portalPool.query(
        `INSERT INTO asist_feriados (fecha, nombre, creado_por) VALUES (?,?,?) ON DUPLICATE KEY UPDATE nombre=VALUES(nombre), creado_por=VALUES(creado_por)`,
        [fecha, recortar(nombre, 120) || 'Feriado', quien(req)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/asistencia/admin/feriados/eliminar', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const { fecha } = req.body || {};
      if (!fechaValida(fecha)) return res.status(400).json({ error: 'Fecha inválida' });
      await portalPool.query(`DELETE FROM asist_feriados WHERE fecha=?`, [fecha]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Configuración general ──
  app.get('/api/asistencia/admin/config', authAdmin, mAsis, async (req, res) => {
    try { await asegurarTablas(); const c = await leerConfig(); res.json({ ...c, horario: horarioGeneral(c) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/asistencia/admin/config', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const b = req.body || {};
      let h;
      try { h = horarioDeBody(b.horario); } catch (err) { return res.status(400).json({ error: err.message }); }
      if (!h) return res.status(400).json({ error: 'Marca al menos un día laborable' });
      const d1 = h[1] || Object.values(h)[0], dias = Object.keys(h).join(',');
      const ent = (v, min, max, def) => { const n = Math.round(Number(v)); return isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
      const tz = ['+00:00', '-05:00'].includes(b.prod_tz) ? b.prod_tz : '+00:00';
      await portalPool.query(
        `UPDATE asist_config SET horario_json=?, hora_entrada=?, hora_salida=?, dias=?, tolerancia_min=?, precision_max_m=?, min_jornada_min=?, prod_tz=?, vac_dias=? WHERE id=1`,
        [aJson(h), d1.entrada, d1.salida, dias, ent(b.tolerancia_min, 0, 120, 10), ent(b.precision_max_m, 20, 2000, 150),
          ent(b.min_jornada_min, 0, 600, 30), tz, [15, 30].includes(Number(b.vac_dias)) ? Number(b.vac_dias) : 15]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Excel ──
  app.get('/api/asistencia/admin/excel', authAdmin, mAsis, async (req, res) => {
    try {
      await asegurarTablas();
      const ExcelJS = require('exceljs');
      const { desde, hasta } = rangoDe(req.query);
      const r = await construirResumen(desde, hasta);
      const wb = new ExcelJS.Workbook();
      const cabecera = (ws, cols) => {
        cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; });
        const hr = ws.addRow(cols.map(c => c[0]));
        hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        hr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF000726' } };
        return hr.number;
      };
      const hhmm = m => m == null ? '' : `${Math.floor(m / 60)}:${p2(m % 60)}`;
      const sgn = m => m == null ? '' : (m < 0 ? '-' : '+') + hhmm(Math.abs(m));
      const ESTADO = { completo: 'Completo', en_curso: 'En curso', sin_salida: 'Sin salida', pendiente: 'Pendiente', falta: 'Falta', sin_entrada: 'Sin entrada', feriado: 'Feriado', justificada: 'Justificada' };
      const DIAS = ['', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

      const ws1 = wb.addWorksheet('Resumen');
      cabeceraExcel(ws1, 'Asistencia — resumen', [['Desde', desde], ['Hasta', hasta]], 13);
      const h1 = cabecera(ws1, [['Trabajador', 26], ['Días laborables', 14], ['Asistió', 10], ['Faltas', 10], ['Tardanzas', 11],
        ['Min. tardanza', 13], ['Sin salida', 11], ['Horas trabajadas', 15], ['Observadas', 12], ['Salidas del local', 15], ['Tiempo fuera', 12], ['Tard. compensadas', 15], ['Saldo de horas', 14]]);
      r.totales.forEach(t => ws1.addRow([t.nombre, t.dias_lab, t.asistidos, t.faltas, t.tardanzas, t.min_tardanza, t.sin_salida, hhmm(t.min_trabajados), t.observadas, t.salidas, hhmm(t.min_fuera), t.compensadas, sgn(t.saldo)]));
      ws1.views = [{ state: 'frozen', ySplit: h1 }];

      const ws2 = wb.addWorksheet('Detalle diario');
      cabeceraExcel(ws2, 'Asistencia — detalle diario', [['Desde', desde], ['Hasta', hasta]], 18);
      const h2 = cabecera(ws2, [['Fecha', 11], ['Día', 6], ['Trabajador', 24], ['Horario', 12], ['Entrada', 9], ['Salida', 9],
        ['Horas', 8], ['Saldo', 8], ['Tardanza (min)', 13], ['Salió antes (min)', 15], ['Estado', 12], ['1ª acción sistema', 15],
        ['Últ. acción sistema', 16], ['Min. hasta 1ª acción', 17], ['Acciones', 9], ['Fuera del local', 26], ['Observaciones', 40], ['Nota trabajador', 30]]);
      r.filas.forEach(f => ws2.addRow([f.fecha, DIAS[f.dia], f.nombre, f.feriado ? 'Feriado: ' + f.feriado : f.horario, f.entrada || '', f.salida || '',
        hhmm(f.min_trabajados), sgn(f.saldo), f.min_tardanza ? f.min_tardanza + (f.tardanza_compensada ? ' (compensada)' : '') : '', f.min_salida_antes || '', ESTADO[f.estado] || f.estado,
        f.act_primera || '', f.act_ultima || '', f.min_hasta_actividad == null ? '' : f.min_hasta_actividad, f.act_acciones || '',
        (f.fuera || []).map(x => x.estado === 'incierto' ? `${x.desde}–? (sin aviso de regreso; en el local a las ${x.hasta})` : `${x.desde}–${x.hasta} (${x.min} min)`).join(', '),
        (f.observaciones || []).map(o => o.texto).join(' · '), f.notas]));
      ws2.views = [{ state: 'frozen', ySplit: h2 }];
      ws2.autoFilter = { from: { row: h2, column: 1 }, to: { row: h2, column: 18 } };

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${nombreTrazable('asistencia')}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (e) { res.status(500).json({ error: 'Error al generar el Excel: ' + e.message }); }
  });

  return { prepararTablas: asegurarTablas, _test: { cuotas, tipoDia, sumarAnios, lineaDia, distanciaM, ipCliente, fechaLimaDe, horaLimaDe, diaSemana } };
};
