// Pantalla del informe técnico: mejora de textos con Claude y deshacer
(function () {
  'use strict';
  const form = document.getElementById('form-informe');
  if (!form) return;
  const btn = document.getElementById('btn-ia');
  const estado = document.getElementById('ia-estado');
  const deshacer = document.getElementById('btn-deshacer-ia');
  const conIA = document.getElementById('con_ia');
  const ordenId = form.dataset.orden;
  let antes = null;

  const campos = () => Array.from(form.querySelectorAll('textarea'));

  /* ---------- Borrador automático: los textos se guardan mientras escribes (y al mejorar con IA) ---------- */
  const avisoGuardado = document.createElement('div');
  avisoGuardado.className = 'guardado-borrador small muted';
  (form.querySelector('.acciones-informe') || form).prepend(avisoGuardado);
  let tBorrador = null;
  let enviando = false;
  async function guardarBorrador() {
    clearTimeout(tBorrador);
    try {
      // Se envía el formulario completo (mismo formato que al generar el PDF)
      const r = await fetch(`/ordenes/${form.dataset.orden}/informe/borrador`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form)).toString(),
      });
      if (!r.ok) throw new Error();
      const hora = new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
      avisoGuardado.textContent = `Borrador guardado (${hora}). Para que el cliente lo vea, genera el PDF.`;
    } catch {
      avisoGuardado.textContent = 'No se pudo guardar el borrador (revisa tu conexión).';
    }
  }
  const programarBorrador = () => {
    if (enviando) return;
    clearTimeout(tBorrador);
    avisoGuardado.textContent = 'Guardando…';
    tBorrador = setTimeout(guardarBorrador, 1500);
  };
  form.addEventListener('change', programarBorrador);

  /* ---------- Informe de reclamo: mostrar sus campos y agregar/quitar filas ---------- */
  const tipo = document.getElementById('tipo-informe');
  const verTipo = () => form.querySelectorAll('.solo-reclamo').forEach((el) => { el.hidden = !tipo || tipo.value !== 'reclamo'; });
  if (tipo) tipo.addEventListener('change', verTipo);
  form.addEventListener('click', (ev) => {
    const agregar = ev.target.closest('[data-agregar-fila]');
    if (agregar) {
      const cual = agregar.dataset.agregarFila;
      const tpl = document.getElementById('tpl-' + cual);
      const lista = form.querySelector(`[data-lista="${cual}"]`);
      if (tpl && lista) {
        const n = Date.now().toString(36);
        lista.insertAdjacentHTML('beforeend', tpl.innerHTML.replace(/\[(h|c)N\]/g, `[$1${n}]`));
        const nuevo = lista.lastElementChild.querySelector('input, textarea');
        if (nuevo) nuevo.focus();
      }
      return;
    }
    const quitar = ev.target.closest('[data-quitar-fila]');
    if (quitar) {
      const fila = quitar.closest('[data-fila]');
      const lista = fila && fila.parentElement;
      if (fila && lista && lista.children.length > 1) fila.remove();
      else if (fila) fila.querySelectorAll('input, textarea').forEach((x) => { x.value = ''; });
      programarBorrador();
    }
  });

  form.addEventListener('input', programarBorrador);
  form.addEventListener('submit', () => { enviando = true; clearTimeout(tBorrador); });
  if (!btn) return;
  const leer = () => {
    const v = (sel) => (form.querySelector(sel) || {}).value || '';
    const fotos = Array.from(form.querySelectorAll('[data-foto]')).map((el) => {
      const id = Number(el.dataset.foto);
      return {
        id,
        descripcion: v(`[data-foto-desc="${id}"]`),
        marcas: Array.from(el.querySelectorAll('[data-foto-marca]')).map((t) => t.value),
      };
    });
    const esReclamo = tipo && tipo.value === 'reclamo';
    const reclamo = !esReclamo ? null : {
      titulo_caso: v('[data-campo="titulo_caso"]'),
      hallazgo_principal: v('[data-campo="hallazgo_principal"]'),
      hallazgos: Array.from(form.querySelectorAll('[data-lista="hallazgos"] [data-fila]')).map((f) => ({
        componente: (f.querySelector('input') || {}).value || '',
        estado: (f.querySelector('[data-hallazgo-estado]') || {}).value || '',
        fotos: (f.querySelector('.h-fotos') || {}).value || '',
      })),
      comparacion: { cliente: v('[data-campo="comparacion_cliente"]'), taller: v('[data-campo="comparacion_taller"]'), conclusion: v('[data-campo="comparacion_conclusion"]') },
      dictamen_fundamento: v('[data-campo="dictamen_fundamento"]'),
    };
    return {
      problema: v('[data-campo="problema"]'),
      diagnostico: v('[data-campo="diagnostico"]'),
      observaciones: v('[data-campo="observaciones"]'),
      fotos,
      reclamo,
    };
  };
  const poner = (sel, valor) => {
    const el = form.querySelector(sel);
    if (el && typeof valor === 'string') {
      el.value = valor;
      el.classList.add('mejorado');
    }
  };

  btn.addEventListener('click', async () => {
    antes = campos().map((t) => t.value);
    btn.disabled = true;
    estado.className = 'small muted';
    estado.textContent = 'Claude está revisando los textos… (puede tardar unos segundos)';
    try {
      const r = await fetch(`/ordenes/${ordenId}/informe/ia`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(leer()),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'No se pudo mejorar el texto');
      const c = d.contenido;
      ['resumen', 'problema', 'diagnostico', 'observaciones', 'recomendaciones'].forEach((k) => poner(`[data-campo="${k}"]`, c[k]));
      if (c.reclamo) {
        const r = c.reclamo;
        ['titulo_caso', 'hallazgo_principal', 'dictamen_fundamento'].forEach((k) => poner(`[data-campo="${k}"]`, r[k]));
        const comp = r.comparacion || {};
        poner('[data-campo="comparacion_cliente"]', comp.cliente);
        poner('[data-campo="comparacion_taller"]', comp.taller);
        poner('[data-campo="comparacion_conclusion"]', comp.conclusion);
        const filas = form.querySelectorAll('[data-lista="hallazgos"] [data-fila] [data-hallazgo-estado]');
        (r.hallazgos || []).forEach((hz, i) => { if (filas[i] && typeof hz.estado === 'string') { filas[i].value = hz.estado; filas[i].classList.add('mejorado'); } });
      }
      (c.fotos || []).forEach((f) => {
        poner(`[data-foto-desc="${f.id}"]`, f.descripcion);
        (f.marcas || []).forEach((m, i) => poner(`[data-foto-marca="${f.id}-${i}"]`, m));
      });
      conIA.value = '1';
      deshacer.hidden = false;
      guardarBorrador(); // que no se pierdan los textos mejorados
      estado.className = 'small txt-verde';
      estado.textContent = 'Listo. Los campos en verde fueron mejorados: revísalos y corrige lo que haga falta antes de generar el PDF.';
    } catch (e) {
      estado.className = 'small txt-rojo';
      estado.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  });

  deshacer.addEventListener('click', () => {
    if (!antes) return;
    campos().forEach((t, i) => { t.value = antes[i]; t.classList.remove('mejorado'); });
    conIA.value = '0';
    deshacer.hidden = true;
    estado.textContent = 'Se restauraron los textos originales.';
    guardarBorrador();
    estado.className = 'small muted';
  });
})();

