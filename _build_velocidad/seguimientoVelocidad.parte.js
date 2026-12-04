
  // ============================================================================
  // PANTALLA: Seguimiento de Velocidad (en vivo, con alarma en pantalla), tema oscuro
  //
  // Lo primero que se ve son las alarmas (quién va sobre el límite y qué tan grave). Cada una lleva un
  // medidor que dibuja los criterios de la regla (50/60/70 km/h), la velocidad actual y el pico, y un
  // botón para ver dónde está. Lo demás queda plegado. Los criterios y la lógica no cambian (logica.js).
  // ============================================================================

  var REFRESCO_MS = 15 * 1000;
  var elementos = {};
  var alcance = null;                   // vehículos de la flota (se carga una vez)
  var datos = null;                     // { ahora, lecturas, info, truncado }
  var filtros = { ciudad: '' };
  var abiertos = { mov: false, quietos: false };   // los <details> se vuelven a dibujar cada refresco: se recuerda cuáles estaban abiertos
  var nivelSonar = 2;                   // suena desde esta severidad (1 baja, 2 media, 3 alta)
  var sonidoActivo = false, audioCtx = null;
  var alarmados = {};                   // id -> nivel de la alarma en el refresco anterior
  var cargando = false, temporizador = null;
  var REDUCIR_MOVIMIENTO = false;
  try { REDUCIR_MOVIMIENTO = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* sin matchMedia */ }

  // Azul marino del diseño de Seguimiento de Temperatura v1.9 (el usuario lo eligió como estándar el 2026-12-02)
  var D = {
    bg: '#0D1526', panel: '#152036', panelSoft: '#1C2A44', plegable: '#1C2A44', border: '#2A3A57', borde2: '#22304A',
    text: '#F1F5F9', textSoft: '#CBD5E1', muted: '#94A3B8', faint: '#64748B',
    verde: '#00D084', rojo: '#FF4D4F', rojoTxt: '#FF8587', naranja: '#FB923C', amarillo: '#FACC15', azul: '#4EA8FF'
  };
  // Tono de cada tarjeta KPI: [r,g,b] para el degradado, el borde y el brillo
  var TONO = { verde: [0, 208, 132], gris: [148, 163, 184], azul: [78, 168, 255], rojo: [255, 77, 79], amarillo: [250, 204, 21] };
  function rgba(t, a) { return 'rgba(' + TONO[t].join(',') + ',' + a + ')'; }
  var ORDEN_ESTADO = { ALARMA: 0, SOBRE: 1, NORMAL: 2, DETENIDO: 3, SIN_SENAL: 4 };
  var COLOR_SEV = { 1: D.amarillo, 2: D.naranja, 3: D.rojo };          // borde, velocidad y zona del medidor
  var RELLENO_SEV = { 1: '#A16207', 2: '#C2570C', 3: '#B3262B' };      // píldora rellena (texto blanco, contraste suficiente)
  var NOMBRE_SEVERIDAD = { 1: 'Baja', 2: 'Media', 3: 'Alta' };

  var ICONOS = {
    reloj: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    actualizar: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    campana: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    campanaOff: '<path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M18.63 13A17.89 17.89 0 0 1 18 8"/><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.33-5"/><line x1="1" y1="1" x2="23" y2="23"/>',
    pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    chevron: '<polyline points="9 18 15 12 9 6"/>',
    mapa: '<polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/>',
    triangulo: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    velocimetro: '<path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    camion: '<rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
    sinSenal: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.58 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>'
  };
  function crearIcono(nombre, lado, color) {
    var el = crear('span', { display: 'inline-flex', width: lado, height: lado, flex: 'none' });
    if (color) el.style.color = color;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONOS[nombre] + '</svg>';
    return el;
  }

  function fmtDuracion(s) {
    if (s < 60) return Math.round(s) + ' s';
    var m = Math.floor(s / 60);
    return m + ' min ' + Math.round(s - m * 60) + ' s';
  }
  function fmtKmh(x) { return (x === null || x === undefined || isNaN(x)) ? '—' : String(Math.round(x)); }
  function numeroTabular(el) { el.style.fontVariantNumeric = 'tabular-nums'; return el; }

  // --- Evaluación de la flota -------------------------------------------------------
  function construirFilas() {
    return alcance.map(function (v) {
      var ev = evaluarVelocidad(datos.lecturas[v.id], datos.ahora);
      if (ev.estado === 'SIN_LECTURA') {
        // Sin velocidad del motor reciente: si el equipo sí comunica, el vehículo está sin movimiento; si no, no hay señal.
        var inf = datos.info[v.id];
        ev.estado = inf && inf.comunica && (datos.ahora - inf.t) < 10 * 60000 ? 'DETENIDO' : 'SIN_SENAL';
      }
      return { v: v, ev: ev };
    }).sort(function (a, b) {
      var d = ORDEN_ESTADO[a.ev.estado] - ORDEN_ESTADO[b.ev.estado];
      if (d) return d;
      if (a.ev.estado === 'ALARMA') { var n = b.ev.severidad.nivel - a.ev.severidad.nivel;
        if (n) return n; }
      return (b.ev.velocidad || 0) - (a.ev.velocidad || 0);
    });
  }

  // --- Sonido (WebAudio, sin archivos; el navegador exige un clic previo) --------------
  function pitar() {
    if (!sonidoActivo || !audioCtx) return;
    try {
      [0, 0.28, 0.56].forEach(function (d) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.05;   // pitido a un tercio (2026-12-02): que la voz de Dora se oiga por encima
        o.connect(g); g.connect(audioCtx.destination);
        o.start(audioCtx.currentTime + d); o.stop(audioCtx.currentTime + d + 0.18);
      });
    } catch (e) { /* sin audio: la alarma sigue visible */ }
  }

  // Cuadro con icono (como la campana de Temperatura); el texto va en el título y en aria-label
  function pintarBotonSonido() {
    var b = vaciar(elementos.botonSonido);
    b.title = sonidoActivo ? 'Sonido activado (clic para silenciar)' : 'Sonido apagado (clic para activar)';
    b.setAttribute('aria-label', b.title);
    b.appendChild(crearIcono(sonidoActivo ? 'campana' : 'campanaOff', '22px', sonidoActivo ? D.verde : D.amarillo));
    b.style.background = sonidoActivo ? 'rgba(0,208,132,0.14)' : D.panel;
    b.style.borderColor = sonidoActivo ? 'rgba(0,208,132,0.55)' : 'rgba(250,204,21,0.55)';
  }

  function alternarSonido() {
    if (sonidoActivo) { sonidoActivo = false; }
    else {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        sonidoActivo = true;
        alarmados = {};                   // al activar, el próximo refresco anuncia lo que YA está en alarma (antes callaba)
        prepararVoz();                  // este clic también habilita la voz del navegador
        pitar();                          // prueba: si no se oye, el navegador o el equipo lo están bloqueando
      } catch (e) { sonidoActivo = false; }
    }
    pintarBotonSonido();
  }

  // Suena solo cuando un vehículo ENTRA en alarma (o sube de severidad), no en cada refresco.
  function revisarSonido(filas) {
    var ahora = {}, dichos = [];
    filas.forEach(function (f) {
      if (f.ev.estado !== 'ALARMA') return;
      var nivel = f.ev.severidad.nivel;
      ahora[f.v.id] = nivel;
      // se vigila toda la flota, pero solo suena la ciudad elegida (2026-12-01, pedido del usuario)
      if ((alarmados[f.v.id] || 0) < nivel && nivel >= nivelSonar && (!filtros.ciudad || f.v.ciudad === filtros.ciudad) && enFiltroGrupos(f.v.ancestros))
        // misma frase que graba herramientas/grabar_voz_dora.py (frases_velocidad): la clave elige el audio de Dora
        // y una segunda oración con la velocidad de ahora (el número grande de la tarjeta)
        dichos.push([{ texto: movilHablado(f.v.nombre) + ', exceso de velocidad, severidad ' + NOMBRE_SEVERIDAD[nivel].toLowerCase() + '.',
          clave: claveMovil(f.v.nombre) + '|' + nivel },
          { texto: 'Va a ' + Math.round(f.ev.velocidad) + ' kilómetros por hora.', clave: 'kmh|' + Math.round(f.ev.velocidad) }]);
        // v1.19: "lleva N excesos hoy" ya no se dice; va en la tarjeta separado por rango (filaExcesosHoy)
    });
    alarmados = ahora;
    if (dichos.length && sonidoActivo) { pitar(); hablar(frasesParaDecir(dichos), 1000); }   // la voz después de los 3 pitidos (~0,75 s)
  }

  // --- Medidor: la escala dibuja los criterios de la regla ------------------------------
  // Gris hasta 50 km/h; desde ahí baja (amarillo), media (naranja) y alta (rojo). Marcador blanco = velocidad ahora;
  // marcador tenue = pico de la racha.
  function crearMedidor(velocidad, pico) {
    var tope = Math.max(90, Math.ceil(((pico || velocidad) + 5) / 10) * 10);
    function pct(v) { return Math.max(0, Math.min(100, v / tope * 100)); }
    var caja = crear('div', { position: 'relative', height: '38px', width: '100%' });
    caja.setAttribute('role', 'img');
    caja.setAttribute('aria-label', fmtKmh(velocidad) + ' km/h' + (pico > velocidad + 0.5 ? ', pico de ' + fmtKmh(pico) + ' km/h' : '') +
      '. Zonas: baja desde ' + LIMITE_KMH + ', media desde 60 y alta desde 70 km/h.');
    var pista = crear('div', { position: 'absolute', left: '0', right: '0', top: '9px', height: '10px', borderRadius: '5px', overflow: 'hidden', background: D.border });
    [[LIMITE_KMH, 60, 1], [60, 70, 2], [70, tope, 3]].forEach(function (z) {
      pista.appendChild(crear('div', { position: 'absolute', top: '0', bottom: '0', left: pct(z[0]) + '%', width: (pct(z[1]) - pct(z[0])) + '%', background: COLOR_SEV[z[2]] }));
    });
    caja.appendChild(pista);
    [LIMITE_KMH, 60, 70].forEach(function (v) {
      caja.appendChild(numeroTabular(crear('div', { position: 'absolute', left: pct(v) + '%', top: '23px', transform: 'translateX(-50%)', fontSize: '0.7rem', color: D.muted }, String(v))));
    });
    if (pico && pico > velocidad + 0.5) {
      var m = crear('div', { position: 'absolute', left: pct(pico) + '%', top: '5px', width: '3px', height: '18px', marginLeft: '-1px', borderRadius: '2px', background: D.muted });
      m.title = 'Pico de ' + fmtKmh(pico) + ' km/h';
      caja.appendChild(m);
    }
    caja.appendChild(crear('div', { position: 'absolute', left: pct(velocidad) + '%', top: '3px', width: '5px', height: '22px', marginLeft: '-2px', borderRadius: '3px', background: '#F8FAFC', boxShadow: '0 0 0 2px ' + D.panel }));
    return caja;
  }

  function puntoPulso(color) {
    var p = crear('span', { display: 'inline-block', width: '9px', height: '9px', borderRadius: '50%', background: color, flex: '0 0 auto' });
    if (!REDUCIR_MOVIMIENTO && typeof p.animate === 'function') {
      p.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0.35, transform: 'scale(1.5)' }], { duration: 900, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
    }
    return p;
  }

  function pildora(texto, borde, relleno) {
    return crear('span', {
      display: 'inline-block', padding: '4px 12px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: '600', whiteSpace: 'nowrap',
      border: '1px solid ' + borde, background: relleno || 'transparent', color: relleno ? '#FFFFFF' : borde
    }, texto);
  }

  // Botón "Mapa": abre la última posición del vehículo (la que informa Geotab) en una pestaña nueva.
  function posicionDe(f) {
    var inf = datos.info[f.v.id];
    return inf && typeof inf.lat === 'number' && typeof inf.lon === 'number' && !(inf.lat === 0 && inf.lon === 0) ? inf : null;
  }
  function enlazarMapa(a, inf) {
    a.href = 'https://www.google.com/maps/search/?api=1&query=' + inf.lat + ',' + inf.lon;
    a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.title = 'Ver en el mapa: última posición reportada hace ' + fmtDuracion((datos.ahora - inf.t) / 1000);
  }
  function botonMapa(f) {
    var inf = posicionDe(f), hayPosicion = !!inf;
    var a = crear('a', {
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '10px', borderRadius: '8px', textDecoration: 'none',
      background: D.panelSoft, color: hayPosicion ? D.text : D.faint, fontSize: '0.88rem', fontWeight: '600', border: '1px solid ' + D.border
    });
    a.appendChild(crearIcono(hayPosicion ? 'mapa' : 'pin', '16px', hayPosicion ? D.text : D.faint));
    a.appendChild(crear('span', {}, hayPosicion ? 'Ver Mapa' : 'Sin posición'));
    if (hayPosicion) enlazarMapa(a, inf);
    return a;
  }
  // Botón chico (solo ícono) para las tablas.
  function botonMapaChico(f) {
    var inf = posicionDe(f);
    var a = crear('a', { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '34px', height: '34px', borderRadius: '8px',
      background: D.panelSoft, border: '1px solid ' + D.border, textDecoration: 'none' });
    a.appendChild(crearIcono('mapa', '17px', inf ? D.verde : D.faint));
    if (inf) enlazarMapa(a, inf); else a.title = 'Sin posición reportada';
    a.setAttribute('aria-label', inf ? 'Ver ' + f.v.nombre + ' en el mapa' : 'Sin posición');
    return a;
  }
  function haceTexto(t) { return t === null || t === undefined ? 'Sin lectura' : 'Hace ' + fmtDuracion((datos.ahora - t) / 1000); }

  // --- Zona principal: las alarmas ---------------------------------------------------------
  function tarjetaAlarma(f) {
    var ev = f.ev, nivel = ev.severidad.nivel, color = COLOR_SEV[nivel];
    var tarjeta = crear('div', {
      display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px 18px', borderRadius: '14px', background: D.panel,
      border: '2px solid ' + color, boxShadow: '0 0 0 1px ' + color + '33, 0 0 22px ' + color + '40'
    });

    var arriba = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '8px 18px', justifyContent: 'space-between', alignItems: 'flex-start' });
    var izq = crear('div', { flex: '1 1 200px', minWidth: '140px' });
    var sev = crear('div', { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', color: D.muted });
    sev.appendChild(puntoPulso(color));
    sev.appendChild(crear('span', {}, 'Severidad ' + NOMBRE_SEVERIDAD[nivel]));
    if (nivel === 3) sev.appendChild(crear('span', { fontSize: '0.95rem' }, '🚨'));
    else sev.appendChild(crearIcono('triangulo', '15px', color));
    izq.appendChild(sev);
    izq.appendChild(crear('div', { fontSize: '1.3rem', fontWeight: '800', color: D.text, marginTop: '4px', letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, f.v.nombre));
    izq.lastChild.title = f.v.nombre;
    izq.appendChild(crear('div', { fontSize: '0.88rem', color: D.muted, marginTop: '1px' }, f.v.ciudad));
    arriba.appendChild(izq);

    var der = crear('div', { flex: '1 1 170px', minWidth: '150px', maxWidth: '300px' });   // 200 + 170 + hueco caben en la tarjeta de 400 px
    var velocidad = numeroTabular(crear('div', { textAlign: 'right', color: color, lineHeight: '1', marginBottom: '6px' }));
    velocidad.appendChild(crear('span', { fontSize: '2.3rem', fontWeight: '800', letterSpacing: '-0.02em' }, fmtKmh(ev.velocidad)));
    velocidad.appendChild(crear('span', { fontSize: '1.1rem', fontWeight: '700', marginLeft: '5px' }, 'km/h'));
    der.appendChild(velocidad);
    der.appendChild(crearMedidor(ev.velocidad, ev.pico));
    arriba.appendChild(der);
    tarjeta.appendChild(arriba);

    var pildoras = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '8px' });
    pildoras.appendChild(pildora('Pico de ' + fmtKmh(ev.pico) + ' km/h', color));
    pildoras.appendChild(pildora((ev.desdeAntesDeVentana ? 'Lleva al menos ' : 'Lleva ') + fmtDuracion(ev.duracionS) + ' sobre el límite', RELLENO_SEV[nivel], RELLENO_SEV[nivel]));
    pildoras.appendChild(crear('span', { alignSelf: 'center', fontSize: '0.78rem', color: D.muted }, 'Lectura hace ' + fmtDuracion((datos.ahora - ev.t) / 1000)));
    tarjeta.appendChild(pildoras);
    var hoy = filaExcesosHoy(f);
    if (hoy) tarjeta.appendChild(hoy);

    tarjeta.appendChild(botonMapa(f));
    return tarjeta;
  }

  // v1.19 (pedido del usuario): excesos de hoy por rango, contando el de ahora. "Sin rango" = aún no se leyó su pico.
  function filaExcesosHoy(f) {
    var r = excesosHoyPorRango(f.v.id, f.ev.desde, f.ev.pico);
    if (!r) return null;
    var fila = crear('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', paddingTop: '10px', borderTop: '1px solid ' + D.border });
    fila.appendChild(crear('span', { fontSize: '0.82rem', fontWeight: '700', color: D.textSoft, marginRight: '2px' },
      'Hoy: ' + r.total + (r.total === 1 ? ' exceso' : ' excesos')));
    [[1, '50-60'], [2, '60-70'], [3, '70+']].forEach(function (x) {
      var p = pildora(NOMBRE_SEVERIDAD[x[0]] + ' (' + x[1] + ' km/h): ' + r[x[0]], COLOR_SEV[x[0]], r[x[0]] ? RELLENO_SEV[x[0]] : null);
      if (!r[x[0]]) p.style.opacity = '0.55';
      fila.appendChild(p);
    });
    if (r.sinDato) fila.appendChild(crear('span', { fontSize: '0.75rem', color: D.muted }, r.sinDato + ' sin rango todavía'));
    return fila;
  }

  // detalle: pastilla ámbar al lado del título (p. ej. "En alerta").
  function tituloSeccion(texto, color, detalle, icono) {
    var t = crear('h2', { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px', margin: '0', fontSize: '1.7rem', fontWeight: '800', color: color, letterSpacing: '0.005em' });
    if (icono) t.appendChild(crearIcono(icono, '26px', color));
    t.appendChild(crear('span', {}, texto));
    if (detalle) t.appendChild(crear('span', { fontSize: '0.95rem', fontWeight: '700', color: D.amarillo, background: 'rgba(250,204,21,0.12)', border: '1px solid ' + D.amarillo, borderRadius: '999px', padding: '3px 12px', letterSpacing: '0' }, detalle));
    return t;
  }

  function pintarAlarmas(filas) {
    var cont = vaciar(elementos.alarmas);
    var alarmas = filas.filter(function (f) { return f.ev.estado === 'ALARMA'; });
    if (alarmas.length) {
      cont.appendChild(tituloSeccion((alarmas.length === 1 ? 'VEHÍCULO' : 'VEHÍCULOS') + ' SOBRE ' + LIMITE_KMH + ' km/h', D.rojo, null, 'triangulo'));
      cont.appendChild(crear('div', { fontSize: '0.82rem', color: D.muted, margin: '4px 0 14px' },
        'La alarma se activa cuando pasan de ' + LIMITE_KMH + ' km/h durante ' + SEGUNDOS_SOSTENIDO + ' s o más. Primero los más graves.'));
      var rejilla = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 400px), 1fr))', gap: '16px' });
      alarmas.forEach(function (f) { rejilla.appendChild(tarjetaAlarma(f)); });
      cont.appendChild(rejilla);
    } else {
      var rapidos = filas.filter(function (f) { return f.ev.estado === 'SOBRE' || f.ev.estado === 'NORMAL'; }).sort(function (a, b) { return b.ev.velocidad - a.ev.velocidad; });
      cont.appendChild(tituloSeccion('NINGÚN VEHÍCULO EN ALARMA', D.verde));
      cont.appendChild(crear('div', { fontSize: '0.9rem', color: D.textSoft, marginTop: '6px' },
        rapidos.length ? 'El más rápido ahora es ' + rapidos[0].v.nombre + ', a ' + fmtKmh(rapidos[0].ev.velocidad) + ' km/h.' : 'Ningún vehículo con velocidad del motor reciente.'));
    }
  }

  // Acaban de pasar el límite pero aún no suman los 30 s de la regla: la barra muestra cuánto falta.
  function pintarVigilancia(filas) {
    var cont = vaciar(elementos.vigilancia);
    var sobre = filas.filter(function (f) { return f.ev.estado === 'SOBRE'; });
    if (!sobre.length) return;
    cont.appendChild(tituloSeccion('ACABAN DE PASAR EL LÍMITE', D.text, 'En alerta'));
    cont.appendChild(crear('div', { fontSize: '0.82rem', color: D.muted, margin: '4px 0 8px' },
      'Todavía no cumplen los ' + SEGUNDOS_SOSTENIDO + ' s de la regla. Si siguen así, pasan a alarma.'));
    sobre.forEach(function (f) { cont.appendChild(tarjetaVigilancia(f)); });
  }

  // v1.4 (diseño de referencia): tarjeta con borde ámbar; barra con globo "⚠ N s", marcas cada 10 s y anillo "N s de 30 s".
  function tarjetaVigilancia(f) {
    var seg = Math.round(f.ev.duracionS), pct = Math.min(100, f.ev.duracionS / SEGUNDOS_SOSTENIDO * 100);
    var tarjeta = crear('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px 28px', padding: '18px 24px', marginTop: '10px',
      borderRadius: '12px', background: D.panel, border: '1.5px solid ' + D.amarillo, boxShadow: '0 0 16px rgba(250,204,21,0.12)' });

    var izq = crear('div', { display: 'flex', alignItems: 'center', gap: '16px', flex: '0 0 auto' });
    izq.appendChild(crear('div', { color: D.text, fontSize: '1.15rem', fontWeight: '800', whiteSpace: 'nowrap' }, f.v.nombre));
    var vel = numeroTabular(crear('div', { display: 'flex', alignItems: 'center', gap: '6px', color: D.amarillo, fontWeight: '800', fontSize: '1.15rem', whiteSpace: 'nowrap' }));
    vel.appendChild(crearIcono('velocimetro', '18px', D.amarillo));
    vel.appendChild(crear('span', {}, fmtKmh(f.ev.velocidad) + ' km/h'));
    izq.appendChild(vel);
    tarjeta.appendChild(izq);

    var caja = crear('div', { flex: '1 1 260px', position: 'relative', padding: '38px 0 22px' });
    var pista = crear('div', { position: 'relative', height: '12px', borderRadius: '6px', background: D.border });
    pista.appendChild(crear('div', { position: 'absolute', left: '0', top: '0', bottom: '0', width: pct + '%', borderRadius: '6px',
      background: 'linear-gradient(90deg, #FDE047, #F59E0B)', boxShadow: '0 0 10px rgba(250,204,21,0.45)' }));
    [10, 20].forEach(function (s10) {
      pista.appendChild(crear('div', { position: 'absolute', top: '0', bottom: '0', width: '1px', left: (s10 / SEGUNDOS_SOSTENIDO * 100) + '%', background: 'rgba(148,163,184,0.45)' }));
    });
    caja.appendChild(pista);
    // Globo sobre la punta de la barra (se mantiene dentro de la caja cerca de los bordes).
    var x = Math.max(6, Math.min(94, pct));
    var globo = crear('div', { position: 'absolute', top: '0', left: x + '%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '5px',
      padding: '3px 10px', borderRadius: '8px', background: D.amarillo, color: '#1E222D', fontWeight: '800', fontSize: '0.9rem', whiteSpace: 'nowrap' });
    globo.appendChild(crearIcono('triangulo', '15px', '#1E222D'));
    globo.appendChild(numeroTabular(crear('span', {}, seg + ' s')));
    globo.appendChild(crear('span', { position: 'absolute', left: '50%', bottom: '-5px', width: '10px', height: '10px', marginLeft: '-5px', background: D.amarillo, transform: 'rotate(45deg)' }));
    caja.appendChild(globo);
    [[0, '0 s'], [10, '10 s'], [20, '20 s'], [SEGUNDOS_SOSTENIDO, SEGUNDOS_SOSTENIDO + ' s (Límite)']].forEach(function (m) {
      var p = m[0] / SEGUNDOS_SOSTENIDO * 100;
      var estilo = { position: 'absolute', bottom: '0', fontSize: '0.75rem', color: D.muted, whiteSpace: 'nowrap' };
      if (p === 0) estilo.left = '0'; else if (p === 100) estilo.right = '0'; else { estilo.left = p + '%'; estilo.transform = 'translateX(-50%)'; }
      caja.appendChild(crear('span', estilo, m[1]));
    });
    tarjeta.appendChild(caja);

    var der = crear('div', { display: 'flex', alignItems: 'center', gap: '12px', flex: '0 0 auto' });
    var R = 13, C = 2 * Math.PI * R;
    var anillo = crear('span', { display: 'inline-flex', width: '34px', height: '34px' });
    anillo.setAttribute('aria-hidden', 'true');
    anillo.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34" width="34" height="34">' +
      '<circle cx="17" cy="17" r="' + R + '" fill="none" stroke="' + D.border + '" stroke-width="4"/>' +
      '<circle cx="17" cy="17" r="' + R + '" fill="none" stroke="' + D.amarillo + '" stroke-width="4" stroke-linecap="round" stroke-dasharray="' +
      (C * pct / 100).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 17 17)"/></svg>';
    der.appendChild(anillo);
    var cuenta = numeroTabular(crear('div', { fontSize: '1.5rem', whiteSpace: 'nowrap', color: D.textSoft }));
    cuenta.appendChild(crear('span', { color: D.amarillo, fontWeight: '800' }, seg + ' s'));
    cuenta.appendChild(crear('span', {}, ' de ' + SEGUNDOS_SOSTENIDO + ' s'));
    der.appendChild(cuenta);
    tarjeta.appendChild(der);
    return tarjeta;
  }

  // --- El resto de la flota, plegado ---------------------------------------------------------
  // v1.4 (diseño de referencia): tabla enmarcada, "Hace …", botón de mapa por fila y fila resaltada al pasar el mouse.
  function tablaOscura(filas) {
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.92rem', fontFamily: T.font });
    var cab = crear('tr');
    ['Vehículo', 'Ciudad o grupo', 'Velocidad', 'Última lectura', 'Acciones'].forEach(function (t, i) {
      cab.appendChild(crear('th', { padding: '12px 18px', textAlign: i === 4 ? 'right' : 'left', fontSize: '0.75rem', fontWeight: '700', color: D.muted,
        textTransform: 'uppercase', letterSpacing: '0.04em', background: D.panelSoft, borderBottom: '1px solid ' + D.border, whiteSpace: 'nowrap' }, t));
    });
    var thead = crear('thead'); thead.appendChild(cab); tabla.appendChild(thead);
    var cuerpo = crear('tbody');
    filas.forEach(function (f) {
      var tr = crear('tr', { borderTop: '1px solid ' + D.borde2 });
      tr.addEventListener('mouseenter', function () { tr.style.background = 'rgba(0,208,132,0.06)'; });
      tr.addEventListener('mouseleave', function () { tr.style.background = 'transparent'; });
      var enMovimiento = f.ev.estado === 'NORMAL';
      var celdas = [
        crear('span', { color: D.azul, fontWeight: '700', whiteSpace: 'nowrap' }, f.v.nombre), f.v.ciudad,
        numeroTabular(crear('span', { color: enMovimiento ? D.verde : D.textSoft, fontWeight: enMovimiento ? '700' : '400', whiteSpace: 'nowrap' },
          f.ev.velocidad === null ? '—' : fmtKmh(f.ev.velocidad) + ' km/h')),
        crear('span', { color: D.muted, whiteSpace: 'nowrap' }, haceTexto(f.ev.t)),
        botonMapaChico(f)
      ];
      celdas.forEach(function (c, i) {
        var td = crear('td', { padding: '10px 18px', color: D.textSoft, textAlign: i === 4 ? 'right' : 'left', verticalAlign: 'middle' });
        if (c && c.nodeType) td.appendChild(c); else td.textContent = c;
        tr.appendChild(td);
      });
      cuerpo.appendChild(tr);
    });
    tabla.appendChild(cuerpo);
    var marco = crear('div', { margin: '0 16px 16px', border: '1px solid ' + D.border, borderRadius: '10px', overflowX: 'auto', background: D.panel, boxShadow: '0 4px 18px rgba(0,0,0,0.25)' });
    marco.appendChild(tabla);
    return marco;
  }

  function plegable(clave, titulo, filas, icono) {
    var d = document.createElement('details');
    aplicarEstilo(d, { background: D.plegable, border: '1px solid ' + D.border, borderRadius: '10px', overflow: 'hidden', boxShadow: '0 2px 10px rgba(0,0,0,0.25)' });
    var resumen = crear('summary', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', cursor: 'pointer', fontWeight: '700', fontSize: '1rem', color: D.text, listStyle: 'none' });
    var izq = crear('span', { display: 'inline-flex', alignItems: 'center', gap: '12px' });
    izq.appendChild(crearIcono(icono, '22px', D.muted));
    izq.appendChild(crear('span', {}, titulo));
    izq.appendChild(numeroTabular(crear('span', { fontSize: '0.85rem', fontWeight: '700', color: D.textSoft, background: D.border, borderRadius: '999px', padding: '2px 10px' }, String(filas.length))));
    resumen.appendChild(izq);
    var flecha = crearIcono('chevron', '18px', D.text);
    flecha.style.transition = REDUCIR_MOVIMIENTO ? 'none' : 'transform 0.15s';
    resumen.appendChild(flecha);
    d.appendChild(resumen);
    function girar() { flecha.style.transform = d.open ? 'rotate(90deg)' : 'none'; }
    d.open = abiertos[clave]; girar();
    d.addEventListener('toggle', function () { abiertos[clave] = d.open; girar(); });
    if (filas.length) d.appendChild(tablaOscura(filas));
    else d.appendChild(crear('div', { padding: '4px 18px 16px', fontSize: '0.85rem', color: D.muted }, 'Ninguno por ahora.'));
    return d;
  }

  function pintarResto(filas) {
    var cont = vaciar(elementos.resto);
    cont.appendChild(plegable('mov', 'En movimiento, bajo el límite', filas.filter(function (f) { return f.ev.estado === 'NORMAL'; }), 'camion'));
    cont.appendChild(plegable('quietos', 'Sin movimiento o sin señal', filas.filter(function (f) { return f.ev.estado === 'DETENIDO' || f.ev.estado === 'SIN_SENAL'; }), 'sinSenal'));
  }

  function kpi(valor, etiqueta, tono, icono, colorValor) {
    var c = crear('div', {
      flex: '1 1 190px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
      background: 'linear-gradient(135deg, ' + rgba(tono, 0.24) + ' 0%, ' + rgba(tono, 0.05) + ' 100%), ' + D.panel,
      border: '1px solid ' + rgba(tono, 0.55), borderRadius: '10px', padding: '14px 16px',
      boxShadow: '0 0 16px ' + rgba(tono, 0.12) + ', inset 0 1px 0 rgba(255,255,255,0.04)'
    });
    var izq = crear('div', { minWidth: '0' });
    izq.appendChild(crear('div', { fontSize: '0.72rem', fontWeight: '600', color: D.textSoft, textTransform: 'uppercase', letterSpacing: '0.04em' }, etiqueta));
    izq.appendChild(numeroTabular(crear('div', { fontSize: '1.7rem', fontWeight: '800', color: colorValor || '#FFFFFF', marginTop: '4px', whiteSpace: 'nowrap' }, valor)));
    c.appendChild(izq);
    var caja = crear('div', {
      flex: 'none', width: '44px', height: '44px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
    });
    caja.appendChild(crearIcono(icono, '24px', tono === 'gris' ? '#E2E8F0' : 'rgb(' + TONO[tono].join(',') + ')'));
    c.appendChild(caja);
    return c;
  }

  function pintarKpis(filas) {
    var cont = vaciar(elementos.kpis);
    function cuantos(estados) { return filas.filter(function (f) { return estados.indexOf(f.ev.estado) !== -1; }).length; }
    var nAlarma = cuantos(['ALARMA']), nSobre = cuantos(['SOBRE']);
    var moviendo = filas.filter(function (f) { return f.ev.velocidad !== null && f.ev.estado !== 'DETENIDO' && f.ev.estado !== 'SIN_SENAL'; });
    var rapido = moviendo.reduce(function (m, f) { return !m || f.ev.velocidad > m.ev.velocidad ? f : m; }, null);
    cont.appendChild(kpi(String(nAlarma), 'En alarma ahora', nAlarma ? 'rojo' : 'verde', 'triangulo', nAlarma ? D.rojoTxt : D.verde));
    cont.appendChild(kpi(String(nSobre), 'Acaban de pasar el límite', nSobre ? 'amarillo' : 'gris', 'velocimetro', nSobre ? D.amarillo : '#FFFFFF'));
    cont.appendChild(kpi(String(cuantos(['NORMAL'])), 'En movimiento', 'azul', 'camion', D.azul));
    cont.appendChild(kpi(String(cuantos(['DETENIDO', 'SIN_SENAL'])), 'Sin movimiento o sin señal', 'gris', 'sinSenal'));
    var k = kpi(rapido ? fmtKmh(rapido.ev.velocidad) + ' km/h' : '—', 'Más rápido ahora', 'gris', 'reloj');
    if (rapido) k.title = rapido.v.nombre;
    cont.appendChild(k);
  }

  function pintar() {
    if (!datos || !alcance) return;
    var todas = construirFilas();
    elementos.cargandoCiudades();
    revisarSonido(todas);                // vigila toda la flota; suena solo la ciudad elegida (ver revisarSonido)
    var filas = todas.filter(function (f) { return (!filtros.ciudad || f.v.ciudad === filtros.ciudad) && enFiltroGrupos(f.v.ancestros); });
    pintarKpis(filas);
    pintarAlarmas(filas);
    pintarVigilancia(filas);
    pintarRankingVivo();                 // v1.21 (historico.js)
    pintarResto(filas);
    elementos.aviso.textContent = datos.truncado ? '⚠ La lectura llegó al tope de ' + LIMITE_PAGINA_STATUSDATA + ' filas: puede faltar información de algún vehículo.' : '';
    var h = new Date(datos.ahora);
    elementos.actualizado.textContent = 'Actualizado a las ' + pad2(h.getHours()) + ':' + pad2(h.getMinutes()) + ':' + pad2(h.getSeconds()) + '. Se refresca solo cada ' + (REFRESCO_MS / 1000) + ' s.';
  }

  function mensajeOscuro(contenedor, titulo, texto, color) {
    vaciar(contenedor);
    contenedor.appendChild(crear('div', { fontSize: '1.1rem', fontWeight: '700', color: color || D.textSoft }, titulo));
    if (texto) contenedor.appendChild(crear('div', { fontSize: '0.85rem', color: D.muted, marginTop: '4px' }, texto));
  }

  function cargar(primera) {
    if (cargando) return;
    cargando = true;
    elementos.botonActualizar.disabled = true; elementos.botonActualizar.style.opacity = '0.6';
    if (primera) mensajeOscuro(elementos.alarmas, 'Leyendo la velocidad de la flota…');
    (alcance ? Promise.resolve(alcance) : obtenerAlcance().then(function (a) { alcance = a; return a; }))
      .then(function () { return cargarVelocidades(); })
      .then(function (d) {
        datos = d; pintar();
        refrescarRankingVivo();
        // pico de los excesos de hoy solo de los que están en alarma (para la fila "Hoy" de su tarjeta)
        var enAlarma = {};
        construirFilas().forEach(function (f) { if (f.ev.estado === 'ALARMA') enAlarma[f.v.id] = true; });
        return cargarPicosExcesos(enAlarma, d.ahora).then(function (nuevo) { if (nuevo) pintar(); });
      })
      .catch(function (err) {
        console.error('Seguimiento de Velocidad:', err);
        // Un refresco fallido no debe borrar lo que ya se está viendo.
        if (!datos) mensajeOscuro(elementos.alarmas, 'No se pudo cargar la información', describirError(err), D.rojo);
        else elementos.aviso.textContent = '⚠ No se pudo actualizar (' + describirError(err) + '). Se muestra la última lectura.';
      })
      .then(function () { cargando = false; elementos.botonActualizar.disabled = false; elementos.botonActualizar.style.opacity = '1'; });
  }

  // --- Armado de la pantalla -----------------------------------------------------------
  // Caja con la etiqueta pequeña arriba y el valor debajo, como en el diseño.
  function selectOscuro(etiqueta, opciones, ancho) {
    var caja = crear('label', { display: 'flex', flexDirection: 'column', gap: '1px', padding: '6px 12px', minWidth: ancho || '190px', border: '1px solid ' + D.border, borderRadius: '8px', background: D.panel, cursor: 'pointer', boxShadow: '0 2px 10px rgba(0,0,0,0.25)' });
    caja.appendChild(crear('span', { fontSize: '0.72rem', color: D.muted }, etiqueta));
    var select = crear('select', { background: 'transparent', border: 'none', color: D.text, fontSize: '0.98rem', fontFamily: T.font, outline: 'none', cursor: 'pointer', colorScheme: 'dark', padding: '2px 0' });
    function cargarOpciones(lista, elegido) {
      vaciar(select);
      lista.forEach(function (o) { var op = document.createElement('option'); op.value = o.valor; op.textContent = o.etiqueta; select.appendChild(op); });
      if (elegido !== undefined) select.value = elegido;
    }
    cargarOpciones(opciones);
    caja.appendChild(select);
    return { envoltorio: caja, select: select, cargar: cargarOpciones };
  }


  // MyGeotab deja el resto de la página en blanco: el fondo oscuro tiene que llegar hasta el borde inferior de la ventana.
  function ajustarAlturaRaiz() {
    var raiz = document.getElementById('seguimientoVelocidadRoot');
    if (!raiz) return;
    var arriba = Math.max(0, raiz.getBoundingClientRect().top);
    raiz.style.minHeight = Math.max(300, window.innerHeight - arriba) + 'px';
  }

  function construirPantalla(raiz) {
    aplicarEstilo(raiz, { fontFamily: T.font, background: D.bg, color: D.text, colorScheme: 'dark', boxSizing: 'border-box', padding: '24px 28px 32px', display: 'flex', flexDirection: 'column', gap: '16px' });

    var titulo = crear('div');
    var fila = crear('div', { display: 'flex', alignItems: 'center', gap: '12px' });
    fila.appendChild(crear('h1', { margin: '0', fontSize: '1.9rem', fontWeight: '800', color: '#FFFFFF', letterSpacing: '0.005em', textTransform: 'uppercase' }, 'Seguimiento de Velocidad'));
    fila.appendChild(crearIcono('velocimetro', '26px', D.verde));
    // Sonido y voz en cuadros a la derecha, como la campana de Seguimiento de Temperatura
    elementos.botonSonido = crear('button', { marginLeft: 'auto', background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', padding: '8px', cursor: 'pointer', display: 'inline-flex', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' });
    elementos.botonSonido.type = 'button';
    elementos.botonSonido.addEventListener('click', alternarSonido);
    pintarBotonSonido();
    fila.appendChild(elementos.botonSonido);
    fila.appendChild(crearBotonVoz({ background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', padding: '6px 10px', cursor: 'pointer', fontSize: '1.1rem', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }));
    titulo.appendChild(fila);
    titulo.appendChild(crear('p', { margin: '4px 0 0', fontSize: '1rem', color: D.muted }, 'Monitoreo en tiempo real de la flota'));
    raiz.appendChild(titulo);

    // v1.20: pestañas "En vivo" / "Histórico por ciudad" (historico.js). La alarma y la voz siguen en las dos.
    var vivo = crear('div', { display: 'flex', flexDirection: 'column', gap: '16px' });
    var historico = crear('div', { display: 'none', flexDirection: 'column', gap: '16px' });
    var pestanas = crear('div', { display: 'flex', gap: '4px', borderBottom: '1px solid ' + D.border });
    pestanas.setAttribute('role', 'tablist');
    var botonesPestana = [['En vivo', vivo], ['Histórico por ciudad', historico]].map(function (x, i) {
      var b = crear('button', { padding: '10px 18px', fontFamily: T.font, fontSize: '0.95rem', fontWeight: '700', cursor: 'pointer', background: 'transparent',
        border: 'none', borderBottom: '3px solid transparent', color: D.muted, marginBottom: '-1px' }, x[0]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', function () {
        botonesPestana.forEach(function (o, j) {
          o.style.color = j === i ? D.text : D.muted; o.style.borderBottomColor = j === i ? D.verde : 'transparent';
          o.setAttribute('aria-selected', j === i ? 'true' : 'false');
        });
        vivo.style.display = i === 0 ? 'flex' : 'none';
        historico.style.display = i === 1 ? 'flex' : 'none';
        if (i === 1) abrirHistorico();
        ajustarAlturaRaiz();
      });
      pestanas.appendChild(b);
      return b;
    });
    botonesPestana[0].style.color = D.text; botonesPestana[0].style.borderBottomColor = D.verde; botonesPestana[0].setAttribute('aria-selected', 'true');
    raiz.appendChild(pestanas);
    raiz.appendChild(vivo);
    raiz.appendChild(historico);
    construirHistorico(historico);

    var barra = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'stretch' });
    var selCiudad = selectOscuro('Ciudad o empresa', [{ valor: '', etiqueta: 'Todas' }]);
    selCiudad.select.addEventListener('change', function () { filtros.ciudad = selCiudad.select.value; pintar(); });
    var selSonar = selectOscuro('Sonar desde la severidad', [
      { valor: '1', etiqueta: 'Baja (50 km/h)' }, { valor: '2', etiqueta: 'Media (60 km/h)' }, { valor: '3', etiqueta: 'Alta (70 km/h)' }
    ], '210px');
    selSonar.select.value = String(nivelSonar);
    selSonar.select.addEventListener('change', function () { nivelSonar = Number(selSonar.select.value); });
    barra.appendChild(selCiudad.envoltorio); barra.appendChild(selSonar.envoltorio);

    elementos.botonActualizar = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '10px', padding: '12px 22px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font,
      fontSize: '0.95rem', fontWeight: '600', border: '1px solid rgba(94,234,176,0.6)', color: '#04281C',
      background: 'linear-gradient(180deg, #19E39A 0%, #00B873 100%)', boxShadow: '0 0 18px rgba(0,208,132,0.45)'
    });
    elementos.botonActualizar.appendChild(crearIcono('actualizar', '18px'));
    elementos.botonActualizar.appendChild(crear('span', {}, 'Actualizar ahora'));
    elementos.botonActualizar.addEventListener('click', function () { cargar(false); });
    barra.appendChild(elementos.botonActualizar);
    vivo.appendChild(barra);

    // las ciudades salen de los vehículos del alcance
    elementos.cargandoCiudades = function () {
      var ciudades = {};
      alcance.forEach(function (v) { ciudades[v.ciudad] = true; });
      var lista = [{ valor: '', etiqueta: 'Todas' }].concat(Object.keys(ciudades).sort().map(function (c) { return { valor: c, etiqueta: c }; }));
      if (selCiudad.select.options.length !== lista.length) selCiudad.cargar(lista, filtros.ciudad);
    };

    elementos.actualizado = crear('div', { fontSize: '0.8rem', color: D.muted, marginTop: '-6px' });
    elementos.aviso = crear('div', { fontSize: '0.85rem', color: D.rojo, fontWeight: '600' });
    elementos.kpis = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px' });
    elementos.alarmas = crear('div', { marginTop: '6px' });
    elementos.vigilancia = crear('div', { marginTop: '10px' });
    elementos.ranking = crear('div', { marginTop: '10px' });
    elementos.resto = crear('div', { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '10px' });
    [elementos.actualizado, elementos.aviso, elementos.kpis, elementos.alarmas, elementos.vigilancia, elementos.ranking, elementos.resto].forEach(function (e) { vivo.appendChild(e); });

    var nota = document.createElement('details');
    aplicarEstilo(nota, { fontSize: '0.78rem', color: D.muted, lineHeight: '1.5', marginTop: '6px' });
    nota.appendChild(crear('summary', { cursor: 'pointer', color: D.faint, fontWeight: '600' }, 'Cómo se calcula'));
    nota.appendChild(crear('p', { margin: '6px 0 0', maxWidth: '760px' },
      'Usa la velocidad del motor en carretera, la misma señal de la regla V_VELOCIDAD MAYOR A 50 KM/H, con los últimos ' + VENTANA_MIN + ' minutos de cada vehículo. ' +
      'La severidad sale del pico de la racha: baja de 50 a menos de 60 km/h, media de 60 a menos de 70 y alta desde 70. ' +
      'El tiempo sobre el límite se mide entre lecturas. El botón Ver Mapa abre la última posición que reportó el equipo. ' +
      'Al entrar un vehículo en alarma (o al activar el sonido), después del pitido una voz dice el móvil, la severidad y la velocidad (hasta 3 vehículos); 🔊 silencia la voz. ' +
      'La alarma suena y se ve solo con esta pantalla abierta y visible; los excesos con la pantalla cerrada quedan en las reglas de Geotab.'));
    vivo.appendChild(nota);
    ajustarAlturaRaiz();
  }

  return {
    initialize: function (freshApi, freshState, initializedCallback) {
      api = freshApi; state = freshState;
      construirPantalla(document.getElementById('seguimientoVelocidadRoot'));
      initializedCallback();
    },
    focus: function (freshApi, freshState) {
      mantenerPantallaEncendida(true);
      api = freshApi; state = freshState;
      if (temporizador) clearInterval(temporizador);
      temporizador = setInterval(function () { cargar(false); }, REFRESCO_MS);
      window.addEventListener('resize', ajustarAlturaRaiz);
      ajustarAlturaRaiz();
      cargar(!datos);
    },
    blur: function () {
      mantenerPantallaEncendida(false);
      if (temporizador) { clearInterval(temporizador); temporizador = null; }
      window.removeEventListener('resize', ajustarAlturaRaiz);
    }
  };
