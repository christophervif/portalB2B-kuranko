// Repuestos: arma el texto del pedido con las piezas marcadas en la tabla
(function () {
  const caja = document.querySelector('.rp-pedido');
  if (!caja) return;
  const checks = Array.from(document.querySelectorAll('.rp-pedir'));
  const texto = caja.querySelector('.rp-pedido-texto');
  const aviso = caja.querySelector('.rp-pedido-aviso');
  const contador = caja.querySelector('.rp-pedido-n');
  const copiar = caja.querySelector('.rp-copiar');
  const limpiar = caja.querySelector('.rp-limpiar');
  const cant = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? String(n).replace('.', ',') : '1';
  };

  function armar() {
    const elegidos = checks.filter((c) => c.checked).map((c) => c.dataset);
    if (!elegidos.length) {
      texto.value = '';
      aviso.hidden = true;
      copiar.disabled = true;
      contador.textContent = 'Marca las piezas en la tabla';
      return;
    }
    const lineas = elegidos.map((d) => {
      const partes = [`${cant(d.cantidad)} × ${d.nombre}`];
      if (d.generico) partes.push(d.generico);
      if (d.medidas) partes.push(`${d.medidas} mm`);
      let l = '- ' + partes.join(' · ');
      if (d.codigos) l += `\n  Ref.: ${d.codigos}`;
      if (d.sku) l += `\n  SKU Kuranko: ${d.sku}`;
      return l;
    });
    texto.value = `Pedido de repuestos · ${texto.dataset.motor}\n\n${lineas.join('\n')}`;
    const dudosos = elegidos.filter((d) => !d.seguro);
    aviso.hidden = !dudosos.length;
    aviso.textContent = dudosos.length
      ? `Ojo: ${dudosos.map((d) => `${d.nombre} (${d.estado.toLowerCase()})`).join(', ')}. Confirma la medida antes de pedir.`
      : '';
    copiar.disabled = false;
    contador.textContent = `${elegidos.length} pieza${elegidos.length === 1 ? '' : 's'}`;
  }

  checks.forEach((c) => c.addEventListener('change', armar));
  limpiar.addEventListener('click', () => { checks.forEach((c) => { c.checked = false; }); armar(); });
  copiar.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(texto.value);
    } catch (e) {
      texto.select();
      document.execCommand('copy');
    }
    const antes = copiar.textContent;
    copiar.textContent = 'Copiado ✓';
    setTimeout(() => { copiar.textContent = antes; }, 1500);
  });
  armar();
}());
