// Editor de marcas sobre una foto: recuadros rojos (solo borde) numerados, cada uno con su comentario.
// Después de cada marca se desactiva el marcado (para no hacer otra por error): se vuelve a activar con «Marcar».
// Las marcas se guardan en coordenadas de la imagen original y se guardan solas al cambiar.
(function () {
  'use strict';
  const ed = document.getElementById('editor');
  if (!ed) return;

  const NS = 'http://www.w3.org/2000/svg';
  const id = ed.dataset.id;
  const W = Number(ed.dataset.ancho);
  const H = Number(ed.dataset.alto);
  const svg = document.getElementById('lienzo');
  const lista = document.getElementById('lista-marcas');
  const sinMarcas = document.getElementById('sin-marcas');
  const estado = document.getElementById('guardado');
  const btnModo = document.getElementById('modo-dibujar');
  const ayuda = document.getElementById('ayuda');
  const tamTexto = Math.max(W, H) * 0.035;
  const panel = document.getElementById('panel-marca');
  const panelTexto = document.getElementById('panel-texto');
  const esMovil = () => window.matchMedia('(max-width: 899px)').matches;
  const minimo = Math.max(W, H) * 0.015; // arrastres más cortos cuentan como toque

  let marcas = [];
  try { marcas = JSON.parse(ed.dataset.marcas || '[]'); } catch { marcas = []; }
  const historial = [];
  let seleccion = -1;
  let dibujando = true;

  /* ---------- Guardado automático ---------- */
  let timer = null;
  let enVuelo = false;
  let pendiente = false;
  function guardar() {
    clearTimeout(timer);
    estado.textContent = 'Sin guardar…';
    estado.className = 'estado-guardado small muted';
    timer = setTimeout(enviar, 700);
  }
  async function enviar() {
    if (enVuelo) { pendiente = true; return; }
    enVuelo = true;
    estado.textContent = 'Guardando…';
    try {
      const r = await fetch('/fotos/' + id, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anotaciones: marcas,
          descripcion: document.getElementById('descripcion').value,
          etapa: document.getElementById('etapa').value,
          visible_cliente: document.getElementById('visible').checked,
        }),
      });
      if (!r.ok) throw new Error('Error ' + r.status);
      estado.textContent = '✓ Guardado';
      estado.className = 'estado-guardado small txt-verde';
    } catch (e) {
      estado.textContent = 'No se pudo guardar. Revisa la conexión.';
      estado.className = 'estado-guardado small txt-rojo';
    } finally {
      enVuelo = false;
      if (pendiente) { pendiente = false; enviar(); }
    }
  }
  // Guardar al salir si quedó algo pendiente
  window.addEventListener('pagehide', () => {
    if (timer && estado.textContent === 'Sin guardar…') {
      navigator.sendBeacon && navigator.sendBeacon('/fotos/' + id, new Blob([JSON.stringify({
        anotaciones: marcas,
        descripcion: document.getElementById('descripcion').value,
        etapa: document.getElementById('etapa').value,
        visible_cliente: document.getElementById('visible').checked,
      })], { type: 'application/json' }));
    }
  });

  function cambio() {
    historial.push(JSON.stringify(marcas));
    if (historial.length > 50) historial.shift();
  }

  /* ---------- Dibujo ---------- */
  function el(tag, attrs) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }

  function pintar() {
    svg.innerHTML = '';
    marcas.forEach((m, i) => {
      const g = el('g', { 'data-i': i, class: i === seleccion ? 'sel' : '' });
      g.appendChild(el('rect', { x: m.cx - m.rx, y: m.cy - m.ry, width: m.rx * 2, height: m.ry * 2, class: 'marca-elipse' }));
      const t = el('text', { x: Math.min(m.cx + m.rx, W - tamTexto * 0.6), y: Math.max(m.cy - m.ry, tamTexto * 0.6), 'font-size': tamTexto, class: 'marca-num' });
      t.textContent = i + 1;
      g.appendChild(t);
      svg.appendChild(g);
    });
  }

  function pintarLista(enfocar) {
    lista.innerHTML = '';
    sinMarcas.hidden = marcas.length > 0;
    marcas.forEach((m, i) => {
      const li = document.createElement('li');
      li.className = 'marca-item' + (i === seleccion ? ' sel' : '');
      li.innerHTML = `<span class="marca-n">${i + 1}</span>
        <textarea rows="2" placeholder="¿Qué se ve aquí?"></textarea>
        <button type="button" class="btn-x" title="Quitar marca" aria-label="Quitar marca ${i + 1}">×</button>`;
      const ta = li.querySelector('textarea');
      ta.value = m.texto || '';
      ta.addEventListener('focus', () => { seleccion = i; pintar(); marcarSel(); });
      ta.dataset.i = i;
      ta.addEventListener('input', () => { m.texto = ta.value; guardar(); });
      li.querySelector('button').addEventListener('click', () => quitar(i));
      lista.appendChild(li);
    });
    if (enfocar !== undefined) editarComentario(enfocar);
  }

  // En el celular se escribe en un panel abajo, sin mover la página; en el computador, en la lista
  function editarComentario(i) {
    if (i < 0 || i >= marcas.length) return;
    if (esMovil()) {
      document.getElementById('panel-titulo').textContent = 'Marca ' + (i + 1);
      panelTexto.value = marcas[i].texto || '';
      panel.dataset.i = i;
      panel.hidden = false;
      panelTexto.focus({ preventScroll: true });
    } else {
      const ta = lista.children[i] && lista.children[i].querySelector('textarea');
      if (ta) ta.focus({ preventScroll: true });
    }
  }
  function cerrarPanel() {
    panel.hidden = true;
    panelTexto.blur();
  }
  panelTexto.addEventListener('input', () => {
    const i = Number(panel.dataset.i);
    if (!marcas[i]) return;
    marcas[i].texto = panelTexto.value;
    const ta = lista.children[i] && lista.children[i].querySelector('textarea');
    if (ta) ta.value = panelTexto.value;
    guardar();
  });
  document.getElementById('panel-listo').addEventListener('click', () => { cerrarPanel(); seleccion = -1; pintar(); marcarSel(); });
  document.getElementById('panel-quitar').addEventListener('click', () => { const i = Number(panel.dataset.i); cerrarPanel(); quitar(i); });

  function marcarSel() {
    Array.from(lista.children).forEach((li, i) => li.classList.toggle('sel', i === seleccion));
  }

  function quitar(i) {
    if (!panel.hidden) cerrarPanel();
    cambio();
    marcas.splice(i, 1);
    seleccion = -1;
    pintar(); pintarLista(); guardar();
  }

  // Coordenadas del puntero → coordenadas de la imagen
  function punto(ev) {
    const r = svg.getBoundingClientRect();
    return {
      x: Math.min(Math.max((ev.clientX - r.left) / r.width * W, 0), W),
      y: Math.min(Math.max((ev.clientY - r.top) / r.height * H, 0), H),
    };
  }

  function marcaEn(p) {
    for (let i = marcas.length - 1; i >= 0; i--) {
      const m = marcas[i];
      const hol = minimo * 1.5; // un poco de margen alrededor del recuadro
      if (Math.abs(p.x - m.cx) <= m.rx + hol && Math.abs(p.y - m.cy) <= m.ry + hol) return i;
    }
    return -1;
  }

  let inicio = null;
  let temporal = null;

  svg.addEventListener('pointerdown', (ev) => {
    if (!dibujando || ev.button > 0) return;
    ev.preventDefault();
    svg.setPointerCapture(ev.pointerId);
    inicio = punto(ev);
    temporal = el('rect', { x: inicio.x, y: inicio.y, width: 0, height: 0, class: 'marca-elipse marca-temp' });
    svg.appendChild(temporal);
  });

  svg.addEventListener('pointermove', (ev) => {
    if (!inicio || !temporal) return;
    const p = punto(ev);
    temporal.setAttribute('x', Math.min(inicio.x, p.x));
    temporal.setAttribute('y', Math.min(inicio.y, p.y));
    temporal.setAttribute('width', Math.abs(p.x - inicio.x));
    temporal.setAttribute('height', Math.abs(p.y - inicio.y));
  });

  let ignorarClick = false;
  function terminar(ev) {
    if (!inicio) return;
    ignorarClick = true; // el «click» que sigue a este gesto ya está atendido
    const p = punto(ev);
    const dx = Math.abs(p.x - inicio.x);
    const dy = Math.abs(p.y - inicio.y);
    if (temporal) temporal.remove();
    temporal = null;
    if (dx < minimo && dy < minimo) {
      // Toque: seleccionar la marca que está debajo
      seleccion = marcaEn(p);
      pintar(); marcarSel();
      if (seleccion >= 0) editarComentario(seleccion);
      else cerrarPanel();
    } else {
      cambio();
      marcas.push({
        cx: Math.round((inicio.x + p.x) / 2),
        cy: Math.round((inicio.y + p.y) / 2),
        rx: Math.max(Math.round(dx / 2), 6),
        ry: Math.max(Math.round(dy / 2), 6),
        texto: '',
      });
      seleccion = marcas.length - 1;
      ponerModo(false); // una marca a la vez: evita marcas por error
      pintar(); pintarLista(seleccion); guardar();
    }
    inicio = null;
  }
  svg.addEventListener('pointerup', terminar);
  // Con el marcado desactivado, un toque sobre una marca la selecciona para escribir su comentario
  svg.addEventListener('click', (ev) => {
    if (ignorarClick) { ignorarClick = false; return; }
    if (dibujando) return;
    const i = marcaEn(punto(ev));
    if (i < 0) return;
    seleccion = i;
    pintar(); marcarSel(); editarComentario(i);
  });
  svg.addEventListener('pointercancel', () => { if (temporal) temporal.remove(); temporal = null; inicio = null; });

  /* ---------- Herramientas ---------- */
  function ponerModo(on) {
    dibujando = on;
    btnModo.classList.toggle('activo', on);
    btnModo.setAttribute('aria-pressed', on);
    svg.classList.toggle('dibujando', on);
    ayuda.textContent = on
      ? 'Arrastra sobre la foto para encerrar en un recuadro rojo.'
      : (marcas.length ? 'Toca «Marcar» para agregar otra marca. Toca una marca para editar su comentario.' : 'Toca «Marcar» para encerrar algo en un recuadro rojo.');
  }
  btnModo.addEventListener('click', () => ponerModo(!dibujando));

  document.getElementById('deshacer').addEventListener('click', () => {
    if (!historial.length) return;
    marcas = JSON.parse(historial.pop());
    seleccion = -1;
    if (!panel.hidden) cerrarPanel();
    pintar(); pintarLista(); guardar();
  });

  document.addEventListener('keydown', (ev) => {
    const enTexto = /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
    if (!enTexto && (ev.key === 'Delete' || ev.key === 'Backspace') && seleccion >= 0) { ev.preventDefault(); quitar(seleccion); }
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z' && !enTexto) { ev.preventDefault(); document.getElementById('deshacer').click(); }
  });

  ['descripcion', 'etapa', 'visible'].forEach((k) => {
    const e = document.getElementById(k);
    e.addEventListener(e.tagName === 'TEXTAREA' ? 'input' : 'change', guardar);
  });

  ponerModo(marcas.length === 0); // si la foto ya tiene marcas, empieza sin marcar
  pintar();
  pintarLista();
})();
