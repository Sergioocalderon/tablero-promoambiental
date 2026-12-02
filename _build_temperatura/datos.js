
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
