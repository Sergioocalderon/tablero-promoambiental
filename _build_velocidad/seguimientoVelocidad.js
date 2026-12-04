/* ARCHIVO GENERADO por herramientas/construir_addin_velocidad.py -- NO EDITAR A MANO.
   Editar _build_velocidad/*.js (o _build_regeneracion_comun/ui.js) y volver a ejecutar el script. */

geotab.addin.seguimientoVelocidad = function () {
  'use strict';

  // ============================================================================
  // LÓGICA PURA: velocidad sostenida sobre el límite y su severidad.
  //
  // Criterio tomado de la regla de Geotab "V_VELOCIDAD MAYOR A 50 KM/H" (paquete de la
  // app de Hábitos, 2026-11-13): velocidad del motor en carretera (DiagnosticEngineRoadSpeedId)
  // por encima de 50 km/h durante al menos 30 s seguidos. Criticidad por el MÁXIMO alcanzado,
  // con corte [mínimo, máximo): BAJA 50 a <60, MEDIA 60 a <70, ALTA 70 o más.
  // ============================================================================

  var MS_HORA = 3600000;

  var LIMITE_KMH = 50;
  var SEGUNDOS_SOSTENIDO = 30;           // por debajo de esto es "sobre el límite", no alarma
  var VENTANA_MIN = 5;                   // minutos de señal que se leen en cada refresco
  var EDAD_MAX_LECTURA_S = 120;          // una lectura más vieja que esto no es "ahora"
  var KMH_DETENIDO = 2;
  // Mayor primero; nivel = semáforo de ui.js (3 urgente, 2 avisar, 1 observación)
  var SEVERIDADES = [
    { nombre: 'ALTA', minimo: 70, nivel: 3 },
    { nombre: 'MEDIA', minimo: 60, nivel: 2 },
    { nombre: 'BAJA', minimo: LIMITE_KMH, nivel: 1 }
  ];

  function severidadDe(pico) {
    for (var i = 0; i < SEVERIDADES.length; i++) if (pico >= SEVERIDADES[i].minimo) return SEVERIDADES[i];
    return null;
  }

  // lecturas: [[tMs, kmh], ...] ordenadas por tiempo. Devuelve { estado, velocidad, t, ... }
  //   ALARMA = sostenida >= SEGUNDOS_SOSTENIDO sobre el límite; SOBRE = sobre el límite, aún sin sostener;
  //   NORMAL = en movimiento bajo el límite; DETENIDO = casi 0 km/h; SIN_LECTURA = no hay lectura reciente.
  // La duración se mide entre lecturas (de la primera sobre el límite a la última), así que subestima como mucho
  // un intervalo de muestreo (unos segundos): no inventa tiempo.
  function evaluarVelocidad(lecturas, ahoraMs) {
    if (!lecturas || !lecturas.length) return { estado: 'SIN_LECTURA', velocidad: null, t: null };
    var n = lecturas.length, ult = lecturas[n - 1];
    if ((ahoraMs - ult[0]) / 1000 > EDAD_MAX_LECTURA_S) return { estado: 'SIN_LECTURA', velocidad: ult[1], t: ult[0] };
    var i = n - 1;
    while (i >= 0 && lecturas[i][1] > LIMITE_KMH) i--;
    if (i === n - 1) return { estado: ult[1] < KMH_DETENIDO ? 'DETENIDO' : 'NORMAL', velocidad: ult[1], t: ult[0] };
    var pico = 0;
    for (var j = i + 1; j < n; j++) if (lecturas[j][1] > pico) pico = lecturas[j][1];
    var duracionS = (ult[0] - lecturas[i + 1][0]) / 1000;
    return {
      estado: duracionS >= SEGUNDOS_SOSTENIDO ? 'ALARMA' : 'SOBRE',
      velocidad: ult[1], t: ult[0], desde: lecturas[i + 1][0], duracionS: duracionS, pico: pico, severidad: severidadDe(pico),
      desdeAntesDeVentana: i < 0       // la racha ya venía desde antes de la ventana leída: la duración real es mayor
    };
  }

  // ============================================================================
  // CAPA DE DATOS: API de Geotab, alcance de vehículos (grupo *Promoambiental) y
  // lectura de la velocidad del motor.
  //
  // Volumen: la velocidad del motor llega cada ~5-20 s por vehículo con el motor encendido.
  // Una sola consulta de los últimos 5 minutos de TODA la flota (85 vehículos) son unos
  // miles de filas, muy por debajo del tope de página de 50.000. Si lo alcanzara, el
  // tablero lo avisa en vez de mostrar datos incompletos como si fueran todos.
  // ============================================================================

  var api = null;
  var state = null;

  var ID_DIAG_VELOCIDAD = 'DiagnosticEngineRoadSpeedId';   // "Velocidad del motor en carretera" (km/h), la de la regla de 50 km/h
  var NOMBRE_GRUPO_RAIZ = '*Promoambiental';   // la base de Geotab se comparte con otras cuentas: se acota por este grupo
  var LIMITE_PAGINA_STATUSDATA = 50000;
  var ID_REGLA_VELOCIDAD = 'aY_X-HaqiSEmrNe8vpPlFFA';   // V_VELOCIDAD MAYOR A 50 KM/H: sus eventos de hoy dan el "lleva N excesos hoy"
  var excesos = {}, diaExcesos = null;  // eventos de la regla de hoy por id; la 1.ª carga trae desde medianoche, luego solo 15 min
  var picosExceso = {};                 // id de evento cerrado -> velocidad máxima (km/h) o null sin lecturas; no cambia
  var TIMEOUT_LLAMADA_MS = 60000;

  var NOMBRE_CIUDAD = {
    'PROMO AMBIENTAL DISTRITO BOGOTA': 'Bogotá (Distrito)', 'PACARIBE': 'Cartagena (Pacaribe)', 'PROMO CALI': 'Cali',
    'PROMO VALLE': 'Valle', 'SER AMBIENTAL': 'Ser Ambiental', 'ESTACIÓN DE TRANSFERENCIA ZIPA': 'Zipaquirá (Estación de transferencia)'
  };
  var GRUPOS_RAIZ_NO_CIUDAD = ['tipologia'];

  // --- Envoltorios sobre la API de Geotab (callback -> Promise, con tope de espera) ---
  function conTimeout(promesaFn, descripcion) {
    return new Promise(function (resolve, reject) {
      var yaResuelto = false;
      var idTimeout = setTimeout(function () {
        if (yaResuelto) return;
        yaResuelto = true;
        reject(new Error('Se agotó el tiempo de espera consultando Geotab (' + descripcion + '). Puede ser la sesión o la red.'));
      }, TIMEOUT_LLAMADA_MS);
      promesaFn().then(function (r) {
        if (yaResuelto) return;
        yaResuelto = true; clearTimeout(idTimeout); resolve(r);
      }, function (e) {
        if (yaResuelto) return;
        yaResuelto = true; clearTimeout(idTimeout); reject(e);
      });
    });
  }

  function apiCall(metodo, params) {
    return conTimeout(function () {
      return new Promise(function (resolve, reject) { api.call(metodo, params, resolve, reject); });
    }, metodo);
  }

  function describirError(err) {
    if (!err) return 'Error al consultar Geotab (sin detalle).';
    if (typeof err === 'string') return err;
    if (err.message) return err.message;
    if (err.error) return typeof err.error === 'string' ? err.error : describirError(err.error);
    if (err.name) return err.name;
    try { var t = JSON.stringify(err);
      if (t && t !== '{}') return t; } catch (e) { /* no serializable */ }
    return 'Error al consultar Geotab (sin detalle -- ver consola del navegador, F12).';
  }

  function idDe(ref) { return (ref && ref.id) ? ref.id : ref; }

  // --- Alcance: vehículos activos dentro del grupo raíz ---------------------------
  function obtenerAlcance() {
    return Promise.all([apiCall('Get', { typeName: 'Device' }), apiCall('Get', { typeName: 'Group' })]).then(function (r) {
      var devices = r[0] || [], grupos = r[1] || [];
      var porId = {}, padre = {};
      grupos.forEach(function (g) { if (g && g.id) porId[g.id] = g; });
      grupos.forEach(function (g) { (g.children || []).forEach(function (h) { padre[idDe(h)] = g.id; }); });

      var objetivo = NOMBRE_GRUPO_RAIZ.trim().toLowerCase(), raiz = null;
      grupos.forEach(function (g) { if (!raiz && g && typeof g.name === 'string' && g.name.trim().toLowerCase() === objetivo) raiz = g; });
      if (!raiz) throw new Error("No se encontró el grupo '" + NOMBRE_GRUPO_RAIZ + "' en Geotab.");
      var raizHijos = {};
      (raiz.children || []).forEach(function (h) { raizHijos[idDe(h)] = true; });

      function dentroDeRaiz(gid) {
        for (var d = 0; gid && d < 30; d++) { if (gid === raiz.id) return true; gid = padre[gid]; }
        return false;
      }

      var ahora = Date.now(), vehiculos = [];
      devices.forEach(function (dev) {
        if (!(dev.groups || []).some(function (g) { return dentroDeRaiz(idDe(g)); })) return;
        var hasta = dev.activeTo ? Date.parse(dev.activeTo) : NaN;
        if (!isNaN(hasta) && hasta < ahora) return;                       // dado de baja
        var ciudad = null, ancestros = {};   // ancestros: para el filtro "Grupos" de MyGeotab (enFiltroGrupos en ui.js)
        (dev.groups || []).forEach(function (g) {
          var gid = idDe(g);
          for (var d = 0; gid && d < 30; d++) {
            ancestros[gid] = true;
            var nombre = ((porId[gid] && porId[gid].name) || '').trim();
            if (!ciudad && raizHijos[gid] && GRUPOS_RAIZ_NO_CIUDAD.indexOf(nombre.toLowerCase()) === -1) ciudad = nombre;
            gid = padre[gid];
          }
        });
        vehiculos.push({ id: dev.id, nombre: dev.name || dev.id, ciudad: NOMBRE_CIUDAD[ciudad] || ciudad || 'Sin ciudad', ancestros: ancestros });
      });
      vehiculos.sort(function (a, b) { return a.nombre < b.nombre ? -1 : a.nombre > b.nombre ? 1 : 0; });
      return vehiculos;
    });
  }

  // Medianoche de Bogotá (UTC-5, sin horario de verano) del instante dado
  function medianocheBogota(ms) { var d = new Date(ms - 5 * 3600000); d.setUTCHours(0, 0, 0, 0); return d.getTime() + 5 * 3600000; }

  // Eventos de la regla de hoy. Si falla, el tablero sigue y la tarjeta no muestra la fila "Hoy" (excesosHoyPorRango da null).
  function cargarExcesos(ahora) {
    var dia = medianocheBogota(ahora), primera = diaExcesos !== dia;
    return apiCall('Get', { typeName: 'ExceptionEvent', search: { ruleSearch: { id: ID_REGLA_VELOCIDAD },
      fromDate: new Date(primera ? dia : ahora - 15 * 60000).toISOString(), toDate: new Date(ahora).toISOString() } })
      .then(function (evs) {
        if (primera) { excesos = {}; picosExceso = {}; diaExcesos = dia; }
        (evs || []).forEach(function (e) {
          var desde = Date.parse(e.activeFrom);
          if (desde >= dia) excesos[e.id] = { device: idDe(e.device), desde: desde, hasta: Date.parse(e.activeTo) };
        });
      }, function () { diaExcesos = null; });
  }

  function apiMultiCall(llamadas) {
    return conTimeout(function () {
      return new Promise(function (resolve, reject) { api.multiCall(llamadas, resolve, reject); });
    }, 'multiCall');
  }

  // Pico de velocidad de los excesos de hoy (cerrados hace más de 2 min) de los vehículos dados: una consulta de la
  // velocidad del motor por evento, solo una vez por evento. Se pide solo para los que están en alarma.
  // Devuelve true si llegó algo nuevo (hay que repintar). Si falla, la tarjeta muestra los excesos sin rango.
  function cargarPicosExcesos(idsVehiculos, ahora) {
    var pendientes = Object.keys(excesos).filter(function (k) {
      var e = excesos[k];
      return idsVehiculos[e.device] && !(k in picosExceso) && !isNaN(e.hasta) && e.hasta < ahora - 2 * 60000;
    }).slice(0, 100);   // tope por refresco: el resto llega en los siguientes
    if (!pendientes.length) return Promise.resolve(false);
    return apiMultiCall(pendientes.map(function (k) {
      var e = excesos[k];
      return ['Get', { typeName: 'StatusData', search: { diagnosticSearch: { id: ID_DIAG_VELOCIDAD }, deviceSearch: { id: e.device },
        fromDate: new Date(e.desde).toISOString(), toDate: new Date(e.hasta).toISOString() } }];
    })).then(function (rs) {
      pendientes.forEach(function (k, i) {
        var e = excesos[k], pico = null;
        // Geotab devuelve también la última lectura anterior a fromDate: solo cuentan las del evento
        (rs[i] || []).forEach(function (f) {
          var t = Date.parse(f.dateTime), v = Number(f.data);
          if (t >= e.desde && t <= e.hasta && (pico === null || v > pico)) pico = v;
        });
        picosExceso[k] = pico;
      });
      return true;
    }, function (err) { console.error('Velocidad: no se pudo leer el pico de los excesos de hoy:', err); return false; });
  }

  // Excesos de hoy del vehículo por rango, contando el de ahora (picoActual): { 1: baja, 2: media, 3: alta, sinDato, total }.
  // sinDato = excesos cuyo pico todavía no se leyó (o sin lecturas de velocidad dentro del evento). null si no hay eventos.
  function excesosHoyPorRango(idVehiculo, desdeRacha, picoActual) {
    if (diaExcesos === null) return null;
    var r = { 1: 0, 2: 0, 3: 0, sinDato: 0, total: 0 };
    function sumar(pico) {
      r.total++;
      if (pico === null || pico === undefined) { r.sinDato++; return; }
      var s = severidadDe(pico);
      r[s ? s.nivel : 1]++;   // la regla ya disparó (> 50 km/h): un pico leído por debajo cuenta como baja
    }
    Object.keys(excesos).forEach(function (k) {
      var e = excesos[k];
      if (e.device === idVehiculo && e.hasta < desdeRacha - 60000) sumar(picosExceso[k]);
    });
    sumar(picoActual);
    return r;
  }

  // --- Velocidad: últimos VENTANA_MIN minutos de toda la flota + estado de comunicación ---
  function cargarVelocidades() {
    var ahora = Date.now();
    return Promise.all([
      apiCall('Get', {
        typeName: 'StatusData',
        search: { diagnosticSearch: { id: ID_DIAG_VELOCIDAD }, fromDate: new Date(ahora - VENTANA_MIN * 60000).toISOString(), toDate: new Date(ahora).toISOString() },
        resultsLimit: LIMITE_PAGINA_STATUSDATA
      }),
      apiCall('Get', { typeName: 'DeviceStatusInfo' }),
      cargarExcesos(ahora)
    ]).then(function (r) {
      var filas = r[0] || [], lecturas = {}, info = {};
      filas.forEach(function (f) {
        var id = idDe(f.device);
        (lecturas[id] = lecturas[id] || []).push([Date.parse(f.dateTime), Number(f.data)]);
      });
      Object.keys(lecturas).forEach(function (id) { lecturas[id].sort(function (a, b) { return a[0] - b[0]; }); });
      (r[1] || []).forEach(function (s) { info[idDe(s.device)] = { comunica: !!s.isDeviceCommunicating, t: Date.parse(s.dateTime), lat: s.latitude, lon: s.longitude }; });
      return { ahora: ahora, lecturas: lecturas, info: info, truncado: filas.length >= LIMITE_PAGINA_STATUSDATA };
    });
  }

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

};
