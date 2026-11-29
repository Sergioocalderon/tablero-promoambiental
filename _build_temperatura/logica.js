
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
