// Utilidades compartidas por rutas y vistas

const MONEDA = process.env.MONEDA || 'PEN';
const LOCALE = process.env.LOCALE || 'es-PE';
const ZONA = process.env.ZONA_HORARIA || 'America/Lima';

const fmtMoneda = new Intl.NumberFormat(LOCALE, {
  style: 'currency', currency: MONEDA,
  maximumFractionDigits: MONEDA === 'COP' ? 0 : 2,
  minimumFractionDigits: MONEDA === 'COP' ? 0 : 2,
});

function dinero(n) {
  return fmtMoneda.format(Number(n) || 0);
}

function cantidad(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toLocaleString(LOCALE, { maximumFractionDigits: 2 });
}

function fecha(d, conHora = false) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  const opts = { timeZone: ZONA, day: '2-digit', month: 'short', year: 'numeric' };
  if (conHora) Object.assign(opts, { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleString(LOCALE, opts);
}

// Fecha solo-día (columnas DATE llegan como Date a medianoche local del servidor)
function dia(d) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  return date.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short', year: 'numeric' });
}

function isoDia(d) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

// Enteros con separador de miles (kilometraje)
function miles(n) {
  return (Number(n) || 0).toLocaleString(LOCALE, { maximumFractionDigits: 0 });
}

function numeroOrden(id) {
  return 'OS-' + String(id).padStart(4, '0');
}

// Flujo de estados de una orden, en orden
const ESTADOS = [
  { key: 'recibido', label: 'Recibido', color: 'gris' },
  { key: 'diagnostico', label: 'En diagnóstico', color: 'azul' },
  { key: 'esperando_aprobacion', label: 'Esperando aprobación', color: 'ambar' },
  { key: 'esperando_repuestos', label: 'Esperando repuestos', color: 'ambar' },
  { key: 'en_reparacion', label: 'En reparación', color: 'azul' },
  { key: 'listo', label: 'Listo para entregar', color: 'verde' },
  { key: 'entregado', label: 'Entregado', color: 'oscuro' },
  { key: 'cancelado', label: 'Cancelado', color: 'rojo' },
];
const ESTADO = Object.fromEntries(ESTADOS.map((e) => [e.key, e]));
const ESTADOS_ACTIVOS = ['recibido', 'diagnostico', 'esperando_aprobacion', 'esperando_repuestos', 'en_reparacion', 'listo'];

function estadoLabel(k) {
  return (ESTADO[k] && ESTADO[k].label) || k;
}

// Tipos de equipo: vienen de la tabla tipos_equipo y se guardan en memoria (ver config.js)
let TIPOS = [];
function setTipos(lista) { TIPOS = lista; }
function tipos(soloActivos = true) { return soloActivos ? TIPOS.filter((t) => t.activo) : TIPOS; }
function tipo(k) { return TIPOS.find((t) => t.key === k) || null; }
function tipoLabel(k) {
  const t = tipo(k);
  return t ? t.nombre : (k || '');
}
// Lista [[clave, etiqueta], ...] del checklist de un tipo
function checklistDe(k) {
  const t = tipo(k) || tipo('otro');
  return t ? (t.checklist || []).map((i) => [i.k, i.l]) : [];
}

const CATEGORIAS = [
  { key: 'diagnostico', label: 'Diagnóstico' },
  { key: 'preventivo', label: 'Mantenimiento preventivo' },
  { key: 'reparacion', label: 'Reparación' },
  { key: 'adicional', label: 'Adicional' },
];
function categoriaLabel(k) {
  const c = CATEGORIAS.find((x) => x.key === k);
  return c ? c.label : k;
}

const ETAPAS_FOTO = [
  { key: 'whatsapp', label: 'WhatsApp (capturas)' },
  { key: 'ingreso', label: 'Ingreso' },
  { key: 'diagnostico', label: 'Diagnóstico' },
  { key: 'proceso', label: 'Proceso' },
  { key: 'entrega', label: 'Entrega' },
];
function etapaLabel(k) {
  const e = ETAPAS_FOTO.find((x) => x.key === k);
  return e ? e.label : k;
}

