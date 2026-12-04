/* ARCHIVO GENERADO por herramientas/construir_addin_temperatura.py -- NO EDITAR A MANO.
   Editar _build_temperatura/*.js (o _build_regeneracion_comun/ui.js) y volver a ejecutar el script. */

geotab.addin.seguimientoTemperatura = function () {
  'use strict';

  // ============================================================================
  // LÓGICA PURA (sin Geotab ni pantalla): reglas de temperatura -> episodios por vehículo.
  //
  // Las reglas de Geotab de temperatura del motor (medido 2026-11-28, 8 reglas, todas sobre
  // "Temperatura del refrigerante del motor"):
  //   - una GENERAL, sin motor en el nombre ('V_TEMPERATURA DE MOTOR MÁXIMA', > 104 °C 30 s con
  //     ignición, toda la flota) -> nivel MEDIA;
  //   - una por MOTOR, con el motor entre paréntesis ('V_TEMPERATURA MÁXIMA MOTOR (L9)' > 107 °C,
  //     '(B 6.7)' > 107, '(X12)' > 101, '(ISF 3.8)' > 110...) -> nivel ALTA.
  // Los umbrales se leen de la condición de cada regla: si alguien los cambia en Geotab, el
  // tablero lo sigue sin tocar el código.
  // Un EPISODIO junta los eventos del mismo vehículo que se pisan o están a menos de
  // UNIR_EVENTOS_MIN (la general y la del motor saltan casi juntas en el mismo calentón).
  // ============================================================================

  var ID_DIAG_REFRIGERANTE = 'DiagnosticEngineCoolantTemperatureId';
  var UNIR_EVENTOS_MIN = 3;
  var MS_MIN = 60000, MS_HORA = 3600000, MS_DIA = 86400000;

  // Umbral y duración mínima de una regla, leídos de su condición. null si no es de temperatura del refrigerante.
  function leerReglaTemperatura(regla) {
    var umbral = null, duracion = null, usaRefrigerante = false;
    (function recorrer(c) {
      if (!c) return;
      if (c.conditionType === 'DurationLongerThan' && duracion === null) duracion = Number(c.value);
      if (c.conditionType === 'IsValueMoreThan' && (c.children || []).some(function (h) {
        return h && h.diagnostic && (h.diagnostic.id || h.diagnostic) === ID_DIAG_REFRIGERANTE;
      })) { umbral = Number(c.value); usaRefrigerante = true; }
      (c.children || []).forEach(recorrer);
    })(regla.condition);
    if (!usaRefrigerante || isNaN(umbral)) return null;
    var motor = /\(([^)]+)\)\s*$/.exec(regla.name || '');
    return {
      id: regla.id, nombre: regla.name, umbral: umbral, duracionSeg: duracion,
      motor: motor ? motor[1].trim() : null, general: !motor,
      grupos: (regla.groups || []).map(function (g) { return g.id || g; })
    };
  }

  // eventos: [{ device, regla (objeto de leerReglaTemperatura), ini, fin }] (ms). Devuelve episodios por vehículo, del más reciente al más viejo.
  function armarEpisodios(eventos) {
    var porDev = {};
    eventos.forEach(function (e) { (porDev[e.device] = porDev[e.device] || []).push(e); });
    var episodios = [];
    Object.keys(porDev).forEach(function (dev) {
      var lista = porDev[dev].sort(function (a, b) { return a.ini - b.ini; }), actual = null;
      lista.forEach(function (e) {
        if (actual && e.ini <= actual.fin + UNIR_EVENTOS_MIN * MS_MIN) {
          actual.fin = Math.max(actual.fin, e.fin); actual.eventos.push(e);
        } else {
          actual = { device: dev, ini: e.ini, fin: e.fin, eventos: [e] };
          episodios.push(actual);
        }
      });
    });
    episodios.forEach(function (ep) {
      var altas = ep.eventos.filter(function (e) { return !e.regla.general; });
      var generales = ep.eventos.filter(function (e) { return e.regla.general; });
      ep.nivel = altas.length ? 'ALTA' : 'MEDIA';
      ep.reglaAlta = altas.length ? altas[0].regla : null;
      ep.umbralMedia = generales.length ? generales[0].regla.umbral : null;
      ep.segAlta = altas.length ? segundosUnion(altas) : 0;
      ep.seg = (ep.fin - ep.ini) / 1000;
      ep.clave = ep.device + '|' + ep.ini;
    });
    return episodios.sort(function (a, b) { return b.ini - a.ini; });
  }

  // Segundos cubiertos por la unión de intervalos [ini, fin].
  function segundosUnion(lista) {
    var orden = lista.slice().sort(function (a, b) { return a.ini - b.ini; }), total = 0, a = null, b = null;
    orden.forEach(function (e) {
      if (a === null || e.ini > b) { if (a !== null) total += b - a; a = e.ini; b = e.fin; } else b = Math.max(b, e.fin);
    });
    if (a !== null) total += b - a;
    return total / 1000;
  }

  // Lecturas [[t, °C]] ordenadas -> máximo en [ini, fin], la anterior a ini y la última hasta fin.
  function resumenLecturas(lecturas, ini, fin) {
    var max = null, previa = null, ultima = null;
    lecturas.forEach(function (p) {
      if (p[0] < ini) previa = p;
      else if (p[0] <= fin) {
        ultima = p;
        if (!max || p[1] > max[1]) max = p;
      }
    });
    return { max: max, previa: previa, ultima: ultima };
  }

  // ============================================================================
  // CAPA DE DATOS: API de Geotab, alcance (grupo *Promoambiental), reglas y eventos de
  // temperatura, y lecturas del refrigerante.
  //
  // Volumen medido (2026-11-28): el refrigerante llega cada ~1,5 min por vehículo con el motor
  // encendido; toda la flota son ~600 filas por hora. Por eso NO se baja el periodo completo:
  // se pide solo la ventana de cada episodio (decenas de filas) y, para "en curso", los
  // últimos VENTANA_ACTUAL_MIN minutos de la flota.
  // ============================================================================

  var api = null;
  var state = null;

  var NOMBRE_GRUPO_RAIZ = '*Promoambiental';   // la base de Geotab se comparte con otras cuentas: se acota por este grupo
  var LIMITE_PAGINA_STATUSDATA = 50000;
  var TIMEOUT_LLAMADA_MS = 60000;
  var MARGEN_GRAFICA_MIN = 10;     // minutos de lecturas antes y después de cada episodio, para ver de dónde venía
  var VENTANA_ACTUAL_MIN = 20;     // lectura "actual" del refrigerante de la flota
  var CONSULTAS_A_LA_VEZ = 6;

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
  function iso(ms) { return new Date(ms).toISOString(); }

  // --- Alcance: vehículos activos dentro del grupo raíz, con su ciudad y los grupos ancestros (para saber qué regla de motor les aplica) ---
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

      var ahora = Date.now(), vehiculos = {};
      devices.forEach(function (dev) {
        var ancestros = {};
        (dev.groups || []).forEach(function (g) {
          for (var gid = idDe(g), d = 0; gid && d < 30; d++) { ancestros[gid] = true; gid = padre[gid]; }
        });
        if (!ancestros[raiz.id]) return;
        var hasta = dev.activeTo ? Date.parse(dev.activeTo) : NaN;
        if (!isNaN(hasta) && hasta < ahora) return;                       // dado de baja
        var ciudad = null;
        Object.keys(ancestros).forEach(function (gid) {
          var nombre = ((porId[gid] && porId[gid].name) || '').trim();
          if (!ciudad && raizHijos[gid] && GRUPOS_RAIZ_NO_CIUDAD.indexOf(nombre.toLowerCase()) === -1) ciudad = nombre;
        });
        vehiculos[dev.id] = { id: dev.id, nombre: dev.name || dev.id, ciudad: NOMBRE_CIUDAD[ciudad] || ciudad || 'Sin ciudad', ancestros: ancestros };
      });
      return vehiculos;
    });
  }

  function obtenerReglas() {
    return apiCall('Get', { typeName: 'Rule' }).then(function (reglas) {
      return (reglas || []).map(leerReglaTemperatura).filter(function (r) { return r; });
    });
  }

  // Eventos de todas las reglas de temperatura en [desde, hasta], solo de vehículos del alcance.
  function obtenerEventos(reglas, vehiculos, desde, hasta) {
    return Promise.all(reglas.map(function (regla) {
      return apiCall('Get', {
        typeName: 'ExceptionEvent',
        search: { ruleSearch: { id: regla.id }, fromDate: iso(desde), toDate: iso(hasta) },
        resultsLimit: 5000
      }).then(function (evs) {
        return (evs || []).filter(function (e) { return vehiculos[idDe(e.device)] && e.state !== 'ExceptionEventStateInvalidId'; }).map(function (e) {
          return { device: idDe(e.device), regla: regla, ini: Date.parse(e.activeFrom), fin: Math.min(Date.parse(e.activeTo), hasta) };   // un evento abierto puede traer activeTo lejano
        });
      });
    })).then(function (listas) { return [].concat.apply([], listas); });
  }

  function lecturasRefrigerante(busqueda) {
    return apiCall('Get', { typeName: 'StatusData', search: busqueda, resultsLimit: LIMITE_PAGINA_STATUSDATA }).then(function (filas) {
      return (filas || []).map(function (f) { return { dev: idDe(f.device), p: [Date.parse(f.dateTime), Number(f.data)] }; });
    });
  }

  // Última lectura del refrigerante de cada vehículo (últimos VENTANA_ACTUAL_MIN min).
  function lecturaActual(ahora) {
    return lecturasRefrigerante({ diagnosticSearch: { id: ID_DIAG_REFRIGERANTE }, fromDate: iso(ahora - VENTANA_ACTUAL_MIN * MS_MIN), toDate: iso(ahora) })
      .then(function (filas) {
        var ultima = {};
        filas.forEach(function (f) { if (!ultima[f.dev] || f.p[0] > ultima[f.dev][0]) ultima[f.dev] = f.p; });
        return ultima;
      });
  }

  // Lugar de cada episodio (pedido 2026-12-02): la posición GPS más cercana al inicio del evento y su dirección.
  // Los LogRecord llegan cada 15 s a 3 min según el movimiento: se busca de 15 min antes a 2 min después del inicio.
  // Se guarda en cache por episodio (el inicio no cambia); si la consulta falla se reintenta en el próximo refresco.
  var LUGAR_ANTES_MIN = 15, LUGAR_DESPUES_MIN = 2;
  // Dentro del relleno Geotab da "Vía Sin Nombre, Bogotá": se usa el nombre del mapa (pedido 2026-12-02).
  // shortcut: id fijo de la zona "BOGOTÁ-PARQUE DE INNOVACION DOÑA JUANA"; si la borran o la rehacen, cambiar el id aquí.
  var ZONAS_CON_NOMBRE = { b28CA: 'Relleno Sanitario Doña Juana' };
  function cargarLugaresEpisodios(episodios, cache) {
    var pendientes = episodios.filter(function (ep) { return !cache[ep.clave]; });
    var nuevos = [], i = 0;
    function siguiente() {
      if (i >= pendientes.length) return Promise.resolve();
      var ep = pendientes[i++];
      return apiCall('Get', { typeName: 'LogRecord', resultsLimit: 500, search: {
        deviceSearch: { id: ep.device }, fromDate: iso(ep.ini - LUGAR_ANTES_MIN * MS_MIN), toDate: iso(ep.ini + LUGAR_DESPUES_MIN * MS_MIN) } })
        .then(function (logs) {
          var mejor = null;
          (logs || []).forEach(function (l) {
            if (typeof l.latitude !== 'number' || typeof l.longitude !== 'number' || (l.latitude === 0 && l.longitude === 0)) return;
            var d = Math.abs(Date.parse(l.dateTime) - ep.ini);
            if (!mejor || d < mejor.d) mejor = { d: d, lat: l.latitude, lon: l.longitude };
          });
          cache[ep.clave] = mejor ? { lat: mejor.lat, lon: mejor.lon, dir: null } : { sinGps: true };
          if (mejor) nuevos.push(cache[ep.clave]);
        }, function () { /* sin posición por ahora */ })
        .then(siguiente);
    }
    var hilos = [];
    for (var k = 0; k < CONSULTAS_A_LA_VEZ; k++) hilos.push(siguiente());
    return Promise.all(hilos).then(function () {
      if (!nuevos.length) return;
      // la dirección es un adorno: si GetAddresses falla, queda el punto (el enlace al mapa sigue sirviendo)
      return apiCall('GetAddresses', { coordinates: nuevos.map(function (p) { return { x: p.lon, y: p.lat }; }), movingAddresses: false })
        .then(function (dirs) {
          (dirs || []).forEach(function (d, j) {
            if (!nuevos[j] || !d) return;
            var zona = (d.zones || []).map(function (z) { return ZONAS_CON_NOMBRE[idDe(z)]; }).filter(Boolean)[0];
            if (zona) nuevos[j].dir = zona;
            else if (d.formattedAddress) nuevos[j].dir = d.formattedAddress.replace(/,\s*Colombia\s*$/i, '');
          });
        }, function () { /* sin direcciones */ });
    });
  }

  // Lecturas de la ventana de cada episodio. Las de episodios cerrados se guardan en cache (no cambian).
  function cargarLecturasEpisodios(episodios, cache, ahora, alAvanzar) {
    var pendientes = episodios.filter(function (ep) { return !cache[ep.clave] || ep.fin > ahora - 15 * MS_MIN; });
    var hechos = 0, i = 0;
    function siguiente() {
      if (i >= pendientes.length) return Promise.resolve();
      var ep = pendientes[i++];
      return lecturasRefrigerante({
        deviceSearch: { id: ep.device }, diagnosticSearch: { id: ID_DIAG_REFRIGERANTE },
        fromDate: iso(ep.ini - MARGEN_GRAFICA_MIN * MS_MIN), toDate: iso(Math.min(ahora, ep.fin + MARGEN_GRAFICA_MIN * MS_MIN))
      }).then(function (filas) {
        cache[ep.clave] = filas.map(function (f) { return f.p; }).sort(function (a, b) { return a[0] - b[0]; });
        hechos++;
        if (alAvanzar) alAvanzar(hechos, pendientes.length);
        return siguiente();
      });
    }
    var hilos = [];
    for (var k = 0; k < CONSULTAS_A_LA_VEZ; k++) hilos.push(siguiente());
    return Promise.all(hilos);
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
  // PANTALLA: Seguimiento de Temperatura del Motor (tema oscuro, el mismo de Regeneraciones y Velocidad)
  //
  // Arriba, quién está caliente AHORA (última lectura del refrigerante sobre su umbral). Debajo, la
  // tabla de vehículos con eventos en el periodo. Un clic abre el EXPEDIENTE DEL MÓVIL: resumen de
  // duraciones y una tarjeta por evento con la curva del refrigerante, con imagen para WhatsApp.
  // El expediente es un solo SVG: el mismo dibujo se ve en el modal y se convierte en la imagen.
  // ============================================================================

  var REFRESCO_MS = 60 * 1000;   // v1.1: cada minuto, para que la alarma llegue a tiempo (lo cerrado va en caché)
  var EN_CURSO_MAX_MIN = 15;        // una lectura más vieja que esto no se presenta como "caliente ahora"
  var HUECO_SIN_LECTURAS_MIN = 3;   // más que esto entre dos lecturas: línea discontinua (el dato llega cada ~1,5 min)
  var EVENTOS_EN_IMAGEN = 1;        // v1.18 (pedido del usuario): la imagen lleva resumen + el evento más reciente; el modal, todos
  var PERIODOS = [{ valor: '1', etiqueta: 'Últimas 24 h' }, { valor: '7', etiqueta: 'Últimos 7 días' }, { valor: '30', etiqueta: 'Últimos 30 días' }];

  var elementos = {};
  var alcance = null, reglas = null, datos = null;
  var cacheLecturas = {};
  var cacheLugares = {};                // clave del episodio -> { lat, lon, dir } (ver cargarLugaresEpisodios)
  var filtros = { dias: 7, ciudad: '', busqueda: '' };
  var cargando = false, temporizador = null;

  var D = {
    // azul marino del diseño de referencia que mandó el usuario (2026-12-01)
    bg: '#0D1526', panel: '#152036', panelAlt: '#121B2E', panelSoft: '#1C2A44', border: '#2A3A57', borde2: '#22304A',
    text: '#F1F5F9', textSoft: '#CBD5E1', muted: '#94A3B8', faint: '#64748B',
    verde: '#00D084', rojo: '#FF4D4F', rojoTxt: '#FF8587', naranja: '#FB923C', azul: '#4EA8FF', linea: '#4EA8FF'
  };
  var NIVEL = {
    ALTA: { color: '#FF4D4F', txt: '#FF8587', fondo: 'rgba(255,77,79,0.15)', borde: 'rgba(255,77,79,0.45)', banda: 'rgba(255,77,79,0.13)' },
    MEDIA: { color: '#FB923C', txt: '#FB923C', fondo: 'rgba(249,115,22,0.16)', borde: 'rgba(249,115,22,0.5)', banda: 'rgba(250,173,20,0.10)' }
  };

  var ICONOS = {
    termometro: '<path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z"/>',
    copiar: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    descargar: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    cerrar: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    campana: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    buscar: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    camion: '<rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
    triangulo: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    llama: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    reloj: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    actualizar: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>'
  };
  // Tono de cada tarjeta KPI: [r,g,b] para el degradado, el borde y el brillo
  var TONO = { verde: [0, 208, 132], gris: [148, 163, 184], azul: [78, 168, 255], rojo: [255, 77, 79] };
  function rgba(t, a) { return 'rgba(' + TONO[t].join(',') + ',' + a + ')'; }
  function crearIcono(nombre, lado, color) {
    var el = crear('span', { display: 'inline-flex', width: lado, height: lado, flex: 'none' });
    if (color) el.style.color = color;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONOS[nombre] + '</svg>';
    return el;
  }

  // --- Formato ---------------------------------------------------------------------------
  function fmtDur(seg) {
    seg = Math.round(seg);
    if (seg < 60) return seg + ' s';
    var h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60), s = seg % 60;
    if (h) return h + ' h ' + m + ' min';
    return m + ' min' + (s ? ' ' + s + ' s' : '');
  }
  function fmtHoraSeg(ms) { var d = new Date(ms - 5 * MS_HORA); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds()); }
  function fmtDiaMes(ms) { var p = partesBogota(ms); return pad2(p.d) + '/' + pad2(p.m + 1); }
  function fmtFechaSeg(ms) { return fmtDiaMes(ms) + ' ' + fmtHoraSeg(ms); }
  function fmtFechaCorta(ms) { var p = partesBogota(ms); return fmtDiaMes(ms) + ' ' + pad2(p.h) + ':' + pad2(p.mi); }
  function fmtFechaCompleta(ms) { var p = partesBogota(ms); return pad2(p.d) + '/' + pad2(p.m + 1) + '/' + p.a + ' ' + pad2(p.h) + ':' + pad2(p.mi); }
  function fmtC(v) { return v === null || v === undefined ? '—' : Math.round(v) + ' °C'; }
  function hace(ms) { return 'hace ' + fmtDur(Math.max(0, (datos.ahora - ms) / 1000)); }
  function numeroTabular(el) { el.style.fontVariantNumeric = 'tabular-nums'; return el; }
  function partesNombre(nombre) {
    var p = String(nombre).split('-');
    return { codigo: p.length > 1 ? p[0] : nombre, placa: p.length > 1 ? p.slice(1).join('-') : '' };
  }

  // --- Cálculo -----------------------------------------------------------------------------
  function reglasDe(v) {
    function cubre(r) { return r.grupos.some(function (g) { return v.ancestros[g]; }); }
    var motor = reglas.filter(function (r) { return !r.general && cubre(r); });
    var general = reglas.filter(function (r) { return r.general && cubre(r); });
    return {
      motor: motor.map(function (r) { return r.motor; }).join(' / ') || null,
      umbralAlta: motor.length ? Math.min.apply(null, motor.map(function (r) { return r.umbral; })) : null,
      umbralMedia: general.length ? Math.min.apply(null, general.map(function (r) { return r.umbral; })) : null
    };
  }

  function construirFilas() {
    var porDev = {};
    datos.episodios.forEach(function (ep) { (porDev[ep.device] = porDev[ep.device] || []).push(ep); });
    var filas = [];
    Object.keys(alcance).forEach(function (id) {
      var v = alcance[id], eps = porDev[id] || [], rg = reglasDe(v), act = datos.actual[id] || null;
      var umbralActual = rg.umbralMedia !== null ? rg.umbralMedia : rg.umbralAlta;
      var enCurso = !!(act && umbralActual !== null && act[1] > umbralActual && datos.ahora - act[0] <= EN_CURSO_MAX_MIN * MS_MIN);
      if (!eps.length && !enCurso) return;
      var max = null;
      eps.forEach(function (ep) {
        var m = resumenLecturas(cacheLecturas[ep.clave] || [], ep.ini, ep.fin).max;
        ep.max = m;
        if (m && (!max || m[1] > max[1])) max = m;
      });
      filas.push({
        v: v, rg: rg, episodios: eps, actual: act, enCurso: enCurso, max: max,
        nAlta: eps.filter(function (e) { return e.nivel === 'ALTA'; }).length,
        seg: eps.reduce(function (s, e) { return s + e.seg; }, 0),
        largo: eps.reduce(function (m, e) { return !m || e.seg > m.seg ? e : m; }, null),
        ultimo: eps.length ? eps[0].fin : null
      });
    });
    return filas.sort(function (a, b) { return (b.enCurso - a.enCurso) || ((b.ultimo || 0) - (a.ultimo || 0)); });
  }

  function cargar(primera) {
    if (cargando) return;
    cargando = true;
    elementos.botonActualizar.disabled = true; elementos.botonActualizar.style.opacity = '0.6';
    if (primera || !datos) mensajeOscuro(elementos.tabla, 'Leyendo las reglas y eventos de temperatura…');
    var ahora = Date.now(), dias = filtros.dias;
    (alcance ? Promise.resolve() : Promise.all([obtenerAlcance(), obtenerReglas()]).then(function (r) { alcance = r[0]; reglas = r[1]; }))
      .then(function () {
        if (!reglas.length) throw new Error('No se encontró ninguna regla de Geotab sobre la temperatura del refrigerante del motor.');
        return Promise.all([obtenerEventos(reglas, alcance, ahora - dias * MS_DIA, ahora), lecturaActual(ahora)]);
      })
      .then(function (r) {
        var episodios = armarEpisodios(r[0]);
        return cargarLecturasEpisodios(episodios, cacheLecturas, ahora, function (h, t) {
          if (!datos) mensajeOscuro(elementos.tabla, 'Leyendo la temperatura de cada evento… ' + h + ' de ' + t);
        }).then(function () {
          if (!datos) mensajeOscuro(elementos.tabla, 'Buscando el lugar de cada evento…');
          return cargarLugaresEpisodios(episodios, cacheLugares);
        }).then(function () { return { ahora: ahora, dias: dias, episodios: episodios, actual: r[1] }; });
      })
      .then(function (d) { datos = d; elementos.aviso.textContent = ''; pintar(); })
      .catch(function (err) {
        console.error('Seguimiento de Temperatura:', err);
        if (!datos) mensajeOscuro(elementos.tabla, 'No se pudo cargar la información', describirError(err), D.rojo);
        else elementos.aviso.textContent = '⚠ No se pudo actualizar (' + describirError(err) + '). Se muestra la última lectura.';
      })
      .then(function () {
        cargando = false; elementos.botonActualizar.disabled = false; elementos.botonActualizar.style.opacity = '1';
        // cambiaron el periodo mientras cargaba (solo si este periodo sí cargó: si falló, no reintenta en bucle)
        if (datos && datos.dias === dias && dias !== filtros.dias) cargar(false);
      });
  }

  // --- Alarma en pantalla (v1.1, igual que Alertas por Severidad) ----------------------------
  // Suena y muestra la franja cuando: un vehículo entra en "Calientes ahora" (clave por nivel: si pasa de MEDIA a ALTA
  // vuelve a sonar) o aparece un evento ALTA nuevo de las reglas. La clave se libera cuando deja de estar activa, así
  // que si se enfría y vuelve a calentarse avisa otra vez. La primera vez en este navegador se siembra en silencio.
  var CLAVE_ALARMA = 'seguimientoTemperatura.alertados';
  var REPETIR_ALARMA_MS = 5 * 60 * 1000, TOPE_REPETICIONES = 6;   // insiste ~30 min si nadie la marca como vista
  var TONOS = {
    ALTA: { tipo: 'square', alta: 900, baja: 650, pulso: 0.18, veces: 6 },
    MEDIA: { tipo: 'triangle', alta: 600, baja: 450, pulso: 0.3, veces: 4 }
  };
  var alertados = null, primeraVez = false, audioCtx = null, repeticion = null;

  function leerAlertados() {
    try {
      var g = JSON.parse(localStorage.getItem(CLAVE_ALARMA) || 'null');
      if (g === null) primeraVez = true;
      return g || {};
    } catch (e) { return {}; }
  }
  function guardarAlertados() {
    try { localStorage.setItem(CLAVE_ALARMA, JSON.stringify(alertados)); } catch (e) { /* sin localStorage: sigue en memoria */ }
  }

  function sonar(nivel) {
    var t = TONOS[nivel];
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      // sin un clic previo el audio sigue suspendido: no se encola (sonaría todo junto al primer clic); la franja sí se ve
      if (audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime, osc = audioCtx.createOscillator(), gan = audioCtx.createGain();
      osc.type = t.tipo;
      for (var i = 0; i < t.veces; i++) osc.frequency.setValueAtTime(i % 2 ? t.baja : t.alta, t0 + i * t.pulso);
      gan.gain.setValueAtTime(0.1, t0);   // pitido a un tercio (2026-12-02): que la voz de Dora se oiga por encima
      gan.gain.setValueAtTime(0.0001, t0 + t.veces * t.pulso);
      osc.connect(gan); gan.connect(audioCtx.destination);
      osc.start(t0); osc.stop(t0 + t.veces * t.pulso + 0.05);
    } catch (e) { console.error('Temperatura: no se pudo reproducir la alarma:', e); }
  }

  function detenerRepeticion() {
    if (repeticion) { clearInterval(repeticion); repeticion = null; }
  }
  function cerrarAlarma() {
    elementos.franja.style.display = 'none';
    elementos.puntoCampana.style.display = 'none';
    elementos.campana.title = 'Sin alertas nuevas';
    detenerRepeticion();
  }

  function mostrarAlarma(nuevos, nivel, dichos) {
    var franja = vaciar(elementos.franja), NV = NIVEL[nivel];
    aplicarEstilo(franja, { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', background: NV.fondo,
      border: '1px solid ' + NV.borde, borderLeft: '5px solid ' + NV.color, borderRadius: '10px', padding: '12px 16px' });
    var cont = crear('div', { display: 'flex', gap: '12px', alignItems: 'flex-start' });
    cont.appendChild(crearIcono('termometro', '24px', NV.color));
    var texto = crear('div');
    texto.appendChild(crear('div', { fontWeight: '800', color: '#FFFFFF', marginBottom: '4px' }, nuevos.length + ' alerta(s) nueva(s) de temperatura'));
    nuevos.slice(0, 6).forEach(function (n) { texto.appendChild(crear('div', { fontSize: '0.85rem', color: D.textSoft }, '• ' + n)); });
    if (nuevos.length > 6) texto.appendChild(crear('div', { fontSize: '0.85rem', color: D.textSoft }, '… y ' + (nuevos.length - 6) + ' más.'));
    cont.appendChild(texto);
    franja.appendChild(cont);
    var x = crear('button', { background: 'transparent', border: '1px solid #4B5563', borderRadius: '6px', color: D.muted, cursor: 'pointer', padding: '6px 10px', fontFamily: T.font, fontSize: '0.8rem' }, 'Marcar como vistas');
    x.type = 'button';
    x.addEventListener('click', cerrarAlarma);
    franja.appendChild(x);
    elementos.puntoCampana.style.display = 'block';
    elementos.campana.title = 'Hay alertas nuevas. Clic para marcarlas como vistas.';
    sonar(nivel);
    hablar(frasesParaDecir(dichos), TONOS[nivel].veces * TONOS[nivel].pulso * 1000 + 300);   // la voz solo la primera vez; las repeticiones pitan
    detenerRepeticion();
    var quedan = TOPE_REPETICIONES;
    repeticion = setInterval(function () {
      if (quedan-- <= 0 || elementos.franja.style.display === 'none') { detenerRepeticion(); return; }
      sonar(nivel);
    }, REPETIR_ALARMA_MS);
  }

  // Cuántos eventos de temperatura lleva hoy (2026-12-03): episodios que tocan el día de Bogotá (UTC-5). El periodo más
  // corto (24 h) siempre cubre desde medianoche, así que no hace falta otra consulta.
  function eventosHoy(f) {
    var d = new Date(datos.ahora - 5 * MS_HORA);
    d.setUTCHours(0, 0, 0, 0);
    var dia = d.getTime() + 5 * MS_HORA;
    return f.episodios.filter(function (ep) { return ep.fin >= dia; }).length;
  }
  function conteoHablado(n) {
    if (!n) return [];   // evento ALTA de ayer (la alarma mira 24 h): no hay conteo de hoy que decir
    return [{ texto: n === 1 ? 'Es su primer evento de temperatura hoy.' : 'Lleva ' + n + ' eventos de temperatura hoy.', clave: 'hoy|' + n }];
  }

  // Vigila TODA la flota (así, al volver a "Todas", no suena de golpe lo ya visto), pero solo suena y se muestra lo de
  // la ciudad elegida (2026-12-01, pedido del usuario).
  function revisarAlarma(todas) {
    if (alertados === null) alertados = leerAlertados();
    var activas = {}, nuevos = [], dichos = [], nivelMax = 'MEDIA', enCiudad = true;
    function anotar(clave, texto, nivel, dicho) {
      activas[clave] = true;
      if (alertados[clave]) return;
      alertados[clave] = true;
      if (!enCiudad) return;
      nuevos.push(texto);
      dichos.push(dicho);
      if (nivel === 'ALTA') nivelMax = 'ALTA';
    }
    function conLugar(texto, ep) { var l = lugarDe(ep); return l ? texto + ' · 📍 ' + l.texto : texto; }
    todas.forEach(function (f) {
      enCiudad = (!filtros.ciudad || f.v.ciudad === filtros.ciudad) && enFiltroGrupos(f.v.ancestros);   // y el filtro "Grupos" de MyGeotab
      if (f.enCurso) {
        var alta = f.rg.umbralAlta !== null && f.actual[1] > f.rg.umbralAlta;
        var epCurso = f.episodios.length && datos.ahora - f.episodios[0].fin <= EN_CURSO_MAX_MIN * MS_MIN ? f.episodios[0] : null;
        anotar('cal|' + f.v.id + '|' + (alta ? 'ALTA' : 'MEDIA'), conLugar(f.v.nombre + ' — caliente ahora: ' + fmtC(f.actual[1]) + ' (' + (alta ? 'ALTA' : 'MEDIA') + ')', epCurso), alta ? 'ALTA' : 'MEDIA',
          // misma frase que graba herramientas/grabar_voz_dora.py (frases_temperatura): la clave elige el audio de Dora
          [{ texto: movilHablado(f.v.nombre) + ', temperatura del motor en nivel ' + (alta ? 'alto.' : 'medio.'), clave: claveMovil(f.v.nombre) + '|' + (alta ? 'ALTA' : 'MEDIA') },
           { texto: 'Está en ' + Math.round(f.actual[1]) + ' grados.', clave: 'esta|' + Math.round(f.actual[1]) }]   // segunda oración con el número
            .concat(lugarHablado(epCurso) || []).concat(conteoHablado(eventosHoy(f) + (epCurso ? 0 : 1))));
      }
      f.episodios.forEach(function (ep) {
        // solo eventos de las últimas 24 h: al pasar de 7 a 30 días no deben sonar los viejos
        if (ep.nivel === 'ALTA' && ep.fin >= datos.ahora - MS_DIA) anotar('ev|' + ep.clave, conLugar(f.v.nombre + ' — evento ALTA ' + fmtFechaCorta(ep.ini) + (ep.max ? ', máx ' + fmtC(ep.max[1]) : ''), ep), 'ALTA',
          [{ texto: movilHablado(f.v.nombre) + ', evento de temperatura alta.', clave: claveMovil(f.v.nombre) + '|EVENTO' }]
            .concat(ep.max ? [{ texto: 'Llegó a ' + Math.round(ep.max[1]) + ' grados.', clave: 'llego|' + Math.round(ep.max[1]) }] : [])
            .concat(lugarHablado(ep) || []).concat(conteoHablado(eventosHoy(f))));
      });
    });
    Object.keys(alertados).forEach(function (k) {
      if (!activas[k]) delete alertados[k];
    });
    guardarAlertados();
    if (primeraVez) { primeraVez = false; return; }   // lo que ya estaba antes de abrir el add-in por primera vez no suena
    if (nuevos.length) mostrarAlarma(nuevos, nivelMax, dichos);
  }

  // --- Pantalla ----------------------------------------------------------------------------
  function normalizar(t) { return String(t).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  function pintar() {
    if (!datos) return;
    var todas = construirFilas();
    elementos.cargarCiudades();
    revisarAlarma(todas);
    var b = normalizar(filtros.busqueda);
    var filas = todas.filter(function (f) {
      return (!filtros.ciudad || f.v.ciudad === filtros.ciudad) && enFiltroGrupos(f.v.ancestros) && (!b || normalizar(f.v.nombre).indexOf(b) !== -1);
    });
    pintarKpis(filas);
    pintarCalientes(filas.filter(function (f) { return f.enCurso; }));
    pintarTabla(filas.filter(function (f) { return f.episodios.length; }));
    var h = new Date(datos.ahora);
    elementos.actualizado.textContent = 'Actualizado a las ' + pad2(h.getHours()) + ':' + pad2(h.getMinutes()) + ' · ' +
      PERIODOS.filter(function (p) { return Number(p.valor) === datos.dias; })[0].etiqueta.toLowerCase() + ' · se refresca solo cada minuto.';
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
    var eps = [].concat.apply([], filas.map(function (f) { return f.episodios; }));
    var nAlta = eps.filter(function (e) { return e.nivel === 'ALTA'; }).length;
    var calientes = filas.filter(function (f) { return f.enCurso; }).length;
    cont.appendChild(kpi(String(calientes), 'Calientes ahora', calientes ? 'rojo' : 'verde', 'termometro', calientes ? D.rojoTxt : D.verde));
    cont.appendChild(kpi(String(filas.filter(function (f) { return f.episodios.length; }).length), 'Vehículos con eventos', 'gris', 'camion'));
    cont.appendChild(kpi(String(eps.length), 'Eventos', 'azul', 'triangulo', D.azul));
    cont.appendChild(kpi(String(nAlta), 'En nivel ALTA', nAlta ? 'rojo' : 'gris', 'llama', nAlta ? D.rojoTxt : '#FFFFFF'));
    cont.appendChild(kpi(eps.length ? fmtDur(eps.reduce(function (s, e) { return s + e.seg; }, 0)) : '0 s', 'Tiempo total sobre el umbral', 'gris', 'reloj'));
  }

  function tituloSeccion(texto, color, detalle) {
    var t = crear('div', { display: 'flex', alignItems: 'baseline', gap: '10px', margin: '4px 0 10px' });
    t.appendChild(crear('span', { fontSize: '1.05rem', fontWeight: '800', color: color, textTransform: 'uppercase', letterSpacing: '0.03em' }, texto));
    if (detalle) t.appendChild(crear('span', { fontSize: '0.82rem', color: D.muted }, detalle));
    return t;
  }

  function pintarCalientes(filas) {
    var cont = vaciar(elementos.calientes);
    if (!filas.length) return;
    cont.appendChild(tituloSeccion('Calientes ahora', D.rojo, 'última lectura del refrigerante sobre el umbral (de los últimos ' + EN_CURSO_MAX_MIN + ' min)'));
    var rejilla = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px' });
    filas.forEach(function (f) {
      var alta = f.rg.umbralAlta !== null && f.actual[1] > f.rg.umbralAlta, n = NIVEL[alta ? 'ALTA' : 'MEDIA'];
      var c = crear('button', {
        flex: '0 1 300px', textAlign: 'left', cursor: 'pointer', fontFamily: T.font, color: D.text,
        background: D.panel, border: '1px solid ' + n.borde, borderLeft: '5px solid ' + n.color, borderRadius: '10px', padding: '12px 16px'
      });
      c.type = 'button';
      c.appendChild(crear('div', { fontWeight: '700', fontSize: '1rem' }, f.v.nombre));
      c.appendChild(numeroTabular(crear('div', { fontSize: '1.8rem', fontWeight: '800', color: n.txt, margin: '2px 0' }, fmtC(f.actual[1]))));
      c.appendChild(crear('div', { fontSize: '0.8rem', color: D.muted }, (alta ? 'ALTA · ' : 'MEDIA · ') + 'lectura ' + hace(f.actual[0]) + ' · ' + f.v.ciudad));
      var lugarCaliente = f.episodios.length && datos.ahora - f.episodios[0].fin <= EN_CURSO_MAX_MIN * MS_MIN ? f.episodios[0] : null;
      if (lugarCaliente && lugarDe(lugarCaliente)) {
        // texto, no enlace: la tarjeta entera es un botón (abre el expediente) y un <a> adentro no es válido
        c.appendChild(crear('div', { fontSize: '0.8rem', color: D.textSoft, marginTop: '4px', maxWidth: '268px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          '📍 ' + lugarDe(lugarCaliente).texto));
        c.lastChild.title = lugarDe(lugarCaliente).texto;
      }
      c.addEventListener('click', function () { abrirExpediente(f); });
      rejilla.appendChild(c);
    });
    cont.appendChild(rejilla);
  }

  // Lugar de un episodio: texto (dirección, o coordenadas si no hay) y enlace a Google Maps
  function lugarDe(ep) {
    var l = ep && cacheLugares[ep.clave];
    if (!l || l.sinGps) return null;
    return { texto: l.dir || (l.lat.toFixed(5) + ', ' + l.lon.toFixed(5)), url: 'https://www.google.com/maps/search/?api=1&query=' + l.lat + ',' + l.lon };
  }
  function enlaceLugar(ep, anchoMax) {
    var l = lugarDe(ep);
    if (!l) return crear('span', { color: D.faint }, ep && cacheLugares[ep.clave] ? 'Sin GPS' : '—');
    var a = crear('a', { color: D.textSoft, textDecoration: 'none', display: 'inline-block', maxWidth: anchoMax || '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }, '📍 ' + l.texto);
    a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.title = l.texto + ' (al iniciar el evento) · abrir en el mapa';
    a.addEventListener('click', function (e) { e.stopPropagation(); });   // la fila abre el expediente: el enlace no
    return a;
  }

  // Lugar para la voz: la localidad de Bogotá o el municipio que aparezca en la dirección (un trozo entre comas igual al
  // nombre). Misma lista y orden que LUGARES_HABLADOS en herramientas/grabar_voz_dora.py, que graba "En <lugar>." con Dora.
  // Una dirección completa no se dice: si no hay coincidencia, la voz calla el lugar (se ve en pantalla).
  var LUGARES_HABLADOS = ['Relleno Sanitario Doña Juana', 'Usaquén', 'Chapinero', 'Santa Fe', 'San Cristóbal', 'Usme', 'Tunjuelito', 'Bosa', 'Kennedy', 'Fontibón', 'Engativá', 'Suba', 'Barrios Unidos', 'Teusaquillo', 'Los Mártires', 'Antonio Nariño', 'Puente Aranda', 'La Candelaria', 'Rafael Uribe Uribe', 'Ciudad Bolívar', 'Sumapaz', 'Bogotá', 'Soacha', 'Mosquera', 'Funza', 'Madrid', 'Facatativá', 'Chía', 'Cota', 'Cajicá', 'Zipaquirá', 'Tocancipá', 'Sopó', 'La Calera', 'Sibaté', 'Fusagasugá', 'Girardot', 'Ricaurte', 'Agua de Dios', 'Tocaima', 'Nilo', 'Flandes', 'Guamo', 'Espinal', 'Melgar', 'Ibagué', 'Chiquinquirá', 'Cali', 'Jamundí', 'Yumbo', 'Palmira', 'Candelaria', 'Cartagena', 'Turbaco'];
  function sinTildes(t) { return String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/^cdad\.?\s+/, 'ciudad ').replace(/ de indias$/, ''); }
  function lugarHablado(ep) {
    var l = lugarDe(ep);
    if (!l) return null;
    var trozos = l.texto.split(',').map(sinTildes);
    for (var i = 0; i < LUGARES_HABLADOS.length; i++) {
      if (trozos.indexOf(sinTildes(LUGARES_HABLADOS[i])) !== -1) return { texto: 'En ' + LUGARES_HABLADOS[i] + '.', clave: 'en|' + LUGARES_HABLADOS[i] };
    }
    return null;
  }

  // Temperatura máxima como píldora: roja si pasó el umbral ALTA del motor, naranja si solo el general
  function pildoraMaxima(valor, alta) {
    return crear('span', {
      display: 'inline-block', padding: '3px 10px', borderRadius: '6px', fontWeight: '700', color: '#FFFFFF', whiteSpace: 'nowrap',
      background: alta ? 'linear-gradient(90deg, #E5484D, #FF6B4A)' : 'linear-gradient(90deg, #D9741C, #F59E0B)',
      boxShadow: alta ? '0 0 10px rgba(255,77,79,0.35)' : '0 0 10px rgba(245,158,11,0.25)'
    }, fmtC(valor));
  }

  function pintarTabla(filas) {
    var cont = vaciar(elementos.tabla);
    cont.appendChild(tituloSeccion('Vehículos con eventos', D.text, 'un clic abre el expediente con la gráfica de cada evento'));
    if (!filas.length) {
      cont.appendChild(crear('div', { padding: '18px', color: D.muted, background: D.panel, border: '1px solid ' + D.border, borderRadius: '10px' },
        'Sin eventos de temperatura en el periodo' + (filtros.ciudad || filtros.busqueda ? ' con estos filtros.' : '.')));
      return;
    }
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem', fontFamily: T.font });
    var cab = crear('tr');
    var COL = ['Vehículo', 'Ciudad o grupo', 'Motor', 'Eventos', 'ALTA', 'Tiempo total', 'Más largo', 'Máxima', 'Último evento', 'Lugar del último evento'];
    COL.forEach(function (t, i) {
      cab.appendChild(crear('th', { padding: '11px 14px', textAlign: i >= 3 && i <= 7 ? 'right' : 'left', fontSize: '0.72rem', fontWeight: '700', color: D.muted,
        textTransform: 'uppercase', letterSpacing: '0.04em', background: D.panelSoft, borderBottom: '1px solid ' + D.border, whiteSpace: 'nowrap' }, t));
    });
    var thead = crear('thead'); thead.appendChild(cab); tabla.appendChild(thead);
    var cuerpo = crear('tbody');
    filas.forEach(function (f) {
      var tr = crear('tr', { borderTop: '1px solid ' + D.borde2, cursor: 'pointer' });
      tr.tabIndex = 0;
      tr.addEventListener('mouseenter', function () { tr.style.background = 'rgba(0,208,132,0.06)'; });
      tr.addEventListener('mouseleave', function () { tr.style.background = 'transparent'; });
      tr.addEventListener('click', function () { abrirExpediente(f); });
      tr.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') abrirExpediente(f);
      });
      var maxAlta = f.max && f.rg.umbralAlta !== null && f.max[1] > f.rg.umbralAlta;
      var celdas = [
        crear('span', { color: D.azul, fontWeight: '700', whiteSpace: 'nowrap' }, f.v.nombre),
        f.v.ciudad, f.rg.motor || '—',
        String(f.episodios.length),
        crear('span', { color: f.nAlta ? D.rojoTxt : D.muted, fontWeight: f.nAlta ? '700' : '400' }, String(f.nAlta)),
        fmtDur(f.seg), fmtDur(f.largo.seg),
        f.max ? pildoraMaxima(f.max[1], maxAlta) : '—',
        crear('span', { color: D.muted, whiteSpace: 'nowrap' }, fmtFechaCorta(f.ultimo)),
        enlaceLugar(f.episodios[0])
      ];
      celdas.forEach(function (c, i) {
        var td = numeroTabular(crear('td', { padding: '9px 14px', color: D.textSoft, textAlign: i >= 3 && i <= 7 ? 'right' : 'left', whiteSpace: 'nowrap' }));
        if (c && c.nodeType) td.appendChild(c); else td.textContent = c;
        tr.appendChild(td);
      });
      cuerpo.appendChild(tr);
    });
    tabla.appendChild(cuerpo);
    var marco = crear('div', { border: '1px solid ' + D.border, borderRadius: '10px', overflowX: 'auto', background: D.panel, boxShadow: '0 4px 18px rgba(0,0,0,0.25)' });
    marco.appendChild(tabla);
    cont.appendChild(marco);
  }

  function mensajeOscuro(contenedor, titulo, texto, color) {
    vaciar(contenedor);
    contenedor.appendChild(crear('div', { fontSize: '1.05rem', fontWeight: '700', color: color || D.textSoft }, titulo));
    if (texto) contenedor.appendChild(crear('div', { fontSize: '0.85rem', color: D.muted, marginTop: '4px' }, texto));
  }

  // ============================================================================
  // EXPEDIENTE DEL MÓVIL: un SVG (modal e imagen). Todo texto que viene de Geotab pasa por escaparHtml.
  // ============================================================================
  var EXP = { W: 1080, M: 40, F: "'Inter','Segoe UI',Roboto,Arial,sans-serif" };

  function modeloExpediente(f) {
    var eps = f.episodios.map(function (ep, i) {
      var lect = cacheLecturas[ep.clave] || [];
      var enCurso = i === 0 && f.enCurso && datos.ahora - ep.fin <= EN_CURSO_MAX_MIN * MS_MIN;
      return {
        ep: ep, n: f.episodios.length - i, lect: lect, enCurso: enCurso, res: resumenLecturas(lect, ep.ini, ep.fin),
        umbralMedia: ep.umbralMedia !== null ? ep.umbralMedia : f.rg.umbralMedia,
        umbralAlta: ep.reglaAlta ? ep.reglaAlta.umbral : f.rg.umbralAlta
      };
    });
    return { f: f, ahora: datos.ahora, dias: datos.dias, eventos: eps };
  }

  function svgExpediente(m, limite) {
    var W = EXP.W, M = EXP.M, IW = W - 2 * M, F = EXP.F, f = m.f, s = [], y = 0;
    var eventos = limite ? m.eventos.slice(0, limite) : m.eventos;
    function n(v) { return Math.round(v * 10) / 10; }
    function txt(t, x, yy, tam, color, peso, ancla) {
      s.push('<text x="' + n(x) + '" y="' + n(yy) + '" font-size="' + tam + '" fill="' + color + '" font-weight="' + (peso || 400) + '"' +
        (ancla ? ' text-anchor="' + ancla + '"' : '') + '>' + escaparHtml(t) + '</text>');
    }
    function caja(x, yy, w, h, relleno, borde, r) {
      s.push('<rect x="' + n(x) + '" y="' + n(yy) + '" width="' + n(w) + '" height="' + n(h) + '" rx="' + (r === undefined ? 8 : r) + '" fill="' + relleno + '"' +
        (borde ? ' stroke="' + borde + '"' : '') + '/>');
    }
    function anchoTxt(t, tam) { return String(t).length * tam * 0.56; }
    function recuadros(x, yy, w, lista, alto) {     // fila de recuadros título/valor/sub
      var hueco = 14, wc = (w - hueco * (lista.length - 1)) / lista.length;
      lista.forEach(function (c, i) {
        var cx = x + i * (wc + hueco);
        caja(cx, yy, wc, alto, D.bg, c.borde || D.border);
        txt(c.t.toUpperCase(), cx + 14, yy + 24, 12, D.muted, 700);
        txt(c.v, cx + 14, yy + 56, anchoTxt(c.v, 26) > wc - 28 ? 20 : 26, c.color || '#FFFFFF', 700);
        if (c.sub) txt(c.sub, cx + 14, yy + 78, 13, '#8B98AB');
      });
    }

    // Cabecera
    caja(0, 0, W, 96, D.panelAlt, null, 0);
    s.push('<rect x="0" y="96" width="' + W + '" height="1" fill="' + D.border + '"/>');
    txt('EXPEDIENTE DEL MÓVIL', M, 46, 28, '#FFFFFF', 700);
    txt('Datos al ' + fmtFechaCompleta(m.ahora) + ' · ' + f.v.ciudad, M, 76, 16, D.muted);
    y = 128;
    txt(('Seguimiento de temperatura del motor · ' + PERIODOS.filter(function (p) { return Number(p.valor) === m.dias; })[0].etiqueta).toUpperCase(), M, y, 14, D.muted, 700);
    y += 16;

    // Banda del móvil
    var pn = partesNombre(f.v.nombre);
    caja(M, y, IW, 92, D.panelSoft, '#3B82F6', 10);
    txt('MÓVIL ' + pn.codigo + (pn.placa ? ' · ' + pn.placa : ''), M + 24, y + 60, 38, '#FFFFFF', 700);
    var umbrales = [];
    if (f.rg.umbralMedia !== null) umbrales.push('MEDIA > ' + f.rg.umbralMedia + ' °C');
    if (f.rg.umbralAlta !== null) umbrales.push('ALTA > ' + f.rg.umbralAlta + ' °C');
    if (f.rg.motor) {
      var tm = 'MOTOR ' + f.rg.motor.toUpperCase(), wm = anchoTxt(tm, 16) + 26;
      caja(M + IW - 24 - wm, y + 18, wm, 30, '#374151', null, 6);
      txt(tm, M + IW - 24 - wm / 2, y + 39, 16, '#E2E8F0', 600, 'middle');
    }
    txt(umbrales.join(' · ') || 'Sin regla de temperatura que lo cubra', M + IW - 24, y + 72, 14, D.muted, 400, 'end');
    y += 92 + 22;

    // Resumen
    var nAlta = m.eventos.filter(function (e) { return e.ep.nivel === 'ALTA'; }).length;
    var largo = f.largo;
    recuadros(M, y, IW, [
      { t: 'Eventos', v: String(m.eventos.length), sub: nAlta ? nAlta + ' en nivel ALTA' : 'ninguno en ALTA' },
      { t: 'Tiempo total', v: m.eventos.length ? fmtDur(f.seg) : '—', sub: 'sobre el umbral' },
      { t: 'Más largo', v: largo ? fmtDur(largo.seg) : '—', sub: largo ? fmtFechaCorta(largo.ini) : '' },
      { t: 'Temperatura máxima', v: f.max ? fmtC(f.max[1]) : '—', sub: f.max ? fmtFechaSeg(f.max[0]) : 'sin lecturas en los eventos',
        color: f.max && f.rg.umbralAlta !== null && f.max[1] > f.rg.umbralAlta ? D.rojoTxt : null }
    ], 92);
    y += 92 + 22;

    // Barras: duración de cada evento
    if (eventos.length) {
      var filaB = 30, altoB = 52 + eventos.length * filaB + 10, maxSeg = Math.max.apply(null, eventos.map(function (e) { return e.ep.seg; }));
      caja(M, y, IW, altoB, D.bg, D.border);
      txt('DURACIÓN DE CADA EVENTO', M + 16, y + 30, 13, D.muted, 700);
      [['ALTA', NIVEL.ALTA.color], ['MEDIA', NIVEL.MEDIA.color]].forEach(function (l, i) {
        var lx = M + IW - 16 - (1 - i) * 90 - 80;
        caja(lx, y + 19, 14, 14, l[1], null, 3);
        txt(l[0], lx + 20, y + 31, 13, D.muted, 600);
      });
      var bx = M + 150, bw = IW - 150 - 110;
      eventos.forEach(function (e, i) {
        var by = y + 52 + i * filaB;
        txt(fmtFechaCorta(e.ep.ini), M + 16, by + 15, 14, D.textSoft);
        var w = Math.max(3, bw * e.ep.seg / maxSeg);
        caja(bx, by + 2, w, 18, NIVEL[e.ep.nivel].color, null, 4);
        txt(fmtDur(e.ep.seg), bx + w + 8, by + 16, 14, '#FFFFFF', 600);
      });
      y += altoB + 22;
    }

    // Una tarjeta por evento
    eventos.forEach(function (e) {
      y = tarjetaEvento(s, e, M, y, IW, m.ahora, txt, caja, recuadros, anchoTxt, n) + 18;
    });
    if (!m.eventos.length) {
      caja(M, y, IW, 70, D.bg, D.border);
      txt('Sin eventos de las reglas de temperatura en el periodo: está caliente ahora, pero aún no completa la duración de la regla.', M + 16, y + 42, 15, D.muted);
      y += 88;
    }
    if (limite && m.eventos.length > limite) {
      txt('La imagen lleva ' + (limite === 1 ? 'el evento más reciente' : 'los ' + limite + ' eventos más recientes') + ' de ' + m.eventos.length + '; el resto está en el tablero.', M, y + 10, 14, D.faint, 400);
      y += 26;
    }

    // Pie
    var nota = ['MEDIA: regla general de temperatura' + (f.rg.umbralMedia !== null ? ' (más de ' + f.rg.umbralMedia + ' °C)' : '') +
      '. ALTA: regla del motor' + (f.rg.umbralAlta !== null ? ' (más de ' + f.rg.umbralAlta + ' °C)' : '') + '. Duración = de la primera a la última',
      'regla activa del episodio (eventos a menos de ' + UNIR_EVENTOS_MIN + ' min se juntan). Línea discontinua: más de ' + HUECO_SIN_LECTURAS_MIN + ' min sin lecturas. Hora Bogotá.'];
    nota.forEach(function (l, i) { txt(l, M, y + 14 + i * 20, 13, D.faint, 400); });
    y += 56;
    s.push('<rect x="0" y="' + y + '" width="' + W + '" height="1" fill="' + D.border + '"/>');
    txt('Seguimiento de Temperatura del Motor · datos al ' + fmtFechaCompleta(m.ahora), W / 2, y + 32, 14, D.faint, 400, 'middle');
    y += 52;

    return {
      W: W, H: y,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + y + '" width="100%" role="img" aria-label="Expediente de temperatura del móvil ' +
        escaparHtml(f.v.nombre) + '" style="display:block;font-family:' + F + '">' +
        '<rect width="' + W + '" height="' + y + '" fill="' + D.panel + '"/>' + s.join('') + '</svg>'
    };
  }

  // Tarjeta de un evento: chip, nivel, regla, recuadros y la curva del refrigerante. Devuelve la y final.
  function tarjetaEvento(s, e, x0, y0, w, ahora, txt, caja, recuadros, anchoTxt, n) {
    var ep = e.ep, NV = NIVEL[ep.nivel], alto = 516;
    caja(x0, y0, w, alto, D.panelAlt, D.borde2, 8);
    s.push('<rect x="' + x0 + '" y="' + y0 + '" width="5" height="' + alto + '" fill="' + NV.color + '"/>');
    var x = x0 + 22, iw = w - 40, y = y0 + 22;

    var chip = e.enCurso ? 'EN CURSO' : 'CERRADO', wc = anchoTxt(chip, 13) + 34;
    caja(x, y, wc, 26, e.enCurso ? NIVEL.ALTA.fondo : 'rgba(148,163,184,0.15)', e.enCurso ? NIVEL.ALTA.borde : 'rgba(148,163,184,0.35)', 5);
    s.push('<circle cx="' + (x + 13) + '" cy="' + (y + 13) + '" r="3.5" fill="' + (e.enCurso ? NIVEL.ALTA.txt : '#CBD5E1') + '"/>');
    txt(chip, x + 23, y + 18, 13, e.enCurso ? NIVEL.ALTA.txt : '#CBD5E1', 700);
    txt((e.n < 10 ? '0' : '') + e.n + ' · ' + ep.nivel, x + wc + 14, y + 18, 15, NV.txt, 700);
    y += 54;
    var regla = ep.reglaAlta ? ep.reglaAlta.nombre : ep.eventos[0].regla.nombre;
    txt(regla.toUpperCase(), x, y, 22, '#FFFFFF', 700);
    var lugar = lugarDe(ep), textoLugar = lugar ? lugar.texto : (cacheLugares[ep.clave] ? 'sin posición GPS cerca del inicio' : 'sin dato');
    if (anchoTxt(textoLugar, 15) > iw - 70) textoLugar = textoLugar.slice(0, Math.floor((iw - 70) / (15 * 0.56))) + '…';
    txt('Lugar al iniciar: ' + textoLugar, x, y + 26, 15, lugar ? D.textSoft : D.faint, 400);
    y += 44;

    recuadros(x, y, iw, [
      { t: 'Duración observada', v: fmtDur(ep.seg), sub: ep.segAlta ? fmtDur(ep.segAlta) + ' en ALTA' : '', borde: NV.color },
      { t: 'Inicio', v: fmtFechaSeg(ep.ini) },
      { t: e.enCurso ? 'Último registro' : 'Fin', v: fmtFechaSeg(e.enCurso && e.lect.length ? e.lect[e.lect.length - 1][0] : ep.fin) },
      { t: 'Máxima', v: e.res.max ? fmtC(e.res.max[1]) : '—', sub: e.res.max ? fmtHoraSeg(e.res.max[0]) : 'sin lecturas en el evento',
        color: e.res.max && e.umbralAlta !== null && e.res.max[1] > e.umbralAlta ? D.rojoTxt : null }
    ], 88);
    y += 88 + 18;
    graficaEvento(s, e, x, y, iw, y0 + alto - 14 - y, ahora, txt, anchoTxt, n);
    return y0 + alto;
  }

  function graficaEvento(s, e, gx, gy, gw, gh, ahora, txt, anchoTxt, n) {
    var ep = e.ep, lect = e.lect;
    var t0 = ep.ini - MARGEN_GRAFICA_MIN * MS_MIN, t1 = e.enCurso ? ahora : Math.min(ahora, ep.fin + MARGEN_GRAFICA_MIN * MS_MIN);
    var uM = e.umbralMedia, uA = e.umbralAlta;
    var valores = lect.map(function (p) { return p[1]; }).concat([uM, uA].filter(function (v) { return v !== null; }));
    var vmin = Math.floor((Math.min.apply(null, valores) - 3) / 5) * 5, vmax = Math.ceil((Math.max.apply(null, valores) + 2) / 5) * 5;
    var etiquetaArriba = 74, ml = 44, mb = 26;
    var px0 = gx + ml, pw = gw - ml - 8, py0 = gy + etiquetaArriba, ph = gh - etiquetaArriba - mb;
    function X(t) { return px0 + Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) * pw; }
    function Y(v) { return py0 + ph - (Math.max(vmin, Math.min(vmax, v)) - vmin) / (vmax - vmin) * ph; }

    txt('Temperatura del refrigerante del motor (°C)', gx, gy + 14, 14, D.textSoft, 600);
    s.push('<rect x="' + n(px0) + '" y="' + n(py0) + '" width="' + n(pw) + '" height="' + n(ph) + '" fill="' + D.bg + '"/>');
    // Bandas MEDIA y ALTA
    if (uM !== null) s.push('<rect x="' + n(px0) + '" y="' + n(Y(uA !== null ? uA : vmax)) + '" width="' + n(pw) + '" height="' + n(Y(uM) - Y(uA !== null ? uA : vmax)) + '" fill="' + NIVEL.MEDIA.banda + '"/>');
    if (uA !== null) s.push('<rect x="' + n(px0) + '" y="' + n(py0) + '" width="' + n(pw) + '" height="' + n(Y(uA) - py0) + '" fill="' + NIVEL.ALTA.banda + '"/>');
    // Rejilla horizontal
    var paso = vmax - vmin > 30 ? 10 : 5;
    for (var v = vmin; v <= vmax; v += paso) {
      s.push('<line x1="' + n(px0) + '" x2="' + n(px0 + pw) + '" y1="' + n(Y(v)) + '" y2="' + n(Y(v)) + '" stroke="' + D.borde2 + '"/>');
      txt(String(v), px0 - 8, Y(v) + 4, 12, D.muted, 400, 'end');
    }
    // Marcas de tiempo: un paso "redondo" que deje 4-6 marcas
    var pasos = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480], pasoMin = pasos[pasos.length - 1];
    for (var k = 0; k < pasos.length; k++) {
      if ((t1 - t0) / (pasos[k] * MS_MIN) <= 6) { pasoMin = pasos[k]; break; }
    }
    for (var t = Math.ceil(t0 / (pasoMin * MS_MIN)) * pasoMin * MS_MIN; t <= t1; t += pasoMin * MS_MIN) {
      s.push('<line x1="' + n(X(t)) + '" x2="' + n(X(t)) + '" y1="' + n(py0) + '" y2="' + n(py0 + ph) + '" stroke="' + D.borde2 + '"/>');
      var pb = partesBogota(t);
      txt(pad2(pb.h) + ':' + pad2(pb.mi), X(t), py0 + ph + 18, 12, D.muted, 400, 'middle');
    }
    // Zona del evento
    var ex0 = X(ep.ini), ex1 = X(e.enCurso ? t1 : ep.fin);
    s.push('<rect x="' + n(ex0) + '" y="' + n(py0) + '" width="' + n(Math.max(2, ex1 - ex0)) + '" height="' + n(ph) + '" fill="rgba(78,168,255,0.12)"/>');
    [ex0, ex1].forEach(function (xx) {
      s.push('<line x1="' + n(xx) + '" x2="' + n(xx) + '" y1="' + n(py0) + '" y2="' + n(py0 + ph) + '" stroke="' + D.azul + '" stroke-dasharray="4 4" opacity="0.7"/>');
    });
    if (ex1 - ex0 > 60) txt('EVENTO', (ex0 + ex1) / 2, py0 + ph - 8, 12, D.azul, 700, 'middle');   // abajo: arriba van las etiquetas
    // Umbrales
    [[uM, 'MEDIA', NIVEL.MEDIA.txt], [uA, 'ALTA', NIVEL.ALTA.txt]].forEach(function (u) {
      if (u[0] === null) return;
      s.push('<line x1="' + n(px0) + '" x2="' + n(px0 + pw) + '" y1="' + n(Y(u[0])) + '" y2="' + n(Y(u[0])) + '" stroke="' + u[2] + '" stroke-dasharray="6 5" opacity="0.85"/>');
      // MEDIA a la izquierda y ALTA a la derecha: suelen estar a 3 °C y se pisaban
      if (u[1] === 'MEDIA') txt(u[1] + ' > ' + u[0] + ' °C', px0 + 6, Y(u[0]) - 5, 12, u[2], 700);
      else txt(u[1] + ' > ' + u[0] + ' °C', px0 + pw - 6, Y(u[0]) - 5, 12, u[2], 700, 'end');
    });
    if (e.enCurso) {
      s.push('<line x1="' + n(px0 + pw) + '" x2="' + n(px0 + pw) + '" y1="' + n(py0) + '" y2="' + n(py0 + ph) + '" stroke="' + D.azul + '" stroke-width="2" stroke-dasharray="5 4"/>');
      txt('Ahora', px0 + pw - 4, py0 + ph - 6, 12, D.azul, 700, 'end');
    }
    if (!lect.length) {
      txt('Geotab no tiene lecturas del refrigerante en esta ventana.', px0 + pw / 2, py0 + ph / 2, 15, D.muted, 400, 'middle');
      return;
    }
    // Curva: continua mientras hay lecturas seguidas; discontinua sobre los huecos
    var tramo = [];
    function cerrarTramo() {
      if (tramo.length > 1) s.push('<path d="M' + tramo.join('L') + '" fill="none" stroke="' + D.linea + '" stroke-width="2.2" stroke-linejoin="round"/>');
      tramo = [];
    }
    lect.forEach(function (p, i) {
      if (i && p[0] - lect[i - 1][0] > HUECO_SIN_LECTURAS_MIN * MS_MIN) {
        cerrarTramo();
        s.push('<path d="M' + n(X(lect[i - 1][0])) + ' ' + n(Y(lect[i - 1][1])) + 'L' + n(X(p[0])) + ' ' + n(Y(p[1])) + '" fill="none" stroke="#8FA3BF" stroke-width="1.6" stroke-dasharray="5 4"/>');
      }
      tramo.push(n(X(p[0])) + ' ' + n(Y(p[1])));
    });
    cerrarTramo();
    if (lect.length === 1) s.push('<circle cx="' + n(X(lect[0][0])) + '" cy="' + n(Y(lect[0][1])) + '" r="3.5" fill="' + D.linea + '"/>');

    // Etiquetas arriba de la gráfica, con línea guía al punto; si se pisan, la siguiente baja una fila.
    var etiquetas = [];
    if (e.res.previa) etiquetas.push({ p: e.res.previa, t: 'Previo ' + fmtC(e.res.previa[1]) + ' · ' + fmtHoraSeg(e.res.previa[0]), c: D.textSoft });
    if (e.res.max) etiquetas.push({ p: e.res.max, t: 'Máx ' + fmtC(e.res.max[1]) + ' · ' + fmtHoraSeg(e.res.max[0]), c: e.res.max[1] > (uA !== null ? uA : Infinity) ? NIVEL.ALTA.txt : '#FFFFFF' });
    var ult = e.res.ultima;   // última lectura DENTRO del evento (la de después del evento no es la del evento)
    if (ult && (!e.res.max || ult[0] !== e.res.max[0])) etiquetas.push({ p: ult, t: 'Último ' + fmtC(ult[1]) + ' · ' + fmtHoraSeg(ult[0]), c: D.textSoft });
    var filas = [[], [], []];
    etiquetas.sort(function (a, b) { return a.p[0] - b.p[0]; }).forEach(function (et) {
      var w = anchoTxt(et.t, 12) + 14, cx = X(et.p[0]);
      var bx = Math.max(gx, Math.min(px0 + pw - w, cx - w / 2));
      var fila = 0;
      while (fila < filas.length - 1 && filas[fila].some(function (o) { return bx < o[1] + 6 && bx + w > o[0] - 6; })) fila++;
      filas[fila].push([bx, bx + w]);
      var by = gy + 22 + fila * 24, py = Y(et.p[1]);
      s.push('<line x1="' + n(cx) + '" x2="' + n(cx) + '" y1="' + n(by + 20) + '" y2="' + n(py) + '" stroke="' + et.c + '" stroke-width="1" opacity="0.6"/>');
      s.push('<rect x="' + n(bx) + '" y="' + n(by) + '" width="' + n(w) + '" height="20" rx="4" fill="' + D.panelSoft + '" stroke="' + et.c + '" stroke-opacity="0.6"/>');
      txt(et.t, bx + w / 2, by + 14, 12, et.c, 700, 'middle');
      s.push('<circle cx="' + n(cx) + '" cy="' + n(py) + '" r="4.5" fill="' + et.c + '" stroke="' + D.bg + '" stroke-width="1.5"/>');
    });
  }

  // --- Imagen (PNG) del expediente -----------------------------------------------------------
  function svgAImagen(svg) {
    function cargarImg(url) {
      return new Promise(function (ok, fallo) {
        var img = new Image();
        img.onload = function () { ok(img); };
        img.onerror = function () { fallo(new Error('No se pudo dibujar la imagen.')); };
        img.src = url;
      });
    }
    return cargarImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)).catch(function () {
      var url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      return cargarImg(url).then(function (img) { URL.revokeObjectURL(url); return img; }, function (err) { URL.revokeObjectURL(url); throw err; });
    });
  }

  function generarImagen(m) {
    var r = svgExpediente(m, EVENTOS_EN_IMAGEN), escala = 2;
    var svg = r.svg.replace('width="100%"', 'width="' + r.W * escala + '" height="' + r.H * escala + '"');
    return svgAImagen(svg).then(function (img) {
      var lienzo = document.createElement('canvas');
      lienzo.width = r.W * escala; lienzo.height = r.H * escala;
      lienzo.getContext('2d').drawImage(img, 0, 0, lienzo.width, lienzo.height);
      return new Promise(function (ok, fallo) {
        lienzo.toBlob(function (b) {
          if (b) ok(b);
          else fallo(new Error('No se pudo crear la imagen.'));
        }, 'image/png');
      });
    });
  }

  function nombreImagen(m) {
    var p = partesBogota(m.ahora);
    return 'Temperatura_' + slug(m.f.v.nombre) + '_' + p.a + pad2(p.m + 1) + pad2(p.d) + '_' + pad2(p.h) + pad2(p.mi) + '.png';
  }

  // Copia al portapapeles para pegar en WhatsApp; si el navegador no deja, la descarga. La promesa va dentro del
  // ClipboardItem para no perder el permiso del clic mientras se dibuja.
  function copiarImagen(m, avisar) {
    avisar('Generando imagen…');
    var promesa = generarImagen(m);
    var puede = navigator.clipboard && navigator.clipboard.write && window.ClipboardItem;
    var copia = puede ? navigator.clipboard.write([new ClipboardItem({ 'image/png': promesa })]) : Promise.reject(new Error('sin portapapeles'));
    return copia.then(function () { avisar('✓ Imagen copiada: pégala en el grupo de WhatsApp (Ctrl+V).'); }, function () {
      return promesa.then(function (b) {
        descargarArchivo(nombreImagen(m), b, 'image/png');
        avisar('No se pudo copiar al portapapeles: se descargó la imagen.');
      });
    }).catch(function (err) { avisar('No se pudo generar la imagen: ' + describirError(err)); });
  }
  function descargarImagen(m, avisar) {
    avisar('Generando imagen…');
    return generarImagen(m).then(function (b) {
      descargarArchivo(nombreImagen(m), b, 'image/png');
      avisar('Imagen descargada.');
    }, function (err) { avisar('No se pudo generar la imagen: ' + describirError(err)); });
  }

  // --- Modal ---------------------------------------------------------------------------------
  var ALTO_BARRA_MYGEOTAB = 56;
  var modal = null;
  function cerrarExpediente() {
    if (!modal) return;
    document.removeEventListener('keydown', modal.alTeclado);
    document.body.style.overflow = modal.desborde;
    if (modal.capa.parentNode) modal.capa.parentNode.removeChild(modal.capa);
    var foco = modal.foco;
    modal = null;
    if (foco && foco.focus) foco.focus();
  }

  function botonModal(texto, icono, principal) {
    var b = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '7px 14px', borderRadius: '6px', cursor: 'pointer',
      fontFamily: T.font, fontSize: '0.84rem', fontWeight: principal ? '700' : '400',
      color: principal ? '#06210F' : D.muted, background: principal ? D.verde : 'transparent', border: principal ? 'none' : '1px solid #4B5563'
    });
    b.type = 'button';
    b.appendChild(crearIcono(icono, '15px'));
    b.appendChild(crear('span', {}, texto));
    return b;
  }

  function abrirExpediente(f) {
    cerrarExpediente();
    var m = modeloExpediente(f);
    var capa = crear('div', {
      position: 'fixed', top: ALTO_BARRA_MYGEOTAB + 'px', left: '0', right: '0', bottom: '0', zIndex: '10000', overflowY: 'auto',
      background: 'rgba(8,10,16,0.74)', padding: '0 16px 24px', boxSizing: 'border-box', fontFamily: T.font
    });
    capa.setAttribute('role', 'dialog');
    capa.setAttribute('aria-modal', 'true');
    capa.setAttribute('aria-label', 'Expediente de temperatura del móvil ' + f.v.nombre);
    capa.addEventListener('mousedown', function (e) {
      if (e.target === capa) cerrarExpediente();
    });
    var tarjeta = crear('div', { width: '100%', maxWidth: '1080px', margin: '16px auto 0', background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden' });
    var cab = crear('div', { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: '8px', position: 'sticky', top: '0', zIndex: '2', background: D.panelAlt, borderBottom: '1px solid ' + D.border, padding: '10px 16px' });
    var aviso = crear('div', { fontSize: '0.78rem', color: D.verde, marginRight: 'auto' });
    var bCopiar = botonModal('Copiar imagen', 'copiar', true), bBajar = botonModal('Descargar imagen', 'descargar'), bCerrar = botonModal('Cerrar', 'cerrar');
    function conImagen(accion) {
      return function () {
        bCopiar.disabled = bBajar.disabled = true;
        accion(m, function (t) { aviso.textContent = t; }).then(function () { bCopiar.disabled = bBajar.disabled = false; });
      };
    }
    bCopiar.addEventListener('click', conImagen(copiarImagen));
    bBajar.addEventListener('click', conImagen(descargarImagen));
    bCerrar.addEventListener('click', cerrarExpediente);
    [aviso, bCopiar, bBajar, bCerrar].forEach(function (b) { cab.appendChild(b); });
    tarjeta.appendChild(cab);
    var cuerpo = crear('div');
    cuerpo.innerHTML = svgExpediente(m).svg;   // texto de Geotab escapado dentro de svgExpediente
    tarjeta.appendChild(cuerpo);
    capa.appendChild(tarjeta);

    var alTeclado = function (e) {
      if (e.key === 'Escape') cerrarExpediente();
    };
    modal = { capa: capa, foco: document.activeElement, desborde: document.body.style.overflow, alTeclado: alTeclado };
    document.addEventListener('keydown', alTeclado);
    document.body.style.overflow = 'hidden';
    document.body.appendChild(capa);
    bCerrar.focus();
  }

  // --- Armado de la pantalla -----------------------------------------------------------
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

  function ajustarAlturaRaiz() {
    var raiz = document.getElementById('seguimientoTemperaturaRoot');
    if (!raiz) return;
    raiz.style.minHeight = Math.max(300, window.innerHeight - Math.max(0, raiz.getBoundingClientRect().top)) + 'px';
  }

  function construirPantalla(raiz) {
    aplicarEstilo(raiz, { fontFamily: T.font, background: D.bg, color: D.text, colorScheme: 'dark', boxSizing: 'border-box', padding: '24px 28px 32px', display: 'flex', flexDirection: 'column', gap: '16px' });

    var titulo = crear('div');
    var fila = crear('div', { display: 'flex', alignItems: 'center', gap: '12px' });
    fila.appendChild(crear('h1', { margin: '0', fontSize: '1.9rem', fontWeight: '800', color: '#FFFFFF', textTransform: 'uppercase' }, 'Seguimiento de Temperatura'));
    fila.appendChild(crearIcono('termometro', '26px', D.rojo));
    // Campana: punto rojo mientras haya alertas sin marcar como vistas; un clic las marca.
    elementos.campana = crear('button', { position: 'relative', marginLeft: 'auto', background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', padding: '8px', cursor: 'pointer', color: D.textSoft, display: 'inline-flex', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' });
    elementos.campana.type = 'button';
    elementos.campana.title = 'Sin alertas nuevas';
    elementos.campana.appendChild(crearIcono('campana', '22px'));
    elementos.puntoCampana = crear('span', { display: 'none', position: 'absolute', top: '5px', right: '5px', width: '9px', height: '9px', borderRadius: '50%', background: D.rojo });
    elementos.campana.appendChild(elementos.puntoCampana);
    elementos.campana.addEventListener('click', cerrarAlarma);
    fila.appendChild(elementos.campana);
    fila.appendChild(crearBotonVoz({ background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', padding: '6px 10px', cursor: 'pointer', fontSize: '1.1rem', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }));
    titulo.appendChild(fila);
    titulo.appendChild(crear('p', { margin: '4px 0 0', fontSize: '1rem', color: D.muted }, 'Eventos de temperatura del motor según las reglas de Geotab'));
    raiz.appendChild(titulo);

    var barra = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'stretch' });
    var selPeriodo = selectOscuro('Periodo', PERIODOS, '170px');
    selPeriodo.select.value = String(filtros.dias);
    selPeriodo.select.addEventListener('change', function () { filtros.dias = Number(selPeriodo.select.value); cargar(false); });
    var selCiudad = selectOscuro('Ciudad o empresa', [{ valor: '', etiqueta: 'Todas' }]);
    selCiudad.select.addEventListener('change', function () { filtros.ciudad = selCiudad.select.value; pintar(); });
    var cajaBuscar = crear('label', { display: 'flex', flexDirection: 'column', gap: '1px', padding: '6px 12px', minWidth: '200px', border: '1px solid ' + D.border, borderRadius: '8px', background: D.panel, boxShadow: '0 2px 10px rgba(0,0,0,0.25)' });
    cajaBuscar.appendChild(crear('span', { fontSize: '0.72rem', color: D.muted }, 'Buscar placa o móvil'));
    var buscador = crear('input', { background: 'transparent', border: 'none', color: D.text, fontSize: '0.98rem', fontFamily: T.font, outline: 'none', padding: '2px 0' });
    buscador.type = 'search';
    buscador.placeholder = 'Ej. 1153 o NWX416';
    buscador.addEventListener('input', function () { filtros.busqueda = buscador.value; pintar(); });
    var filaBuscar = crear('div', { display: 'flex', alignItems: 'center', gap: '8px' });
    aplicarEstilo(buscador, { flex: '1', minWidth: '0' });
    filaBuscar.appendChild(buscador);
    filaBuscar.appendChild(crearIcono('buscar', '18px', D.muted));
    cajaBuscar.appendChild(filaBuscar);
    elementos.botonActualizar = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '10px', padding: '12px 22px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font,
      fontSize: '0.95rem', fontWeight: '600', border: '1px solid rgba(94,234,176,0.6)', color: '#04281C',
      background: 'linear-gradient(180deg, #19E39A 0%, #00B873 100%)', boxShadow: '0 0 18px rgba(0,208,132,0.45)'
    });
    elementos.botonActualizar.appendChild(crearIcono('actualizar', '18px'));
    elementos.botonActualizar.appendChild(crear('span', {}, 'Actualizar ahora'));
    elementos.botonActualizar.addEventListener('click', function () { cargar(false); });
    [selPeriodo.envoltorio, selCiudad.envoltorio, cajaBuscar, elementos.botonActualizar].forEach(function (e) { barra.appendChild(e); });
    raiz.appendChild(barra);

    elementos.cargarCiudades = function () {
      var ciudades = {};
      Object.keys(alcance).forEach(function (id) { ciudades[alcance[id].ciudad] = true; });
      var lista = [{ valor: '', etiqueta: 'Todas' }].concat(Object.keys(ciudades).sort().map(function (c) { return { valor: c, etiqueta: c }; }));
      if (selCiudad.select.options.length !== lista.length) selCiudad.cargar(lista, filtros.ciudad);
    };

    elementos.actualizado = crear('div', { fontSize: '0.8rem', color: D.muted, marginTop: '-6px' });
    elementos.aviso = crear('div', { fontSize: '0.85rem', color: D.rojo, fontWeight: '600' });
    elementos.franja = crear('div', { display: 'none' });
    elementos.kpis = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px' });
    elementos.calientes = crear('div');
    elementos.tabla = crear('div');
    [elementos.actualizado, elementos.aviso, elementos.franja, elementos.kpis, elementos.calientes, elementos.tabla].forEach(function (e) { raiz.appendChild(e); });

    var nota = document.createElement('details');
    aplicarEstilo(nota, { fontSize: '0.78rem', color: D.muted, lineHeight: '1.5' });
    nota.appendChild(crear('summary', { cursor: 'pointer', color: D.faint, fontWeight: '600' }, 'Cómo se calcula'));
    nota.appendChild(crear('p', { margin: '6px 0 0', maxWidth: '820px' },
      'Los eventos son los de las reglas de Geotab sobre la temperatura del refrigerante: la regla general (nivel MEDIA) y la del motor de cada vehículo (nivel ALTA); ' +
      'los umbrales se leen de las reglas. Eventos del mismo vehículo a menos de ' + UNIR_EVENTOS_MIN + ' min se cuentan como uno. ' +
      'La temperatura máxima sale de las lecturas del refrigerante dentro del evento. "Calientes ahora" usa la última lectura de los últimos ' + EN_CURSO_MAX_MIN +
      ' min: si es más vieja no se muestra como actual. El lugar es la posición GPS más cercana al inicio del evento (hasta ' + LUGAR_ANTES_MIN +
      ' min antes), con la dirección que da Geotab; un clic en él abre el mapa. Solo vehículos activos del grupo ' + NOMBRE_GRUPO_RAIZ + '. ' +
      'Alarma (con esta pantalla abierta): suena cuando un vehículo entra en "Calientes ahora" o hay un evento ALTA nuevo de las últimas 24 h; ' +
      'una voz dice los vehículos (hasta 3) y el pitido se repite cada 5 min hasta marcarla como vista; 🔊 silencia la voz. Para que suene, haga un clic en cualquier parte de la pantalla después de abrirla.'));
    raiz.appendChild(nota);
    // El navegador solo deja sonar tras un clic dentro del add-in: el primer clic deja el audio listo.
    raiz.addEventListener('click', function () {
      try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();
      } catch (e) { /* sin audio */ }
      prepararVoz();
    });
    ajustarAlturaRaiz();
  }

  return {
    initialize: function (freshApi, freshState, initializedCallback) {
      api = freshApi; state = freshState;
      construirPantalla(document.getElementById('seguimientoTemperaturaRoot'));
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
      detenerRepeticion();   // con la pantalla oculta no sigue sonando
      cerrarExpediente();
    }
  };

};
