
  // ============================================================================
  // KIT DE DISEÑO compartido (CSSOM: Geotab elimina las etiquetas <style> de
  // los add-ins). Misma paleta que dashboardAnalisisFallas / AnalisisPTO.
  // ============================================================================

  var T = {
    color: {
      primary: '#73B828', primaryDark: '#59901D', primarySoft: '#EAF4DF',
      ink: '#1A2235', body: '#475569', muted: '#88929A',
      surface: '#FFFFFF', canvas: '#F4F5F8', border: '#E5E9F0', borderStrong: '#CBD5E1',
      danger: '#B91C1C', dangerSoft: '#FEF2F2', dangerBorder: '#FCA5A5'
    },
    radius: { sm: '8px', md: '12px', lg: '16px', pill: '999px' },
    shadow: { card: '0 1px 2px rgba(15,23,42,0.04), 0 1px 10px rgba(15,23,42,0.05)' },
    font: "'Inter', -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
  };

  // Semáforo de atención (nivel de clasificarEstadoLampara): 3 urgente, 2 avisar, 1 observación, 0 informativo
  var COLOR_NIVEL = {
    3: { fondo: '#F7E8E8', texto: '#BA3B3B', borde: '#E7B4B4' },
    2: { fondo: '#FCEBDD', texto: '#B45309', borde: '#F2C79D' },
    1: { fondo: '#FFF6DB', texto: '#92660A', borde: '#EBD28A' },
    0: { fondo: '#EEF1F5', texto: '#64748B', borde: '#D5DBE3' }
  };
  var COLOR_SERIE = { manual: '#59901D', automatica: '#0891B2', regeneracion: '#73B828', solicitud: '#D97736' };

  function aplicarEstilo(el, estilos) {
    for (var p in estilos) if (Object.prototype.hasOwnProperty.call(estilos, p)) el.style[p] = estilos[p];
    return el;
  }

  function crear(tag, estilos, texto) {
    var el = document.createElement(tag);
    if (estilos) aplicarEstilo(el, estilos);
    if (texto !== undefined && texto !== null) el.textContent = texto;
    return el;
  }

  function vaciar(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  function crearPanel(extra) {
    var base = { background: T.color.surface, borderRadius: T.radius.md, border: '1px solid ' + T.color.border, boxShadow: T.shadow.card };
    for (var k in extra) base[k] = extra[k];
    return crear('div', base);
  }

  function crearChip(simbolo, fondo, texto, lado) {
    lado = lado || '34px';
    return crear('div', {
      width: lado, height: lado, minWidth: lado, borderRadius: T.radius.sm, background: fondo, color: texto,
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem', fontWeight: '700'
    }, simbolo);
  }

  function crearPildora(texto, nivel) {
    var c = COLOR_NIVEL[nivel] || COLOR_NIVEL[0];
    return crear('span', {
      display: 'inline-block', padding: '2px 10px', borderRadius: T.radius.pill, fontSize: '0.72rem', fontWeight: '700',
      background: c.fondo, color: c.texto, border: '1px solid ' + c.borde, whiteSpace: 'nowrap'
    }, texto);
  }

  function crearBoton(texto, primario) {
    return crear('button', {
      padding: '9px 18px', background: primario ? T.color.primary : T.color.surface,
      color: primario ? '#FFFFFF' : T.color.primaryDark, border: primario ? 'none' : '1px solid ' + T.color.primary,
      borderRadius: T.radius.sm, fontWeight: '700', fontSize: '0.85rem', cursor: 'pointer', fontFamily: T.font
    }, texto);
  }

  function crearCampoFecha(etiqueta, valor) {
    var envoltorio = crear('div', { display: 'flex', flexDirection: 'column', gap: '4px' });
    envoltorio.appendChild(crear('label', { fontSize: '0.75rem', color: T.color.muted, fontWeight: '600' }, etiqueta));
    var input = crear('input', { padding: '7px 10px', border: '1px solid ' + T.color.borderStrong, borderRadius: T.radius.sm, fontSize: '0.82rem', fontFamily: T.font, color: T.color.ink, background: '#FFFFFF' });
    input.type = 'datetime-local';
    input.value = valor;
    envoltorio.appendChild(input);
    return { envoltorio: envoltorio, input: input };
  }

  // opciones: [{valor, etiqueta}]
  function crearSelect(etiqueta, opciones, ancho) {
    var envoltorio = crear('div', { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: ancho || '170px' });
    envoltorio.appendChild(crear('label', { fontSize: '0.75rem', color: T.color.muted, fontWeight: '600' }, etiqueta));
    var select = crear('select', { padding: '8px 10px', border: '1px solid ' + T.color.borderStrong, borderRadius: T.radius.sm, fontSize: '0.82rem', fontFamily: T.font, color: T.color.ink, background: '#FFFFFF' });
    function cargar(nuevas, elegido) {
      vaciar(select);
      nuevas.forEach(function (o) {
        var op = document.createElement('option');
        op.value = o.valor; op.textContent = o.etiqueta;
        select.appendChild(op);
      });
      if (elegido !== undefined) select.value = elegido;
    }
    cargar(opciones);
    envoltorio.appendChild(select);
    return { envoltorio: envoltorio, select: select, cargar: cargar };
  }

  function crearTarjetaKpi(valor, etiqueta, detalle, nivel) {
    var tarjeta = crearPanel({ padding: '14px 16px', flex: '1 1 150px', minWidth: '150px' });
    if (nivel !== undefined) tarjeta.style.borderLeft = '4px solid ' + COLOR_NIVEL[nivel].texto;
    tarjeta.appendChild(crear('div', { fontSize: '1.7rem', fontWeight: '800', color: T.color.ink, letterSpacing: '-0.02em', lineHeight: '1.1' }, valor));
    tarjeta.appendChild(crear('div', { fontSize: '0.78rem', fontWeight: '700', color: T.color.body, marginTop: '4px' }, etiqueta));
    if (detalle) tarjeta.appendChild(crear('div', { fontSize: '0.72rem', color: T.color.muted, marginTop: '2px' }, detalle));
    return tarjeta;
  }

  function mostrarCargando(contenedor, texto) {
    vaciar(contenedor);
    var caja = crear('div', { padding: '40px 22px', textAlign: 'center' });
    var linea = crear('div', { fontSize: '0.85rem', color: T.color.body, fontWeight: '600' }, texto || 'Cargando…');
    caja.appendChild(linea);
    contenedor.appendChild(caja);
    return linea;
  }

  function mostrarError(contenedor, mensaje) {
    vaciar(contenedor);
    var caja = crear('div', { padding: '24px', background: T.color.dangerSoft, border: '1px solid ' + T.color.dangerBorder, borderRadius: T.radius.md, margin: '16px 22px' });
    caja.appendChild(crear('div', { color: T.color.danger, fontWeight: '700', marginBottom: '4px' }, 'No se pudo cargar la información'));
    caja.appendChild(crear('div', { color: T.color.body, fontSize: '0.82rem' }, mensaje));
    contenedor.appendChild(caja);
  }

  function crearEncabezado(icono, titulo, subtitulo) {
    var enc = crear('div', { padding: '18px 22px', background: T.color.surface, borderBottom: '1px solid ' + T.color.border });
    var fila = crear('div', { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px', flexWrap: 'wrap' });
    fila.appendChild(crearChip(icono, T.color.primarySoft, T.color.primaryDark, '38px'));
    var texto = crear('div');
    texto.appendChild(crear('h2', { margin: '0', color: T.color.ink, fontSize: '1.25rem', fontWeight: '800', letterSpacing: '-0.01em' }, titulo));
    texto.appendChild(crear('p', { margin: '2px 0 0 0', color: T.color.body, fontSize: '0.82rem' }, subtitulo));
    fila.appendChild(texto);
    enc.appendChild(fila);
    return enc;
  }

  // Tabla simple. columnas: [{titulo, valor(fila)->texto|Node, alinear, orden(fila)->número|texto}]
  function crearTabla(columnas, filas, alClicFila) {
    var envoltorio = crear('div', { overflowX: 'auto' });
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', fontFamily: T.font });
    var cabecera = crear('tr');
    var orden = { col: -1, asc: true };
    var cuerpo = crear('tbody');

    function pintar() {
      vaciar(cuerpo);
      var lista = filas.slice();
      if (orden.col >= 0 && columnas[orden.col].orden) {
        var f = columnas[orden.col].orden;
        lista.sort(function (a, b) {
          var x = f(a), y = f(b);
          if (x === y) return 0;
          if (x === null || x === undefined) return 1;
          if (y === null || y === undefined) return -1;
          return (x < y ? -1 : 1) * (orden.asc ? 1 : -1);
        });
      }
      lista.forEach(function (fila) {
        var tr = crear('tr', { borderTop: '1px solid ' + T.color.border, cursor: alClicFila ? 'pointer' : 'default' });
        if (alClicFila) tr.addEventListener('click', function () { alClicFila(fila); });
        columnas.forEach(function (col) {
          var td = crear('td', { padding: '8px 10px', color: T.color.ink, textAlign: col.alinear || 'left', verticalAlign: 'top' });
          var v = col.valor(fila);
          if (v && v.nodeType) td.appendChild(v); else td.textContent = (v === null || v === undefined) ? '' : String(v);
          tr.appendChild(td);
        });
        cuerpo.appendChild(tr);
      });
    }

    columnas.forEach(function (col, i) {
      var th = crear('th', {
        padding: '8px 10px', textAlign: col.alinear || 'left', fontSize: '0.7rem', fontWeight: '800', color: T.color.muted,
        textTransform: 'uppercase', letterSpacing: '0.03em', background: T.color.canvas, whiteSpace: 'nowrap',
        cursor: col.orden ? 'pointer' : 'default'
      }, col.titulo);
      if (col.orden) th.addEventListener('click', function () {
        orden = { col: i, asc: orden.col === i ? !orden.asc : true };
        pintar();
      });
      cabecera.appendChild(th);
    });
    var cab = crear('thead'); cab.appendChild(cabecera);
    tabla.appendChild(cab); tabla.appendChild(cuerpo);
    envoltorio.appendChild(tabla);
    pintar();
    return envoltorio;
  }

  // --- Fechas y formato ---------------------------------------------------------
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  // Partes de una fecha en hora de Bogotá (UTC-5, sin horario de verano).
  function partesBogota(ms) {
    var d = new Date(ms - 5 * MS_HORA);
    return { a: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtFecha(ms) {            // 26-oct 14:05
    if (ms === null || ms === undefined) return '';
    var p = partesBogota(ms);
    return pad2(p.d) + '-' + MESES[p.m] + ' ' + pad2(p.h) + ':' + pad2(p.mi);
  }
  function fmtDia(ms) { var p = partesBogota(ms); return pad2(p.d) + '-' + MESES[p.m]; }
  function claveDia(ms) { var p = partesBogota(ms); return p.a + '-' + pad2(p.m + 1) + '-' + pad2(p.d); }
  function fmtHoras(h) { return (Math.round(h * 10) / 10).toFixed(1).replace('.', ','); }
  function fmtMinutos(min) {
    if (min === null || min === undefined) return '—';
    if (min < 60) return Math.round(min) + ' min';
    return fmtHoras(min / 60) + ' h';
  }

  // datetime-local trabaja en hora local del navegador (Bogotá para estos usuarios)
  function aFechaInputValue(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function escaparHtml(t) {
    return String(t === null || t === undefined ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function slug(texto) {
    return (texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase() || 'TODAS';
  }

  function descargarArchivo(nombre, contenido, tipo) {
    var blob = new Blob([contenido], { type: tipo });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function copiarTexto(texto) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(texto).then(function () { return true; }, function () { return copiarTextoRespaldo(texto); });
    }
    return Promise.resolve(copiarTextoRespaldo(texto));
  }
  function copiarTextoRespaldo(texto) {
    var ta = crear('textarea', { position: 'fixed', left: '-9999px' });
    ta.value = texto;
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  // --- Filtro "Grupos" de MyGeotab (barra negra de arriba) --------------------------------
  // 2026-12-01: el usuario pidió que los add-ins lo respeten. Un vehículo entra si alguno de sus grupos, o un ancestro,
  // está entre los elegidos; "todos los grupos" (GroupCompanyId) = sin filtro. Se lee en cada uso, así que el siguiente
  // refresco ya toma un cambio de filtro. ancestros = { idGrupo: true } con los grupos del vehículo y sus padres.
  function gruposFiltroGeotab() {
    var f = null;
    try { f = state && typeof state.getGroupFilter === 'function' ? state.getGroupFilter() : null; } catch (e) { f = null; }
    var ids = (f || []).map(function (g) { return (g && g.id) ? g.id : g; });
    return !ids.length || ids.indexOf('GroupCompanyId') !== -1 ? null : ids;
  }
  function enFiltroGrupos(ancestros) {
    var ids = gruposFiltroGeotab();
    if (!ids || !ancestros) return true;
    return ids.some(function (id) { return ancestros[id]; });
  }

  // --- Voz de las alarmas (2026-11-30: el usuario eligió Salomé, Colombia) -------------------
  // Voz del navegador: en Edge existe "Microsoft Salomé Online (Natural)"; si no está, otra voz en español; sin voces,
  // queda solo el pitido. Se puede silenciar con el botón 🔊 (se recuerda por navegador, igual para todos los add-ins).
  // --- Pantalla encendida (2026-12-02, pedido del usuario: "que la pantalla no se apague en 5 minutos") -----------
  // Screen Wake Lock del navegador: con el add-in abierto y visible el equipo no apaga ni bloquea la pantalla por
  // inactividad. El navegador lo suelta solo al ocultar la pestaña o minimizar: se vuelve a pedir al volver.
  // Sin soporte o sin permiso no hace nada (queda el aviso en la consola).
  var bloqueoPantalla = null, pidiendoBloqueo = false, quiereBloqueo = false;
  function pedirBloqueoPantalla() {
    if (!quiereBloqueo || bloqueoPantalla || pidiendoBloqueo || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
    pidiendoBloqueo = true;
    navigator.wakeLock.request('screen').then(function (b) {
      pidiendoBloqueo = false;
      bloqueoPantalla = b;
      b.addEventListener('release', function () { bloqueoPantalla = null; });
      if (!quiereBloqueo) b.release();   // salieron del add-in mientras se pedía
    }, function (e) {
      pidiendoBloqueo = false;
      console.warn('No se pudo mantener la pantalla encendida:', e && e.message);
    });
  }
  function mantenerPantallaEncendida(activo) {
    quiereBloqueo = activo;
    if (activo) {
      pedirBloqueoPantalla();
      return;
    }
    if (bloqueoPantalla) bloqueoPantalla.release();
  }
  document.addEventListener('visibilitychange', pedirBloqueoPantalla);

  var CLAVE_VOZ = 'addinsPromo.vozActiva';
  var vozActiva = true;
  try { vozActiva = localStorage.getItem(CLAVE_VOZ) !== '0'; } catch (e) { /* sin localStorage: activa */ }

  // El navegador carga las voces tarde: el primer getVoices() suele venir vacío y la primera alerta salía con la voz
  // robótica por defecto de Windows. Pedirlas al cargar el add-in las deja listas.
  try { if (window.speechSynthesis) speechSynthesis.getVoices(); } catch (e) { /* sin voz */ }

  // Salomé; si no, otra voz natural/en línea (Edge "Natural", Chrome "Google"); las de escritorio (Sabina, Helena) al final.
  function elegirVoz() {
    var es = speechSynthesis.getVoices().filter(function (v) { return /^es/i.test(v.lang); });
    function primera(re, campo) { return es.filter(function (v) { return re.test(v[campo]); })[0]; }
    return primera(/Salom/i, 'name') || primera(/Natural|Online/i, 'name') || primera(/Google/i, 'name') ||
      primera(/es-CO/i, 'lang') || es[0] || null;
  }

  // Voz Dora del muro (2026-12-01): frases completas grabadas en vozDora.js (herramientas/grabar_voz_dora.py), que
  // viaja en el zip del add-in. Lo que no esté grabado (p. ej. un móvil nuevo) lo dice la voz del navegador.
  var audioDora = null, turnoVoz = 0;   // turnoVoz: silenciar descarta lo que está en fila

  function decirConNavegador(texto, seguir) {
    try {
      if (!window.speechSynthesis) return seguir();
      var voz = elegirVoz(), u = new SpeechSynthesisUtterance(texto);
      u.lang = voz ? voz.lang : 'es-CO';
      if (voz) u.voice = voz;
      u.onend = seguir; u.onerror = seguir;
      speechSynthesis.speak(u);
    } catch (e) { seguir(); }
  }

  function decirUna(item, seguir) {
    var mp3 = window.VOZ_DORA && window.VOZ_DORA[item.clave];
    if (!mp3) return decirConNavegador(item.texto, seguir);
    var listo = false;
    function fin() { if (!listo) { listo = true; seguir(); } }
    function respaldo() { if (!listo) { listo = true; decirConNavegador(item.texto, seguir); } }
    try {
      audioDora = new Audio('data:audio/mpeg;base64,' + mp3);
      audioDora.onended = fin; audioDora.onerror = respaldo;
      var p = audioDora.play();
      if (p && p.catch) p.catch(respaldo);
    } catch (e) { respaldo(); }
  }

  // Una sola voz a la vez en todo el navegador (2026-12-02, pedido del usuario: que Dora no se cruce ni en el mismo
  // add-in ni con otro). navigator.locks es común a todas las pestañas y marcos del mismo origen (todos los add-ins de
  // MyGeotab) y atiende en orden de llegada: cada alerta completa espera a que termine la anterior.
  // Sin navigator.locks (navegador viejo) queda la fila solo dentro de este add-in.
  var NOMBRE_FILA_VOZ = 'addinsPromo.voz', filaLocal = Promise.resolve();
  var MAX_FRASE_MS = 15000;   // una frase que no avisa que terminó no puede tener la fila tomada para siempre
  var pasoActual = null;      // callarVoz() lo llama para soltar la fila de inmediato
  function enFilaDeVoz(decir) {
    function correr() { return new Promise(decir); }
    if (navigator.locks && navigator.locks.request) {
      navigator.locks.request(NOMBRE_FILA_VOZ, correr).catch(function (e) { console.warn('Fila de voz:', e && e.message); });
      return;
    }
    filaLocal = filaLocal.then(correr);
  }

  // Dice las frases ({ texto, clave }) en orden, después de retrasoMs (para no pisar el pitido), cuando le llega el turno.
  function hablar(items, retrasoMs) {
    if (!vozActiva || !items || !items.length) return;
    var turno = turnoVoz;   // callarVoz() lo cambia: lo que estaba en fila ya no se dice
    setTimeout(function () {
      enFilaDeVoz(function (soltar) {
        (function siguiente(i) {
          if (i >= items.length || turno !== turnoVoz || !vozActiva) { pasoActual = null; return soltar(); }
          var hecho = false, guarda = setTimeout(paso, MAX_FRASE_MS);
          function paso() {
            if (hecho) return;
            hecho = true; clearTimeout(guarda);
            setTimeout(function () { siguiente(i + 1); }, 150);
          }
          pasoActual = paso;
          decirUna(items[i], paso);
        })(0);
      });
    }, retrasoMs || 0);
  }

  function callarVoz() {
    turnoVoz++;
    if (pasoActual) pasoActual();   // la pausa del audio no dispara onended: soltar la fila aquí
    try { if (audioDora) audioDora.pause(); } catch (e) { /* nada que parar */ }
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { /* sin voz */ }
  }

  // El navegador no deja hablar hasta que hay un clic dentro del add-in: llamar esto desde ese clic.
  function prepararVoz() {
    try {
      if (!window.speechSynthesis) return;
      var u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      speechSynthesis.speak(u);
    } catch (e) { /* sin voz */ }
  }

  // "1149-LSX408" -> "Móvil once cuarenta y nueve": sin la placa y por pares, como por radio (2026-12-01, pedido del
  // usuario: "mil ciento cuarenta y nueve" sonaba feo). Va en palabras para que la voz no lo lea como un número.
  var UNIDADES = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece',
    'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés',
    'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
  var DECENAS = { 3: 'treinta', 4: 'cuarenta', 5: 'cincuenta', 6: 'sesenta', 7: 'setenta', 8: 'ochenta', 9: 'noventa' };
  function parHablado(p) {   // "08" -> "cero ocho", "49" -> "cuarenta y nueve"
    if (p.charAt(0) === '0') return 'cero ' + UNIDADES[Number(p.charAt(1))];
    var x = Number(p);
    return x < 30 ? UNIDADES[x] : DECENAS[Math.floor(x / 10)] + (x % 10 ? ' y ' + UNIDADES[x % 10] : '');
  }
  var LETRAS_HABLADAS = { A: 'a', B: 'be', C: 'ce', D: 'de', E: 'e', F: 'efe', G: 'ge', H: 'hache', I: 'i', J: 'jota', K: 'ka', L: 'ele', M: 'eme',
    N: 'ene', O: 'o', P: 'pe', Q: 'cu', R: 'erre', S: 'ese', T: 'te', U: 'u', V: 'uve', W: 'uve doble', X: 'equis', Y: 'ye', Z: 'zeta' };
  // Igual que movil_hablado en grabar_voz_dora.py: 1149 -> "once cuarenta y nueve", 11004 -> "once cero cero cuatro",
  // TUCAN63 -> "Tucán sesenta y tres", LSY868 -> "ele ese ye, ocho seis ocho". Otros: tal cual.
  function movilHablado(nombre) {
    var m = String(nombre).trim().split(/[-\s]/)[0].toUpperCase(), t;
    if (/^\d{4}$/.test(m)) return 'Móvil ' + parHablado(m.slice(0, 2)) + ' ' + parHablado(m.slice(2));
    if (/^\d{5}$/.test(m)) return 'Móvil ' + parHablado(m.slice(0, 2)) + ' ' + UNIDADES[Number(m.charAt(2))] + ' ' + parHablado(m.slice(3));
    t = /^TUCAN(\d{1,2})$/.exec(m);
    if (t) return 'Móvil Tucán ' + parHablado(String(Number(t[1])));
    t = /^([A-Z]{3})(\d{3})$/.exec(m);
    if (t) return 'Móvil ' + t[1].split('').map(function (l) { return LETRAS_HABLADAS[l]; }).join(' ') + ', ' +
      t[2].split('').map(function (d) { return UNIDADES[Number(d)]; }).join(' ');
    return 'Móvil ' + m;
  }

  // Clave del móvil en el banco de Dora: igual que clave_movil en grabar_voz_dora.py ("1094-LSX408" -> "1094").
  function claveMovil(nombre) { return String(nombre).trim().split(/[-\s]/)[0].toUpperCase(); }

  // Frases a decir: hasta 3 alertas y un resumen del resto. Cada alerta es { texto, clave } o una lista de ellas
  // (varias oraciones, p. ej. móvil + velocidad), que cuenta como una sola.
  function frasesParaDecir(items) {
    var r = [].concat.apply([], items.slice(0, 3));
    var resto = items.length - 3;
    if (resto > 0) r.push({ texto: resto === 1 ? 'Y una alerta más.' : 'Y ' + resto + ' alertas más.', clave: 'mas|' + resto });
    return r;
  }

  function crearBotonVoz(estilos) {
    var b = crear('button', estilos);
    b.type = 'button';
    function pintarBoton() {
      b.textContent = vozActiva ? '🔊' : '🔇';
      var voz = null, grabadas = window.VOZ_DORA ? Object.keys(window.VOZ_DORA).length : 0;
      try { voz = window.speechSynthesis && elegirVoz(); } catch (e) { /* sin voz */ }
      b.title = (vozActiva ? 'Voz activada: clic para silenciarla' : 'Voz silenciada: clic para activarla') +
        (grabadas ? '\nVoz: Dora (' + grabadas + ' frases grabadas)' : '') +
        '\nRespaldo: ' + (voz ? voz.name : 'ninguna voz en español');
    }
    b.addEventListener('mouseenter', pintarBoton);   // al pasar el mouse se ve qué voz está usando este navegador
    b.addEventListener('click', function () {
      vozActiva = !vozActiva;
      try { localStorage.setItem(CLAVE_VOZ, vozActiva ? '1' : '0'); } catch (e) { /* sigue en memoria */ }
      if (!vozActiva) callarVoz();
      pintarBoton();
    });
    pintarBoton();
    return b;
  }