const PERFILES = [
  { key: 'normal', label: 'Normal' },
  { key: 'competidor', label: 'Competidor' },
  { key: 'profesor', label: 'Profesor / instructor' },
];
function perfilLabel(k) {
  const p = PERFILES.find((x) => x.key === k);
  return p ? p.label : 'Normal';
}

function horas(n) {
  if (n === null || n === undefined) return '';
  const v = Number(n);
  return (Number.isInteger(v) ? v : v.toLocaleString(LOCALE, { maximumFractionDigits: 2 })) + ' h';
}

const CHECK_VALORES = [
  { key: 'ok', label: 'Bien' },
  { key: 'obs', label: 'Revisar' },
  { key: 'mal', label: 'Mal' },
  { key: 'na', label: 'N/A' },
];
function checkLabel(v) {
  const x = CHECK_VALORES.find((c) => c.key === v);
  return x ? x.label : '';
}

function equipoNombre(e) {
  if (!e) return '';
  const partes = [e.marca, e.modelo, e.anio].filter(Boolean).join(' ');
  const placa = e.placa ? ` · ${String(e.placa).toUpperCase()}` : '';
  return `${tipoLabel(e.tipo || e.equipo_tipo)}${partes ? ' ' + partes : ''}${placa}`;
}

// Normaliza un teléfono para wa.me (solo dígitos, con indicativo)
function telefonoWhatsApp(tel) {
  if (!tel) return null;
  let d = String(tel).replace(/\D/g, '');
  if (!d) return null;
  const cc = (process.env.INDICATIVO_PAIS || '51').replace(/\D/g, '');
  // Número local (Perú: 9 dígitos) → se antepone el indicativo; si es más largo ya lo trae
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.length <= 10) d = cc + d.replace(/^0+/, '');
  return d;
}

function waLink(tel, texto) {
  const n = telefonoWhatsApp(tel);
  const t = encodeURIComponent(texto || '');
  return n ? `https://wa.me/${n}?text=${t}` : `https://wa.me/?text=${t}`;
}

// Fecha y hora de Lima para un <input type="datetime-local"> (AAAA-MM-DDTHH:MM)
function fechaHoraInput(d) {
  const t = new Date(new Date(d).getTime() - 5 * 3600000); // Perú: UTC-5 todo el año
  return t.toISOString().slice(0, 16);
}

// Fecha y hora de Lima en texto: 03-11-2026 10:38
function fechaHora(d) {
  if (!d) return '';
  const [f, hm] = fechaHoraInput(d).split('T');
  const [a, m, dd] = f.split('-');
  return `${dd}-${m}-${a} ${hm}`;
}

// Texto escrito por el taller, como en WhatsApp: *negrita* y _cursiva_. Los saltos de línea se respetan con CSS.
function textoRico(t) {
  const esc = String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return esc
    .replace(/(^|[\s(¡¿])\*([^*\n]+?)\*(?=$|[\s.,;:!?)])/gm, '$1<b>$2</b>')
    .replace(/(^|[\s(¡¿])_([^_\n]+?)_(?=$|[\s.,;:!?)])/gm, '$1<i>$2</i>');
}

// DNI (8 dígitos), RUC (11) o carné de extranjería (9 o 12)
function tipoDocumento(d) {
  const n = String(d || '').replace(/\D/g, '').length;
  return n === 8 ? 'DNI' : n === 11 ? 'RUC' : n === 9 || n === 12 ? 'CE' : 'Doc.';
}

function nombreTaller() {
  return process.env.TALLER_NOMBRE || 'Aviante';
}

module.exports = {
  fechaHoraInput, fechaHora, textoRico,
  tipoDocumento,
  dinero, cantidad, miles, fecha, dia, isoDia, numeroOrden,
  ESTADOS, ESTADO, ESTADOS_ACTIVOS, estadoLabel,
  setTipos, tipos, tipo, tipoLabel, checklistDe, CHECK_VALORES, checkLabel,
  CATEGORIAS, categoriaLabel, PERFILES, perfilLabel, ETAPAS_FOTO, etapaLabel, horas,
  equipoNombre, telefonoWhatsApp, waLink, nombreTaller,
};