// Enviar el PDF por WhatsApp. En el celular se comparte el archivo directo (eliges WhatsApp en el menú);
// en la computadora se descarga el PDF y se abre el chat del cliente para adjuntarlo.
(function () {
  'use strict';
  const prueba = typeof File === 'function' ? new File(['x'], 'x.pdf', { type: 'application/pdf' }) : null;
  const puedeCompartir = !!(prueba && navigator.canShare && navigator.canShare({ files: [prueba] }));
  document.querySelectorAll('[data-enviar-pdf]').forEach((b) => {
    b.addEventListener('click', async () => {
      const pdf = b.dataset.enviarPdf;
      if (!puedeCompartir) {
        // Abrir el chat en el mismo clic (si no, el navegador lo bloquea) y descargar el PDF
        if (b.dataset.wa) window.open(b.dataset.wa, '_blank', 'noopener');
        const a = document.createElement('a');
        a.href = pdf + (pdf.includes('?') ? '&' : '?') + 'descargar=1';
        document.body.appendChild(a); a.click(); a.remove();
        const ayuda = document.getElementById('ayuda-wa');
        if (ayuda) { ayuda.hidden = false; ayuda.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      b.disabled = true;
      try {
        const r = await fetch(pdf);
        if (!r.ok) throw new Error('No se pudo obtener el PDF');
        const archivo = new File([await r.blob()], b.dataset.archivo || 'Informe.pdf', { type: 'application/pdf' });
        await navigator.share({ files: [archivo], text: b.dataset.texto || '' });
      } catch (e) {
        if (e.name !== 'AbortError') alert(e.message);
      } finally {
        b.disabled = false;
      }
    });
  });
})();
