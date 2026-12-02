/* ============================================================================
   Add-In: Sobre-Revolución con PTO
   Puerto a JavaScript de la logica ya validada en Python:
     - app.py            -> tab_revolucion (extraer_datos_manejo_pto, cruzar_con_pto)
     - telegram_alertas.py -> _revisar_regla_revolucion / _filtrar_por_pto_cercano

   v2.0 (2026-11-30, medido con 4.700 eventos reales de 30 dias):
     - DOS reglas en Geotab desde el 16-10-2026: la general (>1500 RPM de alta
       resolucion, sin Mercedes) y la exclusiva de Mercedes (>1600 RPM estandar),
       ambas con velocidad < 1 km/h sostenido 30 s. Ninguna exige PTO en su
       condicion: el PTO se confirma aparte contra StatusData.
     - PTO en dos niveles: "Confirmado" = pulso DENTRO del evento (10 % de los
       candidatos) y "Probable" = pulso solo en los +/-3 min (20 %). Geotab
       guarda ~1 registro de PTO por ciclo de compactacion.
     - Se descartan los eventos con el testigo de regeneracion DPF en 1.
     - Vehiculos con la ultima lectura de PTO de hace mas de 24 h (p. ej.
       1308-LSX408) se avisan aparte: sus eventos no se pueden confirmar.
   Misma logica que dashboardAnalisisPTO.js v1.18.

   Estilo: Geotab elimina los <style> tags del HTML, asi que todo el CSS se
   aplica programaticamente via element.style.* (CSSOM). Ningun elemento usa
   <style> ni hojas de estilo externas propias.
   ============================================================================ */

