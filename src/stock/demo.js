// Productos de ejemplo para probar el sistema sin conectarlo al inventario real
const PRODUCTOS = [
  ['CAD-11V-KMC', 'Cadena KMC X11 11 velocidades', 8, 95],
  ['CAD-9V-SH', 'Cadena Shimano HG53 9 velocidades', 12, 62],
  ['PAS-FR-SH-RES', 'Pastillas de freno Shimano resina B01S', 20, 28],
  ['PAS-FR-MET', 'Pastillas de freno metálicas genéricas', 15, 22],
  ['CAB-CAMBIO', 'Cable de cambio inoxidable 2.1 m', 40, 6],
  ['FUN-CAMBIO', 'Funda de cambio 4 mm (metro)', 30, 5],
  ['NEU-29-2.2', 'Neumático 29 x 2.2 MTB', 6, 110],
  ['NEU-700-25', 'Neumático ruta 700 x 25c', 9, 85],
  ['NEU-26-1.95', 'Neumático 26 x 1.95', 0, 55],
  ['TUB-29-PRE', 'Neumático interior (tubo) 29 presta', 25, 18],
  ['LIQ-TUBELESS', 'Líquido sellante tubeless 120 ml', 10, 32],
  ['ACE-CAD-120', 'Lubricante de cadena 120 ml', 18, 25],
  ['ACE-MIN-SH', 'Aceite mineral Shimano 100 ml (purga)', 5, 45],
  ['CAS-11-50', 'Cassette 11-50 12 velocidades', 2, 380],
  ['RAD-DIS-160', 'Disco de freno 160 mm 6 tornillos', 7, 48],
  ['MOT-CTRL-36V', 'Controlador motor 36V 15A', 4, 180],
  ['MOT-CTRL-48V', 'Controlador motor 48V 25A', 3, 240],
  ['MOT-ROD-6001', 'Rodamiento 6001-2RS para motor', 30, 9],
  ['MOT-ROD-6202', 'Rodamiento 6202-2RS para motor', 24, 11],
  ['MOT-HALL', 'Sensor hall de motor (unidad)', 15, 7],
  ['MOT-PAS-12', 'Sensor PAS 12 imanes', 6, 45],
  ['MOT-ACEL', 'Acelerador de pulgar', 8, 38],
  ['MOT-CON-XT60', 'Conector XT60 (par)', 50, 6],
  ['MOT-CON-JUL', 'Conector Julet 3 pines', 20, 12],
  ['MOT-DISP-LCD', 'Display LCD KT para kit eléctrico', 3, 160],
  ['MOT-ENG-NYL', 'Engranaje de nylon para motor buje', 10, 35],
  ['BAT-CARG-48', 'Cargador batería 48V 2A', 4, 120],
  ['MOT-CABLE-FASE', 'Cable de fase 14 AWG (metro)', 40, 8],
  ['ACE-20W50-1L', 'Aceite 20W50 moto 4T (litro)', 36, 32],
  ['ACE-10W40-1L', 'Aceite 10W40 semisintético (litro)', 24, 38],
  ['ACE-5W30-QT', 'Aceite 5W30 sintético (cuarto)', 40, 42],
  ['FIL-ACE-MOTO', 'Filtro de aceite moto (universal 150-250cc)', 15, 18],
  ['FIL-AIRE-MOTO', 'Filtro de aire moto', 10, 25],
  ['FIL-ACE-AUTO', 'Filtro de aceite auto', 20, 28],
  ['FIL-AIRE-AUTO', 'Filtro de aire auto', 12, 45],
  ['BUJ-NGK-CR7', 'Bujía NGK CR7HSA', 30, 14],
  ['BUJ-NGK-IRID', 'Bujía NGK iridium', 16, 48],
  ['KIT-ARR-428', 'Kit de arrastre 428 (cadena + piñones)', 5, 135],
  ['PAS-MOTO-DEL', 'Pastillas freno delantero moto', 14, 35],
  ['PAS-AUTO-DEL', 'Pastillas freno delantero auto', 8, 120],
  ['LIQ-FRENO-DOT4', 'Líquido de frenos DOT4 250 ml', 18, 22],
  ['REF-1GAL', 'Refrigerante (galón)', 10, 55],
  ['LIM-INYEC', 'Limpiador de inyectores', 12, 26],
];

function buscar(q) {
  const t = q.toLowerCase().replace(/%/g, '');
  return PRODUCTOS
    .filter(([sku, nombre]) => !t || sku.toLowerCase().includes(t) || nombre.toLowerCase().includes(t))
    .slice(0, 25)
    .map(([sku, nombre, stock, precio]) => ({ sku, nombre, stock, precio }));
}

module.exports = { buscar };
