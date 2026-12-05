// Copia automática de fotos e informes en OneDrive (Microsoft Graph, carpeta de la app).
// Variables: MS_CLIENT_ID, MS_CLIENT_SECRET (registro de app en Microsoft Entra / Azure).
// El portal solo puede escribir en su propia carpeta: OneDrive > Aplicaciones > <nombre de la app>.
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const h = require('./helpers');

const SCOPES = 'offline_access User.Read Files.ReadWrite.AppFolder';
const AUTH = process.env.MS_AUTH_URL || `https://login.microsoftonline.com/${process.env.MS_TENANT || 'common'}/oauth2/v2.0`;
const GRAPH = process.env.MS_GRAPH_URL || 'https://graph.microsoft.com/v1.0';

const configurado = () => !!(process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET);
const urlRetorno = (base) => `${process.env.APP_URL || base}/config/nube/onedrive/callback`;

function urlConectar(base, state) {
  const p = new URLSearchParams({
    client_id: process.env.MS_CLIENT_ID, response_type: 'code', redirect_uri: urlRetorno(base),
    response_mode: 'query', scope: SCOPES, state, prompt: 'select_account',
  });
  return `${AUTH}/authorize?${p}`;
}

async function pedirToken(params) {
  const r = await fetch(`${AUTH}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID, client_secret: process.env.MS_CLIENT_SECRET, scope: SCOPES, ...params }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error_description || d.error || `Error ${r.status} al pedir el token`);
  return d;
}

let cache = { token: null, vence: 0 };

async function guardarTokens(d) {
  if (d.refresh_token) await config.guardarAjuste('onedrive_refresh_token', d.refresh_token);
  cache = { token: d.access_token, vence: Date.now() + (Number(d.expires_in || 3600) - 120) * 1000 };
}

async function completarConexion(code, base) {
  const d = await pedirToken({ grant_type: 'authorization_code', code, redirect_uri: urlRetorno(base) });
  await guardarTokens(d);
  const me = await graph('GET', '/me?$select=displayName,mail,userPrincipalName');
  await config.guardarAjuste('onedrive_cuenta', `${me.displayName || ''} <${me.mail || me.userPrincipalName || ''}>`.trim());
  await config.guardarAjuste('nube_activa', 'true');
  await config.guardarAjuste('nube_error', '');
  return me;
}

async function token() {
  if (cache.token && Date.now() < cache.vence) return cache.token;
  const refresh = await config.ajuste('onedrive_refresh_token', '');
  if (!refresh) throw new Error('OneDrive no está conectado');
  const d = await pedirToken({ grant_type: 'refresh_token', refresh_token: refresh });
  await guardarTokens(d);
  return cache.token;
}

async function graph(metodo, ruta, cuerpo, tipo) {
  const r = await fetch(GRAPH + ruta, {
    method: metodo,
    headers: { Authorization: `Bearer ${await token()}`, ...(tipo ? { 'Content-Type': tipo } : {}) },
    body: cuerpo,
    signal: AbortSignal.timeout(60000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d.error && d.error.message) || `OneDrive respondió ${r.status}`);
  return d;
}

// Sube (o reemplaza) un archivo dentro de la carpeta de la app
async function subir(ruta, buffer, tipo) {
  const p = ruta.split('/').map(encodeURIComponent).join('/');
  return graph('PUT', `/me/drive/special/approot:/${p}:/content`, buffer, tipo);
}

// Descarga un archivo de la carpeta de la app (OneDrive entrega el contenido por una dirección temporal)
async function descargar(ruta) {
  const p = ruta.split('/').map(encodeURIComponent).join('/');
  const r = await fetch(`${GRAPH}/me/drive/special/approot:/${p}:/content`, {
    headers: { Authorization: `Bearer ${await token()}` },
    redirect: 'follow',
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`OneDrive respondió ${r.status} al descargar`);
  return Buffer.from(await r.arrayBuffer());
}

// Ruta del PDF del informe de una orden en OneDrive
async function rutaInforme(ordenId) {
  const carpeta = await carpetaOrden(ordenId);
  return carpeta ? `${carpeta}/Informe-tecnico-${h.numeroOrden(ordenId)}.pdf` : null;
}

// Borra en OneDrive la carpeta de una orden (al eliminar la orden). Si no existe, no pasa nada.
async function borrarCarpetaOrden(ordenId) {
  if (!(await activa())) return;
  const carpeta = await carpetaOrden(ordenId);
  if (!carpeta) return;
  const p = carpeta.split('/').map(encodeURIComponent).join('/');
  try {
    await graph('DELETE', `/me/drive/special/approot:/${p}`);
  } catch (e) {
    if (!/404|not ?found|itemNotFound|no se encontr/i.test(e.message)) console.error('nube.borrarCarpetaOrden:', e.message);
  }
}

async function desconectar() {
  for (const k of ['onedrive_refresh_token', 'onedrive_cuenta']) await config.guardarAjuste(k, '');
  await config.guardarAjuste('nube_activa', 'false');
  cache = { token: null, vence: 0 };
}

async function activa() {
  return configurado() && (await config.ajuste('nube_activa', 'false')) === 'true';
}

// Agrega un archivo a la cola (si ya estaba, se vuelve a subir)
async function encolar(tipo, refId) {
  try {
    if (!(await activa())) return;
    await db.query(
      `INSERT INTO nube_cola (tipo, ref_id) VALUES ($1,$2)
       ON CONFLICT (tipo, ref_id) DO UPDATE SET estado = 'pendiente', intentos = 0, error = NULL, actualizado_en = now()`,
      [tipo, refId]);
  } catch (e) { console.error('nube.encolar:', e.message); }
}

// Vuelve a copiar todo (los archivos con el mismo nombre se reemplazan en OneDrive)
async function encolarTodo() {
  const reencolar = `ON CONFLICT (tipo, ref_id) DO UPDATE SET estado = 'pendiente', intentos = 0, error = NULL, actualizado_en = now()`;
  await db.query(`INSERT INTO nube_cola (tipo, ref_id) SELECT 'foto', id FROM orden_fotos ${reencolar}`);
  await db.query(`INSERT INTO nube_cola (tipo, ref_id) SELECT 'foto_marcada', id FROM orden_fotos WHERE jsonb_array_length(anotaciones) > 0 ${reencolar}`);
  await db.query(`INSERT INTO nube_cola (tipo, ref_id) SELECT 'motor_foto', id FROM motores WHERE foto IS NOT NULL ${reencolar}`);
  await db.query(`INSERT INTO nube_cola (tipo, ref_id) SELECT DISTINCT ON (orden_id) 'informe', id FROM informes ORDER BY orden_id, id DESC ${reencolar}`);
}

/* ---------- Armado de archivos ---------- */

const limpiar = (s) => String(s || '').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

async function carpetaOrden(ordenId) {
  const o = await db.one(`SELECT o.id, o.fecha_ingreso, c.nombre FROM ordenes o JOIN clientes c ON c.id = o.cliente_id WHERE o.id = $1`, [ordenId]);
  if (!o) return null;
  // Fecha de ingreso en hora de Lima, en formato AAAA-MM-DD para que las carpetas se ordenen por fecha
  const fecha = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.ZONA_HORARIA || 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(o.fecha_ingreso));
  return `Ordenes/${fecha.slice(0, 4)}/${fecha} ${h.numeroOrden(o.id)} - ${limpiar(o.nombre)}`;
}

// Dígitos de 7 segmentos (sin depender de fuentes instaladas en el servidor)
const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
function digitoSVG(d, x, y, t) {
  const w = t * 0.55;
  const hh = t;
  const L = {
    a: [0, 0, w, 0], b: [w, 0, w, hh / 2], c: [w, hh / 2, w, hh], d: [0, hh, w, hh],
    e: [0, hh / 2, 0, hh], f: [0, 0, 0, hh / 2], g: [0, hh / 2, w, hh / 2],
  };
  return (SEG[d] || '').split('').map((s) => {
    const [x1, y1, x2, y2] = L[s];
    return `M${x + x1} ${y + y1} L${x + x2} ${y + y2}`;
  }).join(' ');
}

async function fotoMarcada(f) {
  const sharp = require('sharp');
  const W = f.ancho;
  const H = f.alto;
  const sw = Math.max(W, H) * 0.006;
  const t = Math.max(W, H) * 0.035;
  let elipses = '';
  let numeros = '';
  (f.anotaciones || []).forEach((m, i) => {
    elipses += `<rect x="${m.cx - m.rx}" y="${m.cy - m.ry}" width="${m.rx * 2}" height="${m.ry * 2}" fill="none" stroke="#FF1F1F" stroke-width="${sw}"/>`;
    const txt = String(i + 1);
    const x0 = Math.min(m.cx + m.rx, W - t * 0.6) - (txt.length * t * 0.75) / 2;
    const y0 = Math.max(m.cy - m.ry, t * 0.6) - t / 2;
    const d = txt.split('').map((c, k) => digitoSVG(c, x0 + k * t * 0.75, y0, t)).join(' ');
    numeros += `<path d="${d}" fill="none" stroke="#fff" stroke-width="${sw * 2.6}" stroke-linecap="round"/>` +
               `<path d="${d}" fill="none" stroke="#FF1F1F" stroke-width="${sw * 1.3}" stroke-linecap="round"/>`;
  });
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${elipses}${numeros}</svg>`);
  return sharp(f.datos).resize(W, H, { fit: 'fill' }).composite([{ input: svg, top: 0, left: 0 }]).jpeg({ quality: 85 }).toBuffer();
}