geotab.addin.sobreRevolucionPTO = function () {
  'use strict';

  // --- Constantes, iguales a las de telegram_alertas.py / app.py ------------
  // Se buscan por ID (no cambia si renombran la regla) y, de respaldo, por nombre exacto. Cada regla trae el
  // diagnostico de RPM de su propia condicion para el pico. La de Mercedes es opcional: si falta se sigue sin ella.
  var REGLAS_PTO = [
    { id: 'aRowVAqEyfkWlRNW0D_1czA', nombre: 'SOBRE REVOLUCIÓN CON PTO (L9-X12-OM 926-ISF 3.8)', idDiagRpm: 'aW3Nmy-ktfEuvrdkya4z0yg', obligatoria: true },
    { id: 'afTjQn-DG_EqYY1oEKDoq5A', nombre: 'SOBRE REVOLUCIÓN CON PTO — MERCEDES (>1600 RPM)', idDiagRpm: 'DiagnosticEngineSpeedId', obligatoria: false }
  ];
  var DURACION_MINIMA_SEG = 30;
  var ID_DIAGNOSTICO_PTO = 'DiagnosticPowerTakeoffEngagedId';
  var ID_DIAGNOSTICO_REGEN = 'a2MenjAEB90iHUfy6X1oc2A'; // testigo de regeneracion DPF: 1 = regenerando (2 = inhibida, no cuenta)
  var VENTANA_REGEN_PREVIA_MS = 2 * 60 * 60 * 1000;   // se lee 2 h antes para saber el estado del testigo al empezar
  // Geotab devuelve tambien la ultima lectura ANTERIOR a la ventana pedida (al 1308 siempre la del 18-11): si la mas
  // nueva es de mas de 24 h antes del ultimo evento, el PTO de ese vehiculo no esta reportando.
  var HORAS_SIN_SENAL_PTO = 24;
  var NIVEL_PTO = { CONFIRMADO: 'Confirmado', PROBABLE: 'Probable' };
  var AYUDA_NIVEL_PTO = {
    'Confirmado': 'Confirmado: el pulso de PTO cae dentro del evento (compactando con RPM alta).',
    'Probable': 'Probable: solo hay un pulso de PTO en los ±3 min alrededor del evento.'
  };
  var VENTANA_PTO_MIN = 3;      // +/- minutos para confirmar pulso de PTO cercano
  var VENTANA_RPM_SEG = 30;     // +/- segundos para capturar el pico real de RPM
  var VENTANA_LIVE_HORAS = 5;   // tamaño del rango "en vivo" (rodante, termina en "ahora")
  var CLAVE_LOCALSTORAGE = 'sobreRevolucionPTO_rango';
  var CLAVE_LOCALSTORAGE_TRIPULACIONES = 'tripulaciones_datos';
  var CLAVE_LOCALSTORAGE_TRIPULACIONES_META = 'tripulaciones_meta';
  var CLAVE_LOCALSTORAGE_RIESGO = 'sobreRevolucionPTO_riesgoExpandido';

  // Misma tabla que REFERENCIA_MOTOR_POR_MARCA en app.py / telegram_alertas.py
  var REFERENCIA_MOTOR_POR_MARCA = {
    'volkswagen': 'ISF 3.8', 'volskwagen': 'ISF 3.8', 'mercedes': 'OM926',
    'international': 'L9', 'foton': 'X12', 'kenworth': 'ISM 11'
  };
  var NOMBRE_GRUPO_TIPOLOGIA = 'tipologia'; // rama de la jerarquia de grupos donde cada hijo es un tipo de vehiculo

  // --- Sistema de diseño: paleta con roles, no colores sueltos ---------------
  // Verde de marca tomado de app.py (COSTO_MINUTO_RALENTI / estilo del tablero).
  var T = {
    color: {
      // Tema oscuro (v2.1), mismo de Velocidad/Temperatura/Seguimiento DPF
      primary: '#00D084',
      primaryDark: '#5EEAB0',  // verde claro: texto/realce sobre fondo oscuro
      primarySoft: 'rgba(0,208,132,0.12)',
      onPrimary: '#0B1220',    // texto sobre botón verde
      ink: '#F1F5F9',      // titulos
      body: '#CBD5E1',     // texto secundario
      muted: '#94A3B8',    // texto terciario / placeholders
      surface: '#152036',  // tarjetas
      canvas: '#0D1526',   // fondo general
      border: '#2A3A57',
      borderStrong: '#374151',
      danger: '#FF4D4F',
      dangerSoft: 'rgba(255,77,79,0.10)',
      dangerBorder: '#7F1D1D',
      warning: '#FB923C',
      rowHover: 'rgba(0,208,132,0.06)'
    },
    radius: { sm: '8px', md: '12px', lg: '16px', pill: '999px' },
    shadow: {
      card: '0 1px 3px rgba(0,0,0,0.35)',
      hover: '0 6px 20px rgba(0,0,0,0.45)'
    },
    font: "'Inter', -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"
  };


  var api = null;
  var state = null;
  var elementos = {};

  // --- Utilidades de estilo (CSSOM, ya que <style> se elimina) --------------
  function aplicarEstilo(el, estilos) {
    for (var propiedad in estilos) {
      if (Object.prototype.hasOwnProperty.call(estilos, propiedad)) {
        el.style[propiedad] = estilos[propiedad];
      }
    }
    return el;
  }

  function crear(tag, estilos, texto) {
    var el = document.createElement(tag);
    if (estilos) aplicarEstilo(el, estilos);
    if (texto !== undefined && texto !== null) el.textContent = texto;
    return el;
  }

  // --- Utilidades de fecha ----------------------------------------------
  function aFechaInputValue(d) {
    // yyyy-MM-ddTHH:mm para <input type="datetime-local">
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function cargarRangoGuardado() {
    try {
      var guardado = JSON.parse(localStorage.getItem(CLAVE_LOCALSTORAGE) || 'null');
      if (guardado && guardado.desde && guardado.hasta) return guardado;
    } catch (e) { /* ignorar, se usa el rango por defecto */ }
    return rangoLiveActual();
  }

  // Rango "en vivo": siempre las ultimas VENTANA_LIVE_HORAS terminando ahora
  // mismo -- se recalcula cada vez que se llama, nunca queda congelado.
  function rangoLiveActual() {
    var ahora = new Date();
    var desde = new Date(ahora.getTime() - VENTANA_LIVE_HORAS * 60 * 60 * 1000);
    return { desde: aFechaInputValue(desde), hasta: aFechaInputValue(ahora) };
  }

  function guardarRango(desde, hasta) {
    try {
      localStorage.setItem(CLAVE_LOCALSTORAGE, JSON.stringify({ desde: desde, hasta: hasta }));
    } catch (e) { /* localStorage no disponible, se sigue sin persistir */ }
  }

  function cargarPreferenciaRiesgo() {
    try { return localStorage.getItem(CLAVE_LOCALSTORAGE_RIESGO) === '1'; }
    catch (e) { return false; }
  }

  function guardarPreferenciaRiesgo(expandido) {
    try { localStorage.setItem(CLAVE_LOCALSTORAGE_RIESGO, expandido ? '1' : '0'); }
    catch (e) { /* localStorage no disponible, se sigue sin persistir */ }
  }

  // --- Envoltorios sobre la API de Geotab (callback -> Promise) -------------
  function apiCall(metodo, params) {
    return new Promise(function (resolve, reject) {
      api.call(metodo, params, resolve, reject);
    });
  }

  function apiMultiCall(llamadas) {
    return new Promise(function (resolve, reject) {
      api.multiCall(llamadas, resolve, reject);
    });
  }

  // --- Busca las dos reglas (por ID y, de respaldo, por nombre exacto) --------
  var reglasCache = null;
  function obtenerReglas() {
    if (reglasCache) return Promise.resolve(reglasCache);
    return apiCall('Get', { typeName: 'Rule' }).then(function (reglas) {
      var encontradas = [];
      REGLAS_PTO.forEach(function (def) {
        var r = reglas.filter(function (x) { return x.id === def.id; })[0] ||
          reglas.filter(function (x) { return (x.name || '').trim().toUpperCase() === def.nombre.toUpperCase(); })[0];
        if (r) encontradas.push({ id: r.id, idDiagRpm: def.idDiagRpm });
        else if (def.obligatoria) throw new Error("No se encontro la regla '" + def.nombre + "' en Geotab.");
        else console.warn("Sobre-Revolución PTO: no se encontro la regla '" + def.nombre + "'; se sigue sin ella.");
      });
      reglasCache = encontradas;
      return encontradas;
    });
  }

  // --- Trae ExceptionEvent de las reglas en el rango, filtra por duracion minima ---
  function obtenerEventosCandidatos(reglas, desdeUtc, hastaUtc) {
    return Promise.all(reglas.map(function (regla) {
      return apiCall('Get', {
        typeName: 'ExceptionEvent',
        search: {
          ruleSearch: { id: regla.id },
          fromDate: desdeUtc.toISOString(),
          toDate: hastaUtc.toISOString()
        }
      }).then(function (eventos) {
        var candidatos = [];
        (eventos || []).forEach(function (ev) {
          if (!ev.activeFrom || !ev.activeTo) return;
          var desde = new Date(ev.activeFrom);
          var hasta = new Date(ev.activeTo);
          var duracionSeg = (hasta - desde) / 1000;
          if (duracionSeg < DURACION_MINIMA_SEG) return;
          var dev = ev.device;
          var idVeh = (dev && dev.id) ? dev.id : dev;
          candidatos.push({
            idVehiculo: idVeh,
            activeFrom: desde,
            activeTo: hasta,
            duracionSeg: duracionSeg,
            idDiagRpm: regla.idDiagRpm,
            clave: idVeh + '|' + ev.activeFrom
          });
        });
        return candidatos;
      });
    })).then(function (listas) { return [].concat.apply([], listas); });
  }

  // --- Confirma PTO cercano (+/- VENTANA_PTO_MIN) para cada candidato --------
  // El PTO es un pulso, no se puede exigir sostenido. Cada candidato que queda lleva nivelPto: 'Confirmado' (pulso
  // dentro del evento) o 'Probable' (pulso solo en los +/-3 min). 'diag' (opcional) recibe en diag.sinSenalPto los
  // vehiculos cuyo PTO no reporta (ver HORAS_SIN_SENAL_PTO).
  function confirmarPtoCercano(candidatos, diag) {
    if (candidatos.length === 0) return Promise.resolve([]);

    var vehiculosUnicos = [];
    candidatos.forEach(function (c) {
      if (vehiculosUnicos.indexOf(c.idVehiculo) === -1) vehiculosUnicos.push(c.idVehiculo);
    });

    var desdeGlobal = new Date(Math.min.apply(null, candidatos.map(function (c) { return c.activeFrom.getTime(); })) - VENTANA_PTO_MIN * 60000);
    var hastaGlobal = new Date(Math.max.apply(null, candidatos.map(function (c) { return c.activeTo.getTime(); })) + VENTANA_PTO_MIN * 60000);

    var llamadas = vehiculosUnicos.map(function (idVeh) {
      return ['Get', {
        typeName: 'StatusData',
        search: {
          diagnosticSearch: { id: ID_DIAGNOSTICO_PTO },
          deviceSearch: { id: idVeh },
          fromDate: desdeGlobal.toISOString(),
          toDate: hastaGlobal.toISOString()
        }
      }];
    });

    return apiMultiCall(llamadas).then(function (resultados) {
      var pulsosPorVehiculo = {};
      vehiculosUnicos.forEach(function (idVeh, i) {
        var lecturas = resultados[i] || [];
        pulsosPorVehiculo[idVeh] = lecturas
          .filter(function (l) { return parseFloat(l.data) > 0; })
          .map(function (l) { return new Date(l.dateTime); });
        if (diag) {
          var propios = candidatos.filter(function (c) { return c.idVehiculo === idVeh; });
          var ultimoEvento = propios.reduce(function (m, c) { return Math.max(m, c.activeFrom.getTime()); }, 0);
          var ultimaLectura = lecturas.reduce(function (m, l) {
            var t = new Date(l.dateTime).getTime();
            return m === null || t > m ? t : m;
          }, null);
          if (ultimaLectura === null || ultimoEvento - ultimaLectura > HORAS_SIN_SENAL_PTO * 3600000) {
            diag.sinSenalPto[idVeh] = { ultimaLectura: ultimaLectura === null ? null : new Date(ultimaLectura), eventos: propios.length };
          }
        }
      });

      var confirmados = [];
      candidatos.forEach(function (c) {
        var desde = new Date(c.activeFrom.getTime() - VENTANA_PTO_MIN * 60000);
        var hasta = new Date(c.activeTo.getTime() + VENTANA_PTO_MIN * 60000);
        var pulsos = (pulsosPorVehiculo[c.idVehiculo] || []).filter(function (p) {
          return p >= desde && p <= hasta;
        });
        if (pulsos.length > 0) {
          // Pulso mas cercano al inicio del evento, igual criterio que
          // _revisar_regla_revolucion en telegram_alertas.py.
          var masCercano = pulsos[0];
          var menorDelta = Math.abs(masCercano - c.activeFrom);
          pulsos.forEach(function (p) {
            var delta = Math.abs(p - c.activeFrom);
            if (delta < menorDelta) { menorDelta = delta; masCercano = p; }
          });
          c.ptoPulso = masCercano;
          c.ptoDeltaSeg = (masCercano - c.activeFrom) / 1000;
          var dentro = pulsos.some(function (p) { return p >= c.activeFrom && p <= c.activeTo; });
          c.nivelPto = dentro ? NIVEL_PTO.CONFIRMADO : NIVEL_PTO.PROBABLE;
          confirmados.push(c);
        }
      });
      return confirmados;
    });
  }

  // --- Descarta los eventos con el testigo de regeneracion DPF en 1 ----------
  // Una regeneracion sube las RPM con el vehiculo quieto y no es culpa del operador. Cuenta si el testigo estaba en
  // 1 al empezar el evento (ultima lectura <= inicio) o si pasa a 1 durante el evento. Sin lecturas = no se descarta.
  function descartarRegeneracion(eventos, diag) {
    if (eventos.length === 0) return Promise.resolve([]);
    var vehiculosUnicos = [];
    eventos.forEach(function (c) { if (vehiculosUnicos.indexOf(c.idVehiculo) === -1) vehiculosUnicos.push(c.idVehiculo); });
    var llamadas = vehiculosUnicos.map(function (idVeh) {
      var propios = eventos.filter(function (c) { return c.idVehiculo === idVeh; });
      var desde = propios.reduce(function (m, c) { return Math.min(m, c.activeFrom.getTime()); }, Infinity) - VENTANA_REGEN_PREVIA_MS;
      var hasta = propios.reduce(function (m, c) { return Math.max(m, c.activeTo.getTime()); }, 0);
      return ['Get', {
        typeName: 'StatusData',
        search: {
          diagnosticSearch: { id: ID_DIAGNOSTICO_REGEN },
          deviceSearch: { id: idVeh },
          fromDate: new Date(desde).toISOString(),
          toDate: new Date(hasta).toISOString()
        }
      }];
    });
    return apiMultiCall(llamadas).then(function (resultados) {
      var serie = {};
      vehiculosUnicos.forEach(function (idVeh, i) {
        serie[idVeh] = (resultados[i] || [])
          .map(function (l) { return { t: new Date(l.dateTime).getTime(), v: parseFloat(l.data) }; })
          .sort(function (a, b) { return a.t - b.t; });
      });
      return eventos.filter(function (c) {
        var s = serie[c.idVehiculo] || [];
        var ini = c.activeFrom.getTime(), fin = c.activeTo.getTime();
        var previas = s.filter(function (x) { return x.t <= ini; });
        var regenerando = (previas.length && previas[previas.length - 1].v === 1) ||
          s.some(function (x) { return x.t > ini && x.t <= fin && x.v === 1; });
        if (regenerando && diag) diag.descartadosRegen += 1;
        return !regenerando;
      });
    });
  }

  // --- Agrega el pico de RPM (+/- VENTANA_RPM_SEG) a cada evento confirmado --
  // Cada regla usa su propio diagnostico de RPM (alta resolucion la general, estandar la de Mercedes).
  function agregarPicoRpm(eventosConfirmados) {
    var porDiag = {};
    eventosConfirmados.forEach(function (c) { (porDiag[c.idDiagRpm] = porDiag[c.idDiagRpm] || []).push(c); });
    return Object.keys(porDiag).reduce(function (promesa, idDiag) {
      return promesa.then(function () { return agregarPicoRpmDeDiagnostico(porDiag[idDiag], idDiag); });
    }, Promise.resolve()).then(function () { return eventosConfirmados; });
  }

  function agregarPicoRpmDeDiagnostico(eventosConfirmados, idDiagRpm) {
    if (eventosConfirmados.length === 0) return Promise.resolve(eventosConfirmados);

    var vehiculosUnicos = [];
    eventosConfirmados.forEach(function (c) {
      if (vehiculosUnicos.indexOf(c.idVehiculo) === -1) vehiculosUnicos.push(c.idVehiculo);
    });

    var desdeGlobal = new Date(Math.min.apply(null, eventosConfirmados.map(function (c) { return c.activeFrom.getTime(); })) - VENTANA_RPM_SEG * 1000);
    var hastaGlobal = new Date(Math.max.apply(null, eventosConfirmados.map(function (c) { return c.activeTo.getTime(); })) + VENTANA_RPM_SEG * 1000);

    var llamadas = vehiculosUnicos.map(function (idVeh) {
      return ['Get', {
        typeName: 'StatusData',
        search: {
          diagnosticSearch: { id: idDiagRpm },
          deviceSearch: { id: idVeh },
          fromDate: desdeGlobal.toISOString(),
          toDate: hastaGlobal.toISOString()
        }
      }];
    });

    return apiMultiCall(llamadas).then(function (resultados) {
      var lecturasPorVehiculo = {};
      vehiculosUnicos.forEach(function (idVeh, i) {
        lecturasPorVehiculo[idVeh] = (resultados[i] || []).map(function (l) {
          return { t: new Date(l.dateTime), v: parseFloat(l.data) };
        });
      });

      eventosConfirmados.forEach(function (c) {
        var desde = new Date(c.activeFrom.getTime() - VENTANA_RPM_SEG * 1000);
        var hasta = new Date(c.activeTo.getTime() + VENTANA_RPM_SEG * 1000);
        var valores = (lecturasPorVehiculo[c.idVehiculo] || [])
          .filter(function (l) { return l.t >= desde && l.t <= hasta && !isNaN(l.v); })
          .map(function (l) { return l.v; });
        c.rpmPico = valores.length ? Math.max.apply(null, valores) : null;
      });
      return eventosConfirmados;
    });
  }

  // --- Turno operativo, mismos rangos horarios que clasificar_turno en
  // app.py/geotab_comun.py (solo cambia el prefijo mostrado aca: T en vez de R,
  // a pedido del usuario -- el backend en Python sigue usando R1/R2/R3). ------
  function clasificarTurno(hora) {
    if (hora >= 5 && hora < 13) return 'T1';
    if (hora >= 13 && hora < 21) return 'T2';
    return 'T3';
  }

  // --- Jerarquia de grupos de Geotab -> marca y tipologia -------------------
  // Puerto directo de obtener_mapa_grupos / resolver_marca en telegram_alertas.py.
  function esGrupoMarca(nombre) {
    var l = (nombre || '').trim().toLowerCase();
    return Object.keys(REFERENCIA_MOTOR_POR_MARCA).some(function (marca) {
      return l.indexOf(marca) !== -1;
    });
  }

  function referenciaMotorDeMarca(marca) {
    var l = (marca || '').toLowerCase();
    var claves = Object.keys(REFERENCIA_MOTOR_POR_MARCA);
    for (var i = 0; i < claves.length; i++) {
      if (l.indexOf(claves[i]) !== -1) return REFERENCIA_MOTOR_POR_MARCA[claves[i]];
    }
    return 'Desconocido';
  }

  var mapaGruposCache = null; // se recarga una vez por sesion de la pagina, no por cada refresco
  var padreGrupo = {};        // hijo -> padre, para los ancestros de cada vehiculo (filtro "Grupos")

  // Filtro "Grupos" de la barra de MyGeotab. COPIA de _build_regeneracion_comun/ui.js:
  // si se cambian alla, copiarlas de nuevo.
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
  function ancestrosDe(gruposVehiculo) {
    var a = {};
    (gruposVehiculo || []).forEach(function (g) {
      var gid = (g && g.id) ? g.id : g;
      for (var d = 0; gid && d < 30; d++) { a[gid] = true; gid = padreGrupo[gid]; }
    });
    return a;
  }

  function normalizarCiudad(nombre) {
    var n = (nombre || '').toUpperCase();
    if (n.indexOf('BOGOTA') !== -1 || n.indexOf('BOGOTÁ') !== -1) return 'Bogotá';
    if (n.indexOf('CALI') !== -1) return 'Cali';
    if (n.indexOf('VALLE') !== -1) return 'Valle';
    // Title-case simple, igual criterio que nombre.strip().title() en Python
    return (nombre || '').trim().toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function obtenerMapaGrupos() {
    if (mapaGruposCache) return Promise.resolve(mapaGruposCache);
    return apiCall('Get', { typeName: 'Group' }).then(function (grupos) {
      var porId = {};
      (grupos || []).forEach(function (g) { if (g && g.id) porId[g.id] = g; });

      function idDe(ref) { return (ref && ref.id) ? ref.id : ref; }
      (grupos || []).forEach(function (g) { (g.children || []).forEach(function (h) { padreGrupo[idDe(h)] = g.id; }); });

      var raiz = (grupos || []).filter(function (g) { return g && typeof g.name === 'string'; })
        .find(function (g) { return g.name.trim().indexOf('*') === 0; });

      var mapa = {};
      if (!raiz) { mapaGruposCache = mapa; return mapa; }

      function recorrer(grupoId, ciudadActual, tipologiaActual) {
        var grupoCompleto = porId[grupoId];
        if (!grupoCompleto) return;
        mapa[grupoId] = { nombre: grupoCompleto.name || '', ciudad: ciudadActual, tipologia: tipologiaActual };
        (grupoCompleto.children || []).forEach(function (hijo) { recorrer(idDe(hijo), ciudadActual, tipologiaActual); });
      }

      (raiz.children || []).forEach(function (hijoRaiz) {
        var hijoId = idDe(hijoRaiz);
        var hijoCompleto = porId[hijoId] || {};
        var nombre = (hijoCompleto.name || '').trim();
        if (nombre.toLowerCase() === NOMBRE_GRUPO_TIPOLOGIA) {
          // Rama Tipologia: cada subgrupo directo es un tipo de vehiculo distinto;
          // esta rama no representa ninguna ciudad especifica.
          (hijoCompleto.children || []).forEach(function (sub) {
            var subId = idDe(sub);
            var subCompleto = porId[subId] || {};
            var tipoNombre = (subCompleto.name || '').trim();
            recorrer(subId, 'Sin ciudad asignada', tipoNombre);
          });
        } else if (esGrupoMarca(nombre)) {
          // Rama de marca (International, Foton, etc.): tampoco representa ciudad.
          recorrer(hijoId, 'Sin ciudad asignada', null);
        } else {
          // Cualquier otra rama de nivel raiz se asume que es una ciudad.
          recorrer(hijoId, normalizarCiudad(nombre), null);
        }
      });

      mapaGruposCache = mapa;
      return mapa;
    }).catch(function (e) {
      console.error('No se pudo cargar la jerarquia de grupos:', e);
      return {};
    });
  }

  function resolverMarcaYTipologia(gruposVehiculo, mapaGrupos) {
    var marca = null;
    var ciudad = 'Sin ciudad asignada';
    var tipologia = 'Sin tipología asignada';
    (gruposVehiculo || []).forEach(function (g) {
      var gid = (g && g.id) ? g.id : g;
      var info = mapaGrupos[gid];
      if (!info) return;
      if (!marca && esGrupoMarca(info.nombre)) marca = info.nombre.trim();
      if (info.ciudad && ciudad === 'Sin ciudad asignada') ciudad = info.ciudad;
      if (info.tipologia && tipologia === 'Sin tipología asignada') tipologia = info.tipologia;
    });
    return { marca: marca || 'Sin marca identificada', ciudad: ciudad, tipologia: tipologia };
  }

  // --- Resuelve nombre/placa/marca/tipologia de cada vehiculo involucrado ----
  function resolverVehiculos(eventosConfirmados) {
    var vehiculosUnicos = [];
    eventosConfirmados.forEach(function (c) {
      if (vehiculosUnicos.indexOf(c.idVehiculo) === -1) vehiculosUnicos.push(c.idVehiculo);
    });
    if (vehiculosUnicos.length === 0) return Promise.resolve(eventosConfirmados);

    var llamadas = vehiculosUnicos.map(function (idVeh) {
      return ['Get', { typeName: 'Device', search: { id: idVeh } }];
    });

    return Promise.all([apiMultiCall(llamadas), obtenerMapaGrupos()]).then(function (resultados) {
      var respuestasDevice = resultados[0];
      var mapaGrupos = resultados[1];

      var infoPorVehiculo = {};
      vehiculosUnicos.forEach(function (idVeh, i) {
        var dev = (respuestasDevice[i] || [])[0];
        var mt = resolverMarcaYTipologia(dev ? dev.groups : null, mapaGrupos);
        infoPorVehiculo[idVeh] = {
          nombre: dev ? (dev.name || idVeh) : idVeh,
          placa: dev ? (dev.licensePlate || '') : '',
          marca: mt.marca,
          ciudad: mt.ciudad,
          tipologia: mt.tipologia,
          referenciaMotor: referenciaMotorDeMarca(mt.marca),
          ancestros: dev ? ancestrosDe(dev.groups) : null
        };
      });
      eventosConfirmados.forEach(function (c) {
        var info = infoPorVehiculo[c.idVehiculo] || {
          nombre: c.idVehiculo, placa: '', marca: 'Sin marca identificada',
          ciudad: 'Sin ciudad asignada', tipologia: 'Sin tipología asignada', referenciaMotor: 'Desconocido'
        };
        c.nombreVehiculo = info.nombre;
        c.placa = info.placa;
        c.marca = info.marca;
        c.ciudad = info.ciudad;
        c.tipologia = info.tipologia;
        c.referenciaMotor = info.referenciaMotor;
        c.ancestros = info.ancestros || null;
        c.turno = clasificarTurno(c.activeFrom.getHours());
        c.claveVehiculo = c.nombreVehiculo + (c.placa ? ' - ' + c.placa : '');
      });
      return eventosConfirmados;
    });
  }

  // (2026-11-30) Se quitó filtrarPorUmbralMercedes (Mercedes >= 1500 RPM): desde el 16-10 los Mercedes tienen su
  // propia regla en Geotab que ya exige > 1600 RPM sostenido 30 s.

  // Nombres de los vehiculos sin señal de PTO (pueden no tener ningun evento que mostrar, asi que no pasan por
  // resolverVehiculos).
  function nombresDeVehiculos(ids) {
    if (ids.length === 0) return Promise.resolve({});
    return apiMultiCall(ids.map(function (id) { return ['Get', { typeName: 'Device', search: { id: id } }]; }))
      .then(function (respuestas) {
        var nombres = {};
        ids.forEach(function (id, i) {
          var dev = (respuestas[i] || [])[0];
          nombres[id] = dev ? (dev.name || id) + (dev.licensePlate ? ' - ' + dev.licensePlate : '') : id;
        });
        return nombres;
      });
  }

  // --- Texto del cruce de PTO, mismo criterio que _revisar_regla_revolucion en telegram_alertas.py ---
  function formatearDeltaPto(e) {
    if (!e.ptoPulso || e.ptoDeltaSeg === undefined) return 'PTO activo cerca (±' + VENTANA_PTO_MIN + ' min).';
    var absDelta = Math.abs(e.ptoDeltaSeg);
    var textoDelta;
    if (absDelta < 60) {
      var nSeg = Math.round(absDelta);
      textoDelta = nSeg + ' segundo' + (nSeg === 1 ? '' : 's');
    } else {
      var minutos = absDelta / 60;
      textoDelta = minutos.toFixed(1) + ' minuto' + (Math.abs(minutos - 1) < 0.05 ? '' : 's');
    }
    var direccion;
    if (e.ptoDeltaSeg < 0) direccion = textoDelta + ' antes del inicio del evento';
    else if (e.ptoDeltaSeg > 0) direccion = textoDelta + ' después del inicio del evento';
    else direccion = 'justo al inicio del evento';
    return 'PTO detectado a las ' + formatearHora(e.ptoPulso) + ' (' + direccion + ').';
  }

  // ---------------------------------------------------------------------------
  // Tripulaciones: cruce con el Excel diario de conductor-vehiculo-turno que
  // pasa el equipo de operaciones (columnas reales: PLACA, # INTERNO,
  // TRIPULACIÓN, FECHA, HORA INICIO, HORA FIN, # CEDULA, GRUPO). Se parsea
  // 100% en el navegador con SheetJS (nunca sale del equipo del usuario) y se
  // guarda en localStorage para no tener que resubirlo cada vez que se abre
  // el add-in -- misma clave que usa el add-in de Alertas por Severidad, por
  // si algun dia comparten origen y localStorage (no hace daño si no lo comparten,
  // cada uno simplemente pide su propio archivo).
  // ---------------------------------------------------------------------------
  var tripulacionesCache = [];
  var tripulacionesMetaCache = null;

  function normalizarPlacaTripulacion(valor) {
    if (valor === null || valor === undefined) return null;
    var limpio = String(valor).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return limpio || null;
  }

  // SSF.parse_date_code convierte un serial de Excel (fecha y/o fraccion de
  // dia) a sus componentes y-m-d-H-M-S mediante pura aritmetica -- sin pasar
  // por ningun Date/huso horario intermedio, asi se evita el mismo tipo de bug
  // de zona horaria que ya se corrigio una vez en el add-in de Alertas.
  function serialAFechaLocal(serialFecha, serialHora) {
    if (serialFecha === null || serialFecha === undefined) return null;
    var partesFecha = XLSX.SSF.parse_date_code(serialFecha);
    if (!partesFecha) return null;
    var horas = 0, minutos = 0, segundos = 0;
    if (serialHora !== null && serialHora !== undefined) {
      var partesHora = XLSX.SSF.parse_date_code(serialHora);
      if (partesHora) { horas = partesHora.H; minutos = partesHora.M; segundos = Math.round(partesHora.S || 0); }
    }
    return new Date(partesFecha.y, partesFecha.m - 1, partesFecha.d, horas, minutos, segundos);
  }

  // 'YYYY-MM-DD' en hora local -- clave para comparar SOLO la fecha calendario
  // (sin hora), usada para exigir que el turno sea del mismo día que el evento.
  function claveFechaLocal(fecha) {
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return fecha.getFullYear() + '-' + pad(fecha.getMonth() + 1) + '-' + pad(fecha.getDate());
  }

  function parsearArchivoTripulaciones(arrayBuffer) {
    var wb = XLSX.read(arrayBuffer, { type: 'array' });
    var ws = wb.Sheets[wb.SheetNames[0]];
    var filas = XLSX.utils.sheet_to_json(ws, { raw: true, defval: null });

    var turnos = [];
    filas.forEach(function (f) {
      var placa = normalizarPlacaTripulacion(f['PLACA']);
      var conductorCrudo = f['TRIPULACIÓN'] || f['TRIPULACION'];
      if (!placa || !conductorCrudo) return;

      var desde = serialAFechaLocal(f['FECHA'], f['HORA INICIO']);
      var hasta = serialAFechaLocal(f['FECHA'], f['HORA FIN']);
      if (!desde || !hasta) return;
      // 'fechaTurno' se guarda ANTES del ajuste de medianoche: es la fecha real
      // que trae la columna FECHA del Excel (el día al que pertenece el turno),
      // no la fecha en que se cruza el evento. Se usa en buscarConductor para
      // exigir coincidencia exacta de día -- ver comentario ahí.
      var fechaTurno = claveFechaLocal(desde);
      if (hasta <= desde) hasta = new Date(hasta.getTime() + 24 * 60 * 60 * 1000); // turno nocturno cruza medianoche

      turnos.push({
        placa: placa,
        codigoInterno: f['# INTERNO'] !== null && f['# INTERNO'] !== undefined ? String(f['# INTERNO']).trim() : null,
        conductor: String(conductorCrudo).trim(),
        cedula: f['# CEDULA'] !== null && f['# CEDULA'] !== undefined ? String(f['# CEDULA']).trim() : null,
        grupo: f['GRUPO'] || null,
        fechaTurno: fechaTurno,
        desde: desde.toISOString(),
        hasta: hasta.toISOString()
      });
    });
    return turnos;
  }

  function cargarTripulacionesGuardadas() {
    try {
      var datos = JSON.parse(localStorage.getItem(CLAVE_LOCALSTORAGE_TRIPULACIONES) || 'null');
      var meta = JSON.parse(localStorage.getItem(CLAVE_LOCALSTORAGE_TRIPULACIONES_META) || 'null');
      tripulacionesCache = Array.isArray(datos) ? datos : [];
      tripulacionesMetaCache = meta;
    } catch (e) { tripulacionesCache = []; tripulacionesMetaCache = null; }
  }

  function guardarTripulaciones(turnos, meta) {
    tripulacionesCache = turnos;
    tripulacionesMetaCache = meta;
    try {
      localStorage.setItem(CLAVE_LOCALSTORAGE_TRIPULACIONES, JSON.stringify(turnos));
      localStorage.setItem(CLAVE_LOCALSTORAGE_TRIPULACIONES_META, JSON.stringify(meta));
    } catch (e) { console.error('No se pudo guardar el archivo de tripulaciones (localStorage lleno o no disponible):', e); }
  }

  // Devuelve el/los nombre(s) de conductor cuyo turno cubre 'fecha' para ese
  // vehiculo (por placa O por codigo interno -- lo que primero coincida).
  // Si hay mas de un turno solapado (pasa en la data real: dos conductores
  // con el mismo horario de inicio en rutas distintas), se devuelven todos
  // separados por " / " en vez de adivinar cual es el correcto. SOLO match
  // exacto -- a proposito, sin tolerancia ni aproximacion: la atribucion de
  // conductor puede usarse para llamados de atencion, asi que "No identificado"
  // (dato faltante, honesto) es preferible a un nombre aproximado que alguien
  // podria leer como un hecho confirmado.
  //
  // El archivo de tripulaciones SIEMPRE llega un dia despues del que cubre
  // (se carga hoy con la info de ayer, workflow fijo del usuario) -- por eso
  // se exige que 'fechaTurno' (el dia real de la fila) sea EXACTAMENTE el
  // mismo dia calendario que 'fecha' (el evento a identificar), incluso para
  // turnos nocturnos que cruzan medianoche. Sin este chequeo, un turno de
  // ayer que se extiende +24h por cruzar medianoche podia "alcanzar" y dar
  // falso positivo sobre eventos de HOY con el conductor de un turno viejo
  // (bug real detectado 2026-09-10: aparecia el conductor de la manana en
  // eventos de la tarde del dia siguiente). Mientras no se cargue el archivo
  // de HOY, cualquier evento de hoy debe quedar "No identificado" a proposito.
  function buscarConductor(placaVehiculo, codigoVehiculo, fecha) {
    if (!tripulacionesCache.length || !fecha) return null;
    var placaNorm = normalizarPlacaTripulacion(placaVehiculo);
    var codigoNorm = codigoVehiculo ? String(codigoVehiculo).trim() : null;
    var fechaEventoClave = claveFechaLocal(fecha);

    var nombresExactos = [];
    var gruposExactos = [];
    for (var i = 0; i < tripulacionesCache.length; i++) {
      var t = tripulacionesCache[i];
      var coincideVehiculo = (placaNorm && t.placa === placaNorm) || (codigoNorm && t.codigoInterno === codigoNorm);
      if (!coincideVehiculo) continue;
      if (t.fechaTurno !== fechaEventoClave) continue;
      var desde = new Date(t.desde), hasta = new Date(t.hasta);
      if (fecha >= desde && fecha <= hasta) {
        if (nombresExactos.indexOf(t.conductor) === -1) nombresExactos.push(t.conductor);
        if (t.grupo && gruposExactos.indexOf(t.grupo) === -1) gruposExactos.push(t.grupo);
      }
    }
    return nombresExactos.length
      ? { texto: nombresExactos.join(' / '), grupo: gruposExactos.join(' / ') || null, aproximado: false }
      : null;
  }

  // Texto final a mostrar: nombre + su grupo de ruta (columna GRUPO del Excel,
  // ej. R3/R4/R8 -- distinto del Turno T1/T2/T3 que se calcula por hora del evento).
  function textoConductorConGrupo(resultado) {
    if (!resultado) return 'No identificado';
    return resultado.texto + (resultado.grupo ? ' (Grupo ' + resultado.grupo + ')' : '');
  }

  // Extrae codigo/placa del 'name' del Device, que en esta cuenta siempre
  // viene como 'CODIGO-PLACA' (ej. '1148-NWW623') -- mismo criterio que
  // placa_desde_nombre_device en herramientas/cruce_inventario_geotab.py.
  function codigoYPlacaDeNombre(nombreDevice) {
    if (!nombreDevice) return { codigo: null, placa: null };
    var partes = nombreDevice.split('-');
    if (partes.length < 2) return { codigo: null, placa: nombreDevice };
    return { codigo: partes[0], placa: partes.slice(1).join('-') };
  }

  // ===========================================================================
  // INTERFAZ (v2.1): mismo diseño que "Alertas por Severidad" -- encabezado de
  // centro de control, 3 tarjetas KPI con borde de color, barra de control
  // unificada y tarjetas por vehículo con filas teñidas por nivel. Piezas
  // copiadas de _build_alertas_fallas/alertasFallas.js (D, ICONOS, crearIcono,
  // crearSelectOscuro, crearTarjetaKpi...): si se cambian allá, copiarlas de nuevo.
  // ===========================================================================
  var D = {
    // azul marino del diseño de Seguimiento de Temperatura v1.9 (estándar desde 2026-12-02)
    bg: '#0D1526', panel: '#152036', panelAlt: '#121B2E', border: '#2A3A57', borderStrong: '#3B5078',
    text: '#E2E8F0', textSoft: '#CBD5E1', muted: '#94A3B8', faint: '#64748B',
    verde: '#00D084', rojo: '#FF4D4F', naranja: '#FAAD14',
    sombra: '0 4px 14px rgba(0,0,0,0.25)'
  };

  // Confirmado se ve como ALTA de Alertas, Probable como MEDIA
  var ESTILO_NIVEL_PTO = {
    'Confirmado': { color: '#FF4D4F', fondo: 'rgba(255,77,79,0.18)', borde: 'rgba(255,77,79,0.45)', texto: '#FECACA', fila: 'rgba(255,77,79,0.10)', filaHover: 'rgba(255,77,79,0.17)' },
    'Probable': { color: '#FAAD14', fondo: 'rgba(250,173,20,0.18)', borde: 'rgba(250,173,20,0.45)', texto: '#FDE68A', fila: 'rgba(250,173,20,0.08)', filaHover: 'rgba(250,173,20,0.15)' }
  };

  var ICONOS = {
    alerta: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    circulo: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    barras: '<line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/>',
    calendario: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    buscar: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    actualizar: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    hoja: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'
  };

  function crearIcono(nombre, lado, color) {
    var envoltorio = crear('span', { display: 'inline-flex', width: lado, height: lado, flex: 'none' });
    if (color) envoltorio.style.color = color;
    envoltorio.setAttribute('aria-hidden', 'true');
    envoltorio.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" ' +
      'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONOS[nombre] + '</svg>';
    return envoltorio;
  }

  function limpiarNodo(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  // Animaciones por la Web Animations API: Geotab quita los <style> (no hay @keyframes).
  function pulsar(el) {
    if (el.animate) el.animate([{ transform: 'scale(1)', opacity: 0.7 }, { transform: 'scale(2.6)', opacity: 0 }],
      { duration: 1600, iterations: Infinity, easing: 'ease-out' });
  }
  function girar(el) {
    return el.animate ? el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 900, iterations: Infinity }) : null;
  }

  // "1/12, 2:52 p. m." en hora de Bogotá; la fecha completa va en el title.
  function fechaCorta(fecha) {
    return fecha.toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  }
  function horaCorta(fecha) {
    return fecha.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit', hour12: true });
  }

  // --- Estado de filtros (todo en el navegador, sin volver a consultar Geotab) ---
  var eventosCache = [];
  var filtroEstado = { texto: '', turno: 'Todos', ciudad: 'Todas', vehiculo: null, rpmMinimo: '', nivel: 'Todos' };
  var diagnosticoCache = { sinSenal: [], descartadosRegen: 0 }; // avisos de calidad del dato de la ultima carga
  var CLAVE_MODO_VISTA = 'sobreRevolucionPTO_modoVista';
  var modoVista = (function () { try { return localStorage.getItem(CLAVE_MODO_VISTA) === 'cronologico' ? 'cronologico' : 'vehiculo'; } catch (e) { return 'vehiculo'; } })();

  // ignorarNivel: las tarjetas KPI cuentan confirmados y probables aunque uno de los dos esté filtrado
  function aplicarFiltros(eventos, ignorarNivel) {
    var texto = filtroEstado.texto.trim().toLowerCase();
    var rpmMin = parseFloat(filtroEstado.rpmMinimo);
    var hayRpmMin = !isNaN(rpmMin) && filtroEstado.rpmMinimo !== '';
    return eventos.filter(function (e) {
      if (!enFiltroGrupos(e.ancestros)) return false;
      if (texto && (e.claveVehiculo + ' ' + e.marca + ' ' + e.tipologia + ' ' + e.ciudad).toLowerCase().indexOf(texto) === -1) return false;
      if (filtroEstado.turno !== 'Todos' && e.turno !== filtroEstado.turno) return false;
      if (filtroEstado.ciudad !== 'Todas' && e.ciudad !== filtroEstado.ciudad) return false;
      if (!ignorarNivel && filtroEstado.nivel !== 'Todos' && e.nivelPto !== filtroEstado.nivel) return false;
      if (filtroEstado.vehiculo && e.claveVehiculo !== filtroEstado.vehiculo) return false;
      if (hayRpmMin && (e.rpmPico === null || e.rpmPico < rpmMin)) return false;
      return true;
    });
  }

  // El filtro de ciudad y el de nivel NO cuentan: el refresco automatico sigue aunque se elija una ciudad;
  // solo se detiene con un filtro de analisis fino (texto, turno, vehiculo o piso de RPM) que un refetch pisaria.
  function hayFiltrosQueBloqueanAutoRefresco() {
    return !!(filtroEstado.texto || filtroEstado.turno !== 'Todos' || filtroEstado.vehiculo || filtroEstado.rpmMinimo);
  }
  function hayFiltrosActivos() {
    return !!(filtroEstado.texto || filtroEstado.turno !== 'Todos' || filtroEstado.ciudad !== 'Todas' || filtroEstado.vehiculo || filtroEstado.rpmMinimo || filtroEstado.nivel !== 'Todos');
  }

  // --- Encabezado -------------------------------------------------------------
  function construirEncabezado(contenedor) {
    var barra = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px',
      paddingBottom: '14px', marginBottom: '18px', borderBottom: '1px solid ' + D.border
    });
    var titulos = crear('div', { maxWidth: '820px' });
    titulos.appendChild(crear('div', { fontSize: '0.68rem', letterSpacing: '0.14em', textTransform: 'uppercase', color: D.verde, fontWeight: '700' },
      'Centro de control de telemetría'));
    titulos.appendChild(crear('h2', { margin: '2px 0 0 0', fontSize: '1.5rem', fontWeight: '700', color: '#FFFFFF', letterSpacing: '0.01em' },
      'Sobre-Revolución con PTO'));
    titulos.appendChild(crear('p', { margin: '4px 0 0 0', color: D.muted, fontSize: '0.78rem', lineHeight: '1.45' },
      'RPM > 1500 (Mercedes > 1600) sostenido 30 s con el vehículo detenido · PTO dentro del evento = Confirmado, en ±3 min = Probable · sin regeneraciones'));

    // Panel de riesgo mecanico, colapsable (pedido 2026-09-17); recuerda si estaba abierto.
    var abierto = cargarPreferenciaRiesgo();
    var TEXTO_CERRADO = '¿Por qué importa esto? Riesgo mecánico y de costos', TEXTO_ABIERTO = 'Ocultar';
    var enlace = crear('button', {
      marginTop: '6px', padding: '0', background: 'transparent', border: 'none', cursor: 'pointer',
      fontSize: '0.76rem', fontWeight: '600', color: '#FF8587', textDecoration: 'underline', fontFamily: T.font
    }, abierto ? TEXTO_ABIERTO : TEXTO_CERRADO);
    enlace.type = 'button';
    var panelRiesgo = crear('div', {
      marginTop: '8px', padding: '10px 12px', background: 'rgba(255,77,79,0.08)', border: '1px solid rgba(255,77,79,0.35)',
      borderRadius: T.radius.sm, fontSize: '0.78rem', color: D.textSoft, lineHeight: '1.45', display: abierto ? 'block' : 'none'
    }, 'Sostener el motor en RPM alto con la bomba hidráulica del compactador acoplada acelera el desgaste del sello y los ' +
       'rodamientos de la bomba, reduciendo su vida útil y elevando el riesgo de una falla costosa e imprevista en plena ruta. ' +
       'Cada evento repetido en el mismo vehículo es una señal operativa para corregir el hábito de conducción antes de que se ' +
       'traduzca en un daño real al sistema hidráulico.');
    enlace.addEventListener('click', function () {
      var ahora = panelRiesgo.style.display === 'none';
      panelRiesgo.style.display = ahora ? 'block' : 'none';
      enlace.textContent = ahora ? TEXTO_ABIERTO : TEXTO_CERRADO;
      guardarPreferenciaRiesgo(ahora);
    });
    titulos.appendChild(enlace);
    titulos.appendChild(panelRiesgo);
    barra.appendChild(titulos);

    var estado = crear('div', { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.78rem', color: D.muted, paddingTop: '4px' });
    var luz = crear('span', { position: 'relative', display: 'inline-block', width: '8px', height: '8px' });
    var onda = crear('span', { position: 'absolute', top: '0', left: '0', width: '8px', height: '8px', borderRadius: '50%', background: D.verde });
    pulsar(onda);
    luz.appendChild(onda);
    luz.appendChild(crear('span', { position: 'absolute', top: '0', left: '0', width: '8px', height: '8px', borderRadius: '50%', background: D.verde }));
    estado.appendChild(luz);
    elementos.textoActualizado = crear('span', {}, 'Cargando…');
    estado.appendChild(elementos.textoActualizado);
    barra.appendChild(estado);
    contenedor.appendChild(barra);
  }

  // --- Controles oscuros ------------------------------------------------------
  function estiloControl() {
    return {
      padding: '8px 12px', background: D.bg, border: '1px solid ' + D.borderStrong, borderRadius: T.radius.sm,
      fontSize: '0.82rem', fontFamily: T.font, color: D.textSoft, outline: 'none', colorScheme: 'dark'
    };
  }

  // Select con el borde en verde cuando tiene un filtro distinto al de por defecto.
  function crearSelectOscuro(nombreAccesible, valorDefecto, onChange) {
    var select = crear('select', estiloControl());
    select.style.cursor = 'pointer';
    select.setAttribute('aria-label', nombreAccesible);
    function resaltar() { select.style.borderColor = select.value === valorDefecto ? D.borderStrong : D.verde; }
    select.addEventListener('change', function () { resaltar(); onChange(select.value); });
    return {
      elemento: select,
      poner: function (opciones, seleccion) {   // opciones: [{ valor, texto }]; conserva la selección si sigue existiendo
        limpiarNodo(select);
        opciones.forEach(function (o) {
          var opcion = crear('option', { background: D.panel, color: D.text });
          opcion.value = o.valor;
          opcion.textContent = o.texto;
          select.appendChild(opcion);
        });
        select.value = opciones.some(function (o) { return o.valor === seleccion; }) ? seleccion : valorDefecto;
        resaltar();
        return select.value;
      }
    };
  }

  function describirRango(valorDesde, valorHasta) {
    if (!modoHistorico) return 'Últimas ' + VENTANA_LIVE_HORAS + ' h – Ahora';
    var d = new Date(valorDesde), h = new Date(valorHasta);
    if (isNaN(d.getTime()) || isNaN(h.getTime())) return 'Elegir rango';
    return fechaCorta(d) + ' – ' + fechaCorta(h);
  }

  // Tripulaciones: botón "Tripulaciones ●" (punto verde = cargado, naranja = falta), como el de Alertas.
  function crearBotonTripulaciones(onCargado) {
    var envoltorio = crear('div', { display: 'inline-flex' });
    var boton = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '8px 14px', cursor: 'pointer',
      background: D.panelAlt, border: '1px solid ' + D.borderStrong, borderRadius: T.radius.sm,
      color: D.textSoft, fontSize: '0.82rem', fontFamily: T.font
    });
    boton.type = 'button';
    boton.appendChild(crearIcono('hoja', '16px'));
    boton.appendChild(crear('span', {}, 'Tripulaciones'));
    var punto = crear('span', { width: '7px', height: '7px', borderRadius: '50%' });
    boton.appendChild(punto);
    function pintarEstado() {
      var cargado = !!(tripulacionesMetaCache && tripulacionesCache.length);
      punto.style.background = cargado ? D.verde : D.naranja;
      boton.title = cargado
        ? 'Tripulaciones: ' + tripulacionesMetaCache.nombreArchivo + ' — ' + tripulacionesCache.length + ' turnos (cargado ' + tripulacionesMetaCache.cargadoEn + '). Clic para cargar otro.'
        : 'Sin archivo de tripulaciones: el conductor no se puede identificar. Clic para cargar el Excel.';
    }
    pintarEstado();

    var inputArchivo = crear('input', { display: 'none' });
    inputArchivo.type = 'file';
    inputArchivo.accept = '.xlsx,.xls';
    inputArchivo.addEventListener('change', function () {
      var archivo = inputArchivo.files && inputArchivo.files[0];
      if (!archivo) return;
      var lector = new FileReader();
      lector.onload = function (evento) {
        try {
          var turnos = parsearArchivoTripulaciones(evento.target.result);
          if (!turnos.length) {
            alert('No se encontraron filas validas en ese Excel (se esperan columnas PLACA, TRIPULACIÓN, FECHA, HORA INICIO, HORA FIN).');
            return;
          }
          guardarTripulaciones(turnos, { nombreArchivo: archivo.name, cargadoEn: formatearFechaHora(new Date()), filas: turnos.length });
          pintarEstado();
          if (onCargado) onCargado();
        } catch (e) {
          console.error('Error parseando archivo de tripulaciones:', e);
          alert('No se pudo leer ese archivo como Excel. Revisa que sea el .xlsx correcto.');
        }
      };
      lector.readAsArrayBuffer(archivo);
      inputArchivo.value = '';
    });
    boton.addEventListener('click', function () { inputArchivo.click(); });
    envoltorio.appendChild(boton);
    envoltorio.appendChild(inputArchivo);
    return envoltorio;
  }

  // --- Barra de control: rango, búsqueda, filtros, tripulaciones y Actualizar ---
  function construirBarraControl(contenedor, onCambio) {
    var panel = crear('div', {
      display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between',
      background: D.panel, border: '1px solid ' + D.border, borderRadius: T.radius.sm, padding: '12px', marginBottom: '14px'
    });
    var izquierda = crear('div', { display: 'flex', flex: '1 1 0', minWidth: '0', flexWrap: 'wrap', gap: '12px', alignItems: 'center' });
    var derecha = crear('div', { display: 'flex', flex: 'none', gap: '8px', alignItems: 'center' });

    // Rango de fechas: botón + ventana flotante. "Aplicar" = modo histórico (el refresco no toca las fechas);
    // "Últimas 5 horas" = vuelve al modo en vivo.
    var rangoGuardado = cargarRangoGuardado();
    var inputDesde = crear('input', estiloControl());
    inputDesde.type = 'datetime-local';
    inputDesde.value = rangoGuardado.desde;
    inputDesde.setAttribute('aria-label', 'Desde');
    var inputHasta = crear('input', estiloControl());
    inputHasta.type = 'datetime-local';
    inputHasta.value = rangoGuardado.hasta;
    inputHasta.setAttribute('aria-label', 'Hasta');

    var envFecha = crear('div', { position: 'relative' });
    var botonFecha = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '8px 14px', cursor: 'pointer',
      background: D.panelAlt, border: '1px solid ' + D.borderStrong, borderRadius: T.radius.sm,
      color: D.textSoft, fontSize: '0.82rem', fontFamily: T.font
    });
    botonFecha.type = 'button';
    botonFecha.appendChild(crearIcono('calendario', '16px'));
    var textoRango = crear('span');
    botonFecha.appendChild(textoRango);
    envFecha.appendChild(botonFecha);
    function actualizarTextoRango() {
      textoRango.textContent = describirRango(inputDesde.value, inputHasta.value);
      botonFecha.style.borderColor = modoHistorico ? D.verde : D.borderStrong;
    }
    actualizarTextoRango();

    var ventana = crear('div', {
      display: 'none', flexDirection: 'column', gap: '10px', position: 'absolute', top: 'calc(100% + 6px)', left: '0',
      zIndex: '30', minWidth: '270px', padding: '14px', background: D.panel, border: '1px solid ' + D.borderStrong,
      borderRadius: T.radius.sm, boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
    });
    function campo(etiqueta, input) {
      var env = crear('label', { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.72rem', color: D.muted, fontWeight: '600' }, etiqueta);
      env.appendChild(input);
      return env;
    }
    ventana.appendChild(campo('Desde', inputDesde));
    ventana.appendChild(campo('Hasta', inputHasta));
    var mensajeRango = crear('div', { display: 'none', fontSize: '0.74rem', color: '#FF8587' });
    ventana.appendChild(mensajeRango);
    var filaBotones = crear('div', { display: 'flex', gap: '8px' });
    var botonAplicar = crear('button', {
      flex: '1', padding: '8px 12px', background: D.verde, color: '#06210F', border: 'none',
      borderRadius: T.radius.sm, fontWeight: '700', fontSize: '0.8rem', cursor: 'pointer'
    }, 'Aplicar');
    botonAplicar.type = 'button';
    var botonVivo = crear('button', {
      flex: '1', padding: '8px 12px', background: 'transparent', color: D.textSoft, border: '1px solid ' + D.borderStrong,
      borderRadius: T.radius.sm, fontWeight: '600', fontSize: '0.8rem', cursor: 'pointer'
    }, 'Últimas ' + VENTANA_LIVE_HORAS + ' horas');
    botonVivo.type = 'button';
    filaBotones.appendChild(botonAplicar);
    filaBotones.appendChild(botonVivo);
    ventana.appendChild(filaBotones);
    envFecha.appendChild(ventana);

    function cerrarVentana() { ventana.style.display = 'none'; }
    botonFecha.addEventListener('click', function () {
      if (ventana.style.display === 'none') { ventana.style.display = 'flex'; mensajeRango.style.display = 'none'; } else cerrarVentana();
    });
    document.addEventListener('mousedown', function (e) { if (!envFecha.contains(e.target)) cerrarVentana(); });
    ventana.addEventListener('keydown', function (e) { if (e.key === 'Escape') cerrarVentana(); });
    botonAplicar.addEventListener('click', function () {
      var d = new Date(inputDesde.value), h = new Date(inputHasta.value), problema = null;
      if (isNaN(d.getTime()) || isNaN(h.getTime())) problema = 'Completa las dos fechas.';
      else if (d.getTime() >= h.getTime()) problema = '"Desde" debe ser anterior a "Hasta".';
      if (problema) { mensajeRango.textContent = problema; mensajeRango.style.display = 'block'; return; }
      modoHistorico = true;
      guardarRango(inputDesde.value, inputHasta.value);
      actualizarTextoRango();
      cerrarVentana();
      cargarYRenderizar(d, h);
    });
    botonVivo.addEventListener('click', function () { cerrarVentana(); modoHistorico = false; refrescarDatos(); });
    izquierda.appendChild(envFecha);

    // Búsqueda
    var envBusqueda = crear('div', { position: 'relative', flex: '1 1 200px', minWidth: '180px' });
    var iconoBusqueda = crearIcono('buscar', '16px', D.faint);
    aplicarEstilo(iconoBusqueda, { position: 'absolute', left: '11px', top: '50%', marginTop: '-8px', pointerEvents: 'none' });
    envBusqueda.appendChild(iconoBusqueda);
    var inputBusqueda = crear('input', estiloControl());
    aplicarEstilo(inputBusqueda, { width: '100%', boxSizing: 'border-box', paddingLeft: '34px' });
    inputBusqueda.type = 'text';
    inputBusqueda.placeholder = 'Buscar móvil, placa, marca, ciudad…';
    inputBusqueda.setAttribute('aria-label', 'Buscar móvil, placa, marca o ciudad');
    inputBusqueda.addEventListener('input', function () { filtroEstado.texto = inputBusqueda.value; onCambio(); });
    inputBusqueda.addEventListener('focus', function () { inputBusqueda.style.borderColor = D.verde; });
    inputBusqueda.addEventListener('blur', function () { inputBusqueda.style.borderColor = D.borderStrong; });
    envBusqueda.appendChild(inputBusqueda);
    izquierda.appendChild(envBusqueda);

    // Filtros
    var OPCIONES_NIVEL = [
      { valor: 'Todos', texto: 'PTO: Todos' }, { valor: NIVEL_PTO.CONFIRMADO, texto: 'PTO: Confirmado' }, { valor: NIVEL_PTO.PROBABLE, texto: 'PTO: Probable' }
    ];
    var OPCIONES_TURNO = [
      { valor: 'Todos', texto: 'Turno: Todos' }, { valor: 'T1', texto: 'Turno: T1 (Mañana)' },
      { valor: 'T2', texto: 'Turno: T2 (Tarde)' }, { valor: 'T3', texto: 'Turno: T3 (Noche)' }
    ];
    var opcionesCiudad = [{ valor: 'Todas', texto: 'Todas las ciudades' }];
    var selectCiudad = crearSelectOscuro('Ciudad', 'Todas', function (v) { filtroEstado.ciudad = v; onCambio(); });
    selectCiudad.poner(opcionesCiudad, 'Todas');
    var selectNivel = crearSelectOscuro('Nivel de PTO', 'Todos', function (v) { filtroEstado.nivel = v; onCambio(); });
    selectNivel.poner(OPCIONES_NIVEL, 'Todos');
    selectNivel.elemento.title = AYUDA_NIVEL_PTO.Confirmado + ' ' + AYUDA_NIVEL_PTO.Probable;
    var selectTurno = crearSelectOscuro('Turno', 'Todos', function (v) { filtroEstado.turno = v; onCambio(); });
    selectTurno.poner(OPCIONES_TURNO, 'Todos');
    var inputRpm = crear('input', estiloControl());
    aplicarEstilo(inputRpm, { width: '110px', boxSizing: 'border-box' });
    inputRpm.type = 'number';
    inputRpm.min = '0';
    inputRpm.step = '50';
    inputRpm.placeholder = 'RPM mínimo';
    inputRpm.setAttribute('aria-label', 'RPM mínimo');
    inputRpm.addEventListener('input', function () {
      filtroEstado.rpmMinimo = inputRpm.value;
      inputRpm.style.borderColor = inputRpm.value ? D.verde : D.borderStrong;
      onCambio();
    });
    izquierda.appendChild(selectCiudad.elemento);
    izquierda.appendChild(selectNivel.elemento);
    izquierda.appendChild(selectTurno.elemento);
    izquierda.appendChild(inputRpm);

    var botonLimpiar = crear('button', {
      padding: '8px 12px', background: 'transparent', border: 'none', color: D.muted,
      fontSize: '0.8rem', fontWeight: '600', cursor: 'pointer', textDecoration: 'underline'
    }, 'Limpiar filtros');
    botonLimpiar.type = 'button';
    botonLimpiar.addEventListener('click', function () {
      filtroEstado.texto = ''; filtroEstado.ciudad = 'Todas'; filtroEstado.vehiculo = null;
      filtroEstado.turno = 'Todos'; filtroEstado.nivel = 'Todos'; filtroEstado.rpmMinimo = '';
      inputBusqueda.value = ''; inputRpm.value = ''; inputRpm.style.borderColor = D.borderStrong;
      selectCiudad.poner(opcionesCiudad, 'Todas');
      selectNivel.poner(OPCIONES_NIVEL, 'Todos');
      selectTurno.poner(OPCIONES_TURNO, 'Todos');
      chipVehiculo.style.display = 'none';
      onCambio();
    });
    izquierda.appendChild(botonLimpiar);

    derecha.appendChild(crearBotonTripulaciones(onCambio));
    var botonActualizar = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '9px 18px', cursor: 'pointer',
      background: 'linear-gradient(180deg, #19E39A 0%, #00B873 100%)', color: '#04281C', border: '1px solid rgba(94,234,176,0.6)',
      borderRadius: '8px', boxShadow: '0 0 18px rgba(0,208,132,0.45)', fontWeight: '700', fontSize: '0.84rem', fontFamily: T.font
    });
    botonActualizar.type = 'button';
    botonActualizar.title = 'Vuelve a las últimas ' + VENTANA_LIVE_HORAS + ' horas y trae los datos de nuevo';
    var iconoActualizar = crearIcono('actualizar', '16px');
    botonActualizar.appendChild(iconoActualizar);
    botonActualizar.appendChild(crear('span', {}, 'Actualizar'));
    // "Actualizar" siempre vuelve al modo en vivo: es la forma explicita de decir "ya termine con el rango historico".
    botonActualizar.addEventListener('click', function () { modoHistorico = false; refrescarDatos(); });
    derecha.appendChild(botonActualizar);

    panel.appendChild(izquierda);
    panel.appendChild(derecha);
    contenedor.appendChild(panel);

    // Chip "Filtrando por: <vehículo>" (clic en un reincidente o en el vehículo de la tabla)
    var chipVehiculo = crear('div', { display: 'none', alignItems: 'center', gap: '10px', margin: '-4px 0 14px 0' });
    var textoChip = crear('span', {
      fontSize: '0.78rem', color: D.verde, background: 'rgba(0,208,132,0.12)', border: '1px solid rgba(0,208,132,0.35)',
      padding: '5px 12px', borderRadius: T.radius.pill, fontWeight: '600'
    });
    var botonQuitarChip = crear('button', {
      background: 'transparent', border: 'none', color: D.muted, cursor: 'pointer', fontSize: '0.78rem', fontWeight: '600', textDecoration: 'underline'
    }, 'Quitar filtro');
    botonQuitarChip.type = 'button';
    botonQuitarChip.addEventListener('click', function () { filtroEstado.vehiculo = null; chipVehiculo.style.display = 'none'; onCambio(); });
    chipVehiculo.appendChild(textoChip);
    chipVehiculo.appendChild(botonQuitarChip);
    contenedor.appendChild(chipVehiculo);

    var animacionGiro = null;
    return {
      inputDesde: inputDesde,
      inputHasta: inputHasta,
      actualizarTextoRango: actualizarTextoRango,
      marcarCargando: function (cargando) {
        botonActualizar.disabled = cargando;
        botonAplicar.disabled = cargando;
        botonActualizar.style.opacity = cargando ? '0.65' : '1';
        botonActualizar.style.cursor = cargando ? 'wait' : 'pointer';
        if (cargando && !animacionGiro) animacionGiro = girar(iconoActualizar);
        if (!cargando && animacionGiro) { animacionGiro.cancel(); animacionGiro = null; }
      },
      mostrarChipVehiculo: function (nombre) { textoChip.textContent = 'Filtrando por: ' + nombre; chipVehiculo.style.display = 'flex'; },
      ocultarChipVehiculo: function () { chipVehiculo.style.display = 'none'; },
      actualizarOpcionesCiudad: function (ciudades) {
        opcionesCiudad = [{ valor: 'Todas', texto: 'Todas las ciudades' }].concat(ciudades.map(function (c) { return { valor: c, texto: c }; }));
        filtroEstado.ciudad = selectCiudad.poner(opcionesCiudad, filtroEstado.ciudad);
      },
      seleccionarNivel: function (nivel) { filtroEstado.nivel = selectNivel.poner(OPCIONES_NIVEL, nivel); }
    };
  }

  var barraFiltrosRefs = null;

  function filtrarPorVehiculo(clave) {
    filtroEstado.vehiculo = filtroEstado.vehiculo === clave ? null : clave;
    if (filtroEstado.vehiculo) barraFiltrosRefs.mostrarChipVehiculo(clave.split(' - ')[0]);
    else barraFiltrosRefs.ocultarChipVehiculo();
    actualizarVista();
  }

  // --- Tarjetas KPI + reincidentes --------------------------------------------

  // '#RRGGBB' + opacidad -> 'rgba(...)' (degradados y bordes de las tarjetas KPI)
  function hexA(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function crearTarjetaKpi(color, titulo, icono, alClic) {
    var tarjeta = crear('div', {
      display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px', minHeight: '108px',
      background: 'linear-gradient(135deg, ' + hexA(color, 0.24) + ' 0%, ' + hexA(color, 0.05) + ' 100%), ' + D.panel,
      border: '1px solid ' + hexA(color, 0.55), borderRadius: '10px', padding: '16px 18px',
      boxShadow: '0 0 16px ' + hexA(color, 0.12) + ', inset 0 1px 0 rgba(255,255,255,0.04)', cursor: alClic ? 'pointer' : 'default'
    });
    var cabecera = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px',
      color: D.muted, fontSize: '0.72rem', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.06em'
    });
    cabecera.appendChild(crear('span', {}, titulo));
    var cajaIcono = crear('div', {
      flex: 'none', width: '44px', height: '44px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
    });
    cajaIcono.appendChild(crearIcono(icono, '24px', color));
    cabecera.appendChild(cajaIcono);
    var cuerpo = crear('div');
    tarjeta.appendChild(cabecera);
    tarjeta.appendChild(cuerpo);
    if (alClic) {
      tarjeta.addEventListener('click', alClic);
      tarjeta.addEventListener('mouseenter', function () { tarjeta.style.borderColor = color; });
      tarjeta.addEventListener('mouseleave', function () { tarjeta.style.borderColor = hexA(color, 0.55); });
    }
    return { tarjeta: tarjeta, cuerpo: cuerpo };
  }

  function crearNumeroKpi(valor, unidad) {
    var fila = crear('div', { display: 'flex', alignItems: 'baseline', gap: '8px' });
    fila.appendChild(crear('span', { fontSize: '2.3rem', fontWeight: '700', color: '#FFFFFF', lineHeight: '1', fontVariantNumeric: 'tabular-nums' }, String(valor)));
    fila.appendChild(crear('span', { fontSize: '0.9rem', color: D.faint }, unidad));
    return fila;
  }

  function contarVehiculos(lista) {
    var vistos = {};
    lista.forEach(function (e) { vistos[e.idVehiculo] = true; });
    return Object.keys(vistos).length;
  }

  function construirKpis(contenedor, eventos) {
    var confirmados = eventos.filter(function (e) { return e.nivelPto === NIVEL_PTO.CONFIRMADO; });
    var probables = eventos.filter(function (e) { return e.nivelPto === NIVEL_PTO.PROBABLE; });
    var rpmMax = null, segundos = 0;
    eventos.forEach(function (e) {
      if (e.rpmPico !== null && (rpmMax === null || e.rpmPico > rpmMax)) rpmMax = e.rpmPico;
      segundos += e.duracionSeg || 0;
    });
    function alternarNivel(nivel) {
      return function () { barraFiltrosRefs.seleccionarNivel(filtroEstado.nivel === nivel ? 'Todos' : nivel); actualizarVista(); };
    }
    function textoVehiculos(n) { return n + (n === 1 ? ' vehículo' : ' vehículos'); }

    var fila = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px', marginBottom: '12px' });

    var kConf = crearTarjetaKpi(D.rojo, 'Confirmados (PTO dentro del evento)', 'alerta', alternarNivel(NIVEL_PTO.CONFIRMADO));
    kConf.cuerpo.appendChild(crearNumeroKpi(confirmados.length, confirmados.length === 1 ? 'evento' : 'eventos'));
    kConf.cuerpo.appendChild(crear('div', { fontSize: '0.78rem', color: D.muted, marginTop: '6px' },
      textoVehiculos(contarVehiculos(confirmados)) + ' · compactando con RPM alta'));
    kConf.tarjeta.title = AYUDA_NIVEL_PTO.Confirmado + ' Clic para ver solo estos.';

    var kProb = crearTarjetaKpi(D.naranja, 'Probables (PTO en ±3 min)', 'circulo', alternarNivel(NIVEL_PTO.PROBABLE));
    kProb.cuerpo.appendChild(crearNumeroKpi(probables.length, probables.length === 1 ? 'evento' : 'eventos'));
    kProb.cuerpo.appendChild(crear('div', { fontSize: '0.78rem', color: D.muted, marginTop: '6px' },
      textoVehiculos(contarVehiculos(probables)) + ' · seguimiento'));
    kProb.tarjeta.title = AYUDA_NIVEL_PTO.Probable + ' Clic para ver solo estos.';

    var kTot = crearTarjetaKpi(D.verde, 'Vehículos involucrados', 'barras');
    kTot.cuerpo.appendChild(crearNumeroKpi(contarVehiculos(eventos), contarVehiculos(eventos) === 1 ? 'vehículo' : 'vehículos'));
    if (eventos.length) {
      var barra = crear('div', { display: 'flex', height: '6px', borderRadius: '3px', overflow: 'hidden', margin: '10px 0 8px 0', background: D.border });
      barra.appendChild(crear('div', { width: (confirmados.length / eventos.length * 100) + '%', background: D.rojo }));
      barra.appendChild(crear('div', { width: (probables.length / eventos.length * 100) + '%', background: D.naranja }));
      kTot.cuerpo.appendChild(barra);
    }
    kTot.cuerpo.appendChild(crear('div', { fontSize: '0.76rem', color: D.textSoft },
      'RPM máximo ' + (rpmMax !== null ? rpmMax.toFixed(0) : 'N/D') + ' · Tiempo total ' + formatearDuracionTotal(segundos)));

    fila.appendChild(kConf.tarjeta);
    fila.appendChild(kProb.tarjeta);
    fila.appendChild(kTot.tarjeta);
    contenedor.appendChild(fila);

    // Más reincidentes (reemplaza la gráfica Top 5): clic = filtrar por ese vehículo
    var conteo = {};
    eventos.forEach(function (e) { conteo[e.claveVehiculo] = (conteo[e.claveVehiculo] || 0) + 1; });
    var top = Object.keys(conteo).sort(function (a, b) { return conteo[b] - conteo[a]; }).slice(0, 5);
    if (!top.length) return;
    var chips = crear('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginBottom: '16px' });
    chips.appendChild(crear('span', { fontSize: '0.76rem', color: D.muted, marginRight: '2px' }, 'Más reincidentes:'));
    top.forEach(function (clave, i) {
      var activo = filtroEstado.vehiculo === clave;
      var chip = crear('button', {
        padding: '5px 12px', borderRadius: T.radius.pill, cursor: 'pointer', fontFamily: T.font, fontSize: '0.76rem', fontWeight: '600',
        background: activo ? 'rgba(0,208,132,0.12)' : D.panel, color: activo ? D.verde : D.textSoft,
        border: '1px solid ' + (activo ? 'rgba(0,208,132,0.5)' : D.borderStrong)
      }, (i + 1) + '. ' + clave.split(' - ')[0] + ' · ' + conteo[clave]);
      chip.type = 'button';
      chip.title = 'Clic para ver solo los eventos de este vehículo';
      chip.addEventListener('click', function () { filtrarPorVehiculo(clave); });
      chips.appendChild(chip);
    });
    contenedor.appendChild(chips);
  }

  // --- Avisos de calidad del dato (2026-11-30): lo que no se puede medir se dice ---
  function construirAvisosDato(contenedor) {
    var d = diagnosticoCache;
    if (!d.sinSenal.length && !d.descartadosRegen) return;
    var panel = crear('div', {
      display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px', padding: '12px 16px',
      background: D.panel, border: '1px solid ' + D.border, borderLeft: '4px solid ' + D.naranja, borderRadius: T.radius.sm
    });
    d.sinSenal.forEach(function (s) {
      var cuando = s.ultimaLectura ? 'última lectura de PTO el ' + formatearFechaHora(s.ultimaLectura) : 'sin ninguna lectura de PTO';
      panel.appendChild(crear('div', { fontSize: '0.8rem', color: '#FDE68A', fontWeight: '600' },
        s.nombre + ': ' + cuando + '. Sus ' + s.eventos + ' evento(s) de RPM alta no se pueden confirmar ni descartar.'));
    });
    if (d.descartadosRegen) {
      panel.appendChild(crear('div', { fontSize: '0.8rem', color: D.muted },
        d.descartadosRegen + ' evento(s) con PTO descartado(s) porque el DPF estaba regenerando (RPM alta que no es del operador).'));
    }
    contenedor.appendChild(panel);
  }

  // --- Tablas -------------------------------------------------------------------
  function formatearFechaHora(d) {
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  // Segundos cuando dura menos de 1 min: "0.5 min" obliga a hacer la cuenta al reves.
  function formatearDuracion(segundos) {
    if (segundos < 60) return Math.round(segundos) + ' s';
    return (segundos / 60).toFixed(1) + ' min';
  }
  function formatearDuracionTotal(segundos) {
    var minTotal = Math.round(segundos / 60), h = Math.floor(minTotal / 60), m = minTotal % 60;
    return h > 0 ? (h + 'h ' + m + 'min') : (m + ' min');
  }
  function formatearHora(d) {
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function crearPildoraNivel(nivel) {
    var estilo = ESTILO_NIVEL_PTO[nivel];
    if (!estilo) return crear('span', { color: D.faint }, 'N/D');
    var p = crear('span', {
      display: 'inline-block', minWidth: '74px', textAlign: 'center', padding: '2px 10px', borderRadius: '4px',
      background: estilo.fondo, color: estilo.texto, border: '1px solid ' + estilo.borde,
      fontWeight: '700', fontSize: '0.66rem', letterSpacing: '0.06em', textTransform: 'uppercase'
    }, nivel);
    p.title = AYUDA_NIVEL_PTO[nivel];
    return p;
  }

  var NOMBRE_TURNO = { T1: 'Mañana (05:00–12:59)', T2: 'Tarde (13:00–20:59)', T3: 'Noche (21:00–04:59)' };
  var ESTILO_CELDA = { padding: '10px 14px', borderBottom: '1px solid ' + D.border, verticalAlign: 'middle' };

  function celda(estilos, contenido) {
    var td = crear('td', ESTILO_CELDA);
    if (estilos) aplicarEstilo(td, estilos);
    if (contenido !== undefined && contenido !== null) {
      if (typeof contenido === 'string') td.textContent = contenido; else td.appendChild(contenido);
    }
    return td;
  }

  // Texto corto del cruce con PTO para la tabla ("PTO 14:50:12 · 20 s antes"); el detalle completo va en el title.
  function textoCruceCorto(e) {
    if (!e.ptoPulso) return '—';
    var abs = Math.abs(e.ptoDeltaSeg || 0);
    var cuanto = abs < 60 ? Math.round(abs) + ' s' : (abs / 60).toFixed(1) + ' min';
    var lado = e.ptoDeltaSeg < 0 ? cuanto + ' antes' : e.ptoDeltaSeg > 0 ? cuanto + ' después' : 'al inicio';
    return 'PTO ' + formatearHora(e.ptoPulso) + ' · ' + lado;
  }

  function construirFilaEvento(e, conVehiculo) {
    var estilo = ESTILO_NIVEL_PTO[e.nivelPto] || { color: D.borderStrong, fila: 'transparent', filaHover: 'rgba(255,255,255,0.04)' };
    var tr = crear('tr', { background: estilo.fila, transition: 'background 0.12s' });
    tr.addEventListener('mouseenter', function () { tr.style.background = estilo.filaHover; });
    tr.addEventListener('mouseleave', function () { tr.style.background = estilo.fila; });

    var tdFecha = celda({ boxShadow: 'inset 3px 0 0 ' + estilo.color, whiteSpace: 'nowrap', color: D.text, fontVariantNumeric: 'tabular-nums' }, fechaCorta(e.activeFrom));
    tdFecha.title = formatearFechaHora(e.activeFrom) + ' a ' + formatearHora(e.activeTo);
    tr.appendChild(tdFecha);

    if (conVehiculo) {
      var enlace = crear('button', {
        padding: '0', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: T.font,
        fontSize: '0.82rem', fontWeight: '700', color: '#FFFFFF', textAlign: 'left', whiteSpace: 'nowrap'
      }, e.nombreVehiculo);
      enlace.type = 'button';
      enlace.title = 'Clic para ver solo este vehículo';
      enlace.addEventListener('click', function () { filtrarPorVehiculo(e.claveVehiculo); });
      var envVeh = crear('div');
      envVeh.appendChild(enlace);
      envVeh.appendChild(crear('div', { fontSize: '0.72rem', color: D.faint, marginTop: '2px' }, e.ciudad));
      tr.appendChild(celda(null, envVeh));
    }

    tr.appendChild(celda({ textAlign: 'center' }, crearPildoraNivel(e.nivelPto)));
    tr.appendChild(celda({ textAlign: 'right', whiteSpace: 'nowrap', color: D.text, fontVariantNumeric: 'tabular-nums' }, formatearDuracion(e.duracionSeg)));
    tr.appendChild(celda({ textAlign: 'right', whiteSpace: 'nowrap', fontWeight: '700', color: estilo.texto || D.text, fontVariantNumeric: 'tabular-nums' },
      e.rpmPico !== null ? e.rpmPico.toFixed(0) : 'N/D'));
    var tdCruce = celda({ color: D.textSoft, fontSize: '0.78rem' }, textoCruceCorto(e));
    tdCruce.title = formatearDeltaPto(e);
    tr.appendChild(tdCruce);
    var tdTurno = celda({ textAlign: 'center', color: D.textSoft }, e.turno);
    tdTurno.title = NOMBRE_TURNO[e.turno] || '';
    tr.appendChild(tdTurno);
    var partes = codigoYPlacaDeNombre(e.nombreVehiculo);
    var conductor = buscarConductor(e.placa || partes.placa, partes.codigo, e.activeFrom);
    tr.appendChild(celda({ color: conductor ? D.textSoft : D.faint, fontStyle: conductor ? 'normal' : 'italic', fontSize: '0.78rem' },
      textoConductorConGrupo(conductor)));
    return tr;
  }

  function construirTablaEventos(eventos, conVehiculo) {
    var titulos = ['Fecha / Hora'].concat(conVehiculo ? ['Vehículo'] : [], ['PTO', 'Duración', 'RPM pico', 'Cruce con PTO', 'Turno', 'Conductor']);
    var ANCHO = { 'Fecha / Hora': 130, 'Vehículo': 160, 'PTO': 120, 'Duración': 90, 'RPM pico': 90, 'Turno': 64, 'Conductor': 190 };
    var alineacion = { 'PTO': 'center', 'Turno': 'center', 'Duración': 'right', 'RPM pico': 'right' };
    var anchoFijo = 0;
    titulos.forEach(function (t) { anchoFijo += ANCHO[t] || 0; });

    var envoltorio = crear('div', { overflow: 'auto', maxHeight: conVehiculo ? '68vh' : 'none' });
    var tabla = crear('table', {
      width: '100%', minWidth: (anchoFijo + 220) + 'px', tableLayout: 'fixed',
      borderCollapse: 'separate', borderSpacing: '0', fontSize: '0.82rem', textAlign: 'left'
    });
    var colgroup = crear('colgroup');
    titulos.forEach(function (t) {
      var col = crear('col');
      if (ANCHO[t]) col.style.width = ANCHO[t] + 'px';
      colgroup.appendChild(col);
    });
    tabla.appendChild(colgroup);
    var thead = crear('thead'), filaCab = crear('tr');
    titulos.forEach(function (t) {
      filaCab.appendChild(crear('th', {
        position: 'sticky', top: '0', zIndex: '2', background: D.panelAlt, color: D.muted,
        padding: '10px 14px', borderBottom: '1px solid ' + D.borderStrong, fontSize: '0.68rem', fontWeight: '600',
        textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap', textAlign: alineacion[t] || 'left'
      }, t));
    });
    thead.appendChild(filaCab);
    tabla.appendChild(thead);
    var tbody = crear('tbody');
    eventos.forEach(function (e) { tbody.appendChild(construirFilaEvento(e, conVehiculo)); });
    tabla.appendChild(tbody);
    envoltorio.appendChild(tabla);
    return envoltorio;
  }

  // Vehículos ordenados por confirmados, luego total de eventos
  function agruparPorVehiculo(eventos) {
    var porClave = {};
    eventos.forEach(function (e) {
      var g = porClave[e.claveVehiculo] = porClave[e.claveVehiculo] || { clave: e.claveVehiculo, primero: e, items: [], confirmados: 0 };
      g.items.push(e);
      if (e.nivelPto === NIVEL_PTO.CONFIRMADO) g.confirmados++;
    });
    return Object.keys(porClave).map(function (k) { return porClave[k]; })
      .sort(function (a, b) { return (b.confirmados - a.confirmados) || (b.items.length - a.items.length); });
  }

  function crearTarjetaVehiculo(g) {
    var nivel = g.confirmados ? NIVEL_PTO.CONFIRMADO : NIVEL_PTO.PROBABLE;
    var e = g.primero;
    var tarjeta = crear('div', {
      marginBottom: '12px', overflow: 'hidden', background: D.panel, border: '1px solid ' + D.border,
      borderLeft: '4px solid ' + ESTILO_NIVEL_PTO[nivel].color, borderRadius: T.radius.sm
    });
    var cabecera = crear('div', {
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px',
      background: D.panelAlt, padding: '12px 16px', borderBottom: '1px solid ' + D.border
    });
    cabecera.appendChild(crear('span', { fontWeight: '700', color: '#FFFFFF', fontSize: '1rem' }, e.nombreVehiculo));
    cabecera.appendChild(crearPildoraNivel(nivel));
    cabecera.appendChild(crear('span', { color: D.muted, fontSize: '0.8rem' },
      e.ciudad + ' · ' + e.marca + ' · ' + e.tipologia + ' · Motor: ' + e.referenciaMotor));
    var resumen = g.items.length + (g.items.length === 1 ? ' evento' : ' eventos') +
      (g.confirmados ? ' · ' + g.confirmados + (g.confirmados === 1 ? ' confirmado' : ' confirmados') : '');
    cabecera.appendChild(crear('span', { color: D.faint, fontSize: '0.76rem' }, resumen));
    tarjeta.appendChild(cabecera);
    tarjeta.appendChild(construirTablaEventos(g.items, false));
    return tarjeta;
  }

  function crearEstadoVacio(titulo, detalle) {
    var caja = crear('div', { padding: '34px 22px', textAlign: 'center' });
    caja.appendChild(crear('div', { fontSize: '0.95rem', fontWeight: '700', color: D.text }, titulo));
    if (detalle) caja.appendChild(crear('div', { fontSize: '0.82rem', color: D.muted, marginTop: '6px' }, detalle));
    return caja;
  }

  function construirCabeceraResultados(totalEventos, totalVehiculos) {
    var cabecera = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px',
      padding: '12px 16px', background: D.panelAlt, borderBottom: '1px solid ' + D.border
    });
    var titulo = crear('div', { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' });
    titulo.appendChild(crear('span', { fontWeight: '700', color: '#FFFFFF', fontSize: '0.95rem' }, 'Eventos de sobre-revolución'));
    titulo.appendChild(crear('span', { color: D.muted, fontSize: '0.78rem' },
      totalEventos + (totalEventos === 1 ? ' evento' : ' eventos') + ' · ' + totalVehiculos + (totalVehiculos === 1 ? ' vehículo' : ' vehículos') +
      (hayFiltrosActivos() ? ' (con filtros)' : '')));
    cabecera.appendChild(titulo);

    var grupo = crear('div', { display: 'inline-flex', border: '1px solid ' + D.borderStrong, borderRadius: T.radius.sm, overflow: 'hidden' });
    [['vehiculo', 'Por vehículo'], ['cronologico', 'Más recientes primero']].forEach(function (par) {
      var activo = modoVista === par[0];
      var boton = crear('button', {
        padding: '6px 14px', border: 'none', cursor: 'pointer', fontFamily: T.font, fontSize: '0.76rem', fontWeight: '700',
        background: activo ? D.verde : 'transparent', color: activo ? '#06210F' : D.textSoft
      }, par[1]);
      boton.type = 'button';
      boton.setAttribute('aria-pressed', activo ? 'true' : 'false');
      boton.addEventListener('click', function () {
        if (modoVista === par[0]) return;
        modoVista = par[0];
        try { localStorage.setItem(CLAVE_MODO_VISTA, modoVista); } catch (err) { /* sin localStorage: no se recuerda */ }
        actualizarVista();
      });
      grupo.appendChild(boton);
    });
    cabecera.appendChild(grupo);
    return cabecera;
  }

  function renderizarResultados(contenedor, eventosCompletos) {
    limpiarNodo(contenedor);
    construirAvisosDato(contenedor);

    var paraKpis = aplicarFiltros(eventosCompletos, true);
    var eventos = aplicarFiltros(eventosCompletos).sort(function (a, b) { return b.activeFrom - a.activeFrom; });
    construirKpis(contenedor, paraKpis);

    var panel = crear('div', { background: D.panel, border: '1px solid ' + D.border, borderRadius: T.radius.sm, overflow: 'hidden' });
    panel.appendChild(construirCabeceraResultados(eventos.length, contarVehiculos(eventos)));
    var cuerpo = crear('div', { padding: modoVista === 'vehiculo' ? '12px' : '0' });
    if (!eventosCompletos.length) {
      cuerpo.appendChild(crearEstadoVacio('Todo en orden', 'No hay eventos de sobre-revolución con PTO en el periodo seleccionado.'));
    } else if (!eventos.length) {
      cuerpo.appendChild(crearEstadoVacio('Sin resultados con estos filtros', 'Prueba ajustando la búsqueda, el turno, el PTO, el RPM mínimo o la barra "Grupos" de MyGeotab.'));
    } else if (modoVista === 'vehiculo') {
      agruparPorVehiculo(eventos).forEach(function (g) { cuerpo.appendChild(crearTarjetaVehiculo(g)); });
    } else {
      cuerpo.appendChild(construirTablaEventos(eventos, true));
    }
    panel.appendChild(cuerpo);
    contenedor.appendChild(panel);
  }

  function mostrarError(contenedor, mensaje) {
    limpiarNodo(contenedor);
    var panel = crear('div', {
      display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '16px 18px', color: '#FECACA',
      background: 'rgba(255,77,79,0.10)', border: '1px solid rgba(255,77,79,0.45)', borderRadius: T.radius.sm
    });
    panel.appendChild(crearIcono('alerta', '20px', D.rojo));
    var texto = crear('div');
    texto.appendChild(crear('div', { fontWeight: '700', fontSize: '0.85rem', marginBottom: '2px' }, 'No se pudo cargar la información'));
    texto.appendChild(crear('div', { fontSize: '0.82rem' }, mensaje));
    panel.appendChild(texto);
    contenedor.appendChild(panel);
  }

  function mostrarCargando(contenedor) {
    limpiarNodo(contenedor);
    contenedor.appendChild(crear('div', { padding: '40px 22px', textAlign: 'center', fontSize: '0.85rem', color: D.muted, fontWeight: '600' }, 'Cargando eventos…'));
  }

  var contenedorPrincipal = null;
  var contenedorResultados = null;

  var INTERVALO_AUTO_REFRESCO_MS = 10 * 60 * 1000; // 10 minutos
  var idIntervaloAutoRefresco = null;

  // Candado contra solicitudes superpuestas: sin esto, un click de "Actualizar"
  // mientras el refresco automatico (o un click anterior) ya esta en vuelo
  // dispara un SEGUNDO pipeline completo en paralelo -- y cada pipeline hace
  // un multiCall de PTO y otro de RPM con una sub-llamada POR VEHICULO con
  // eventos en el rango (fueron 50+ vehiculos en pruebas). Varias de esas
  // tandas encimadas es lo que estaba saturando la sesion y produciendo
  // errores "ServerStopped" repetidos, visibles como "Cargando eventos..."
  // pegado (bug real reportado 2026-09-15). Mientras haya una carga en vuelo,
  // las demas se ignoran en vez de sumarse.
  var cargaEnCurso = false;

  // true cuando el usuario fijo un rango a mano con "Filtrar fechas" para
  // revisar un evento historico especifico -- mientras este en true, nadie
  // (ni el refresco automatico ni "Actualizar") le toca las fechas, mismo
  // criterio que corrigio el bug real reportado 2026-09-11 (ver abajo). En
  // false (modo por defecto) el rango es "en vivo": rueda hacia adelante
  // hasta el momento actual en cada refresco, en vez de quedar congelado en
  // lo que decia la pantalla cuando se abrio el addin (bug real reportado
  // 2026-09-15: "Actualizar" funcionaba pero la fecha/hora nunca avanzaba).
  var modoHistorico = false;

  // Refresca los datos. Dos modos, ver modoHistorico:
  //  - Modo historico (el usuario uso "Filtrar fechas"): usa el rango que YA
  //    esta en pantalla tal cual, sin tocarlo -- si esto se rompe, 5 min
  //    despues de filtrar un rango especifico la pantalla vuelve sola a
  //    "ahora" y el usuario lo ve como "se me quito el filtro" (bug real
  //    2026-09-11).
  //  - Modo en vivo (por defecto): recalcula el rango a las ultimas
  //    VENTANA_LIVE_HORAS terminando AHORA, actualiza los campos Desde/Hasta
  //    en pantalla para que se vea que avanzaron, y lo guarda -- si esto se
  //    rompe, "Actualizar" sigue funcionando pero la fecha/hora se queda
  //    congelada en lo que decia al abrir el addin (bug real 2026-09-15).
  // La llaman el refresco automatico de 10 min (via refrescoAutomatico, si
  // no hay filtro fino bloqueando), el boton "Actualizar" y el focus() al
  // volver a esta pagina.
  function refrescarDatos() {
    var desde, hasta;
    if (modoHistorico) {
      desde = new Date(elementos.inputDesde.value);
      hasta = new Date(elementos.inputHasta.value);
    } else {
      var rango = rangoLiveActual();
      elementos.inputDesde.value = rango.desde;
      elementos.inputHasta.value = rango.hasta;
      guardarRango(rango.desde, rango.hasta);
      desde = new Date(rango.desde);
      hasta = new Date(rango.hasta);
    }
    if (barraFiltrosRefs) barraFiltrosRefs.actualizarTextoRango();
    cargarYRenderizar(desde, hasta, true);
  }

  // Usada por el temporizador y por el regreso de visibilidad -- a diferencia
  // del boton "Actualizar" (que siempre refresca porque el usuario lo pidio a
  // proposito), esta NO debe pisar un analisis en curso: si hay un filtro fino
  // activo (texto, turno, vehiculo o piso de RPM) se salta el refetch y espera
  // al siguiente tick. El filtro de ciudad no cuenta, ver hayFiltrosQueBloqueanAutoRefresco.
  function refrescoAutomatico() {
    if (hayFiltrosQueBloqueanAutoRefresco()) return;
    refrescarDatos();
  }

  // Referencia nombrada (no una funcion anonima) para poder quitar el mismo
  // listener en blur() -- ver comentario en focus().
  function manejarCambioVisibilidad() {
    if (document.visibilityState === 'visible') refrescoAutomatico();
  }

  function cargarYRenderizar(desde, hasta, conservarFiltroVehiculo) {
    // Si ya hay una carga en vuelo, esta se ignora en vez de apilarse encima
    // -- ver comentario junto a la declaracion de cargaEnCurso. El boton
    // Actualizar/Filtrar fechas tambien queda deshabilitado mientras tanto,
    // asi que un click repetido por impaciencia no vuelve a disparar esto.
    if (cargaEnCurso) return;
    cargaEnCurso = true;
    barraFiltrosRefs.marcarCargando(true);

    // Solo la primera vez: en los refrescos se queda lo que había mientras llega lo nuevo (como Alertas)
    if (!eventosCache.length) mostrarCargando(contenedorResultados);
    // El refresco automatico cada 10 min y el boton "Actualizar" solo traen datos
    // nuevos del MISMO vehiculo que ya se estaba mirando -- no tiene sentido
    // quitarle el filtro al usuario en medio de su analisis. Cuando el usuario
    // cambia el RANGO DE FECHAS a mano (boton "Filtrar fechas") si se resetea,
    // porque ahi el contexto realmente cambio.
    if (!conservarFiltroVehiculo) {
      filtroEstado.vehiculo = null;
      if (barraFiltrosRefs) barraFiltrosRefs.ocultarChipVehiculo();
    }
    var diag = { sinSenalPto: {}, descartadosRegen: 0 };
    var eventosListos = null;
    obtenerReglas()
      .then(function (reglas) { return obtenerEventosCandidatos(reglas, desde, hasta); })
      .then(function (c) { return confirmarPtoCercano(c, diag); })
      .then(function (c) { return descartarRegeneracion(c, diag); })
      .then(agregarPicoRpm)
      .then(resolverVehiculos)
      .then(function (eventos) {
        eventosListos = eventos;
        return nombresDeVehiculos(Object.keys(diag.sinSenalPto));
      })
      .then(function (nombres) {
        var eventos = eventosListos;
        diagnosticoCache = {
          descartadosRegen: diag.descartadosRegen,
          sinSenal: Object.keys(diag.sinSenalPto).map(function (id) {
            var s = diag.sinSenalPto[id];
            return { nombre: nombres[id] || id, ultimaLectura: s.ultimaLectura, eventos: s.eventos };
          }).sort(function (a, b) { return b.eventos - a.eventos; })
        };
        eventosCache = eventos;
        var ciudadesDisponibles = Array.from(new Set(eventos.filter(function (e) { return enFiltroGrupos(e.ancestros); })
          .map(function (e) { return e.ciudad; }))).sort();
        barraFiltrosRefs.actualizarOpcionesCiudad(ciudadesDisponibles);
        renderizarResultados(contenedorResultados, eventosCache);
        elementos.textoActualizado.textContent = 'Actualizado ' + horaCorta(new Date()) +
          (modoHistorico ? ' · rango fijo' : ' · cada ' + (INTERVALO_AUTO_REFRESCO_MS / 60000) + ' min');
      })
      .catch(function (err) {
        console.error('Sobre-Revolución PTO:', err);
        mostrarError(contenedorResultados, (err && err.message) ? err.message : 'Error al consultar Geotab.');
      })
      .then(function () {
        cargaEnCurso = false;
        barraFiltrosRefs.marcarCargando(false);
      });
  }

  function actualizarVista() {
    renderizarResultados(contenedorResultados, eventosCache);
  }

  return {
    initialize: function (freshApi, freshState, initializedCallback) {
      api = freshApi;
      state = freshState;

      contenedorPrincipal = document.getElementById('sobreRevolucionPTORoot');
      // colorScheme: calendario, desplegables y barras de desplazamiento nativos también en oscuro
      aplicarEstilo(contenedorPrincipal, {
        fontFamily: T.font, background: D.bg, color: D.text, colorScheme: 'dark', minHeight: '100vh',
        padding: '20px 22px', boxSizing: 'border-box'
      });
      document.body.style.background = D.bg;
      document.body.style.margin = '0';

      cargarTripulacionesGuardadas();
      construirEncabezado(contenedorPrincipal);
      barraFiltrosRefs = construirBarraControl(contenedorPrincipal, actualizarVista);
      elementos.inputDesde = barraFiltrosRefs.inputDesde;
      elementos.inputHasta = barraFiltrosRefs.inputHasta;

      contenedorResultados = crear('div');
      contenedorPrincipal.appendChild(contenedorResultados);

      initializedCallback();
    },

    focus: function (freshApi, freshState) {
      api = freshApi;
      state = freshState;

      // Arranca el refresco automatico cada 10 min mientras la pagina esta
      // activa -- pero solo si el usuario no esta con un filtro fino puesto
      // (ver refrescoAutomatico/hayFiltrosQueBloqueanAutoRefresco), para no
      // pisarle el analisis en curso. Se limpia primero por si focus() se
      // llama varias veces sin un blur() de por medio (evita duplicar el
      // intervalo).
      if (idIntervaloAutoRefresco) clearInterval(idIntervaloAutoRefresco);
      idIntervaloAutoRefresco = setInterval(refrescoAutomatico, INTERVALO_AUTO_REFRESCO_MS);

      // CAMBIO (bug real 2026-09-14): los navegadores retrasan/pausan los
      // setInterval de pestañas en segundo plano (ahorro de batería/memoria)
      // -- si el usuario deja esta pestaña abierta pero minimizada o detrás
      // de otra, el temporizador de 10 min puede no dispararse a tiempo, y
      // pasar mucho más de eso sin datos frescos aunque el código esté bien.
      // Este listener refuerza eso: en cuanto la pestaña vuelve a ser
      // visible, refresca al instante (si no hay filtro fino bloqueando),
      // sin esperar al próximo tick del temporizador que pudo haber quedado
      // pausado.
      document.addEventListener('visibilitychange', manejarCambioVisibilidad);

      refrescarDatos();
    },

    blur: function () {
      // Se detiene el refresco automatico cuando el usuario sale de esta
      // pagina dentro de Geotab, para no seguir consultando la API en segundo
      // plano sin que nadie este viendo los datos.
      if (idIntervaloAutoRefresco) {
        clearInterval(idIntervaloAutoRefresco);
        idIntervaloAutoRefresco = null;
      }
      document.removeEventListener('visibilitychange', manejarCambioVisibilidad);
    }
  };
};
