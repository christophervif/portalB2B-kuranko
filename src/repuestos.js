// Catálogo de identificación de repuestos: etiquetas y consultas compartidas
const db = require('./db');

const ESTADOS = [
  { key: 'coinciden', label: 'Fuentes coinciden', pill: 'pill-azul', desc: 'Dos o más proveedores dan la misma medida.' },
  { key: 'por_verificar', label: 'Por verificar', pill: 'pill-ambar', desc: 'Una sola fuente, o posición deducida.' },
  { key: 'conflicto', label: 'Conflicto: medir', pill: 'pill-rojo', desc: 'Las fuentes no coinciden. Medir antes de pedir.' },
  { key: 'sin_medida', label: 'Sin medida', pill: 'pill-gris', desc: 'Solo se conoce la posición.' },
];
const VERIFICADO = { key: 'verificado', label: 'Verificado en taller', pill: 'pill-verde', desc: 'Medido con la pieza en mano. Se puede pedir con seguridad.' };

const TIPOS = [
  { key: 'bolas', label: 'Rodamiento de bolas' },
  { key: 'agujas', label: 'Casquillo de agujas' },
  { key: 'rueda_libre', label: 'Rueda libre / embrague' },
  { key: 'oring', label: 'O-ring' },
  { key: 'reten', label: 'Retén' },
  { key: 'correa', label: 'Correa' },
  { key: 'engranaje', label: 'Engranaje' },
  { key: 'electronica', label: 'Electrónica' },
  { key: 'otro', label: 'Otro' },
];

const NIVELES = [
  { key: 'original', label: 'Original', pill: 'pill-oscuro' },
  { key: 'directo', label: 'Equivalente directo', pill: 'pill-verde' },
  { key: 'observacion', label: 'Sirve con observación', pill: 'pill-ambar' },
  { key: 'no_sirve', label: 'No sirve', pill: 'pill-rojo' },
];

const FUENTES = ['Brose (original)', 'Bosch (original)', 'Yamaha (original)', 'eBike Motor Centre', 'Black Bearing', 'SGM', 'ISB Sport', 'WAG', 'BiciFix', 'Axevo', 'Rodabike360', 'Proveedor local'];

const buscar = (lista, k) => lista.find((x) => x.key === k) || null;

// Estado que se muestra: la verificación del taller manda sobre lo que dicen las fuentes
function estadoDe(r) {
  if (r.verificado_en) return VERIFICADO;
  return buscar(ESTADOS, r.estado) || ESTADOS[1];
}
const tipoLabel = (k) => (buscar(TIPOS, k) || { label: k }).label;
const nivel = (k) => buscar(NIVELES, k) || { label: k, pill: 'pill-gris' };
const seguro = (r) => !!r.verificado_en || r.estado === 'coinciden';

// Texto para comparar búsquedas: minúsculas, "×" y "*" como "x", coma decimal como punto, sin espacios
const normalizar = (s) => String(s || '').toLowerCase().replace(/[×*]/g, 'x').replace(/,/g, '.').replace(/\s+/g, '');
const SQL_NORMALIZAR = (expr) => `regexp_replace(replace(regexp_replace(lower(${expr}), '[×*]', 'x', 'g'), ',', '.'), '\\s+', '', 'g')`;

// Modelos con piezas cargadas, agrupados por marca
async function modelosConPiezas() {
  const filas = await db.many(`
    SELECT mo.id, mo.nombre, ma.nombre AS marca, ma.id AS marca_id,
           count(DISTINCT u.repuesto_id)::int AS piezas,
           count(DISTINCT u.repuesto_id) FILTER (WHERE r.verificado_en IS NOT NULL)::int AS verificadas,
           count(DISTINCT u.repuesto_id) FILTER (WHERE r.verificado_en IS NOT NULL OR r.estado = 'coinciden')::int AS seguras,
           EXISTS (SELECT 1 FROM repuesto_despieces d WHERE d.modelo_id = mo.id) AS tiene_despiece
    FROM repuesto_ubicaciones u
    JOIN repuestos r ON r.id = u.repuesto_id
    JOIN motor_modelos mo ON mo.id = u.modelo_id
    JOIN motor_marcas ma ON ma.id = mo.marca_id
    GROUP BY mo.id, mo.nombre, mo.orden, ma.nombre, ma.id, ma.orden
    ORDER BY ma.orden, ma.nombre, mo.orden, mo.nombre`);
  const marcas = [];
  for (const f of filas) {
    let m = marcas.find((x) => x.id === f.marca_id);
    if (!m) marcas.push(m = { id: f.marca_id, nombre: f.marca, modelos: [] });
    m.modelos.push(f);
  }
  return marcas;
}

// Todos los modelos activos (para asignar una pieza a otro motor)
async function todosLosModelos() {
  return db.many(`
    SELECT mo.id, mo.nombre, ma.nombre AS marca FROM motor_modelos mo JOIN motor_marcas ma ON ma.id = mo.marca_id
    WHERE mo.activo AND ma.activo ORDER BY ma.orden, ma.nombre, mo.orden, mo.nombre`);
}

// Códigos de varias piezas, en un mapa repuesto_id -> [códigos]
async function codigosDe(ids) {
  if (!ids.length) return {};
  const filas = await db.many('SELECT * FROM repuesto_codigos WHERE repuesto_id = ANY($1) ORDER BY orden, id', [ids]);
  const mapa = {};
  for (const c of filas) (mapa[c.repuesto_id] = mapa[c.repuesto_id] || []).push(c);
  return mapa;
}

module.exports = {
  ESTADOS, VERIFICADO, TIPOS, NIVELES, FUENTES,
  estadoDe, tipoLabel, nivel, seguro, normalizar, SQL_NORMALIZAR,
  modelosConPiezas, todosLosModelos, codigosDe,
};
