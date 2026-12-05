// Ajustes del taller guardados en la base de datos (tarifa por hora, tipos de equipo)
const db = require('./db');
const h = require('./helpers');

async function cargarTipos() {
  const lista = await db.many('SELECT * FROM tipos_equipo ORDER BY orden, nombre');
  h.setTipos(lista);
  return lista;
}

async function ajuste(clave, def = null) {
  const r = await db.one('SELECT valor FROM ajustes WHERE clave = $1', [clave]);
  return r ? r.valor : def;
}

async function guardarAjuste(clave, valor) {
  await db.query(
    `INSERT INTO ajustes (clave, valor) VALUES ($1, $2)
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`, [clave, String(valor)]);
}

async function tarifaGeneral() {
  return Number(await ajuste('tarifa_hora', '0')) || 0;
}

// Tarifa por hora para un tipo de equipo: la del tipo si tiene, si no la general
async function tarifaPara(tipoKey) {
  const t = h.tipo(tipoKey);
  if (t && t.tarifa_hora !== null && t.tarifa_hora !== undefined) return Number(t.tarifa_hora);
  return tarifaGeneral();
}

// Convierte "Frenos\nLuces" en [{k,l}], conservando las claves de las etiquetas que ya existían
function checklistDesdeTexto(texto, anterior = []) {
  const porLabel = new Map(anterior.map((i) => [i.l.trim().toLowerCase(), i.k]));
  const usadas = new Set();
  const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item';
  return String(texto || '')
    .split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => {
      let k = porLabel.get(l.toLowerCase()) || slug(l);
      while (usadas.has(k)) k += '_';
      usadas.add(k);
      return { k, l };
    });
}

module.exports = { cargarTipos, ajuste, guardarAjuste, tarifaGeneral, tarifaPara, checklistDesdeTexto };
