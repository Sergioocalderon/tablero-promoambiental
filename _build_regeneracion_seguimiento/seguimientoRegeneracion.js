/* ARCHIVO GENERADO por herramientas/construir_addins_regeneracion.py -- NO EDITAR A MANO.
   Editar _build_regeneracion_comun/*.js o _build_regeneracion_seguimiento/seguimientoRegeneracion.parte.js y volver a ejecutar el script. */

geotab.addin.seguimientoRegeneracion = function () {
  'use strict';
  // ============================================================================
  // LÓGICA PURA de regeneración DPF (sin DOM ni API de Geotab) -- parte 1/2.
  //
  // Puerto a JS de scripts ya validados con datos reales (herramientas/):
  //   - detectar_regeneracion_dpf.py -> limpiarLecturasHollin / detectarEpisodiosHollin
  //   - reporte_regeneracion_ciudades.py -> umbral de hollín "próximo" por marca
  //   - vigilancia_cumplimiento_regeneracion.py -> reconstruirLampara (logica_2_lampara.js)
  //
  // Los archivos de _build_regeneracion_comun/ se concatenan tal cual en los
  // 3 add-ins de regeneración (herramientas/construir_addins_regeneracion.py) y
  // herramientas/probar_regeneracion_js.py los compara contra la salida de los
  // scripts Python con datos reales. Un ajuste de criterio debe hacerse AQUÍ y
  // en el script Python equivalente, no en uno solo.
  // ============================================================================

  // --- Identificadores de diagnóstico (mismos de herramientas/) ---------------
  var ID_DIAG_HOLLIN = 'aYtF4cSGobUSRCKo8yfjyIg';
  var ID_DIAG_LAMPARA = 'DiagnosticDieselParticulateFilterLampId';
  var ID_DIAG_INTERRUPTOR = 'aXfHYX0HFtUaOOr_scNuSsg';
  var ID_DIAG_IGNICION = 'DiagnosticIgnitionId';
  // "Estado de regeneración activa" del filtro de partículas: encendido = el motor está regenerando. Lo usa el
  // tablero de Seguimiento (el aviso por Telegram usa el mismo diagnóstico: dd.ID_DIAGNOSTICO_REGEN_ACTIVA).
  var ID_DIAG_REGEN_ACTIVA = 'a2MenjAEB90iHUfy6X1oc2A';
  // Alcance (2026-11-27, pedido del usuario): TODOS los vehículos activos del grupo raíz, sin depender de los grupos
  // de una regla (antes: regla 'Regeneración Manual Inactiva y Lámpara DPF Encendida - C', 83 vehículos): un grupo
  // nuevo que nadie agregó a la regla dejaba vehículos sin vigilar. Los que no reportan hollín ni lámpara (sin DPF o
  // sin señal) quedan en el aviso "sin señal". La base de Geotab se comparte con otras cuentas: por eso el grupo raíz.
  var NOMBRE_GRUPO_RAIZ = '*Promoambiental';

  // --- Detector de regeneraciones por caída de hollín -------------------------
  // Valores validados el 2026-10-03 contra 40 regeneraciones de referencia.
  var UMBRAL_TECHO_PCT = 199;       // el sensor se queda pegado en el techo: no es lectura real
  var SALTO_RUIDO_PP = 40;          // subida brusca >= esto en <= SALTO_RUIDO_SEG es ruido
  var SALTO_RUIDO_SEG = 300;
  var VENTANA_SOSTENIDA_MIN = 15;   // la caída debe sostenerse este tiempo
  var VENTANA_BUSQUEDA_MIN = 40;    // 30 min de muestreo + margen (bug real 2026-09-25)
  var CAIDA_MINIMA_PCT = 10;
  var DEBOUNCE_MIN = 15;

  // --- Hollín actual / "próximo a regenerar" -----------------------------------
  var HOLLIN_PROXIMO_DEFECTO = 80;
  var UMBRAL_HOLLIN_POR_MARCA = [['foton', 95], ['kenworth', 100]];
  var HOLLIN_MAX_VALIDO = 150;      // una lectura >= 150 AISLADA (la anterior no era alta) se descarta como ruido
  var HORAS_HOLLIN_RECIENTE = 48;

  var MS_MIN = 60 * 1000;
  var MS_HORA = 60 * MS_MIN;
  var MS_DIA = 24 * MS_HORA;

  function umbralHollinMarca(marca) {
    var m = (marca || '').toLowerCase();
    for (var i = 0; i < UMBRAL_HOLLIN_POR_MARCA.length; i++) {
      if (m.indexOf(UMBRAL_HOLLIN_POR_MARCA[i][0]) === 0) return UMBRAL_HOLLIN_POR_MARCA[i][1];
    }
    return HOLLIN_PROXIMO_DEFECTO;
  }

  // filas de StatusData de Geotab -> [[ms, valor], ...] ordenado por tiempo
  function aMuestras(filas) {
    var salida = [];
    (filas || []).forEach(function (x) {
      if (!x || x.data === null || x.data === undefined) return;
      var valor = Number(x.data);
      var t = Date.parse(x.dateTime);
      if (isNaN(valor) || isNaN(t)) return;
      salida.push([t, valor]);
    });
    salida.sort(function (a, b) { return a[0] - b[0]; });
    return salida;
  }

  // --- Hollín: limpieza y detección de episodios -----------------------------
  function limpiarLecturasHollin(lecturas) {
    var limpias = [];
    for (var i = 0; i < lecturas.length; i++) {
      var t = lecturas[i][0], v = lecturas[i][1];
      if (v >= UMBRAL_TECHO_PCT) continue;
      if (limpias.length) {
        var ant = limpias[limpias.length - 1];
        if (v - ant[1] >= SALTO_RUIDO_PP && (t - ant[0]) / 1000 <= SALTO_RUIDO_SEG) continue;
      }
      limpias.push([t, v]);
    }
    return limpias;
  }

  // lecturas: [[ms, %]] SIN limpiar. Devuelve [{inicio, fin, valorInicio, valorFin, caida, duracionMin}]
  function detectarEpisodiosHollin(lecturas) {
    var limpias = limpiarLecturasHollin(lecturas);
    var n = limpias.length;
    if (n < 2) return [];

    var candidatos = [];
    for (var i = 0; i < n; i++) {
      var tI = limpias[i][0], vI = limpias[i][1];
      var limite = tI + VENTANA_BUSQUEDA_MIN * MS_MIN;
      var vMin = vI, tMin = tI;
      var j = i + 1;
      while (j < n && limpias[j][0] <= limite) {
        if (limpias[j][1] < vMin) { vMin = limpias[j][1]; tMin = limpias[j][0]; }
        j++;
      }
      var caida = vI - vMin;
      if (caida >= CAIDA_MINIMA_PCT) {
        candidatos.push({ inicio: tI, fin: tMin, valorInicio: vI, valorFin: vMin, caida: caida });
      }
    }
    if (!candidatos.length) return [];

    // Fusionar candidatos a menos de DEBOUNCE_MIN entre sí.
    var episodios = [JSON.parse(JSON.stringify(candidatos[0]))];
    for (var k = 1; k < candidatos.length; k++) {
      var c = candidatos[k];
      var anterior = episodios[episodios.length - 1];
      if ((c.inicio - anterior.inicio) / 1000 <= DEBOUNCE_MIN * 60) {
        if (c.valorFin < anterior.valorFin) {
          anterior.fin = c.fin;
          anterior.valorFin = c.valorFin;
          anterior.caida = anterior.valorInicio - anterior.valorFin;
        }
      } else {
        episodios.push(JSON.parse(JSON.stringify(c)));
      }
    }

    // Solo cuentan las caídas que se sostienen (el hollín no rebota más de la mitad de lo que bajó).
    var sostenidos = episodios.filter(function (e) {
      return limpias.every(function (l) {
        if (!(l[0] > e.fin && l[0] <= e.fin + VENTANA_SOSTENIDA_MIN * MS_MIN)) return true;
        return l[1] <= e.valorFin + e.caida / 2;
      });
    });
    sostenidos.forEach(function (e) { e.duracionMin = Math.round((e.fin - e.inicio) / MS_MIN * 10) / 10; });
    return sostenidos;
  }

  // Última lectura de hollín válida y reciente: {valor, t} o null.
  // Una lectura >= HOLLIN_MAX_VALIDO solo se descarta si está aislada (la anterior no era alta):
  // si se repite en lecturas seguidas es real (caso 1148-NWW623: 26 % -> 174 % y se sostuvo 30 min).
  function ultimoHollinValido(lecturas, ahoraMs) {
    var mejor = null, anterior = null;
    for (var i = 0; i < lecturas.length; i++) {
      var t = lecturas[i][0], v = lecturas[i][1];
      if (t > ahoraMs) continue;
      var aislada = v >= HOLLIN_MAX_VALIDO && !(anterior !== null && anterior >= HOLLIN_MAX_VALIDO);
      anterior = v;
      if (aislada) continue;
      if (!mejor || t > mejor.t) mejor = { valor: v, t: t };
    }
    if (mejor && (ahoraMs - mejor.t) > HORAS_HOLLIN_RECIENTE * MS_HORA) return null;
    return mejor;
  }

  // Hollín pegado en el techo del sensor: las últimas lecturas (>= 2 seguidas) son >= UMBRAL_TECHO_PCT. {valor, t, desde} o null.
  // Una lectura de techo aislada es ruido (limpiarLecturasHollin la descarta); si se repite durante horas es un filtro
  // saturado o un sensor pegado y no debe pasar inadvertida (caso 3804-GVU088, 03/11/2026: 200 % por más de 3 h y el
  // tablero lo mostraba "en curso" con el último hollín válido de hacía 3 h).
  function hollinPegadoEnTecho(lecturas, ahoraMs) {
    var validas = lecturas.filter(function (p) { return p[0] <= ahoraMs; });
    var n = validas.length, i = n - 1;
    while (i >= 0 && validas[i][1] >= UMBRAL_TECHO_PCT) i--;
    if (n - 1 - i < 2) return null;
    return { valor: validas[n - 1][1], t: validas[n - 1][0], desde: validas[i + 1][0] };
  }

  // Lecturas para dibujar la gráfica: como limpiarLecturasHollin, más las de techo que se repiten (>= 2 seguidas).
  // v1.67 (caso 1156-NWX542, 23/12): una subida brusca solo es ruido si la lectura siguiente no la repite. El motor
  // recalcula el hollín tras regenerar (11 -> 35 -> 85 -> 85 -> 78 % en 4 min) y la gráfica se quedaba en 35 % con la
  // tarjeta en 85 %. Si es la última lectura se muestra: aún no hay con qué llamarla ruido y la tarjeta ya la usa.
  // Solo afecta el dibujo; la detección de regeneraciones sigue con limpiarLecturasHollin (igual que el Python).
  function lecturasParaGrafica(lecturas) {
    var salida = [], ant = null;
    for (var i = 0; i < lecturas.length; i++) {
      var t = lecturas[i][0], v = lecturas[i][1], sig = lecturas[i + 1];
      if (v >= UMBRAL_TECHO_PCT) {
        if (i > 0 && lecturas[i - 1][1] >= UMBRAL_TECHO_PCT) salida.push(lecturas[i]);
        continue;
      }
      var salto = ant && v - ant[1] >= SALTO_RUIDO_PP && (t - ant[0]) / 1000 <= SALTO_RUIDO_SEG;
      if (salto && sig && !(sig[1] < UMBRAL_TECHO_PCT && Math.abs(sig[1] - v) < SALTO_RUIDO_PP)) continue;
      ant = lecturas[i];
      salida.push(ant);
    }
    return salida;
  }

  function mediana(valores) {
    if (!valores.length) return null;
    var o = valores.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(o.length / 2);
    return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
  }

  // ============================================================================
  // LÓGICA PURA de regeneración DPF -- parte 2/2: lámpara / interruptor manual.
  //
  // Puerto de procesar_vehiculo (vigilancia_cumplimiento_regeneracion.py) para
  // UNA pasada sobre toda la ventana, sin estado persistido -- igual que su
  // ciclo_backfill. Reglas que vienen de bugs reales de esa vigilancia
  // (2026-10-03), todas conservadas aquí:
  //   - un 0 de lámpara solo cierra el episodio si NO vuelve a 1 en
  //     MARGEN_REENCENDIDO_MIN (la lámpara parpadea sin que haya regenerado),
  //   - un 0 con el motor apagado, o a <= MARGEN_APAGADO_MOTOR_MIN de apagarlo,
  //     se ignora (al apagar el motor la lámpara reporta 0),
  //   - un 0 con el interruptor manual activo se ignora (manual en curso),
  //   - episodios < DURACION_MINIMA_EPISODIO_MIN sin interruptor no cuentan,
  //   - el tiempo se mide en horas de MOTOR ENCENDIDO, no de calendario.
  // ============================================================================

  // --- Vigilancia de la lámpara ------------------------------------------------
  var UMBRAL_HORAS_ALERTA_CONDUCTOR = 2;   // horas de MOTOR ENCENDIDO (no de calendario)
  var UMBRAL_HORAS_ESCALADO_CONDUCTOR = 4;
  var UMBRAL_HORAS_ALERTA_TALLER = 24;     // horas desde que se activó el interruptor
  var MARGEN_REENCENDIDO_MIN = 20;
  var MARGEN_APAGADO_MOTOR_MIN = 2;
  var DURACION_MINIMA_EPISODIO_MIN = 5;
  var VENTANA_LOOKBACK_MIN = 90;

  // muestras*: [[ms, valor]] ordenadas. Devuelve:
  //   episodios: solicitudes ya CERRADAS [{inicio, fin, horas, manual, interruptorDesde, minMotorHastaAccion, minMotor}]
  //   abierto:   episodio en curso o null {desde, cierrePendiente, interruptorDesde, horasTotal, horasMotor, horasDesdeInterruptor}
  //   motorEncendido, interruptorActivo: último estado conocido
  function reconstruirLampara(muestrasLampara, muestrasInterruptor, muestrasIgnicion, ahoraMs) {
    var orden = { ignicion: 0, lampara: 1, interruptor: 2 };
    var eventos = [];
    muestrasLampara.forEach(function (m) { eventos.push([m[0], 'lampara', m[1]]); });
    muestrasInterruptor.forEach(function (m) { eventos.push([m[0], 'interruptor', m[1]]); });
    muestrasIgnicion.forEach(function (m) { eventos.push([m[0], 'ignicion', m[1]]); });
    // Mismo timestamp: la ignición va primero, para que un 0 de lámpara simultáneo al apagado ya vea el motor apagado.
    eventos.sort(function (a, b) { return a[0] - b[0] || orden[a[1]] - orden[b[1]]; });

    var margen = MARGEN_REENCENDIDO_MIN * MS_MIN;
    var margenApagado = MARGEN_APAGADO_MOTOR_MIN * MS_MIN;
    var episodios = [];

    var lampOn = null, lampOff = null, interruptorDesde = null;
    var segMotor = 0, segMotorHastaAccion = null, cursor = null;
    var motorEncendido = null, interruptorActivo = false;

    function acumularMotor(hastaT) {
      if (motorEncendido === true && lampOn !== null && lampOff === null && cursor !== null) {
        var inicio = Math.max(cursor, lampOn);
        if (hastaT > inicio) segMotor += (hastaT - inicio) / 1000;
      }
      if (cursor === null || hastaT > cursor) cursor = hastaT;
    }

    function cerrarEpisodio(fin) {
      acumularMotor(fin);
      var parpadeo = interruptorDesde === null && (fin - lampOn) < DURACION_MINIMA_EPISODIO_MIN * MS_MIN;
      if (!parpadeo) {
        episodios.push({
          inicio: lampOn, fin: fin, abierta: false,
          horas: Math.round((fin - lampOn) / MS_HORA * 10) / 10,
          manual: interruptorDesde !== null, interruptorDesde: interruptorDesde,
          minMotorHastaAccion: Math.round((segMotorHastaAccion !== null ? segMotorHastaAccion : segMotor) / 60),
          minMotor: Math.round(segMotor / 60)
        });
      }
      lampOn = null; interruptorDesde = null; lampOff = null;
      segMotor = 0; segMotorHastaAccion = null;
    }

    eventos.forEach(function (ev) {
      var t = ev[0], senal = ev[1], val = ev[2];
      acumularMotor(t);
      if (senal === 'ignicion') {
        motorEncendido = val > 0;
        // Un 0 de lámpara un instante ANTES del apagado también es efecto del apagado.
        if (!motorEncendido && lampOff !== null && t - lampOff <= margenApagado) lampOff = null;
        return;
      }
      if (senal === 'lampara') {
        var encendida = val > 0;
        if (!encendida && motorEncendido === false) return;   // 0 con el motor apagado: no dice nada
        if (!encendida && interruptorActivo) return;          // 0 con el interruptor activo: manual en curso, no terminada
        if (encendida) {
          if (lampOff !== null) {
            if (t - lampOff <= margen) { lampOff = null; return; }   // parpadeo: mismo episodio
            cerrarEpisodio(lampOff);                                   // estuvo apagada de verdad; este 1 abre otro
          }
          if (lampOn === null) {
            lampOn = t; segMotor = 0; segMotorHastaAccion = null; interruptorDesde = null;
          }
        } else if (lampOn !== null) {
          if (lampOff === null) lampOff = t;
          else if (t - lampOff > margen) cerrarEpisodio(lampOff);
        }
      } else if (senal === 'interruptor') {
        interruptorActivo = val > 0;
        if (interruptorActivo) lampOff = null;   // un 0 previo de lámpara era el inicio de la manual
        if (val > 0 && lampOn !== null && interruptorDesde === null) {
          interruptorDesde = t;
          segMotorHastaAccion = segMotor;
        }
      }
    });

    // Sin lecturas nuevas que lo confirmen: se cierra cuando ya pasó el margen y la ventana de solape.
    if (lampOff !== null && ahoraMs - lampOff > Math.max(margen, VENTANA_LOOKBACK_MIN * MS_MIN)) {
      cerrarEpisodio(lampOff);
    }

    var abierto = null;
    if (lampOn !== null) {
      var segProvisional = segMotor;
      if (lampOff === null && motorEncendido === true && cursor !== null && ahoraMs > cursor) {
        segProvisional += (ahoraMs - Math.max(cursor, lampOn)) / 1000;
      }
      abierto = {
        desde: lampOn, cierrePendiente: lampOff !== null, interruptorDesde: interruptorDesde,
        horasTotal: (ahoraMs - lampOn) / MS_HORA, horasMotor: segProvisional / 3600,
        horasDesdeInterruptor: interruptorDesde !== null ? (ahoraMs - interruptorDesde) / MS_HORA : null
      };
    }
    return { episodios: episodios, abierto: abierto, motorEncendido: motorEncendido, interruptorActivo: interruptorActivo };
  }

  // Estado de atención de un episodio abierto, con el mismo criterio de los avisos de Telegram.
  // nivel: 0 informativo, 1 en observación, 2 avisar al conductor, 3 urgente
  function clasificarEstadoLampara(ab) {
    if (ab.interruptorDesde !== null) {
      if (ab.horasDesdeInterruptor >= UMBRAL_HORAS_ALERTA_TALLER) {
        return { codigo: 'TALLER', nivel: 3, etiqueta: 'Taller', texto: 'Activó el interruptor y la lámpara sigue encendida: posible falla, programar revisión en taller' };
      }
      return { codigo: 'EN_CURSO', nivel: 1, etiqueta: 'Manual en curso', texto: 'Regeneración manual activada, esperando que la lámpara se apague' };
    }
    if (ab.horasTotal >= 24 && ab.horasMotor < 1) {
      return { codigo: 'PARQUEADO', nivel: 0, etiqueta: 'Sin motor', texto: 'Casi sin motor encendido: posible vehículo parqueado o fuera de servicio' };
    }
    if (ab.horasMotor >= UMBRAL_HORAS_ESCALADO_CONDUCTOR) {
      return { codigo: 'ESCALADO', nivel: 3, etiqueta: 'Escalar', texto: 'El conductor aún no regenera: contactar al supervisor del turno' };
    }
    if (ab.horasMotor >= UMBRAL_HORAS_ALERTA_CONDUCTOR) {
      return { codigo: 'AVISAR', nivel: 2, etiqueta: 'Avisar', texto: 'Avisar al conductor: hacer la regeneración manual ahora' };
    }
    if (ab.cierrePendiente) {
      return { codigo: 'CERRANDO', nivel: 0, etiqueta: 'Cerrando', texto: 'Lámpara apagada hace poco: confirmando que la regeneración terminó' };
    }
    return { codigo: 'OBSERVACION', nivel: 1, etiqueta: 'Reciente', texto: 'Lámpara encendida hace poco, aún dentro del margen del conductor' };
  }

  // Resumen completo de un vehículo a partir de sus señales crudas.
  //   info = {id, nombre, ciudad, marca}
  //   sen  = { hollin, lampara, interruptor, ignicion } (cada uno [[ms, valor]], ordenado)
  //   desdeMs/hastaMs: rango de análisis; ahoraMs: instante de referencia del "estado actual"
  function analizarVehiculo(info, sen, desdeMs, hastaMs, ahoraMs) {
    var regeneraciones = detectarEpisodiosHollin(sen.hollin).filter(function (e) {
      return e.inicio >= desdeMs && e.inicio <= hastaMs;
    });
    var lamp = reconstruirLampara(sen.lampara, sen.interruptor, sen.ignicion, ahoraMs);
    var solicitudes = lamp.episodios.filter(function (e) { return e.inicio >= desdeMs && e.inicio <= hastaMs; });
    var estado = null;
    if (lamp.abierto) {
      estado = clasificarEstadoLampara(lamp.abierto);
      if (lamp.abierto.desde >= desdeMs && lamp.abierto.desde <= hastaMs) {
        solicitudes = solicitudes.concat([{
          inicio: lamp.abierto.desde, fin: null, abierta: true, horas: Math.round(lamp.abierto.horasTotal * 10) / 10,
          manual: lamp.abierto.interruptorDesde !== null, interruptorDesde: lamp.abierto.interruptorDesde,
          minMotorHastaAccion: Math.round(lamp.abierto.horasMotor * 60), minMotor: Math.round(lamp.abierto.horasMotor * 60)
        }]);
      }
    }
    var hollinActual = ultimoHollinValido(sen.hollin, ahoraMs);
    var umbral = umbralHollinMarca(info.marca);
    return {
      id: info.id, nombre: info.nombre, ciudad: info.ciudad, marca: info.marca,
      tieneHollin: sen.hollin.length > 0, tieneLampara: sen.lampara.length > 0,
      hollinActual: hollinActual, umbralHollin: umbral,
      proximo: !lamp.abierto && hollinActual !== null && hollinActual.valor >= umbral,
      regeneraciones: regeneraciones, solicitudes: solicitudes,
      abierto: lamp.abierto, estado: estado,
      interruptorActivo: lamp.interruptorActivo, motorEncendido: lamp.motorEncendido
    };
  }

  // ============================================================================
  // CAPA DE DATOS compartida: API de Geotab, alcance de vehículos con DPF,
  // ciudad/marca y carga de señales (hollín, lámpara, interruptor, ignición).
  // ============================================================================

  var api = null;
  var state = null;

  // Volumen medido el 2026-10-27 (83 vehículos en alcance, hoy toda la flota activa ~86; 30 días, TODA la
  // flota): hollín ~4.000 filas/día, ignición ~860, lámpara ~250, interruptor
  // ~260. Tramos de 5 días dejan el hollín en ~20.000 filas (3 MB), muy bajo el
  // tope de página de 50.000; si algún tramo lo alcanzara igual, se parte a la
  // mitad (traerTramo) en vez de truncar en silencio.
  var TRAMO_DIAS = 5;
  var LIMITE_PAGINA_STATUSDATA = 50000;
  var TIMEOUT_LLAMADA_MS = 90000;

  var NOMBRE_CIUDAD = {
    'PROMO AMBIENTAL DISTRITO BOGOTA': 'Bogotá (Distrito)', 'PACARIBE': 'Cartagena (Pacaribe)', 'PROMO CALI': 'Cali',
    'PROMO VALLE': 'Valle', 'SER AMBIENTAL': 'Ser Ambiental', 'ESTACIÓN DE TRANSFERENCIA ZIPA': 'Zipaquirá (Estación de transferencia)'
  };
  var MARCAS = ['international', 'kenworth', 'foton', 'chevrolet', 'mercedes', 'volks', 'freightliner', 'hino'];
  var GRUPOS_RAIZ_NO_CIUDAD = ['tipologia'];

  // --- Envoltorios sobre la API de Geotab (callback -> Promise, con tope de espera) ---
  // Una llamada que Geotab nunca contesta (sesión vencida, red) dejaría la
  // pantalla en "Cargando…" para siempre sin ir al catch; el timeout la rechaza.
  function conTimeout(promesaFn, descripcion) {
    return new Promise(function (resolve, reject) {
      var yaResuelto = false;
      var idTimeout = setTimeout(function () {
        if (yaResuelto) return;
        yaResuelto = true;
        reject(new Error('Se agotó el tiempo de espera consultando Geotab (' + descripcion + '). Puede ser la sesión o la red: vuelve a intentarlo.'));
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

  function tituloCase(texto) {
    return (texto || '').toLowerCase().replace(/(^|[^a-záéíóúñü])([a-záéíóúñü])/g, function (_, pre, letra) { return pre + letra.toUpperCase(); });
  }

  // --- Alcance: todos los vehículos activos dentro del grupo raíz (NOMBRE_GRUPO_RAIZ) ---
  var alcanceCache = null;

  function obtenerAlcance() {
    if (alcanceCache) return Promise.resolve(alcanceCache);
    return Promise.all([
      apiCall('Get', { typeName: 'Device' }),
      apiCall('Get', { typeName: 'Group' })
    ]).then(function (r) {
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
        var ciudad = null, marca = null, ancestros = {};   // ancestros: para el filtro "Grupos" de MyGeotab (enFiltroGrupos en ui.js)
        (dev.groups || []).forEach(function (g) {
          var gid = idDe(g);
          for (var d = 0; gid && d < 30; d++) {
            ancestros[gid] = true;
            var nombre = ((porId[gid] && porId[gid].name) || '').trim();
            var minus = nombre.toLowerCase();
            if (!ciudad && raizHijos[gid] && GRUPOS_RAIZ_NO_CIUDAD.indexOf(minus) === -1) ciudad = nombre;
            if (!marca && MARCAS.some(function (m) { return minus.indexOf(m) === 0; })) marca = tituloCase(nombre);
            gid = padre[gid];
          }
        });
        vehiculos.push({
          id: dev.id, nombre: dev.name || dev.id,
          ciudad: NOMBRE_CIUDAD[ciudad] || ciudad || 'Sin ciudad', marca: marca || 'Sin marca', ancestros: ancestros
        });
      });
      vehiculos.sort(function (a, b) { return a.nombre < b.nombre ? -1 : a.nombre > b.nombre ? 1 : 0; });
      alcanceCache = { vehiculos: vehiculos, porId: vehiculos.reduce(function (m, v) { m[v.id] = v; return m; }, {}) };
      return alcanceCache;
    });
  }

  // --- Señales ------------------------------------------------------------------
  function consultaStatus(idDiag, desdeMs, hastaMs) {
    return apiCall('Get', {
      typeName: 'StatusData',
      search: { diagnosticSearch: { id: idDiag }, fromDate: new Date(desdeMs).toISOString(), toDate: new Date(hastaMs).toISOString() }
    });
  }

  // Trae un tramo de TODA la flota; si llega al tope de página lo parte en dos.
  function traerTramo(idDiag, desdeMs, hastaMs) {
    return consultaStatus(idDiag, desdeMs, hastaMs).then(function (filas) {
      filas = filas || [];
      if (filas.length < LIMITE_PAGINA_STATUSDATA) return filas;
      if (hastaMs - desdeMs <= MS_HORA) {
        throw new Error('Un tramo de menos de 1 hora superó el tope de ' + LIMITE_PAGINA_STATUSDATA + ' filas; no se puede traer completo.');
      }
      var mitad = desdeMs + Math.floor((hastaMs - desdeMs) / 2);
      return traerTramo(idDiag, desdeMs, mitad).then(function (a) {
        return traerTramo(idDiag, mitad, hastaMs).then(function (b) { return a.concat(b); });
      });
    });
  }

  // Un diagnóstico en tramos secuenciales -> {idVehiculo: [[ms, valor], ...]} (solo ids de `ids`)
  function traerDiagnostico(idDiag, desdeMs, hastaMs, ids, alAvanzar) {
    var tramos = [], cursor = desdeMs;
    while (cursor < hastaMs) {
      var fin = Math.min(cursor + TRAMO_DIAS * MS_DIA, hastaMs);
      tramos.push([cursor, fin]);
      cursor = fin;
    }
    var porVeh = {};
    return tramos.reduce(function (p, tramo, i) {
      return p.then(function () {
        return traerTramo(idDiag, tramo[0], tramo[1]).then(function (filas) {
          filas.forEach(function (x) {
            var v = idDe(x.device);
            if (!ids[v] || x.data === null || x.data === undefined) return;
            var t = Date.parse(x.dateTime), val = Number(x.data);
            if (isNaN(t) || isNaN(val)) return;
            (porVeh[v] = porVeh[v] || []).push([t, val]);
          });
          if (alAvanzar) alAvanzar(i + 1, tramos.length);
        });
      });
    }, Promise.resolve()).then(function () {
      Object.keys(porVeh).forEach(function (v) { porVeh[v].sort(function (a, b) { return a[0] - b[0]; }); });
      return porVeh;
    });
  }

  // rangos = { hollin: [desdeMs, hastaMs], lampara: [...], interruptor: [...], ignicion: [...], regen: [...] }
  // `regen` (regeneración activa) es opcional: solo se pide si viene en `rangos`.
  // Devuelve { idVehiculo: {hollin, lampara, interruptor, ignicion[, regen]} } para TODOS los del alcance.
  // Las señales se piden en paralelo (cada una en tramos secuenciales).
  function cargarSenales(vehiculos, rangos, alProgreso) {
    var ids = vehiculos.reduce(function (m, v) { m[v.id] = true; return m; }, {});
    var etiquetas = { hollin: 'hollín', lampara: 'lámpara', interruptor: 'interruptor manual', ignicion: 'ignición', regen: 'regeneración activa' };
    var avance = {};
    function reportar() {
      if (!alProgreso) return;
      var hechos = 0, total = 0;
      Object.keys(avance).forEach(function (k) { hechos += avance[k][0]; total += avance[k][1]; });
      alProgreso(hechos, total);
    }
    var claves = Object.keys(etiquetas).filter(function (k) { return rangos[k]; });
    return Promise.all(claves.map(function (k) {
      return traerDiagnostico(
        { hollin: ID_DIAG_HOLLIN, lampara: ID_DIAG_LAMPARA, interruptor: ID_DIAG_INTERRUPTOR, ignicion: ID_DIAG_IGNICION, regen: ID_DIAG_REGEN_ACTIVA }[k],
        rangos[k][0], rangos[k][1], ids,
        function (hecho, total) { avance[k] = [hecho, total]; reportar(); }
      ).catch(function (err) {
        err.message = 'Señal de ' + etiquetas[k] + ': ' + describirError(err);
        throw err;
      });
    })).then(function (res) {
      var salida = {};
      vehiculos.forEach(function (v) {
        salida[v.id] = {};
        claves.forEach(function (k, i) { salida[v.id][k] = res[i][v.id] || []; });
      });
      return salida;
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
  // Add-In: Seguimiento de Regeneraciones DPF
  //
  // Tablero OPERATIVO en vivo (se actualiza solo cada 5 min): qué vehículos
  // tienen la lámpara DPF encendida y qué hay que hacer con cada uno (avisar al
  // conductor, escalar, taller), y cuáles van camino a necesitarlo (hollín sobre
  // el umbral de su marca). Usa los mismos criterios y umbrales que el aviso por
  // Telegram (vigilancia_cumplimiento_regeneracion.py) y que el mensaje por
  // ciudad (reporte_regeneracion_ciudades.py), así que las tres vistas coinciden.
  //
  // Pantalla en tema oscuro (v1.4): encabezado con la hora de actualización, filtros por
  // base y estado, "Regenerar ya", "Próximos al umbral" y el aviso de vehículos sin señal.
  //
  // Un clic en una fila abre el EXPEDIENTE DEL MÓVIL: modal oscuro con el estado, qué
  // hacer, tiempos y la gráfica de hollín de las últimas 48 h, con imagen para compartir
  // en WhatsApp (copiar o descargar). Ver la sección "EXPEDIENTE DEL MÓVIL". Debajo (v1.19), las regeneraciones
  // de los últimos 7 días del móvil, una tarjeta por regeneración (se consultan al abrirlo).
  // Pestaña "Ficha del vehículo" (v1.46): un vehículo elegido en 7/30/60 días (sección "Ficha del vehículo").
  // ============================================================================

  var DIAS_HISTORIA_LAMPARA = 14;                 // igual que reporte_regeneracion_ciudades.py --dias
  var INTERVALO_AUTO_REFRESCO_MS = 5 * 60 * 1000;

  var elementos = {};
  var datosCache = null;       // { ahora, resultados, senales }
  var ciudadElegida = '';
  var cargaEnCurso = false;
  var idIntervalo = null;
  var contenedorResultados = null;
  // Sonido al entrar un vehículo en "próximos" (v1.18). Apagado al abrir: el navegador solo deja sonar tras un clic.
  var sonidoActivo = false, audioCtx = null, proximosAvisados = null;   // null = aún no hay carga base
  var pararAvisados = null;   // v1.31: ids en "Parar el vehículo" en la carga anterior (null = aún no hay carga base)

  // --- Tema oscuro (el mismo del expediente y de Alertas por Severidad) -------------------------
  var D = {
    // azul marino, el mismo de Seguimiento de Temperatura (estándar desde 2026-12-02)
    bg: '#0D1526', panel: '#152036', panelAlt: '#121B2E', panelSoft: '#1C2A44', border: '#2A3A57', borde2: '#22304A',
    text: '#F1F5F9', textSoft: '#CBD5E1', muted: '#94A3B8', faint: '#64748B',
    verde: '#00D084', whatsapp: '#25D366', rojo: '#FF4D4F', rojoTxt: '#FF8587', naranja: '#FB923C', amarillo: '#FACC15', azul: '#4EA8FF'
  };

  // Iconos en SVG propio (no hay librerías de iconos disponibles dentro de MyGeotab).
  var ICONOS = {
    copiar: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    descargar: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    cerrar: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    actualizar: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    campana: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    campanaOff: '<path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M18.63 13A17.89 17.89 0 0 1 18 8"/><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.33-5"/><line x1="1" y1="1" x2="23" y2="23"/>',
    alerta: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    parar: '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    telefono: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    llave: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    reloj: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    calendario: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    llama: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    ok: '<polyline points="20 6 9 17 4 12"/>'
  };
  // Tono de cada tarjeta KPI: [r,g,b] para el degradado, el borde y el brillo (igual que Seguimiento de Temperatura)
  var TONO = { verde: [0, 208, 132], gris: [148, 163, 184], azul: [78, 168, 255], rojo: [255, 77, 79], naranja: [251, 146, 60], amarillo: [250, 204, 21] };
  function rgba(t, a) { return 'rgba(' + TONO[t].join(',') + ',' + a + ')'; }

  function crearIcono(nombre, lado, color) {
    var el = crear('span', { display: 'inline-flex', width: lado, height: lado, flex: 'none' });
    if (color) el.style.color = color;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONOS[nombre] + '</svg>';
    return el;
  }

  // Tarjeta KPI: degradado del tono, borde, brillo e icono en cuadro oscuro a la derecha.
  function kpi(valor, etiqueta, tono, icono, colorValor) {
    var c = crear('div', {
      flex: '1 1 190px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
      background: 'linear-gradient(135deg, ' + rgba(tono, 0.24) + ' 0%, ' + rgba(tono, 0.05) + ' 100%), ' + D.panel,
      border: '1px solid ' + rgba(tono, 0.55), borderRadius: '10px', padding: '14px 16px',
      boxShadow: '0 0 16px ' + rgba(tono, 0.12) + ', inset 0 1px 0 rgba(255,255,255,0.04)'
    });
    var izq = crear('div', { minWidth: '0' });
    izq.appendChild(crear('div', { fontSize: '0.72rem', fontWeight: '600', color: D.textSoft, textTransform: 'uppercase', letterSpacing: '0.04em' }, etiqueta));
    izq.appendChild(crear('div', { fontSize: '1.7rem', fontWeight: '800', color: colorValor || '#FFFFFF', marginTop: '4px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }, valor));
    c.appendChild(izq);
    var caja = crear('div', {
      flex: 'none', width: '44px', height: '44px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
    });
    caja.appendChild(crearIcono(icono, '24px', tono === 'gris' ? '#E2E8F0' : 'rgb(' + TONO[tono].join(',') + ')'));
    c.appendChild(caja);
    return c;
  }

  function calcular() {
    var ahora = Date.now();
    return obtenerAlcance().then(function (alcance) {
      var rangos = {
        hollin: [ahora - HORAS_HOLLIN_RECIENTE * MS_HORA, ahora],
        lampara: [ahora - DIAS_HISTORIA_LAMPARA * MS_DIA, ahora],
        interruptor: [ahora - DIAS_HISTORIA_LAMPARA * MS_DIA, ahora],
        ignicion: [ahora - DIAS_HISTORIA_LAMPARA * MS_DIA, ahora],
        regen: [ahora - HORAS_REGEN_ACTIVA * MS_HORA, ahora]
      };
      return Promise.all([cargarSenales(alcance.vehiculos, rangos, function (hechos, total) {
        if (elementos.lineaProgreso) elementos.lineaProgreso.textContent = 'Consultando señales de Geotab… ' + hechos + ' de ' + total;
      }), traerUmbralRegen(alcance.vehiculos, ahora)]).then(function (res) {
        var senales = res[0];
        var resultados = alcance.vehiculos.map(function (v) {
          var r = resultadoDe(v, senales[v.id], ahora);
          r.umbralRegen = analizarUmbralRegen(res[1][v.id]);
          return r;
        });
        return { ahora: ahora, resultados: resultados, senales: senales };
      });
    });
  }

  // Todo lo que el tablero sabe de un vehículo a partir de sus señales. Lo usa también imagenExpediente (bot de Telegram).
  function resultadoDe(v, sen, ahora) {
    var r = analizarVehiculo(v, sen, ahora - DIAS_HISTORIA_LAMPARA * MS_DIA, ahora, ahora);
    r.tieneRegen = sen.regen.length > 0;
    r.regen = analizarRegeneracionActiva(sen.regen, sen.hollin, sen.interruptor, ahora, sen.ignicion);
    if (manualNoArranco(r, ahora)) r.estado = estadoNoArranco(r);
    r.regenHoy = r.tieneRegen ? regeneracionesHoy(sen.regen, ahora, sen.ignicion) : null;
    r.lamparaUltima = sen.lampara.length ? sen.lampara[sen.lampara.length - 1] : null;
    r.ignicionUltima = sen.ignicion && sen.ignicion.length ? sen.ignicion[sen.ignicion.length - 1] : null;   // [t, valor]
    r.boton = resultadoBoton(sen.interruptor, sen.hollin, ahora);
    r.ancestros = v.ancestros;   // filtro "Grupos" de MyGeotab
    return r;
  }

  // Regeneraciones de hoy (Bogotá, UTC-5) para la voz (2026-12-03): tramos del testigo en 1 (el 2 solo la pide) que terminan
  // hoy; cortes de hasta 15 min son la misma regeneración (medido en 48 h de la flota: 190 tramos sueltos -> 161 unidos,
  // casi igual uniendo 30 min). El tramo termina en la lectura siguiente al último 1, o sigue abierto si es la última.
  var REGEN_UNIR_MIN = 15;
  // v1.68 (2026-12-23): al dar encendido el testigo marca 1 unos 50 s y pasa a 2 o a 0: es el chequeo del arranque, no
  // una regeneración. Medido en 23 vehículos (17-08 a 20-12): 1639 de 4659 tramos del testigo en 1 (35 %) duran 45-56 s
  // y empiezan 7-13 s después de encender; casi no hay tramos entre 56 y 300 s. Se descarta el tramo cerrado de <= 90 s
  // que empieza <= 30 s después de un encendido. Misma regla en telegram_alertas.py (es_parpadeo_encendido).
  // v1.70 (2026-12-24): 30 -> 90 s tras encender (1156 23-12: empezó a los 49 s y duró 12 s). En los mismos datos solo 2
  // tramos de <= 90 s empiezan entre 30 y 90 s tras encender, contra 1647 en los primeros 30.
  var PARPADEO_TRAS_ENCENDIDO_S = 90, PARPADEO_MAX_S = 90;
  function esParpadeoEncendido(desde, hasta, ignicion) {
    if (hasta - desde > PARPADEO_MAX_S * 1000) return false;
    return (ignicion || []).some(function (m, i) {
      return i > 0 && m[1] === 1 && ignicion[i - 1][1] < 1 && desde >= m[0] && desde - m[0] <= PARPADEO_TRAS_ENCENDIDO_S * 1000;
    });
  }
  // v1.72: las dos reglas de unión del historial (v1.70/v1.71), compartidas con regeneracionesHoy para que el conteo de hoy
  // y el informe de turno no se contradigan. Misma regla en telegram_alertas.py (sesiones_regeneracion).
  function apagoEntreTramos(a, b, ignicion) {
    return (ignicion || []).some(function (m) { return m[1] < 1 && m[0] >= a && m[0] <= b; });
  }
  function pausaEnDosTramos(a, b, regen) {
    if ((b - a) / MS_MIN > HIST_PAUSA_DOS_MIN) return false;
    var medio = regen.filter(function (m) { return m[0] >= a && m[0] < b; });
    return medio.length > 0 && medio.every(function (m) { return m[1] === 2; });
  }
  function regeneracionesHoy(regen, ahoraMs, ignicion) {
    var d = new Date(ahoraMs - 5 * MS_HORA);
    d.setUTCHours(0, 0, 0, 0);
    var dia = d.getTime() + 5 * MS_HORA, crudos = [], tramos = [], ini = null;
    // Tramo crudo: del primer 1 a la lectura siguiente distinta de 1; si sigue en 1, hasta su última lectura (abierto).
    regen.forEach(function (m) {
      if (m[1] === 1) { if (ini === null) ini = m[0]; }
      else if (ini !== null) { crudos.push([ini, m[0], false]); ini = null; }
    });
    if (ini !== null) crudos.push([ini, regen[regen.length - 1][0], true]);
    crudos.forEach(function (c) {
      if (!c[2] && esParpadeoEncendido(c[0], c[1], ignicion)) return;
      var ult = tramos[tramos.length - 1];
      if (ult && !apagoEntreTramos(ult[1], c[0], ignicion) && (c[0] - ult[1] <= REGEN_UNIR_MIN * MS_MIN || pausaEnDosTramos(ult[1], c[0], regen))) ult[1] = Math.max(ult[1], c[1]);
      else tramos.push([c[0], c[1]]);
    });
    return tramos.filter(function (t) { return t[1] >= dia; }).length;
  }
  function conteoRegenHablado(n) {
    if (n === null || n === undefined) return [];   // no reporta el testigo: no se sabe
    return [{ texto: n === 0 ? 'No ha regenerado hoy.' : n === 1 ? 'Lleva una regeneración hoy.' : 'Lleva ' + n + ' regeneraciones hoy.', clave: 'hoy|' + n }];
  }

  // --- Umbral de regeneración (v1.56, propuesta de preventivo del DPF, 2026-12-11) ---------------------------------------
  // Señal "Umbral de regeneración de la carga de hollín": 100 % = el ECU pide regenerar. Simulado en 90 días de la flota
  // (55 vehículos, 53 eventos de hollín >= 199 % por 90 min): avisar cuando el umbral lleva 1 h acumulada sobre 100 % atrapa
  // 43 de 53 eventos con ~40 h (mediana) de adelanto y ~2 avisos por día. Cada lectura vale hasta la siguiente, como máximo
  // 30 min (motor apagado no suma); una lectura <= 100 % reinicia la cuenta. Misma regla que telegram_alertas.py
  // (revisar_umbral_regeneracion): si se cambia aquí, cambiarla allá.
  var ID_DIAG_UMBRAL_REGEN = 'aPjallfoVZUuCp-wMm2ct-w';
  var UMBRAL_REGEN_NIVEL = 100, UMBRAL_REGEN_HORAS = 1, UMBRAL_REGEN_DT_MAX_MIN = 30, UMBRAL_REGEN_VENTANA_H = 24;
  // Caché en memoria: la primera carga trae 24 h de toda la flota (~31 mil lecturas); cada refresco solo lo nuevo.
  var umbralCache = { hasta: 0, porVeh: {} };

  function traerUmbralRegen(vehiculos, ahora) {
    var ids = vehiculos.reduce(function (m, v) { m[v.id] = true; return m; }, {});
    var corte = ahora - UMBRAL_REGEN_VENTANA_H * MS_HORA;
    var desde = umbralCache.hasta > corte ? umbralCache.hasta - 10 * MS_MIN : corte;   // 10 min de traslape: lecturas que llegan tarde
    return traerDiagnostico(ID_DIAG_UMBRAL_REGEN, desde, ahora, ids).then(function (nuevas) {
      var todos = {};
      Object.keys(umbralCache.porVeh).concat(Object.keys(nuevas)).forEach(function (id) { todos[id] = true; });
      Object.keys(todos).forEach(function (id) {
        var vistas = {}, lista = (umbralCache.porVeh[id] || []).concat(nuevas[id] || []).filter(function (m) {
          if (m[0] < corte || vistas[m[0]]) return false;
          vistas[m[0]] = true;
          return true;
        }).sort(function (a, b) { return a[0] - b[0]; });
        if (lista.length) umbralCache.porVeh[id] = lista; else delete umbralCache.porVeh[id];
      });
      umbralCache.hasta = ahora;
      return umbralCache.porVeh;
    }, function (err) {
      // Sin esta señal el tablero sigue con lo demás; se usa lo que ya había en la caché.
      console.warn('Umbral de regeneración:', describirError(err));
      return umbralCache.porVeh;
    });
  }

  // serie: [[ms, %]] ordenada. Devuelve null sin lecturas, o el episodio actual sobre 100 %: { valor, t, desde, horas, alerta }
  // (alerta = ms en que completó la hora; null si aún no). desdeAntes: el episodio ya venía de antes de la ventana de 24 h.
  function analizarUmbralRegen(serie) {
    if (!serie || !serie.length) return null;
    var acum = 0, desde = null, alerta = null;
    serie.forEach(function (m, i) {
      if (m[1] <= UMBRAL_REGEN_NIVEL) { acum = 0; desde = null; alerta = null; return; }
      if (desde === null) desde = m[0];
      if (i + 1 >= serie.length) return;
      acum += Math.min(serie[i + 1][0] - m[0], UMBRAL_REGEN_DT_MAX_MIN * MS_MIN);
      if (alerta === null && acum >= UMBRAL_REGEN_HORAS * MS_HORA) alerta = serie[i + 1][0];
    });
    var ult = serie[serie.length - 1];
    return { valor: ult[1], t: ult[0], desde: desde, desdeAntes: desde !== null && desde === serie[0][0], horas: acum / MS_HORA, alerta: alerta };
  }

  // Horas con el umbral sobre 100 % en una serie (ficha): mismo conteo que la alerta, sin reiniciar.
  function horasUmbralAlto(serie) {
    var ms = 0;
    for (var i = 0; i + 1 < serie.length; i++) {
      if (serie[i][1] > UMBRAL_REGEN_NIVEL) ms += Math.min(serie[i + 1][0] - serie[i][0], UMBRAL_REGEN_DT_MAX_MIN * MS_MIN);
    }
    return ms / MS_HORA;
  }

  var ESTADO_UMBRAL = { codigo: 'UMBRAL', nivel: 3, tono: 2, etiqueta: 'Regeneración pendiente', texto: 'El umbral de regeneración lleva 1 h o más sobre 100 %.' };
  function umbralPendiente(r) { return !!(r.umbralRegen && r.umbralRegen.alerta !== null); }

  function textoUmbralRegen(u) {
    // 'suma' y no 'lleva': son horas con lecturas (máx. 30 min cada una), no de calendario desde el inicio
    return 'Umbral de regeneración en ' + Math.round(u.valor) + ' %, sobre 100 % desde ' + (u.desdeAntes ? 'antes del ' : '') + fmtFecha(u.desde) +
      ': suma ' + fmtDuracion(u.horas) + ' con lecturas sobre 100 %';
  }

  // --- Regeneración activa (testigo) -------------------------------------------------------------
  // Diagnóstico "regeneración activa" del filtro de partículas: encendido = el motor está regenerando
  // (automática o manual), con o sin lámpara. Es el mismo del aviso por Telegram
  // (reporte_regeneracion_ciudades.py --regen-activa) y usa su criterio: a los 150 min se mide si el
  // hollín bajó >= 10 puntos. Sin esto, un vehículo que regenera solo (lámpara e interruptor apagados)
  // no aparecía en ninguna lista: el hollín baja, deja de ser "próximo" y nunca tuvo lámpara.
  var HORAS_REGEN_ACTIVA = 48;
  // Cuándo pedir la regeneración manual (calibrado el 2026-10-29 con 30 días de la flota, 841 sesiones): se mira el hollín
  // y su tendencia, no el tiempo con el testigo encendido. Con hollín >= 60 % la automática suele resolver sola y esperar
  // vale la pena (sin bajar a los 60 min, 88 % baja después); la lámpara se enciende hacia 125-145 % cuando el hollín sigue
  // subiendo a pesar del testigo.
  var REGEN_HOLLIN_VALIDAR = 110;    // "Validar el sistema": cerca de donde se enciende la lámpara
  var REGEN_HOLLIN_ATENCION = 100;   // "Atención": hollín alto que no ha bajado
  var REGEN_ATENCION_MIN = 60;       // ...pasados estos minutos sin haber bajado REGEN_CAIDA_MIN_PP puntos
  var REGEN_HOLLIN_RECIENTE_MIN = 90;   // la lectura de hollín que se evalúa no puede ser más vieja que esto
  var REGEN_CAIDA_MIN_PP = 10;
  var REGEN_PROLONGADA_H = 8;        // igual que UMBRAL_SESION_PROLONGADA_HORAS de detectar_regeneracion_dpf.py
  var REGEN_SIN_LECTURAS_MIN = 90;   // el diagnóstico llega cada ~30 min: 3 lecturas sin dato ya es raro
  var REGEN_MARGEN_MANUAL_MIN = 30;  // el interruptor puede apretarse un rato antes de que el testigo se encienda
  var HOLLIN_MUY_ALTO = 150;         // desde aquí el texto dice "muy por encima" de donde se enciende la lámpara
  // v1.31 (pedido del usuario 2026-11-28, casos 1148 233 %, 1158 200 %, 3804 200 %, 3096 184 %): desde aquí hay que PARAR el
  // carro. Coincide con HOLLIN_MAX_VALIDO: una sola lectura >= 150 se descarta como ruido, así que la alerta exige dos
  // lecturas seguidas (lo hace ultimoHollinValido). El aviso de Telegram usa el mismo umbral (UMBRAL_HOLLIN_PARAR).
  var HOLLIN_PARAR = 150;
  var REGEN_MANUALES_SIN_EFECTO = 3; // con esta cantidad de manuales y el hollín alto, se manda a taller en vez de insistir

  // --- Botón de regeneración manual: ¿el conductor lo oprimió y regeneró? (v1.15, caso 1159-NWY131) ----------------
  // Se mira la ÚLTIMA vez que se oprimió en HORAS_BOTON y cuánto bajó el hollín después. Una manual que sí funciona
  // baja ~135 pts (calibración 2026-10-29); REGEN_CAIDA_MIN_PP basta para decir que regeneró.
  var HORAS_BOTON = 48;
  var BOTON_ESPERA_MIN = 60;          // antes de esto no se dice "no regeneró": la manual tarda en bajar el hollín

  // Devuelve null si no se oprimió, o { veces, t, antes, despues, minutos, estado:{codigo, etiqueta, texto, tono} }.
  function resultadoBoton(interruptor, hollin, ahoraMs) {
    var pulsos = (interruptor || []).filter(function (m) { return m[1] >= 1 && m[0] >= ahoraMs - HORAS_BOTON * MS_HORA && m[0] <= ahoraMs; });
    if (!pulsos.length) return null;
    var t = pulsos[pulsos.length - 1][0];
    var limpias = limpiarLecturasHollin(hollin || []);
    var antes = null, despues = null, actual = null;
    limpias.forEach(function (p) {
      if (p[0] <= t && p[0] >= t - 3 * MS_HORA) antes = p[1];                      // última lectura antes de oprimir (máx. 3 h)
      if (p[0] > t && (despues === null || p[1] < despues)) despues = p[1];        // la más baja después
      if (p[0] > t && p[0] <= ahoraMs) actual = p;                                 // la más reciente después
    });
    // v1.21 (caso 1151-NWX183, 25/11): oprimió 12:33, bajó 89 → 66 % y en la noche volvió a subir a más de 140 %. La fila
    // decía solo "89 % → 66 %, regeneró" con el hollín ya alto: se muestra también el valor actual si volvió a subir.
    var volvio = actual !== null && despues !== null && actual[1] - despues >= REGEN_CAIDA_MIN_PP ? { valor: actual[1], t: actual[0] } : null;
    var minutos = (ahoraMs - t) / MS_MIN;
    var estado;
    if (antes !== null && despues !== null && antes - despues >= REGEN_CAIDA_MIN_PP) {
      estado = { codigo: 'REGENERO', etiqueta: volvio ? 'Regeneró, volvió a subir' : 'Regeneró', tono: volvio ? 1 : 'regen', texto: 'El hollín bajó ' + Math.round(antes - despues) + ' pts después de oprimir' +
        (volvio ? '; después volvió a subir a ' + Math.round(volvio.valor) + ' % (' + fmtFecha(volvio.t) + ')' : '') };
    } else if (minutos < BOTON_ESPERA_MIN) {
      estado = { codigo: 'EN_CURSO', etiqueta: 'Esperando', tono: 1, texto: 'Oprimido hace ' + fmtMinutos(minutos) + ': todavía es pronto para ver si bajó' };
    } else if (despues === null) {
      estado = { codigo: 'SIN_DATO', etiqueta: 'Sin lecturas', tono: 0, texto: 'No llegó hollín después de oprimir: no se puede saber si regeneró' };
    } else {
      estado = { codigo: 'NO_REGENERO', etiqueta: 'No regeneró', tono: 3, texto: 'Oprimió pero el hollín no bajó: verificar con el conductor que lo dejó estacionado hasta terminar' };
    }
    return { veces: pulsos.length, t: t, antes: antes, despues: despues, volvio: volvio, minutos: minutos, estado: estado };
  }

  // Rachas de testigo encendido: [{desde, hasta, abierta}]. La que sigue encendida llega hasta ahora.
  function sesionesRegen(regen, ahoraMs) {
    var sesiones = [], inicio = null;
    regen.forEach(function (m) {
      if (m[1] >= 1) { if (inicio === null) inicio = m[0]; }
      else if (inicio !== null) { sesiones.push({ desde: inicio, hasta: m[0], abierta: false }); inicio = null; }
    });
    if (inicio !== null) sesiones.push({ desde: inicio, hasta: ahoraMs, abierta: true });
    return sesiones;
  }

  // Sesión de regeneración en curso de un vehículo, o null si el testigo está apagado.
  //   regen: [[ms, valor]] de las últimas 48 h; hollin: [[ms, %]] SIN limpiar; interruptor: [[ms, valor]].
  // `tipo`: MANUAL si el interruptor manual se vio activado desde poco antes del inicio hasta ahora (el conductor
  // la pidió o la completó a mano); AUTOMATICA si no. El interruptor se registra por eventos y casi siempre se
  // aprieta con el testigo ya encendido (la automática no terminaba), así que se mira de ahí en adelante.
  // Pico de hollín (v1.17, caso 1156-NWX542): durante la regeneración el hollín suele subir primero y luego bajar
  // (90 → 108 → 100 %); si solo se compara con el inicio parece que "no baja" aunque ya bajó desde el pico.
  var REGEN_BAJA_DESDE_PICO_PP = 5;

  // Momento en que se apagó el motor si sigue apagado y fue después del inicio de la regeneración; si no, null.
  function motorApagadoDesde(ignicion, inicio) {
    var u = ignicion && ignicion.length ? ignicion[ignicion.length - 1] : null;
    return u && u[1] < 1 && u[0] >= inicio ? u[0] : null;
  }

  function analizarRegeneracionActiva(regen, hollin, interruptor, ahoraMs, ignicion) {
    if (!regen.length || regen[regen.length - 1][1] < 1) return null;
    var i = regen.length - 1;
    while (i > 0 && regen[i - 1][1] >= 1) i--;
    var inicio = regen[i][0];
    // La racha llega al borde de la ventana: ya venía encendido. Si la primera lectura es bastante posterior al
    // borde (vehículo parado sin lecturas), no se sabe nada de antes y se cuenta desde esa lectura.
    var desdeAntes = i === 0 && (regen[0][0] - (ahoraMs - HORAS_REGEN_ACTIVA * MS_HORA)) < 45 * MS_MIN;

    var limpias = limpiarLecturasHollin(hollin).filter(function (p) { return p[0] <= ahoraMs; });
    var antes = null, minimo = null, tMinimo = null, pico = null;
    limpias.forEach(function (p) {
      if (p[0] <= inicio) antes = p[1];
      if (p[0] >= inicio && (minimo === null || p[1] < minimo)) { minimo = p[1]; tMinimo = p[0]; }
      if (p[0] >= inicio && (pico === null || p[1] > pico)) pico = p[1];
    });
    var apagado = motorApagadoDesde(ignicion, inicio);
    var actual = limpias.length ? limpias[limpias.length - 1] : null;
    // Techo del sensor sostenido (>= 2 lecturas seguidas de 199 % o más): es la lectura actual aunque la limpieza la descarte.
    var techo = hollinPegadoEnTecho(hollin, ahoraMs);
    // v1.33 (caso 1148-NWW623, 28/11: 95 -> 233 % en 3 min y 2,5 h pegado en 233): la serie en el techo, si es más nueva que la
    // última lectura limpia, ES la lectura actual aunque ya sea vieja. Antes se descartaba al pasar 90 min y el tablero volvía a
    // mostrar el 95 % de 5 h antes. Lo viejo sigue sin evaluarse (hollinAhora pide lectura reciente).
    if (techo && (!actual || techo.t > actual[0])) actual = [techo.t, techo.valor];
    var techoReciente = techo && (ahoraMs - techo.t) / MS_MIN <= REGEN_HOLLIN_RECIENTE_MIN;
    // Valor del testigo: 1 = regenerando; 2 = "regeneración necesaria" (J1939 SPN 3700): el ECU la pide pero no la ejecuta.
    // Medido en 4 días de la flota: con 1 el hollín baja >= 5 pts en el 34 % de las lecturas; con 2 casi no baja (12 % baja, 11 % sube).
    var testigo = regen[regen.length - 1][1];
    var testigoDesde = regen[regen.length - 1][0];
    for (var q = regen.length - 2; q >= 0 && regen[q][1] === testigo; q--) testigoDesde = regen[q][0];
    var caida = antes !== null && minimo !== null ? antes - minimo : null;
    // v1.42 (caso 3094-GVT509, 03/12): testigo 18 h seguido, el hollín bajó y subió 4 veces (200 → 69 → 63 → 147 %). Comparar
    // con el inicio o con el pico decía "▼ bajó 51 pts" en verde mientras subía 63 pts. Si ya bajó y volvió a subir, la
    // tendencia se mide desde ese valle.
    var rebote = actual && tMinimo !== null && tMinimo < actual[0] && actual[1] - minimo >= REGEN_CAIDA_MIN_PP ? { valor: minimo, t: tMinimo } : null;
    var edad = (ahoraMs - regen[regen.length - 1][0]) / MS_MIN;
    // Con el testigo mudo, la duración observada llega hasta su última lectura (no se inventan horas sin dato).
    var finRacha = edad > REGEN_SIN_LECTURAS_MIN ? regen[regen.length - 1][0] : ahoraMs;
    var minutos = (finRacha - inicio) / MS_MIN;
    // v1.45: cuánto de la racha fue regenerando (1) y cuánto solo pidiéndola (2). Cada lectura vale hasta la siguiente.
    var minutosPorValor = { 1: 0, 2: 0 };
    for (var k = i; k < regen.length; k++) {
      var hastaK = k + 1 < regen.length ? regen[k + 1][0] : finRacha;
      if (minutosPorValor[regen[k][1]] !== undefined) minutosPorValor[regen[k][1]] += Math.max(0, hastaK - regen[k][0]) / MS_MIN;
    }

    var pulsos = [], activo = false;
    (interruptor || []).forEach(function (m) {
      if (m[1] > 0 && !activo && m[0] >= inicio - REGEN_MARGEN_MANUAL_MIN * MS_MIN && m[0] <= ahoraMs) pulsos.push(m[0]);
      activo = m[1] > 0;
    });
    var manual = pulsos.length > 0;
    var tipo = manual
      ? { codigo: 'MANUAL', etiqueta: 'Manual', veces: pulsos.length, primera: pulsos[0], ultima: pulsos[pulsos.length - 1] }
      : { codigo: 'AUTOMATICA', etiqueta: 'Automática' };

    // Hollín que se evalúa: la última lectura, si es reciente. `tono` es el color de la pastilla (0 gris, 1 ámbar,
    // 2 naranja); `nivel` solo ordena (lo más importante primero).
    var hollinAhora = actual && (ahoraMs - actual[0]) / MS_MIN <= REGEN_HOLLIN_RECIENTE_MIN ? actual[1] : null;
    if (techoReciente) hollinAhora = techo.valor;
    var bajoDesdeInicio = antes !== null && hollinAhora !== null ? antes - hollinAhora : null;

    // v1.62 (caso 1153-NWX416, 18/12): manual oprimida a las 01:03 con el testigo en 1 y la tabla ya decía "Validar el sistema"
    // (hollín 122 %) mientras el expediente decía "Manual en curso". Recién oprimida se le dan REGEN_ATENCION_MIN para bajar el
    // hollín; después sí se pide revisar. En el tope del sensor (techo) no hay gracia: con >= 199 % la manual no entra.
    var graciaManual = manual && testigo === 1 && !techoReciente && (ahoraMs - tipo.ultima) / MS_MIN < REGEN_ATENCION_MIN;
    var estado;
    if (edad > REGEN_SIN_LECTURAS_MIN) {
      estado = { codigo: 'SIN_LECTURAS', nivel: 0, etiqueta: 'Sin lecturas',
        texto: 'El testigo quedó en activo pero no llegan lecturas nuevas hace ' + fmtMinutos(edad) + ': motor apagado o testigo pegado.' };
    } else if (graciaManual) {
      estado = { codigo: 'EN_CURSO', nivel: 1, tono: 'regen', etiqueta: 'Manual en curso',
        texto: 'Se oprimió la manual el ' + fmtFecha(tipo.ultima) + ' y está regenerando' + (hollinAhora !== null ? ' (hollín ' + Math.round(hollinAhora) + ' %)' : '') +
          '. Si a las ' + fmtFecha(tipo.ultima + REGEN_ATENCION_MIN * MS_MIN).slice(-5) + ' el hollín no bajó, revisar el vehículo.' };
    } else if (hollinAhora !== null && hollinAhora >= REGEN_HOLLIN_VALIDAR) {
      estado = { codigo: 'VALIDAR', nivel: 4, tono: 2, etiqueta: 'Validar el sistema',
        texto: techoReciente
          ? 'El hollín marca ' + Math.round(hollinAhora) + ' %, el tope del sensor, desde ' + fmtFecha(techo.desde) + ': el filtro está saturado o el sensor pegado.'
          : 'El hollín está en ' + Math.round(hollinAhora) + ' %, ' + (hollinAhora >= HOLLIN_MUY_ALTO ? 'muy por encima de' : 'cerca de') + ' donde suele encenderse la lámpara (' + HOLLIN_LAMPARA_APROX + ' %).' };
    } else if (minutos >= REGEN_ATENCION_MIN && hollinAhora !== null && hollinAhora >= REGEN_HOLLIN_ATENCION &&
               bajoDesdeInicio !== null && bajoDesdeInicio < REGEN_CAIDA_MIN_PP) {
      estado = { codigo: 'ATENCION', nivel: 3, tono: 1, etiqueta: 'Atención',
        texto: 'Lleva ' + fmtDuracion(minutos / 60) + ' regenerando y el hollín sigue en ' + Math.round(hollinAhora) + ' %, sin haber bajado ' + REGEN_CAIDA_MIN_PP + ' puntos.' };
    } else if (minutos >= REGEN_PROLONGADA_H * 60) {
      estado = { codigo: 'PROLONGADA', nivel: 2, tono: 0, etiqueta: 'Prolongada',
        texto: 'Lleva ' + (desdeAntes ? 'más de ' : '') + fmtDuracion(minutos / 60) + ' con el testigo activo: la regeneración no termina de completarse (ciclos cortos de operación o falla) o el testigo está pegado.' };
    } else {
      estado = { codigo: 'EN_CURSO', nivel: 1, tono: 'regen', etiqueta: testigo >= 2 ? 'Pendiente' : 'En curso',
        texto: testigo >= 2 ? 'El motor pide la regeneración (estado "necesaria") desde ' + fmtFecha(testigoDesde) + ' pero no la está ejecutando: mientras tanto el hollín no baja.'
          : apagado !== null ? 'El motor se apagó ' + fmtFecha(apagado) + ' en medio de la regeneración: quedó cortada hasta que vuelva a encender.'
          : rebote ? 'El hollín bajó a ' + Math.round(rebote.valor) + ' % (' + fmtFecha(rebote.t) + ') y volvió a subir ' + Math.round(actual[1] - rebote.valor) + ' puntos.'
          : (caida !== null && caida >= REGEN_CAIDA_MIN_PP ? 'Regenerando: el hollín ya bajó ' + Math.round(caida) + ' puntos.'
            : (!actual ? 'Regeneración en marcha; este vehículo no reporta hollín, así que no se puede medir cuánto bajó.'
              : 'Regeneración en marcha: se espera que baje el hollín (llega cada ~30 min).')) };
    }

    // Qué hacer con el conductor: solo se pide la manual si es automática y el hollín está alto o no baja.
    var consejo = '', llamar = false;
    if (estado.codigo === 'VALIDAR' || estado.codigo === 'ATENCION') {
      if (manual && tipo.veces >= REGEN_MANUALES_SIN_EFECTO) consejo = 'Se activó la manual ' + tipo.veces + ' veces (la última ' + fmtFecha(tipo.ultima) + ') y el hollín no baja: no insistir, llevar a revisión en taller.';
      else if (manual) consejo = 'Ya se activó la manual (' + fmtFecha(tipo.ultima) + ') y el hollín sigue alto: conviene revisar el vehículo.';
      else {
        llamar = true;
        consejo = estado.codigo === 'VALIDAR' ? 'Validar el sistema: llamar al conductor y pedirle la regeneración manual ahora.'
          : 'Llamar al conductor y pedirle la regeneración manual.';
      }
    } else if (estado.codigo === 'PROLONGADA') {
      consejo = 'Conviene revisar el vehículo: más de ' + REGEN_PROLONGADA_H + ' h con el testigo activo.';
    } else if (estado.codigo === 'EN_CURSO') {
      if (manual) consejo = 'El conductor activó la regeneración manual (' + fmtFecha(tipo.primera) + (tipo.veces > 1 ? ', ' + tipo.veces + ' veces' : '') + ').';
      else if (!rebote && caida !== null && caida >= REGEN_CAIDA_MIN_PP) consejo = 'No hace falta llamar: regenera sola y el hollín baja.';
      else consejo = 'Esperar: regenera sola. Se pide la manual si el hollín llega a ' + REGEN_HOLLIN_VALIDAR + ' %, o si a los ' + REGEN_ATENCION_MIN + ' min sigue en ' + REGEN_HOLLIN_ATENCION + ' % o más sin bajar.';
    }
    return {
      inicio: inicio, minutos: minutos, minutosPorValor: minutosPorValor, desdeAntes: desdeAntes, hollinAntes: antes, hollinMin: minimo, caida: caida,
      hollinActual: actual ? { valor: actual[1], t: actual[0] } : null, motorApagado: apagado, rebote: rebote,
      // Pico solo si el hollín subió sobre el inicio y ya bajó al menos REGEN_BAJA_DESDE_PICO_PP desde ahí (y no volvió a subir).
      hollinPico: !rebote && pico !== null && actual && pico > (antes === null ? actual[1] : Math.max(antes, actual[1])) && pico - actual[1] >= REGEN_BAJA_DESDE_PICO_PP ? pico : null,
      ultima: regen[regen.length - 1][0], edad: edad, estado: estado, tipo: tipo, consejo: consejo, llamar: llamar, testigo: testigo, testigoDesde: testigoDesde
    };
  }

  // v1.57 (caso 1148-NWW623, 15/12): interruptor oprimido a las 22:09, testigo en 1 un minuto y en 2 ("necesaria") desde las 22:10;
  // la lámpara decía "Manual en curso" 2 h con el hollín subiendo de 166 a 196 %. Con el testigo en 2 la manual NO está corriendo.
  // v1.59: 30 min, no 10. Simulación 17/12 con 154 intentos reales (testigo en 2, 90 d): la regeneración tarda una mediana de
  // 22 min en arrancar (75 % antes de 30 min). Con 10 min, 80 de 119 "no arrancó" eran falsos; con 30 min, 25 de 50.
  var MANUAL_GRACIA_MIN = 30;
  function manualNoArranco(r, ahora) {
    var ab = r.abierto, g = r.regen;
    return !!(ab && r.estado.codigo === 'EN_CURSO' && ab.interruptorDesde !== null && (ahora - ab.interruptorDesde) / MS_MIN >= MANUAL_GRACIA_MIN &&
      g && g.testigo === 2 && g.estado.codigo !== 'SIN_LECTURAS');
  }
  function estadoNoArranco(r) {
    return { codigo: 'NO_ARRANCO', nivel: 3, tono: 2, etiqueta: 'Manual no arrancó',
      texto: 'Se oprimió la manual el ' + fmtFecha(r.abierto.interruptorDesde) + ', pero el motor no la está haciendo. ' +
        'Confirmar con el conductor que el carro sigue quieto, frenado y sin acelerar; si no arranca, taller.' };
  }

  // --- Clasificación para el tablero ------------------------------------------------
  // Un vehículo que ya está regenerando no es "próximo": aparece en su propia sección.
  function listaProximos(resultados) {
    return resultados.filter(function (r) { return r.proximo && !r.regen; }).sort(function (a, b) { return b.hollinActual.valor - a.hollinActual.valor; });
  }

  // --- Sonido de "próximos" (mismo pitido del add-in de Seguimiento de Velocidad) -----------------
  function pitar() {
    if (!sonidoActivo || !audioCtx) return;
    try {
      [0, 0.28, 0.56].forEach(function (d) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.05;   // pitido a un tercio (2026-12-02): que la voz de Dora se oiga por encima
        o.connect(g); g.connect(audioCtx.destination);
        o.start(audioCtx.currentTime + d); o.stop(audioCtx.currentTime + d + 0.18);
      });
    } catch (e) { /* sin audio: el aviso en pantalla sigue */ }
  }

  function pintarBotonSonido() {
    var b = elementos.botonSonido;
    while (b.firstChild) b.removeChild(b.firstChild);
    b.appendChild(crearIcono(sonidoActivo ? 'campana' : 'campanaOff', '16px', sonidoActivo ? D.verde : D.amarillo));
    b.appendChild(crear('span', {}, sonidoActivo ? 'Sonido de alertas: activado' : 'Sonido de alertas: apagado'));
    aplicarEstilo(b, { color: sonidoActivo ? D.verde : D.amarillo, background: sonidoActivo ? 'rgba(0,208,132,0.14)' : D.panel,
      border: '1px solid ' + (sonidoActivo ? 'rgba(0,208,132,0.55)' : 'rgba(250,204,21,0.55)'), borderRadius: '8px', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' });
  }

  function alternarSonido() {
    if (sonidoActivo) sonidoActivo = false;
    else {
      try {
        audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        sonidoActivo = true;
        prepararVoz();   // este clic también habilita la voz del navegador
        pitar();   // prueba: si no se oye, el navegador o el equipo lo están bloqueando
      } catch (e) { sonidoActivo = false; }
    }
    pintarBotonSonido();
  }

  // Quién puede sonar o hablar: la base elegida y el filtro "Grupos" de MyGeotab. Con "Avisos solo de este vehículo" (v1.46,
  // pestaña Ficha), además solo el móvil de la ficha; ese modo no se guarda y se apaga al salir del add-in (blur).
  function avisaDe(r) {
    return (!ficha.soloAvisos || r.id === ficha.id) && (!ciudadElegida || r.ciudad === ciudadElegida) && enFiltroGrupos(r.ancestros);
  }

  // Suena solo cuando un vehículo ENTRA en "próximos" (de la base elegida), no en cada refresco.
  // La primera carga es la base: lo que ya estaba al abrir no suena.
  function revisarSonidoProximos(resultados) {
    var ahora = {}, nuevos = [], dichos = [];
    listaProximos(resultados).forEach(function (r) {
      if (!avisaDe(r)) return;
      ahora[r.id] = true;
      if (proximosAvisados && !proximosAvisados[r.id]) {
        nuevos.push(r.nombre + ' (' + Math.round(r.hollinActual.valor) + ' %)');
        dichos.push(frasesDpf(r, 'PROXIMO', ', próximo a regenerar.', r.hollinActual.valor));
      }
    });
    proximosAvisados = ahora;
    if (!nuevos.length) return dichos;
    pitar();
    // Sin auto-borrado (a diferencia de mostrarAviso): si nadie estaba mirando, el aviso sigue ahí con su hora.
    clearTimeout(temporizadorAviso);
    if (elementos.aviso) {
      elementos.aviso.textContent = '🔔 ' + fmtFecha(Date.now()) + ' · Próximo a regenerar: ' + nuevos.join(', ');
      elementos.aviso.style.color = D.verde;
    }
    return dichos;
  }
  // Pitido más grave y largo que el de "próximos", para distinguirlo sin mirar.
  function pitarParar() {
    if (!sonidoActivo || !audioCtx) return;
    try {
      [0, 0.35, 0.7, 1.05, 1.4].forEach(function (d) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sawtooth'; o.frequency.value = 520; g.gain.value = 0.06;   // pitido a un tercio (2026-12-02): que la voz de Dora se oiga por encima
        o.connect(g); g.connect(audioCtx.destination);
        o.start(audioCtx.currentTime + d); o.stop(audioCtx.currentTime + d + 0.25);
      });
    } catch (e) { /* sin audio: la sección roja sigue en pantalla */ }
  }
  // Suena cuando un vehículo ENTRA en "Parar el vehículo" (solo la base elegida desde 2026-12-01; antes toda la flota, la alerta más
  // grave). Lo que ya estaba al abrir no suena: se ve en la sección roja.
  function revisarSonidoParar(resultados) {
    var ahora = {}, nuevos = [], dichos = [];
    listaParar(resultados).forEach(function (r) {
      ahora[r.id] = true;
      // se vigila toda la flota, pero solo suena la ciudad elegida (2026-12-01, pedido del usuario; antes sonaba toda)
      if (pararAvisados && !pararAvisados[r.id] && avisaDe(r)) {
        nuevos.push(r.nombre + ' (' + Math.round(hollinDe(r).valor) + ' %)');
        dichos.push(frasesDpf(r, 'PARAR', ', parar el vehículo.', hollinDe(r).valor));
      }
    });
    pararAvisados = ahora;
    if (!nuevos.length) return dichos;
    pitarParar();
    clearTimeout(temporizadorAviso);
    if (elementos.aviso) {
      elementos.aviso.textContent = '🛑 ' + fmtFecha(Date.now()) + ' · PARAR EL VEHÍCULO: ' + nuevos.join(', ');
      elementos.aviso.style.color = D.rojo;
    }
    return dichos;
  }
  // --- Cambios de estado por vehículo (v1.40, pedido del usuario 2026-12-02) ------------------------------------------
  // "Que Dora avise los cambios de estado de cada vehículo, pero solo cosas puntuales: de 79 a 78 % no es relevante".
  // Se compara cada refresco con el anterior y se avisa solo de HECHOS, nunca de un cambio de porcentaje:
  // se encendió la lámpara, empezó o terminó una regeneración, oprimieron el botón, el botón no regeneró, o el vehículo
  // pasó a "Llamar" o "Revisar". La primera carga es la base (no suena). Un mismo aviso del mismo vehículo no se repite
  // en CAMBIO_REPETIR_MIN: el testigo y los grupos pueden ir y volver entre lecturas.
  var CAMBIO_REPETIR_MIN = 60;
  // De mayor a menor importancia: si a un vehículo le pasan varias cosas en el mismo refresco, se dice solo la primera.
  var CAMBIO_ORDEN = ['REVISAR', 'UMBRAL', 'LLAMAR', 'BOTON_NO', 'LAMPARA', 'REGENERA_MANUAL', 'BOTON', 'REGENERA_AUTO', 'TERMINO'];
  var CAMBIO_TEXTO = {
    REVISAR: 'Necesita revisión.', UMBRAL: 'Umbral de regeneración sobre cien por ciento: pedir regeneración estacionada hoy.', LLAMAR: 'Hay que llamar al conductor.', BOTON_NO: 'Oprimió el botón y no regeneró.',
    LAMPARA: 'Se encendió la lámpara del filtro.', REGENERA_MANUAL: 'Empezó la regeneración manual.',
    BOTON: 'Oprimieron el botón de regeneración.', REGENERA_AUTO: 'Empezó a regenerar sola.', TERMINO: 'Terminó la regeneración.'
  };
  var estadosPrevios = null, cambiosDichos = {};   // id -> foto del refresco anterior; 'id|codigo' -> ms del último aviso

  function fotoEstado(r) {
    var acc = r.abierto || r.regen || umbralPendiente(r) ? accionDe(r) : null;
    return {
      grupo: acc ? acc.grupo : null, umbralPend: !!(acc && acc.estado === ESTADO_UMBRAL), regenInicio: r.regen ? r.regen.inicio : null, regenManual: !!(r.regen && r.regen.tipo.codigo === 'MANUAL'),
      lampDesde: r.abierto ? r.abierto.desde : null, botonT: r.boton ? r.boton.t : null,
      botonNo: !!(r.boton && r.boton.estado.codigo === 'NO_REGENERO')
    };
  }
  function cambiosDe(antes, ahora) {
    var c = [];
    if (ahora.grupo === 'REVISAR' && antes.grupo !== 'REVISAR') c.push('REVISAR');
    if (ahora.umbralPend && !antes.umbralPend) c.push('UMBRAL');   // al entrar, no cada vez que la ventana de 24 h corre la hora de la alerta
    if (ahora.grupo === 'LLAMAR' && antes.grupo !== 'LLAMAR') c.push('LLAMAR');
    if (ahora.botonNo && !(antes.botonNo && antes.botonT === ahora.botonT)) c.push('BOTON_NO');
    if (ahora.lampDesde !== null && ahora.lampDesde !== antes.lampDesde) c.push('LAMPARA');
    if (ahora.regenInicio !== null && ahora.regenInicio !== antes.regenInicio) c.push(ahora.regenManual ? 'REGENERA_MANUAL' : 'REGENERA_AUTO');
    if (ahora.botonT !== null && ahora.botonT !== antes.botonT) c.push('BOTON');
    if (ahora.regenInicio === null && antes.regenInicio !== null) c.push('TERMINO');
    return c.sort(function (a, b) { return CAMBIO_ORDEN.indexOf(a) - CAMBIO_ORDEN.indexOf(b); });
  }

  // yaDichos: ids que ya habló "Parar" en este refresco (no se dicen dos veces). Devuelve las frases para hablar().
  function revisarCambiosEstado(resultados, yaDichos, avisoOcupado) {
    var fotos = {}, dichos = [], nuevos = [], ahoraMs = Date.now();
    resultados.forEach(function (r) { fotos[r.id] = fotoEstado(r); });
    var previos = estadosPrevios;
    estadosPrevios = fotos;
    if (!previos) return dichos;
    resultados.forEach(function (r) {
      if (!previos[r.id] || yaDichos[r.id] || !avisaDe(r)) return;
      var codigo = cambiosDe(previos[r.id], fotos[r.id]).filter(function (k) {
        var t = cambiosDichos[r.id + '|' + k];
        return !t || ahoraMs - t >= CAMBIO_REPETIR_MIN * MS_MIN;
      })[0];
      if (!codigo) return;
      cambiosDichos[r.id + '|' + codigo] = ahoraMs;
      var h = hollinDe(r), frase = [{ texto: movilHablado(r.nombre) + '.', clave: claveMovil(r.nombre) + '|MOVIL' },
        { texto: CAMBIO_TEXTO[codigo], clave: 'dpf|' + codigo }];
      if (h) frase.push({ texto: 'Hollín en ' + Math.round(h.valor) + ' por ciento.', clave: 'hollin|' + Math.round(h.valor) });
      dichos.push(frase.concat(conteoRegenHablado(r.regenHoy)));
      nuevos.push(r.nombre + ': ' + CAMBIO_TEXTO[codigo].replace(/\.$/, '').toLowerCase());
    });
    if (nuevos.length && elementos.aviso && !avisoOcupado) {   // el aviso de parar o próximos manda
      clearTimeout(temporizadorAviso);
      elementos.aviso.textContent = '🔔 ' + fmtFecha(ahoraMs) + ' · ' + nuevos.join(' · ');
      elementos.aviso.style.color = D.textSoft;
    }
    return dichos;
  }

  // Voz Dora (2026-12-01): dos oraciones grabadas completas, igual que herramientas/grabar_voz_dora.py (frases_dpf).
  function frasesDpf(r, tipo, resto, hollin) {
    var n = Math.round(hollin);
    return [{ texto: (tipo === 'PARAR' ? 'Atención. ' : '') + movilHablado(r.nombre) + resto, clave: claveMovil(r.nombre) + '|' + tipo },
      { texto: 'Hollín en ' + n + ' por ciento.', clave: 'hollin|' + n }].concat(conteoRegenHablado(r.regenHoy));
  }
  function listaParar(resultados) {
    return resultados.filter(function (r) { var h = hollinDe(r); return h && h.valor >= HOLLIN_PARAR; })
      .sort(function (a, b) { return hollinDe(b).valor - hollinDe(a).valor; });
  }
  function delaCiudad(resultados) {
    return resultados.filter(function (r) { return (!ciudadElegida || r.ciudad === ciudadElegida) && enFiltroGrupos(r.ancestros); });
  }

  // --- Mensaje por ciudad (mismo formato que reporte_regeneracion_ciudades.py) ----------
  function fmtFechaLarga(ms) {
    var p = partesBogota(ms);
    return pad2(p.d) + '-' + MESES[p.m] + '-' + p.a + ' ' + pad2(p.h) + ':' + pad2(p.mi);
  }

  // Mismos grupos que el panel (accionDe): cada vehículo sale UNA sola vez, con su situación y qué hacer.
  var ICONO_GRUPO = { LLAMAR: '🔴 📞', REVISAR: '🟠 🔧', ESPERAR: '🔵 ⏳' };

  function hollinTexto(r) {
    var g = r.regen, h = g && g.hollinActual ? g.hollinActual : r.hollinActual;
    if (!h) return '';
    var antes = g && g.hollinAntes !== null && Math.round(g.hollinAntes) !== Math.round(h.valor) ? Math.round(g.hollinAntes) + ' % → ' : '';
    return ' · hollín ' + antes + Math.round(h.valor) + ' %';
  }

  function situacionTexto(r) {
    var p = [];
    if (r.abierto) p.push('lámpara desde ' + fmtFecha(r.abierto.desde) + ' (' + fmtHoras(r.abierto.horasMotor) + ' h de motor)' +
      (r.estado.codigo === 'PARQUEADO' ? ', parqueado o fuera de servicio' : ''));
    if (r.regen) p.push('regenerando ' + r.regen.tipo.etiqueta.toLowerCase() + ' desde ' + (r.regen.desdeAntes ? 'antes de ' : '') +
      fmtFecha(r.regen.inicio) + ' (' + fmtDuracion(r.regen.minutos / 60) + ')');
    if (umbralPendiente(r)) p.push(textoUmbralRegen(r.umbralRegen).charAt(0).toLowerCase() + textoUmbralRegen(r.umbralRegen).slice(1));
    return p.join(' · ');
  }

  function mensajeCiudad(ciudad, resultados, ahora) {
    var por = listaAtencion(resultados);
    var prox = listaProximos(resultados);
    var L = ['🔧 REGENERACIÓN DPF — ' + ciudad, fmtFechaLarga(ahora), ''], hay = prox.length > 0;
    GRUPOS_ACCION.forEach(function (g) {
      var lista = por[g.codigo];
      if (!lista.length) return;
      hay = true;
      L.push(ICONO_GRUPO[g.codigo] + ' ' + g.titulo.toUpperCase() + ' (' + lista.length + ')');
      lista.forEach(function (r) {
        L.push('• ' + r.nombre + hollinTexto(r) + ' · ' + situacionTexto(r));
        L.push('   ↳ ' + r.accion.texto);
      });
      L.push('');
    });
    if (prox.length) {
      L.push('🟡 PRÓXIMOS — hollín sobre el umbral de su marca, lámpara apagada (' + prox.length + ')');
      prox.forEach(function (r) { L.push('• ' + r.nombre + ' · hollín ' + Math.round(r.hollinActual.valor) + ' % (umbral ' + r.umbralHollin + ' %)'); });
      L.push('');
    }
    if (!hay) { L.push('✅ Sin vehículos para regenerar por ahora.'); L.push(''); }
    L.push('Umbral de "próximo": International ' + HOLLIN_PROXIMO_DEFECTO + ' %, Foton 95 %, Kenworth 100 %. La lámpara se enciende hacia 125 % o más.');
    var sinDato = resultados.filter(function (r) { return !r.hollinActual; }).length;
    if (sinDato) L.push('(' + sinDato + ' de ' + resultados.length + ' vehículos de esta ciudad no reportan hollín: solo se les detecta la lámpara encendida.)');
    return L.join('\n');
  }

  function textoParaCopiar() {
    var ciudades = ciudadElegida ? [ciudadElegida] : Object.keys(datosCache.resultados.reduce(function (m, r) { m[r.ciudad] = true; return m; }, {})).sort();
    return ciudades.map(function (c) {
      return mensajeCiudad(c, datosCache.resultados.filter(function (r) { return r.ciudad === c; }), datosCache.ahora);
    }).join('\n\n--------------------\n\n');
  }

  // --- Panel -----------------------------------------------------------------------------
  var estadoElegido = '';   // '' = cualquiera; LLAMAR, REVISAR, ESPERAR o PROXIMO
  var vista = 'seguimiento';  // 'seguimiento', 'barrido' (v1.29: hollín actual de todos) o 'ficha' (v1.46: un vehículo)
  var busquedaBarrido = '';   // v1.30: texto del buscador del barrido (se conserva entre refrescos)

  // Pastilla de "qué hacer", sólida como en el boceto: rojo = escalar o taller, naranja = avisar, ámbar = en observación.
  var PILDORA_NIVEL = {
    3: { fondo: '#DC2626', texto: '#FFFFFF' },
    2: { fondo: '#F97316', texto: '#1A0A00' },
    1: { fondo: '#F59E0B', texto: '#1F1300' },
    0: { fondo: '#475569', texto: '#F1F5F9' },
    regen: { fondo: '#2563EB', texto: '#FFFFFF' }   // regeneración en curso: no pide acción
  };

  function crearPildoraEstado(estado) {
    var c = PILDORA_NIVEL[estado.tono !== undefined ? estado.tono : estado.nivel] || PILDORA_NIVEL[0];
    return crear('span', {
      display: 'inline-block', padding: '2px 10px', borderRadius: T.radius.pill, fontSize: '0.7rem', fontWeight: '700',
      background: c.fondo, color: c.texto, whiteSpace: 'nowrap'
    }, estado.etiqueta);
  }

  function celdaConEstado(estado) {
    var caja = crear('div', { minWidth: '230px' });
    caja.appendChild(crearPildoraEstado(estado));
    caja.appendChild(crear('div', { fontSize: '0.7rem', color: D.muted, marginTop: '4px', maxWidth: '300px', lineHeight: '1.35' }, estado.texto));
    return caja;
  }
  function celdaEstado(r) { return celdaConEstado(r.estado); }
  function textoCaida(caida) {
    if (caida === null) return '—';
    return caida < 0 ? crear('span', { color: D.naranja }, '↑ ' + Math.round(-caida) + ' pts') : Math.round(caida) + ' pts';
  }

  // Estado de la regeneración + qué hacer con el conductor (en naranja y negrita cuando hay que llamar).
  function celdaEstadoRegen(r) {
    var g = r.regen;
    var caja = celdaConEstado(g.estado);
    if (g.consejo) {
      caja.appendChild(crear('div', {
        fontSize: '0.72rem', fontWeight: '700', marginTop: '4px', maxWidth: '300px', lineHeight: '1.35',
        color: g.llamar ? D.naranja : D.textSoft
      }, g.consejo));
    }
    return caja;
  }

  // Automática o manual, para saber de un vistazo si el conductor ya la hizo a mano.
  var PILDORA_TIPO = {
    AUTOMATICA: { fondo: '#334155', texto: '#E2E8F0' },
    MANUAL: { fondo: '#7C3AED', texto: '#FFFFFF' }
  };
  function celdaTipoRegen(r) {
    var tipo = r.regen.tipo, c = PILDORA_TIPO[tipo.codigo];
    var caja = crear('div');
    caja.appendChild(crear('span', {
      display: 'inline-block', padding: '2px 10px', borderRadius: T.radius.pill, fontSize: '0.7rem', fontWeight: '700',
      background: c.fondo, color: c.texto, whiteSpace: 'nowrap'
    }, tipo.etiqueta));
    if (tipo.codigo === 'MANUAL') {
      caja.appendChild(crear('div', { fontSize: '0.7rem', color: D.muted, marginTop: '4px', whiteSpace: 'nowrap' },
        'activó ' + fmtFecha(tipo.primera) + (tipo.veces > 1 ? ' (' + tipo.veces + ' veces)' : '')));
    }
    if (r.regen.llamar) {
      caja.appendChild(crear('span', {
        display: 'inline-block', marginTop: '4px', padding: '2px 10px', borderRadius: T.radius.pill, fontSize: '0.68rem', fontWeight: '700',
        background: PILDORA_NIVEL[2].fondo, color: PILDORA_NIVEL[2].texto, whiteSpace: 'nowrap'
      }, 'Pedir manual'));
    }
    return caja;
  }

  var temporizadorAviso = null;
  function mostrarAviso(texto) {
    if (!elementos.aviso) return;
    elementos.aviso.textContent = texto;
    elementos.aviso.style.color = D.verde;
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(function () { elementos.aviso.textContent = ''; }, 8000);
  }

  // Botón de la columna Acción: copia la imagen del expediente de ese vehículo para pegarla en WhatsApp.
  function botonImagenWhatsapp(r) {
    var b = crear('button', {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', cursor: 'pointer',
      borderRadius: '6px', color: D.whatsapp, background: 'rgba(37,211,102,0.10)', border: '1px solid rgba(37,211,102,0.4)',
      transition: 'background 0.15s'
    });
    b.type = 'button';
    b.title = 'Copiar la imagen de ' + r.nombre + ' para WhatsApp';
    b.setAttribute('aria-label', b.title);
    b.appendChild(crearIcono('chat', '17px'));
    b.addEventListener('mouseenter', function () { if (!b.disabled) b.style.background = 'rgba(37,211,102,0.22)'; });
    b.addEventListener('mouseleave', function () { b.style.background = 'rgba(37,211,102,0.10)'; });
    b.addEventListener('click', function (e) {
      e.stopPropagation();   // la fila entera abre el expediente: este botón solo copia la imagen
      if (b.disabled) return;
      b.disabled = true; b.style.opacity = '0.5';
      copiarImagenExpediente(modeloExpediente(r), function (t) { mostrarAviso(r.nombre + ': ' + t); }).then(function () {
        b.disabled = false; b.style.opacity = '1';
      });
    });
    return b;
  }

  // Tabla oscura con encabezados ordenables. columnas: [{titulo, valor(fila)->texto|Node, alinear, orden(fila),
  // colorTitulo, fondo (tinte de la columna)}]. opciones: {alClicFila, estiloFila(fila)->{fondo, hover, borde}}.
  function crearTablaOscura(columnas, filas, opciones) {
    var envoltorio = crear('div', { overflowX: 'auto' });
    var tabla = crear('table', { width: '100%', borderCollapse: 'separate', borderSpacing: '0', fontSize: '0.8rem', fontFamily: T.font });
    var filaCabecera = crear('tr');
    var cuerpo = crear('tbody');
    var orden = { col: -1, asc: true };
    var cabeceras = [];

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
      cabeceras.forEach(function (th, i) {
        th.textContent = columnas[i].titulo + (orden.col === i ? (orden.asc ? ' ▲' : ' ▼') : '');
        th.setAttribute('aria-sort', orden.col === i ? (orden.asc ? 'ascending' : 'descending') : 'none');
      });
      lista.forEach(function (fila) {
        var est = (opciones.estiloFila && opciones.estiloFila(fila)) || {};
        var tr = crear('tr', { background: est.fondo || 'transparent', cursor: opciones.alClicFila ? 'pointer' : 'default', transition: 'background 0.15s' });
        if (opciones.alClicFila) tr.addEventListener('click', function () { opciones.alClicFila(fila); });
        tr.addEventListener('mouseenter', function () { tr.style.background = est.hover || 'rgba(0,208,132,0.06)'; });
        tr.addEventListener('mouseleave', function () { tr.style.background = est.fondo || 'transparent'; });
        columnas.forEach(function (col, i) {
          var td = crear('td', {
            padding: '10px 12px', color: D.text, textAlign: col.alinear || 'left', verticalAlign: 'top',
            borderBottom: '1px solid ' + D.borde2, background: col.fondo || 'transparent'
          });
          if (i === 0 && est.borde) td.style.borderLeft = '3px solid ' + est.borde;
          var v = col.valor(fila);
          if (v && v.nodeType) td.appendChild(v); else td.textContent = (v === null || v === undefined) ? '' : String(v);
          tr.appendChild(td);
        });
        cuerpo.appendChild(tr);
      });
    }

    columnas.forEach(function (col, i) {
      var th = crear('th', {
        padding: '9px 12px', textAlign: col.alinear || 'left', fontSize: '0.66rem', fontWeight: '700', textTransform: 'uppercase',
        letterSpacing: '0.05em', whiteSpace: 'nowrap', background: D.panelSoft, borderBottom: '1px solid ' + D.border,
        color: col.colorTitulo || D.muted, cursor: col.orden ? 'pointer' : 'default'
      });
      if (col.orden) th.addEventListener('click', function () {
        orden = { col: i, asc: orden.col === i ? !orden.asc : true };
        pintar();
      });
      cabeceras.push(th);
      filaCabecera.appendChild(th);
    });
    var cab = crear('thead');
    cab.appendChild(filaCabecera);
    tabla.appendChild(cab);
    tabla.appendChild(cuerpo);
    envoltorio.appendChild(tabla);
    pintar();
    return envoltorio;
  }

  // Panel con cabecera (punto de color + título + detalle) y una acción opcional a la derecha.
  function seccionPanel(color, titulo, detalle, subtitulo, accion) {
    var panel = crear('div', { background: D.panel, border: '1px solid ' + D.border, borderRadius: '10px', marginBottom: '16px', overflow: 'hidden', boxShadow: '0 4px 18px rgba(0,0,0,0.25)' });
    var cab = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '14px 16px 12px 16px',
      borderBottom: '1px solid ' + D.borde2
    });
    var izq = crear('div');
    var fila = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' });
    fila.appendChild(crear('span', { width: '14px', height: '14px', borderRadius: '50%', background: color, boxShadow: '0 0 10px ' + color, display: 'inline-block' }));
    fila.appendChild(crear('h3', { margin: '0', fontSize: '1.1rem', fontWeight: '800', color: color, textTransform: 'uppercase', letterSpacing: '0.01em' }, titulo));
    fila.appendChild(crear('span', { fontSize: '1.05rem', color: D.textSoft }, detalle));
    izq.appendChild(fila);
    if (subtitulo) izq.appendChild(crear('div', { fontSize: '0.72rem', color: D.muted, marginTop: '4px' }, subtitulo));
    cab.appendChild(izq);
    if (accion) cab.appendChild(accion);
    panel.appendChild(cab);
    return panel;
  }

  function mensajeVacio(texto) {
    return crear('div', { padding: '20px 16px', color: D.muted, fontSize: '0.84rem' }, texto);
  }

  function sustantivo(n, singular, plural) { return n + ' ' + (n === 1 ? singular : plural); }

  // --- Un veredicto por vehículo ----------------------------------------------------------------
  // Lámpara encendida y regeneración se juntan en UNA fila: el vehículo cae en un solo grupo según lo que hay que hacer.
  var GRUPOS_ACCION = [
    { codigo: 'LLAMAR', titulo: 'Llamar ya', unidad: 'por contactar', color: D.rojo, fondo: 'rgba(255,77,79,0.12)', hover: 'rgba(255,77,79,0.20)',
      ayuda: 'Hay que llamar al conductor o escalar con el supervisor ahora. Clic en una fila para abrir el expediente.' },
    { codigo: 'REVISAR', titulo: 'Revisar el vehículo', unidad: 'por revisar', color: D.naranja, fondo: 'rgba(251,146,60,0.12)', hover: 'rgba(251,146,60,0.20)',
      ayuda: 'La regeneración no está resolviendo el hollín o la lámpara sigue encendida tras la manual: conviene revisión o taller.' },
    { codigo: 'ESPERAR', titulo: 'Esperar y volver a mirar', unidad: 'en espera', color: D.azul, fondo: 'rgba(78,168,255,0.06)', hover: 'rgba(78,168,255,0.14)',
      ayuda: 'Regenerando o con la lámpara recién encendida: todavía no piden acción.' }
  ];

  // Devuelve { grupo, estado, texto }: el grupo, la pastilla y la frase de lo que hay que hacer con ese vehículo.
  function accionDe(r) {
    var L = r.abierto ? r.estado : null, G = r.regen || null;
    if (G && G.llamar) return { grupo: 'LLAMAR', estado: G.estado, texto: G.consejo };
    if (L && (L.codigo === 'AVISAR' || L.codigo === 'ESCALADO')) return { grupo: 'LLAMAR', estado: L, texto: L.texto };
    if (G && (G.estado.codigo === 'VALIDAR' || G.estado.codigo === 'ATENCION' || G.estado.codigo === 'PROLONGADA')) return { grupo: 'REVISAR', estado: G.estado, texto: G.consejo };
    if (L && (L.codigo === 'TALLER' || L.codigo === 'NO_ARRANCO')) return { grupo: 'REVISAR', estado: L, texto: L.texto };
    // v1.56: umbral 1 h sobre 100 % = pedir la regeneración estacionada hoy. No si ya está regenerando (testigo 1, con lecturas).
    if (umbralPendiente(r) && !(G && G.testigo === 1 && G.estado.codigo !== 'SIN_LECTURAS')) {
      return { grupo: 'LLAMAR', estado: ESTADO_UMBRAL, texto: textoUmbralRegen(r.umbralRegen) + '. Pedir hoy una regeneración estacionada al terminar el turno.' };
    }
    // Con el testigo mudo manda la lámpara (si la hay); si no, lo que diga la regeneración.
    if (G && (G.estado.codigo !== 'SIN_LECTURAS' || !L)) return { grupo: 'ESPERAR', estado: G.estado, texto: G.consejo || G.estado.texto };
    return { grupo: 'ESPERAR', estado: L, texto: L.texto };
  }

  function listaAtencion(resultados) {
    var por = { LLAMAR: [], REVISAR: [], ESPERAR: [] };
    resultados.filter(function (r) { return r.abierto || r.regen || umbralPendiente(r); }).forEach(function (r) {
      r.accion = accionDe(r);
      por[r.accion.grupo].push(r);
    });
    function nivel(r) { return Math.max(r.abierto ? r.estado.nivel : 0, r.regen ? r.regen.estado.nivel : 0, r.accion.estado === ESTADO_UMBRAL ? ESTADO_UMBRAL.nivel : 0); }
    function hollin(r) { var h = r.regen && r.regen.hollinActual ? r.regen.hollinActual : r.hollinActual; return h ? h.valor : 0; }
    Object.keys(por).forEach(function (k) { por[k].sort(function (a, b) { return (nivel(b) - nivel(a)) || (hollin(b) - hollin(a)); }); });
    return por;
  }

  // Qué hacer: pastilla + la frase de acción en lenguaje claro.
  function celdaAccion(r) {
    var caja = crear('div', { minWidth: '250px' });
    caja.appendChild(crearPildoraEstado(r.accion.estado));
    caja.appendChild(crear('div', { fontSize: '0.8rem', fontWeight: '600', color: D.text, marginTop: '5px', maxWidth: '340px', lineHeight: '1.4' }, r.accion.texto));
    return caja;
  }

  // Estado de la lámpara DPF del tablero cuando no hay episodio abierto (v1.17): apagada, última lectura encendida o sin dato.
  function textoLamparaCerrada(r) {
    var u = r.lamparaUltima;
    if (!u) return 'Lámpara DPF del tablero: sin dato en ' + DIAS_HISTORIA_LAMPARA + ' días';
    return 'Lámpara DPF del tablero: ' + (u[1] >= 1 ? 'última lectura encendida' : 'apagada') + ' (lectura ' + fmtFecha(u[0]) + ')';
  }

  // Situación: los hechos del vehículo (lámpara, regeneración, motor y botón), una línea cada uno.
  function celdaSituacion(r) {
    var caja = crear('div', { fontSize: '0.74rem', color: D.textSoft, lineHeight: '1.5', minWidth: '210px' });
    if (r.abierto) {
      caja.appendChild(crear('div', { color: D.rojoTxt }, 'Lámpara DPF encendida desde ' + fmtFecha(r.abierto.desde) + ' · ' + fmtHoras(r.abierto.horasMotor) + ' h de motor' +
        (r.abierto.interruptorDesde !== null ? ' · manual activada ' + fmtFecha(r.abierto.interruptorDesde) : '')));
    } else {
      caja.appendChild(crear('div', {}, textoLamparaCerrada(r)));
    }
    if (r.regen) {
      var g = r.regen;
      caja.appendChild(crear('div', {}, 'Regeneración ' + g.tipo.etiqueta.toLowerCase() + ' desde ' + (g.desdeAntes ? 'antes del ' : '') + fmtFecha(g.inicio) +
        ' · ' + (g.desdeAntes ? '≥ ' : '') + fmtDuracion(g.minutos / 60) + ' · última lectura hace ' + fmtMinutos(g.edad)));
      if (g.motorApagado !== null) caja.appendChild(crear('div', { color: '#FAAD14' }, 'Motor apagado desde ' + fmtFecha(g.motorApagado) + ': la regeneración quedó cortada'));
    }
    if (r.umbralRegen && r.umbralRegen.desde !== null) caja.appendChild(crear('div', { color: umbralPendiente(r) ? D.naranja : D.textSoft }, textoUmbralRegen(r.umbralRegen)));
    var b = r.boton;
    caja.appendChild(crear('div', { color: !b ? D.muted : b.estado.codigo === 'REGENERO' ? D.verde : b.estado.codigo === 'NO_REGENERO' ? D.rojoTxt : D.textSoft },
      b ? 'Botón oprimido ' + fmtFecha(b.t) + ' → ' + b.estado.etiqueta.toLowerCase() : 'Botón manual sin oprimir en ' + HORAS_BOTON + ' h'));
    return caja;
  }

  // Todos los vehículos donde se oprimió el botón: responde "le dije al conductor, ¿lo hizo y sirvió?".
  function seccionBoton(lista) {
    var panel = seccionPanel(D.verde, 'Botón de regeneración oprimido', '(últimas ' + HORAS_BOTON + ' h · ' + sustantivo(lista.length, 'vehículo', 'vehículos') + ')',
      'Si un vehículo al que se le pidió la manual no aparece aquí, el conductor no oprimió el botón.');
    if (!lista.length) { panel.appendChild(mensajeVacio('Nadie oprimió el botón de regeneración en las últimas ' + HORAS_BOTON + ' h.')); return panel; }
    panel.appendChild(crearTablaOscura([
      { titulo: 'Vehículo', valor: celdaVehiculo, orden: function (r) { return r.nombre; } },
      { titulo: 'Ciudad', valor: function (r) { return r.ciudad; }, orden: function (r) { return r.ciudad; } },
      { titulo: 'Oprimido', valor: function (r) { return fmtFecha(r.boton.t) + (r.boton.veces > 1 ? ' (' + r.boton.veces + ' veces)' : ''); }, orden: function (r) { return r.boton.t; } },
      { titulo: 'Resultado', valor: function (r) { return celdaConEstado(r.boton.estado); } },
      {
        titulo: 'Hollín', alinear: 'right', valor: function (r) {
          var b = r.boton;
          return (b.antes !== null ? Math.round(b.antes) + ' %' : '?') + ' → ' + (b.despues !== null ? Math.round(b.despues) + ' %' : '?') +
            (b.volvio ? ' → ' + Math.round(b.volvio.valor) + ' % ahora' : '');
        }
      }
    ], lista, { alClicFila: abrirExpediente }));
    return panel;
  }

  // Hollín con su tendencia: sube = rojo, baja = verde.
  function celdaHollin(r) {
    var g = r.regen, h = g && g.hollinActual ? g.hollinActual : r.hollinActual;
    if (!h) return '—';
    if (g && g.rebote) {
      var subio = Math.round(h.valor - g.rebote.valor);
      var c = crear('div');
      c.appendChild(crear('b', { fontSize: '0.9rem', color: D.rojoTxt }, Math.round(g.rebote.valor) + ' % → ' + Math.round(h.valor) + ' %'));
      c.appendChild(crear('div', { fontSize: '0.7rem', color: D.rojoTxt }, '▲ subió ' + subio + ' pts desde ' + fmtFecha(g.rebote.t)));
      return c;
    }
    var antes = g && g.hollinAntes !== null && Math.round(g.hollinAntes) !== Math.round(h.valor) ? g.hollinAntes : null;
    var caja = crear('div');
    caja.appendChild(crear('b', { fontSize: '0.9rem', color: antes === null ? D.text : (h.valor > antes ? D.rojoTxt : D.verde) },
      (antes !== null ? Math.round(antes) + ' % → ' : '') + Math.round(h.valor) + ' %'));
    if (antes !== null) caja.appendChild(crear('div', { fontSize: '0.7rem', color: h.valor > antes ? D.rojoTxt : D.verde },
      (h.valor > antes ? '▲ subió ' : '▼ bajó ') + Math.abs(Math.round(h.valor - antes)) + ' pts'));
    if (g && g.hollinPico !== null) caja.appendChild(crear('div', { fontSize: '0.7rem', color: D.verde },
      '▼ pico ' + Math.round(g.hollinPico) + ' %, ya bajó ' + Math.round(g.hollinPico - h.valor) + ' pts'));
    return caja;
  }

  function seccionAccion(grupo, lista) {
    var panel = seccionPanel(grupo.color, grupo.titulo, '(' + lista.length + ' ' + grupo.unidad + ')', grupo.ayuda);
    panel.appendChild(crearTablaOscura([
      { titulo: 'Vehículo', valor: celdaVehiculo, orden: function (r) { return r.nombre; } },
      { titulo: 'Ciudad', valor: function (r) { return r.ciudad; }, orden: function (r) { return r.ciudad; } },
      { titulo: 'Qué hacer', valor: celdaAccion },
      { titulo: 'Situación', valor: celdaSituacion },
      { titulo: 'Hollín', alinear: 'right', valor: celdaHollin },
      { titulo: 'Acción', alinear: 'center', valor: botonImagenWhatsapp }
    ], lista, {
      alClicFila: abrirExpediente,
      estiloFila: function () { return { fondo: grupo.fondo, hover: grupo.hover, borde: grupo.color }; }
    }));
    return panel;
  }

  // Reglas que usa el tablero, tomadas de las mismas constantes que la lógica (no se repiten a mano).
  function lineasReglas() {
    function marca(m) { return m.charAt(0).toUpperCase() + m.slice(1); }
    return [
      '"Próximo": hollín por encima del umbral de la marca con la lámpara apagada. Umbral por defecto (International y demás): ' + HOLLIN_PROXIMO_DEFECTO + ' %; ' +
        UMBRAL_HOLLIN_POR_MARCA.map(function (m) { return marca(m[0]) + ' ' + m[1] + ' %'; }).join(', ') + '.',
      'La lámpara se enciende hacia ' + HOLLIN_LAMPARA_APROX + ' % o más: con estos umbrales hay horas de adelanto para regenerar sin esperar el aviso.',
      '"Regeneración pendiente" (Llamar ya): el umbral de regeneración del motor lleva ' + UMBRAL_REGEN_HORAS + ' h sobre ' + UMBRAL_REGEN_NIVEL +
        ' % (cada lectura cuenta hasta la siguiente, máximo ' + UMBRAL_REGEN_DT_MAX_MIN + ' min). Pedir ese día una regeneración estacionada; no se pide si ya está regenerando.',
      'Lámpara encendida: avisar al conductor a las ' + UMBRAL_HORAS_ALERTA_CONDUCTOR + ' h de motor encendido, escalar a las ' + UMBRAL_HORAS_ESCALADO_CONDUCTOR +
        ' h, y llevar a taller a las ' + UMBRAL_HORAS_ALERTA_TALLER + ' h de haber activado el interruptor sin que la lámpara se apague.',
      'Manual o automática: manual = el interruptor manual se vio activado desde 30 min antes del inicio hasta ahora; automática = no se vio. El interruptor se registra por eventos, así que una pulsación muy corta podría no quedar registrada.',
      'Cuándo pedir la manual (solo si es automática): "Validar el sistema" = hollín de ' + REGEN_HOLLIN_VALIDAR + ' % o más; "Atención" = hollín de ' + REGEN_HOLLIN_ATENCION +
        ' % o más que a los ' + REGEN_ATENCION_MIN + ' min no ha bajado ' + REGEN_CAIDA_MIN_PP + ' puntos. Calibrado con 30 días de la flota: con hollín de 60 % o más la automática suele resolver sola, por eso se espera; la lámpara se enciende hacia 125-145 %.',
      'En regeneración: el testigo de regeneración activa está encendido ahora. Más de ' + REGEN_PROLONGADA_H + ' h seguidas se marca "prolongada" (conviene revisar el vehículo). Mientras regenera no figura como "próximo".',
      'Testigo "necesaria" ("Pendiente"): el testigo de regeneración tiene dos valores activos. 1 = regenerando; 2 = el motor pide la regeneración pero no la ejecuta (norma J1939, SPN 3700). Medido en 4 días de la flota: con 1 el hollín baja en 1 de cada 3 lecturas; con 2 casi no baja. Con ' + REGEN_MANUALES_SIN_EFECTO + ' o más manuales sin que baje el hollín se recomienda taller. Hollín de 199 % o más en lecturas seguidas = tope del sensor (filtro saturado o sensor pegado).',
      'Solo se leen las últimas ' + HORAS_HOLLIN_RECIENTE + ' h de hollín y ' + DIAS_HISTORIA_LAMPARA + ' días de lámpara. Una lectura de hollín de ' + HOLLIN_MAX_VALIDO + ' % o más se descarta solo si está aislada (si se repite en lecturas seguidas se toma como real).'
    ];
  }

  function seccionProximos(lista) {
    var panelReglas = crear('div', { display: 'none', padding: '12px 16px', background: D.panelAlt, borderBottom: '1px solid ' + D.borde2 });
    lineasReglas().forEach(function (linea) {
      panelReglas.appendChild(crear('p', { margin: '0 0 6px 0', fontSize: '0.78rem', color: D.textSoft, lineHeight: '1.45' }, linea));
    });
    var enlace = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'transparent', border: 'none', cursor: 'pointer',
      color: D.azul, fontFamily: T.font, fontSize: '0.8rem', padding: '4px 0'
    });
    enlace.type = 'button';
    enlace.setAttribute('aria-expanded', 'false');
    enlace.appendChild(crearIcono('info', '15px'));
    enlace.appendChild(crear('span', {}, 'Ver reglas de umbral'));
    enlace.addEventListener('click', function () {
      var abierto = panelReglas.style.display === 'none';
      panelReglas.style.display = abierto ? 'block' : 'none';
      enlace.setAttribute('aria-expanded', abierto ? 'true' : 'false');
    });

    var panel = seccionPanel(D.amarillo, 'Próximos al umbral',
      '(' + sustantivo(lista.length, 'vehículo preventivo', 'vehículos preventivos') + ')', null, enlace);
    panel.appendChild(panelReglas);
    if (!lista.length) { panel.appendChild(mensajeVacio('Ningún vehículo cerca del umbral.')); return panel; }

    panel.appendChild(crearTablaOscura([
      { titulo: 'Vehículo', valor: celdaVehiculo, orden: function (r) { return r.nombre; } },
      { titulo: 'Ciudad', valor: function (r) { return r.ciudad; }, orden: function (r) { return r.ciudad; } },
      { titulo: 'Marca', valor: function (r) { return r.marca; } },
      {
        titulo: 'Hollín', alinear: 'right', valor: function (r) { return crear('b', { color: D.amarillo }, Math.round(r.hollinActual.valor) + ' %'); },
        orden: function (r) { return r.hollinActual.valor; }
      },
      { titulo: 'Umbral', alinear: 'right', valor: function (r) { return crear('span', { color: D.amarillo }, r.umbralHollin + ' %'); } },
      { titulo: 'Leído', valor: function (r) { return fmtFecha(r.hollinActual.t); }, orden: function (r) { return r.hollinActual.t; } },
      { titulo: 'Acción', alinear: 'center', valor: botonImagenWhatsapp }
    ], lista, { alClicFila: abrirExpediente }));
    return panel;
  }

  // Aviso de vehículos que este tablero no puede vigilar, con el listado desplegable.
  function avisoSinSenal(sinSenal) {
    var caja = crear('div', { background: D.panel, border: '1px solid ' + D.border, borderRadius: '10px', marginBottom: '16px', overflow: 'hidden', boxShadow: '0 4px 18px rgba(0,0,0,0.25)' });
    var fila = crear('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '12px 16px' });
    var texto = crear('div', { display: 'flex', alignItems: 'center', gap: '12px', color: D.textSoft, fontSize: '0.9rem' });
    texto.appendChild(crearIcono('alerta', '20px', D.amarillo));
    texto.appendChild(crear('span', {}, 'Hay ' + sustantivo(sinSenal.length, 'vehículo que no reportó', 'vehículos que no reportaron') + ' hollín en las últimas ' +
      HORAS_HOLLIN_RECIENTE + ' h ni lámpara DPF en ' + DIAS_HISTORIA_LAMPARA + ' días (sin señal o parqueados): el tablero no puede vigilarlos.'));
    fila.appendChild(texto);

    var boton = crear('button', {
      padding: '7px 14px', borderRadius: '6px', cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem',
      background: 'transparent', color: D.azul, border: '1px solid rgba(78,168,255,0.5)'
    }, 'Ver listado de placas');
    boton.type = 'button';
    boton.setAttribute('aria-expanded', 'false');
    fila.appendChild(boton);
    caja.appendChild(fila);

    var lista = crear('div', { display: 'none', padding: '4px 16px 14px 16px', borderTop: '1px solid ' + D.borde2 });
    var porCiudad = {};
    sinSenal.forEach(function (r) { (porCiudad[r.ciudad] = porCiudad[r.ciudad] || []).push(r.nombre); });
    Object.keys(porCiudad).sort().forEach(function (ciudad) {
      lista.appendChild(crear('div', { fontSize: '0.7rem', fontWeight: '700', color: D.muted, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '12px 0 6px 0' },
        ciudad + ' (' + porCiudad[ciudad].length + ')'));
      var chips = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
      porCiudad[ciudad].sort().forEach(function (nombre) {
        chips.appendChild(crear('span', { padding: '3px 10px', borderRadius: T.radius.pill, fontSize: '0.75rem', color: D.textSoft, background: D.panelSoft, border: '1px solid ' + D.border }, nombre));
      });
      lista.appendChild(chips);
    });
    caja.appendChild(lista);
    boton.addEventListener('click', function () {
      var abierto = lista.style.display === 'none';
      lista.style.display = abierto ? 'block' : 'none';
      boton.setAttribute('aria-expanded', abierto ? 'true' : 'false');
      boton.textContent = abierto ? 'Ocultar listado' : 'Ver listado de placas';
    });
    return caja;
  }

  // --- Barrido: hollín actual de TODOS los vehículos (v1.29) ----------------------------------------
  // Pedido del usuario: "mirar el porcentaje actual de todos los vehículos como para hacer un barrido". Usa los datos
  // ya cargados (no consulta más a Geotab). Hollín actual = el mismo que usa el tablero (durante una regeneración, el de
  // la regeneración); sin lectura válida en las últimas HORAS_HOLLIN_RECIENTE h se muestra "—", no se inventa.
  var BARRIDO_LECTURA_VIEJA_H = 6;   // lectura más vieja que esto: probablemente parqueado; se marca en ámbar
  function hollinDe(r) { return r.regen && r.regen.hollinActual ? r.regen.hollinActual : r.hollinActual; }
  function nivelBarrido(r) {
    var h = hollinDe(r);
    if (!h) return { codigo: 'SIN', etiqueta: 'Sin lectura', color: D.faint };
    if (h.valor >= HOLLIN_LAMPARA_APROX) return { codigo: 'ALTO', etiqueta: 'Zona de lámpara', color: D.rojo };
    if (h.valor >= r.umbralHollin) return { codigo: 'UMBRAL', etiqueta: 'Sobre el umbral', color: D.amarillo };
    return { codigo: 'BAJO', etiqueta: 'Bajo el umbral', color: D.verde };
  }
  function celdaBarraHollin(r) {
    var h = hollinDe(r);
    if (!h) return crear('span', { color: D.faint }, '—');
    var n = nivelBarrido(r), tope = 200;
    var caja = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'flex-end' });
    caja.appendChild(crear('b', { fontSize: '0.95rem', color: n.color, minWidth: '52px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }, Math.round(h.valor) + ' %'));
    var pista = crear('div', { position: 'relative', width: '140px', height: '8px', borderRadius: '4px', background: D.border, flex: 'none' });
    pista.appendChild(crear('div', { position: 'absolute', left: '0', top: '0', bottom: '0', borderRadius: '4px', background: n.color, width: Math.min(100, h.valor / tope * 100) + '%' }));
    var marca = crear('div', { position: 'absolute', top: '-3px', bottom: '-3px', width: '2px', background: '#FFFFFF', left: Math.min(100, r.umbralHollin / tope * 100) + '%' });
    marca.title = 'Umbral de la marca: ' + r.umbralHollin + ' %';
    pista.appendChild(marca);
    caja.appendChild(pista);
    return caja;
  }
  function celdaLecturaBarrido(r) {
    var h = hollinDe(r);
    if (!h) return crear('span', { color: D.faint }, r.tieneHollin ? 'sin lectura válida en ' + HORAS_HOLLIN_RECIENTE + ' h' : 'no reporta hollín');
    var horas = (datosCache.ahora - h.t) / MS_HORA, vieja = horas > BARRIDO_LECTURA_VIEJA_H;
    var caja = crear('div');
    caja.appendChild(crear('div', {}, fmtFecha(h.t)));
    // v1.69: con el motor encendido no es "parqueado": el hollín dejó de llegar (1149, 22-12: 10 h andando sin hollín).
    var encendido = r.ignicionUltima && r.ignicionUltima[1] === 1;
    caja.appendChild(crear('div', { fontSize: '0.7rem', color: vieja ? D.amarillo : D.muted }, 'hace ' + fmtMinutos(horas * 60) +
      (vieja ? (encendido ? ' · motor encendido, hollín sin reportar' : ' · ¿parqueado?') : '')));
    return caja;
  }
  function celdaEstadoBarrido(r) {
    if (r.abierto || r.regen || umbralPendiente(r)) return crearPildoraEstado(accionDe(r).estado);
    if (r.proximo) return crear('span', { display: 'inline-block', padding: '2px 10px', borderRadius: T.radius.pill, fontSize: '0.7rem', fontWeight: '700', background: '#FACC15', color: '#1F1300' }, 'Próximo');
    return crear('span', { color: D.faint, fontSize: '0.75rem' }, '—');
  }
  function seccionBarrido(resultados) {
    var lista = resultados.slice().sort(function (a, b) {
      var ha = hollinDe(a), hb = hollinDe(b);
      if (!ha || !hb) return ha ? -1 : hb ? 1 : (a.nombre < b.nombre ? -1 : 1);
      return hb.valor - ha.valor;
    });
    var cuenta = { ALTO: 0, UMBRAL: 0, BAJO: 0, SIN: 0 };
    lista.forEach(function (r) { cuenta[nivelBarrido(r).codigo]++; });
    var panel = seccionPanel(D.azul, 'Barrido de hollín', '(' + sustantivo(lista.length, 'vehículo', 'vehículos') + ')',
      'Hollín actual de cada vehículo, de mayor a menor. La raya blanca de la barra es el umbral de su marca. Clic en una fila con lectura para ver su expediente.');
    var resumen = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px', padding: '14px 16px', borderBottom: '1px solid ' + D.borde2 });
    [['ALTO', 'Zona de lámpara (≥ ' + HOLLIN_LAMPARA_APROX + ' %)', 'rojo', 'llama', D.rojoTxt], ['UMBRAL', 'Sobre el umbral de la marca', 'amarillo', 'alerta', D.amarillo],
      ['BAJO', 'Bajo el umbral', 'verde', 'ok', D.verde], ['SIN', 'Sin lectura en ' + HORAS_HOLLIN_RECIENTE + ' h', 'gris', 'reloj', null]].forEach(function (c) {
      resumen.appendChild(kpi(String(cuenta[c[0]]), c[1], c[2], c[3], c[4]));
    });
    panel.appendChild(resumen);

    // v1.30: buscador por móvil o placa (el nombre del vehículo es "móvil-placa"). Solo se repinta la tabla, así el
    // campo no pierde el foco mientras se escribe; lo escrito se conserva en busquedaBarrido entre refrescos.
    var barra = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', borderBottom: '1px solid ' + D.borde2, flexWrap: 'wrap' });
    var buscador = crear('input', {
      padding: '8px 12px', background: D.panelSoft, border: '1px solid ' + (busquedaBarrido ? D.verde : D.border), borderRadius: '8px', boxShadow: '0 2px 10px rgba(0,0,0,0.25)', fontSize: '0.86rem',
      fontFamily: T.font, color: D.text, outline: 'none', colorScheme: 'dark', width: '260px', maxWidth: '100%'
    });
    buscador.type = 'search';
    buscador.placeholder = 'Buscar móvil o placa…';
    buscador.setAttribute('aria-label', 'Buscar móvil o placa');
    buscador.id = 'buscadorBarrido';
    buscador.value = busquedaBarrido;
    var conteo = crear('span', { fontSize: '0.78rem', color: D.muted });
    barra.appendChild(buscador);
    barra.appendChild(conteo);
    panel.appendChild(barra);
    var zonaTabla = crear('div');
    panel.appendChild(zonaTabla);

    function normalizar(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    function pintarTablaBarrido() {
      var q = normalizar(busquedaBarrido);
      var visibles = q ? lista.filter(function (r) { return normalizar(r.nombre).indexOf(q) !== -1; }) : lista;
      conteo.textContent = q ? visibles.length + ' de ' + lista.length : '';
      buscador.style.borderColor = q ? D.verde : D.border;
      vaciar(zonaTabla);
      if (!visibles.length) { zonaTabla.appendChild(mensajeVacio('Ningún vehículo coincide con "' + busquedaBarrido + '".')); return; }
      zonaTabla.appendChild(crearTablaOscura([
        { titulo: 'Vehículo', valor: celdaVehiculo, orden: function (r) { return r.nombre; } },
        { titulo: 'Ciudad', valor: function (r) { return r.ciudad; }, orden: function (r) { return r.ciudad; } },
        { titulo: 'Marca', valor: function (r) { return r.marca; }, orden: function (r) { return r.marca; } },
        { titulo: 'Hollín actual', alinear: 'right', valor: celdaBarraHollin, orden: function (r) { var h = hollinDe(r); return h ? -h.valor : null; } },
        { titulo: 'Umbral', alinear: 'right', valor: function (r) { return r.umbralHollin + ' %'; } },
        { titulo: 'Lectura', valor: celdaLecturaBarrido, orden: function (r) { var h = hollinDe(r); return h ? -h.t : null; } },
        { titulo: 'Estado', valor: celdaEstadoBarrido }
      ], visibles, {
        alClicFila: function (r) { if (r.abierto || r.regen || r.hollinActual) abrirExpediente(r); },
        estiloFila: function (r) { var n = nivelBarrido(r); return n.codigo === 'ALTO' ? { fondo: 'rgba(255,77,79,0.08)', hover: 'rgba(255,77,79,0.16)', borde: D.rojo } : null; }
      }));
    }
    buscador.addEventListener('input', function () { busquedaBarrido = buscador.value; pintarTablaBarrido(); });
    pintarTablaBarrido();
    return panel;
  }

  // v1.31: "Parar el vehículo" — hollín de HOLLIN_PARAR o más. Va arriba de todo en Seguimiento.
  function seccionParar(lista) {
    var panel = seccionPanel(D.rojo, 'Parar el vehículo', '(' + sustantivo(lista.length, 'vehículo', 'vehículos') + ')',
      'Hollín de ' + HOLLIN_PARAR + ' % o más (dos lecturas seguidas): el filtro de partículas está muy cargado y hay que detener el carro. ' +
      'Si la lectura es vieja, el carro puede estar parqueado: detenerlo antes de que vuelva a operar.');
    aplicarEstilo(panel, { border: '1.5px solid ' + D.rojo, boxShadow: '0 0 18px rgba(255,77,79,0.25), inset 0 1px 0 rgba(255,255,255,0.04)' });
    panel.appendChild(crearTablaOscura([
      { titulo: 'Vehículo', valor: celdaVehiculo, orden: function (r) { return r.nombre; } },
      { titulo: 'Ciudad', valor: function (r) { return r.ciudad; }, orden: function (r) { return r.ciudad; } },
      { titulo: 'Hollín actual', alinear: 'right', valor: celdaBarraHollin, orden: function (r) { return -hollinDe(r).valor; } },
      { titulo: 'Lectura', valor: celdaLecturaBarrido, orden: function (r) { return -hollinDe(r).t; } },
      { titulo: 'Estado', valor: celdaEstadoBarrido },
      { titulo: 'Acción', alinear: 'center', valor: botonImagenWhatsapp }
    ], lista, {
      alClicFila: abrirExpediente,
      estiloFila: function () { return { fondo: 'rgba(255,77,79,0.10)', hover: 'rgba(255,77,79,0.18)', borde: D.rojo }; }
    }));
    return panel;
  }

  // Pestañas: Seguimiento (lo de siempre) y Barrido (todos los vehículos).
  function pintarPestanas() {
    var cont = vaciar(elementos.pestanas);
    var total = delaCiudad(datosCache ? datosCache.resultados : []).length;
    var nParar = datosCache ? listaParar(delaCiudad(datosCache.resultados)).length : 0;
    [['seguimiento', 'Seguimiento' + (nParar ? ' · 🛑 ' + nParar + ' para parar' : '')], ['barrido', 'Barrido de hollín' + (datosCache ? ' (' + total + ')' : '')],
      ['ficha', 'Ficha del vehículo' + (ficha.soloAvisos ? ' · 🔈 solo este' : '')]].forEach(function (p) {
      var activa = vista === p[0];
      var b = crear('button', {
        padding: '10px 18px', background: 'transparent', border: 'none', borderBottom: '3px solid ' + (activa ? D.verde : 'transparent'),
        color: activa ? '#FFFFFF' : D.muted, fontFamily: T.font, fontSize: '0.92rem', fontWeight: activa ? '700' : '500', cursor: 'pointer'
      }, p[1]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', activa ? 'true' : 'false');
      b.addEventListener('click', function () {
        vista = p[0];
        if (datosCache) renderizar(); else pintarPestanas();
      });
      cont.appendChild(b);
    });
    // El filtro de estado solo aplica al seguimiento.
    if (elementos.selectEstado) elementos.selectEstado.style.display = vista === 'seguimiento' ? '' : 'none';
  }

  function renderizar() {
    var teniaFoco = document.activeElement && document.activeElement.id === 'buscadorBarrido';   // antes de vaciar
    pintarPestanas();
    var cont = vaciar(contenedorResultados);
    var resultados = delaCiudad(datosCache.resultados);
    if (ficha.soloAvisos) cont.appendChild(franjaSoloAvisos());
    if (vista === 'ficha') {
      cont.appendChild(seccionFicha(resultados));
      return;
    }
    if (vista === 'barrido') {
      // El refresco automático rehace la sección: si el buscador tenía el foco, se le devuelve.
      cont.appendChild(seccionBarrido(resultados));
      if (teniaFoco) { var b = document.getElementById('buscadorBarrido');
        b.focus(); b.setSelectionRange(b.value.length, b.value.length); }
      return;
    }
    var por = listaAtencion(resultados), prox = listaProximos(resultados);
    // Sin señal = no hay hollín, lámpara ni regeneración activa: el tablero no puede vigilarlo.
    var sinSenal = resultados.filter(function (r) { return !r.tieneHollin && !r.tieneLampara && !r.tieneRegen; });

    // v1.31: la sección "Parar el vehículo" va arriba de todo (salvo que el filtro de estado pida otro grupo).
    var parar = listaParar(resultados);
    var proxSinParar = prox.filter(function (r) { return parar.indexOf(r) === -1; });
    var kpis = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '18px' });
    kpis.appendChild(kpi(String(parar.length), 'Parar el vehículo', parar.length ? 'rojo' : 'verde', 'parar', parar.length ? D.rojoTxt : D.verde));
    kpis.appendChild(kpi(String(por.LLAMAR.length), 'Llamar ya', por.LLAMAR.length ? 'rojo' : 'verde', 'telefono', por.LLAMAR.length ? D.rojoTxt : D.verde));
    kpis.appendChild(kpi(String(por.REVISAR.length), 'Revisar el vehículo', por.REVISAR.length ? 'naranja' : 'gris', 'llave', por.REVISAR.length ? D.naranja : null));
    kpis.appendChild(kpi(String(por.ESPERAR.length), 'Esperar y volver a mirar', por.ESPERAR.length ? 'azul' : 'gris', 'reloj', por.ESPERAR.length ? D.azul : null));
    kpis.appendChild(kpi(String(proxSinParar.length), 'Próximos al umbral', proxSinParar.length ? 'amarillo' : 'gris', 'llama', proxSinParar.length ? D.amarillo : null));
    cont.appendChild(kpis);
    if (parar.length && (estadoElegido === '' || estadoElegido === 'PARAR')) cont.appendChild(seccionParar(parar));
    if (estadoElegido === 'PARAR') return;

    // El filtro de estado elige qué grupo se ve (LLAMAR, REVISAR, ESPERAR o PROXIMO); vacío = todos.
    var hay = false;
    GRUPOS_ACCION.forEach(function (g) {
      if ((estadoElegido === '' || estadoElegido === g.codigo) && por[g.codigo].length) { cont.appendChild(seccionAccion(g, por[g.codigo])); hay = true; }
    });
    if (!hay && estadoElegido === '' && !parar.length) cont.appendChild(seccionPanel(D.verde, 'Nada por atender', '(sin lámpara encendida ni regeneración en curso)')).appendChild(mensajeVacio('✅ Ningún vehículo con la lámpara encendida ni regenerando por ahora.'));
    if (estadoElegido === '') {
      cont.appendChild(seccionBoton(resultados.filter(function (r) { return r.boton; }).sort(function (a, b) { return b.boton.t - a.boton.t; })));
    }
    // Los que ya están en "Parar el vehículo" no se repiten en próximos.
    if (estadoElegido === '' || estadoElegido === 'PROXIMO') cont.appendChild(seccionProximos(proxSinParar));
    if (sinSenal.length) cont.appendChild(avisoSinSenal(sinSenal));
    cont.appendChild(crear('div', { fontSize: '0.7rem', color: D.faint, padding: '0 2px 14px 2px', lineHeight: '1.45' },
      'Horas de motor = tiempo con la ignición encendida y la lámpara prendida. Se actualiza solo cada 5 min mientras el tablero está abierto.'));
  }

  // --- Encabezado y filtros ---------------------------------------------------------------------
  function botonCabecera(texto, icono, colorIcono) {
    var b = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '8px 16px', borderRadius: '6px', cursor: 'pointer',
      fontFamily: T.font, fontSize: '0.84rem', transition: 'background 0.15s'
    });
    b.type = 'button';
    if (icono) b.appendChild(crearIcono(icono, '16px', colorIcono));
    b.appendChild(crear('span', {}, texto));
    return b;
  }

  function construirEncabezadoPanel(raiz) {
    var cab = crear('header', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '14px',
      padding: '22px 28px 18px 28px', background: D.bg, borderBottom: '1px solid ' + D.border
    });

    var izq = crear('div');
    // Solo el nombre: el logo no está disponible como archivo y no se improvisa uno.
    izq.appendChild(crear('div', { fontSize: '0.95rem', fontWeight: '700', color: '#FFFFFF', marginBottom: '10px' }, 'Promoambiental'));
    izq.appendChild(crear('h1', { margin: '0', fontSize: '1.9rem', fontWeight: '800', color: '#FFFFFF', textTransform: 'uppercase' }, 'Seguimiento de Regeneraciones DPF'));
    izq.appendChild(crear('p', { margin: '6px 0 0 0', fontSize: '0.84rem', color: D.muted },
      'Estado en vivo · priorización de lámparas DPF y alertas de hollín preventivas.'));
    cab.appendChild(izq);

    var der = crear('div', { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '12px' });
    var actualizacion = crear('div', { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', color: D.muted });
    actualizacion.appendChild(crearIcono('actualizar', '14px', D.verde));
    elementos.textoActualizacion = crear('span', {}, 'Actualización: …');
    actualizacion.appendChild(elementos.textoActualizacion);
    der.appendChild(actualizacion);

    var botones = crear('div', { display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'flex-end' });
    elementos.botonSonido = botonCabecera('Sonido de alertas', 'campanaOff');
    elementos.botonSonido.addEventListener('click', alternarSonido);
    pintarBotonSonido();
    botones.appendChild(elementos.botonSonido);
    botones.appendChild(crearBotonVoz({ background: D.panel, color: D.text, border: '1px solid ' + D.border, borderRadius: '8px', padding: '6px 10px', cursor: 'pointer', fontSize: '1.1rem', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }));
    elementos.botonCopiar = botonCabecera('Copiar reporte general', 'chat', D.whatsapp);
    aplicarEstilo(elementos.botonCopiar, { color: D.whatsapp, background: D.panel, border: '1px solid rgba(37,211,102,0.55)', borderRadius: '8px', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' });
    elementos.botonCopiar.addEventListener('mouseenter', function () { elementos.botonCopiar.style.background = 'rgba(37,211,102,0.18)'; });
    elementos.botonCopiar.addEventListener('mouseleave', function () { elementos.botonCopiar.style.background = D.panel; });
    elementos.botonCopiar.addEventListener('click', function () {
      if (!datosCache) return;
      Promise.resolve(copiarTexto(textoParaCopiar())).then(function (ok) {
        mostrarAviso(ok ? '✓ Reporte copiado: pégalo en el grupo de WhatsApp.' : 'No se pudo copiar: selecciona y copia manualmente.');
      });
    });
    botones.appendChild(elementos.botonCopiar);

    elementos.botonActualizar = botonCabecera('Actualizar ahora', 'actualizar');
    aplicarEstilo(elementos.botonActualizar, {
      color: '#04281C', fontWeight: '600', borderRadius: '8px', border: '1px solid rgba(94,234,176,0.6)',
      background: 'linear-gradient(180deg, #19E39A 0%, #00B873 100%)', boxShadow: '0 0 18px rgba(0,208,132,0.45)'
    });
    elementos.botonActualizar.addEventListener('click', function () { cargarYRenderizar(false); });
    botones.appendChild(elementos.botonActualizar);
    der.appendChild(botones);

    elementos.aviso = crear('div', { fontSize: '0.76rem', color: D.verde, maxWidth: '420px', textAlign: 'right', minHeight: '1em', lineHeight: '1.35' });
    der.appendChild(elementos.aviso);
    cab.appendChild(der);
    raiz.appendChild(cab);
  }

  // Select oscuro: el borde se pone verde cuando tiene un filtro puesto.
  function selectOscuro(nombreAccesible, onChange) {
    var select = crear('select', {
      padding: '8px 12px', background: D.panelSoft, border: '1px solid ' + D.border, borderRadius: '8px', boxShadow: '0 2px 10px rgba(0,0,0,0.25)',
      fontSize: '0.82rem', fontFamily: T.font, color: D.text, cursor: 'pointer', outline: 'none', colorScheme: 'dark', minWidth: '190px'
    });
    select.setAttribute('aria-label', nombreAccesible);
    select.addEventListener('change', function () {
      select.style.borderColor = select.value === '' ? D.border : D.verde;
      onChange(select.value);
    });
    return select;
  }

  function llenarSelect(select, opciones, elegido) {
    vaciar(select);
    opciones.forEach(function (o) {
      var op = crear('option', { background: D.panel, color: D.text });
      op.value = o.valor; op.textContent = o.etiqueta;
      select.appendChild(op);
    });
    select.value = elegido;
    select.style.borderColor = elegido === '' ? D.border : D.verde;
  }

  function construirFiltros(contenedor) {
    var panel = crear('div', {
      display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '12px', padding: '12px 16px', marginBottom: '18px',
      background: D.panel, border: '1px solid ' + D.border, borderRadius: '10px', boxShadow: '0 4px 18px rgba(0,0,0,0.25)'
    });
    panel.appendChild(crear('span', { fontSize: '0.82rem', fontWeight: '600', color: D.muted }, 'Filtros:'));
    elementos.selectBase = selectOscuro('Base', function (v) { ciudadElegida = v; actualizarFiltros(); renderizar(); });
    elementos.selectEstado = selectOscuro('Estado', function (v) { estadoElegido = v; renderizar(); });
    llenarSelect(elementos.selectBase, [{ valor: '', etiqueta: 'Todas las bases' }], '');
    llenarSelect(elementos.selectEstado, [{ valor: '', etiqueta: 'Cualquier estado' }], '');
    panel.appendChild(elementos.selectBase);
    panel.appendChild(elementos.selectEstado);
    contenedor.appendChild(panel);
  }

  // Las opciones salen de los datos: cada base con lo que tiene pendiente y cada estado con su cantidad.
  function actualizarFiltros() {
    var porCiudad = {};
    datosCache.resultados.forEach(function (r) {
      var c = porCiudad[r.ciudad] = porCiudad[r.ciudad] || { LLAMAR: 0, REVISAR: 0, ESPERAR: 0, prox: 0 };
      if (r.abierto || r.regen || umbralPendiente(r)) c[accionDe(r).grupo]++;
      if (!r.regen && r.proximo) c.prox++;
    });
    if (ciudadElegida && !porCiudad[ciudadElegida]) ciudadElegida = '';
    llenarSelect(elementos.selectBase, [{ valor: '', etiqueta: 'Todas las bases' }].concat(Object.keys(porCiudad).sort().map(function (c) {
      return { valor: c, etiqueta: c + ' — ' + porCiudad[c].LLAMAR + ' llamar · ' + porCiudad[c].REVISAR + ' revisar · ' + porCiudad[c].ESPERAR + ' esperar · ' + porCiudad[c].prox + ' próximos' };
    })), ciudadElegida);

    var base = delaCiudad(datosCache.resultados);
    var opciones = [{ valor: '', etiqueta: 'Cualquier estado' }];
    var nParar = listaParar(base).length;
    if (nParar) opciones.push({ valor: 'PARAR', etiqueta: '🛑 Parar el vehículo (' + nParar + ')' });
    var porBase = listaAtencion(base);
    GRUPOS_ACCION.forEach(function (g) {
      if (porBase[g.codigo].length) opciones.push({ valor: g.codigo, etiqueta: g.titulo + ' (' + porBase[g.codigo].length + ')' });
    });
    var nProx = listaProximos(base).length;
    if (nProx) opciones.push({ valor: 'PROXIMO', etiqueta: 'Próximos al umbral (' + nProx + ')' });
    if (estadoElegido && !opciones.some(function (o) { return o.valor === estadoElegido; })) estadoElegido = '';
    llenarSelect(elementos.selectEstado, opciones, estadoElegido);

    elementos.botonCopiar.lastChild.textContent = ciudadElegida ? 'Copiar reporte de ' + ciudadElegida : 'Copiar reporte general';
  }

  function cargandoOscuro(contenedor, texto) {
    vaciar(contenedor);
    var caja = crear('div', { padding: '40px 22px', textAlign: 'center', background: D.panel, border: '1px solid ' + D.border, borderRadius: '10px' });
    var linea = crear('div', { fontSize: '0.85rem', color: D.textSoft, fontWeight: '600' }, texto);
    caja.appendChild(linea);
    contenedor.appendChild(caja);
    return linea;
  }

  function errorOscuro(contenedor, mensaje) {
    vaciar(contenedor);
    var caja = crear('div', { padding: '22px 24px', background: 'rgba(255,77,79,0.10)', border: '1px solid rgba(255,77,79,0.45)', borderLeft: '4px solid ' + D.rojo, borderRadius: '8px' });
    caja.appendChild(crear('div', { color: D.rojoTxt, fontWeight: '700', marginBottom: '4px' }, 'No se pudo cargar la información'));
    caja.appendChild(crear('div', { color: D.textSoft, fontSize: '0.82rem' }, mensaje));
    contenedor.appendChild(caja);
  }

  // ============================================================================
  // EXPEDIENTE DEL MÓVIL
  //
  // Detalle de un vehículo (modal oscuro) con la gráfica de hollín de las últimas
  // 48 h, y la imagen para compartir en grupos de WhatsApp. Se abre con un clic en una fila de las
  // tablas. Todo sale de datos que el tablero ya descargó (datosCache.senales):
  // no hace consultas nuevas a Geotab.
  // ============================================================================

  // Chip de estado sobre fondo oscuro. nivel = el de clasificarEstadoLampara; 'prox' = próximo a regenerar.
  var CHIP_OSCURO = {
    3: { fondo: 'rgba(255,77,79,0.15)', texto: D.rojoTxt, borde: 'rgba(255,77,79,0.45)' },
    2: { fondo: 'rgba(249,115,22,0.16)', texto: '#FB923C', borde: 'rgba(249,115,22,0.5)' },
    1: { fondo: 'rgba(245,158,11,0.15)', texto: '#FBBF24', borde: 'rgba(245,158,11,0.45)' },
    0: { fondo: 'rgba(148,163,184,0.15)', texto: '#CBD5E1', borde: 'rgba(148,163,184,0.35)' },
    prox: { fondo: 'rgba(250,204,21,0.14)', texto: '#FACC15', borde: 'rgba(250,204,21,0.45)' },
    regen: { fondo: 'rgba(78,168,255,0.15)', texto: D.azul, borde: 'rgba(78,168,255,0.45)' }
  };

  // Hacia este hollín se enciende la lámpara (mismo dato del aviso de Telegram): solo para
  // pintar la banda "ALTA"; no es un umbral de Geotab.
  var HOLLIN_LAMPARA_APROX = 125;
  // Más que esto entre dos lecturas = intervalo sin lecturas (se dibuja con línea discontinua).
  // El hollín llega con un latido de 30 min (medido en 117.000 lecturas reales: el 30 % de los
  // intervalos son de 30,0 min); solo el 3 % pasa de 45 min, que ya son huecos de verdad.
  var HUECO_SIN_LECTURAS_MIN = 45;
  var TITULO_GRAFICA = 'Filtro de partículas diésel 1 porcentaje de carga de hollín (%)';

  // --- Formato ---------------------------------------------------------------------------
  function fmtFechaSeg(ms) {            // 20/10 19:41:36 (hora Bogotá)
    var d = new Date(ms - 5 * MS_HORA);
    return pad2(d.getUTCDate()) + '/' + pad2(d.getUTCMonth() + 1) + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
  }
  function fmtFechaCompleta(ms) {       // 21/10/2026 13:50
    var p = partesBogota(ms);
    return pad2(p.d) + '/' + pad2(p.m + 1) + '/' + p.a + ' ' + pad2(p.h) + ':' + pad2(p.mi);
  }
  function fmtDuracion(horas) {         // 17 h 30 min · 3 d 4 h
    var totalMin = Math.round(horas * 60);
    var h = Math.floor(totalMin / 60), m = totalMin % 60;
    if (h >= 48) return Math.floor(h / 24) + ' d ' + (h % 24) + ' h';
    if (!h) return m + ' min';
    return h + ' h ' + m + ' min';
  }
  function fmtPct(v) { return (Math.round(v * 10) / 10).toString().replace('.', ',') + ' %'; }

  // --- Modelo: todo lo que muestran el modal y la imagen para compartir -----------------------
  function modeloExpediente(r) {
    var ahora = datosCache.ahora;
    var sen = datosCache.senales[r.id] || { hollin: [], lampara: [], regen: [] };
    var regen = sen.regen || [];
    var t0 = ahora - HORAS_HOLLIN_RECIENTE * MS_HORA;
    var puntos = lecturasParaGrafica(sen.hollin).filter(function (p) { return p[0] >= t0 && p[0] <= ahora; });
    var maxVal = puntos.reduce(function (mx, p) { return Math.max(mx, p[1]); }, 0);
    var ab = r.abierto, rg = r.regen;
    var partes = String(r.nombre).split('-');

    var tLampara = sen.lampara.length ? sen.lampara[sen.lampara.length - 1][0] : null;
    var tHollin = puntos.length ? puntos[puntos.length - 1][0] : null;
    var ultimo = ab ? (Math.max(tLampara || 0, tHollin || 0) || null)
      : (rg ? Math.max(rg.ultima, rg.hollinActual ? rg.hollinActual.t : 0) : (r.hollinActual ? r.hollinActual.t : null));
    var hace = ultimo ? 'hace ' + fmtMinutos((ahora - ultimo) / MS_MIN) : '';

    // La situación que describe el expediente: la lámpara encendida manda; luego la regeneración en curso; luego el hollín próximo.
    var soloUmbral = !ab && !rg && umbralPendiente(r);
    var estado = ab ? r.estado : (rg ? rg.estado : (soloUmbral ? ESTADO_UMBRAL : null));
    var notas = [];
    if (r.umbralRegen && r.umbralRegen.desde !== null) notas.push(textoUmbralRegen(r.umbralRegen) + '.');
    if (ab && ab.interruptorDesde !== null) notas.push('Interruptor manual oprimido ' + fmtFechaSeg(ab.interruptorDesde) + ' (hace ' + fmtDuracion(ab.horasDesdeInterruptor) + ').');
    // v1.57: con el testigo en 2 no se dice "activo": el motor la pide pero no regenera.
    if (ab && rg) notas.push(rg.testigo === 2
      ? 'El testigo de regeneración está en "necesaria" (pedida, sin hacer) desde ' + fmtFechaSeg(rg.testigoDesde) + '.'
      // v1.65 (caso 1153, 18/12): testigo 1 → 2 → 1. Decía "activo desde 02:56" y el Resumen 24 h "regenerando desde 03:21":
      // se dicen las dos horas.
      : rg.testigoDesde > rg.inicio
        ? 'El testigo se encendió ' + (rg.desdeAntes ? 'antes del ' : 'el ') + fmtFechaSeg(rg.inicio) + ' y está regenerando desde ' + fmtFechaSeg(rg.testigoDesde) + ' (' + rg.tipo.etiqueta.toLowerCase() + ').'
        : 'El testigo de regeneración está activo desde ' + (rg.desdeAntes ? 'antes del ' : '') + fmtFechaSeg(rg.inicio) + ' (' + rg.tipo.etiqueta.toLowerCase() + ').');
    if (!ab) notas.push(textoLamparaCerrada(r) + '.');
    if (rg && rg.motorApagado !== null) notas.push('Motor apagado desde ' + fmtFechaSeg(rg.motorApagado) + ': la regeneración quedó cortada.');
    // v1.58: con "Manual no arrancó" la nota va en lenguaje simple (el usuario: "muy enredador"): qué se hizo, qué pasó y el hollín.
    if (ab && r.estado.codigo === 'NO_ARRANCO') {
      var hAntes = null;
      puntos.forEach(function (p) { if (p[0] <= ab.interruptorDesde) hAntes = p[1]; });
      var hAhora = puntos.length ? puntos[puntos.length - 1][1] : null;
      var verbo = hAntes === null || hAhora === null ? '' : Math.round(hAhora) > Math.round(hAntes) ? 'subió' : Math.round(hAhora) < Math.round(hAntes) ? 'bajó' : 'sigue';
      notas = ['Se oprimió la regeneración manual el ' + fmtFecha(ab.interruptorDesde) + ' (hace ' + fmtDuracion(ab.horasDesdeInterruptor) + '), pero el motor no la está haciendo: solo la pide.' +
        (verbo === 'sigue' ? ' El hollín sigue en ' + fmtPct(hAhora) + '.' : verbo ? ' Desde entonces el hollín ' + verbo + ' de ' + fmtPct(hAntes) + ' a ' + fmtPct(hAhora) + '.' : '')];
    }

    var m = {
      r: r, ahora: ahora,
      codigo: partes.length > 1 ? partes[0] : r.nombre,
      placa: partes.length > 1 ? partes.slice(1).join('-') : '',
      chipTexto: estado ? estado.etiqueta.toUpperCase() : (r.proximo ? 'PRÓXIMO' : 'NORMAL'),
      chipNivel: estado ? (estado.tono !== undefined ? estado.tono : estado.nivel) : (r.proximo ? 'prox' : 0),
      // v1.65: el episodio sigue abierto hasta que termine la regeneración, pero la lámpara se apaga al oprimir la manual;
      // "ENCENDIDA" contradecía el "Lámpara DPF apagada" del Resumen 24 h.
      titulo: ab ? 'LÁMPARA DPF ' + (r.lamparaUltima && r.lamparaUltima[1] === 0 ? '(APAGADA ' + fmtFecha(r.lamparaUltima[0]).slice(-5) + ')' : 'ENCENDIDA') + ' — ' + r.estado.etiqueta.toUpperCase()
        : (rg ? 'REGENERACIÓN ACTIVA — ' + rg.estado.etiqueta.toUpperCase()
          : soloUmbral ? 'REGENERACIÓN PENDIENTE — UMBRAL ' + Math.round(r.umbralRegen.valor) + ' %'
          : !r.hollinActual ? 'SIN HOLLÍN RECIENTE'
          : (r.proximo ? 'HOLLÍN PRÓXIMO AL UMBRAL — ' : 'HOLLÍN BAJO EL UMBRAL — ') + Math.round(r.hollinActual.valor) + ' %'),
      // v1.53: sin "Qué hacer" en el expediente (igual que la imagen); la acción sigue en la columna "Qué hacer" del tablero.
      nota: notas.join(' '),
      tarjetas: []
    };

    if (ab) {
      m.tarjetas.push({ titulo: 'Duración observada', valor: fmtDuracion(ab.horasTotal), sub: fmtDuracion(ab.horasMotor) + ' con el motor encendido', icono: 'reloj' });
      m.tarjetas.push({ titulo: 'Inicio', valor: fmtFechaSeg(ab.desde), sub: 'lámpara DPF encendida', icono: 'calendario' });
      m.tarjetas.push({ titulo: 'Último registro', valor: ultimo ? fmtFechaSeg(ultimo) : '—', sub: hace, pastilla: hace || null });
      // hollinActual descarta lecturas >= HOLLIN_MAX_VALIDO AISLADAS (ruido); si la gráfica sí tiene una, se muestra
      // aclarando que el tablero no la usa, para que la tarjeta y la gráfica no se contradigan.
      var ultimaLectura = puntos.length ? puntos[puntos.length - 1] : null;
      if (r.hollinActual) m.tarjetas.push({ titulo: 'Hollín actual', valor: fmtPct(r.hollinActual.valor), sub: 'umbral de la marca ' + r.umbralHollin + ' %', nivel: { valor: r.hollinActual.valor, umbral: r.umbralHollin } });
      else if (ultimaLectura) m.tarjetas.push({ titulo: 'Última lectura de hollín', valor: fmtPct(ultimaLectura[1]), sub: 'sobre ' + HOLLIN_MAX_VALIDO + ' %: el tablero no la usa para "próximos"' });
      else m.tarjetas.push({ titulo: 'Hollín actual', valor: '—', sub: 'sin lectura en las últimas 48 h' });
    } else if (rg) {
      m.tarjetas.push({
        titulo: 'Duración observada', valor: (rg.desdeAntes ? '≥ ' : '') + fmtDuracion(rg.minutos / 60),
        sub: (rg.desdeAntes ? 'ya estaba activo al empezar las ' + HORAS_REGEN_ACTIVA + ' h · ' : '') +
          'regenerando ' + fmtDuracion(rg.minutosPorValor[1] / 60) + ' · solo pedida ' + fmtDuracion(rg.minutosPorValor[2] / 60), icono: 'reloj'
      });
      m.tarjetas.push({
        titulo: 'Inicio', valor: (rg.desdeAntes ? 'antes del ' : '') + fmtFechaSeg(rg.inicio),
        sub: rg.tipo.codigo === 'MANUAL' ? 'manual: activó el interruptor ' + fmtFecha(rg.tipo.primera) : 'automática: no se vio el interruptor', icono: 'calendario'
      });
      m.tarjetas.push({
        titulo: 'Hollín', valor: rg.rebote ? fmtPct(rg.rebote.valor) + ' → ' + fmtPct(rg.hollinActual.valor) : rg.hollinActual ? (rg.hollinAntes !== null && Math.round(rg.hollinAntes) !== Math.round(rg.hollinActual.valor) ? fmtPct(rg.hollinAntes) + ' → ' : '') +
          (rg.hollinPico !== null ? fmtPct(rg.hollinPico) + ' → ' : '') + fmtPct(rg.hollinActual.valor) : '—',
        sub: rg.rebote ? 'bajó a ' + fmtPct(rg.rebote.valor) + ' el ' + fmtFecha(rg.rebote.t) + ' y volvió a subir ' + Math.round(rg.hollinActual.valor - rg.rebote.valor) + ' puntos'
          : rg.hollinPico !== null ? 'subió hasta ' + fmtPct(rg.hollinPico) + ' y ya bajó ' + Math.round(rg.hollinPico - rg.hollinActual.valor) + ' puntos desde ese pico'
          : rg.caida === null ? (rg.hollinActual && rg.hollinAntes === null ? 'sin lectura de hollín antes del inicio: no se mide la caída' : 'aún sin lecturas para medir la caída')
          // Se compara el valor ACTUAL con el inicio; el mínimo solo como dato (caso 1148: 93 → 165 % decía "bajó 3 puntos").
          : Math.round(rg.hollinActual.valor - rg.hollinAntes) > 0 ? 'subió ' + Math.round(rg.hollinActual.valor - rg.hollinAntes) + ' puntos' +
            (rg.caida >= 1 ? ' (llegó a bajar hasta ' + fmtPct(rg.hollinMin) + ')' : ': no está bajando')
          : (rg.caida < 0 ? 'subió ' + Math.round(-rg.caida) + ' puntos: no está bajando' : 'bajó ' + Math.round(rg.caida) + ' puntos (mínimo ' + fmtPct(rg.hollinMin) + ')')
      });
      m.tarjetas.push({ titulo: 'Último registro', valor: fmtFechaSeg(rg.ultima), sub: hace, pastilla: hace || null });
    } else if (soloUmbral) {
      var u = r.umbralRegen;
      m.tarjetas.push({ titulo: 'Umbral de regeneración', valor: fmtPct(u.valor), sub: 'lectura ' + fmtFecha(u.t) + ' · 100 % = el motor pide regenerar', icono: 'alerta' });
      m.tarjetas.push({ titulo: 'Sobre 100 % desde', valor: (u.desdeAntes ? 'antes del ' : '') + fmtFechaSeg(u.desde), sub: fmtDuracion(u.horas) + ' con lecturas sobre 100 %', icono: 'reloj' });
      m.tarjetas.push({ titulo: 'Hollín actual', valor: r.hollinActual ? fmtPct(r.hollinActual.valor) : '—', sub: r.hollinActual ? 'lectura ' + fmtFecha(r.hollinActual.t) : 'sin lectura reciente' });
    } else {
      m.tarjetas.push({ titulo: 'Hollín actual', valor: fmtPct(r.hollinActual.valor), sub: 'lectura ' + hace, nivel: { valor: r.hollinActual.valor, umbral: r.umbralHollin } });
      m.tarjetas.push({ titulo: 'Umbral de la marca', valor: r.umbralHollin + ' %', sub: r.marca });
      m.tarjetas.push({ titulo: 'Último registro', valor: fmtFechaSeg(ultimo), sub: hace, pastilla: hace || null });
    }

    // Gráfica: solo si hay lecturas de hollín en las últimas 48 h.
    m.grafica = null;
    if (puntos.length) {
      var lamparas = [], interruptores = [];
      (r.solicitudes || []).forEach(function (e) {
        var hasta = e.fin || ahora;
        if (hasta >= t0 && e.inicio <= ahora) lamparas.push({ desde: e.inicio, hasta: hasta });
      });
      var interruptorActivo = false;
      (sen.interruptor || []).forEach(function (mm) {
        if (mm[1] > 0 && !interruptorActivo && mm[0] >= t0 && mm[0] <= ahora) interruptores.push(mm[0]);
        interruptorActivo = mm[1] > 0;
      });
      m.grafica = {
        conTramos: true,   // v1.53: bandas con color también en el modal, igual que la imagen de Telegram
        // v1.16: el eje arranca 1 h antes de la primera lectura (no 48 h fijas): si solo hay datos de las últimas horas,
        // la curva ocupa todo el ancho en vez de quedar apretada en el borde derecho.
        t0: Math.max(t0, Math.min(puntos[0][0] - MS_HORA, ahora - 6 * MS_HORA)), t1: ahora, puntos: puntos, umbral: r.umbralHollin,
        ymax: Math.max(140, Math.ceil((maxVal + 5) / 10) * 10),
        lamparas: lamparas, interruptores: interruptores,
        regen: sesionesRegen(regen, ahora).filter(function (s) { return s.hasta >= t0 && s.desde <= ahora; }),
        regeneraciones: (r.regeneraciones || []).filter(function (e) { return e.fin >= t0 && e.fin <= ahora; }),
        etiqueta: 'Hollín reciente. Lectura más reciente: ' + fmtPct(puntos[puntos.length - 1][1]) + '.'
      };
    }
    return m;
  }

  // --- Gráfica de hollín en SVG (sin librerías) -----------------------------------------------
  // El mismo dibujo sirve para el modal y para la imagen que se comparte. Solo lleva números y
  // textos fijos: ningún dato de Geotab entra como texto en el SVG.
  var GRAF = { W: 960, H: 270, ml: 46, mr: 16, mt: 14, mb: 30 };

  var TEMA_GRAFICA = {
    texto: '#94A3B8', rejilla: D.borde2, eje: '#64748B', linea: D.azul, hueco: '#8FA3BF',
    baja: 'rgba(255,255,255,0.03)', media: 'rgba(250,173,20,0.07)', alta: 'rgba(255,77,79,0.09)',
    txtBaja: D.muted, txtMedia: '#F59E0B', txtAlta: '#FF6B6D',
    lampara: 'rgba(255,77,79,0.16)', lamparaTxt: D.rojoTxt, regen: '#00D084', interruptor: '#FAAD14', fondo: D.bg,
    regenActiva: 'rgba(78,168,255,0.14)', regenActivaTxt: D.azul
  };

  function svgHollin(g) {
    var C = TEMA_GRAFICA;
    var pw = GRAF.W - GRAF.ml - GRAF.mr, ph = GRAF.H - GRAF.mt - GRAF.mb, span = g.t1 - g.t0;
    function x(t) { return GRAF.ml + Math.max(0, Math.min(1, (t - g.t0) / span)) * pw; }
    function y(v) { return GRAF.mt + ph - Math.max(0, Math.min(g.ymax, v)) / g.ymax * ph; }
    function n(v) { return Math.round(v * 10) / 10; }
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + GRAF.W + ' ' + GRAF.H + '" width="100%" role="img" ' +
      'aria-label="' + g.etiqueta + '" style="display:block;font-family:Arial,Helvetica,sans-serif">'];

    // Bandas de severidad (BAJA hasta el umbral de la marca, MEDIA hasta donde se enciende la lámpara, ALTA por encima).
    // Con conTramos (expediente: imagen v1.24 y modal v1.53) las bandas llevan más color: BAJA verde, MEDIA ámbar, ALTA rojo.
    var B = g.conTramos ? { baja: 'rgba(0,208,132,0.10)', media: 'rgba(250,173,20,0.17)', alta: 'rgba(255,77,79,0.20)', txtBaja: '#34D399' }
      : { baja: C.baja, media: C.media, alta: C.alta, txtBaja: C.txtBaja };
    [[0, g.umbral, B.baja, 'BAJA', B.txtBaja], [g.umbral, HOLLIN_LAMPARA_APROX, B.media, 'MEDIA', C.txtMedia], [HOLLIN_LAMPARA_APROX, g.ymax, B.alta, 'ALTA', C.txtAlta]]
      .forEach(function (b) {
        s.push('<rect x="' + GRAF.ml + '" y="' + n(y(b[1])) + '" width="' + pw + '" height="' + n(y(b[0]) - y(b[1])) + '" fill="' + b[2] + '"/>');
        // A la izquierda: a la derecha quedaba encima del valor de la lectura más reciente.
        s.push('<text x="' + (GRAF.ml + 6) + '" y="' + n(y(b[1]) + 12) + '" text-anchor="start" font-size="9" font-weight="700" fill="' + b[4] + '">' + b[3] + '</text>');
      });

    // Rejilla y ejes: horizontal cada 25 %, vertical cada 6 h en punto (hora Bogotá).
    for (var v = 0; v <= g.ymax; v += 25) {
      s.push('<line x1="' + GRAF.ml + '" x2="' + (GRAF.ml + pw) + '" y1="' + n(y(v)) + '" y2="' + n(y(v)) + '" stroke="' + C.rejilla + '" stroke-width="1"/>');
      s.push('<text x="' + (GRAF.ml - 6) + '" y="' + n(y(v) + 3.5) + '" text-anchor="end" font-size="10" fill="' + C.texto + '">' + v + '</text>');
    }
    // Marcas de hora según el rango mostrado: ~6-8 marcas (cada 1, 2, 3 o 6 h).
    var horasRango = span / MS_HORA;
    var seisHoras = (horasRango <= 8 ? 1 : horasRango <= 16 ? 2 : horasRango <= 24 ? 3 : 6) * MS_HORA;
    for (var t = Math.ceil((g.t0 - 5 * MS_HORA) / seisHoras) * seisHoras + 5 * MS_HORA; t <= g.t1; t += seisHoras) {
      var p = partesBogota(t);
      s.push('<line x1="' + n(x(t)) + '" x2="' + n(x(t)) + '" y1="' + GRAF.mt + '" y2="' + (GRAF.mt + ph) + '" stroke="' + C.rejilla + '" stroke-width="1"/>');
      s.push('<text x="' + n(x(t)) + '" y="' + (GRAF.H - 10) + '" text-anchor="middle" font-size="10" fill="' + C.texto + '">' + pad2(p.d) + '/' + pad2(p.m + 1) + ' ' + pad2(p.h) + ':' + pad2(p.mi) + '</text>');
    }
    s.push('<line x1="' + GRAF.ml + '" x2="' + (GRAF.ml + pw) + '" y1="' + (GRAF.mt + ph) + '" y2="' + (GRAF.mt + ph) + '" stroke="' + C.eje + '" stroke-width="1"/>');

    // Lámpara encendida (franja), regeneraciones detectadas e interruptor manual (líneas verticales).
    g.lamparas.forEach(function (l) {
      var x1 = x(l.desde), x2 = x(l.hasta), ancho = Math.max(1.5, x2 - x1);
      s.push('<rect x="' + n(x1) + '" y="' + GRAF.mt + '" width="' + n(ancho) + '" height="' + ph + '" fill="' + C.lampara + '"/>');
      if (ancho > 120) s.push('<text x="' + n(x1 + 5) + '" y="' + (GRAF.mt + 12) + '" font-size="9" font-weight="700" fill="' + C.lamparaTxt + '">LÁMPARA ENCENDIDA</text>');
    });
    g.regen.forEach(function (se) {
      var x1 = x(se.desde), x2 = x(se.hasta), ancho = Math.max(1.5, x2 - x1);
      s.push('<rect x="' + n(x1) + '" y="' + GRAF.mt + '" width="' + n(ancho) + '" height="' + ph + '" fill="' + C.regenActiva + '"/>');
      if (ancho > 150) s.push('<text x="' + n(x1 + 5) + '" y="' + (GRAF.mt + 24) + '" font-size="9" font-weight="700" fill="' + C.regenActivaTxt + '">REGENERACIÓN ACTIVA</text>');
    });
    g.regeneraciones.forEach(function (e) {
      s.push('<line x1="' + n(x(e.fin)) + '" x2="' + n(x(e.fin)) + '" y1="' + GRAF.mt + '" y2="' + (GRAF.mt + ph) + '" stroke="' + C.regen + '" stroke-width="1.4" stroke-dasharray="2 3"/>');
    });
    g.interruptores.forEach(function (t2) {
      s.push('<line x1="' + n(x(t2)) + '" x2="' + n(x(t2)) + '" y1="' + GRAF.mt + '" y2="' + (GRAF.mt + ph) + '" stroke="' + C.interruptor + '" stroke-width="1.6"/>');
    });

    // Umbral de la marca.
    s.push('<line x1="' + GRAF.ml + '" x2="' + (GRAF.ml + pw) + '" y1="' + n(y(g.umbral)) + '" y2="' + n(y(g.umbral)) + '" stroke="' + C.interruptor + '" stroke-width="1" stroke-dasharray="4 4" opacity="0.8"/>');
    s.push('<text x="' + (GRAF.ml + 6) + '" y="' + n(y(g.umbral) - 4) + '" font-size="9" fill="' + C.txtMedia + '">Umbral ' + g.umbral + ' %</text>');

    // Serie: tramo continuo mientras haya lecturas; entre tramos, línea discontinua (intervalo sin lecturas).
    var tramos = [[]], huecos = [];
    g.puntos.forEach(function (pt, i) {
      if (i > 0 && pt[0] - g.puntos[i - 1][0] > HUECO_SIN_LECTURAS_MIN * MS_MIN) {
        huecos.push([g.puntos[i - 1], pt]);
        tramos.push([]);
      }
      tramos[tramos.length - 1].push(pt);
    });
    huecos.forEach(function (h) {
      s.push('<path d="M' + n(x(h[0][0])) + ' ' + n(y(h[0][1])) + 'L' + n(x(h[1][0])) + ' ' + n(y(h[1][1])) + '" fill="none" stroke="' + C.hueco + '" stroke-width="1.6" stroke-dasharray="5 4"/>');
    });
    tramos.forEach(function (tr) {
      if (tr.length === 1) {
        s.push('<circle cx="' + n(x(tr[0][0])) + '" cy="' + n(y(tr[0][1])) + '" r="3" fill="' + C.linea + '"/>');
        return;
      }
      s.push('<path d="M' + tr.map(function (pt) { return n(x(pt[0])) + ' ' + n(y(pt[1])); }).join('L') + '" fill="none" stroke="' + C.linea +
        '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>');
    });

    // % de cada pico y valle y cuánto subió o bajó desde el anterior, en letra grande (v1.23 en la imagen; v1.25 también en el
    // modal, pedido del usuario). Pico: etiqueta arriba; valle: abajo (si no cabe, al otro lado).
    // Lectura más reciente: punto y valor al final de la línea, para no tener que buscarla con el cursor.
    var ult = g.puntos[g.puntos.length - 1], ux = x(ult[0]), uy = y(ult[1]);
    // v1.27: las etiquetas no se enciman. Se ubican primero los cambios más grandes; cada una prueba arriba/abajo y más lejos
    // del punto; si no cabe en ningún lado queda solo el punto (el cursor da el valor).
    if (g.puntos.length > 1) {
      // Reservados: valor de la última lectura, "Umbral N %" y los rótulos BAJA/MEDIA/ALTA de la izquierda.
      var ocupadas = [{ x0: ux - 50, x1: ux, y0: Math.max(GRAF.mt + 12, uy - 8) - 13, y1: Math.max(GRAF.mt + 12, uy - 8) + 3 },
        { x0: GRAF.ml + 6, x1: GRAF.ml + 66, y0: y(g.umbral) - 13, y1: y(g.umbral) - 2 }];
      [g.umbral, HOLLIN_LAMPARA_APROX, g.ymax].forEach(function (v) {
        ocupadas.push({ x0: GRAF.ml + 6, x1: GRAF.ml + 40, y0: y(v) + 3, y1: y(v) + 14 });
      });
      var choca = function (b) {
        return b.y0 < GRAF.mt - 6 || b.y1 > GRAF.mt + ph + 6 || ocupadas.some(function (o) {
          return b.x0 < o.x1 + 4 && b.x1 > o.x0 - 4 && b.y0 < o.y1 + 2 && b.y1 > o.y0 - 2;
        });
      };
      var tramos = tramosHollin(g.puntos, TRAMO_HOLLIN_MIN_PP);
      var maxV = Math.max.apply(null, tramos.map(function (tr) { return tr.v1; }));
      // El pico más alto va primero: es el dato que más importa y no debe quedarse sin etiqueta.
      tramos.map(function (tr, i) { return { tr: tr, i: i, d: Math.abs(tr.v1 - tr.v0), p: Math.abs(tr.v1 - tr.v0) + (tr.v1 === maxV ? 1000 : 0) }; })
        .sort(function (a, b) { return b.p - a.p; })
        .forEach(function (o) {
          var tr = o.tr, sube = tr.v1 > tr.v0, d = Math.round(o.d);
          var px = x(tr.t1), py = y(tr.v1), color = sube ? D.rojoTxt : C.regen;
          // El último extremo pegado a la lectura más reciente (caso 1151: 164 % a las 01:10, 163 % a las 01:15) no repite valor.
          var esUltimo = o.i === tramos.length - 1 && ux - px < 60;
          var txtV = Math.round(tr.v1) + ' %', txtD = (sube ? '▲ +' : '▼ −') + d;
          var ancho = Math.max(esUltimo ? 0 : txtV.length * 10, txtD.length * 8.5);
          var ancla = px > GRAF.ml + pw - 50 ? 'end' : px < GRAF.ml + 50 ? 'start' : 'middle';
          var bx0 = ancla === 'end' ? px - ancho : ancla === 'start' ? px : px - ancho / 2;
          var lados = esUltimo ? [false] : (sube ? [true, false] : [false, true]);
          var elegido = null;
          [0, 14, 28].some(function (desp) {
            return lados.some(function (arriba) {
              var yV = arriba ? py - 10 - desp : py + 22 + desp;
              var yD = esUltimo ? yV : (arriba ? yV - 19 : yV + 18);
              var b = { x0: bx0, x1: bx0 + ancho, y0: Math.min(yV, yD) - 15, y1: Math.max(yV, yD) + 4 };
              if (choca(b)) return false;
              elegido = { yV: yV, yD: yD, b: b };
              return true;
            });
          });
          s.push('<circle cx="' + n(px) + '" cy="' + n(py) + '" r="4" fill="' + color + '" stroke="' + C.fondo + '" stroke-width="1.5"/>');
          if (!elegido) return;
          ocupadas.push(elegido.b);
          var contorno = ' stroke="' + C.fondo + '" stroke-width="4" paint-order="stroke" text-anchor="' + ancla + '"';
          if (!esUltimo) s.push('<text x="' + n(px) + '" y="' + n(elegido.yV) + '" font-size="17" font-weight="700" fill="#FFFFFF"' + contorno + '>' + txtV + '</text>');
          s.push('<text x="' + n(px) + '" y="' + n(elegido.yD) + '" font-size="14" font-weight="700" fill="' + color + '"' + contorno + '>' + txtD + '</text>');
        });
    }
    s.push('<circle cx="' + n(ux) + '" cy="' + n(uy) + '" r="4.5" fill="' + C.linea + '" stroke="' + C.fondo + '" stroke-width="2"/>');
    s.push('<text x="' + n(ux - 8) + '" y="' + n(Math.max(GRAF.mt + 12, uy - 8)) + '" text-anchor="end" font-size="13" font-weight="700" fill="#FFFFFF">' +
      Math.round(ult[1]) + ' %</text>');

    // Guía y punto del cursor (los mueve activarHoverGrafica).
    s.push('<line id="hv-guia" x1="0" x2="0" y1="' + GRAF.mt + '" y2="' + (GRAF.mt + ph) + '" stroke="' + C.eje + '" stroke-width="1" visibility="hidden"/>');
    s.push('<circle id="hv-punto" cx="0" cy="0" r="4" fill="' + C.linea + '" stroke="' + C.fondo + '" stroke-width="2" visibility="hidden"/>');
    s.push('</svg>');
    return s.join('');
  }

  function leyendaGraficaHtml(conRegen) {
    var C = TEMA_GRAFICA;
    function item(muestra, texto) {
      return '<span style="display:inline-flex;align-items:center;gap:6px;margin:0 16px 4px 0">' + muestra + '<span>' + texto + '</span></span>';
    }
    function raya(color, estiloLinea, ancho) {
      return '<span style="display:inline-block;width:18px;height:0;border-top:' + ancho + 'px ' + estiloLinea + ' ' + color + '"></span>';
    }
    return item('<span style="display:inline-block;width:14px;height:10px;background:' + C.lampara + ';border:1px solid ' + C.lamparaTxt + '"></span>', 'Lámpara DPF encendida') +
      (conRegen ? item('<span style="display:inline-block;width:14px;height:10px;background:' + C.regenActiva + ';border:1px solid ' + C.regenActivaTxt + '"></span>', 'Regeneración activa o pedida (testigo)') : '') +
      item(raya(C.regen, 'dotted', 2), 'Bajada de hollín (activa o pasiva)') +
      item(raya(C.interruptor, 'solid', 2), 'Interruptor manual activado') +
      item(raya(C.hueco, 'dashed', 2), 'Intervalo sin lecturas');
  }

  // Tooltip al pasar el cursor por la gráfica: lectura más cercana (hasta 30 min de distancia).
  function activarHoverGrafica(caja, g) {
    var svg = caja.querySelector('svg');
    if (!svg) return;
    var guia = svg.querySelector('#hv-guia'), punto = svg.querySelector('#hv-punto');
    var tip = crear('div', {
      position: 'absolute', display: 'none', pointerEvents: 'none', zIndex: '2', whiteSpace: 'nowrap', padding: '4px 8px',
      background: D.panelSoft, border: '1px solid ' + D.border, borderRadius: '6px', fontSize: '0.74rem', color: '#FFFFFF'
    });
    caja.style.position = 'relative';
    caja.appendChild(tip);
    var pw = GRAF.W - GRAF.ml - GRAF.mr, ph = GRAF.H - GRAF.mt - GRAF.mb;

    function ocultar() { guia.setAttribute('visibility', 'hidden'); punto.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; }
    svg.addEventListener('mouseleave', ocultar);
    svg.addEventListener('mousemove', function (e) {
      var r = svg.getBoundingClientRect();
      var vx = (e.clientX - r.left) / r.width * GRAF.W;
      var t = g.t0 + (vx - GRAF.ml) / pw * (g.t1 - g.t0);
      var lo = 0, hi = g.puntos.length - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1;
        if (g.puntos[mid][0] < t) lo = mid + 1; else hi = mid; }
      var mejor = g.puntos[lo];
      if (lo > 0 && Math.abs(g.puntos[lo - 1][0] - t) < Math.abs(mejor[0] - t)) mejor = g.puntos[lo - 1];
      if (Math.abs(mejor[0] - t) > HUECO_SIN_LECTURAS_MIN * MS_MIN) { ocultar(); return; }
      var px = GRAF.ml + (mejor[0] - g.t0) / (g.t1 - g.t0) * pw;
      var py = GRAF.mt + ph - Math.min(g.ymax, mejor[1]) / g.ymax * ph;
      guia.setAttribute('x1', px); guia.setAttribute('x2', px);
      punto.setAttribute('cx', px); punto.setAttribute('cy', py);
      guia.setAttribute('visibility', 'visible'); punto.setAttribute('visibility', 'visible');
      tip.textContent = fmtFecha(mejor[0]) + ' · ' + fmtPct(mejor[1]);
      tip.style.display = 'block';
      tip.style.left = (px / GRAF.W * r.width) + 'px';
      tip.style.top = (py / GRAF.H * r.height - 34) + 'px';
      tip.style.transform = 'translateX(-50%)';
    });
  }

  // --- Regeneraciones de los últimos días en el expediente (v1.19) -------------------------------
  // Pedido del usuario: ver cada regeneración del móvil como un evento (cuánto duró, inicio, fin, resultado),
  // al estilo del informe de temperatura del 1153. Se consulta solo ese móvil al abrir el expediente.
  // Mismos criterios del informe Foton y del 1158/1159: racha del testigo en 1 (2 = "necesaria" no regenera);
  // rachas a menos de 15 min se juntan; menos de 2 min = abortada; entrada del DPF sin pasar de 100 °C = no calentó;
  // efectiva = el hollín bajó >= 10 pts y la entrada del DPF llegó a 450 °C.
  var DIAS_HISTORIAL_REGEN = 7;
  var ID_DIAG_TEMP_DPF = 'a4EQ0_7ZN40eiRAgigUMXtw';   // temperatura del gas de admisión del DPF
  var HIST_FUSION_MIN = 15, HIST_ABORTADA_MIN = 2, HIST_T_SIN_CALENTAR = 100, HIST_T_EFECTIVA = 450;
  var HIST_HOLLIN_ANTES_MAX_H = 3, HIST_HOLLIN_DESPUES_MIN = 60, HIST_MARGEN_GRAFICA_MIN = 90, HIST_PAUSA_DOS_MIN = 60;

  var RESULTADO_REGEN = {
    EFECTIVA: { etiqueta: 'Efectiva', color: D.verde },
    BAJO_SIN_T: { etiqueta: 'Bajó el hollín (sin dato de temperatura)', color: '#86EFAC' },
    // Bajó pero sin la temperatura de una regeneración completa: separado de "no bajó" para que la etiqueta
    // no contradiga la caída que se ve en la tarjeta (caso 1157, 24/11: bajó 66 pts con 441 °C).
    BAJO_T_BAJA: { etiqueta: 'Bajó el hollín (el DPF no llegó a ' + HIST_T_EFECTIVA + ' °C)', color: D.amarillo },
    // v1.48: bajó algo pero menos del mínimo; antes salía "No bajó el hollín" aunque la tarjeta mostrara 24 % → 15 %.
    BAJO_POCO: { etiqueta: 'Bajó menos de ' + REGEN_CAIDA_MIN_PP + ' pts', color: D.naranja },
    INCOMPLETA: { etiqueta: 'No bajó el hollín', color: D.naranja },
    SIN_CALENTAR: { etiqueta: 'No calentó el filtro', color: D.muted },
    ABORTADA: { etiqueta: 'Abortada (menos de 2 min)', color: D.muted },
    SIN_DATO: { etiqueta: 'Sin hollín para medir', color: D.muted },
    EN_CURSO: { etiqueta: 'En curso', color: D.azul }
  };

  // v1.49: "No calentó el filtro" lleva la temperatura máxima medida, para que se vea en qué se basa.
  // v1.52: cada una dice primero si fue efectiva (mismo criterio que el KPI "Efectivas"): ✓ Efectiva, ✗ No efectiva o
  // ? Sin confirmar (bajó pero sin temperatura, o sin hollín para medir), y después el motivo.
  function etiquetaRegen(s) {
    var e = RESULTADO_REGEN[s.resultado].etiqueta;
    if (s.resultado === 'SIN_CALENTAR') e += ' (máx. ' + Math.round(s.tempMax) + ' °C)';
    if (s.resultado === 'EFECTIVA') return '✓ Efectiva';
    if (s.resultado === 'EN_CURSO') return e;
    var motivo = e.charAt(0).toLowerCase() + e.slice(1);
    return (s.resultado === 'BAJO_SIN_T' || s.resultado === 'SIN_DATO' ? '? Sin confirmar · ' : '✗ No efectiva · ') + motivo;
  }

  function senalDeVehiculo(idDiag, idVeh, desdeMs, hastaMs) {
    return apiCall('Get', {
      typeName: 'StatusData',
      search: { deviceSearch: { id: idVeh }, diagnosticSearch: { id: idDiag }, fromDate: new Date(desdeMs).toISOString(), toDate: new Date(hastaMs).toISOString() }
    }).then(function (filas) {
      if ((filas || []).length >= LIMITE_PAGINA_STATUSDATA) throw new Error('Demasiadas lecturas en el período: no se pueden traer completas.');
      return aMuestras(filas);
    });
  }

  // regen, hollin (sin limpiar), temp, interruptor: [[ms, valor]] ordenados. Devuelve las sesiones, la más antigua primero.
  function sesionesHistorial(regen, hollin, temp, interruptor, ahoraMs, ignicion) {
    var crudas = [], ini = null;
    regen.forEach(function (m) {
      if (m[1] === 1) { if (ini === null) ini = m[0]; }
      else if (ini !== null) { crudas.push({ desde: ini, hasta: m[0], abierta: false }); ini = null; }
    });
    if (ini !== null) {
      // Con el testigo mudo la sesión llega hasta su última lectura: no se inventan horas sin dato.
      var ult = regen[regen.length - 1][0];
      crudas.push({ desde: ini, hasta: (ahoraMs - ult) / MS_MIN > REGEN_SIN_LECTURAS_MIN ? ult : ahoraMs, abierta: true });
    }
    // v1.68: el parpadeo de ~50 s al encender no es regeneración; antes salía como "Abortada (menos de 2 min)".
    crudas = crudas.filter(function (s) { return s.abierta || !esParpadeoEncendido(s.desde, s.hasta, ignicion); });
    // v1.56 (caso 1148, 10-12): el testigo no manda lectura al apagar; la sesión iba hasta la siguiente lectura al día
    // siguiente ("8 h 6 min" que fueron 3 min). Se corta en el primer apagado de motor dentro de la sesión.
    crudas.forEach(function (s) {
      var off = (ignicion || []).filter(function (m) { return m[1] < 1 && m[0] > s.desde && m[0] < s.hasta; })[0];
      if (off) { s.hasta = off[0]; s.abierta = false; }
    });
    // v1.70 (caso 1154, 23-12): el testigo pasa 1 -> 2 -> 1 a mitad de una regeneración (05:14 1, 05:15 2, 05:45 1, 07:09 0,
    // DPF a 487 °C y hollín 61 -> 0) y salía partida en "Abortada 1 min" + "Efectiva". Se une si estuvo en 2 hasta
    // HIST_PAUSA_DOS_MIN, sin un 0 ni apagar el motor. Medido (23 vehículos, ago-dic): 1071 casos 1->2->1, mediana 30 min en 2.
    function pausaEnDos(prev, s) { return pausaEnDosTramos(prev.hasta, s.desde, regen); }
    // v1.71 (revisión de Codex, 24-12): un apagado de motor entre dos tramos impide CUALQUIER unión, también la de < 15 min
    // (1148 17-11: 05:00:51 en 1, apaga 05:07:11, enciende 05:17:44, 1 otra vez 05:20:21 -> salía como una sola).
    function apagoEntre(prev, s) { return apagoEntreTramos(prev.hasta, s.desde, ignicion); }
    var sesiones = [];
    crudas.forEach(function (s) {
      var prev = sesiones[sesiones.length - 1];
      if (prev && !apagoEntre(prev, s) && ((s.desde - prev.hasta) / MS_MIN < HIST_FUSION_MIN || pausaEnDos(prev, s))) { prev.hasta = s.hasta; prev.abierta = s.abierta; }
      else sesiones.push(s);
    });

    var limpias = limpiarLecturasHollin(hollin);
    var flancos = [], activo = false;
    interruptor.forEach(function (m) { if (m[1] > 0 && !activo) flancos.push(m[0]); activo = m[1] > 0; });

    sesiones.forEach(function (s) {
      s.minutos = (s.hasta - s.desde) / MS_MIN;
      s.hollinAntes = null; s.hollinMin = null; s.tMin = null;
      limpias.forEach(function (p) {
        if (p[0] <= s.desde && p[0] >= s.desde - HIST_HOLLIN_ANTES_MAX_H * MS_HORA) s.hollinAntes = p[1];
        if (p[0] >= s.desde && p[0] <= s.hasta + HIST_HOLLIN_DESPUES_MIN * MS_MIN && (s.hollinMin === null || p[1] < s.hollinMin)) { s.hollinMin = p[1]; s.tMin = p[0]; }
      });
      s.caida = s.hollinAntes !== null && s.hollinMin !== null ? s.hollinAntes - s.hollinMin : null;
      s.tempMax = null;
      temp.forEach(function (p) { if (p[0] >= s.desde && p[0] <= s.hasta && (s.tempMax === null || p[1] > s.tempMax)) s.tempMax = p[1]; });
      s.manuales = flancos.filter(function (t) { return t >= s.desde - REGEN_MARGEN_MANUAL_MIN * MS_MIN && t <= s.hasta; });
      s.resultado = s.abierta ? 'EN_CURSO'
        : s.minutos < HIST_ABORTADA_MIN ? 'ABORTADA'
        : s.tempMax !== null && s.tempMax < HIST_T_SIN_CALENTAR ? 'SIN_CALENTAR'
        : s.caida === null ? 'SIN_DATO'
        : s.caida >= REGEN_CAIDA_MIN_PP && s.tempMax === null ? 'BAJO_SIN_T'
        : s.caida >= REGEN_CAIDA_MIN_PP && s.tempMax >= HIST_T_EFECTIVA ? 'EFECTIVA'
        : s.caida >= REGEN_CAIDA_MIN_PP ? 'BAJO_T_BAJA'
        : s.caida > 0 ? 'BAJO_POCO'
        : 'INCOMPLETA';
    });
    return sesiones;
  }

  // Gráfica de una regeneración: hollín desde 90 min antes hasta 90 min después, con la franja del testigo.
  // Solo números y textos fijos en el SVG (ningún dato de Geotab entra como texto).
  var GRAF_EV = { W: 960, H: 190, ml: 40, mr: 14, mt: 22, mb: 26 };
  function svgRegenEvento(s, lecturas) {
    var C = TEMA_GRAFICA, t0 = s.desde - HIST_MARGEN_GRAFICA_MIN * MS_MIN, t1 = s.hasta + HIST_MARGEN_GRAFICA_MIN * MS_MIN;
    var pts = lecturas.filter(function (p) { return p[0] >= t0 && p[0] <= t1; });
    if (!pts.length) return null;
    var vals = pts.map(function (p) { return p[1]; });
    var lo = Math.max(0, Math.floor((Math.min.apply(null, vals) - 10) / 10) * 10), hi = Math.ceil((Math.max.apply(null, vals) + 10) / 10) * 10;
    var pw = GRAF_EV.W - GRAF_EV.ml - GRAF_EV.mr, ph = GRAF_EV.H - GRAF_EV.mt - GRAF_EV.mb;
    function x(t) { return GRAF_EV.ml + Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) * pw; }
    function y(v) { return GRAF_EV.mt + ph - (v - lo) / (hi - lo) * ph; }
    function n(v) { return Math.round(v * 10) / 10; }
    var out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + GRAF_EV.W + ' ' + GRAF_EV.H + '" width="100%" role="img" aria-label="Hollín alrededor de la regeneración" style="display:block;font-family:Arial,Helvetica,sans-serif">'];
    var paso = (hi - lo) / 4;
    for (var k = 0; k <= 4; k++) {
      var v = Math.round(lo + k * paso);
      out.push('<line x1="' + GRAF_EV.ml + '" x2="' + (GRAF_EV.ml + pw) + '" y1="' + n(y(v)) + '" y2="' + n(y(v)) + '" stroke="' + C.rejilla + '"/>');
      out.push('<text x="' + (GRAF_EV.ml - 6) + '" y="' + n(y(v) + 3.5) + '" text-anchor="end" font-size="10" fill="' + C.texto + '">' + v + '</text>');
    }
    var horas = (t1 - t0) / MS_HORA, salto = (horas <= 4 ? 0.5 : horas <= 8 ? 1 : horas <= 16 ? 2 : 4) * MS_HORA;
    for (var t = Math.ceil((t0 - 5 * MS_HORA) / salto) * salto + 5 * MS_HORA; t <= t1; t += salto) {
      var p = partesBogota(t);
      out.push('<text x="' + n(x(t)) + '" y="' + (GRAF_EV.H - 8) + '" text-anchor="middle" font-size="10" fill="' + C.texto + '">' + pad2(p.h) + ':' + pad2(p.mi) + '</text>');
    }
    // Franja del testigo de regeneración, con la barra arriba como en el expediente de alertas.
    var x1 = x(s.desde), x2 = Math.max(x1 + 2, x(s.hasta));
    out.push('<rect x="' + n(x1) + '" y="' + GRAF_EV.mt + '" width="' + n(x2 - x1) + '" height="' + ph + '" fill="' + C.regenActiva + '"/>');
    out.push('<rect x="' + n(x1) + '" y="' + (GRAF_EV.mt - 6) + '" width="' + n(x2 - x1) + '" height="3" fill="' + C.regenActivaTxt + '"/>');
    out.push('<text x="' + n(x1) + '" y="' + (GRAF_EV.mt - 10) + '" font-size="9" font-weight="700" fill="' + C.regenActivaTxt + '">REGENERACIÓN</text>');
    s.manuales.forEach(function (tm) {
      out.push('<line x1="' + n(x(tm)) + '" x2="' + n(x(tm)) + '" y1="' + GRAF_EV.mt + '" y2="' + (GRAF_EV.mt + ph) + '" stroke="' + C.interruptor + '" stroke-width="1.6"/>');
    });
    // Curva: continua entre lecturas cercanas, discontinua donde faltan lecturas.
    for (var i = 1; i < pts.length; i++) {
      var hueco = pts[i][0] - pts[i - 1][0] > HUECO_SIN_LECTURAS_MIN * MS_MIN;
      out.push('<line x1="' + n(x(pts[i - 1][0])) + '" y1="' + n(y(pts[i - 1][1])) + '" x2="' + n(x(pts[i][0])) + '" y2="' + n(y(pts[i][1])) + '" stroke="' +
        (hueco ? C.hueco : C.linea) + '" stroke-width="' + (hueco ? 1.4 : 2) + '"' + (hueco ? ' stroke-dasharray="5 4"' : '') + '/>');
    }
    pts.forEach(function (pt) { out.push('<circle cx="' + n(x(pt[0])) + '" cy="' + n(y(pt[1])) + '" r="2.6" fill="' + C.linea + '"/>'); });
    // Etiquetas "Antes" y "Mín", como Mín/Máx del expediente de alertas.
    function etiqueta(tt, vv, txt) {
      var w = txt.length * 6 + 10, cx = Math.min(Math.max(x(tt), GRAF_EV.ml + w / 2), GRAF_EV.ml + pw - w / 2), cy = Math.max(GRAF_EV.mt + 2, y(vv) - 24);
      out.push('<circle cx="' + n(x(tt)) + '" cy="' + n(y(vv)) + '" r="4.5" fill="' + C.linea + '" stroke="' + C.fondo + '" stroke-width="1.5"/>');
      out.push('<rect x="' + n(cx - w / 2) + '" y="' + n(cy) + '" width="' + w + '" height="16" rx="3" fill="' + C.fondo + '" stroke="' + C.linea + '"/>');
      out.push('<text x="' + n(cx) + '" y="' + n(cy + 11.5) + '" text-anchor="middle" font-size="10" fill="#FFFFFF">' + txt + '</text>');
    }
    var antes = null;
    pts.forEach(function (pt) { if (pt[0] <= s.desde) antes = pt; });
    if (antes) etiqueta(antes[0], antes[1], 'Antes ' + Math.round(antes[1]) + ' %');
    if (s.tMin !== null && s.tMin <= t1 && (!antes || Math.round(s.hollinMin) !== Math.round(antes[1]))) etiqueta(s.tMin, s.hollinMin, 'Mín ' + Math.round(s.hollinMin) + ' %');
    out.push('</svg>');
    return out.join('');
  }

  function cajaDato(titulo, valor, sub, colorBorde) {
    var caja = crear('div', { background: D.bg, border: '1px solid ' + (colorBorde || D.border), borderRadius: '6px', padding: '10px 12px' });
    caja.appendChild(crear('div', { fontSize: '0.62rem', color: D.muted, textTransform: 'uppercase', fontWeight: '600', letterSpacing: '0.08em', marginBottom: '4px' }, titulo));
    caja.appendChild(crear('div', { fontSize: '1.15rem', color: '#FFFFFF', fontWeight: '700' }, valor));
    if (sub) caja.appendChild(crear('div', { fontSize: '0.7rem', color: D.faint, marginTop: '2px' }, sub));
    return caja;
  }

  function textoHollin(s) {
    if (s.hollinAntes === null && s.hollinMin === null) return '—';
    return (s.hollinAntes === null ? '—' : Math.round(s.hollinAntes) + ' %') + ' → ' + (s.hollinMin === null ? '—' : Math.round(s.hollinMin) + ' %');
  }

  // opciones (v1.46, ficha del vehículo): { dias, maxTarjetas }; sin ellas, el expediente de 7 días con todas las tarjetas.
  function pintarHistorialRegen(caja, sesiones, lecturasHollin, sinTestigo, opciones) {
    var dias = (opciones && opciones.dias) || DIAS_HISTORIAL_REGEN, maxTarjetas = (opciones && opciones.maxTarjetas) || Infinity;
    vaciar(caja);
    if (sinTestigo) {
      caja.appendChild(mensajeVacio('Este vehículo no reporta el testigo de regeneración en los últimos ' + dias + ' días: no se pueden listar sus regeneraciones.'));
      return;
    }
    if (!sesiones.length) {
      caja.appendChild(mensajeVacio('No regeneró en los últimos ' + dias + ' días (el testigo de regeneración no se activó).'));
      return;
    }
    var total = sesiones.reduce(function (a, s) { return a + s.minutos; }, 0);
    var larga = sesiones.reduce(function (a, s) { return s.minutos > a.minutos ? s : a; });
    var efectivas = sesiones.filter(function (s) { return s.resultado === 'EFECTIVA'; }).length;
    var resumen = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '12px' });
    resumen.appendChild(cajaDato('Regeneraciones', String(sesiones.length), 'en ' + dias + ' días'));
    resumen.appendChild(cajaDato('Tiempo regenerando', fmtDuracion(total / 60), 'suma de todas'));
    resumen.appendChild(cajaDato('La más larga', fmtDuracion(larga.minutos / 60), fmtFecha(larga.desde)));
    resumen.appendChild(cajaDato('Efectivas', efectivas + ' de ' + sesiones.length, 'bajó ≥ ' + REGEN_CAIDA_MIN_PP + ' pts y llegó a ' + HIST_T_EFECTIVA + ' °C'));
    caja.appendChild(resumen);
    caja.appendChild(crear('div', { fontSize: '0.74rem', color: D.muted, margin: '-4px 0 12px 0' },
      'Solo regeneraciones activas (la ECU enciende el testigo). Las bajadas de hollín manejando, sin testigo, son regeneración pasiva y se ven solo en la gráfica.'));

    // Barras de duración, la más reciente arriba.
    var recientes = sesiones.slice().reverse();
    var maxMin = Math.max.apply(null, sesiones.map(function (s) { return s.minutos; })) || 1;
    var barras = crear('div', { background: D.bg, border: '1px solid ' + D.border, borderRadius: '6px', padding: '10px 12px', marginBottom: '14px' });
    barras.appendChild(crear('div', { fontSize: '0.78rem', fontWeight: '600', color: '#CBD5E1', marginBottom: '8px' },
      'Cuánto duró cada una (la más reciente arriba' + (recientes.length > maxTarjetas ? '; las ' + maxTarjetas + ' más recientes' : '') + ')'));
    recientes.slice(0, maxTarjetas).forEach(function (s) {
      var res = RESULTADO_REGEN[s.resultado];
      var fila = crear('div', { display: 'grid', gridTemplateColumns: '92px 1fr', alignItems: 'center', gap: '8px', margin: '3px 0', fontSize: '0.74rem' });
      fila.appendChild(crear('span', { color: D.muted, whiteSpace: 'nowrap' }, fmtFecha(s.desde)));
      var pista = crear('div', { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' });
      pista.appendChild(crear('div', { height: '12px', borderRadius: '0 4px 4px 0', background: res.color, flex: 'none', width: Math.max(0.8, s.minutos / maxMin * 60) + '%' }));
      pista.appendChild(crear('span', { color: D.textSoft, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
        fmtDuracion(s.minutos / 60) + ' · ' + textoHollin(s) + ' · ' + etiquetaRegen(s)));
      fila.appendChild(pista);
      barras.appendChild(fila);
    });
    caja.appendChild(barras);

    // Una tarjeta por regeneración (en la ficha, las MAX_TARJETAS_FICHA más recientes y un botón para ver el resto).
    var tarjetas = crear('div');
    caja.appendChild(tarjetas);
    function tarjeta(s, i) {
      var res = RESULTADO_REGEN[s.resultado];
      var t = crear('div', { background: D.panelAlt, border: '1px solid ' + D.border, borderLeft: '3px solid ' + res.color, borderRadius: '6px', padding: '10px 12px', marginBottom: '12px' });
      t.appendChild(crear('div', { fontSize: '0.74rem', fontWeight: '700', color: res.color, letterSpacing: '0.04em', marginBottom: '8px' },
        'REGENERACIÓN ' + (sesiones.length - i) + ' · ' + (s.manuales.length ? 'MANUAL (botón ' + fmtFecha(s.manuales[0]) + ')' : 'AUTOMÁTICA') + ' · ' + etiquetaRegen(s).toUpperCase()));
      var cajas = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginBottom: '8px' });
      cajas.appendChild(cajaDato('Duración', fmtDuracion(s.minutos / 60), s.abierta ? 'sigue activa' : null, res.color));
      cajas.appendChild(cajaDato('Inicio', fmtFechaSeg(s.desde)));
      cajas.appendChild(cajaDato('Fin', s.abierta ? 'en curso' : fmtFechaSeg(s.hasta)));
      cajas.appendChild(cajaDato('Hollín', textoHollin(s), s.caida === null ? 'sin lectura antes o después' : s.caida >= 0 ? 'bajó ' + Math.round(s.caida) + ' pts' : 'subió ' + Math.round(-s.caida) + ' pts'));
      cajas.appendChild(cajaDato('Temp. máx. DPF', s.tempMax === null ? '—' : Math.round(s.tempMax) + ' °C', 'entrada del filtro'));
      t.appendChild(cajas);
      var svg = svgRegenEvento(s, lecturasHollin);
      var g = crear('div', { background: D.bg, border: '1px solid ' + D.border, borderRadius: '6px', padding: '6px 8px 2px 8px' });
      if (svg) g.innerHTML = svg;
      else g.appendChild(crear('div', { padding: '18px', textAlign: 'center', color: D.faint, fontStyle: 'italic', fontSize: '0.78rem' }, 'Sin lecturas de hollín alrededor de esta regeneración.'));
      t.appendChild(g);
      tarjetas.appendChild(t);
    }
    recientes.slice(0, maxTarjetas).forEach(tarjeta);
    if (recientes.length > maxTarjetas) {
      var mas = crear('button', { margin: '0 0 12px 0', padding: '7px 14px', background: 'transparent', border: '1px solid ' + D.border, borderRadius: '6px',
        color: D.textSoft, fontFamily: T.font, fontSize: '0.8rem', cursor: 'pointer' }, 'Mostrar las ' + (recientes.length - maxTarjetas) + ' más antiguas');
      mas.type = 'button';
      mas.addEventListener('click', function () {
        recientes.slice(maxTarjetas).forEach(function (s, k) { tarjeta(s, maxTarjetas + k); });
        mas.parentNode.removeChild(mas);
      });
      caja.appendChild(mas);
    }
    caja.appendChild(crear('div', { fontSize: '0.7rem', color: D.faint, fontStyle: 'italic' },
      'Franja azul: testigo de regeneración activo. Línea amarilla: botón de regeneración manual. Línea discontinua: más de ' + HUECO_SIN_LECTURAS_MIN +
      ' min sin lecturas. Hollín "antes → mín": última lectura antes de empezar y la más baja hasta 1 h después de terminar.'));
  }

  // Regeneraciones de 7 días de un vehículo: promesa de { sesiones, lecturas, sinTestigo }.
  function cargarHistorialRegen(r) {
    var ahora = Date.now(), desde = ahora - DIAS_HISTORIAL_REGEN * MS_DIA;
    var antes = desde - HIST_HOLLIN_ANTES_MAX_H * MS_HORA;   // hollín previo a la primera regeneración
    return Promise.all([
      senalDeVehiculo(ID_DIAG_REGEN_ACTIVA, r.id, desde, ahora),
      senalDeVehiculo(ID_DIAG_HOLLIN, r.id, antes, ahora),
      senalDeVehiculo(ID_DIAG_TEMP_DPF, r.id, desde, ahora),
      senalDeVehiculo(ID_DIAG_INTERRUPTOR, r.id, desde, ahora),
      senalDeVehiculo(ID_DIAG_IGNICION, r.id, desde, ahora).catch(function () { return []; })
    ]).then(function (s) {
      return { sesiones: sesionesHistorial(s[0], s[1], s[2], s[3], ahora, s[4]), lecturas: lecturasParaGrafica(s[1]), sinTestigo: !s[0].length };
    });
  }

  function seccionHistorialRegen(r) {
    var sec = crear('div', { marginTop: '22px' });
    sec.appendChild(crear('h4', { margin: '0 0 10px 0', fontSize: '1.05rem', fontWeight: '700', color: '#FFFFFF' }, 'Regeneraciones de los últimos ' + DIAS_HISTORIAL_REGEN + ' días'));
    var caja = crear('div');
    caja.appendChild(crear('div', { padding: '18px', color: D.muted, fontSize: '0.8rem' }, 'Consultando las regeneraciones de ' + DIAS_HISTORIAL_REGEN + ' días en Geotab…'));
    sec.appendChild(caja);
    var promesa = cargarHistorialRegen(r);
    promesa.then(function (h) {
      pintarHistorialRegen(caja, h.sesiones, h.lecturas, h.sinTestigo);
    }, function (err) {
      vaciar(caja);
      caja.appendChild(crear('div', { padding: '14px', color: D.rojo, fontSize: '0.8rem' }, 'No se pudieron traer las regeneraciones: ' + describirError(err)));
    });
    return sec;
  }

  // --- Imagen para compartir (WhatsApp) ---------------------------------------------------------
  // El expediente se dibuja en un canvas (sin librerías ni HTML intermedio) y sale como PNG vertical:
  // se copia al portapapeles para pegarlo en el grupo, o se descarga para adjuntarlo. Mismo estilo
  // oscuro del modal. A 2x para que el texto se lea nítido en el celular.
  var FUENTE_IMG = "'Inter', -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
  var ANCHO_IMG = 1080, MARGEN_IMG = 40, ESCALA_IMG = 2;

  function rectRedondeado(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Parte un texto en líneas que caben en el ancho dado (con ctx.font ya puesto). La primera
  // línea puede tener otro ancho: se usa cuando hay una etiqueta en negrita delante.
  function partirTexto(ctx, texto, anchoPrimera, anchoResto) {
    var lineas = [], actual = '';
    String(texto).split(' ').forEach(function (palabra) {
      var prueba = actual ? actual + ' ' + palabra : palabra;
      var limite = lineas.length ? anchoResto : anchoPrimera;
      if (actual && ctx.measureText(prueba).width > limite) { lineas.push(actual); actual = palabra; } else actual = prueba;
    });
    if (actual) lineas.push(actual);
    return lineas;
  }

  // Dibuja todo el expediente y devuelve la altura que ocupa. Se llama dos veces: una sobre un
  // canvas de medida (para saber el alto) y otra sobre el canvas final.
  function dibujarExpediente(ctx, m, imgGrafica) {
    var W = ANCHO_IMG, M = MARGEN_IMG, IW = W - 2 * M, F = FUENTE_IMG;
    var r = m.r, chip = CHIP_OSCURO[m.chipNivel], C = TEMA_GRAFICA;
    var y = 0;
    ctx.textBaseline = 'alphabetic';

    function texto(t, x, yy, fuente, color, alinear) {
      ctx.font = fuente; ctx.fillStyle = color; ctx.textAlign = alinear || 'left';
      ctx.fillText(t, x, yy);
    }
    function ancho(t, fuente) { ctx.font = fuente; return ctx.measureText(t).width; }

    // Cabecera
    ctx.fillStyle = D.panelAlt; ctx.fillRect(0, 0, W, 104);
    ctx.fillStyle = D.border; ctx.fillRect(0, 104, W, 1);
    texto('EXPEDIENTE DEL MÓVIL', M, 50, '700 30px ' + F, '#FFFFFF');
    texto('Datos al ' + fmtFechaCompleta(m.ahora) + ' · ' + r.ciudad, M, 82, '400 19px ' + F, D.muted);
    y = 138;
    texto(('Seguimiento de regeneración DPF · ' + r.ciudad).toUpperCase(), M, y + 14, '700 16px ' + F, D.muted);
    y += 38;

    // v1.24 (pedido del usuario 26/11 con un diseño de referencia): banda con borde azul y la marca en pastilla, ícono DPF
    // junto al título, sin "Qué hacer" (solo la nota del testigo), íconos en los recuadros, "hace X" en pastilla y el
    // hollín actual con color y barra. La imagen termina en la gráfica.
    var AZUL = '#3B82F6', AMBAR = '#FAAD14';
    function pastilla(t, x, yy, fuente, fondo, borde, color) {   // devuelve el ancho
      var w = ancho(t, fuente) + 24;
      rectRedondeado(ctx, x, yy, w, 34, 7);
      ctx.fillStyle = fondo; ctx.fill();
      if (borde) { ctx.strokeStyle = borde; ctx.stroke(); }
      texto(t, x + 12, yy + 23, fuente, color);
      return w;
    }
    function icono(tipo, x, yy, color) {   // íconos de línea de 18 px, dibujados a mano (no hay librerías)
      ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      if (tipo === 'reloj') {
        ctx.arc(x + 9, yy + 9, 8, 0, Math.PI * 2); ctx.moveTo(x + 9, yy + 4); ctx.lineTo(x + 9, yy + 9); ctx.lineTo(x + 13, yy + 11);
      } else if (tipo === 'calendario') {
        rectRedondeado(ctx, x + 1, yy + 3, 16, 15, 2); ctx.moveTo(x + 1, yy + 8); ctx.lineTo(x + 17, yy + 8);
        ctx.moveTo(x + 5, yy); ctx.lineTo(x + 5, yy + 5); ctx.moveTo(x + 13, yy); ctx.lineTo(x + 13, yy + 5);
      }
      ctx.stroke(); ctx.restore();
    }

    // Banda del móvil: si el nombre, el chip y la marca no caben en una fila, el chip y la marca bajan.
    var textoMovil = 'MÓVIL ' + m.codigo + (m.placa ? ' · ' + m.placa : '');
    var wMovil = ancho(textoMovil, '700 46px ' + F);
    var wChip = ancho(m.chipTexto, '700 17px ' + F) + 40;
    var wMarca = ancho(r.marca, '600 19px ' + F) + 24;
    var enUnaFila = wMovil + 48 + wChip + 12 + wMarca + 40 <= IW;
    var altoBanda = enUnaFila ? 104 : 166;
    ctx.save();
    rectRedondeado(ctx, M, y, IW, altoBanda, 10);
    ctx.fillStyle = D.panelSoft; ctx.fill();
    ctx.strokeStyle = AZUL; ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
    texto(textoMovil, M + 24, y + 68, '700 46px ' + F, '#FFFFFF');
    var gx = enUnaFila ? M + IW - 24 - wMarca - 12 - wChip : M + 24;
    var gy = enUnaFila ? y + 33 : y + 100;
    rectRedondeado(ctx, gx, gy, wChip, 38, 6);
    ctx.fillStyle = chip.fondo; ctx.fill();
    ctx.strokeStyle = chip.borde; ctx.stroke();
    ctx.beginPath(); ctx.arc(gx + 17, gy + 19, 4.5, 0, Math.PI * 2); ctx.fillStyle = chip.texto; ctx.fill();
    texto(m.chipTexto, gx + 30, gy + 26, '700 17px ' + F, chip.texto);
    rectRedondeado(ctx, gx + wChip + 12, gy + 2, wMarca, 34, 6);
    ctx.fillStyle = D.border; ctx.fill();
    texto(r.marca, gx + wChip + 24, gy + 25, '600 19px ' + F, '#E2E8F0');
    y += altoBanda + 30;

    // Título, con el ícono de la lámpara DPF cuando está encendida.
    var xTitulo = M;
    if (r.abierto) {
      ctx.save();
      rectRedondeado(ctx, M, y + 8, 46, 30, 6); ctx.strokeStyle = AMBAR; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.restore();
      texto('DPF', M + 23, y + 29, '800 14px ' + F, AMBAR, 'center');
      xTitulo = M + 60;
    }
    ctx.font = '700 34px ' + F;
    partirTexto(ctx, m.titulo, IW - (xTitulo - M), IW - (xTitulo - M)).forEach(function (linea) {
      texto(linea, xTitulo, y + 34, '700 34px ' + F, '#FFFFFF');
      y += 44;
    });
    y += 12;

    // Nota del testigo o del motor, sobre fondo ámbar (sin "Qué hacer", pedido del usuario).
    if (m.nota) {
      var pad = 20, barra = 6, interior = IW - barra - pad * 2;
      ctx.font = '400 20px ' + F;
      var lineasNota = partirTexto(ctx, m.nota, interior, interior);
      var altoCaja = pad * 2 + lineasNota.length * 28 - 6;
      ctx.save();
      rectRedondeado(ctx, M, y, IW, altoCaja, 6);
      ctx.clip();
      ctx.fillStyle = 'rgba(250,173,20,0.12)'; ctx.fillRect(M, y, IW, altoCaja);
      ctx.fillStyle = AMBAR; ctx.fillRect(M, y, barra, altoCaja);
      ctx.restore();
      lineasNota.forEach(function (linea, k) { texto(linea, M + barra + pad, y + pad + 21 + k * 28, '400 20px ' + F, '#E2E8F0'); });
      y += altoCaja + 26;
    }

    // Tarjetas de datos: 3 en una fila, o 2x2 cuando son 4
    var columnas = m.tarjetas.length >= 4 ? 2 : m.tarjetas.length, hueco = 16;
    var wTarjeta = (IW - hueco * (columnas - 1)) / columnas;
    var filasTarjetas = Math.ceil(m.tarjetas.length / columnas);
    for (var fila = 0; fila < filasTarjetas; fila++) {
      var fragmento = m.tarjetas.slice(fila * columnas, (fila + 1) * columnas);
      ctx.font = '400 16px ' + F;
      var altoFila = Math.max.apply(null, fragmento.map(function (c) {
        return 96 + (c.sub && !c.pastilla ? partirTexto(ctx, c.sub, wTarjeta - 32, wTarjeta - 32).length * 22 : 0) + (c.nivel ? 18 : 0);
      }));
      fragmento.forEach(function (c, j) {
        var x = M + j * (wTarjeta + hueco);
        rectRedondeado(ctx, x, y, wTarjeta, altoFila, 8);
        ctx.fillStyle = D.bg; ctx.fill();
        ctx.strokeStyle = D.border; ctx.stroke();
        var xTit = x + 16;
        if (c.icono) { icono(c.icono, x + 16, y + 15, D.muted); xTit += 28; }
        texto(c.titulo.toUpperCase(), xTit, y + 30, '600 14px ' + F, D.muted);
        var tam = 34;
        while (tam > 22 && ancho(c.valor, '700 ' + tam + 'px ' + F) > wTarjeta - 32 - (c.pastilla ? ancho(c.pastilla, '600 16px ' + F) + 40 : 0)) tam -= 2;
        var sobre = c.nivel && c.nivel.valor > c.nivel.umbral;
        texto(c.valor, x + 16, y + 72, '700 ' + tam + 'px ' + F, sobre ? '#FF6B6D' : '#FFFFFF');
        if (c.pastilla) pastilla(c.pastilla, x + 28 + ancho(c.valor, '700 ' + tam + 'px ' + F), y + 46, '600 16px ' + F, 'rgba(45,212,191,0.15)', 'rgba(45,212,191,0.45)', '#5EEAD4');
        ctx.font = '400 16px ' + F;
        if (c.sub && !c.pastilla) partirTexto(ctx, c.sub, wTarjeta - 32, wTarjeta - 32).forEach(function (linea, k) {
          texto(linea, x + 16, y + 98 + k * 22, '400 16px ' + F, '#8B98AB');
        });
        if (c.nivel) {   // barra del hollín sobre 0-200 %, con la marca del umbral de la marca
          var bx = x + 16, by = altoFila + y - 26, bw = wTarjeta - 32, frac = Math.max(0, Math.min(1, c.nivel.valor / 200));
          rectRedondeado(ctx, bx, by, bw, 10, 5); ctx.fillStyle = D.border; ctx.fill();
          if (frac > 0) { rectRedondeado(ctx, bx, by, Math.max(10, bw * frac), 10, 5); ctx.fillStyle = sobre ? '#FF6B6D' : D.verde; ctx.fill(); }
          ctx.fillStyle = '#FFFFFF'; ctx.fillRect(bx + bw * Math.min(1, c.nivel.umbral / 200) - 1, by - 3, 2, 16);
        }
      });
      y += altoFila + hueco;
    }
    y += 10;

    // Gráfica de hollín. En la imagen lleva el % de cada pico y valle y cuánto subió o bajó (v1.23, pedido del usuario
    // el 26/11 con la imagen del 1151: en el celular no se distinguía cuánto sube y baja).
    var anchoGraf = IW - 24, altoGraf = anchoGraf * GRAF.H / GRAF.W;
    var leyenda = [
      { caja: true, color: C.lampara, borde: C.lamparaTxt, t: 'Lámpara DPF encendida' },
      { color: C.regen, trazo: [3, 5], t: 'Bajada de hollín (activa o pasiva)' },
      { color: C.interruptor, trazo: [], t: 'Interruptor manual activado' },
      { color: C.hueco, trazo: [8, 6], t: 'Intervalo sin lecturas' }
    ];
    if (m.grafica && m.grafica.regen.length) leyenda.splice(1, 0, { caja: true, color: C.regenActiva, borde: C.regenActivaTxt, t: 'Regeneración activa o pedida (testigo)' });
    var posiciones = [], lx = M + 16, ly = 0, filasLeyenda = 1;
    if (imgGrafica) {
      leyenda.forEach(function (it) {
        var w = 32 + 10 + ancho(it.t, '400 16px ' + F);
        if (lx + w > M + IW - 16) { lx = M + 16; ly += 28; filasLeyenda++; }
        posiciones.push({ it: it, x: lx, dy: ly });
        lx += w + 24;
      });
    }
    var altoCajaGraf = 58 + (imgGrafica ? 10 + altoGraf + 12 + filasLeyenda * 28 + 6 : 96);
    rectRedondeado(ctx, M, y, IW, altoCajaGraf, 8);
    ctx.fillStyle = D.bg; ctx.fill();
    ctx.strokeStyle = D.border; ctx.stroke();
    ctx.fillStyle = D.border; ctx.fillRect(M, y + 58, IW, 1);
    texto(TITULO_GRAFICA, M + 16, y + 36, '600 19px ' + F, '#CBD5E1');
    texto(m.grafica ? 'Desde ' + fmtFecha(m.grafica.t0) + ' · hora Bogotá' : 'Últimas 48 h · hora Bogotá', M + IW - 16, y + 36, '400 15px ' + F, D.faint, 'right');
    if (imgGrafica) {
      ctx.drawImage(imgGrafica, M + 12, y + 68, anchoGraf, altoGraf);
      var yLey = y + 68 + altoGraf + 24;
      posiciones.forEach(function (p) {
        var cy = yLey + p.dy;
        if (p.it.caja) {
          ctx.fillStyle = p.it.color; ctx.fillRect(p.x, cy - 12, 26, 16);
          ctx.strokeStyle = p.it.borde; ctx.lineWidth = 1; ctx.strokeRect(p.x + 0.5, cy - 11.5, 25, 15);
        } else {
          ctx.strokeStyle = p.it.color; ctx.lineWidth = 3; ctx.setLineDash(p.it.trazo);
          ctx.beginPath(); ctx.moveTo(p.x, cy - 4); ctx.lineTo(p.x + 30, cy - 4); ctx.stroke();
          ctx.setLineDash([]); ctx.lineWidth = 1;
        }
        texto(p.it.t, p.x + 40, cy, '400 16px ' + F, D.muted);
      });
    } else {
      texto('Este vehículo no reportó hollín en las últimas 48 h: no hay gráfica para mostrar.', M + IW / 2, y + 58 + 54,
        'italic 400 19px ' + F, D.faint, 'center');
    }
    y += altoCajaGraf + 20;

    ctx.font = 'italic 400 15px ' + F;
    partirTexto(ctx, 'Etiquetas: % en cada pico y valle; ▲ rojo cuánto subió, ▼ verde cuánto bajó (cambios de ' + TRAMO_HOLLIN_MIN_PP +
      ' puntos o más). Línea discontinua: intervalo sin lecturas (más de ' + HUECO_SIN_LECTURAS_MIN + ' min). La banda ALTA marca donde suele encenderse la lámpara (cerca de ' +
      HOLLIN_LAMPARA_APROX + ' %).', IW, IW).forEach(function (linea) {
      texto(linea, M, y + 14, 'italic 400 15px ' + F, D.faint);
      y += 22;
    });
    y += 18;
    ctx.fillStyle = D.border; ctx.fillRect(0, y, W, 1);
    texto('Seguimiento de Regeneraciones DPF · datos al ' + fmtFechaCompleta(m.ahora), W / 2, y + 36, '400 15px ' + F, D.faint, 'center');
    return y + 60;
  }

  // El SVG de la gráfica se rasteriza como imagen y se pega en el canvas. Primero por data: URI; si el
  // navegador no la acepta, por blob:.
  function svgAImagen(svg) {
    function cargar(url) {
      return new Promise(function (ok, fallo) {
        var img = new Image();
        img.onload = function () { ok(img); };
        img.onerror = function () { fallo(new Error('No se pudo dibujar la gráfica.')); };
        img.src = url;
      });
    }
    return cargar('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)).catch(function () {
      var url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      return cargar(url).then(function (img) { URL.revokeObjectURL(url); return img; }, function (err) { URL.revokeObjectURL(url); throw err; });
    });
  }

  // --- Picos y valles del hollín para las etiquetas de la gráfica de la imagen (v1.23) -------------------------------------------------
  // Zigzag: un tramo termina en el extremo (pico o valle) cuando el hollín se devuelve TRAMO_HOLLIN_MIN_PP o más desde
  // ahí; los vaivenes menores quedan dentro del tramo. El último tramo llega hasta la lectura más reciente.
  // v1.54: 8 → 5 (pedido del usuario 10/12): también se etiquetan los movimientos medianos, no solo los grandes.
  var TRAMO_HOLLIN_MIN_PP = 5;
  function tramosHollin(puntos, umbral) {
    if (!puntos || puntos.length < 2) return [];
    var piv = [puntos[0]], ext = null, dir = 0;   // dir: 1 subiendo, -1 bajando, 0 aún sin rumbo
    for (var i = 1; i < puntos.length; i++) {
      var p = puntos[i];
      if (dir === 0) {
        if (Math.abs(p[1] - piv[0][1]) >= umbral) { dir = p[1] > piv[0][1] ? 1 : -1; ext = p; }
      } else if ((p[1] - ext[1]) * dir >= 0) {
        ext = p;                                                   // sigue en el mismo rumbo
      } else if (Math.abs(ext[1] - p[1]) >= umbral) {
        piv.push(ext); dir = -dir; ext = p;                        // se devolvió: el extremo cierra el tramo
      }
    }
    var ultimo = puntos[puntos.length - 1];
    if (ext) piv.push(ext);
    // Lo que pasó después del último extremo, solo si se movió el umbral o más (un -1 pt al final es ruido) o si no hubo rumbo.
    if (ultimo[0] > piv[piv.length - 1][0] && (!ext || Math.abs(ultimo[1] - ext[1]) >= umbral)) piv.push(ultimo);
    var tramos = [];
    for (var k = 1; k < piv.length; k++) tramos.push({ t0: piv[k - 1][0], v0: piv[k - 1][1], t1: piv[k][0], v1: piv[k][1] });
    return tramos;
  }

  function generarImagenExpediente(m) {
    // Se rasteriza al doble de tamaño para que no se vea borrosa al escalarla en el canvas de 2x.
    var promesaGrafica = m.grafica
      ? svgAImagen(svgHollin(m.grafica).replace('width="100%"', 'width="' + (GRAF.W * 2) + '" height="' + (GRAF.H * 2) + '"'))
      : Promise.resolve(null);
    return promesaGrafica.then(function (img) {
      var medida = document.createElement('canvas');
      medida.width = ANCHO_IMG; medida.height = 4000;
      var alto = Math.ceil(dibujarExpediente(medida.getContext('2d'), m, img));

      var lienzo = document.createElement('canvas');
      lienzo.width = ANCHO_IMG * ESCALA_IMG; lienzo.height = alto * ESCALA_IMG;
      var ctx = lienzo.getContext('2d');
      ctx.scale(ESCALA_IMG, ESCALA_IMG);
      ctx.fillStyle = D.panel; ctx.fillRect(0, 0, ANCHO_IMG, alto);
      dibujarExpediente(ctx, m, img);
      return new Promise(function (ok, fallo) {
        lienzo.toBlob(function (blob) { if (blob) ok(blob); else fallo(new Error('No se pudo crear la imagen.')); }, 'image/png');
      });
    });
  }

  function nombreImagenExpediente(m) {
    var p = partesBogota(m.ahora);
    return 'Expediente_DPF_' + slug(m.r.nombre) + '_' + p.a + pad2(p.m + 1) + pad2(p.d) + '_' + pad2(p.h) + pad2(p.mi) + '.png';
  }

  function descargarImagenExpediente(m, avisar) {
    avisar('Generando imagen…');
    return generarImagenExpediente(m).then(function (blob) {
      descargarArchivo(nombreImagenExpediente(m), blob, 'image/png');
      avisar('Imagen descargada: adjúntala en el grupo de WhatsApp.');
    }, function (err) { avisar('No se pudo generar la imagen: ' + describirError(err)); });
  }

  // Copia la imagen al portapapeles para pegarla (Ctrl+V) en WhatsApp. Si el navegador no deja
  // copiar imágenes, la descarga en su lugar. La promesa va dentro del ClipboardItem para no perder
  // el permiso del clic mientras se dibuja.
  function copiarImagenExpediente(m, avisar) {
    avisar('Generando imagen…');
    var promesa = generarImagenExpediente(m);
    function descargarDeRespaldo() {
      return promesa.then(function (b) {
        descargarArchivo(nombreImagenExpediente(m), b, 'image/png');
        avisar('No se pudo copiar al portapapeles: se descargó la imagen, adjúntala en WhatsApp.');
      });
    }
    var puedeCopiar = navigator.clipboard && navigator.clipboard.write && window.ClipboardItem;
    var copia = puedeCopiar ? navigator.clipboard.write([new ClipboardItem({ 'image/png': promesa })]) : Promise.reject(new Error('sin portapapeles'));
    return copia.then(function () {
      avisar('✓ Imagen copiada: pégala en el grupo de WhatsApp (Ctrl+V).');
    }, function () {
      return descargarDeRespaldo();
    }).catch(function (err) {
      avisar('No se pudo generar la imagen: ' + describirError(err));
    });
  }

  // --- Modal ---------------------------------------------------------------------------------
  var ALTO_BARRA_MYGEOTAB = 56;   // barra negra superior de MyGeotab (unos 48 px) más un respiro
  var expedienteAbierto = null;   // { superposicion, foco, desbordeBody, alTeclado }

  function cerrarExpediente() {
    if (!expedienteAbierto) return;
    document.removeEventListener('keydown', expedienteAbierto.alTeclado);
    document.body.style.overflow = expedienteAbierto.desbordeBody;
    if (expedienteAbierto.superposicion.parentNode) expedienteAbierto.superposicion.parentNode.removeChild(expedienteAbierto.superposicion);
    var foco = expedienteAbierto.foco;
    expedienteAbierto = null;
    if (foco && foco.focus) foco.focus();
  }

  // variante: 'verde' (acción principal), 'gris' o 'borde'
  function botonExpediente(texto, icono, variante) {
    var ESTILOS = {
      verde: { fondo: D.verde, hover: '#00E699', color: '#06210F', borde: 'none' },
      gris: { fondo: D.panelSoft, hover: D.border, color: '#FFFFFF', borde: '1px solid ' + D.border },
      borde: { fondo: 'transparent', hover: 'rgba(255,255,255,0.06)', color: D.muted, borde: '1px solid ' + D.border }
    };
    var e = ESTILOS[variante];
    var b = crear('button', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '7px 14px', borderRadius: '6px', cursor: 'pointer',
      fontFamily: T.font, fontSize: '0.84rem', fontWeight: variante === 'verde' ? '700' : '400',
      color: e.color, background: e.fondo, border: e.borde, transition: 'background 0.15s'
    });
    b.type = 'button';
    b.appendChild(crearIcono(icono, '15px'));
    b.appendChild(crear('span', {}, texto));
    b.addEventListener('mouseenter', function () { if (!b.disabled) b.style.background = e.hover; });
    b.addEventListener('mouseleave', function () { b.style.background = e.fondo; });
    return b;
  }

  function abrirExpediente(r) {
    cerrarExpediente();
    var m = modeloExpediente(r);

    // top: la barra superior de MyGeotab queda por encima de cualquier capa del add-in y tapaba la
    // cabecera del modal; la superposición empieza por debajo de ella.
    var superposicion = crear('div', {
      position: 'fixed', top: ALTO_BARRA_MYGEOTAB + 'px', left: '0', right: '0', bottom: '0', zIndex: '10000', overflowY: 'auto',
      background: 'rgba(8,10,16,0.74)', padding: '0 16px 24px 16px', boxSizing: 'border-box', fontFamily: T.font
    });
    superposicion.setAttribute('role', 'dialog');
    superposicion.setAttribute('aria-modal', 'true');
    superposicion.setAttribute('aria-label', 'Expediente del móvil ' + r.nombre);
    superposicion.addEventListener('mousedown', function (e) { if (e.target === superposicion) cerrarExpediente(); });

    var tarjeta = crear('div', {
      width: '100%', maxWidth: '1024px', margin: '16px auto 0 auto', color: D.text,
      background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', boxShadow: '0 25px 50px rgba(0,0,0,0.5)'
    });

    // Cabecera
    // Cabecera fija (sticky): los botones siguen a la vista aunque se desplace el contenido.
    var cab = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px',
      position: 'sticky', top: '0', zIndex: '3', borderRadius: '8px 8px 0 0',
      background: D.panelAlt, borderBottom: '1px solid ' + D.border, padding: '14px 20px'
    });
    var titulos = crear('div');
    titulos.appendChild(crear('h2', { margin: '0', fontSize: '1.25rem', fontWeight: '700', color: '#FFFFFF', letterSpacing: '0.04em', textTransform: 'uppercase' }, 'Expediente del móvil'));
    titulos.appendChild(crear('p', { margin: '4px 0 0 0', fontSize: '0.74rem', color: D.muted }, 'Datos al ' + fmtFechaCompleta(m.ahora) + ' · ' + r.ciudad));
    cab.appendChild(titulos);

    var derecha = crear('div', { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' });
    var botones = crear('div', { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' });
    var botonCopiar = botonExpediente('Copiar imagen', 'copiar', 'verde');
    var botonDescargar = botonExpediente('Descargar imagen', 'descargar', 'gris');
    var botonCerrar = botonExpediente('Cerrar', 'cerrar', 'borde');
    var aviso = crear('div', { fontSize: '0.74rem', color: D.verde, maxWidth: '360px', textAlign: 'right', lineHeight: '1.35' });
    // Mientras se dibuja la imagen los dos botones quedan bloqueados para no lanzarla dos veces.
    function conImagen(accion) {
      return function () {
        botonCopiar.disabled = botonDescargar.disabled = true;
        botonCopiar.style.opacity = botonDescargar.style.opacity = '0.6';
        accion(m, function (t) { aviso.textContent = t; }).then(function () {
          botonCopiar.disabled = botonDescargar.disabled = false;
          botonCopiar.style.opacity = botonDescargar.style.opacity = '1';
        });
      };
    }
    botonCopiar.addEventListener('click', conImagen(copiarImagenExpediente));
    botonDescargar.addEventListener('click', conImagen(descargarImagenExpediente));
    botonCerrar.addEventListener('click', cerrarExpediente);
    // v1.46: el mismo modo de la pestaña Ficha ("Avisos solo de este vehículo"), a mano donde se mira el móvil.
    var botonSolo = botonExpediente('', 'campana', 'gris');
    function pintarSolo() {
      var activo = ficha.soloAvisos && ficha.id === r.id;
      botonSolo.lastChild.textContent = activo ? 'Avisos solo de este móvil: encendido' : 'Avisos solo de este móvil';
      botonSolo.style.color = activo ? D.naranja : '#FFFFFF';
      botonSolo.style.borderColor = activo ? D.naranja : D.border;
      botonSolo.setAttribute('aria-pressed', activo ? 'true' : 'false');
    }
    botonSolo.title = 'Dora y la alarma avisan solo de este móvil hasta que lo apagues o salgas del add-in.';
    botonSolo.addEventListener('click', function () {
      var activar = !(ficha.soloAvisos && ficha.id === r.id);
      if (activar && ficha.id !== r.id) {   // la ficha pasa a este móvil (se consulta al abrir la pestaña)
        ficha.id = r.id; ficha.estado = ''; ficha.datos = null; ficha.pedido++; ficha.todosCodigos = false;
      }
      ponerSoloAvisos(activar);   // repinta el tablero de fondo con la franja naranja
      pintarSolo();
    });
    pintarSolo();
    botones.appendChild(botonSolo);
    var botonResumen = botonExpediente('Resumen ' + RES24_H + ' h', 'reloj', 'gris');   // v1.60
    botonResumen.title = 'Regeneraciones, códigos de falla y estado de las últimas ' + RES24_H + ' h en una imagen.';
    botonResumen.addEventListener('click', function () { abrirResumen24h(r); });
    botones.appendChild(botonResumen);
    botones.appendChild(botonCopiar);
    botones.appendChild(botonDescargar);
    botones.appendChild(botonCerrar);
    derecha.appendChild(botones);
    derecha.appendChild(aviso);
    cab.appendChild(derecha);
    tarjeta.appendChild(cab);

    // Cuerpo
    var cuerpo = crear('div', { padding: '18px 20px 20px 20px' });
    cuerpo.appendChild(crear('h3', { margin: '0 0 10px 0', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.14em', textTransform: 'uppercase', color: D.muted },
      'Seguimiento de regeneración DPF · ' + r.ciudad));

    // v1.53 (pedido del usuario 10/12): el modal se ve como la imagen de Telegram (dibujarExpediente): banda con borde
    // azul y marca en pastilla, ícono DPF junto al título, sin "Qué hacer" (solo la nota sobre fondo ámbar), íconos en
    // los recuadros, "hace X" en pastilla y el hollín actual con color y barra.
    var chip = CHIP_OSCURO[m.chipNivel], AMBAR = '#FAAD14';
    var banda = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '18px',
      background: D.panelSoft, border: '2px solid #3B82F6', borderRadius: '10px', padding: '16px 20px'
    });
    banda.appendChild(crear('div', { fontSize: '2rem', fontWeight: '700', color: '#FFFFFF', letterSpacing: '0.02em' },
      'MÓVIL ' + m.codigo + (m.placa ? ' · ' + m.placa : '')));
    var estado = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.9rem' });
    var pildora = crear('span', {
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '6px 12px', borderRadius: '6px', fontSize: '0.84rem', fontWeight: '700',
      background: chip.fondo, color: chip.texto, border: '1px solid ' + chip.borde
    });
    pildora.appendChild(crear('span', { width: '8px', height: '8px', borderRadius: '50%', background: chip.texto, display: 'inline-block' }));
    pildora.appendChild(document.createTextNode(m.chipTexto));
    estado.appendChild(pildora);
    estado.appendChild(crear('span', { color: '#E2E8F0', fontWeight: '600', background: D.border, borderRadius: '6px', padding: '6px 12px' }, r.marca));
    banda.appendChild(estado);
    cuerpo.appendChild(banda);

    var titulo = crear('div', { display: 'flex', alignItems: 'center', gap: '12px', margin: '0 0 12px 0' });
    if (r.abierto) titulo.appendChild(crear('span', {
      border: '2px solid ' + AMBAR, borderRadius: '6px', color: AMBAR, fontSize: '0.75rem', fontWeight: '800', padding: '3px 7px', flex: 'none'
    }, 'DPF'));
    titulo.appendChild(crear('h4', { margin: '0', fontSize: '1.5rem', fontWeight: '700', color: '#FFFFFF' }, m.titulo));
    cuerpo.appendChild(titulo);

    if (m.nota) cuerpo.appendChild(crear('div', {
      marginBottom: '16px', padding: '12px 16px', fontSize: '0.9rem', color: '#E2E8F0', lineHeight: '1.45',
      background: 'rgba(250,173,20,0.12)', borderLeft: '4px solid ' + AMBAR, borderRadius: '6px'
    }, m.nota));

    var metricas = crear('div', { display: 'grid', gridTemplateColumns: 'repeat(' + (m.tarjetas.length >= 4 ? 2 : m.tarjetas.length) + ', minmax(0, 1fr))', gap: '12px', marginBottom: '16px' });
    m.tarjetas.forEach(function (c) {
      var sobre = c.nivel && c.nivel.valor > c.nivel.umbral;
      var caja = crear('div', { background: D.bg, border: '1px solid ' + D.border, borderRadius: '8px', padding: '14px 16px' });
      var cabCaja = crear('div', { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px', color: D.muted });
      if (c.icono) cabCaja.appendChild(crearIcono(c.icono, '15px'));
      cabCaja.appendChild(crear('span', { fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: '600', letterSpacing: '0.06em' }, c.titulo));
      caja.appendChild(cabCaja);
      var fila = crear('div', { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' });
      fila.appendChild(crear('div', { fontSize: '1.5rem', color: sobre ? '#FF6B6D' : '#FFFFFF', fontWeight: '700' }, c.valor));
      if (c.pastilla) fila.appendChild(crear('span', {
        fontSize: '0.8rem', fontWeight: '600', color: '#5EEAD4', background: 'rgba(45,212,191,0.15)', border: '1px solid rgba(45,212,191,0.45)', borderRadius: '6px', padding: '3px 9px'
      }, c.pastilla));
      caja.appendChild(fila);
      if (c.sub && !c.pastilla) caja.appendChild(crear('div', { fontSize: '0.78rem', color: '#8B98AB', marginTop: '4px' }, c.sub));
      if (c.nivel) {   // barra del hollín sobre 0-200 %, con la raya del umbral de la marca
        var barra = crear('div', { position: 'relative', height: '8px', borderRadius: '4px', background: D.border, marginTop: '10px' });
        barra.appendChild(crear('div', { width: Math.max(0, Math.min(100, c.nivel.valor / 2)) + '%', height: '100%', borderRadius: '4px', background: sobre ? '#FF6B6D' : D.verde }));
        barra.appendChild(crear('div', { position: 'absolute', left: Math.min(100, c.nivel.umbral / 2) + '%', top: '-3px', width: '2px', height: '14px', background: '#FFFFFF' }));
        caja.appendChild(barra);
      }
      metricas.appendChild(caja);
    });
    cuerpo.appendChild(metricas);

    // Gráfica
    var contGrafica = crear('div', { border: '1px solid ' + D.border, borderRadius: '6px', background: D.bg, overflow: 'hidden' });
    var cabGrafica = crear('div', {
      display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', padding: '12px', borderBottom: '1px solid ' + D.border
    });
    cabGrafica.appendChild(crear('h5', { margin: '0', fontSize: '0.84rem', fontWeight: '600', color: '#CBD5E1' }, TITULO_GRAFICA));
    cabGrafica.appendChild(crear('span', { fontSize: '0.72rem', color: D.faint }, m.grafica ? 'Desde ' + fmtFecha(m.grafica.t0) + ' · hora Bogotá' : 'Últimas 48 h · hora Bogotá'));
    contGrafica.appendChild(cabGrafica);
    var areaGrafica = crear('div', { padding: '8px 10px 0 10px' });
    if (m.grafica) {
      areaGrafica.innerHTML = svgHollin(m.grafica);
      contGrafica.appendChild(areaGrafica);
      activarHoverGrafica(areaGrafica, m.grafica);
      var leyenda = crear('div', { padding: '6px 12px 10px 12px', fontSize: '0.7rem', color: D.muted });
      leyenda.innerHTML = leyendaGraficaHtml(m.grafica.regen.length > 0);
      contGrafica.appendChild(leyenda);
    } else {
      areaGrafica.appendChild(crear('div', { padding: '34px 14px', textAlign: 'center', color: D.faint, fontStyle: 'italic', fontSize: '0.84rem' },
        'Este vehículo no reportó hollín en las últimas 48 h: no hay gráfica para mostrar.'));
      contGrafica.appendChild(areaGrafica);
    }
    cuerpo.appendChild(contGrafica);
    cuerpo.appendChild(crear('div', { marginTop: '8px', fontSize: '0.7rem', color: D.faint, fontStyle: 'italic' },
      'Etiquetas: % en cada pico y valle; ▲ rojo cuánto subió, ▼ verde cuánto bajó (cambios de ' + TRAMO_HOLLIN_MIN_PP + ' puntos o más). ' +
      'Línea discontinua: intervalo sin lecturas (más de ' + HUECO_SIN_LECTURAS_MIN + ' min). La banda ALTA marca donde suele encenderse la lámpara (cerca de ' + HOLLIN_LAMPARA_APROX + ' %).'));
    cuerpo.appendChild(seccionHistorialRegen(r));

    tarjeta.appendChild(cuerpo);
    superposicion.appendChild(tarjeta);
    document.body.appendChild(superposicion);

    var alTeclado = function (e) { if (e.key === 'Escape') cerrarExpediente(); };
    document.addEventListener('keydown', alTeclado);
    expedienteAbierto = { superposicion: superposicion, foco: document.activeElement, desbordeBody: document.body.style.overflow, alTeclado: alTeclado };
    document.body.style.overflow = 'hidden';
    botonCerrar.focus();
  }

  // Nombre del vehículo como botón dentro de la fila: se alcanza con el teclado y abre el expediente
  // (el clic sube hasta la fila, que es quien lo abre).
  function celdaVehiculo(r) {
    var b = crear('button', {
      background: 'transparent', border: 'none', padding: '0', cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem',
      fontWeight: '700', color: D.azul, textDecoration: 'underline', textDecorationStyle: 'dotted', whiteSpace: 'nowrap'
    }, r.nombre);
    b.type = 'button';
    b.title = 'Ver el expediente de ' + r.nombre;
    return b;
  }

  // MyGeotab deja el resto de la página en blanco: cuando el contenido es corto, el fondo oscuro
  // tiene que llegar hasta el borde inferior de la ventana. Se mide desde donde empieza el add-in
  // (debajo de la barra superior de MyGeotab) y se repite al redimensionar.
  function ajustarAlturaRaiz() {
    var raiz = document.getElementById('seguimientoRegeneracionRoot');
    if (!raiz) return;
    var arriba = Math.max(0, raiz.getBoundingClientRect().top);
    raiz.style.minHeight = Math.max(300, window.innerHeight - arriba) + 'px';
  }

  function cargarYRenderizar(silencioso) {
    if (cargaEnCurso) return;
    cargaEnCurso = true;
    elementos.botonActualizar.disabled = true; elementos.botonActualizar.style.opacity = '0.55';
    if (!silencioso || !datosCache) elementos.lineaProgreso = cargandoOscuro(contenedorResultados, 'Consultando señales de Geotab…');
    calcular()
      .then(function (datos) {
        datosCache = datos;
        elementos.textoActualizacion.textContent = 'Actualización: ' + fmtFechaLarga(datos.ahora);
        actualizarFiltros();
        renderizar();
        var dProximos = revisarSonidoProximos(datos.resultados), dParar = revisarSonidoParar(datos.resultados);
        var parados = {};
        listaParar(datos.resultados).forEach(function (r) { parados[r.id] = true; });
        var dCambios = revisarCambiosEstado(datos.resultados, parados, dParar.length > 0 || dProximos.length > 0);
        if (dCambios.length && !dParar.length && !dProximos.length) pitar();   // los otros ya pitaron
        // la voz dice primero los de parar (lo más grave), después los cambios de estado y al final los próximos,
        // tras el pitido largo de parar (~1,7 s)
        if (sonidoActivo) hablar(frasesParaDecir(dParar.concat(dCambios, dProximos)), 2000);
      })
      .catch(function (err) {
        console.error('Seguimiento de Regeneraciones:', err);
        // Un refresco automático fallido no debe borrar lo que ya se está viendo.
        if (!datosCache) errorOscuro(contenedorResultados, describirError(err));
      })
      .then(function () {
        cargaEnCurso = false;
        elementos.botonActualizar.disabled = false; elementos.botonActualizar.style.opacity = '1';
        ajustarAlturaRaiz();
      });
  }

  // --- Ficha del vehículo (v1.46, pedido del usuario 2026-12-05) ------------------------------------------------------------
  // Pestaña para seguir UN vehículo elegido en 7, 30 o 60 días: resumen, regeneraciones por día, hollín del período con las
  // regeneraciones encima, códigos de falla del escape y cada regeneración. Se consulta solo ese vehículo, al elegirlo; el
  // refresco automático del tablero no lo vuelve a consultar. Caso que la motivó: el 1148 pasó de 1 a 3-4 regeneraciones por
  // día el 29-10, a la vez que aparecieron los códigos 5298 (DOC), 3251 (presión del DPF) y 5397 (regeneración frecuente).
  var DIAS_FICHA = [7, 30, 60];
  var MAX_TARJETAS_FICHA = 10;   // con 60 días el 1148 tiene ~150: el resto, con el botón
  var ficha = { id: '', dias: 30, estado: '', datos: null, error: '', pedido: 0, todosCodigos: false, soloAvisos: false };
  // Códigos del sistema de escape por el nombre que da Geotab (en español): DOC, DPF, SCR, EGR, urea, NOx, regeneración.
  var PATRON_ESCAPE = /postratamiento|part[ií]culas|catalizador|\bSCR\b|\bDPF\b|\bDOC\b|\bEGR\b|recirculaci|regeneraci|NOx|escape di[eé]sel|urea/i;

  function apiMultiCall(llamadas) {
    if (!llamadas.length) return Promise.resolve([]);
    return conTimeout(function () {
      return new Promise(function (resolve, reject) { api.multiCall(llamadas, resolve, reject); });
    }, 'ExecuteMultiCall');
  }

  // Códigos de falla del vehículo en el período, uno por diagnóstico y FMI, el más reciente primero.
  function codigosDeFalla(id, desde, hasta) {
    return apiCall('Get', { typeName: 'FaultData', search: { deviceSearch: { id: id }, fromDate: new Date(desde).toISOString(), toDate: new Date(hasta).toISOString() } })
      .then(function (fallas) {
        var grupos = {}, diags = {}, modos = {};
        (fallas || []).forEach(function (f) {
          var d = f.diagnostic && f.diagnostic.id, m = (f.failureMode && f.failureMode.id) || '';
          if (!d) return;
          var t = new Date(f.dateTime).getTime(), g = grupos[d + '|' + m] || (grupos[d + '|' + m] = { diag: d, modo: m, n: 0, primera: t, ultima: t, tEstado: -Infinity });
          // v1.64 (caso 1158, 18/12): Geotab manda un registro al activarse y otro "None" al apagarse; contar los dos daba
          // "16×" para 8 activaciones. Se cuentan solo las activaciones y se guarda el último estado recibido.
          var apagado = f.faultState === 'None' || f.faultState === 'Inactive';
          if (!apagado) g.n++;
          if (t >= g.tEstado) { g.tEstado = t; g.apagado = apagado; }
          g.primera = Math.min(g.primera, t);
          g.ultima = Math.max(g.ultima, t);
          diags[d] = true;
          if (m) modos[m] = true;
        });
        var porTipo = function (tipo, ids) { return Object.keys(ids).map(function (x) { return ['Get', { typeName: tipo, search: { id: x } }]; }); };
        return Promise.all([
          apiMultiCall(porTipo('Diagnostic', diags)),
          // El FMI es un adorno: si Geotab no devuelve algún modo de falla, la tabla sale igual con "—".
          apiMultiCall(porTipo('FailureMode', modos)).catch(function () { return []; })
        ]).then(function (resp) {
          var info = {};
          resp[0].concat(resp[1]).forEach(function (r) { if (r && r[0]) info[r[0].id] = r[0]; });
          // Un código que en el período solo se apagó (se había activado antes) no cuenta como visto en el período.
          return Object.keys(grupos).filter(function (k) { return grupos[k].n > 0; }).map(function (k) {
            var g = grupos[k], d = info[g.diag] || {}, m = info[g.modo] || {};
            return { nombre: d.name || g.diag, spn: d.code, fmi: m.code, n: g.n, primera: g.primera, ultima: g.ultima, escape: PATRON_ESCAPE.test(d.name || ''), apagado: g.apagado,
              tipo: d.diagnosticType };   // v1.60: el Resumen 24 h deja solo 'SuspectParameter' (SPN/FMI del motor)
          }).sort(function (a, b) { return b.ultima - a.ultima; });
        });
      });
  }

  function cargarFicha() {
    var pedido = ++ficha.pedido, id = ficha.id, ahora = Date.now(), desde = ahora - ficha.dias * MS_DIA;
    ficha.estado = 'cargando';
    ficha.datos = null;
    Promise.all([
      senalDeVehiculo(ID_DIAG_REGEN_ACTIVA, id, desde, ahora),
      senalDeVehiculo(ID_DIAG_HOLLIN, id, desde - HIST_HOLLIN_ANTES_MAX_H * MS_HORA, ahora),
      // Temperatura opcional: sin ella las regeneraciones se califican solo por el hollín (no se inventa el dato).
      senalDeVehiculo(ID_DIAG_TEMP_DPF, id, desde, ahora).catch(function () { return null; }),
      senalDeVehiculo(ID_DIAG_INTERRUPTOR, id, desde, ahora),
      codigosDeFalla(id, desde, ahora),
      // v1.56: umbral de regeneración (línea morada y horas sobre 100 %) e ignición (cortar la regeneración al apagar). Opcionales.
      senalDeVehiculo(ID_DIAG_UMBRAL_REGEN, id, desde, ahora).catch(function () { return null; }),
      senalDeVehiculo(ID_DIAG_IGNICION, id, desde, ahora).catch(function () { return []; })
    ]).then(function (s) {
      if (pedido !== ficha.pedido) return;   // eligió otro vehículo o período mientras tanto
      ficha.datos = { ahora: ahora, desde: desde, regen: s[0], sesiones: sesionesHistorial(s[0], s[1], s[2] || [], s[3], ahora, s[6]),
        lecturas: lecturasParaGrafica(s[1]), sinTemp: s[2] === null, codigos: s[4], umbral: s[5] };
      ficha.estado = 'listo';
    }, function (err) {
      if (pedido !== ficha.pedido) return;
      ficha.estado = 'error';
      ficha.error = describirError(err);
    }).then(function () {
      if (pedido === ficha.pedido && vista === 'ficha' && datosCache) renderizar();
    });
  }

  // Horas con el testigo en 2 ("necesaria": la pide y no la hace). Cada lectura vale hasta la siguiente, sin pasar del
  // tiempo en que el testigo se considera mudo.
  function horasPedida(regen, ahora) {
    var ms = 0;
    regen.forEach(function (m, i) {
      if (m[1] !== 2) return;
      var hasta = i + 1 < regen.length ? regen[i + 1][0] : ahora;
      ms += Math.min(hasta - m[0], REGEN_SIN_LECTURAS_MIN * MS_MIN);
    });
    return ms / MS_HORA;
  }

  function inicioDiaBogota(ms) { var p = partesBogota(ms); return Date.UTC(p.a, p.m, p.d) + 5 * MS_HORA; }

  function ejeDias(out, desde, ahora, x, yTexto) {
    var nDias = (ahora - desde) / MS_DIA, salto = nDias <= 8 ? 1 : nDias <= 31 ? 5 : 10, k = 0;
    for (var t = inicioDiaBogota(desde); t <= ahora; t += MS_DIA) {
      if (t < desde || k++ % salto) continue;
      out.push('<text x="' + Math.round(x(t)) + '" y="' + yTexto + '" text-anchor="middle" font-size="10" fill="' + TEMA_GRAFICA.texto + '">' + fmtDia(t) + '</text>');
    }
  }

  // Barras de regeneraciones por día (día de Bogotá en que empezó cada una). Solo números y fechas en el SVG.
  var GRAF_DIA = { W: 960, H: 170, ml: 30, mr: 10, mt: 18, mb: 24 };
  function svgRegenPorDia(sesiones, desde, ahora) {
    var C = TEMA_GRAFICA, cuenta = {}, dias = [];
    sesiones.forEach(function (s) { var k = claveDia(s.desde); cuenta[k] = (cuenta[k] || 0) + 1; });
    for (var t = inicioDiaBogota(desde); t <= ahora; t += MS_DIA) dias.push({ t: t, n: cuenta[claveDia(t)] || 0 });
    var max = Math.max(4, Math.max.apply(null, dias.map(function (d) { return d.n; })));
    var pw = GRAF_DIA.W - GRAF_DIA.ml - GRAF_DIA.mr, ph = GRAF_DIA.H - GRAF_DIA.mt - GRAF_DIA.mb, ancho = pw / dias.length;
    var t0 = dias[0].t, t1 = t0 + dias.length * MS_DIA;
    function x(tt) { return GRAF_DIA.ml + (tt - t0) / (t1 - t0) * pw; }
    function y(v) { return GRAF_DIA.mt + ph - v / max * ph; }
    var out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + GRAF_DIA.W + ' ' + GRAF_DIA.H + '" width="100%" role="img" aria-label="Regeneraciones por día" style="display:block;font-family:Arial,Helvetica,sans-serif">'];
    for (var v = 0; v <= max; v += max <= 8 ? 1 : 2) {
      out.push('<line x1="' + GRAF_DIA.ml + '" x2="' + (GRAF_DIA.ml + pw) + '" y1="' + Math.round(y(v)) + '" y2="' + Math.round(y(v)) + '" stroke="' + C.rejilla + '"/>');
      out.push('<text x="' + (GRAF_DIA.ml - 6) + '" y="' + Math.round(y(v) + 3.5) + '" text-anchor="end" font-size="10" fill="' + C.texto + '">' + v + '</text>');
    }
    dias.forEach(function (d) {
      if (!d.n) return;
      var bx = x(d.t) + ancho * 0.15, bw = Math.max(1, ancho * 0.7);
      out.push('<rect x="' + Math.round(bx * 10) / 10 + '" y="' + Math.round(y(d.n)) + '" width="' + Math.round(bw * 10) / 10 + '" height="' + Math.round(ph - (y(d.n) - GRAF_DIA.mt)) + '" rx="2" fill="' + C.regenActivaTxt + '"/>');
      if (dias.length <= 31) out.push('<text x="' + Math.round(bx + bw / 2) + '" y="' + Math.round(y(d.n) - 4) + '" text-anchor="middle" font-size="10" fill="#FFFFFF">' + d.n + '</text>');
    });
    ejeDias(out, t0, t1 - 1, function (tt) { return x(tt) + ancho / 2; }, GRAF_DIA.H - 6);
    out.push('</svg>');
    return out.join('');
  }

  // Hollín de todo el período (v1.50): curva con relleno suave, regeneraciones en un carril propio arriba (color = resultado,
  // el mismo de las tarjetas) y franja tenue en la gráfica, raya del umbral de la marca. Las franjas de 1-2 px de antes
  // se confundían con la rejilla.
  var GRAF_PER = { W: 960, H: 260, ml: 44, mr: 12, mt: 26, mb: 24, carrilY: 6, carrilH: 11 };
  function puntosPeriodo(lecturas, desde, ahora) {
    return lecturas.filter(function (p) { return p[0] >= desde && p[0] <= ahora; });
  }
  // v1.56: umbral de regeneración en la misma gráfica (misma escala en %). Se aligera a ~1 punto por cada 1/1500 del período:
  // 60 días son ~30 mil lecturas y el ancho no muestra más.
  var COLOR_UMBRAL_REGEN = '#A78BFA';
  function umbralPeriodo(serie, desde, ahora) {
    var paso = (ahora - desde) / 1500, ult = -Infinity;
    return (serie || []).filter(function (p) {
      if (p[0] < desde || p[0] > ahora || p[0] - ult < paso) return false;
      ult = p[0];
      return true;
    });
  }
  function escalaPeriodo(pts, desde, ahora, extra) {
    var max = pts.concat(extra || []).reduce(function (m, p) { return Math.max(m, p[1]); }, 0);
    var hi = Math.max(100, Math.ceil(max / 50) * 50);
    var pw = GRAF_PER.W - GRAF_PER.ml - GRAF_PER.mr, ph = GRAF_PER.H - GRAF_PER.mt - GRAF_PER.mb;
    return {
      hi: hi, pw: pw, ph: ph,
      x: function (t) { return GRAF_PER.ml + (t - desde) / (ahora - desde) * pw; },
      y: function (v) { return GRAF_PER.mt + ph - Math.min(Math.max(v, 0), hi) / hi * ph; }
    };
  }
  function svgHollinPeriodo(lecturas, sesiones, desde, ahora, umbral, umbralRegen) {
    var C = TEMA_GRAFICA, pts = puntosPeriodo(lecturas, desde, ahora), uPts = umbralPeriodo(umbralRegen, desde, ahora);
    if (!pts.length) return null;
    var E = escalaPeriodo(pts, desde, ahora, uPts), x = E.x, y = E.y, base = GRAF_PER.mt + E.ph;
    function n(v) { return Math.round(v * 10) / 10; }
    var out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + GRAF_PER.W + ' ' + GRAF_PER.H + '" width="100%" role="img" aria-label="Hollín del período" style="display:block;font-family:Arial,Helvetica,sans-serif">',
      '<defs><linearGradient id="relleno-hollin-per" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + C.linea + '" stop-opacity="0.28"/>' +
      '<stop offset="1" stop-color="' + C.linea + '" stop-opacity="0.02"/></linearGradient></defs>'];
    for (var v = 0; v <= E.hi; v += E.hi <= 100 ? 25 : 50) {
      out.push('<line x1="' + GRAF_PER.ml + '" x2="' + (GRAF_PER.ml + E.pw) + '" y1="' + n(y(v)) + '" y2="' + n(y(v)) + '" stroke="' + C.rejilla + '" stroke-opacity="0.6"/>');
      out.push('<text x="' + (GRAF_PER.ml - 6) + '" y="' + n(y(v) + 3.5) + '" text-anchor="end" font-size="10" fill="' + C.texto + '">' + Math.round(v) + ' %</text>');
    }
    out.push('<text x="' + (GRAF_PER.ml - 6) + '" y="' + (GRAF_PER.carrilY + 9) + '" text-anchor="end" font-size="9" fill="' + C.texto + '">regen.</text>');
    out.push('<rect x="' + GRAF_PER.ml + '" y="' + GRAF_PER.carrilY + '" width="' + E.pw + '" height="' + GRAF_PER.carrilH + '" rx="3" fill="' + C.rejilla + '" fill-opacity="0.35"/>');
    sesiones.forEach(function (s) {
      var x1 = x(Math.max(s.desde, desde)), x2 = Math.max(x1 + 4, x(Math.min(s.hasta, ahora)));
      var color = (RESULTADO_REGEN[s.resultado] || RESULTADO_REGEN.SIN_DATO).color;
      out.push('<rect x="' + n(x1) + '" y="' + GRAF_PER.mt + '" width="' + n(x2 - x1) + '" height="' + E.ph + '" fill="' + color + '" fill-opacity="0.10"/>');
      out.push('<rect x="' + n(x1) + '" y="' + GRAF_PER.carrilY + '" width="' + n(x2 - x1) + '" height="' + GRAF_PER.carrilH + '" rx="2" fill="' + color + '"/>');
    });
    if (typeof umbral === 'number') {
      out.push('<line x1="' + GRAF_PER.ml + '" x2="' + (GRAF_PER.ml + E.pw) + '" y1="' + n(y(umbral)) + '" y2="' + n(y(umbral)) + '" stroke="' + C.interruptor + '" stroke-width="1.5" stroke-dasharray="6 4"/>');
      out.push('<text x="' + (GRAF_PER.ml + E.pw - 4) + '" y="' + n(y(umbral) - 5) + '" text-anchor="end" font-size="10" fill="' + C.interruptor + '" stroke="' + D.bg + '" stroke-width="3" paint-order="stroke">umbral ' + Math.round(umbral) + ' %</text>');
    }
    // Tramos continuos: se corta donde no hay lecturas por más de 3 h (motor apagado o sin señal); no se une lo que no se midió.
    var tramos = [];
    pts.forEach(function (p, i) {
      if (!i || p[0] - pts[i - 1][0] > 3 * MS_HORA) tramos.push([]);
      tramos[tramos.length - 1].push(p);
    });
    tramos.forEach(function (tr) {
      var linea = tr.map(function (p, i) { return (i ? 'L' : 'M') + n(x(p[0])) + ' ' + n(y(p[1])); }).join('');
      out.push('<path d="' + linea + 'L' + n(x(tr[tr.length - 1][0])) + ' ' + n(base) + 'L' + n(x(tr[0][0])) + ' ' + n(base) + 'Z" fill="url(#relleno-hollin-per)"/>');
      out.push('<path d="' + linea + '" fill="none" stroke="' + C.linea + '" stroke-width="1.6" stroke-linejoin="round"/>');
    });
    // Umbral de regeneración: línea morada sin relleno, cortada igual que el hollín donde faltan lecturas.
    var uLinea = uPts.map(function (p, i) { return (!i || p[0] - uPts[i - 1][0] > 3 * MS_HORA ? 'M' : 'L') + n(x(p[0])) + ' ' + n(y(p[1])); }).join('');
    if (uLinea) out.push('<path d="' + uLinea + '" fill="none" stroke="' + COLOR_UMBRAL_REGEN + '" stroke-width="1.4" stroke-linejoin="round" stroke-opacity="0.9"/>');
    ejeDias(out, desde, ahora, x, GRAF_PER.H - 6);
    out.push('</svg>');
    return out.join('');
  }

  // Leyenda con muestras dibujadas (no se nombran colores en el texto). Solo los resultados que aparecen en el período.
  function leyendaHollinPeriodo(sesiones, umbral, paraPdf, conUmbralRegen) {
    var C = TEMA_GRAFICA, fila = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '6px 16px', fontSize: '0.72rem', color: D.textSoft, margin: '2px 0 8px 0' });
    function item(muestra, texto) {
      var it = crear('span', { display: 'inline-flex', alignItems: 'center', gap: '6px' });
      it.appendChild(muestra);
      it.appendChild(crear('span', {}, texto));
      fila.appendChild(it);
    }
    item(crear('span', { width: '18px', height: '0', borderTop: '2px solid ' + C.linea }), 'Hollín');
    if (conUmbralRegen) item(crear('span', { width: '18px', height: '0', borderTop: '2px solid ' + COLOR_UMBRAL_REGEN }), 'Umbral de regeneración (100 % = el motor pide regenerar)');
    var porColor = {};
    sesiones.forEach(function (s) {
      var r = RESULTADO_REGEN[s.resultado] || RESULTADO_REGEN.SIN_DATO;
      porColor[r.color] = porColor[r.color] || [];
      if (porColor[r.color].indexOf(r.etiqueta) < 0) porColor[r.color].push(r.etiqueta);
    });
    Object.keys(porColor).forEach(function (color) {
      item(crear('span', { width: '12px', height: '10px', borderRadius: '2px', background: color }), 'Regeneración: ' + porColor[color].map(function (e) { return e.charAt(0).toLowerCase() + e.slice(1); }).join(' / '));
    });
    if (typeof umbral === 'number') item(crear('span', { width: '18px', height: '0', borderTop: '2px dashed ' + C.interruptor }), 'Umbral de la marca');
    fila.appendChild(crear('span', { color: D.muted }, 'Línea cortada: más de 3 h sin lecturas.' + (paraPdf ? '' : ' Pase el mouse para ver cada lectura.')));
    return fila;
  }

  // Cursor + tooltip: lectura más cercana y, si cae dentro de una regeneración, su resultado.
  function hoverHollinPeriodo(cont, lecturas, sesiones, desde, ahora, umbralRegen) {
    var pts = puntosPeriodo(lecturas, desde, ahora), svg = cont.querySelector('svg'), uPts = umbralPeriodo(umbralRegen, desde, ahora);
    if (!pts.length || !svg) return;
    var E = escalaPeriodo(pts, desde, ahora, uPts), NS = 'http://www.w3.org/2000/svg';
    cont.style.position = 'relative';
    var cursor = document.createElementNS(NS, 'line');
    cursor.setAttribute('y1', GRAF_PER.carrilY);
    cursor.setAttribute('y2', GRAF_PER.mt + E.ph);
    cursor.setAttribute('stroke', '#E2E8F0');
    cursor.setAttribute('stroke-opacity', '0.5');
    cursor.style.display = 'none';
    var punto = document.createElementNS(NS, 'circle');
    punto.setAttribute('r', '4');
    punto.setAttribute('fill', TEMA_GRAFICA.linea);
    punto.setAttribute('stroke', D.bg);
    punto.setAttribute('stroke-width', '2');
    punto.style.display = 'none';
    svg.appendChild(cursor);
    svg.appendChild(punto);
    var tip = crear('div', { position: 'absolute', top: '0', pointerEvents: 'none', display: 'none', background: D.panelAlt, border: '1px solid ' + D.border,
      borderRadius: '6px', padding: '6px 9px', fontSize: '0.74rem', color: D.text, whiteSpace: 'nowrap', boxShadow: '0 4px 14px rgba(0,0,0,0.4)', zIndex: '5' });
    cont.appendChild(tip);
    function ocultar() { cursor.style.display = 'none'; punto.style.display = 'none'; tip.style.display = 'none'; }
    cont.addEventListener('pointerleave', ocultar);
    cont.addEventListener('pointermove', function (ev) {
      var caja = svg.getBoundingClientRect(), escala = GRAF_PER.W / caja.width, vx = (ev.clientX - caja.left) * escala;
      if (vx < GRAF_PER.ml || vx > GRAF_PER.ml + E.pw) { ocultar(); return; }
      var t = desde + (vx - GRAF_PER.ml) / E.pw * (ahora - desde), cerca = null;
      pts.forEach(function (p) { if (!cerca || Math.abs(p[0] - t) < Math.abs(cerca[0] - t)) cerca = p; });
      var sinLectura = Math.abs(cerca[0] - t) > 90 * MS_MIN;
      var ses = sesiones.filter(function (s) { return t >= s.desde && t <= Math.max(s.hasta, s.desde + 4 / E.pw * (ahora - desde)); })[0];
      var cx = sinLectura ? vx : E.x(cerca[0]);
      cursor.setAttribute('x1', cx);
      cursor.setAttribute('x2', cx);
      cursor.style.display = '';
      punto.style.display = sinLectura ? 'none' : '';
      punto.setAttribute('cx', E.x(cerca[0]));
      punto.setAttribute('cy', E.y(cerca[1]));
      tip.innerHTML = '';
      tip.appendChild(crear('div', { fontWeight: '700' }, sinLectura ? fmtFecha(t) + ' · sin lecturas cerca' : fmtFecha(cerca[0]) + ' · hollín ' + Math.round(cerca[1]) + ' %'));
      var uCerca = null;
      uPts.forEach(function (p) { if (!uCerca || Math.abs(p[0] - t) < Math.abs(uCerca[0] - t)) uCerca = p; });
      if (uCerca && Math.abs(uCerca[0] - t) <= 90 * MS_MIN) tip.appendChild(crear('div', { color: COLOR_UMBRAL_REGEN }, 'Umbral de regeneración ' + Math.round(uCerca[1]) + ' % (' + fmtFecha(uCerca[0]) + ')'));
      if (ses) {
        var r = RESULTADO_REGEN[ses.resultado] || RESULTADO_REGEN.SIN_DATO;
        tip.appendChild(crear('div', { color: r.color, marginTop: '2px' }, 'Regeneración ' + fmtFecha(ses.desde) + ' · ' + fmtDuracion(ses.minutos / 60)));
        tip.appendChild(crear('div', { color: D.textSoft }, textoHollin(ses) + ' · ' + etiquetaRegen(ses)));
      }
      tip.style.display = '';
      var px = cx / escala, ancho = tip.offsetWidth;
      tip.style.left = Math.max(0, Math.min(caja.width - ancho, px + 12)) + 'px';
    });
  }

  function tablaCodigos(codigos) {
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', fontFamily: T.font });
    var cab = crear('tr');
    ['Código', 'Descripción (Geotab)', 'Veces', 'Primera', 'Última'].forEach(function (h, i) {
      cab.appendChild(crear('th', { textAlign: i >= 2 ? 'right' : 'left', padding: '7px 8px', color: D.muted, fontWeight: '600', borderBottom: '1px solid ' + D.border, whiteSpace: 'nowrap' }, h));
    });
    tabla.appendChild(cab);
    codigos.forEach(function (c) {
      var tr = crear('tr');
      var celda = function (txt, extra) { tr.appendChild(crear('td', Object.assign({ padding: '6px 8px', borderBottom: '1px solid ' + D.borde2, color: D.textSoft }, extra || {}), txt)); };
      celda((c.spn !== undefined && c.spn !== null ? 'SPN ' + c.spn : '—') + (c.fmi !== undefined && c.fmi !== null ? ' · FMI ' + c.fmi : ''), { whiteSpace: 'nowrap', color: c.escape ? D.naranja : D.textSoft, fontWeight: c.escape ? '700' : '400' });
      celda(c.nombre);
      celda(String(c.n), { textAlign: 'right', fontVariantNumeric: 'tabular-nums' });
      celda(fmtFecha(c.primera), { textAlign: 'right', whiteSpace: 'nowrap' });
      celda(fmtFecha(c.ultima), { textAlign: 'right', whiteSpace: 'nowrap' });
      tabla.appendChild(tr);
    });
    return tabla;
  }

  function bloqueFicha(titulo, sub) {
    var b = crear('div', { background: D.bg, border: '1px solid ' + D.border, borderRadius: '8px', padding: '12px 14px', marginBottom: '14px' });
    b.appendChild(crear('div', { fontSize: '0.92rem', fontWeight: '700', color: '#FFFFFF' }, titulo));
    if (sub) b.appendChild(crear('div', { fontSize: '0.72rem', color: D.muted, margin: '2px 0 8px 0' }, sub));
    return b;
  }

  function kpisFicha(f) {
    var ses = f.sesiones, terminadas = ses.filter(function (s) { return !s.abierta; });
    var entre = [];
    for (var i = 1; i < ses.length; i++) entre.push((ses[i].desde - ses[i - 1].desde) / MS_HORA);
    var cada = mediana(entre), despues = mediana(terminadas.filter(function (s) { return s.hollinMin !== null; }).map(function (s) { return s.hollinMin; }));
    var pedida = horasPedida(f.regen, f.ahora), escape = f.codigos.filter(function (c) { return c.escape; });
    var dias = Math.round((f.ahora - f.desde) / MS_DIA);
    var kpis = crear('div', { display: 'flex', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' });
    kpis.appendChild(kpi(String(ses.length), 'Regeneraciones en ' + dias + ' días', 'azul', 'llama', D.azul));
    kpis.appendChild(kpi(cada === null ? '—' : fmtDuracion(cada), 'Cada cuánto regenera (mediana)', 'gris', 'reloj'));
    kpis.appendChild(kpi(fmtDuracion(pedida), 'Pidiéndola sin hacerla (testigo 2)', pedida >= 24 ? 'naranja' : 'gris', 'alerta', pedida >= 24 ? D.naranja : null));
    kpis.appendChild(kpi(despues === null ? '—' : Math.round(despues) + ' %', 'Hollín al terminar (mediana)', 'gris', 'ok'));
    var hU = f.umbral && f.umbral.length ? horasUmbralAlto(f.umbral) : null, altoU = hU !== null && hU >= UMBRAL_REGEN_HORAS;
    kpis.appendChild(kpi(hU === null ? '—' : fmtDuracion(hU), 'Umbral de regeneración sobre 100 %', altoU ? 'naranja' : 'gris', 'alerta', altoU ? D.naranja : null));
    kpis.appendChild(kpi(String(escape.length), 'Códigos del escape', escape.length ? 'rojo' : 'verde', 'llave', escape.length ? D.rojoTxt : D.verde));
    return kpis;
  }

  function pintarFicha(cuerpo, f, r) {
    var ses = f.sesiones, escape = f.codigos.filter(function (c) { return c.escape; });
    var dias = Math.round((f.ahora - f.desde) / MS_DIA);
    cuerpo.appendChild(kpisFicha(f));
    if (!f.regen.length) {
      cuerpo.appendChild(mensajeVacio('Este vehículo no reporta el testigo de regeneración en el período: no se pueden contar sus regeneraciones.'));
    }

    var bDia = bloqueFicha('Regeneraciones por día', 'Día en que empezó cada una (hora Bogotá). Un salto sostenido indica que algo cambió en el vehículo.');
    var gDia = crear('div');
    gDia.innerHTML = svgRegenPorDia(ses, f.desde, f.ahora);
    bDia.appendChild(gDia);
    cuerpo.appendChild(bDia);

    var bHol = bloqueFicha('Hollín del período', null);
    var svgH = svgHollinPeriodo(f.lecturas, ses, f.desde, f.ahora, r.umbralHollin, f.umbral);
    var gHol = crear('div');
    if (svgH) {
      bHol.appendChild(leyendaHollinPeriodo(ses, r.umbralHollin, false, !!(f.umbral && f.umbral.length)));
      gHol.innerHTML = svgH;
      hoverHollinPeriodo(gHol, f.lecturas, ses, f.desde, f.ahora, f.umbral);
    } else gHol.appendChild(mensajeVacio('Este vehículo no reporta hollín en el período.'));
    bHol.appendChild(gHol);
    cuerpo.appendChild(bHol);

    var lista = ficha.todosCodigos ? f.codigos : escape;
    var bCod = bloqueFicha('Códigos de falla ' + (ficha.todosCodigos ? '(todos)' : 'del escape'),
      ficha.todosCodigos ? 'Todos los códigos del vehículo en el período; en naranja, los del escape.'
        : 'DOC, DPF, SCR, EGR, urea y regeneración. Un código que aparece justo cuando cambian las regeneraciones apunta a la causa.');
    if (f.codigos.length > escape.length || ficha.todosCodigos) {
      var bt = crear('button', { marginBottom: '8px', padding: '5px 12px', background: 'transparent', border: '1px solid ' + D.border, borderRadius: '6px', color: D.textSoft, fontFamily: T.font, fontSize: '0.76rem', cursor: 'pointer' },
        ficha.todosCodigos ? 'Ver solo los del escape' : 'Ver todos los códigos (' + f.codigos.length + ')');
      bt.type = 'button';
      bt.addEventListener('click', function () { ficha.todosCodigos = !ficha.todosCodigos; renderizar(); });
      bCod.appendChild(bt);
    }
    bCod.appendChild(lista.length ? tablaCodigos(lista) : mensajeVacio(ficha.todosCodigos ? 'Sin códigos de falla en el período.' : 'Sin códigos del escape en el período.'));
    cuerpo.appendChild(bCod);

    var bReg = bloqueFicha('Cada regeneración', f.sinTemp ? 'Sin temperatura del DPF en el período: cada regeneración se califica solo por el hollín.' : null);
    var caja = crear('div');
    pintarHistorialRegen(caja, ses, f.lecturas, !f.regen.length, { dias: dias, maxTarjetas: MAX_TARJETAS_FICHA });
    bReg.appendChild(caja);
    cuerpo.appendChild(bReg);
  }

  // --- Informe PDF de la ficha (v1.51, pedido del usuario 2026-12-05) -------------------------------------------------------
  // Usa lo que está en pantalla: el vehículo, el período (7/30/60 días) y "solo escape / todos los códigos". Se arma un HTML
  // con las mismas gráficas y se abre el cuadro de impresión del navegador ("Guardar como PDF"); no carga librerías externas.
  // Cada regeneración va en una tabla (todas las del período, no solo las 10 de la pantalla).
  function tablaRegenPdf(sesiones) {
    var tabla = crear('table', { width: '100%', borderCollapse: 'collapse', fontSize: '0.74rem', fontFamily: T.font });
    var cab = crear('tr');
    ['#', 'Inicio', 'Duración', 'Tipo', 'Hollín antes → mín', 'Temp. máx. DPF', 'Resultado'].forEach(function (h, i) {
      cab.appendChild(crear('th', { textAlign: i === 0 || i === 2 || i === 5 ? 'right' : 'left', padding: '6px 7px', color: D.muted, fontWeight: '600', borderBottom: '1px solid ' + D.border, whiteSpace: 'nowrap' }, h));
    });
    var cabeza = crear('thead');   // el navegador repite el encabezado en cada página del PDF
    cabeza.appendChild(cab);
    tabla.appendChild(cabeza);
    sesiones.slice().reverse().forEach(function (x, i) {
      var tr = crear('tr'), res = RESULTADO_REGEN[x.resultado] || RESULTADO_REGEN.SIN_DATO;
      var celda = function (txt, extra) { tr.appendChild(crear('td', Object.assign({ padding: '5px 7px', borderBottom: '1px solid ' + D.borde2, color: D.textSoft }, extra || {}), txt)); };
      celda(String(sesiones.length - i), { textAlign: 'right', color: D.muted });
      celda(fmtFechaSeg(x.desde), { whiteSpace: 'nowrap' });
      celda(x.abierta ? 'en curso' : fmtDuracion(x.minutos / 60), { textAlign: 'right', whiteSpace: 'nowrap' });
      celda(x.manuales.length ? 'Manual' : 'Automática');
      celda(textoHollin(x), { whiteSpace: 'nowrap' });
      celda(x.tempMax === null ? '—' : Math.round(x.tempMax) + ' °C', { textAlign: 'right', whiteSpace: 'nowrap' });
      celda(etiquetaRegen(x), { color: res.color, fontWeight: '700' });
      tabla.appendChild(tr);
    });
    return tabla;
  }

  function informeFichaHtml(f, r) {
    var ses = f.sesiones, escape = f.codigos.filter(function (c) { return c.escape; });
    var dias = Math.round((f.ahora - f.desde) / MS_DIA), lista = ficha.todosCodigos ? f.codigos : escape;
    var cont = crear('div');
    function bloque(titulo, sub, contenido) {
      var b = bloqueFicha(titulo, sub);
      b.className = 'bloque';
      if (typeof contenido === 'string') {
        var g = crear('div');
        g.innerHTML = contenido;
        b.appendChild(g);
      } else b.appendChild(contenido);
      cont.appendChild(b);
      return b;
    }
    cont.appendChild(kpisFicha(f));
    if (!f.regen.length) cont.appendChild(mensajeVacio('Este vehículo no reporta el testigo de regeneración en el período: no se pueden contar sus regeneraciones.'));
    bloque('Regeneraciones por día', 'Día en que empezó cada una (hora Bogotá).', svgRegenPorDia(ses, f.desde, f.ahora));
    var svgH = svgHollinPeriodo(f.lecturas, ses, f.desde, f.ahora, r.umbralHollin, f.umbral);
    if (svgH) {
      var bh = bloque('Hollín del período', null, svgH);
      bh.insertBefore(leyendaHollinPeriodo(ses, r.umbralHollin, true, !!(f.umbral && f.umbral.length)), bh.children[1]);
    } else bloque('Hollín del período', null, mensajeVacio('Este vehículo no reporta hollín en el período.'));
    bloque('Códigos de falla ' + (ficha.todosCodigos ? '(todos)' : 'del escape'),
      ficha.todosCodigos ? 'Todos los códigos del vehículo en el período; en naranja, los del escape.' : 'DOC, DPF, SCR, EGR, urea y regeneración.',
      lista.length ? tablaCodigos(lista) : mensajeVacio(ficha.todosCodigos ? 'Sin códigos de falla en el período.' : 'Sin códigos del escape en el período.'));
    bloque('Cada regeneración (' + ses.length + ', la más reciente arriba)',
      (f.sinTemp ? 'Sin temperatura del DPF en el período: cada regeneración se califica solo por el hollín. ' : '') +
      'Efectiva = el hollín bajó ' + REGEN_CAIDA_MIN_PP + ' pts o más y la entrada del DPF llegó a ' + HIST_T_EFECTIVA + ' °C.',
      ses.length ? tablaRegenPdf(ses) : mensajeVacio('Sin regeneraciones en el período.'));
    var titulo = 'Ficha DPF ' + r.nombre + ' ' + dias + ' dias ' + fmtFechaCompleta(f.ahora).slice(0, 10).replace(/\//g, '-');
    var filtros = 'Período: ' + fmtFechaCompleta(f.desde) + ' a ' + fmtFechaCompleta(f.ahora) + ' (' + dias + ' días, hora Bogotá) · Códigos: ' +
      (ficha.todosCodigos ? 'todos' : 'solo del escape');
    var css = '*{box-sizing:border-box}html,body{margin:0;background:' + D.bg + ';color:' + D.text + ';font-family:' + T.font + ';' +
      '-webkit-print-color-adjust:exact;print-color-adjust:exact}.pag{padding:18px 20px}h1{font-size:20px;margin:0 0 4px}' +
      '.sub{font-size:12px;color:' + D.muted + ';margin-bottom:14px}.bloque,tr{break-inside:avoid;page-break-inside:avoid}' +
      'svg{max-width:100%}@page{size:A4;margin:8mm}';
    return '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>' + escaparHtml(titulo) + '</title><style>' + css + '</style></head><body><div class="pag">' +
      '<h1>Ficha del vehículo · ' + escaparHtml(r.nombre) + '</h1><div class="sub">' + escaparHtml(filtros) + '<br>Generado ' +
      escaparHtml(fmtFechaCompleta(Date.now())) + ' · Fuente: Geotab · Add-in Seguimiento de Regeneraciones DPF</div>' + cont.innerHTML + '</div></body></html>';
  }

  // Imprime el informe desde un iframe oculto: abre el cuadro de impresión, donde se elige "Guardar como PDF".
  function descargarPdfFicha(f, r) {
    var marco = document.createElement('iframe');
    marco.setAttribute('aria-hidden', 'true');
    marco.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    marco.onload = function () {
      var w = marco.contentWindow;
      var quitar = function () { setTimeout(function () { if (marco.parentNode) marco.parentNode.removeChild(marco); }, 1000); };
      w.addEventListener('afterprint', quitar);
      setTimeout(function () {
        w.focus();
        w.print();
      }, 150);
      setTimeout(quitar, 120000);   // por si el navegador no avisa "afterprint"
    };
    marco.srcdoc = informeFichaHtml(f, r);
    document.body.appendChild(marco);
  }

  // --- Resumen 24 h (v1.60, pedido del usuario 18/12) -----------------------------------------------------------------------
  // Imagen de UN vehículo con lo de las últimas 24 h: regeneraciones (completas / no calentaron / abortadas), códigos de falla
  // del motor y el estado actual. Para mandarla cuando la pidan, con un clic desde la Ficha o desde el expediente.
  // "Completa" = el filtro sumó RES24_MIN_COMPLETA min o más sobre HIST_T_EFECTIVA °C (cada lectura de temperatura vale hasta
  // la siguiente: se registra al cambiar). No es el "✓ Efectiva" del historial, que además exige que baje el hollín: con el
  // filtro ya limpio (0 → 0 %) una regeneración que calentó bien sale "No efectiva" (caso 1158, 14/12). Por eso aquí se
  // llaman "Completas" y no "Efectivas", para que no contradigan la lista de la Ficha.
  var RES24_H = 24, RES24_MIN_COMPLETA = 10, RES24_MAX_CODIGOS = 6, RES24_W = 1100;
  // Subidas y bajadas del hollín (v1.61): movimientos de RES24_TRAMO_PP puntos o más (mismo corte que REGEN_CAIDA_MIN_PP);
  // los vaivenes menores quedan dentro del tramo. Un salto de RES24_SALTO_PP o más en menos de 2 min se marca como salto de lectura.
  var RES24_TRAMO_PP = 10, RES24_SALTO_PP = 30, RES24_MAX_TRAMOS = 16;
  var RES24_COLOR = { completa: D.verde, fria: '#F5A524', abortada: D.rojo, sintemp: D.muted, curso: D.azul };
  var RES24_NOMBRE = {
    completa: 'Completas (≥' + RES24_MIN_COMPLETA + ' min sobre ' + HIST_T_EFECTIVA + ' °C)', fria: 'No calentaron lo suficiente',
    abortada: 'Abortadas (menos de ' + HIST_ABORTADA_MIN + ' min)', sintemp: 'Sin dato de temperatura', curso: 'En curso'
  };

  function minutosSobre(temp, desde, hasta, nivel) {
    var ms = 0;
    temp.forEach(function (p, i) {
      var fin = Math.min(i + 1 < temp.length ? temp[i + 1][0] : hasta, hasta), ini = Math.max(p[0], desde);
      if (p[1] >= nivel && fin > ini) ms += fin - ini;
    });
    return ms / MS_MIN;
  }

  function datosResumen24h(id, ahora) {
    var desde = ahora - RES24_H * MS_HORA, antes = desde - 6 * MS_HORA;   // 6 h antes: testigo ya encendido y hollín previo
    return Promise.all([
      senalDeVehiculo(ID_DIAG_REGEN_ACTIVA, id, antes, ahora),
      senalDeVehiculo(ID_DIAG_HOLLIN, id, antes, ahora),
      senalDeVehiculo(ID_DIAG_TEMP_DPF, id, antes, ahora).catch(function () { return []; }),
      senalDeVehiculo(ID_DIAG_INTERRUPTOR, id, antes, ahora),
      senalDeVehiculo(ID_DIAG_IGNICION, id, antes, ahora).catch(function () { return []; }),
      codigosDeFalla(id, desde, ahora)
    ]).then(function (s) {
      var temp = s[2], ign = s[4];
      // El testigo puede quedar en 1 en el mismo segundo en que se apaga el motor; el corte por ignición de sesionesHistorial
      // no lo ve y sale una "regeneración" de horas con el motor apagado (1158, 25/11: 18 h a 22 °C). Esas no se cuentan.
      function motorApagadoAlEmpezar(x) {
        var v = null;
        ign.forEach(function (m) { if (m[0] <= x.desde + MS_MIN) v = m[1]; });
        return v === 0 && x.minutos > 120;
      }
      var ses = sesionesHistorial(s[0], s[1], temp, s[3], ahora, ign).filter(function (x) { return x.desde >= desde && !motorApagadoAlEmpezar(x); });
      ses.forEach(function (x) {
        x.min450 = temp.length ? minutosSobre(temp, x.desde, x.hasta, HIST_T_EFECTIVA) : null;   // sin lecturas no se inventa
        x.clase = x.resultado === 'EN_CURSO' ? 'curso' : x.resultado === 'ABORTADA' ? 'abortada'
          : x.min450 === null ? 'sintemp' : x.min450 >= RES24_MIN_COMPLETA ? 'completa' : 'fria';
      });
      var codigos = s[5].filter(function (c) { return c.tipo === 'SuspectParameter'; })
        .sort(function (a, b) { return (b.escape - a.escape) || (b.n - a.n); });
      var pts = lecturasParaGrafica(s[1]).filter(function (p) { return p[0] >= desde && p[0] <= ahora; });
      var tes = s[0].length ? s[0][s[0].length - 1].slice() : null;   // [desde, valor]: desde cuándo tiene el valor actual
      for (var q = s[0].length - 2; tes && q >= 0 && s[0][q][1] === tes[1]; q--) tes[0] = s[0][q][0];
      if (tes) tes[2] = q < 0;   // mismo valor en todo lo cargado: no se sabe desde cuándo
      return { desde: desde, ahora: ahora, sesiones: ses, codigos: codigos, testigo: tes,
        hollin: pts, tramos: tramosHollin(pts, RES24_TRAMO_PP) };
    });
  }

  function xml(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // Ancho aproximado (no hay medidor de texto en SVG): las mayúsculas ocupan más que las minúsculas.
  function anchoTexto(t, px, negrita) {
    var u = String(t).split('').reduce(function (a, ch) { return a + (ch !== ch.toLowerCase() ? 0.68 : 0.52); }, 0);
    return u * px * (negrita ? 1.06 : 1);
  }
  function recortar(t, n) { t = String(t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

  function chipsResumen24h(r, d) {
    var VERDE = ['#34D399', 'rgba(16,185,129,0.14)'], AMBAR = ['#FBBF24', 'rgba(245,158,11,0.14)'], ROJO = [D.rojoTxt, 'rgba(255,77,79,0.14)'],
      AZUL = [D.azul, 'rgba(78,168,255,0.14)'], GRIS = [D.muted, 'rgba(148,163,184,0.12)'];
    function chip(t, tono) { return { t: t, color: tono[0], fondo: tono[1] }; }
    // v1.65 (caso 1153, 18/12): el chip decía 150 % (lectura del último refresco del tablero) y la sección de hollín 119 %
    // (lectura de las 03:28, traída al abrir el resumen). Se usa la más reciente de las dos, con su hora.
    var ult = d.hollin.length ? d.hollin[d.hollin.length - 1] : null, h = r.hollinActual;
    if (ult && (!h || ult[0] > h.t)) h = { valor: ult[1], t: ult[0] };
    var u = r.umbralHollin, t = d.testigo, hv = h ? Math.round(h.valor) : null, hora = h ? ' (' + fmtFecha(h.t).slice(-5) + ')' : '';
    // Lámpara: valor actual y desde cuándo lo tiene (serie del tablero).
    var lam = ((datosCache && datosCache.senales[r.id]) || {}).lampara || [], l = lam.length ? lam[lam.length - 1].slice() : (r.lamparaUltima ? r.lamparaUltima.slice() : null);
    for (var q = lam.length - 2; l && q >= 0 && lam[q][1] === l[1]; q--) l[0] = lam[q][0];
    // v1.66 (caso 1155, 18/12): sin cambios en toda la serie, la primera lectura cargada no es "desde cuándo" (decía
    // "apagada desde 05-dic 05:51" y llevaba apagada desde antes del 19-10).
    var lTxt = !l ? '' : !lam.length ? ' (lectura ' + fmtFecha(l[0]) + ')' : q < 0 ? ' en los últimos ' + DIAS_HISTORIA_LAMPARA + ' días' : ' desde ' + fmtFecha(l[0]);
    var tTxt = !t ? '' : t[2] ? ' en las últimas ' + RES24_H + ' h' : ' desde ' + fmtFecha(t[0]);
    return [
      !h ? chip('Hollín sin lectura reciente', GRIS)
        : hv >= HOLLIN_LAMPARA_APROX ? chip('Hollín ' + hv + ' %' + hora + ' · nivel de lámpara', ROJO)
        : hv >= u ? chip('Hollín ' + hv + ' %' + hora + ' · sobre el umbral de ' + u + ' %', AMBAR)
        : chip('Hollín ' + hv + ' %' + hora + ' · bajo el umbral de ' + u + ' %', VERDE),
      !l ? chip('Lámpara DPF sin lectura', GRIS) : l[1] >= 1 ? chip('Lámpara DPF encendida' + lTxt, ROJO) : chip('Lámpara DPF apagada' + lTxt, VERDE),
      !t ? chip('Testigo de regeneración sin lectura', GRIS)
        : chip((t[1] === 1 ? 'Testigo: regenerando' : t[1] === 2 ? 'Testigo: pide regenerar' : 'Testigo: sin regeneración pedida') + tTxt,
          t[1] === 1 ? AZUL : t[1] === 2 ? AMBAR : VERDE)
    ];
  }

  function fmtHM(ms) { var p = partesBogota(ms); return pad2(p.h) + ':' + pad2(p.mi); }
  function fmtLapso(ms) { return ms < 2 * MS_MIN ? Math.max(1, Math.round(ms / 1000)) + ' s' : fmtMinutos(ms / MS_MIN); }   // < 2 min en segundos: es el corte del salto

  // Qué pasó en cada movimiento, solo hechos medidos: [regeneración en ese rato o no, salto brusco dentro del tramo si lo hubo].
  function comentarioTramo(tr, d, pts) {
    var dv = tr.v1 - tr.v0, hueco = 0, salto = null;
    var ses = d.sesiones.filter(function (x) { return x.desde <= tr.t1 && x.hasta >= tr.t0; });
    pts.forEach(function (p, i) {
      if (!i || p[0] <= tr.t0 || p[0] > tr.t1) return;
      var q = pts[i - 1], paso = p[1] - q[1];
      hueco = Math.max(hueco, p[0] - q[0]);
      // El salto más grande entre dos lecturas seguidas, en el mismo sentido del tramo y en menos de 2 min
      if (paso * dv > 0 && Math.abs(paso) >= RES24_SALTO_PP && p[0] - q[0] < 2 * MS_MIN && (!salto || Math.abs(paso) > Math.abs(salto.paso))) salto = { paso: paso, t: p[0], lapso: p[0] - q[0] };
    });
    var NOMBRE = { completa: 'completa', fria: 'no calentó lo suficiente', abortada: 'abortada', sintemp: 'sin dato de temperatura', curso: 'en curso' };
    var l1 = ses.length ? 'durante la regeneración de ' + fmtHM(ses[0].desde) + ' (' + NOMBRE[ses[0].clase] + ')' + (ses.length > 1 ? ' y ' + (ses.length - 1) + ' más' : '')
      : 'sin testigo de regeneración en ese rato';
    if (hueco > 3 * MS_HORA) l1 += ' · ' + fmtLapso(hueco) + ' sin lecturas en medio';
    var l2 = salto ? (salto.paso > 0 ? 'salto de +' : 'caída de −') + Math.round(Math.abs(salto.paso)) + ' pts en ' + fmtLapso(salto.lapso) + ' a las ' + fmtHM(salto.t) : '';
    return [l1, l2];
  }

  function seccionHollin24h(out, txt, caja, linea, r, d, X0, AN, y) {
    var pts = d.hollin, tramos = d.tramos;
    var alto = 72 + (pts.length ? 330 : 60);
    var lista = tramos.length > RES24_MAX_TRAMOS
      ? tramos.slice().sort(function (a, b) { return Math.abs(b.v1 - b.v0) - Math.abs(a.v1 - a.v0); }).slice(0, RES24_MAX_TRAMOS).sort(function (a, b) { return a.t0 - b.t0; })
      : tramos;
    var porCol = Math.ceil(lista.length / 2), FILA = 66;
    if (pts.length) alto += 48 + Math.max(1, porCol) * FILA + (lista.length < tramos.length ? 26 : 0);
    caja(X0, y, AN, alto, D.panelAlt, D.border, 12);
    txt(X0 + 24, y + 40, 'Hollín: subidas y bajadas', 20, '#FFFFFF', ' font-weight="700"');
    linea(X0, X0 + AN, y + 62);
    if (!pts.length) {
      txt(X0 + 24, y + 104, 'Sin lecturas de hollín en las ' + RES24_H + ' h.', 16, D.muted);
      return y + alto + 20;
    }

    // Resumen en una línea
    var sube = tramos.filter(function (t) { return t.v1 > t.v0; }), baja = tramos.filter(function (t) { return t.v1 < t.v0; });
    var suma = function (a) { return Math.round(a.reduce(function (s, t) { return s + Math.abs(t.v1 - t.v0); }, 0)); };
    var mx = pts.reduce(function (a, p) { return p[1] > a[1] ? p : a; }), mn = pts.reduce(function (a, p) { return p[1] < a[1] ? p : a; });
    var ult = pts[pts.length - 1];
    txt(X0 + 24, y + 92, 'Empezó en ' + Math.round(pts[0][1]) + ' % · máximo ' + Math.round(mx[1]) + ' % (' + fmtFecha(mx[0]) + ') · mínimo ' + Math.round(mn[1]) +
      ' % (' + fmtFecha(mn[0]) + ') · última lectura ' + Math.round(ult[1]) + ' % (' + fmtFecha(ult[0]) + ')', 15, D.text);
    var veces = function (a, verbo, signo) { return a.length ? verbo + ' ' + a.length + (a.length === 1 ? ' vez' : ' veces') + ' (' + signo + suma(a) + ' pts en total)' : 'no ' + verbo.toLowerCase(); };
    var frase = veces(sube, 'Subió', '+') + ' · ' + veces(baja, 'Bajó', '−').replace(/^B/, 'b');
    txt(X0 + 24, y + 116, frase.charAt(0).toUpperCase() + frase.slice(1), 15, D.textSoft);

    // Gráfica: hollín con franjas de cada regeneración (color = su resultado) y raya del umbral de la marca
    var gx = X0 + 64, gw = AN - 64 - 24, gy = y + 150, gh = 230, carril = y + 132;
    var hi = Math.max(100, Math.ceil(mx[1] / 50) * 50);
    var X = function (t) { return gx + (t - d.desde) / (d.ahora - d.desde) * gw; };
    var Y = function (v) { return gy + gh - Math.min(Math.max(v, 0), hi) / hi * gh; };
    for (var v = 0; v <= hi; v += hi <= 100 ? 25 : 50) {
      out.push('<line x1="' + gx + '" x2="' + (gx + gw) + '" y1="' + Math.round(Y(v)) + '" y2="' + Math.round(Y(v)) + '" stroke="' + D.border + '" stroke-opacity="0.7"/>');
      txt(gx - 8, Y(v) + 4, v + ' %', 12, D.muted, ' text-anchor="end"');
    }
    out.push('<rect x="' + gx + '" y="' + carril + '" width="' + gw + '" height="10" rx="3" fill="' + D.border + '" fill-opacity="0.5"/>');
    txt(gx - 8, carril + 9, 'regen.', 11, D.muted, ' text-anchor="end"');
    d.sesiones.forEach(function (x) {
      var x1 = X(Math.max(x.desde, d.desde)), x2 = Math.max(x1 + 4, X(Math.min(x.hasta, d.ahora)));
      out.push('<rect x="' + Math.round(x1) + '" y="' + gy + '" width="' + Math.round(x2 - x1) + '" height="' + gh + '" fill="' + RES24_COLOR[x.clase] + '" fill-opacity="0.12"/>');
      out.push('<rect x="' + Math.round(x1) + '" y="' + carril + '" width="' + Math.round(x2 - x1) + '" height="10" rx="2" fill="' + RES24_COLOR[x.clase] + '"/>');
    });
    if (typeof r.umbralHollin === 'number') {
      out.push('<line x1="' + gx + '" x2="' + (gx + gw) + '" y1="' + Math.round(Y(r.umbralHollin)) + '" y2="' + Math.round(Y(r.umbralHollin)) + '" stroke="#FBBF24" stroke-width="1.5" stroke-dasharray="6 4"/>');
      txt(gx + gw - 4, Y(r.umbralHollin) - 6, 'umbral ' + Math.round(r.umbralHollin) + ' %', 12, '#FBBF24', ' text-anchor="end" stroke="' + D.panelAlt + '" stroke-width="3" paint-order="stroke"');
    }
    // Línea cortada donde no hay lecturas por más de 3 h: no se une lo que no se midió
    var dPath = pts.map(function (p, i) { return (!i || p[0] - pts[i - 1][0] > 3 * MS_HORA ? 'M' : 'L') + Math.round(X(p[0]) * 10) / 10 + ' ' + Math.round(Y(p[1]) * 10) / 10; }).join('');
    out.push('<path d="' + dPath + '" fill="none" stroke="' + D.azul + '" stroke-width="2" stroke-linejoin="round"/>');
    // Horas cada 3 h
    var t3 = Math.ceil(d.desde / (3 * MS_HORA)) * 3 * MS_HORA;
    for (var t = t3; t <= d.ahora; t += 3 * MS_HORA) txt(X(t), gy + gh + 20, fmtHM(t), 12, D.muted, ' text-anchor="middle"');
    // Etiquetas en los extremos de cada movimiento: primero los movimientos grandes; se salta la que choca con otra
    var piv = [];
    tramos.forEach(function (tr, i) {
      if (!i) piv.push({ t: tr.t0, v: tr.v0, peso: 0, arriba: tr.v1 < tr.v0 });
      var sig = tramos[i + 1], peso = Math.abs(tr.v1 - tr.v0) + (sig ? Math.abs(sig.v1 - sig.v0) : 0);
      piv.push({ t: tr.t1, v: tr.v1, peso: peso, arriba: tr.v1 > tr.v0 });
    });
    var puestas = [];
    piv.slice().sort(function (a, b) { return b.peso - a.peso; }).forEach(function (p) {
      var px = X(p.t), py = p.arriba ? Y(p.v) - 8 : Y(p.v) + 18;
      if (py < gy + 12) py = Y(p.v) + 18;
      if (py > gy + gh - 2) py = Y(p.v) - 8;
      if (puestas.some(function (q) { return Math.abs(q[0] - px) < 40 && Math.abs(q[1] - py) < 16; })) return;
      puestas.push([px, py]);
      out.push('<circle cx="' + Math.round(px) + '" cy="' + Math.round(Y(p.v)) + '" r="3.5" fill="' + D.azul + '" stroke="' + D.panelAlt + '" stroke-width="2"/>');
      txt(Math.min(Math.max(px, gx + 16), gx + gw - 16), py, Math.round(p.v) + ' %', 12, '#FFFFFF', ' font-weight="700" text-anchor="middle" stroke="' + D.panelAlt + '" stroke-width="3" paint-order="stroke"');
    });

    // Lista de movimientos (dos columnas, en orden de hora)
    var yl = gy + gh + 44, cw = (AN - 48 - 24) / 2;
    linea(X0 + 24, X0 + AN - 24, yl - 14);
    if (!lista.length) txt(X0 + 24, yl + 22, 'El hollín no se movió ' + RES24_TRAMO_PP + ' puntos o más en las ' + RES24_H + ' h.', 15, D.muted);
    lista.forEach(function (tr, i) {
      var col = i < porCol ? 0 : 1, fila = col ? i - porCol : i;
      var x = X0 + 24 + col * (cw + 24), yy = yl + fila * FILA, dv = Math.round(tr.v1 - tr.v0), arriba = dv > 0;
      txt(x, yy + 18, (arriba ? '▲ Subió ' : '▼ Bajó ') + Math.abs(dv) + ' pts', 15, arriba ? D.rojoTxt : '#34D399', ' font-weight="700"');
      txt(x + 150, yy + 18, Math.round(tr.v0) + ' → ' + Math.round(tr.v1) + ' %', 15, '#FFFFFF', ' font-weight="700"');
      txt(x + cw, yy + 18, fmtFecha(tr.t0) + ' → ' + fmtHM(tr.t1) + ' (' + fmtLapso(tr.t1 - tr.t0) + ')', 13, D.textSoft, ' text-anchor="end"');
      var com = comentarioTramo(tr, d, pts);
      txt(x, yy + 38, recortar(com[0], 72), 13, D.muted);
      if (com[1]) txt(x, yy + 56, com[1], 13, '#FBBF24');
    });
    if (lista.length < tramos.length) txt(X0 + 24, yl + porCol * FILA + 12, 'Se muestran los ' + lista.length + ' movimientos más grandes de ' + tramos.length + '.', 13, D.muted);
    return y + alto + 4;
  }

  // Devuelve { svg, W, H }. Los textos de Geotab (nombre, marca, diagnósticos) pasan por xml().
  function svgResumen24h(r, d) {
    var W = RES24_W, X0 = 40, AN = W - 80, out = [], y;
    var partes = String(r.nombre).split('-'), codigo = partes[0], placa = partes.slice(1).join('-');
    function txt(x, yy, t, px, color, extra) {
      out.push('<text x="' + Math.round(x) + '" y="' + Math.round(yy) + '" font-size="' + px + '" fill="' + color + '"' + (extra || '') + '>' + xml(t) + '</text>');
    }
    function caja(x, yy, w, h, fondo, borde, rx, grosor) {
      out.push('<rect x="' + Math.round(x) + '" y="' + Math.round(yy) + '" width="' + Math.round(w) + '" height="' + Math.round(h) + '" rx="' + (rx || 10) + '" fill="' + fondo + '"' +
        (borde ? ' stroke="' + borde + '" stroke-width="' + (grosor || 1.5) + '"' : '') + '/>');
    }
    function linea(x1, x2, yy) { out.push('<line x1="' + Math.round(x1) + '" x2="' + Math.round(x2) + '" y1="' + Math.round(yy) + '" y2="' + Math.round(yy) + '" stroke="' + D.border + '"/>'); }
    function pildora(x, yy, t, color, fondo, px) {
      var w = anchoTexto(t, px, true) + 28;
      caja(x, yy, w, px + 22, fondo, color, 8, 1);
      txt(x + 14, yy + px + 6, t, px, color, ' font-weight="700"');
      return w;
    }

    // Encabezado y banda del móvil (como el expediente)
    txt(X0, 62, 'EXPEDIENTE DEL MÓVIL', 34, '#FFFFFF', ' font-weight="800"');
    txt(X0, 96, 'Resumen DPF · últimas ' + RES24_H + ' h · ' + fmtFechaCompleta(d.desde) + ' al ' + fmtFechaCompleta(d.ahora) + ' · ' + r.ciudad, 16, D.muted);
    linea(0, W, 120);
    caja(X0, 144, AN, 96, D.panelSoft, '#3B82F6', 12, 2);
    txt(X0 + 28, 210, 'MÓVIL ' + codigo + (placa ? ' · ' + placa : ''), 44, '#FFFFFF', ' font-weight="800"');
    var me = modeloExpediente(r), ch = CHIP_OSCURO[me.chipNivel] || CHIP_OSCURO[0];
    var wMarca = anchoTexto(r.marca, 17, true) + 28, xMarca = X0 + AN - 24 - wMarca;
    pildora(xMarca, 173, r.marca, '#E2E8F0', D.border, 17);
    var tEstado = '● ' + me.chipTexto;
    pildora(xMarca - 14 - (anchoTexto(tEstado, 17, true) + 28), 173, tEstado, ch.texto, ch.fondo, 17);

    // Estado actual
    var cx = X0;
    y = 264;
    chipsResumen24h(r, d).forEach(function (c) {
      var w = anchoTexto(c.t, 16, true) + 28;
      if (cx + w > X0 + AN) { cx = X0; y += 52; }
      pildora(cx, y, c.t, c.color, c.fondo, 16);
      cx += w + 14;
    });
    y += 38 + 24;

    // Recuadros
    var n = { completa: 0, fria: 0, abortada: 0, sintemp: 0, curso: 0 };
    d.sesiones.forEach(function (s) { n[s.clase]++; });
    var total = d.sesiones.length, noComp = n.fria + n.abortada;
    // v1.64 (pedido del usuario 18/12): solo los códigos activos a la hora (último registro de Geotab no es "apagado"), sin cantidades.
    var activos = d.codigos.filter(function (c) { return !c.apagado; }), hora = fmtFecha(d.ahora).slice(-5);
    var kpis = [
      { t: 'REGENERACIONES', v: total, c: '#FFFFFF', sub: ['en ' + RES24_H + ' h' + (n.curso ? ' · ' + n.curso + ' en curso' : ''), n.sintemp ? n.sintemp + ' sin temperatura' : ''] },
      { t: 'COMPLETAS', v: n.completa, c: D.verde, sub: [total ? Math.round(n.completa / total * 100) + ' % del total' : 'sin regeneraciones'] },
      { t: 'NO COMPLETAS', v: noComp, c: noComp ? D.rojo : '#FFFFFF', sub: [n.fria + ' no calentaron', n.abortada + ' abortadas'] },
      { t: 'CÓDIGOS ACTIVOS', v: activos.length, c: activos.length ? D.rojoTxt : '#FFFFFF', sub: ['a la hora (' + hora + ')'] }
    ];
    var kw = (AN - 60) / 4, kh = 150;
    kpis.forEach(function (k, i) {
      var x = X0 + i * (kw + 20);
      caja(x, y, kw, kh, D.panelAlt, D.border, 12);
      txt(x + 22, y + 36, k.t, 14, D.muted, ' font-weight="700" letter-spacing="0.6"');
      txt(x + 22, y + 92, String(k.v), 48, k.c, ' font-weight="800"');
      k.sub.filter(Boolean).forEach(function (s, j) { txt(x + 22, y + 120 + j * 20, s, 15, D.muted); });
    });
    y += kh + 20;

    // Paneles: regeneraciones (izquierda) y códigos (derecha)
    var pw = (AN - 20) / 2, xL = X0, xR = X0 + pw + 20;
    var clases = ['completa', 'fria', 'abortada', 'sintemp', 'curso'].filter(function (k, i) { return i < 3 || n[k]; });
    var filas = activos.slice(0, RES24_MAX_CODIGOS), resto = activos.length - filas.length;
    var hP = Math.max(62 + 28 + 36 + 24 + clases.length * 38 + 60, 62 + 16 + Math.max(1, filas.length) * 66 + (resto > 0 ? 34 : 0) + 16);
    caja(xL, y, pw, hP, D.panelAlt, D.border, 12);
    caja(xR, y, pw, hP, D.panelAlt, D.border, 12);
    txt(xL + 24, y + 40, 'Regeneraciones', 20, '#FFFFFF', ' font-weight="700"');
    txt(xR + 24, y + 40, 'Códigos activos a la hora (' + hora + ')', 20, '#FFFFFF', ' font-weight="700"');
    linea(xL, xL + pw, y + 62);
    linea(xR, xR + pw, y + 62);

    var yb = y + 90, bw = pw - 48, bx = xL + 24;
    if (total) {
      out.push('<clipPath id="res24barra"><rect x="' + Math.round(bx) + '" y="' + yb + '" width="' + Math.round(bw) + '" height="36" rx="8"/></clipPath><g clip-path="url(#res24barra)">');
      clases.forEach(function (k) {
        if (!n[k]) return;
        var w = bw * n[k] / total;
        out.push('<rect x="' + Math.round(bx) + '" y="' + yb + '" width="' + Math.round(w) + '" height="36" fill="' + RES24_COLOR[k] + '" stroke="' + D.panelAlt + '" stroke-width="2"/>');
        if (w >= 26) txt(bx + w / 2, yb + 24, String(n[k]), 17, '#0F172A', ' font-weight="800" text-anchor="middle"');
        bx += w;
      });
      out.push('</g>');
    } else {
      caja(bx, yb, bw, 36, D.panelSoft, null, 8);
      txt(bx + bw / 2, yb + 24, 'Sin regeneraciones en las ' + RES24_H + ' h', 15, D.muted, ' text-anchor="middle"');
    }
    var yl = yb + 36 + 24;
    clases.forEach(function (k, i) {
      var yy = yl + i * 38;
      caja(xL + 24, yy, 16, 16, RES24_COLOR[k], null, 3);
      txt(xL + 52, yy + 14, RES24_NOMBRE[k], 16, D.text);
      txt(xL + pw - 24, yy + 15, String(n[k]), 20, '#FFFFFF', ' font-weight="800" text-anchor="end"');
    });
    var yf = yl + clases.length * 38 + 4, ultima = d.sesiones.filter(function (s) { return s.clase === 'completa'; }).pop();
    linea(xL + 24, xL + pw - 24, yf);
    txt(xL + 24, yf + 32, ultima ? 'Última completa: ' + fmtFecha(ultima.desde) + ' · ' + Math.floor(ultima.min450) + ' min sobre ' + HIST_T_EFECTIVA + ' °C'
      : 'Ninguna completa en las ' + RES24_H + ' h', 15, ultima ? D.textSoft : D.muted);

    var yc = y + 78;
    if (!filas.length) txt(xR + 24, yc + 36, 'Ningún código del motor activo a la hora', 16, D.muted);
    filas.forEach(function (c, i) {
      // **Unknown Diagnostic = código del fabricante que Geotab no describe: "Sin clasificar", no se inventa qué es
      var sinClase = /^\*\*Unknown/i.test(c.nombre), etiqueta = c.escape ? 'Escape' : sinClase ? 'Sin clasificar' : 'Motor';
      var yy = yc + i * 66, tw = anchoTexto(etiqueta, 13, true) + 16;
      caja(xR + 24, yy + 10, tw, 24, c.escape ? 'rgba(255,77,79,0.16)' : sinClase ? 'rgba(148,163,184,0.14)' : 'rgba(245,158,11,0.16)', null, 5);
      txt(xR + 32, yy + 27, etiqueta, 13, c.escape ? D.rojoTxt : sinClase ? D.muted : '#FBBF24', ' font-weight="700"');
      // FMI 0 es un código válido (el más severo): se compara con null, no con "falsy"
      txt(xR + 34 + tw, yy + 29, 'SPN ' + (c.spn != null ? c.spn : '—') + ' · FMI ' + (c.fmi != null ? c.fmi : '—'), 17, '#FFFFFF', ' font-weight="700"');
      var corto = String(c.nombre).replace(/^Postratamiento 1 /i, '');
      var desc = (sinClase ? 'Código del fabricante sin descripción' : recortar(corto.charAt(0).toUpperCase() + corto.slice(1), 40)) + ' · ';
      // v1.64: estado del último registro de Geotab: apagado (None) o activo; activo dentro de las 24 h = confirmado.
      txt(xR + 24, yy + 54, desc + 'último reporte ' + fmtFecha(c.ultima), 13, D.muted);
      if (i < filas.length - 1) linea(xR + 24, xR + pw - 24, yy + 66);
    });
    if (resto > 0) txt(xR + 24, yc + filas.length * 66 + 24, 'y ' + resto + ' más (ver la Ficha)', 14, D.muted);
    y += hP + 20;
    y = seccionHollin24h(out, txt, caja, linea, r, d, X0, AN, y);

    txt(X0, y + 34, 'Completa = ' + RES24_MIN_COMPLETA + ' min o más con el filtro sobre ' + HIST_T_EFECTIVA + ' °C. Abortada = menos de ' + HIST_ABORTADA_MIN +
      ' min. Códigos activos: del motor (SPN/FMI), con último registro «activo» en las 24 h.', 13, D.faint);
    txt(X0, y + 54, 'Hollín: subidas y bajadas de ' + RES24_TRAMO_PP + ' puntos o más; las lecturas sueltas fuera de rango no se cuentan. Seguimiento de Regeneraciones DPF · datos al ' +
      fmtFechaCompleta(d.ahora) + '.', 13, D.faint);
    var H = y + 80;
    return {
      W: W, H: H,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" font-family="Segoe UI, Arial, Helvetica, sans-serif">' +
        '<rect width="' + W + '" height="' + H + '" fill="' + D.bg + '"/>' + out.join('') + '</svg>'
    };
  }

  function pngResumen24h(m) {
    var grande = m.svg.replace('width="' + m.W + '" height="' + m.H + '"', 'width="' + m.W * ESCALA_IMG + '" height="' + m.H * ESCALA_IMG + '"');
    return svgAImagen(grande).then(function (img) {
      var lienzo = document.createElement('canvas');
      lienzo.width = m.W * ESCALA_IMG;
      lienzo.height = m.H * ESCALA_IMG;
      lienzo.getContext('2d').drawImage(img, 0, 0, lienzo.width, lienzo.height);
      return new Promise(function (ok, fallo) {
        lienzo.toBlob(function (b) { if (b) ok(b); else fallo(new Error('No se pudo crear la imagen.')); }, 'image/png');
      });
    });
  }

  // Ventana con la imagen y los botones Copiar / Descargar. Usa el mismo cierre que el expediente (Esc, clic afuera).
  function abrirResumen24h(r) {
    cerrarExpediente();
    var ahora = Date.now(), p = partesBogota(ahora), blob = null;
    var nombre = 'Resumen24h_DPF_' + slug(r.nombre) + '_' + p.a + pad2(p.m + 1) + pad2(p.d) + '_' + pad2(p.h) + pad2(p.mi) + '.png';
    var superposicion = crear('div', {
      position: 'fixed', top: ALTO_BARRA_MYGEOTAB + 'px', left: '0', right: '0', bottom: '0', zIndex: '10000', overflowY: 'auto',
      background: 'rgba(8,10,16,0.74)', padding: '0 16px 24px 16px', boxSizing: 'border-box', fontFamily: T.font
    });
    superposicion.setAttribute('role', 'dialog');
    superposicion.setAttribute('aria-modal', 'true');
    superposicion.setAttribute('aria-label', 'Resumen de las últimas 24 h del móvil ' + r.nombre);
    superposicion.addEventListener('mousedown', function (e) { if (e.target === superposicion) cerrarExpediente(); });
    var tarjeta = crear('div', {
      width: '100%', maxWidth: '1140px', margin: '16px auto 0 auto', color: D.text,
      background: D.panel, border: '1px solid ' + D.border, borderRadius: '8px', boxShadow: '0 25px 50px rgba(0,0,0,0.5)'
    });
    var cab = crear('div', {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px',
      position: 'sticky', top: '0', zIndex: '3', borderRadius: '8px 8px 0 0', background: D.panelAlt, borderBottom: '1px solid ' + D.border, padding: '14px 20px'
    });
    cab.appendChild(crear('h2', { margin: '0', fontSize: '1.1rem', fontWeight: '700', color: '#FFFFFF' }, 'Resumen ' + RES24_H + ' h · ' + r.nombre));
    var derecha = crear('div', { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' });
    var botones = crear('div', { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' });
    var bCopiar = botonExpediente('Copiar imagen', 'copiar', 'verde'), bDescargar = botonExpediente('Descargar imagen', 'descargar', 'gris');
    var bCerrar = botonExpediente('Cerrar', 'cerrar', 'borde');
    var aviso = crear('div', { fontSize: '0.74rem', color: D.verde, maxWidth: '360px', textAlign: 'right', lineHeight: '1.35' });
    function habilitar(si) {
      bCopiar.disabled = bDescargar.disabled = !si;
      bCopiar.style.opacity = bDescargar.style.opacity = si ? '1' : '0.6';
    }
    habilitar(false);
    bDescargar.addEventListener('click', function () {
      descargarArchivo(nombre, blob, 'image/png');
      aviso.textContent = 'Imagen descargada: adjúntala en el grupo de WhatsApp.';
    });
    bCopiar.addEventListener('click', function () {
      var puede = navigator.clipboard && navigator.clipboard.write && window.ClipboardItem;
      (puede ? navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]) : Promise.reject(new Error('sin portapapeles'))).then(function () {
        aviso.textContent = '✓ Imagen copiada: pégala en el grupo de WhatsApp (Ctrl+V).';
      }, function () {
        descargarArchivo(nombre, blob, 'image/png');
        aviso.textContent = 'No se pudo copiar al portapapeles: se descargó la imagen, adjúntala en WhatsApp.';
      });
    });
    bCerrar.addEventListener('click', cerrarExpediente);
    botones.appendChild(bCopiar);
    botones.appendChild(bDescargar);
    botones.appendChild(bCerrar);
    derecha.appendChild(botones);
    derecha.appendChild(aviso);
    cab.appendChild(derecha);
    tarjeta.appendChild(cab);
    var cuerpo = crear('div', { padding: '16px 20px 20px 20px' });
    cuerpo.appendChild(mensajeVacio('Consultando las últimas ' + RES24_H + ' h de ' + r.nombre + ' en Geotab…'));
    tarjeta.appendChild(cuerpo);
    superposicion.appendChild(tarjeta);
    document.body.appendChild(superposicion);
    var alTeclado = function (e) { if (e.key === 'Escape') cerrarExpediente(); };
    document.addEventListener('keydown', alTeclado);
    expedienteAbierto = { superposicion: superposicion, foco: document.activeElement, desbordeBody: document.body.style.overflow, alTeclado: alTeclado };
    document.body.style.overflow = 'hidden';
    bCerrar.focus();

    datosResumen24h(r.id, ahora).then(function (d) { return pngResumen24h(svgResumen24h(r, d)); }).then(function (b) {
      if (!superposicion.parentNode) return;   // la cerraron mientras consultaba
      blob = b;
      cuerpo.innerHTML = '';
      var img = crear('img', { width: '100%', display: 'block', borderRadius: '8px' });
      img.src = URL.createObjectURL(b);
      img.alt = 'Resumen de las últimas ' + RES24_H + ' h de ' + r.nombre;
      cuerpo.appendChild(img);
      habilitar(true);
    }, function (err) {
      if (!superposicion.parentNode) return;
      cuerpo.innerHTML = '';
      cuerpo.appendChild(crear('div', { padding: '14px', color: D.rojo, fontSize: '0.84rem' }, 'No se pudo armar el resumen: ' + describirError(err)));
    });
  }

  function ponerSoloAvisos(activo) {
    ficha.soloAvisos = activo;
    // Al volver a todos, la próxima carga es la base de "próximos": no se anuncian de golpe los que ya estaban.
    if (!activo) proximosAvisados = null;
    renderizar();
  }

  // Franja visible en todas las pestañas mientras Dora y la alarma solo avisan de un vehículo.
  function franjaSoloAvisos() {
    var r = (datosCache ? datosCache.resultados : []).filter(function (x) { return x.id === ficha.id; })[0];
    var f = crear('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '10px 14px', marginBottom: '14px',
      background: 'rgba(251,146,60,0.14)', border: '1px solid ' + D.naranja, borderRadius: '8px', color: D.naranja, fontSize: '0.84rem', fontWeight: '600' },
      '🔈 Dora y la alarma solo avisan de ' + (r ? r.nombre : 'el vehículo de la ficha') + '. Los demás vehículos no suenan. Se apaga solo al salir del add-in.');
    var b = crear('button', { padding: '6px 12px', background: 'transparent', border: '1px solid ' + D.naranja, borderRadius: '6px', color: D.naranja, fontFamily: T.font,
      fontSize: '0.8rem', fontWeight: '700', cursor: 'pointer' }, 'Volver a avisar de todos');
    b.type = 'button';
    b.addEventListener('click', function () { ponerSoloAvisos(false); });
    f.appendChild(b);
    return f;
  }

  function seccionFicha(resultados) {
    var lista = resultados.slice().sort(function (a, b) { return a.nombre < b.nombre ? -1 : 1; });
    var r = lista.filter(function (x) { return x.id === ficha.id; })[0] || null;
    var panel = seccionPanel(D.azul, 'Ficha del vehículo', r ? r.nombre : '(elige un vehículo)',
      'Todo de un solo vehículo en el período: regeneraciones por día, hollín, códigos de falla del escape y cada regeneración.');
    var barra = crear('div', { display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', borderBottom: '1px solid ' + D.borde2, flexWrap: 'wrap' });
    var sel = crear('select', {
      padding: '8px 12px', background: D.panelSoft, border: '1px solid ' + (r ? D.verde : D.border), borderRadius: '8px', fontSize: '0.86rem',
      fontFamily: T.font, color: D.text, outline: 'none', colorScheme: 'dark', minWidth: '240px', maxWidth: '100%'
    });
    sel.setAttribute('aria-label', 'Vehículo de la ficha');
    sel.appendChild(new Option('Elige un vehículo…', ''));
    lista.forEach(function (x) { sel.appendChild(new Option(x.nombre, x.id)); });
    sel.value = r ? r.id : '';
    sel.addEventListener('change', function () {
      ficha.id = sel.value;
      ficha.todosCodigos = false;
      if (ficha.id) cargarFicha();
      if (!ficha.id && ficha.soloAvisos) ponerSoloAvisos(false);   // sin vehículo no hay a quién seguir
      else renderizar();
    });
    barra.appendChild(sel);
    DIAS_FICHA.forEach(function (d) {
      var activo = ficha.dias === d;
      var b = crear('button', {
        padding: '7px 14px', borderRadius: '999px', border: '1px solid ' + (activo ? D.verde : D.border), cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem',
        background: activo ? 'rgba(0,208,132,0.15)' : 'transparent', color: activo ? '#FFFFFF' : D.textSoft, fontWeight: activo ? '700' : '500'
      }, d + ' días');
      b.type = 'button';
      b.setAttribute('aria-pressed', activo ? 'true' : 'false');
      b.addEventListener('click', function () {
        if (ficha.dias === d) return;
        ficha.dias = d;
        if (ficha.id) cargarFicha();
        renderizar();
      });
      barra.appendChild(b);
    });
    if (r) {
      var res24 = crear('button', {
        marginLeft: 'auto', padding: '7px 14px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem', fontWeight: '700',
        border: '1px solid ' + D.verde, background: 'rgba(0,208,132,0.14)', color: D.verde
      }, '🕘 Resumen ' + RES24_H + ' h');
      res24.type = 'button';
      res24.title = 'Imagen con las regeneraciones, los códigos de falla y el estado de las últimas ' + RES24_H + ' h, lista para copiar o descargar.';
      res24.addEventListener('click', function () { abrirResumen24h(r); });
      barra.appendChild(res24);
    }
    if (r && ficha.estado === 'listo' && ficha.datos) {
      var pdf = crear('button', {
        padding: '7px 14px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem', fontWeight: '700',
        border: '1px solid ' + D.azul, background: 'rgba(78,168,255,0.14)', color: D.azul
      }, '📄 Descargar PDF');
      pdf.type = 'button';
      pdf.title = 'Informe de este vehículo con el período y los códigos elegidos. Se abre el cuadro de impresión: elige "Guardar como PDF".';
      pdf.addEventListener('click', function () { descargarPdfFicha(ficha.datos, r); });
      barra.appendChild(pdf);
    }
    if (r) {
      var solo = crear('button', {
        padding: '7px 14px', borderRadius: '8px', cursor: 'pointer', fontFamily: T.font, fontSize: '0.8rem', fontWeight: '700',
        border: '1px solid ' + (ficha.soloAvisos ? D.naranja : D.border), background: ficha.soloAvisos ? 'rgba(251,146,60,0.18)' : 'transparent',
        color: ficha.soloAvisos ? D.naranja : D.textSoft
      }, ficha.soloAvisos ? '🔈 Avisos solo de este vehículo: encendido' : '🔈 Avisos solo de este vehículo');
      solo.type = 'button';
      solo.setAttribute('aria-pressed', ficha.soloAvisos ? 'true' : 'false');
      solo.title = 'Dora y la alarma avisan solo de este vehículo hasta que lo apagues o salgas del add-in.';
      solo.addEventListener('click', function () { ponerSoloAvisos(!ficha.soloAvisos); });
      barra.appendChild(solo);
    }
    panel.appendChild(barra);
    var cuerpo = crear('div', { padding: '14px 16px' });
    panel.appendChild(cuerpo);
    if (r && !ficha.estado) cargarFicha();   // elegido desde el expediente: se consulta al abrir la pestaña
    if (!r) cuerpo.appendChild(mensajeVacio(ficha.id ? 'El vehículo elegido no está en el filtro actual (base o grupos). Elige otro.'
      : 'Elige un vehículo para ver su ficha. Solo aparecen los de la base y los grupos elegidos.'));
    else if (ficha.estado === 'cargando') cuerpo.appendChild(mensajeVacio('Consultando ' + ficha.dias + ' días de ' + r.nombre + ' en Geotab…'));
    else if (ficha.estado === 'error') cuerpo.appendChild(crear('div', { padding: '14px', color: D.rojo, fontSize: '0.84rem' }, 'No se pudo armar la ficha: ' + ficha.error));
    else if (ficha.datos) pintarFicha(cuerpo, ficha.datos, r);
    return panel;
  }

  return {
    // v1.32: entrada para el bot de Telegram (herramientas/imagen_expediente.py), que genera la imagen del expediente con
    // ESTE mismo código en un navegador sin pantalla. MyGeotab no la llama. e = { ahora: ms, vehiculo: {id, nombre,
    // ciudad, marca}, filas: {hollin, lampara, interruptor, ignicion, regen} } con las filas de StatusData tal como las da
    // Geotab ({dateTime, data}). Devuelve una promesa con el PNG en base64.
    // v1.55: informe de turno del bot (herramientas/informe_regeneraciones_turno.py), con los mismos criterios del tablero:
    // por vehículo, las regeneraciones que EMPEZARON en [desde, hasta) con su resultado (historial) y la lámpara/hollín
    // al cierre. Solo datos, no dibuja. e = { ahora, desde, hasta, vehiculos: [{ id, nombre, ciudad, marca, filas }] }.
    // Devuelve también los umbrales, para que la explicación del PDF no quede con números desactualizados.
    informeTurno: function (e) {
      var criterios = {
        abortadaMin: HIST_ABORTADA_MIN, tSinCalentar: HIST_T_SIN_CALENTAR, tEfectiva: HIST_T_EFECTIVA, caidaMin: REGEN_CAIDA_MIN_PP,
        unirMin: HIST_FUSION_MIN, hollinAntesH: HIST_HOLLIN_ANTES_MAX_H, hollinDespuesMin: HIST_HOLLIN_DESPUES_MIN, manualAntesMin: REGEN_MARGEN_MANUAL_MIN,
        avisarH: UMBRAL_HORAS_ALERTA_CONDUCTOR, escalarH: UMBRAL_HORAS_ESCALADO_CONDUCTOR, umbralDefecto: HOLLIN_PROXIMO_DEFECTO,
        umbralesMarca: UMBRAL_HOLLIN_POR_MARCA, lamparaAprox: HOLLIN_LAMPARA_APROX
      };
      return { criterios: criterios, vehiculos: e.vehiculos.map(function (v) {
        var f = v.filas || {}, sen = {};
        ['hollin', 'lampara', 'interruptor', 'ignicion', 'regen'].forEach(function (k) { sen[k] = aMuestras(f[k]); });
        var r = resultadoDe(v, sen, e.ahora);
        var sesiones = sesionesHistorial(sen.regen, sen.hollin, aMuestras(f.temp), sen.interruptor, e.ahora, sen.ignicion)
          .filter(function (s) { return s.desde >= e.desde && s.desde < e.hasta; })
          .map(function (s) {
            return { desde: s.desde, hasta: s.hasta, minutos: s.minutos, resultado: s.resultado, etiqueta: etiquetaRegen(s),
              hollinAntes: s.hollinAntes, hollinMin: s.hollinMin, tempMax: s.tempMax, manual: s.manuales.length > 0 };
          });
        return {
          id: v.id, sesiones: sesiones, hollin: r.hollinActual ? r.hollinActual.valor : null, umbral: r.umbralHollin, proximo: r.proximo,
          lampara: r.abierto ? { desde: r.abierto.desde, horasMotor: r.abierto.horasMotor, codigo: r.estado.codigo, etiqueta: r.estado.etiqueta } : null
        };
      }) };
    },
    imagenExpediente: function (e) {
      var sen = {};
      ['hollin', 'lampara', 'interruptor', 'ignicion', 'regen'].forEach(function (k) { sen[k] = aMuestras((e.filas || {})[k]); });
      var r = resultadoDe(e.vehiculo, sen, e.ahora);
      if (!r.abierto && !r.regen && !r.hollinActual) return Promise.reject(new Error('Sin hollín, lámpara ni regeneración para dibujar.'));
      var porId = {};
      porId[e.vehiculo.id] = sen;
      datosCache = { ahora: e.ahora, resultados: [r], senales: porId };   // modeloExpediente lee de aquí
      return generarImagenExpediente(modeloExpediente(r)).then(function (blob) {
        return new Promise(function (ok, fallo) {
          var lector = new FileReader();
          lector.onload = function () { ok(String(lector.result).split(',')[1]); };
          lector.onerror = function () { fallo(new Error('No se pudo leer la imagen.')); };
          lector.readAsDataURL(blob);
        });
      });
    },

    initialize: function (freshApi, freshState, initializedCallback) {
      api = freshApi; state = freshState;
      var raiz = document.getElementById('seguimientoRegeneracionRoot');
      aplicarEstilo(raiz, { fontFamily: T.font, background: D.bg, color: D.text, colorScheme: 'dark', boxSizing: 'border-box' });
      construirEncabezadoPanel(raiz);
      var cuerpo = crear('div', { padding: '18px 22px 8px 22px' });
      raiz.appendChild(cuerpo);
      construirFiltros(cuerpo);
      elementos.pestanas = crear('div', { display: 'flex', gap: '4px', borderBottom: '1px solid ' + D.border, margin: '-4px 0 16px 0' });
      elementos.pestanas.setAttribute('role', 'tablist');
      cuerpo.appendChild(elementos.pestanas);
      pintarPestanas();
      contenedorResultados = crear('div');
      cuerpo.appendChild(contenedorResultados);
      ajustarAlturaRaiz();
      initializedCallback();
    },

    focus: function (freshApi, freshState) {
      mantenerPantallaEncendida(true);
      api = freshApi; state = freshState;
      if (idIntervalo) clearInterval(idIntervalo);
      idIntervalo = setInterval(function () { cargarYRenderizar(true); }, INTERVALO_AUTO_REFRESCO_MS);
      window.addEventListener('resize', ajustarAlturaRaiz);
      ajustarAlturaRaiz();
      cargarYRenderizar(false);
    },

    blur: function () {
      mantenerPantallaEncendida(false);
      if (ficha.soloAvisos) { ficha.soloAvisos = false; proximosAvisados = null; }   // v1.46: el modo "solo este vehículo" no sobrevive a salir
      cerrarExpediente();
      window.removeEventListener('resize', ajustarAlturaRaiz);
      if (idIntervalo) { clearInterval(idIntervalo); idIntervalo = null; }
    }
  };

};