async function armar(item) {
  if (item.tipo === 'foto' || item.tipo === 'foto_marcada') {
    const f = await db.one('SELECT id, orden_id, datos, mime, ancho, alto, etapa, descripcion, anotaciones, archivada_en FROM orden_fotos WHERE id = $1', [item.ref_id]);
    if (!f) return null;
    // Foto archivada: en Railway solo queda la versión reducida; el original de OneDrive no se toca
    if (item.tipo === 'foto' && f.archivada_en) return { omitir: true };
    const carpeta = await carpetaOrden(f.orden_id);
    const base = `${carpeta}/Fotos/foto-${String(f.id).padStart(5, '0')}-${f.etapa}`;
    // Texto de la foto: descripción general + comentario de cada marca
    const lineas = [];
    if (f.descripcion) lineas.push(f.descripcion, '');
    (f.anotaciones || []).forEach((m, i) => lineas.push(`${i + 1}. ${m.texto || ''}`));
    const extra = lineas.length
      ? { ruta: `${base}-comentarios.txt`, datos: Buffer.from(lineas.join('\r\n'), 'utf8'), tipo: 'text/plain; charset=utf-8' }
      : null;
    if (item.tipo === 'foto') return { ruta: `${base}.jpg`, datos: f.datos, tipo: f.mime, extra };
    if (!(f.anotaciones || []).length) return null;
    return { ruta: `${base}-marcada.jpg`, datos: await fotoMarcada(f), tipo: 'image/jpeg', extra };
  }
  if (item.tipo === 'informe') {
    const i = await db.one('SELECT id, orden_id, pdf, archivado_en FROM informes WHERE id = $1', [item.ref_id]);
    if (i && !i.pdf) return { omitir: true }; // el PDF ya se sube directo a OneDrive al generarlo
    if (!i || !i.pdf) return null;
    return { ruta: `${await carpetaOrden(i.orden_id)}/Informe-tecnico-${h.numeroOrden(i.orden_id)}.pdf`, datos: i.pdf, tipo: 'application/pdf' };
  }
  if (item.tipo === 'motor_foto') {
    const m = await db.one(`SELECT mt.id, mt.serial, mt.foto, mt.foto_mime, ma.nombre AS marca, mo.nombre AS modelo
                            FROM motores mt JOIN motor_marcas ma ON ma.id = mt.marca_id LEFT JOIN motor_modelos mo ON mo.id = mt.modelo_id
                            WHERE mt.id = $1`, [item.ref_id]);
    if (!m || !m.foto) return null;
    return { ruta: `Motores/${limpiar(`${m.marca} ${m.modelo || ''} - ${m.serial}`)}.jpg`, datos: m.foto, tipo: m.foto_mime };
  }
  return null;
}

