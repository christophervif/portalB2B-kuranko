// Página del cliente: confirmaciones, pestañas del proceso y visor de fotos en grande (con marcas y comentarios)
(function () {
  'use strict';

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-confirmar-click]');
    if (b && !window.confirm(b.getAttribute('data-confirmar-click'))) ev.preventDefault();
  });

  /* ---------- Pestañas del proceso ---------- */
  const tabs = Array.from(document.querySelectorAll('[data-tab]'));
  function activarTab(key, foco) {
    tabs.forEach((t) => {
      const act = t.dataset.tab === key;
      t.classList.toggle('activo', act);
      t.setAttribute('aria-selected', act);
      t.tabIndex = act ? 0 : -1;
      const panel = document.getElementById('panel-' + t.dataset.tab);
      if (panel) panel.hidden = !act;
      if (act && foco) t.focus();
      if (act) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => activarTab(t.dataset.tab));
    t.addEventListener('keydown', (ev) => {
      const d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      ev.preventDefault();
      activarTab(tabs[(i + d + tabs.length) % tabs.length].dataset.tab, true);
    });
  });

  function resaltar(el) {
    el.classList.remove('resaltar'); void el.offsetWidth; el.classList.add('resaltar');
  }

  // Pasos del estado: llevan a la pestaña (o sección) de esa etapa, si tiene contenido
  document.querySelectorAll('[data-ir-seccion]').forEach((a) => {
    const href = a.getAttribute('href');
    const tab = href.startsWith('#tab-') ? document.getElementById(href.slice(1)) : null;
    const destino = tab ? document.getElementById('proceso') : document.querySelector(href);
    if (!destino) { a.replaceWith(document.createTextNode(a.textContent)); return; }
    a.classList.add('paso-link');
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (tab) activarTab(tab.dataset.tab);
      destino.scrollIntoView({ behavior: 'smooth', block: 'start' });
      resaltar(destino);
    });
  });

  /* ---------- Visor de fotos ---------- */
  const visor = document.getElementById('visor');
  if (!visor) return;
  const NS = 'http://www.w3.org/2000/svg';
  const todas = Array.from(document.querySelectorAll('[data-foto-grande]'));
  const escena = visor.querySelector('.visor-escena');
  const marco = visor.querySelector('.visor-foto');
  const zoom = visor.querySelector('.visor-zoom');
  const img = marco.querySelector('img');
  const svg = marco.querySelector('svg');
  const tira = visor.querySelector('.visor-tira');
  const lista = visor.querySelector('.visor-marcas');
  let grupo = [];
  let actual = 0;
  let ultimoFoco = null;
  let acercado = false;

  // Ajusta el tamaño de la foto al espacio disponible, sin deformarla
  function ajustar() {
    if (visor.hidden || !grupo.length) return;
    const d = grupo[actual].dataset;
    const W = Number(d.ancho) || 4;
    const H = Number(d.alto) || 3;
    const r = escena.getBoundingClientRect();
    const k = Math.min(r.width / W, r.height / H);
    marco.style.width = Math.floor(W * k) + 'px';
    marco.style.height = Math.floor(H * k) + 'px';
  }

  function quitarZoom() {
    acercado = false;
    marco.classList.remove('acercado');
    zoom.style.transform = '';
  }
  function moverZoom(x, y) {
    const r = marco.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (x - r.left) / r.width));
    const py = Math.min(1, Math.max(0, (y - r.top) / r.height));
    zoom.style.transformOrigin = `${px * 100}% ${py * 100}%`;
  }

  function resaltarMarca(k, on) {
    const e = svg.querySelector(`[data-k="${k}"]`);
    if (e) e.classList.toggle('marca-activa', on);
  }

  function mostrar(i) {
    if (!grupo.length) return;
    quitarZoom();
    actual = (i + grupo.length) % grupo.length;
    const d = grupo[actual].dataset;
    const W = Number(d.ancho);
    const H = Number(d.alto);
    let marcas = [];
    try { marcas = JSON.parse(d.marcas || '[]'); } catch { marcas = []; }

    img.src = d.src;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = '';
    const t = Math.max(W, H) * 0.04;
    marcas.forEach((m, k) => {
      const e = document.createElementNS(NS, 'rect');
      e.setAttribute('x', m.cx - m.rx); e.setAttribute('y', m.cy - m.ry); e.setAttribute('width', m.rx * 2); e.setAttribute('height', m.ry * 2);
      e.setAttribute('class', 'marca-elipse');
      e.dataset.k = k;
      svg.appendChild(e);
      const n = document.createElementNS(NS, 'text');
      n.setAttribute('x', Math.min(m.cx + m.rx, W - t * 0.6)); n.setAttribute('y', Math.max(m.cy - m.ry, t * 0.6));
      n.setAttribute('font-size', t); n.setAttribute('class', 'marca-num');
      n.textContent = k + 1;
      svg.appendChild(n);
    });

    visor.querySelector('.visor-etapa').textContent = d.etapa || '';
    visor.querySelector('.visor-pos').textContent = grupo.length > 1 ? `Foto ${actual + 1} de ${grupo.length}` : '';
    const desc = visor.querySelector('.visor-desc');
    desc.textContent = d.desc || '';
    desc.hidden = !d.desc;
    lista.innerHTML = '';
    marcas.forEach((m, k) => {
      if (!m.texto) return;
      const li = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'marca-n marca-n-sm';
      num.textContent = k + 1;
      const tx = document.createElement('span');
      tx.textContent = m.texto;
      li.append(num, tx);
      li.addEventListener('mouseenter', () => resaltarMarca(k, true));
      li.addEventListener('mouseleave', () => resaltarMarca(k, false));
      lista.appendChild(li);
    });
    visor.querySelector('.visor-info').classList.toggle('sin-texto', !d.desc && !lista.children.length);
    visor.querySelectorAll('.visor-nav').forEach((b) => { b.hidden = grupo.length < 2; });
    tira.querySelectorAll('button').forEach((b, k) => {
      b.classList.toggle('activo', k === actual);
      if (k === actual) b.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
    ajustar();
  }

  function armarTira() {
    tira.innerHTML = '';
    tira.hidden = grupo.length < 2;
    grupo.forEach((b, k) => {
      const t = document.createElement('button');
      t.type = 'button';
      t.setAttribute('aria-label', `Ver foto ${k + 1}`);
      const im = document.createElement('img');
      im.src = b.dataset.src; im.alt = ''; im.loading = 'lazy';
      t.appendChild(im);
      t.addEventListener('click', () => mostrar(k));
      tira.appendChild(t);
    });
  }

  function abrir(boton) {
    ultimoFoco = document.activeElement;
    // Se navega entre las fotos de la misma etapa
    grupo = todas.filter((b) => b.dataset.grupo === boton.dataset.grupo);
    armarTira();
    visor.hidden = false;
    document.body.classList.add('sin-scroll');
    mostrar(grupo.indexOf(boton));
    visor.querySelector('.visor-cerrar').focus();
  }
  function cerrar() {
    visor.hidden = true;
    quitarZoom();
    document.body.classList.remove('sin-scroll');
    img.removeAttribute('src');
    if (ultimoFoco) ultimoFoco.focus();
  }

  todas.forEach((b) => b.addEventListener('click', () => abrir(b)));
  visor.querySelector('[data-visor-cerrar]').addEventListener('click', cerrar);
  visor.querySelector('[data-visor-ant]').addEventListener('click', () => mostrar(actual - 1));
  visor.querySelector('[data-visor-sig]').addEventListener('click', () => mostrar(actual + 1));
  escena.addEventListener('click', (ev) => { if (ev.target === escena) cerrar(); });
  window.addEventListener('resize', ajustar);
  document.addEventListener('keydown', (ev) => {
    if (visor.hidden) return;
    if (ev.key === 'Escape') cerrar();
    if (ev.key === 'ArrowLeft') mostrar(actual - 1);
    if (ev.key === 'ArrowRight') mostrar(actual + 1);
  });

  // Tocar la foto: acerca en ese punto; al mover el mouse o el dedo se recorre. Tocar de nuevo: aleja.
  marco.addEventListener('click', (ev) => {
    if (movido) { movido = false; return; }
    acercado = !acercado;
    marco.classList.toggle('acercado', acercado);
    moverZoom(ev.clientX, ev.clientY);
    zoom.style.transform = acercado ? 'scale(2.5)' : '';
  });
  marco.addEventListener('mousemove', (ev) => { if (acercado) moverZoom(ev.clientX, ev.clientY); });

  // Deslizar con el dedo: cambia de foto (o recorre la foto si está acercada)
  let x0 = null;
  let movido = false;
  escena.addEventListener('touchstart', (ev) => { x0 = ev.touches[0].clientX; movido = false; }, { passive: true });
  escena.addEventListener('touchmove', (ev) => {
    if (!acercado) return;
    movido = true;
    moverZoom(ev.touches[0].clientX, ev.touches[0].clientY);
    ev.preventDefault();
  }, { passive: false });
  escena.addEventListener('touchend', (ev) => {
    if (x0 === null) return;
    const dx = ev.changedTouches[0].clientX - x0;
    x0 = null;
    if (acercado || grupo.length < 2) return;
    if (Math.abs(dx) > 50) { movido = true; mostrar(actual + (dx < 0 ? 1 : -1)); setTimeout(() => { movido = false; }, 350); }
  });
})();
