/* ARCHIVO GENERADO por herramientas/construir_addin_baterias.py -- NO EDITAR A MANO.
   Editar _build_baterias/*.js (o _build_regeneracion_comun/ui.js) y volver a ejecutar el script. */

geotab.addin.validacionBaterias = function () {
  'use strict';

  // ============================================================================
  // LÓGICA PURA de validación de baterías (sin DOM ni API: se prueba en Node
  // contra la salida de Python, ver cambios/ del add-in).
  //
  // Dos fuentes, y la pantalla siempre dice cuál se usó:
  //   1. ESR de Geotab ("Clasificación del sistema eléctrico", 0-100): referencia.
  //   2. Señales de arranque ("Voltaje de arranque", ~1 lectura/s durante ~10 s):
  //      voltaje mínimo, caída, reposo y recuperación de cada arranque.
  //
  // Todo voltaje se normaliza a escala 12 V para comparar 12 V con 24 V
  // (24 V se divide a la mitad); la pantalla muestra voltios reales.
  //
  // Umbrales medidos con 30 días de la flota (09-nov-2026, 85 vehículos, 59 con
  // ESR, 12.465 arranques). Límites conocidos, para no sobreprometer:
  //   - Solo 3 vehículos tuvieron días con ESR < 30: el cálculo por señales de
  //     arranque se calibró casi sin ejemplos de baterías malas.
  //   - Los 21 vehículos de 24 V NO tienen ESR de Geotab: no hay umbral absoluto
  //     para ellos, solo comparación contra sus pares y contra su propia semana.
  // ============================================================================

  var MS_HORA = 3600000;
  var MS_DIA = 86400000;

  // --- ESR (bandas de Geotab y criterio del código recibido: alerta < 15) ---
  var ESR_ALERTA = 15;          // < 15 = Alerta (Malo < 5, Precaución 5-14)
  var ESR_REVISAR = 30;         // 15-29 = Revisar (en la flota, los días con ESR < 30 fueron de baterías con fallas reales)
  var ESR_CAIDA_PUNTOS = 15;    // cae >= 15 pts bajo su mediana del periodo
  var HORAS_ESR_VIGENTE = 72;   // un ESR más viejo no se usa como "actual"

  // --- Detección de arranques en la serie "Voltaje de arranque" ---
  var GAP_ARRANQUE_S = 30;      // más de 30 s entre lecturas = otro arranque
  var MIN_PUNTOS_ARRANQUE = 3;
  var CAIDA_MIN_ARRANQUE_V = 0.5;   // menos caída que esto no es un arranque
  var VOLTAJE_SISTEMA_24V = 18;     // reposo > 18 V = sistema de 24 V

  // --- Evaluación por señales (escala 12 V) ---
  var MIN_ARRANQUES_VENTANA = 5;    // con menos arranques en 7 días no se evalúa
  var MINIMO_REVISAR_12V = 6.5;     // mediana del mínimo < 6,5 V (en los casos con ESR < 30 fue 6,4 V)
  var MINIMO_VIGILAR_12V = 7.3;     // < 7,3 V: por debajo de todos los vehículos con ESR >= 50 (rango 7,3-9,0)
  var TENDENCIA_VIGILAR_V = 0.3;    // el mínimo cae >= 0,3 V vs la semana anterior (el peor cambio semanal visto fue 0,2 V)
  var TENDENCIA_REVISAR_V = 0.5;
  // v1.2: la recuperación se mide con el voltaje del GO en los 5 min siguientes al arranque, no con la curva de
  // "Voltaje de arranque" (~10 s, termina antes de que cargue el alternador). Con la curva, el 1167/1164 salían
  // "no recupera" en 91 %/69 % de los arranques desde la instalación del lector NFC; con el GO a 5 min: 6 %/0 %, y
  // ningún vehículo de la flota llega al 50 % (medido 19-nov-2026, 7 días, 82 vehículos; mediana del máximo 13,9 V).
  var RECUPERA_VENTANA_MS = 5 * 60000;
  var RECUPERA_CARGA_MIN_12V = 13.0;  // máximo del GO en 5 min < 13 V (26 V en 24 V) = el alternador no cargó
  var RECUPERA_FRACCION = 0.5;      // en >= 50 % de los arranques
  var RECUPERA_MIN_ARRANQUES = 10;  // arranques con lectura del GO en la ventana

  var NIVEL_TEXTO = { 3: 'Alerta', 2: 'Revisar', 1: 'Vigilar', 0: 'Normal' };

  function mediana(valores) {
    var v = valores.filter(function (x) { return x !== null && x !== undefined && !isNaN(x); }).sort(function (a, b) { return a - b; });
    if (!v.length) return null;
    var m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  function moda(valores) {
    var c = {}, mejor = null, nMejor = 0;
    valores.forEach(function (x) { c[x] = (c[x] || 0) + 1;
      if (c[x] > nMejor || (c[x] === nMejor && x < mejor)) { mejor = x; nMejor = c[x]; } });
    return mejor;
  }

  // Día calendario en hora de Bogotá (UTC-5, sin horario de verano): 'YYYY-MM-DD'
  function diaBogota(ms) { return new Date(ms - 5 * MS_HORA).toISOString().slice(0, 10); }

  function bandaEsr(esr) {
    if (esr === null || esr === undefined || isNaN(esr)) return 'Sin dato';
    if (esr >= 50) return 'Bueno';
    if (esr >= 15) return 'Regular';
    if (esr >= 5) return 'Precaución';
    return 'Malo';
  }

  // puntos: [[ms, voltios], ...] de UN vehículo, ordenados por tiempo.
  // Devuelve un arranque por cada curva reposo -> caída -> recuperación.
  function segmentarArranques(puntos) {
    var arranques = [], inicio = 0;
    function cerrar(desde, hasta) {          // [desde, hasta)
      if (hasta - desde < MIN_PUNTOS_ARRANQUE) return;
      var rep = puntos[desde][1], imin = desde, vmin = rep, i;
      for (i = desde; i < hasta; i++) if (puntos[i][1] < vmin) { vmin = puntos[i][1]; imin = i; }
      if (rep - vmin < CAIDA_MIN_ARRANQUE_V) return;
      var carga = -Infinity;
      for (i = imin; i < hasta; i++) if (puntos[i][1] > carga) carga = puntos[i][1];
      var nominal = rep > VOLTAJE_SISTEMA_24V ? 24 : 12, k = 12 / nominal;
      arranques.push({
        t: puntos[desde][0], nominal: nominal, reposo: rep * k, minimo: vmin * k, caida: (rep - vmin) * k,
        carga: carga * k, duracionS: (puntos[hasta - 1][0] - puntos[desde][0]) / 1000
      });
    }
    for (var i = 1; i < puntos.length; i++) {
      if ((puntos[i][0] - puntos[i - 1][0]) / 1000 > GAP_ARRANQUE_S) { cerrar(inicio, i); inicio = i; }
    }
    if (puntos.length) cerrar(inicio, puntos.length);
    return arranques;
  }

  // Agrega a cada arranque cargaGo: máximo del voltaje del GO (escala 12 V) en los 5 min siguientes; null sin lecturas.
  // puntosGo: [[ms, voltios], ...] del mismo vehículo, ordenados.
  function agregarCargaGo(arranques, puntosGo) {
    var j = 0;
    arranques.forEach(function (a) {
      while (j < puntosGo.length && puntosGo[j][0] <= a.t) j++;
      var max = null;
      for (var i = j; i < puntosGo.length && puntosGo[i][0] <= a.t + RECUPERA_VENTANA_MS; i++) if (max === null || puntosGo[i][1] > max) max = puntosGo[i][1];
      a.cargaGo = max === null ? null : max * 12 / a.nominal;
    });
    return arranques;
  }

  // Resumen de los arranques con inicio en (desdeMs, hastaMs]
  function resumirVentana(arranques, desdeMs, hastaMs) {
    var w = arranques.filter(function (a) { return a.t > desdeMs && a.t <= hastaMs; });
    if (!w.length) return { n: 0 };
    var conGo = w.filter(function (a) { return a.cargaGo !== null && a.cargaGo !== undefined; });
    var rec = conGo.map(function (a) { return a.cargaGo - a.reposo; });
    return {
      n: w.length,
      nominal: moda(w.map(function (a) { return a.nominal; })),
      minimo: mediana(w.map(function (a) { return a.minimo; })),
      caida: mediana(w.map(function (a) { return a.caida; })),
      reposo: mediana(w.map(function (a) { return a.reposo; })),
      rec: mediana(rec),
      nRec: conGo.length,
      fracNoRec: conGo.length ? conGo.filter(function (a) { return a.cargaGo < RECUPERA_CARGA_MIN_12V; }).length / conGo.length : null
    };
  }

  // [[ms, esr], ...] ordenados -> [{dia, valor}] con el ÚLTIMO valor de cada día de Bogotá
  function esrDiario(puntos) {
    var porDia = {}, orden = [];
    puntos.forEach(function (p) {
      var d = diaBogota(p[0]);
      if (!(d in porDia)) orden.push(d);
      porDia[d] = p[1];
    });
    return orden.sort().map(function (d) { return { dia: d, valor: porDia[d] }; });
  }

  // Serie diaria para el gráfico: mediana del mínimo (voltios reales) por día
  function minimoDiario(arranques) {
    var porDia = {};
    arranques.forEach(function (a) { (porDia[diaBogota(a.t)] = porDia[diaBogota(a.t)] || []).push(a.minimo * a.nominal / 12); });
    return Object.keys(porDia).sort().map(function (d) { return { dia: d, valor: mediana(porDia[d]), n: porDia[d].length }; });
  }

  // --- Evaluación de un vehículo ---------------------------------------------------
  // entrada: { esrPuntos: [[ms, esr]], arranques: [...], ahoraMs }
  // salida: nivel (0-3), estado, fuente, motivos[] y todos los indicadores que muestra la tabla.
  function evaluarVehiculo(entrada) {
    var ahora = entrada.ahoraMs;
    var diario = esrDiario(entrada.esrPuntos || []);
    var ultimoEsrMs = (entrada.esrPuntos && entrada.esrPuntos.length) ? entrada.esrPuntos[entrada.esrPuntos.length - 1][0] : null;
    var esrEdadH = ultimoEsrMs === null ? null : (ahora - ultimoEsrMs) / MS_HORA;
    var esrVigente = esrEdadH !== null && esrEdadH <= HORAS_ESR_VIGENTE;

    var s7 = resumirVentana(entrada.arranques, ahora - 7 * MS_DIA, ahora);
    var sPrev = resumirVentana(entrada.arranques, ahora - 14 * MS_DIA, ahora - 7 * MS_DIA);
    var ultimoArranqueMs = entrada.arranques.length ? entrada.arranques[entrada.arranques.length - 1].t : null;
    var nominal = s7.n ? s7.nominal : (entrada.arranques.length ? entrada.arranques[entrada.arranques.length - 1].nominal : null);
    var k = nominal ? nominal / 12 : 1;                       // escala 12 V -> voltios reales
    var suficientes = s7.n >= MIN_ARRANQUES_VENTANA;

    var out = {
      nivel: 0, motivos: [], nominal: nominal,
      fuente: esrVigente ? 'ESR Geotab' : 'Señales de arranque',
      esr: diario.length ? diario[diario.length - 1].valor : null, esrBanda: null, esrBase: null, esrEdadH: esrEdadH, esrVigente: esrVigente,
      arranques7d: s7.n, minimoV: s7.n ? s7.minimo * k : null, caidaV: s7.n ? s7.caida * k : null, reposoV: s7.n ? s7.reposo * k : null,
      recuperacionV: (s7.n && s7.rec !== null) ? s7.rec * k : null, noRecuperaPct: s7.n ? s7.fracNoRec : null, arranquesRec7d: s7.n ? s7.nRec : 0,
      cambioMinimoV: (suficientes && sPrev.n >= MIN_ARRANQUES_VENTANA) ? (s7.minimo - sPrev.minimo) * k : null,
      ultimoArranqueMs: ultimoArranqueMs, ultimoDatoMs: Math.max(ultimoEsrMs || 0, ultimoArranqueMs || 0) || null,
      resumen7d: s7, resumenPrev: sPrev
    };
    function subir(nivel, motivo) { if (nivel > out.nivel) out.nivel = nivel;
      if (motivo) out.motivos.push(motivo); }
    function v1(x) { return (Math.round(x * 10) / 10).toFixed(1).replace('.', ','); }

    // 1) ESR de Geotab (referencia)
    if (diario.length) {
      out.esrBanda = bandaEsr(out.esr);
      out.esrBase = diario.length > 1 ? mediana(diario.slice(0, -1).map(function (d) { return d.valor; })) : out.esr;
    }
    if (esrVigente) {
      if (out.esr < ESR_ALERTA) subir(3, 'ESR ' + Math.round(out.esr) + ' (' + out.esrBanda + '): batería en mal estado');
      else if (out.esr < ESR_REVISAR) subir(2, 'ESR ' + Math.round(out.esr) + ': bajo ' + ESR_REVISAR + ', revisar');
      if (out.esrBase - out.esr >= ESR_CAIDA_PUNTOS) subir(2, 'El ESR cayó ' + Math.round(out.esrBase - out.esr) + ' pts bajo su mediana del periodo (' + Math.round(out.esrBase) + ')');
    } else if (esrEdadH !== null) {
      out.motivos.push('ESR de Geotab desactualizado (hace ' + Math.floor(esrEdadH / 24) + ' d): se usan las señales de arranque');
    }

    // 2) Señales de arranque
    if (!suficientes) {
      if (!esrVigente) { out.sinDatos = true; out.motivos.push(s7.n ? 'Solo ' + s7.n + ' arranque(s) en 7 días: insuficiente para evaluar' : 'Sin arranques registrados en 7 días'); }
    } else {
      if (!esrVigente && nominal === 12) {
        if (s7.minimo < MINIMO_REVISAR_12V) subir(2, 'Voltaje mínimo al arrancar muy bajo (' + v1(out.minimoV) + ' V): estimación sin ESR');
        else if (s7.minimo < MINIMO_VIGILAR_12V) subir(1, 'Voltaje mínimo al arrancar bajo (' + v1(out.minimoV) + ' V): estimación sin ESR');
      }
      if (out.cambioMinimoV !== null) {
        var caidaSemana = -(s7.minimo - sPrev.minimo);
        if (caidaSemana >= TENDENCIA_REVISAR_V) subir(2, 'El voltaje mínimo cayó ' + v1(caidaSemana * k) + ' V vs la semana anterior');
        else if (caidaSemana >= TENDENCIA_VIGILAR_V) subir(1, 'El voltaje mínimo cayó ' + v1(caidaSemana * k) + ' V vs la semana anterior');
      }
      if (s7.nRec >= RECUPERA_MIN_ARRANQUES && s7.fracNoRec >= RECUPERA_FRACCION) {
        subir(2, 'No llega a ' + v1(RECUPERA_CARGA_MIN_12V * k) + ' V en los 5 min tras arrancar en ' + Math.round(s7.fracNoRec * 100) + ' % de los arranques: revisar alternador o cableado');
      }
    }

    // Un "Normal" con datos viejos afirmaría un estado que nadie midió hoy (caso 1226-FXW563:
    // la tarjeta decía "activa" por un único registro de hace 11 días). Si el último dato es
    // más viejo que HORAS_ESR_VIGENTE y no hay nada que señalar, se dice "Sin datos".
    var edadDatoH = out.ultimoDatoMs === null ? null : (ahora - out.ultimoDatoMs) / MS_HORA;
    if (out.nivel === 0 && !out.sinDatos && edadDatoH !== null && edadDatoH > HORAS_ESR_VIGENTE) {
      out.sinDatos = true;
      out.motivos.push('Sin datos nuevos desde hace ' + Math.floor(edadDatoH / 24) + ' d (¿vehículo sin comunicar o parado?)');
    }
    out.sinReferencia = !esrVigente && nominal === 24;       // 24 V: sin umbral absoluto
    out.estado = out.sinDatos ? 'Sin datos' : NIVEL_TEXTO[out.nivel];
    return out;
  }

  // ============================================================================
  // CAPA DE DATOS: API de Geotab, alcance de vehículos (grupo *Promoambiental),
  // ciudad/marca, y carga de ESR y voltaje de arranque.
  //
  // Volumen medido el 2026-11-09 (85 vehículos): ESR ~1.600 filas en 30 días;
  // voltaje de arranque ~4.900 filas/día (70.000 en 14 días). Tramos de 2 días
  // quedan en ~10.000 filas, muy bajo el tope de página de 50.000; si algún
  // tramo lo alcanzara igual, se parte a la mitad en vez de truncar en silencio.
  // ============================================================================

  var api = null;
  var state = null;

  var ID_DIAG_ESR = 'DiagnosticElectricalSystemRatingId';        // "Clasificación del sistema eléctrico"
  var ID_DIAG_ARRANQUE = 'DiagnosticCrankingVoltageId';          // "Voltaje de arranque"
  var ID_DIAG_VOLTAJE_GO = 'DiagnosticGoDeviceVoltageId';        // voltaje del GO: recuperación 5 min tras arrancar (v1.2)
  var DIAS_VOLTAJE_GO = 7;                                       // solo la ventana actual (~3.400 filas/día en la flota)
  var NOMBRE_GRUPO_RAIZ = '*Promoambiental';   // la base de Geotab se comparte con otras cuentas: se acota por este grupo
  var DIAS_ESR = 30;
  var DIAS_ARRANQUES = 14;                     // 7 días actuales + 7 previos para la tendencia
  var TRAMO_DIAS_ARRANQUES = 2;
  var LIMITE_PAGINA_STATUSDATA = 50000;
  var TIMEOUT_LLAMADA_MS = 90000;

  var NOMBRE_CIUDAD = {
    'PROMO AMBIENTAL DISTRITO BOGOTA': 'Bogotá (Distrito)', 'PACARIBE': 'Cartagena (Pacaribe)', 'PROMO CALI': 'Cali',
    'PROMO VALLE': 'Valle', 'SER AMBIENTAL': 'Ser Ambiental', 'ESTACIÓN DE TRANSFERENCIA ZIPA': 'Zipaquirá (Estación de transferencia)'
  };
  var MARCAS = ['international', 'kenworth', 'foton', 'chevrolet', 'mercedes', 'volks', 'freightliner', 'hino'];
  var GRUPOS_RAIZ_NO_CIUDAD = ['tipologia'];

  // --- Envoltorios sobre la API de Geotab (callback -> Promise, con tope de espera) ---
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
        var ciudad = null, marca = null;
        (dev.groups || []).forEach(function (g) {
          var gid = idDe(g);
          for (var d = 0; gid && d < 30; d++) {
            var nombre = ((porId[gid] && porId[gid].name) || '').trim(), minus = nombre.toLowerCase();
            if (!ciudad && raizHijos[gid] && GRUPOS_RAIZ_NO_CIUDAD.indexOf(minus) === -1) ciudad = nombre;
            if (!marca && MARCAS.some(function (m) { return minus.indexOf(m) === 0; })) marca = tituloCase(nombre);
            gid = padre[gid];
          }
        });
        vehiculos.push({ id: dev.id, nombre: dev.name || dev.id, ciudad: NOMBRE_CIUDAD[ciudad] || ciudad || 'Sin ciudad', marca: marca || 'Sin marca' });
      });
      vehiculos.sort(function (a, b) { return a.nombre < b.nombre ? -1 : a.nombre > b.nombre ? 1 : 0; });
      return vehiculos;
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
  function traerDiagnostico(idDiag, desdeMs, hastaMs, tramoDias, ids, alAvanzar) {
    var tramos = [], cursor = desdeMs;
    while (cursor < hastaMs) {
      var fin = Math.min(cursor + tramoDias * MS_DIA, hastaMs);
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

  // Carga todo lo necesario y devuelve la evaluación de cada vehículo del alcance.
  function cargarEvaluaciones(alProgreso) {
    var ahoraMs = Date.now();
    return obtenerAlcance().then(function (vehiculos) {
      var ids = vehiculos.reduce(function (m, v) { m[v.id] = true; return m; }, {});
      var avance = { esr: [0, 1], arr: [0, 1], go: [0, 1] };
      function reportar() { if (alProgreso) alProgreso(avance.esr[0] + avance.arr[0] + avance.go[0], avance.esr[1] + avance.arr[1] + avance.go[1]); }
      return Promise.all([
        traerDiagnostico(ID_DIAG_ESR, ahoraMs - DIAS_ESR * MS_DIA, ahoraMs, DIAS_ESR, ids, function (h, t) { avance.esr = [h, t]; reportar(); })
          .catch(function (err) { err.message = 'ESR de Geotab: ' + describirError(err); throw err; }),
        traerDiagnostico(ID_DIAG_ARRANQUE, ahoraMs - DIAS_ARRANQUES * MS_DIA, ahoraMs, TRAMO_DIAS_ARRANQUES, ids, function (h, t) { avance.arr = [h, t]; reportar(); })
          .catch(function (err) { err.message = 'Voltaje de arranque: ' + describirError(err); throw err; }),
        traerDiagnostico(ID_DIAG_VOLTAJE_GO, ahoraMs - DIAS_VOLTAJE_GO * MS_DIA - RECUPERA_VENTANA_MS, ahoraMs, TRAMO_DIAS_ARRANQUES, ids, function (h, t) { avance.go = [h, t]; reportar(); })
          .catch(function (err) { err.message = 'Voltaje del GO: ' + describirError(err); throw err; })
      ]).then(function (res) {
        var esrPorVeh = res[0], arrPorVeh = res[1], goPorVeh = res[2];
        var filas = vehiculos.map(function (v) {
          var arranques = agregarCargaGo(segmentarArranques(arrPorVeh[v.id] || []), goPorVeh[v.id] || []);
          var ev = evaluarVehiculo({ esrPuntos: esrPorVeh[v.id] || [], arranques: arranques, ahoraMs: ahoraMs });
          ev.vehiculo = v;
          ev.serieEsr = esrDiario(esrPorVeh[v.id] || []);
          ev.serieMinimo = minimoDiario(arranques);
          return ev;
        });
        return { filas: filas, ahoraMs: ahoraMs };
      });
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
  function movilHablado(nombre) {
    var m = String(nombre).split(/[-\s]/)[0];
    return 'Móvil ' + (/^\d{4}$/.test(m) ? parHablado(m.slice(0, 2)) + ' ' + parHablado(m.slice(2)) : m);   // otros largos: tal cual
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

};