/* ---------- Trabajador en segundo plano ---------- */

let ocupado = false;
async function procesar() {
  if (ocupado || !(await activa())) return;
  ocupado = true;
  try {
    const lote = await db.many(`SELECT * FROM nube_cola
      WHERE estado = 'pendiente' OR (estado = 'error' AND intentos < 6 AND actualizado_en < now() - (intentos * interval '2 minutes'))
      ORDER BY actualizado_en LIMIT 8`);
    for (const item of lote) {
      try {
        const a = await armar(item);
        if (!a) {
          await db.query(`UPDATE nube_cola SET estado = 'ok', error = 'Ya no existe', actualizado_en = now() WHERE id = $1`, [item.id]);
          continue;
        }
        if (a.omitir) {
          await db.query(`UPDATE nube_cola SET estado = 'ok', actualizado_en = now() WHERE id = $1`, [item.id]);
          continue;
        }
        await subir(a.ruta, a.datos, a.tipo);
        if (a.extra) await subir(a.extra.ruta, a.extra.datos, a.extra.tipo);
        await db.query(`UPDATE nube_cola SET estado = 'ok', error = NULL, ruta = $2, actualizado_en = now() WHERE id = $1`, [item.id, a.ruta]);
      } catch (e) {
        await db.query(`UPDATE nube_cola SET estado = 'error', intentos = intentos + 1, error = $2, actualizado_en = now() WHERE id = $1`,
          [item.id, e.message.slice(0, 300)]);
        await config.guardarAjuste('nube_error', `${new Date().toISOString()} · ${e.message.slice(0, 200)}`);
        if (/no está conectado|invalid_grant|AADSTS/i.test(e.message)) break;
      }
    }
  } catch (e) {
    console.error('nube.procesar:', e.message);
  } finally {
    ocupado = false;
  }
}

function iniciar() {
  setInterval(() => { procesar().catch(() => {}); }, 20000).unref();
}

async function estado() {
  const c = await db.one(`SELECT count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes,
                                 count(*) FILTER (WHERE estado = 'error')::int AS errores,
                                 count(*) FILTER (WHERE estado = 'ok')::int AS copiados FROM nube_cola`);
  return {
    configurado: configurado(),
    activa: await activa(),
    cuenta: await config.ajuste('onedrive_cuenta', ''),
    ultimoError: await config.ajuste('nube_error', ''),
    ...c,
  };
}

const nuevoState = () => crypto.randomBytes(16).toString('hex');

module.exports = { subir, descargar, rutaInforme, borrarCarpetaOrden, configurado, urlConectar, urlRetorno, completarConexion, desconectar, encolar, encolarTodo, procesar, iniciar, estado, nuevoState, activa };
