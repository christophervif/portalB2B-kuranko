(function () {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const moneda = document.documentElement.dataset.moneda || 'PEN';
  const fmt = new Intl.NumberFormat(document.documentElement.dataset.locale || 'es-PE',
    { style: 'currency', currency: moneda, maximumFractionDigits: moneda === 'COP' ? 0 : 2 });
  const dinero = (n) => (n === null || n === undefined ? '' : fmt.format(n));

  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  async function getJSON(url) {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Error ' + r.status);
    return data;
  }

  // Cliente de Kuranko elegido en un buscador: se copia a este sistema y se usa el cliente local
  async function clienteLocal(c) {
    if (c.id) return c;
    const r = await fetch(`/api/clientes/kuranko/${encodeURIComponent(c.kuranko_id)}`, { method: 'POST', headers: { Accept: 'application/json' } });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'No se pudo traer el cliente de Kuranko');
    return data.cliente;
  }
  // Etiquetas de un cliente en los resultados: de Kuranko y si tiene código de Kommo
  let kurankoActivo = false;
  const etiquetaKuranko = (c) => {
    if (!kurankoActivo) return '';
    let t = c.origen === 'kuranko' ? ' <span class="pill pill-kuranko">Kuranko</span>' : '';
    if (c.kommo_id) t += ` <span class="pill pill-kommo" title="Código de Kommo: ${esc(c.kommo_id)}">Kommo ✓</span>`;
    else if (c.origen === 'kuranko' || c.kuranko_id) t += ' <span class="pill pill-ambar">Sin Kommo</span>';
    else t += ' <span class="pill pill-gris">No está en Kuranko</span>';
    return t;
  };
  const avisoKuranko = (data) => (data.errorKuranko ? `<div class="res-vacio txt-rojo small">${esc(data.errorKuranko)}</div>` : '');

  /* ---------- Cuadros de texto que crecen al escribir ---------- */
  function autoAlto(t) { t.style.height = 'auto'; t.style.height = (t.scrollHeight + 2) + 'px'; }
  document.addEventListener('input', (ev) => { if (ev.target.matches && ev.target.matches('textarea.auto-alto')) autoAlto(ev.target); });

  /* ---------- Copiar al portapapeles ---------- */
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-copiar]');
    if (!b) return;
    const texto = b.getAttribute('data-copiar');
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = texto; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    const orig = b.textContent;
    b.textContent = '¡Copiado!';
    setTimeout(() => { b.textContent = orig; }, 1500);
  });

  /* ---------- Confirmaciones ---------- */
  document.addEventListener('submit', (ev) => {
    const f = ev.target.closest('form[data-confirmar]');
    if (f && !window.confirm(f.getAttribute('data-confirmar'))) ev.preventDefault();
  });

  /* ---------- Servicio desde catálogo ---------- */
  const cat = $('#catalogo_id');
  if (cat) {
    cat.addEventListener('change', () => {
      const op = cat.selectedOptions[0];
      const desc = $('#serv-desc');
      const precio = $('#serv-precio');
      if (op && op.value) {
        desc.value = op.dataset.nombre;
        precio.value = op.dataset.precio;
      } else {
        desc.value = '';
        precio.value = '';
        desc.focus();
      }
    });
  }

  /* ---------- Buscador de stock (órdenes y catálogo) ---------- */
  $$('.stock-buscar').forEach((caja) => {
    const accion = caja.dataset.accion;
    const input = $('.buscar-stock', caja);
    const res = $('.resultados-stock', caja);

    const pintar = (productos, q) => {
      if (!productos.length) {
        res.innerHTML = `<div class="res-vacio">No hay productos que coincidan con “${esc(q)}”. Puedes agregarlo como manual abajo.</div>`;
        return;
      }
      res.innerHTML = productos.map((p) => {
        const sinStock = p.stock !== null && p.stock <= 0;
        return `
        <form method="post" action="${esc(accion)}" class="res-item res-stock">
          <input type="hidden" name="origen" value="stock">
          <input type="hidden" name="sku" value="${esc(p.sku)}">
          <input type="hidden" name="nombre" value="${esc(p.nombre)}">
          <div class="res-info">
            <div class="res-nombre">${esc(p.nombre)}</div>
            <div class="res-meta">
              <span class="mono">${esc(p.sku)}</span>
              ${p.stock === null ? '' : `<span class="pill ${sinStock ? 'pill-rojo' : 'pill-verde'}">${sinStock ? 'Sin stock' : 'Stock: ' + esc(p.stock)}</span>`}
              ${p.precio === null ? '' : `<span>${esc(dinero(p.precio))}</span>`}
            </div>
            ${p.ubicaciones ? `<div class="res-ubic muted small">${esc(p.ubicaciones)}</div>` : ''}
          </div>
          <div class="res-accion">
            <input type="number" name="cantidad" value="1" min="0.01" step="any" aria-label="Cantidad">
            <input type="number" name="precio_unit" value="${p.precio === null ? '' : esc(p.precio)}" min="0" step="any" aria-label="Precio" placeholder="Precio">
            <button class="btn btn-sm btn-accent" type="submit">Agregar</button>
          </div>
        </form>`;
      }).join('');
    };

    const buscar = debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) { res.innerHTML = ''; return; }
      res.innerHTML = '<div class="res-vacio">Buscando…</div>';
      try {
        const { productos } = await getJSON('/api/stock?q=' + encodeURIComponent(q));
        if (input.value.trim() === q) pintar(productos, q);
      } catch (e) {
        res.innerHTML = `<div class="res-vacio txt-rojo">${esc(e.message)}</div>`;
      }
    }, 250);
    input.addEventListener('input', buscar);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  });

  /* ---------- Subir fotos (se comprimen en el teléfono antes de enviarlas) ---------- */
  const MAX_LADO = 3200; // fotos en alta resolución (en el informe se ven nítidas con zoom)

  async function cargarImagen(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* sigue abajo */ }
    }
    return new Promise((ok, mal) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => mal(new Error('No se pudo leer la imagen'));
      img.src = URL.createObjectURL(file);
    });
  }

  async function comprimir(file) {
    const img = await cargarImagen(file);
    const w0 = img.width || img.naturalWidth;
    const h0 = img.height || img.naturalHeight;
    const k = Math.min(1, MAX_LADO / Math.max(w0, h0));
    const w = Math.round(w0 * k);
    const h = Math.round(h0 * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) throw new Error('No se pudo procesar la imagen');
    return { blob, w, h };
  }

  $$('.subir-fotos').forEach((box) => {
    const orden = box.dataset.orden;
    const input = $('.input-fotos', box);
    const etapa = $('.etapa-foto', box);
    const info = $('.estado-subida', box);
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []);
      if (!files.length) return;
      input.disabled = true;
      const ids = [];
      try {
        for (let i = 0; i < files.length; i++) {
          info.textContent = `Subiendo foto ${i + 1} de ${files.length}…`;
          const { blob, w, h } = await comprimir(files[i]);
          const r = await fetch(`/ordenes/${orden}/fotos?ancho=${w}&alto=${h}&etapa=${encodeURIComponent(etapa.value)}&tomada=${files[i].lastModified || ''}`, {
            method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || 'Error ' + r.status);
          ids.push(data.id);
        }
        // Con una sola foto se abre directo para marcarla
        if (ids.length === 1) window.location.href = `/ordenes/${orden}/fotos/${ids[0]}`;
        else { window.location.hash = 'fotos'; window.location.reload(); }
      } catch (e) {
        info.textContent = e.message + (ids.length ? ` (se subieron ${ids.length})` : '');
        info.classList.add('txt-rojo');
        input.disabled = false;
        if (ids.length) setTimeout(() => window.location.reload(), 1500);
      }
    });

    // Notas de voz de WhatsApp: se suben tal cual (se mide la duración en el navegador)
    const inputAudio = $('.input-audios', box);
    const duracionDe = (file) => new Promise((ok) => {
      const a = document.createElement('audio');
      const url = URL.createObjectURL(file);
      const listo = (v) => { URL.revokeObjectURL(url); ok(v); };
      a.preload = 'metadata';
      a.onloadedmetadata = () => listo(Number.isFinite(a.duration) ? Math.round(a.duration) : 0);
      a.onerror = () => listo(0);
      setTimeout(() => listo(0), 4000);
      a.src = url;
    });
    if (inputAudio) inputAudio.addEventListener('change', async () => {
      const files = Array.from(inputAudio.files || []);
      if (!files.length) return;
      inputAudio.disabled = true;
      try {
        for (let i = 0; i < files.length; i++) {
          info.textContent = `Subiendo audio ${i + 1} de ${files.length}…`;
          const f = files[i];
          if (f.size > 16 * 1024 * 1024) throw new Error('El audio pesa más de 16 MB');
          const r = await fetch(`/ordenes/${orden}/audios`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'X-Nombre': encodeURIComponent(f.name), 'X-Duracion': String(await duracionDe(f)) },
            body: f,
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || 'Error ' + r.status);
        }
        window.location.hash = 'fotos';
        window.location.reload();
      } catch (e) {
        info.textContent = e.message;
        info.classList.add('txt-rojo');
        inputAudio.disabled = false;
      }
    });
  });

  /* ---------- Confirmación en botones ---------- */
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-confirmar-click]');
    if (b && !window.confirm(b.getAttribute('data-confirmar-click'))) ev.preventDefault();
  });

  /* ---------- Marca → modelo de motor (con opción de agregar nuevos) ---------- */
  const NUEVO = '__nuevo';
  $$('.motor-select').forEach((box) => {
    let marcas = [];
    try { marcas = JSON.parse(box.dataset.marcas || '[]'); } catch { marcas = []; }
    const esAdmin = box.dataset.admin === '1';
    const selMarca = $('.sel-marca', box);
    const selModelo = $('.sel-modelo', box);
    const sug = $('.motor-sugerencia', box);
    const panel = $('.motor-nuevo-dato', box);
    const inNombre = panel && $('.motor-nuevo-nombre', panel);
    const errNuevo = panel && $('.motor-nuevo-error', panel);
    let creando = null; // 'marca' | 'modelo'
    let previo = { marca: selMarca.value, modelo: '' };

    // Opción "+ Agregar marca nueva…" al final de la lista de marcas
    if (panel && !selMarca.querySelector(`option[value="${NUEVO}"]`)) {
      selMarca.insertAdjacentHTML('beforeend', `<option value="${NUEVO}">+ Agregar marca nueva…</option>`);
    }
    const pintarModelos = (actual) => {
      const m = marcas.find((x) => String(x.id) === selMarca.value);
      selModelo.innerHTML = m
        ? '<option value="">Elige el modelo…</option>' + m.modelos.map((x) => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('')
          + (panel ? `<option value="${NUEVO}">+ Agregar modelo / generación…</option>` : '')
        : '<option value="">Elige primero la marca</option>';
      if (actual) selModelo.value = String(actual);
      previo.modelo = selModelo.value;
      mostrarSug();
    };
    const mostrarSug = () => {
      if (!sug) return;
      const m = marcas.find((x) => String(x.id) === selMarca.value);
      const mo = m && m.modelos.find((x) => String(x.id) === selModelo.value);
      if (!mo) { sug.innerHTML = ''; return; }
      const sinPaquetes = !mo.preventivo && !mo.overhaul;
      sug.innerHTML = `Preventivo: <b>${esc(mo.preventivo || '—')}</b> · Overhaul: <b>${esc(mo.overhaul || 'a cotizar')}</b>${mo.nota ? '<br>' + esc(mo.nota) : ''}`
        + (sinPaquetes ? `<br>Este modelo aún no tiene mantenimiento asignado${esAdmin ? ' · <a href="/config/motores#marca-' + m.id + '" target="_blank">asignarlo en Marcas y modelos</a>' : ' (pídeselo al administrador)'}.` : '');
    };
    const abrir = (tipo) => {
      creando = tipo;
      const m = marcas.find((x) => String(x.id) === selMarca.value);
      $('.motor-nuevo-titulo', panel).textContent = tipo === 'marca'
        ? 'Nombre de la nueva marca'
        : `Nuevo modelo o generación de ${m ? m.nombre : 'la marca'}`;
      inNombre.placeholder = tipo === 'marca' ? 'Ej. Polini' : 'Ej. Performance Line CX Gen4';
      inNombre.value = '';
      errNuevo.textContent = '';
      panel.hidden = false;
      inNombre.focus();
    };
    const cerrar = (revertir) => {
      panel.hidden = true;
      if (revertir) {
        if (creando === 'marca') { selMarca.value = previo.marca; pintarModelos(); }
        else selModelo.value = previo.modelo;
        mostrarSug();
      }
      creando = null;
    };
    const guardar = async () => {
      const nombre = inNombre.value.trim();
      if (!nombre) { errNuevo.textContent = 'Escribe el nombre.'; inNombre.focus(); return; }
      const btn = $('.motor-nuevo-ok', panel);
      btn.disabled = true;
      errNuevo.textContent = '';
      try {
        const cuerpo = new URLSearchParams({ nombre });
        if (creando === 'modelo') cuerpo.set('marca_id', selMarca.value);
        const r = await fetch(creando === 'marca' ? '/api/motores/marcas' : '/api/motores/modelos', {
          method: 'POST', headers: { Accept: 'application/json' }, body: cuerpo,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || 'No se pudo guardar.');
        if (creando === 'marca') {
          let m = marcas.find((x) => x.id === data.marca.id);
          if (!m) {
            m = data.marca;
            marcas.push(m);
            selMarca.querySelector(`option[value="${NUEVO}"]`).insertAdjacentHTML('beforebegin', `<option value="${m.id}">${esc(m.nombre)}</option>`);
          }
          selMarca.value = String(m.id);
          previo.marca = selMarca.value;
          cerrar(false);
          pintarModelos();
          selModelo.focus();
        } else {
          const m = marcas.find((x) => String(x.id) === selMarca.value);
          if (!m.modelos.find((x) => x.id === data.modelo.id)) m.modelos.push(data.modelo);
          cerrar(false);
          pintarModelos(data.modelo.id);
        }
      } catch (e) {
        errNuevo.textContent = e.message;
      } finally {
        btn.disabled = false;
      }
    };
    box.ponerMarcaModelo = (marcaId, modeloId) => { selMarca.value = String(marcaId || ''); previo.marca = selMarca.value; pintarModelos(modeloId); };
    selMarca.addEventListener('change', () => {
      if (selMarca.value === NUEVO) { abrir('marca'); return; }
      if (creando) cerrar(false);
      previo.marca = selMarca.value;
      pintarModelos();
    });
    selModelo.addEventListener('change', () => {
      if (selModelo.value === NUEVO) { abrir('modelo'); return; }
      if (creando) cerrar(false);
      previo.modelo = selModelo.value;
      mostrarSug();
    });
    if (panel) {
      $('.motor-nuevo-ok', panel).addEventListener('click', guardar);
      $('.motor-nuevo-cancelar', panel).addEventListener('click', () => cerrar(true));
      inNombre.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); guardar(); }
        if (ev.key === 'Escape') { ev.preventDefault(); cerrar(true); }
      });
      // Si se envía el formulario con "+ Agregar…" elegido, no mandar ese valor
      const form = box.closest('form');
      if (form) form.addEventListener('submit', () => {
        if (selMarca.value === NUEVO) selMarca.value = previo.marca;
        if (selModelo.value === NUEVO) selModelo.value = previo.modelo;
      });
    }
    pintarModelos(selModelo.dataset.actual);
  });

  /* ---------- Foto de identificación del motor ---------- */
  $$('.subir-foto-motor').forEach((box) => {
    const input = $('.input-foto-motor', box);
    const info = $('.estado-subida', box);
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      info.textContent = 'Subiendo foto…';
      try {
        const { blob, w, h } = await comprimir(f);
        const r = await fetch(`${box.dataset.url}?ancho=${w}&alto=${h}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || 'Error ' + r.status);
        window.location.reload();
      } catch (e) {
        info.textContent = e.message;
        info.classList.add('txt-rojo');
      }
    });
  });

  /* ---------- Elegir cliente (cambio de propietario) ---------- */
  $$('.elegir-cliente').forEach((form) => {
    const input = $('.cliente-buscar', form);
    const res = $('.cliente-resultados', form);
    const hidden = $('.cliente-id', form);
    const elegido = $('.cliente-elegido', form);
    let lista = [];
    input.addEventListener('input', debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) { res.innerHTML = ''; return; }
      const data = await getJSON('/api/clientes?q=' + encodeURIComponent(q));
      kurankoActivo = !!data.kuranko;
      const { clientes } = data;
      lista = clientes;
      res.innerHTML = (clientes.length
        ? clientes.map((c, i) => `<button type="button" class="res-item" data-i="${i}"><span><b>${esc(c.nombre)}</b>${etiquetaKuranko(c)}<br><span class="muted small">${esc(c.telefono || '')}</span></span></button>`).join('')
        : '<div class="res-vacio">No existe. Créalo primero en Clientes.</div>') + avisoKuranko(data);
    }, 250));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    res.addEventListener('click', async (ev) => {
      const b = ev.target.closest('.res-item');
      if (!b) return;
      let c = lista[Number(b.dataset.i)];
      try { c = await clienteLocal(c); } catch (e) { alert(e.message); return; }
      if (form.dataset.excluir && String(c.id) === form.dataset.excluir) { elegido.textContent = 'Es este mismo cliente: elige otro.'; return; }
      hidden.value = c.id;
      elegido.innerHTML = `${esc(form.dataset.texto || 'Nuevo propietario')}: <b>${esc(c.nombre)}</b>`;
      res.innerHTML = '';
      input.value = '';
    });
  });

  /* ---------- Pasos de trabajo (marcar como hecho) ---------- */
  document.addEventListener('submit', async (ev) => {
    const f = ev.target.closest('.form-paso');
    if (!f) return;
    ev.preventDefault();
    const btn = $('.paso-btn', f);
    btn.disabled = true;
    try {
      const r = await fetch(f.action, { method: 'POST', headers: { Accept: 'application/json' } });
      const d = await r.json();
      if (!d.ok) throw new Error();
      btn.classList.toggle('hecho', d.hecho);
      btn.setAttribute('aria-pressed', d.hecho);
      $('.paso-quien', btn).textContent = d.hecho ? `${d.por} · ahora` : '';
      const t = $('#avance-texto');
      if (t) t.textContent = `${d.hechos} de ${d.total} pasos hechos`;
      const barra = $('.avance-barra span');
      if (barra) barra.style.width = Math.round(d.hechos / d.total * 100) + '%';
    } catch {
      f.submit();
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------- Formulario de nueva orden ---------- */
  const form = $('#form-nueva');
  if (form) {
    const clienteId = $('#cliente_id');
    const elegido = $('#cliente-elegido');
    const buscarBox = $('#cliente-buscar');
    const buscarInput = $('#buscar-cliente');
    const resultados = $('#resultados-cliente');
    const nuevoCliente = $('#nuevo-cliente');
    const equipoExistente = $('#equipo-existente');
    const equipoSel = $('#equipo_id');
    const nuevoEquipo = $('#nuevo-equipo');

    const soloMotor = $('#solo_motor');
    const bloqueEquipo = $('#bloque-equipo');
    const tipoActual = () => {
      if (soloMotor && soloMotor.checked) return 'motor';
      if (!equipoExistente.hidden && equipoSel.value) {
        return equipoSel.selectedOptions[0].dataset.tipo || 'bicicleta';
      }
      const r = $('input[name="equipo_tipo"]:checked', form);
      return r ? r.value : 'bicicleta';
    };
    const diagSel = $('#diagnostico_id');
    const diagValor = $('#diag-valor');
    let diagTocado = false;
    diagSel.addEventListener('change', () => { diagTocado = true; mostrarDiag(); });
    const mostrarDiag = () => {
      const op = diagSel.selectedOptions[0];
      if (!op || !op.value) { diagValor.textContent = ''; return; }
      const tarifa = (window.__TARIFAS__ || {})[tipoActual()] || 0;
      const hrs = parseFloat(op.dataset.horas);
      diagValor.textContent = hrs
        ? `${hrs} h × ${dinero(tarifa)} = ${dinero(hrs * tarifa)}`
        : (op.dataset.precio ? `Valor fijo ${dinero(Number(op.dataset.precio))}` : '');
    };
    const actualizarChecklist = () => {
      const t = tipoActual();
      $$('.checklist-tipo', form).forEach((d) => { d.hidden = d.dataset.tipo !== t; });
      // Diagnóstico sugerido: el específico del tipo, si no el general
      Array.from(diagSel.options).forEach((op) => { op.hidden = !!op.dataset.tipo && op.dataset.tipo !== t; });
      if (!diagTocado || (diagSel.selectedOptions[0] && diagSel.selectedOptions[0].hidden)) {
        const especifico = Array.from(diagSel.options).find((op) => op.dataset.tipo === t);
        const general = Array.from(diagSel.options).find((op) => op.value && !op.dataset.tipo);
        diagSel.value = (especifico || general || { value: '' }).value;
      }
      mostrarDiag();
      if (typeof actualizarMotor === 'function') actualizarMotor();
    };
    const actualizarEquipo = () => {
      const usarExistente = !equipoExistente.hidden && equipoSel.value;
      nuevoEquipo.hidden = !!usarExistente;
      equipoSel.disabled = equipoExistente.hidden;
      actualizarChecklist();
    };

    const ponerEquipos = (equipos) => {
      equipoSel.innerHTML = equipos.map((e) => `<option value="${esc(e.id)}" data-tipo="${esc(e.tipo)}">${esc(e.etiqueta)}</option>`).join('')
        + '<option value="">+ Registrar otro equipo</option>';
      equipoExistente.hidden = equipos.length === 0;
      actualizarEquipo();
    };

    const elegirCliente = async (c) => {
      clienteId.value = c.id;
      $('#cliente-elegido-nombre').textContent = c.nombre;
      $('#cliente-elegido-tel').textContent = c.telefono || '';
      elegido.hidden = false;
      buscarBox.hidden = true;
      nuevoCliente.hidden = true;
      $('#cliente_nombre').required = false;
      try {
        const { equipos } = await getJSON(`/api/clientes/${c.id}/equipos`);
        ponerEquipos(equipos);
      } catch { ponerEquipos([]); }
      window.__cargarMotores__(c.id);
    };

    $('#cambiar-cliente').addEventListener('click', () => {
      clienteId.value = '';
      elegido.hidden = true;
      buscarBox.hidden = false;
      ponerEquipos([]);
      ponerMotores([]);
      buscarInput.value = '';
      resultados.innerHTML = '';
      buscarInput.focus();
    });

    $('#nuevo-cliente-btn').addEventListener('click', () => {
      nuevoCliente.hidden = false;
      clienteId.value = '';
      resultados.innerHTML = '';
      const n = $('#cliente_nombre');
      n.required = true;
      if (buscarInput.value && !/^\+?\d[\d\s-]*$/.test(buscarInput.value)) n.value = buscarInput.value;
      n.focus();
      ponerEquipos([]);
      ponerMotores([]);
    });

    let ultimos = [];
    const buscarClientes = debounce(async () => {
      const q = buscarInput.value.trim();
      if (q.length < 2) { resultados.innerHTML = ''; return; }
      try {
        const data = await getJSON('/api/clientes?q=' + encodeURIComponent(q));
      kurankoActivo = !!data.kuranko;
        const { clientes } = data;
        if (buscarInput.value.trim() !== q) return;
        ultimos = clientes;
        resultados.innerHTML = (clientes.length
          ? clientes.map((c, i) => `<button type="button" class="res-item res-cliente" data-i="${i}">
              <span><b>${esc(c.nombre)}</b>${etiquetaKuranko(c)}<br><span class="muted small">${esc([c.telefono, c.documento].filter(Boolean).join(' · '))}</span></span>
              <span class="muted small">${c.origen === 'kuranko' ? '' : `${c.n_equipos} equipo${c.n_equipos === 1 ? '' : 's'}`}</span></button>`).join('')
          : '<div class="res-vacio">No existe. Usa “+ Cliente nuevo”.</div>') + avisoKuranko(data);
      } catch (e) {
        resultados.innerHTML = `<div class="res-vacio txt-rojo">${esc(e.message)}</div>`;
      }
    }, 250);
    buscarInput.addEventListener('input', buscarClientes);
    buscarInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    resultados.addEventListener('click', async (ev) => {
      const b = ev.target.closest('.res-cliente');
      if (!b) return;
      b.disabled = true;
      try {
        elegirCliente(await clienteLocal(ultimos[Number(b.dataset.i)]));
      } catch (e) {
        resultados.insertAdjacentHTML('beforeend', `<div class="res-vacio txt-rojo">${esc(e.message)}</div>`);
        b.disabled = false;
      }
    });

    // Motor (e-bike / motor eléctrico)
    const secMotor = $('#seccion-motor');
    const motorSel = $('#motor_id');
    const motorNuevo = $('#motor-nuevo');
    const serial = $('#motor_serial');
    const encontrado = $('#motor-encontrado');
    const actualizarMotor = () => {
      const tipos = (secMotor.dataset.tipos || '').split(',');
      secMotor.hidden = !tipos.includes(tipoActual());
      const usar = !secMotor.hidden;
      motorSel.disabled = !usar;
      motorNuevo.hidden = !usar || motorSel.value !== 'nuevo';
      $$('input, select', motorNuevo).forEach((x) => { x.disabled = motorNuevo.hidden; });
    };
    const ponerMotores = (motores) => {
      motorSel.innerHTML = motores.map((m) => `<option value="${m.id}">${esc(m.marca)} ${esc(m.modelo || '')} · S/N ${esc(m.serial)}</option>`).join('')
        + '<option value="nuevo">+ Registrar motor</option><option value="ninguno">No registrar motor ahora</option>';
      motorSel.value = motores.length ? String(motores[0].id) : 'nuevo';
      actualizarMotor();
    };
    motorSel.addEventListener('change', actualizarMotor);
    serial.addEventListener('input', debounce(async () => {
      const v = serial.value.trim();
      if (v.length < 4) { encontrado.hidden = true; return; }
      try {
        const { motor } = await getJSON('/api/motores?serial=' + encodeURIComponent(v));
        if (!motor) { encontrado.hidden = true; return; }
        const otro = motor.cliente_id && String(motor.cliente_id) !== clienteId.value;
        encontrado.innerHTML = `Ese número de serie ya está registrado: <b>${esc(motor.marca)} ${esc(motor.modelo || '')}</b>`
          + (motor.cliente_nombre ? ` a nombre de <b>${esc(motor.cliente_nombre)}</b>.` : '.')
          + (otro ? ' Al crear la orden pasará a este cliente y se conserva su historial.' : ' Se usará el mismo motor.');
        encontrado.hidden = false;
        const ms = $('.motor-select', motorNuevo);
        if (ms && ms.ponerMarcaModelo) ms.ponerMarcaModelo(motor.marca_id, motor.modelo_id);
      } catch { encontrado.hidden = true; }
    }, 400));
    window.__cargarMotores__ = async (id) => {
      try { ponerMotores((await getJSON(`/api/clientes/${id}/motores`)).motores); } catch { ponerMotores([]); }
    };

    equipoSel.addEventListener('change', actualizarEquipo);
    soloMotor.addEventListener('change', () => {
      bloqueEquipo.hidden = soloMotor.checked;
      $$('input, select', bloqueEquipo).forEach((x) => { if (x.id !== 'equipo_id' || !equipoExistente.hidden) x.disabled = soloMotor.checked; });
      if (!soloMotor.checked) actualizarEquipo();
      else { actualizarChecklist(); if (motorSel.value === 'ninguno') { motorSel.value = 'nuevo'; } actualizarMotor(); }
    });
    $$('input[name="equipo_tipo"]', form).forEach((r) => r.addEventListener('change', actualizarChecklist));

    form.addEventListener('submit', (ev) => {
      if (!clienteId.value && nuevoCliente.hidden) {
        ev.preventDefault();
        buscarInput.focus();
        resultados.innerHTML = '<div class="res-vacio txt-rojo">Elige un cliente o crea uno nuevo.</div>';
      }
    });

    actualizarEquipo();
    actualizarMotor();
  }

  /* ---------- Vincular motor en una orden ---------- */
  const fm = $('#form-motor-orden');
  if (fm) {
    const sel = $('select[name="motor_id"]', fm);
    const campos = [$('input[name="motor_serial"]', fm).closest('label'), $('.motor-select', fm)];
    const act = () => campos.forEach((c) => { c.hidden = !!(sel && sel.value); });
    if (sel) { sel.addEventListener('change', act); act(); }
  }
})();
