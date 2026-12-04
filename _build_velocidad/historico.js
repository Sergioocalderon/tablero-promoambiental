  // ============================================================================
  // PESTAÑA "Histórico por ciudad" (v1.20, 2026-12-04)
  //
  // Excesos de la regla V_VELOCIDAD MAYOR A 50 KM/H de hoy, 7 o 30 días:
  //   - resumen por ciudad;
  //   - tendencia por día (por hora si es hoy);
  //   - ranking de móviles;
  //   - lista de excesos.
  // El rango (baja/media/alta) sale del pico de cada exceso, que calcula aparte herramientas/picos_velocidad.py
  // (bot de GitHub) y guarda en Geotab como AddInData: el navegador no puede pedir ~1.900 velocidades al día. Lo que
  // el bot todavía no calculó (unos minutos de atraso) aparece como "sin rango", nunca como un valor inventado.
  // Va antes de la .parte.js en el armado: esa termina en `return`, y lo que venga después no se inicializa.
  // ============================================================================

  var ADDIN_ID_PICOS = 'aJAg3CGyPT42Jrc3f7QBPhw';   // el mismo de herramientas/picos_velocidad.py
  var DIAS_TRAMO = 5;                               // ~1.900 excesos/día: 5 días quedan lejos del tope de 50.000 por consulta
  var PERIODOS_HIST = [{ valor: '1', etiqueta: 'Hoy' }, { valor: '7', etiqueta: 'Últimos 7 días' }, { valor: '30', etiqueta: 'Últimos 30 días' }];
  var hist = { dias: 7, ciudad: '', datos: null, cargando: false, mostrar: 100, error: null };
  var elemHist = {};

  function isoHist(ms) { return new Date(ms).toISOString(); }

  // { desde, eventos: [{ id, v, desde, hasta, dur, pico }], truncado, sinPicos }. pico: número, null (sin lecturas) o
  // undefined (el bot aún no lo calcula).
  function cargarDatosHistorico(dias) {
    var ahora = Date.now(), DIA = 24 * MS_HORA;
    var desde = medianocheBogota(ahora) - (dias - 1) * DIA;
    var tramos = [], claves = [], t;
    for (t = desde; t < ahora; t += DIAS_TRAMO * DIA) tramos.push(['Get', { typeName: 'ExceptionEvent', resultsLimit: 50000,
      search: { ruleSearch: { id: ID_REGLA_VELOCIDAD }, fromDate: isoHist(t), toDate: isoHist(Math.min(t + DIAS_TRAMO * DIA, ahora)) } }]);
    for (t = desde; t < ahora; t += DIA) claves.push(claveDia(t));
    var porVehiculo = {};
    (alcance || []).forEach(function (v) { porVehiculo[v.id] = v; });
    return apiMultiCall(tramos).then(function (rs) {
      var eventos = {}, truncado = false;
      rs.forEach(function (lista) {
        if ((lista || []).length >= 50000) truncado = true;
        (lista || []).forEach(function (e) {
          var ini = Date.parse(e.activeFrom), fin = Date.parse(e.activeTo), v = porVehiculo[idDe(e.device)];
          // el día de un exceso es el de su inicio; los de vehículos fuera del alcance (dados de baja) no se muestran
          if (ini >= desde && v) eventos[e.id] = { id: e.id, v: v, desde: ini, hasta: fin, dur: isNaN(fin) ? null : (fin - ini) / 1000, pico: undefined };
        });
      });
      var lista = Object.keys(eventos).map(function (k) { return eventos[k]; }).sort(function (a, b) { return b.desde - a.desde; });
      return apiMultiCall(claves.map(function (d) {
        return ['Get', { typeName: 'AddInData', search: { addInId: ADDIN_ID_PICOS, whereClause: 'dia = "' + d + '"' } }];
      })).then(function (rs2) {
        rs2.forEach(function (registros) {
          (registros || []).forEach(function (r) {
            var det = typeof r.details === 'string' ? JSON.parse(r.details) : r.details;
            ((det && det.picos) || []).forEach(function (par) { if (eventos[par[0]]) eventos[par[0]].pico = par[1]; });
          });
        });
        return { desde: desde, eventos: lista, truncado: truncado, sinPicos: false };
      }, function (err) {
        console.error('Velocidad: no se pudieron leer los picos guardados:', err);
        return { desde: desde, eventos: lista, truncado: truncado, sinPicos: true };
      });
    });
  }

  function cargarHistorico() {
    if (hist.cargando || !alcance) return;
    hist.cargando = true; hist.error = null; hist.mostrar = 100;
    mensajeOscuro(elemHist.cuerpo, 'Leyendo los excesos de ' + (hist.dias === 1 ? 'hoy' : 'los últimos ' + hist.dias + ' días') + '…');
    cargarDatosHistorico(hist.dias).then(function (d) { hist.datos = d; }, function (err) {
      console.error('Velocidad (histórico):', err); hist.error = describirError(err);
    }).then(function () { hist.cargando = false; pintarHistorico(); });
  }

  function nivelDePico(p) {
    if (p === null || p === undefined) return 0;
    var s = severidadDe(p);
    return s ? s.nivel : 1;   // la regla disparó sobre 50 km/h: un pico leído por debajo cuenta como baja
  }
  function conteo() { return { total: 0, 1: 0, 2: 0, 3: 0, 0: 0, max: null, seg: 0, ultimo: null }; }
  function sumarA(c, e) {
    c.total++; c[nivelDePico(e.pico)]++;
    if (typeof e.pico === 'number' && (c.max === null || e.pico > c.max)) c.max = e.pico;
    if (e.dur) c.seg += e.dur;
    if (c.ultimo === null || e.desde > c.ultimo) c.ultimo = e.desde;
  }
  function fmtTiempo(s) {
    var m = Math.round(s / 60);
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }
  function pildoraRango(nivel, n) {
    if (!nivel) return crear('span', { fontSize: '0.78rem', color: D.faint }, 'sin rango');
    return pildora(NOMBRE_SEVERIDAD[nivel] + (n === undefined ? '' : ': ' + n), COLOR_SEV[nivel], RELLENO_SEV[nivel]);
  }

  function tablaHist(columnas, filas, derecha, altoMax) {
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem', fontFamily: T.font });
    var cab = crear('tr');
    columnas.forEach(function (t, i) {
      cab.appendChild(crear('th', { position: 'sticky', top: '0', padding: '10px 14px', textAlign: derecha[i] ? 'right' : 'left', fontSize: '0.72rem', fontWeight: '700', color: D.muted,
        textTransform: 'uppercase', letterSpacing: '0.04em', background: D.panelSoft, borderBottom: '1px solid ' + D.border, whiteSpace: 'nowrap' }, t));
    });
    var thead = crear('thead'); thead.appendChild(cab); tabla.appendChild(thead);
    var cuerpo = crear('tbody');
    filas.forEach(function (celdas) {
      var tr = crear('tr', { borderTop: '1px solid ' + D.borde2 });
      celdas.forEach(function (c, i) {
        var td = crear('td', { padding: '8px 14px', color: D.textSoft, textAlign: derecha[i] ? 'right' : 'left', verticalAlign: 'middle', whiteSpace: 'nowrap' });
        if (c && c.nodeType) td.appendChild(c); else td.textContent = c;
        tr.appendChild(td);
      });
      cuerpo.appendChild(tr);
    });
    tabla.appendChild(cuerpo);
    var marco = crear('div', { border: '1px solid ' + D.border, borderRadius: '10px', overflow: 'auto', maxHeight: altoMax || 'none', background: D.panel, boxShadow: '0 4px 18px rgba(0,0,0,0.25)' });
    marco.appendChild(tabla);
    return marco;
  }

  // Mapa de un exceso pasado: posición GPS al inicio del exceso (se consulta al hacer clic).
  function botonMapaExceso(e) {
    var b = crear('button', { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', borderRadius: '8px',
      background: D.panelSoft, border: '1px solid ' + D.border, cursor: 'pointer' });
    b.type = 'button';
    b.title = 'Ver dónde empezó el exceso';
    b.setAttribute('aria-label', 'Ver en el mapa dónde empezó el exceso de ' + e.v.nombre);
    b.appendChild(crearIcono('mapa', '16px', D.verde));
    b.addEventListener('click', function () {
      var ventana = window.open('', '_blank');   // se abre en el clic: si se abre después de la consulta, el navegador la bloquea
      apiCall('Get', { typeName: 'LogRecord', resultsLimit: 5, search: { deviceSearch: { id: e.v.id }, fromDate: isoHist(e.desde - 60000), toDate: isoHist(e.desde + 120000) } })
        .then(function (lr) {
          var p = (lr || []).filter(function (x) { return x.latitude || x.longitude; })[0];
          if (!p) { if (ventana) ventana.close(); alert('Geotab no tiene posición GPS de ese momento.'); return; }
          var url = 'https://www.google.com/maps/search/?api=1&query=' + p.latitude + ',' + p.longitude;
          if (ventana) ventana.location.href = url; else window.open(url, '_blank');
        }, function (err) { if (ventana) ventana.close(); alert('No se pudo leer la posición: ' + describirError(err)); });
    });
    return b;
  }

  // Ranking de móviles (también lo usa la pestaña En vivo): alta, luego media, luego total.
  function rankingDe(eventos) {
    var porMovil = {};
    eventos.forEach(function (e) { var c = porMovil[e.v.id] = porMovil[e.v.id] || { v: e.v, c: conteo() }; sumarA(c.c, e); });
    return Object.keys(porMovil).map(function (id) { return porMovil[id]; })
      .sort(function (a, b) { return (b.c[3] - a.c[3]) || (b.c[2] - a.c[2]) || (b.c.total - a.c.total); });
  }
  function tablaRanking(ranking) {
    return tablaHist(['#', 'Móvil', 'Ciudad', 'Excesos', 'Baja', 'Media', 'Alta', 'Sin rango', 'Vel. máx.', 'Tiempo sobre 50', 'Último'],
      ranking.map(function (r, i) {
        var x = r.c;
        return [String(i + 1), crear('span', { color: D.azul, fontWeight: '700' }, r.v.nombre), r.v.ciudad, String(x.total), String(x[1]), String(x[2]),
          crear('span', { color: x[3] ? D.rojoTxt : D.textSoft, fontWeight: x[3] ? '700' : '400' }, String(x[3])), String(x[0]),
          x.max === null ? '—' : x.max + ' km/h', fmtTiempo(x.seg), fmtFecha(x.ultimo)];
      }), [true, false, false, true, true, true, true, true, true, true, false]);
  }

  function seccionHist(titulo, nota) {
    var s = crear('div', { display: 'flex', flexDirection: 'column', gap: '10px' });
    s.appendChild(crear('h2', { margin: '6px 0 0', fontSize: '1.25rem', fontWeight: '800', color: D.text }, titulo));
    if (nota) s.appendChild(crear('div', { fontSize: '0.8rem', color: D.muted, marginTop: '-6px' }, nota));
    return s;
  }

  function pintarHistorico() {
    var cont = vaciar(elemHist.cuerpo);
    if (hist.error) { mensajeOscuro(cont, 'No se pudo cargar el histórico', hist.error, D.rojo); return; }
    if (!hist.datos) return;
    var d = hist.datos;
    var visibles = d.eventos.filter(function (e) { return enFiltroGrupos(e.v.ancestros); });
    var filtrados = visibles.filter(function (e) { return !hist.ciudad || e.v.ciudad === hist.ciudad; });

    var avisos = [];
    if (d.truncado) avisos.push('⚠ Se llegó al tope de 50.000 excesos por consulta: puede faltar información.');
    if (d.sinPicos) avisos.push('⚠ No se pudieron leer los rangos guardados: todos salen "sin rango".');
    var t = conteo();
    filtrados.forEach(function (e) { sumarA(t, e); });
    if (t[0]) avisos.push(t[0] + ' exceso(s) aún sin rango: el bot calcula la velocidad máxima unos minutos después de que el exceso termina.');
    avisos.forEach(function (a) { cont.appendChild(crear('div', { fontSize: '0.82rem', color: a.charAt(0) === '⚠' ? D.rojoTxt : D.muted }, a)); });

    var kpis = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px' });
    kpis.appendChild(kpi(String(t.total), 'Excesos' + (hist.ciudad ? ' · ' + hist.ciudad : ''), 'azul', 'velocimetro'));
    kpis.appendChild(kpi(String(t[1]), 'Baja (50-60 km/h)', 'amarillo', 'triangulo', D.amarillo));
    kpis.appendChild(kpi(String(t[2]), 'Media (60-70 km/h)', 'amarillo', 'triangulo', D.naranja));
    kpis.appendChild(kpi(String(t[3]), 'Alta (70+ km/h)', 'rojo', 'triangulo', D.rojoTxt));
    cont.appendChild(kpis);

    // 1. Resumen por ciudad (clic = filtrar)
    var porCiudad = {};
    visibles.forEach(function (e) { sumarA(porCiudad[e.v.ciudad] = porCiudad[e.v.ciudad] || conteo(), e); });
    var s1 = seccionHist('Resumen por ciudad', 'Clic en una ciudad para ver solo esa; otro clic la quita.');
    var rejilla = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))', gap: '12px' });
    Object.keys(porCiudad).sort(function (a, b) { return porCiudad[b].total - porCiudad[a].total; }).forEach(function (c) {
      var x = porCiudad[c], elegida = hist.ciudad === c;
      var tarjeta = crear('button', { textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '8px', padding: '14px 16px', borderRadius: '12px', cursor: 'pointer',
        fontFamily: T.font, background: D.panel, color: D.text, border: '2px solid ' + (elegida ? D.verde : D.border) });
      tarjeta.type = 'button';
      tarjeta.setAttribute('aria-pressed', elegida ? 'true' : 'false');
      tarjeta.appendChild(crear('div', { fontWeight: '800', fontSize: '1rem' }, c));
      tarjeta.appendChild(numeroTabular(crear('div', { fontSize: '1.6rem', fontWeight: '800' }, x.total + (x.total === 1 ? ' exceso' : ' excesos'))));
      var p = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
      [1, 2, 3].forEach(function (n) { p.appendChild(pildoraRango(n, x[n])); });
      tarjeta.appendChild(p);
      tarjeta.addEventListener('click', function () { hist.ciudad = elegida ? '' : c; elemHist.selCiudad.select.value = hist.ciudad; pintarHistorico(); });
      rejilla.appendChild(tarjeta);
    });
    if (!visibles.length) rejilla.appendChild(crear('div', { color: D.muted, fontSize: '0.9rem' }, 'Sin excesos en el periodo.'));
    s1.appendChild(rejilla);
    cont.appendChild(s1);

    // 2. Tendencia: por hora si es hoy, por día si no
    var porHora = hist.dias === 1, cubetas = {}, orden = [], k;
    if (porHora) for (k = 0; k < 24; k++) orden.push(String(k));
    else for (k = d.desde; k < Date.now(); k += 24 * MS_HORA) orden.push(claveDia(k));
    orden.forEach(function (c) { cubetas[c] = conteo(); });
    filtrados.forEach(function (e) {
      var c = porHora ? String(partesBogota(e.desde).h) : claveDia(e.desde);
      if (cubetas[c]) sumarA(cubetas[c], e);
    });
    var maximo = orden.reduce(function (m, c) { return Math.max(m, cubetas[c].total); }, 0) || 1;
    var s2 = seccionHist('Tendencia ' + (porHora ? 'por hora de hoy' : 'por día'), 'Cada barra apila baja, media, alta y, en gris, sin rango.');
    var barras = crear('div', { display: 'flex', alignItems: 'flex-end', gap: orden.length > 24 ? '3px' : '6px', height: '180px', padding: '12px', background: D.panel,
      border: '1px solid ' + D.border, borderRadius: '10px', overflowX: 'auto' });
    orden.forEach(function (c) {
      var x = cubetas[c], col = crear('div', { flex: '1 0 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', height: '100%', justifyContent: 'flex-end' });
      var pila = crear('div', { width: '100%', display: 'flex', flexDirection: 'column-reverse', height: Math.round(x.total / maximo * 130) + 'px', borderRadius: '4px 4px 0 0', overflow: 'hidden' });
      [[1, COLOR_SEV[1]], [2, COLOR_SEV[2]], [3, COLOR_SEV[3]], [0, D.faint]].forEach(function (z) {
        if (x[z[0]]) pila.appendChild(crear('div', { flex: x[z[0]] + ' 0 0', background: z[1] }));
      });
      var etiqueta = porHora ? c + 'h' : c.slice(8) + '-' + MESES[Number(c.slice(5, 7)) - 1];
      col.title = etiqueta + ': ' + x.total + ' excesos · baja ' + x[1] + ' · media ' + x[2] + ' · alta ' + x[3] + (x[0] ? ' · sin rango ' + x[0] : '');
      col.appendChild(numeroTabular(crear('div', { fontSize: '0.68rem', color: D.muted }, x.total ? String(x.total) : '')));
      col.appendChild(pila);
      col.appendChild(crear('div', { fontSize: '0.66rem', color: D.faint, whiteSpace: 'nowrap' }, orden.length > 14 && !porHora ? c.slice(8) : etiqueta));
      barras.appendChild(col);
    });
    s2.appendChild(barras);
    cont.appendChild(s2);

    // 3. Ranking de móviles
    var s3 = seccionHist('Ranking de móviles', 'Primero los que tienen más excesos en alta, luego en media y luego el total.');
    s3.appendChild(tablaRanking(rankingDe(filtrados)));
    cont.appendChild(s3);

    // 4. Lista de excesos, el más reciente primero
    var s4 = seccionHist('Lista de excesos', 'Vel. máx. = velocidad del motor más alta durante el exceso. El mapa muestra dónde empezó.');
    s4.appendChild(tablaHist(['Inicio', 'Móvil', 'Ciudad', 'Duración', 'Vel. máx.', 'Rango', 'Mapa'],
      filtrados.slice(0, hist.mostrar).map(function (e) {
        var n = nivelDePico(e.pico);
        return [fmtFecha(e.desde), crear('span', { color: D.azul, fontWeight: '700' }, e.v.nombre), e.v.ciudad, e.dur === null ? '—' : fmtDuracion(e.dur),
          typeof e.pico === 'number' ? numeroTabular(crear('span', { color: COLOR_SEV[n], fontWeight: '700' }, e.pico + ' km/h')) : '—',
          pildoraRango(n), botonMapaExceso(e)];
      }), [false, false, false, true, true, false, true], '620px'));
    if (filtrados.length > hist.mostrar) {
      var mas = crear('button', { alignSelf: 'center', padding: '10px 18px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font, fontWeight: '600',
        background: D.panelSoft, color: D.text, border: '1px solid ' + D.border }, 'Mostrar 100 más (' + (filtrados.length - hist.mostrar) + ' restantes)');
      mas.type = 'button';
      mas.addEventListener('click', function () { hist.mostrar += 100; pintarHistorico(); });
      s4.appendChild(mas);
    }
    cont.appendChild(s4);
  }

  // Barra y contenedor de la pestaña (se arma una vez, en construirPantalla).
  function construirHistorico(contenedor) {
    var barra = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'stretch' });
    var selPeriodo = selectOscuro('Periodo', PERIODOS_HIST, '180px');
    selPeriodo.select.value = String(hist.dias);
    selPeriodo.select.addEventListener('change', function () { hist.dias = Number(selPeriodo.select.value); cargarHistorico(); });
    elemHist.selCiudad = selectOscuro('Ciudad o empresa', [{ valor: '', etiqueta: 'Todas' }]);
    elemHist.selCiudad.select.addEventListener('change', function () { hist.ciudad = elemHist.selCiudad.select.value; pintarHistorico(); });
    var recargar = crear('button', { padding: '12px 20px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font, fontSize: '0.95rem', fontWeight: '600',
      border: '1px solid ' + D.border, background: D.panelSoft, color: D.text }, 'Volver a cargar');
    recargar.type = 'button';
    recargar.addEventListener('click', cargarHistorico);
    [selPeriodo.envoltorio, elemHist.selCiudad.envoltorio, recargar].forEach(function (e) { barra.appendChild(e); });
    contenedor.appendChild(barra);
    elemHist.cuerpo = crear('div', { display: 'flex', flexDirection: 'column', gap: '16px' });
    contenedor.appendChild(elemHist.cuerpo);
  }

  // Al abrir la pestaña: ciudades del alcance en el selector y carga si aún no hay datos.
  function abrirHistorico() {
    if (!alcance) return;
    var ciudades = {};
    alcance.forEach(function (v) { ciudades[v.ciudad] = true; });
    elemHist.selCiudad.cargar([{ valor: '', etiqueta: 'Todas' }].concat(Object.keys(ciudades).sort().map(function (c) { return { valor: c, etiqueta: c }; })), hist.ciudad);
    if (!hist.datos && !hist.cargando) cargarHistorico();
  }

  // --- Ranking de hoy en la pestaña En vivo (v1.21) ---------------------------------------
  // Los mismos datos del histórico de hoy, recargados cada RANKING_VIVO_MS (no en cada refresco de 15 s).
  var RANKING_VIVO_MS = 5 * 60000, TOP_VIVO = 10;
  var rankingHoy = { datos: null, t: 0, cargando: false };

  function refrescarRankingVivo() {
    if (rankingHoy.cargando || !alcance || Date.now() - rankingHoy.t < RANKING_VIVO_MS) return;
    rankingHoy.cargando = true;
    cargarDatosHistorico(1).then(function (d) { rankingHoy.datos = d; }, function (err) {
      console.error('Velocidad (ranking de hoy):', err);
    }).then(function () { rankingHoy.t = Date.now(); rankingHoy.cargando = false; pintarRankingVivo(); });
  }

  function pintarRankingVivo() {
    var cont = vaciar(elementos.ranking);
    if (!rankingHoy.datos) return;
    var eventos = rankingHoy.datos.eventos.filter(function (e) { return enFiltroGrupos(e.v.ancestros) && (!filtros.ciudad || e.v.ciudad === filtros.ciudad); });
    var ranking = rankingDe(eventos), h = new Date(rankingHoy.t);
    cont.appendChild(tituloSeccion('RANKING DE HOY', D.text, null, 'velocimetro'));
    cont.appendChild(crear('div', { fontSize: '0.82rem', color: D.muted, margin: '4px 0 10px' },
      (ranking.length > TOP_VIVO ? 'Los ' + TOP_VIVO + ' móviles' : 'Móviles') + ' con más excesos hoy' + (filtros.ciudad ? ' en ' + filtros.ciudad : '') +
      ': primero los de más altas, luego medias y luego el total. Se actualiza cada 5 min (última: ' + pad2(h.getHours()) + ':' + pad2(h.getMinutes()) +
      '). El rango aparece unos minutos después de que termina cada exceso. Lista completa en la pestaña Histórico por ciudad.'));
    if (!ranking.length) { cont.appendChild(crear('div', { fontSize: '0.9rem', color: D.textSoft }, 'Sin excesos hoy.')); return; }
    cont.appendChild(tablaRanking(ranking.slice(0, TOP_VIVO)));
  }
