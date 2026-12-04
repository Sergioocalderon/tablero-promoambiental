
  // ============================================================================
  // PANTALLA: Validación de Baterías
  // ============================================================================

  var REFRESCO_MS = 30 * 60 * 1000;     // el ESR y el mínimo de arranque cambian por días, no por minutos
  var elementos = {};
  var datos = null;                     // { filas, ahoraMs }
  var filtros = { ciudad: '', sistema: '', estado: '', texto: '', rapido: '' };
  var seleccionado = null;              // id del vehículo con detalle abierto
  var graficoActual = null;
  var cargando = false;
  var temporizador = null;

  var ORDEN_ESTADOS = ['Alerta', 'Revisar', 'Vigilar', 'Normal', 'Sin datos'];

  // v1.5: tema oscuro, el mismo de Seguimiento de Velocidad y Regeneraciones. Se pisan los colores del kit ui.js SOLO
  // en este add-in (cada add-in lleva su propia copia de ui.js dentro de su js); las funciones de ui.js leen T al pintar.
  var OSCURO = {
    primary: '#00D084', primaryDark: '#00D084', primarySoft: 'rgba(0,208,132,0.14)',
    ink: '#F1F5F9', body: '#CBD5E1', muted: '#94A3B8',
    surface: '#152036', canvas: '#0D1526', border: '#2A3A57', borderStrong: '#34476A',   // v1.6: azul marino del estándar (Temperatura v1.9)
    danger: '#FF4D4F', dangerSoft: 'rgba(255,77,79,0.10)', dangerBorder: '#7F1D1D'
  };
  Object.keys(OSCURO).forEach(function (k) { T.color[k] = OSCURO[k]; });
  T.shadow.card = '0 4px 18px rgba(0,0,0,0.25)';
  var PANEL_SUAVE = '#1C2A44';
  function hexA(hex, a) { var n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }
  var AMBAR = '#FBBF24';               // dato viejo (ESR desactualizado)
  // Controles de formulario de ui.js traen fondo blanco fijo: se pasan a oscuro.
  function oscurecerControl(el) { aplicarEstilo(el, { background: T.color.surface, color: T.color.ink, border: '1px solid ' + T.color.borderStrong, colorScheme: 'dark', boxShadow: '0 2px 10px rgba(0,0,0,0.25)' }); return el; }
  // MyGeotab deja el resto de la página en blanco: el fondo oscuro llega hasta el borde inferior de la ventana.
  function ajustarAlturaRaiz() {
    var raiz = document.getElementById('validacionBateriasRoot');
    if (raiz) raiz.style.minHeight = Math.max(300, window.innerHeight - Math.max(0, raiz.getBoundingClientRect().top)) + 'px';
  }
  // v1.4 (diseño de referencia): color sólido por estado; texto blanco con contraste suficiente en todos.
  var COLOR_ESTADO = { 'Alerta': '#C81E1E', 'Revisar': '#C2410C', 'Vigilar': '#A16207', 'Normal': '#15803D', 'Sin datos': '#64748B' };
  var COLOR_KPI = { 'Alerta': '#FF4D4F', 'Revisar': '#FB923C', 'Vigilar': '#FBBF24', 'Normal': '#00D084', 'Sin datos': '#94A3B8' };
  var CRITERIO_ESTADO = {
    'Alerta': 'ESR < ' + ESR_ALERTA + ' o falla grave', 'Revisar': 'ESR bajo, caída o sin recuperar',
    'Vigilar': 'Mínimo de arranque bajo', 'Normal': 'Sin novedad', 'Sin datos': 'Sin ESR ni arranques suficientes'
  };
  // Filtros rápidos del panel lateral: [clave, texto, condición]
  var FILTROS_RAPIDOS = [
    ['sinDatos', 'Sin datos nuevos', function (f) { return f.estado === 'Sin datos'; }],
    ['noRecupera', 'No recupera tras arrancar', function (f) { return f.noRecuperaPct !== null && f.arranquesRec7d >= RECUPERA_MIN_ARRANQUES && f.noRecuperaPct >= RECUPERA_FRACCION; }],
    ['cayoSemana', 'El mínimo cayó vs semana previa', function (f) { return f.cambioMinimoV !== null && f.cambioMinimoV <= -TENDENCIA_VIGILAR_V * (f.nominal / 12); }],
    ['sinEsr24', '24 V sin ESR de referencia', function (f) { return f.sinReferencia; }]
  ];
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICONOS = {
    camion: '<rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
    bateria: '<rect x="2" y="7" width="18" height="12" rx="2"/><line x1="22" y1="11" x2="22" y2="15"/><line x1="7" y1="13" x2="11" y2="13"/><line x1="9" y1="11" x2="9" y2="15"/>',
    reloj: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    triangulo: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'
  };
  function crearIcono(nombre, lado, color) {
    var el = crear('span', { display: 'inline-flex', width: lado, height: lado, flex: 'none', color: color });
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg xmlns="' + SVG_NS + '" viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONOS[nombre] + '</svg>';
    return el;
  }

  function fmtV(x) { return (x === null || x === undefined || isNaN(x)) ? '—' : (Math.round(x * 10) / 10).toFixed(1).replace('.', ','); }
  function fmtVcon(x) { return (x === null || x === undefined || isNaN(x)) ? '—' : (x > 0 ? '+' : '') + fmtV(x); }
  function num(x, dec) { return (x === null || x === undefined || isNaN(x)) ? '' : String(Math.round(x * Math.pow(10, dec || 0)) / Math.pow(10, dec || 0)).replace('.', ','); }

  function fmtEdad(ms, ahora) {
    if (!ms) return '—';
    var h = (ahora - ms) / MS_HORA;
    if (h < 1) return 'hace ' + Math.max(1, Math.round(h * 60)) + ' min';
    if (h < 48) return 'hace ' + Math.round(h) + ' h';
    return 'hace ' + Math.floor(h / 24) + ' d';
  }

  function pildoraEstado(ev) {
    return crear('span', {
      display: 'inline-block', padding: '3px 12px', borderRadius: T.radius.pill, fontSize: '0.72rem', fontWeight: '800', letterSpacing: '0.03em',
      background: COLOR_ESTADO[ev.estado], color: '#FFFFFF', whiteSpace: 'nowrap', textTransform: 'uppercase'
    }, ev.estado === 'Normal' && ev.sinReferencia ? 'Normal*' : ev.estado);
  }

  // Mini-gráfica del mínimo al arrancar (mediana diaria, voltios reales). Sin datos inventados: con menos de 2 días, "—".
  function sparkline(serie, color) {
    if (!serie || serie.length < 2) return crear('span', { color: T.color.muted }, '—');
    var W = 150, H = 34, vs = serie.map(function (p) { return p.valor; });
    var lo = Math.min.apply(null, vs), hi = Math.max.apply(null, vs), rango = Math.max(hi - lo, 0.4);
    var pts = vs.map(function (v, i) { return [(i / (vs.length - 1)) * (W - 4) + 2, H - 3 - ((v - lo) / rango) * (H - 8)]; });
    var linea = pts.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join(' ');
    var caja = crear('span', { display: 'inline-block', width: W + 'px', height: H + 'px' });
    caja.title = 'Mínimo al arrancar por día: ' + serie.map(function (p) { return p.dia.slice(8, 10) + '-' + MESES[parseInt(p.dia.slice(5, 7), 10) - 1] + ' ' + fmtV(p.valor) + ' V'; }).join(' · ');
    caja.innerHTML = '<svg xmlns="' + SVG_NS + '" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
      '<polygon points="2,' + (H - 1) + ' ' + linea + ' ' + (W - 2) + ',' + (H - 1) + '" fill="' + color + '" fill-opacity="0.14"/>' +
      '<polyline points="' + linea + '" fill="none" stroke="' + color + '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    return caja;
  }

  // --- Filtros ---------------------------------------------------------------------
  function filasFiltradas() {
    if (!datos) return [];
    var q = filtros.texto.trim().toLowerCase();
    return datos.filas.filter(function (ev) {
      if (filtros.ciudad && ev.vehiculo.ciudad !== filtros.ciudad) return false;
      if (filtros.sistema && String(ev.nominal) !== filtros.sistema) return false;
      if (filtros.estado && ev.estado !== filtros.estado) return false;
      if (q && ev.vehiculo.nombre.toLowerCase().indexOf(q) === -1) return false;
      if (filtros.rapido && !FILTROS_RAPIDOS.filter(function (r) { return r[0] === filtros.rapido; })[0][2](ev)) return false;
      return true;
    });
  }

  function ordenarFilas(filas) {
    return filas.slice().sort(function (a, b) {
      var oa = ORDEN_ESTADOS.indexOf(a.estado), ob = ORDEN_ESTADOS.indexOf(b.estado);
      if (oa !== ob) return oa - ob;
      var ea = a.esr === null ? 999 : a.esr, eb = b.esr === null ? 999 : b.esr;
      if (ea !== eb) return ea - eb;
      var ma = a.minimoV === null ? 999 : a.minimoV, mb = b.minimoV === null ? 999 : b.minimoV;
      return ma - mb;
    });
  }

  // --- KPIs (v1.6, estándar de Seguimiento de Temperatura): degradado del color del estado, borde, brillo e icono en
  // cuadro oscuro a la derecha. Clic = filtrar la tabla por ese estado.
  function tarjetaKpi(etiqueta, valor, sub, color, icono, etiquetaHtml) {
    var t = crear(etiquetaHtml || 'div', {
      flex: '1 1 150px', minWidth: '140px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px',
      padding: '14px 16px', borderRadius: '10px', textAlign: 'left', fontFamily: T.font, color: T.color.ink,
      background: 'linear-gradient(135deg, ' + hexA(color, 0.24) + ' 0%, ' + hexA(color, 0.05) + ' 100%), ' + T.color.surface,
      border: '1px solid ' + hexA(color, 0.55), boxShadow: '0 0 16px ' + hexA(color, 0.12) + ', inset 0 1px 0 rgba(255,255,255,0.04)'
    });
    var izq = crear('div', { minWidth: '0' });
    izq.appendChild(crear('div', { fontSize: '0.72rem', fontWeight: '600', color: T.color.body, textTransform: 'uppercase', letterSpacing: '0.04em' }, etiqueta));
    izq.appendChild(crear('div', { fontSize: '1.7rem', fontWeight: '800', lineHeight: '1.2', marginTop: '4px', fontVariantNumeric: 'tabular-nums', color: '#FFFFFF' }, valor));
    izq.appendChild(crear('div', { fontSize: '0.7rem', color: T.color.muted, marginTop: '2px' }, sub));
    t.appendChild(izq);
    var caja = crear('div', { flex: 'none', width: '44px', height: '44px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)' });
    caja.appendChild(crearIcono(icono, '24px', color));
    t.appendChild(caja);
    return t;
  }

  function pintarKpis(filas) {
    var cont = vaciar(elementos.kpis);
    cont.appendChild(tarjetaKpi('Total vehículos', String(filas.length), 'ESR vigente en ' + filas.filter(function (f) { return f.esrVigente; }).length, '#4EA8FF', 'camion'));
    ORDEN_ESTADOS.forEach(function (est) {
      var n = filas.filter(function (f) { return f.estado === est; }).length;
      var activo = filtros.estado === est;
      var t = tarjetaKpi(est, String(n), CRITERIO_ESTADO[est], COLOR_KPI[est], est === 'Normal' ? 'bateria' : est === 'Sin datos' ? 'reloj' : 'triangulo', 'button');
      t.style.cursor = 'pointer';
      if (!n) t.style.opacity = '0.6';
      if (activo) t.style.boxShadow = '0 0 0 2px ' + T.color.canvas + ', 0 0 0 4px ' + COLOR_KPI[est];
      t.title = 'Clic para filtrar la tabla por "' + est + '" (otro clic lo quita)';
      t.setAttribute('aria-pressed', activo ? 'true' : 'false');
      t.addEventListener('click', function () {
        filtros.estado = activo ? '' : est;
        elementos.estadoSel.select.value = filtros.estado;
        repintar();
      });
      cont.appendChild(t);
    });
  }

  // --- Panel lateral: alertas y filtros rápidos -----------------------------------------
  function pintarLateral() {
    var cont = vaciar(elementos.lateral);
    var base = datos.filas.filter(function (f) { return !filtros.ciudad || f.vehiculo.ciudad === filtros.ciudad; });

    var pa = crearPanel({ padding: '16px 18px' });
    var hayAlertas = base.some(function (f) { return f.estado === 'Alerta' || f.estado === 'Revisar'; });
    if (hayAlertas) aplicarEstilo(pa, { border: '1.5px solid ' + T.color.danger, boxShadow: '0 0 18px rgba(255,77,79,0.25)' });
    pa.appendChild(crear('div', { fontSize: '1.05rem', fontWeight: '800', color: T.color.ink, marginBottom: '6px' }, 'Alertas'));
    var alertas = ordenarFilas(base.filter(function (f) { return f.estado === 'Alerta' || f.estado === 'Revisar'; }));
    if (!alertas.length) pa.appendChild(crear('div', { fontSize: '0.8rem', color: T.color.muted }, 'Ningún vehículo en Alerta o Revisar.'));
    alertas.slice(0, 8).forEach(function (f, i) {
      var it = crear('button', { display: 'flex', gap: '10px', alignItems: 'flex-start', width: '100%', textAlign: 'left', background: 'none', border: 'none',
        borderTop: i ? '1px solid ' + T.color.border : 'none', padding: '10px 0', cursor: 'pointer', fontFamily: T.font });
      it.appendChild(crearIcono('triangulo', '20px', COLOR_ESTADO[f.estado]));
      var tx = crear('div', { minWidth: '0' });
      tx.appendChild(crear('div', { fontSize: '0.85rem', fontWeight: '700', color: T.color.ink }, f.vehiculo.nombre + ' · ' + f.estado));
      tx.appendChild(crear('div', { fontSize: '0.75rem', color: T.color.body, marginTop: '2px', lineHeight: '1.35' }, f.motivos[0] || ''));
      it.appendChild(tx);
      it.addEventListener('click', function () { seleccionado = f.vehiculo.id; pintarDetalle(); });
      pa.appendChild(it);
    });
    if (alertas.length > 8) pa.appendChild(crear('div', { fontSize: '0.75rem', color: T.color.muted, marginTop: '6px' }, '… y ' + (alertas.length - 8) + ' más en la tabla.'));
    cont.appendChild(pa);

    var pf = crearPanel({ padding: '16px 18px' });
    pf.appendChild(crear('div', { fontSize: '1.05rem', fontWeight: '800', color: T.color.ink, marginBottom: '10px' }, 'Filtros rápidos'));
    var chips = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '8px' });
    FILTROS_RAPIDOS.forEach(function (r) {
      var activo = filtros.rapido === r[0], n = base.filter(r[2]).length;
      var c = crear('button', { padding: '6px 12px', borderRadius: T.radius.sm, fontSize: '0.8rem', fontFamily: T.font, cursor: 'pointer', fontWeight: activo ? '700' : '500',
        background: activo ? T.color.primary : PANEL_SUAVE, color: activo ? '#04281C' : T.color.ink, border: '1px solid ' + (activo ? T.color.primary : T.color.borderStrong) }, r[1] + ' (' + n + ')');
      c.setAttribute('aria-pressed', activo ? 'true' : 'false');
      c.addEventListener('click', function () { filtros.rapido = activo ? '' : r[0]; repintar(); });
      chips.appendChild(c);
    });
    pf.appendChild(chips);
    cont.appendChild(pf);
  }

  // --- Tabla -----------------------------------------------------------------------
  function pintarTabla(filas) {
    var cont = vaciar(elementos.tabla);
    if (!filas.length) {
      cont.appendChild(crear('div', { padding: '28px', textAlign: 'center', color: T.color.muted, fontSize: '0.85rem' }, 'Ningún vehículo coincide con los filtros.'));
      return;
    }
    var ahora = datos.ahoraMs;
    function abrir(f) { seleccionado = seleccionado === f.vehiculo.id ? null : f.vehiculo.id; pintarDetalle(); }
    var columnas = [
      { titulo: 'Vehículo', valor: function (f) {
          var d = crear('div'); d.appendChild(crear('div', { fontWeight: '700', whiteSpace: 'nowrap' }, f.vehiculo.nombre));
          d.appendChild(crear('div', { fontSize: '0.7rem', color: T.color.muted }, f.vehiculo.marca + (f.nominal ? ' · ' + f.nominal + ' V' : ''))); return d;
        }, orden: function (f) { return f.vehiculo.nombre; } },
      { titulo: 'Ciudad', valor: function (f) { return f.vehiculo.ciudad; }, orden: function (f) { return f.vehiculo.ciudad; } },
      { titulo: 'Último dato', valor: function (f) { return fmtEdad(f.ultimoDatoMs, ahora); }, orden: function (f) { return f.ultimoDatoMs ? -f.ultimoDatoMs : null; } },
      { titulo: 'Mín. al arrancar', alinear: 'right', valor: function (f) {
          return crear('span', { fontWeight: '700', fontSize: '0.9rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }, f.minimoV === null ? '—' : fmtV(f.minimoV) + ' V');
        }, orden: function (f) { return f.minimoV; } },
      { titulo: 'ESR', alinear: 'right', valor: function (f) {
          if (f.esr === null) return '—';
          var d = crear('div'); d.appendChild(crear('div', { fontWeight: '700' }, String(Math.round(f.esr))));
          d.appendChild(crear('div', { fontSize: '0.68rem', color: f.esrVigente ? T.color.muted : AMBAR, whiteSpace: 'nowrap' }, f.esrBanda));
          if (!f.esrVigente) d.appendChild(crear('div', { fontSize: '0.68rem', color: AMBAR, whiteSpace: 'nowrap' }, fmtEdad(ahora - f.esrEdadH * MS_HORA, ahora)));
          return d;
        }, orden: function (f) { return f.esr; } },
      { titulo: 'Estado', valor: pildoraEstado, orden: function (f) { return ORDEN_ESTADOS.indexOf(f.estado); } },
      { titulo: 'Mín. al arrancar, ' + DIAS_ARRANQUES + ' d', valor: function (f) { return sparkline(f.serieMinimo, COLOR_ESTADO[f.estado]); } },
      { titulo: 'Motivo', valor: function (f) {
          return crear('div', { fontSize: '0.75rem', color: T.color.body, minWidth: '220px', maxWidth: '360px' }, f.motivos.join(' · ') || (f.sinReferencia ? 'Sin novedad (sin ESR de referencia)' : 'Sin novedad'));
        } },
      { titulo: 'Acciones', valor: function (f) {
          return crear('button', { padding: '6px 12px', borderRadius: T.radius.sm, border: '1px solid ' + T.color.borderStrong, background: PANEL_SUAVE, color: T.color.ink,
            fontWeight: '600', fontSize: '0.78rem', fontFamily: T.font, cursor: 'pointer', whiteSpace: 'nowrap' }, 'Ver detalle');
        } }
    ];
    cont.appendChild(crearTabla(columnas, ordenarFilas(filas), abrir));
  }

  // --- Detalle de un vehículo (gráfico ESR + mínimo de arranque) -------------------------
  function destruirGrafico() { if (graficoActual) { try { graficoActual.destroy(); } catch (e) { /* ya destruido */ } graficoActual = null; } }

  function pintarDetalle() {
    destruirGrafico();
    var cont = vaciar(elementos.detalle);
    var ev = null;
    if (seleccionado && datos) datos.filas.forEach(function (f) { if (f.vehiculo.id === seleccionado) ev = f; });
    if (!ev) { cont.style.display = 'none'; return; }
    cont.style.display = 'block';
    var panel = crearPanel({ padding: '16px 18px', marginBottom: '16px' });
    var cab = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' });
    cab.appendChild(crear('div', { fontWeight: '800', fontSize: '1rem', color: T.color.ink }, ev.vehiculo.nombre));
    cab.appendChild(pildoraEstado(ev));
    cab.appendChild(crear('div', { fontSize: '0.78rem', color: T.color.muted }, ev.vehiculo.ciudad + ' · ' + ev.vehiculo.marca + ' · ' + (ev.nominal ? ev.nominal + ' V' : 'sistema desconocido')));
    var cerrar = crearBoton('Cerrar', false); cerrar.style.marginLeft = 'auto'; cerrar.style.padding = '5px 12px';
    cerrar.addEventListener('click', function () { seleccionado = null; pintarDetalle(); });
    cab.appendChild(cerrar);
    panel.appendChild(cab);
    panel.appendChild(crear('div', { fontSize: '0.8rem', color: T.color.body, marginBottom: '10px' },
      ev.motivos.length ? ev.motivos.join(' · ') : 'Sin novedad.' + (ev.sinReferencia ? ' (24 V: sin ESR de referencia, la ausencia de alertas no es una garantía de buen estado.)' : '')));

    // v1.4: las cifras que salieron de la tabla quedan aquí.
    var cifras = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' });
    [
      ['Fuente', ev.esrVigente ? 'ESR Geotab' : (ev.sinReferencia ? 'Señales · sin ESR' : 'Señales (estimado)')],
      ['ESR', ev.esr === null ? '—' : Math.round(ev.esr) + ' · ' + ev.esrBanda],
      ['Mín. al arrancar', ev.minimoV === null ? '—' : fmtV(ev.minimoV) + ' V'],
      ['Cambio vs semana previa', ev.cambioMinimoV === null ? '—' : fmtVcon(ev.cambioMinimoV) + ' V'],
      ['Recuperación', ev.recuperacionV === null ? '—' : fmtVcon(ev.recuperacionV) + ' V'],
      ['Sin recuperar', ev.noRecuperaPct === null ? '—' : Math.round(ev.noRecuperaPct * 100) + ' % de ' + ev.arranquesRec7d],
      ['Arranques 7 d', String(ev.arranques7d)],
      ['Último dato', fmtEdad(ev.ultimoDatoMs, datos.ahoraMs)]
    ].forEach(function (c) {
      var k = crear('div', { flex: '1 1 130px', padding: '8px 12px', background: T.color.canvas, borderRadius: T.radius.sm, border: '1px solid ' + T.color.border });
      k.appendChild(crear('div', { fontSize: '0.68rem', color: T.color.muted, fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.03em' }, c[0]));
      k.appendChild(crear('div', { fontSize: '0.92rem', color: T.color.ink, fontWeight: '700', marginTop: '2px' }, c[1]));
      cifras.appendChild(k);
    });
    panel.appendChild(cifras);

    var dias = {};
    ev.serieEsr.forEach(function (p) { dias[p.dia] = true; });
    ev.serieMinimo.forEach(function (p) { dias[p.dia] = true; });
    var etiquetas = Object.keys(dias).sort();
    if (!etiquetas.length) {
      panel.appendChild(crear('div', { color: T.color.muted, fontSize: '0.8rem' }, 'Sin datos para graficar.'));
    } else if (typeof Chart === 'undefined') {
      panel.appendChild(crear('div', { color: T.color.muted, fontSize: '0.8rem' }, 'No se pudo cargar Chart.js (¿sin acceso a internet?). Los datos siguen en la tabla y en el CSV.'));
    } else {
      var caja = crear('div', { position: 'relative', height: '260px' });
      var lienzo = document.createElement('canvas'); caja.appendChild(lienzo); panel.appendChild(caja);
      var mapaEsr = {}, mapaMin = {};
      ev.serieEsr.forEach(function (p) { mapaEsr[p.dia] = p.valor; });
      ev.serieMinimo.forEach(function (p) { mapaMin[p.dia] = Math.round(p.valor * 100) / 100; });
      if (Chart.defaults) { Chart.defaults.color = T.color.muted; Chart.defaults.borderColor = T.color.border; }
      graficoActual = new Chart(lienzo.getContext('2d'), {
        type: 'line',
        data: {
          labels: etiquetas.map(function (d) { return d.slice(8, 10) + '-' + MESES[parseInt(d.slice(5, 7), 10) - 1]; }),
          datasets: [
            { label: 'ESR Geotab (0-100)', data: etiquetas.map(function (d) { return d in mapaEsr ? mapaEsr[d] : null; }), borderColor: T.color.primaryDark, backgroundColor: T.color.primaryDark, yAxisID: 'y', spanGaps: true, tension: 0.2, pointRadius: 2 },
            { label: 'Voltaje mínimo al arrancar (V, mediana diaria)', data: etiquetas.map(function (d) { return d in mapaMin ? mapaMin[d] : null; }), borderColor: '#0891B2', backgroundColor: '#0891B2', yAxisID: 'y2', spanGaps: true, tension: 0.2, pointRadius: 2 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          scales: {
            y: { position: 'left', min: 0, max: 100, title: { display: true, text: 'ESR' } },
            y2: { position: 'right', title: { display: true, text: 'Voltios (mínimo al arrancar)' }, grid: { drawOnChartArea: false } }
          },
          plugins: { legend: { position: 'bottom' } }
        }
      });
    }
    cont.appendChild(panel);
    cont.scrollIntoView && cont.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // --- Exportaciones -----------------------------------------------------------------
  function celdaCsv(v) {
    var t = (v === null || v === undefined) ? '' : String(v);
    return /[;"\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }

  function construirCsv(filas) {
    var cab = ['Vehículo', 'Ciudad', 'Marca', 'Sistema (V)', 'Estado', 'Fuente', 'ESR', 'Banda ESR', 'ESR mediana del periodo', 'Antigüedad ESR (h)',
      'Mínimo al arrancar (V)', 'Cambio vs semana previa (V)', 'Caída al arrancar (V)', 'Reposo (V)', 'Recuperación (V)', '% arranques sin recuperar', 'Arranques 7 d', 'Último dato', 'Motivos'];
    var out = [cab];
    ordenarFilas(filas).forEach(function (f) {
      out.push([f.vehiculo.nombre, f.vehiculo.ciudad, f.vehiculo.marca, f.nominal || '', f.estado, f.esrVigente ? 'ESR Geotab' : (f.sinReferencia ? 'Señales · sin ESR' : 'Señales (estimado)'),
        num(f.esr), f.esrBanda || '', num(f.esrBase), num(f.esrEdadH, 1), num(f.minimoV, 2), num(f.cambioMinimoV, 2), num(f.caidaV, 2), num(f.reposoV, 2), num(f.recuperacionV, 2),
        f.noRecuperaPct === null ? '' : num(f.noRecuperaPct * 100), f.arranques7d, f.ultimoDatoMs ? fmtFecha(f.ultimoDatoMs) : '', f.motivos.join(' | ')]);
    });
    return '﻿' + out.map(function (r) { return r.map(celdaCsv).join(';'); }).join('\r\n');
  }

  // Un mensaje por ciudad, listo para pegar en WhatsApp
  function construirMensaje(filas) {
    var porCiudad = {};
    filas.forEach(function (f) { (porCiudad[f.vehiculo.ciudad] = porCiudad[f.vehiculo.ciudad] || []).push(f); });
    var ahora = fmtFecha(datos.ahoraMs);
    var bloques = Object.keys(porCiudad).sort().map(function (ciudad) {
      var lista = porCiudad[ciudad], l = ['🔋 BATERÍAS — ' + ciudad, ahora, ''];
      [['Alerta', '🔴 ALERTA'], ['Revisar', '🟠 REVISAR'], ['Vigilar', '🟡 VIGILAR']].forEach(function (par) {
        var grupo = lista.filter(function (f) { return f.estado === par[0]; });
        if (!grupo.length) return;
        l.push(par[1] + ' (' + grupo.length + ')');
        ordenarFilas(grupo).forEach(function (f) { l.push('• ' + f.vehiculo.nombre + ' · ' + f.motivos.join(' · ')); });
        l.push('');
      });
      if (l.length === 3) l.push('✅ Sin novedad en baterías.', '');
      var sinDatos = lista.filter(function (f) { return f.estado === 'Sin datos'; }).length, sinRef = lista.filter(function (f) { return f.sinReferencia; }).length;
      if (sinDatos || sinRef) l.push('(' + [sinDatos ? sinDatos + ' sin datos suficientes' : '', sinRef ? sinRef + ' de 24 V sin ESR de referencia' : ''].filter(Boolean).join('; ') + ')');
      return l.join('\n').trim();
    });
    return bloques.join('\n\n────────────────────────────\n\n');
  }

  // --- Pintado general --------------------------------------------------------------------
  function repintar() {
    if (!datos) return;
    var filas = filasFiltradas();
    pintarKpis(filas);
    pintarTabla(filas);
    pintarLateral();
    pintarDetalle();
    elementos.estadoCarga.textContent = 'Datos de ' + fmtFecha(datos.ahoraMs) + ' · ESR de ' + DIAS_ESR + ' d y arranques de ' + DIAS_ARRANQUES + ' d · se actualiza cada ' + (REFRESCO_MS / 60000) + ' min · ' + filas.length + ' de ' + datos.filas.length + ' vehículos';
  }

  function cargar() {
    if (cargando) return;
    cargando = true;
    elementos.botonActualizar.disabled = true;
    var linea = mostrarCargando(elementos.tabla, 'Cargando datos de Geotab…');
    vaciar(elementos.kpis);
    cargarEvaluaciones(function (hecho, total) { linea.textContent = 'Cargando datos de Geotab… ' + hecho + ' de ' + total + ' tramos'; })
      .then(function (r) {
        datos = r;
        var ciudades = {};
        r.filas.forEach(function (f) { ciudades[f.vehiculo.ciudad] = true; });
        elementos.ciudadSel.cargar([{ valor: '', etiqueta: 'Todas' }].concat(Object.keys(ciudades).sort().map(function (c) { return { valor: c, etiqueta: c }; })), filtros.ciudad);
        repintar();
      })
      .catch(function (err) {
        console.error('Validación de Baterías:', err);
        mostrarError(elementos.tabla, describirError(err));
      })
      .then(function () { cargando = false; elementos.botonActualizar.disabled = false; });
  }

  function programarRefresco() {
    detenerRefresco();
    temporizador = setInterval(function () { if (!document.hidden) cargar(); }, REFRESCO_MS);
  }
  function detenerRefresco() { if (temporizador) { clearInterval(temporizador); temporizador = null; } }

  function construirNotaMetodologia() {
    var det = crear('details', { margin: '0 22px 22px 22px', padding: '12px 16px', background: T.color.surface, border: '1px solid ' + T.color.border, borderRadius: T.radius.md, fontSize: '0.78rem', color: T.color.body });
    det.appendChild(crear('summary', { cursor: 'pointer', fontWeight: '700', color: T.color.ink }, 'Cómo se evalúa y qué límites tiene'));
    var lineas = [
      'Fuente 1 — ESR de Geotab (0-100, "Clasificación del sistema eléctrico"): es la referencia. Se usa si su último dato tiene menos de ' + HORAS_ESR_VIGENTE + ' h. Alerta: ESR < ' + ESR_ALERTA + '. Revisar: ESR < ' + ESR_REVISAR + ' o caída de ' + ESR_CAIDA_PUNTOS + ' pts o más bajo su mediana de ' + DIAS_ESR + ' días.',
      'Fuente 2 — Señales de arranque ("Voltaje de arranque"): de cada arranque se toman reposo, mínimo, caída y recuperación; el estado usa la mediana de los últimos 7 días (mínimo ' + MIN_ARRANQUES_VENTANA + ' arranques). Sin ESR vigente, en 12 V: mínimo < ' + fmtV(MINIMO_VIGILAR_12V) + ' V = Vigilar y < ' + fmtV(MINIMO_REVISAR_12V) + ' V = Revisar (umbrales medidos en esta flota el 09-nov-2026).',
      'Tendencia: el mínimo cae ' + fmtV(TENDENCIA_VIGILAR_V) + ' V o más frente a la semana anterior = Vigilar; ' + fmtV(TENDENCIA_REVISAR_V) + ' V o más = Revisar. El peor cambio semanal visto en la flota fue de 0,2 V.',
      'Recuperación: máximo del voltaje del GO en los 5 min siguientes al arranque (no la curva de arranque de ~10 s, que termina antes de que cargue el alternador). Si no llega a ' + fmtV(RECUPERA_CARGA_MIN_12V) + ' V (' + fmtV(RECUPERA_CARGA_MIN_12V * 2) + ' V en 24 V) en ' + Math.round(RECUPERA_FRACCION * 100) + ' % o más de los arranques (mínimo ' + RECUPERA_MIN_ARRANQUES + ') = Revisar alternador o cableado.',
      'Límites: (1) los vehículos de 24 V no tienen ESR de Geotab, por eso no hay umbral absoluto para ellos (marcados "Normal*" cuando no hay novedad): solo se detectan cambios y desviaciones frente a sus pares. (2) El cálculo por señales se calibró con muy pocos casos de baterías malas (3 vehículos con ESR < 30): úselo para priorizar revisión, no para decidir un cambio de batería. (3) Voltajes mostrados en voltios reales; internamente se normalizan a 12 V.',
      '* Normal en un 24 V significa "sin novedad detectable", no "batería comprobada".'
    ];
    lineas.forEach(function (t) { det.appendChild(crear('p', { margin: '8px 0 0 0', lineHeight: '1.45' }, t)); });
    return det;
  }

  return {
    initialize: function (freshApi, freshState, initializedCallback) {
      api = freshApi; state = freshState;
      var raiz = document.getElementById('validacionBateriasRoot');
      aplicarEstilo(raiz, { fontFamily: T.font, background: T.color.canvas, color: T.color.ink, colorScheme: 'dark', padding: '4px', boxSizing: 'border-box' });
      var enc = crearEncabezado('🔋', 'Validación de Baterías',
        'Estado del sistema eléctrico de la flota: ESR de Geotab y señales de arranque, con la fuente y la antigüedad de cada dato.');

      var barra = crear('div', { display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' });
      elementos.ciudadSel = crearSelect('Ciudad', [{ valor: '', etiqueta: 'Todas' }], '190px');
      elementos.sistemaSel = crearSelect('Sistema', [{ valor: '', etiqueta: 'Todos' }, { valor: '12', etiqueta: '12 V' }, { valor: '24', etiqueta: '24 V' }], '110px');
      elementos.estadoSel = crearSelect('Estado', [{ valor: '', etiqueta: 'Todos' }].concat(ORDEN_ESTADOS.map(function (e) { return { valor: e, etiqueta: e }; })), '130px');
      var campoBuscar = crear('div', { display: 'flex', flexDirection: 'column', gap: '4px' });
      campoBuscar.appendChild(crear('label', { fontSize: '0.75rem', color: T.color.muted, fontWeight: '600' }, 'Vehículo'));
      var inputBuscar = crear('input', { padding: '7px 10px', border: '1px solid ' + T.color.borderStrong, borderRadius: T.radius.sm, fontSize: '0.82rem', fontFamily: T.font, color: T.color.ink, width: '150px' });
      oscurecerControl(inputBuscar);
      [elementos.ciudadSel, elementos.sistemaSel, elementos.estadoSel].forEach(function (x) { oscurecerControl(x.select); });
      inputBuscar.type = 'text'; inputBuscar.placeholder = 'Buscar vehículo…';
      campoBuscar.appendChild(inputBuscar);
      elementos.ciudadSel.select.addEventListener('change', function () { filtros.ciudad = this.value; repintar(); });
      elementos.sistemaSel.select.addEventListener('change', function () { filtros.sistema = this.value; repintar(); });
      elementos.estadoSel.select.addEventListener('change', function () { filtros.estado = this.value; repintar(); });
      inputBuscar.addEventListener('input', function () { filtros.texto = this.value; repintar(); });

      elementos.botonActualizar = crearBoton('Actualizar', true);
      elementos.botonActualizar.style.color = '#04281C';   // texto oscuro sobre el verde (el blanco no se lee)
      aplicarEstilo(elementos.botonActualizar, { background: 'linear-gradient(180deg, #19E39A 0%, #00B873 100%)', border: '1px solid #19E39A', boxShadow: '0 0 18px rgba(0,208,132,0.45)', fontWeight: '700' });
      elementos.botonActualizar.addEventListener('click', cargar);
      var botonCsv = crearBoton('Descargar CSV', false), botonMsg = crearBoton('Copiar mensaje WhatsApp', false);
      botonCsv.addEventListener('click', function () {
        if (!datos) return;
        descargarArchivo('baterias_' + slug(filtros.ciudad || 'TODAS') + '_' + claveDia(datos.ahoraMs) + '.csv', construirCsv(filasFiltradas()), 'text/csv;charset=utf-8');
      });
      botonMsg.addEventListener('click', function () {
        if (!datos) return;
        var r = copiarTexto(construirMensaje(filasFiltradas()));
        Promise.resolve(r).then(function (ok) { botonMsg.textContent = ok ? 'Copiado ✓' : 'No se pudo copiar'; setTimeout(function () { botonMsg.textContent = 'Copiar mensaje WhatsApp'; }, 2500); });
      });
      [campoBuscar, elementos.ciudadSel.envoltorio, elementos.sistemaSel.envoltorio, elementos.estadoSel.envoltorio, elementos.botonActualizar, botonCsv, botonMsg].forEach(function (e) { barra.appendChild(e); });
      enc.appendChild(barra);
      elementos.estadoCarga = crear('div', { fontSize: '0.72rem', color: T.color.muted, marginTop: '10px' }, '');
      enc.appendChild(elementos.estadoCarga);
      raiz.appendChild(enc);

      // Principal (recuadros, detalle, tabla) y panel lateral (alertas, filtros rápidos); en pantallas angostas se apilan.
      var cuerpo = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '16px', padding: '16px 22px', alignItems: 'flex-start' });
      var principal = crear('div', { flex: '999 1 640px', minWidth: '0' });   // 999: se queda con el espacio sobrante
      elementos.kpis = crear('div', { display: 'flex', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' });
      principal.appendChild(elementos.kpis);
      elementos.detalle = crear('div', { display: 'none' });   // sobre la tabla: con 85 filas, abajo no se vería
      principal.appendChild(elementos.detalle);
      var panelTabla = crearPanel({ padding: '4px 0', overflow: 'hidden' });
      elementos.tabla = crear('div');
      panelTabla.appendChild(elementos.tabla);
      principal.appendChild(panelTabla);
      elementos.lateral = crear('div', { flex: '1 1 280px', minWidth: '240px', display: 'flex', flexDirection: 'column', gap: '16px' });
      cuerpo.appendChild(principal);
      cuerpo.appendChild(elementos.lateral);
      raiz.appendChild(cuerpo);
      raiz.appendChild(construirNotaMetodologia());

      ajustarAlturaRaiz();
      initializedCallback();
      cargar();
    },

    focus: function (freshApi, freshState) {
      api = freshApi; state = freshState;
      programarRefresco();
      window.addEventListener('resize', ajustarAlturaRaiz);
      ajustarAlturaRaiz();
      if (datos && Date.now() - datos.ahoraMs > REFRESCO_MS) cargar();
    },
    blur: function () { detenerRefresco(); window.removeEventListener('resize', ajustarAlturaRaiz); }
  };
