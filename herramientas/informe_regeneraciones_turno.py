"""Informe de turno de regeneraciones DPF de Bogotá (PDF de una página), con las inhibiciones desde el interruptor.

Pedido del usuario (2026-12-11): un informe en la mañana y otro en la tarde para Mantenimiento y Operaciones;
llega como PDF por el bot de Telegram y el usuario lo reenvía. Diseño desde el 2026-12-23 = el PDF de ejemplo que mandó
el usuario («Regeneraciones del filtro de partículas (DPF)»: recuadro con el resultado, tres tarjetas, tabla por unidad,
observaciones del turno y criterio de efectividad).

  - 04:30 cubre el turno de noche (16:30 de ayer a 04:30); 16:30 cubre el turno de día (04:30 a 16:30). Hora Bogotá.
  - Mismos criterios del add-in Seguimiento de Regeneraciones DPF: se carga su js en un navegador sin pantalla y se llama a
    su entrada `informeTurno` (como imagen_expediente.py), así el informe no puede contradecir al tablero.
      Efectiva     = el hollín bajó al menos `caidaMin` puntos y la entrada del DPF llegó a `tEfectiva` °C.
      Sin regenerar al cierre = lámpara DPF encendida y el conductor sin regenerar (estados Avisar / Escalar), o hollín
                     sobre el umbral de la marca sin ninguna regeneración en el turno.
  - Inhibición = el motor registró la regeneración inhibida desde el interruptor (falla SPN 3703, 2777 en Cummins);
    desde el 2026-12-24 ya no se usa el botón 2991, que no coincidió con ninguna inhibición real.

    python informe_regeneraciones_turno.py                  # último turno cerrado, PDF en reportes/ y Descargas
    python informe_regeneraciones_turno.py --telegram       # además lo manda por el bot
    python informe_regeneraciones_turno.py --auto --telegram
        # lo que corre alertas-telegram.yml en cada ciclo: solo actúa una vez por turno, en las 4 h siguientes al cierre;
        # si no, sale enseguida sin conectarse a Geotab. Solo se marca enviado si el envío salió.

Solo LEE datos de Geotab. Solo datos y observaciones, sin recomendaciones (va a gerencia y se reenvía).
"""
import argparse
import html
import json
import math
import os
import pathlib
import shutil
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

CARPETA = pathlib.Path(__file__).resolve().parent
CARPETA_REPO = CARPETA.parent
sys.path.insert(0, str(CARPETA))
sys.path.insert(0, str(CARPETA_REPO))

import geotab_comun as gc  # noqa: E402
import imagen_expediente as ie  # noqa: E402
import reporte_regeneracion_ciudades as rrc  # noqa: E402

TZ = ZoneInfo('America/Bogota')
CIUDAD = 'Bogotá (Distrito)'
CORTE_NOCHE = (4, 30)                 # (hora, minuto) en que cierra el turno de noche y sale su PDF
CORTE_DIA = (16, 30)                  # (hora, minuto) en que cierra el turno de día y sale su PDF (2026-12-23: 16:30)
HORAS_TARDE_MAX = 4                   # pasado esto sin enviar (bot caído), ese turno ya no se manda
ID_TEMP_DPF = 'a4EQ0_7ZN40eiRAgigUMXtw'   # temperatura de entrada del DPF (la misma del historial del add-in)
# Inhibición desde el interruptor = la falla del MOTOR «regeneración activa del DPF inhibida debido al interruptor»
# (SPN 3703, código 2777 en INSITE de Cummins). Desde 2026-12-24 reemplaza al botón 2991 (GoDiagnostic): en 120 días el
# motor la registró 5 veces (1148 ×2, 1149 ×3) y en ninguna el 2991 marcó 1; los pulsos del 2991 tampoco traen la falla.
# Dura ~24 s en Active y pasa a None. Solo se ha visto en Cummins X12; en otras marcas no se sabe si la reportan.
ID_FALLA_INHIBICION = 'a4lxDUGB1mkGySs3Ho0f6dg'
UNIR_INHIBICION_MIN = 15              # activaciones a menos de esto se cuentan como un mismo episodio (igual que las regeneraciones)
NO_EFECTIVA = {'ABORTADA', 'SIN_CALENTAR', 'INCOMPLETA', 'BAJO_POCO', 'BAJO_T_BAJA'}
SIN_REGENERAR = {'AVISAR', 'ESCALADO', 'NO_ARRANCO'}   # NO_ARRANCO (add-in 1.57): oprimió la manual y el testigo quedó en 2
RUTA_ESTADO = CARPETA_REPO / 'reportes' / 'estado_informe_regen_turno.json'
VEHICULOS_POR_LLAMADA = 8


def ultimo_turno(ahora_bog):
    """(desde, hasta, nombre) del último turno cerrado, en hora Bogotá."""
    hoy = ahora_bog.replace(hour=0, minute=0, second=0, microsecond=0)
    corte_noche = hoy.replace(hour=CORTE_NOCHE[0], minute=CORTE_NOCHE[1])
    corte_dia = hoy.replace(hour=CORTE_DIA[0], minute=CORTE_DIA[1])
    if ahora_bog >= corte_dia:
        return corte_noche, corte_dia, 'día'
    if ahora_bog >= corte_noche:
        return corte_dia - timedelta(days=1), corte_noche, 'noche'
    return corte_noche - timedelta(days=1), corte_dia - timedelta(days=1), 'día'


def _probar_turnos():
    def t(h, m=0):
        return datetime(2026, 12, 11, h, m, tzinfo=TZ)
    ayer = timedelta(days=1)
    assert ultimo_turno(t(4, 29)) == (t(4, 30) - ayer, t(16, 30) - ayer, 'día')
    assert ultimo_turno(t(4, 30)) == (t(16, 30) - ayer, t(4, 30), 'noche')
    assert ultimo_turno(t(16, 29)) == (t(16, 30) - ayer, t(4, 30), 'noche')
    assert ultimo_turno(t(16, 30)) == (t(4, 30), t(16, 30), 'día')
    assert fechas_turno(t(16, 30) - ayer, t(4, 30)) == '10 y 11 de diciembre de 2026'
    assert fechas_turno(t(4, 30), t(16, 30)) == '11 de diciembre de 2026'
    assert fechas_turno(datetime(2026, 12, 31, 16, 30), datetime(2027, 1, 1, 4, 30)) == '31 de diciembre de 2026 y 1 de enero de 2027'


def vehiculos_bogota(api, ahora):
    devs = api.get('Device', search={'fromDate': ahora})           # solo los activos
    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    raiz = next((g for g in gpi.values() if (g.get('name') or '').strip().startswith('*')), None)
    raiz_hijos = {gc.obtener_id(h) for h in (raiz or {}).get('children') or []}
    salida = []
    for d in devs:
        ciudad, marca = rrc.ciudad_y_marca(d, gpi, padre, raiz_hijos)
        if ciudad == CIUDAD:
            salida.append({'id': d['id'], 'nombre': d['name'], 'ciudad': ciudad, 'marca': marca})
    return sorted(salida, key=lambda v: v['nombre'])


def senales(api, vehiculos, ahora, desde_turno):
    """Mismas ventanas que el add-in (imagen_expediente.DIAGNOSTICOS) más la temperatura del DPF del turno."""
    diags = dict(ie.DIAGNOSTICOS)
    diags['temp'] = (ID_TEMP_DPF, (ahora - desde_turno).total_seconds() / 3600 + 1)
    fallas = gc._multi_call_con_reintentos(api, [('Get', {'typeName': 'FaultData', 'search': {
        'diagnosticSearch': {'id': ID_FALLA_INHIBICION}, 'fromDate': ie._fm(desde_turno.astimezone(timezone.utc)),
        'toDate': ie._fm(ahora)}})],
        'inhibición')[0] or []
    for v in vehiculos:
        v.setdefault('filas', {})['inhib'] = sorted(
            ({'dateTime': f['dateTime'].isoformat() if hasattr(f['dateTime'], 'isoformat') else str(f['dateTime']), 'data': 1}
             for f in fallas if gc.obtener_id(f.get('device')) == v['id'] and f.get('faultState') == 'Active'),
            key=lambda x: x['dateTime'])
    for i in range(0, len(vehiculos), VEHICULOS_POR_LLAMADA):
        lote = vehiculos[i:i + VEHICULOS_POR_LLAMADA]
        llamadas, claves = [], []
        for v in lote:
            for k, (diag, horas) in diags.items():
                llamadas.append(('Get', {'typeName': 'StatusData', 'search': {
                    'deviceSearch': {'id': v['id']}, 'diagnosticSearch': {'id': diag},
                    'fromDate': ie._fm(ahora - timedelta(hours=horas)), 'toDate': ie._fm(ahora)}}))
                claves.append((v, k))
        for (v, k), filas in zip(claves, gc._multi_call_con_reintentos(api, llamadas, 'senales DPF')):
            v.setdefault('filas', {})[k] = [{'dateTime': x['dateTime'].isoformat() if hasattr(x['dateTime'], 'isoformat') else str(x['dateTime']),
                                             'data': x['data']} for x in (filas or [])]


def evaluar_y_pdf(entrada, html_de, ruta_pdf):
    """Corre informeTurno del add-in y, en el mismo navegador, imprime el PDF con el html que arma html_de(resultado)."""
    from playwright.sync_api import sync_playwright
    pagina_js = ('<!doctype html><html><head><meta charset="utf-8"></head><body><script>var geotab = { addin: {} };</script>'
                 '<script>' + ie.JS_ADDIN.read_text(encoding='utf-8') + '</script></body></html>')
    with sync_playwright() as p:
        navegador = ie._lanzar(p)
        try:
            pagina = navegador.new_page()
            pagina.set_content(pagina_js)
            res = pagina.evaluate('e => geotab.addin.seguimientoRegeneracion().informeTurno(e)', entrada)
            pagina.set_content(html_de(res))
            # El nombre de quien firma sale de una variable de entorno: el repo es público.
            firma = html.escape(os.environ.get('INFORME_ELABORADO_POR', ''))
            pie = ('<div style="width:100%;font-size:8px;color:#64748B;font-family:Arial;padding:0 15mm;display:flex;justify-content:space-between">'
                   f'<span>{"Elaborado por: " + firma if firma else ""}</span>'
                   '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>')
            pagina.pdf(path=str(ruta_pdf), format='A4', print_background=True, display_header_footer=True,
                       header_template='<span></span>', footer_template=pie,
                       margin={'top': '14mm', 'bottom': '14mm', 'left': '15mm', 'right': '15mm'})
        finally:
            navegador.close()
    return res


def clasificar(vehiculos, res):
    por_id = {r['id']: r for r in res['vehiculos']}
    abortadas, no_realizadas, sin_dato, conteo = [], [], [], {'total': 0, 'EFECTIVA': 0, 'NO_EFECTIVA': 0, 'otras': 0}
    for v in vehiculos:
        r = v['r'] = por_id[v['id']]
        f = v['filas']
        if not f.get('hollin') and not f.get('lampara') and not f.get('regen'):
            sin_dato.append(v['nombre'])
            continue
        for s in r['sesiones']:
            conteo['total'] += 1
            if s['resultado'] in NO_EFECTIVA:
                conteo['NO_EFECTIVA'] += 1
                abortadas.append((v, s))
            elif s['resultado'] == 'EFECTIVA':
                conteo['EFECTIVA'] += 1
            else:
                conteo['otras'] += 1
        lamp = r['lampara']
        if lamp and lamp['codigo'] in SIN_REGENERAR:
            no_realizadas.append((v, r, 'Lámpara DPF encendida, sin regenerar (' + lamp['etiqueta'].lower() + ')'))
        elif r['proximo'] and not r['sesiones']:
            no_realizadas.append((v, r, 'Hollín sobre el umbral de la marca, sin regenerar en el turno'))
    return abortadas, no_realizadas, sin_dato, conteo


def _serie(filas):
    return sorted((datetime.fromisoformat(x['dateTime']), x['data']) for x in filas or [])


def _valor_en(serie, t):
    previos = [v for ts, v in serie if ts <= t]
    return previos[-1] if previos else None


MISMO_INSTANTE = timedelta(seconds=2)   # el testigo y el hollín llegan en el mismo milisegundo que la falla (±2 ms)
TESTIGO_VIGENTE = timedelta(minutes=90)  # igual que el add-in: sin lecturas del testigo en 90 min = sin dato


def estado_testigo(regen, t):
    """Estado del testigo al inhibir: 'freno' / 'pedida' / 'sin_regeneracion' / None (sin dato).
    Revisión de Codex 24-12: el testigo pasa a 2 en el mismo instante que la falla (1149 17-10: 2 ms antes; 1148 02-11:
    1 ms después), así que «frenó» = la última lectura ANTES de ese instante era 1. Nada posterior a la falla cuenta."""
    vigentes = [(ts, v) for ts, v in regen if t - TESTIGO_VIGENTE <= ts <= t + MISMO_INSTANTE]
    if not vigentes:
        return None
    antes = [v for ts, v in vigentes if ts < t - MISMO_INSTANTE]
    if antes and antes[-1] == 1:
        return 'freno'
    return 'pedida' if vigentes[-1][1] == 2 else 'sin_regeneracion'


def inhibiciones(filas, desde, hasta):
    """Episodios del turno en que el motor registró la regeneración inhibida desde el interruptor (SPN 3703 en Active).
    Registros a menos de UNIR_INHIBICION_MIN se unen en un episodio (1149 17-10: tres en 15 min)."""
    inh = [t for t, _ in _serie(filas.get('inhib')) if desde <= t < hasta]
    regen, hol, lamp = (_serie(filas.get(k)) for k in ('regen', 'hollin', 'lampara'))
    episodios = []
    for t in inh:
        ult = episodios[-1] if episodios else None
        estado = estado_testigo(regen, t)
        if ult and t - ult['hasta'] < timedelta(minutes=UNIR_INHIBICION_MIN):
            ult['veces'] += 1
            ult['hasta'] = t
            ult['freno'] = ult['freno'] or estado == 'freno'
        else:
            episodios.append({'desde': t, 'hasta': t, 'veces': 1, 'freno': estado == 'freno', 'pedida': estado == 'pedida',
                              'sin_dato': estado is None})
    for ep in episodios:
        ep['hollinInicio'] = _valor_en(hol, ep['desde'] + MISMO_INSTANTE)   # 1148 02-11: 34 % a +1 ms, no el 51 % de las 05:49
        despues = [v for ts, v in hol if ep['desde'] <= ts <= hasta]
        ep['hollinMax'] = max([x for x in [ep['hollinInicio']] + despues if x is not None], default=None)
        ep['lampara'] = _valor_en(lamp, ep['desde'])   # 1 / 0 / None (sin lectura: se muestra «—», no «Apagada»)
    return episodios


def _probar_inhibiciones():
    def f(dia, h, m=0, s=0, ms=0, mes=11):
        return datetime(2026, mes, dia, h, m, s, ms * 1000, tzinfo=TZ)

    def filas(**k):
        return {n: [{'dateTime': t.isoformat(), 'data': v} for t, v in serie] for n, serie in k.items()}
    # 1148 02-11 (datos reales al milisegundo): testigo 1 a las 05:49:29, falla 06:00:38.530, testigo 2 y hollín 34 a +1 ms
    t = f(2, 6, 0, 38, 530)
    eps = inhibiciones(filas(inhib=[(t, 1)], regen=[(f(2, 5, 49, 29, 797), 1), (f(2, 6, 0, 38, 531), 2), (f(2, 6, 4, 15), 0)],
                             hollin=[(f(2, 5, 49, 29, 797), 51), (f(2, 6, 0, 38, 531), 34), (f(2, 7), 120)], lampara=[(f(2, 5), 1)]),
                       f(2, 4, 30), f(2, 16, 30))
    assert len(eps) == 1 and eps[0]['freno'] and not eps[0]['pedida'] and eps[0]['hollinInicio'] == 34, eps
    assert eps[0]['hollinMax'] == 120 and eps[0]['lampara'] == 1
    # 1148 14-12: testigo en 2 desde antes -> pedida, no frenó
    eps = inhibiciones(filas(inhib=[(f(14, 11, 53, 11, 168, 12), 1)], regen=[(f(14, 11, 27, 26, 0, 12), 2), (f(14, 11, 51, 18, 0, 12), 2)]),
                       f(14, 4, 30, mes=12), f(14, 16, 30, mes=12))
    assert len(eps) == 1 and not eps[0]['freno'] and eps[0]['pedida'] and eps[0]['lampara'] is None, eps
    # 1149 17-10: testigo 2 llega 2 ms ANTES de la falla; tres registros en 15 min = un episodio de 3; uno fuera del turno no cuenta
    eps = inhibiciones(filas(inhib=[(f(17, 3, 20, 32, 682, 10), 1), (f(17, 3, 29, 46, 0, 10), 1), (f(17, 3, 35, 57, 0, 10), 1), (f(17, 5, mes=10), 1)],
                             regen=[(f(17, 2, 55, 4, 770, 10), 1), (f(17, 3, 20, 32, 680, 10), 2)]), f(16, 16, 30, mes=10), f(17, 4, 30, mes=10))
    assert len(eps) == 1 and eps[0]['veces'] == 3 and eps[0]['freno'], eps
    # casos límite de la revisión de Codex
    r = lambda *x: [(f(3, *a), v) for a, v in x]   # noqa: E731
    t = f(3, 10, 20)
    assert estado_testigo(r(((10, 0), 1), ((10, 10), 0)), t) == 'sin_regeneracion'   # terminó normal antes de inhibir
    assert estado_testigo(r(((10, 20, 30), 1)), t) is None                            # un 1 posterior no cuenta
    assert estado_testigo(r(((9, 52), 1), ((9, 54), 2)), t) == 'pedida'               # 1 hace 28 min y 2 hace 26 min
    assert estado_testigo(r(((10, 15), 1), ((10, 20, 1), 0)), t) == 'freno'           # un 0 posterior no borra el 1 previo
    assert estado_testigo([], t) is None and estado_testigo(r(((8, 0), 1)), t) is None   # sin lecturas en 90 min = sin dato


# ---------------------------------------------------------------------------------------------------------------------
# Textos del informe
# ---------------------------------------------------------------------------------------------------------------------
MESES = ('enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre')
NUMEROS = {1: 'una', 2: 'dos', 3: 'tres', 4: 'cuatro', 5: 'cinco', 6: 'seis', 7: 'siete', 8: 'ocho', 9: 'nueve', 10: 'diez'}
ORDINALES = {1: 'primera', 2: 'segunda', 3: 'tercera', 4: 'cuarta', 5: 'quinta', 6: 'sexta', 7: 'séptima', 8: 'octava',
             9: 'novena', 10: 'décima'}


def numero(n):
    return NUMEROS.get(n, str(n))


def ordinal(n):
    return ORDINALES.get(n, f'{n}.ª')


def f_ms(ms, formato='%d/%m %H:%M'):
    return datetime.fromtimestamp(ms / 1000, TZ).strftime(formato)


def f_pct(v):
    return '—' if v is None else f'{round(v)} %'


def f_temp(v):
    # Hacia abajo, no redondeo: 449,75 °C se veía «450 °C» al lado de «sin llegar a 450 °C» (revisión de Codex 24-12).
    return '—' if v is None else f'{math.floor(v)} °C'


def f_dur(minutos):
    m = math.floor(minutos)   # 1,9 min se veía «2 min» al lado de «Abortada (< 2 min)»
    if m < 1:
        return '< 1 min'
    return f'{m} min' if m < 60 else f'{m // 60} h {m % 60:02d} min'


def unidad(v):
    """Número interno del móvil (1156-NWX542 -> 1156), como lo nombra la operación."""
    return v['nombre'].split('-')[0].strip()


def fechas_turno(desde, hasta):
    """Fechas del turno en palabras: «22 y 23 de diciembre de 2026», o una sola si el turno cae en un día."""
    d, h = desde.date(), hasta.date()
    if d == h:
        return f'{d.day} de {MESES[d.month - 1]} de {d.year}'
    if (d.month, d.year) == (h.month, h.year):
        return f'{d.day} y {h.day} de {MESES[h.month - 1]} de {h.year}'
    if d.year == h.year:
        return f'{d.day} de {MESES[d.month - 1]} y {h.day} de {MESES[h.month - 1]} de {h.year}'
    return f'{d.day} de {MESES[d.month - 1]} de {d.year} y {h.day} de {MESES[h.month - 1]} de {h.year}'


def resultado_corto(s, c):
    """Columna «Resultado». Sale del resultado del add-in y del hollín de la fila, para que nunca contradiga los números."""
    r = s['resultado']
    if r == 'EFECTIVA':
        return 'Efectiva'
    if r == 'EN_CURSO':
        return 'En curso'
    if r == 'ABORTADA':
        return f'Abortada (< {c["abortadaMin"]} min)'
    if r == 'BAJO_SIN_T':
        return 'Redujo, sin dato de temperatura'
    if s['hollinAntes'] is None or s['hollinMin'] is None:
        return 'Sin confirmar'
    caida = s['hollinAntes'] - s['hollinMin']
    if caida >= c['caidaMin']:
        return f'Redujo sin llegar a {c["tEfectiva"]} °C'
    if caida > 0:
        return f'Redujo menos de {c["caidaMin"]} pts'
    return 'Sin reducción'


def regeneraciones(vehiculos):
    """[(v, orden, cuántas tiene la unidad, sesión)] de las unidades con datos, por unidad y hora."""
    salida = []
    for v in sorted((v for v in vehiculos if 'r' in v), key=unidad):
        ses = sorted(v['r']['sesiones'], key=lambda s: s['desde'])
        salida += [(v, k, len(ses), s) for k, s in enumerate(ses, 1)]
    return salida


def destacado(regs, inh):
    """El párrafo del recuadro: la unidad con más regeneraciones (si tuvo 3 o más) y las inhibiciones desde el interruptor."""
    frases = []
    por_v = {}
    for v, _, _, s in regs:
        por_v.setdefault(v['id'], (v, []))[1].append(s)
    if por_v:
        v, ses = max(por_v.values(), key=lambda x: len(x[1]))
        if len(ses) >= 3:
            f = f'La {unidad(v)} registró {numero(len(ses))} regeneraciones.'
            u = ses[-1]
            if u['resultado'] == 'EFECTIVA':
                f += (' En la última' + (', de inicio manual,' if u['manual'] else ',') +
                      f' el hollín bajó del {f_pct(u["hollinAntes"])} al {f_pct(u["hollinMin"])}.')
            frases.append(f)
    if not inh:
        frases.append('El motor no registró inhibiciones de la regeneración desde el interruptor durante el turno.')
    else:
        por_u = {}
        for v, ep in inh:
            por_u.setdefault(unidad(v), []).append(ep)
        n = len(inh)
        partes = ', '.join(u + ' (' + ', '.join(f'{ep["desde"].astimezone(TZ):%H:%M}' for ep in sorted(eps, key=lambda e: e['desde'])) + ')'
                           for u, eps in sorted(por_u.items()))
        f = (f'El motor registró {"una inhibición" if n == 1 else f"{numero(n)} inhibiciones"} de la regeneración desde el '
             f'interruptor: {partes}.')
        frenos = sum(1 for _, ep in inh if ep['freno'])
        if frenos:
            f += (' Frenó una regeneración que estaba en curso.' if n == 1 else
                  f' En {numero(frenos) if frenos > 1 else "un"} caso{"s" if frenos > 1 else ""} se frenó una regeneración en curso.')
        frases.append(f)
    return ' '.join(frases)


def texto_inhibicion(eps):
    """Una frase por unidad con lo que registró el motor sobre la inhibición desde el interruptor en el turno."""
    frenos = sum(1 for ep in eps if ep['freno'])
    txt = ('El motor registró la regeneración inhibida desde el interruptor' +
           ('' if len(eps) == 1 else f' {numero(len(eps))} veces') +
           ' (' + ', '.join(f'{ep["desde"].astimezone(TZ):%H:%M}' for ep in eps) + ')')
    if frenos:
        txt += (', con una regeneración en curso que se frenó' if frenos == 1 and len(eps) == 1 else
                f'; frenó {frenos} regeneraci{"ón" if frenos == 1 else "ones"} en curso')
    elif any(ep['pedida'] for ep in eps):
        txt += ', con la regeneración pedida (testigo en 2)'
    ini = eps[0]['hollinInicio']
    mx = max((ep['hollinMax'] for ep in eps if ep['hollinMax'] is not None), default=None)
    if ini is not None and mx is not None and mx > ini:
        txt += f' y el hollín subió del {round(ini)} % al {round(mx)} %'
    if any(ep['lampara'] == 1 for ep in eps):
        txt += ', con la lámpara DPF encendida'
    return txt + '.'


def observaciones(regs, no_realizadas, inh, c, desde, hasta):
    """[(título, texto, clase)] con lo que conviene mirar del turno; solo datos, sin recomendaciones."""
    obs = []
    # 1) Unidades con dos o más regeneraciones seguidas que no cumplieron, antes de una efectiva (o sin ninguna)
    por_v = {}
    for v, k, n, s in regs:
        por_v.setdefault(v['id'], (v, []))[1].append(s)
    for v, ses in sorted(por_v.values(), key=lambda x: unidad(x[0])):
        fallidas = 0
        for k, s in enumerate(ses, 1):
            if s['resultado'] in NO_EFECTIVA:
                fallidas += 1
                continue
            if s['resultado'] == 'EFECTIVA' and fallidas >= 2:
                # desde la primera fallida (no desde el inicio del turno): el pico no puede ser anterior a los intentos
                ini = datetime.fromtimestamp(ses[k - 1 - fallidas]['desde'] / 1000, TZ)
                hol = [x for ts, x in _serie(v['filas'].get('hollin')) if ini <= ts <= datetime.fromtimestamp(s['desde'] / 1000, TZ)]
                pico = max([x for x in hol + [s['hollinAntes']] if x is not None], default=None)
                todas_sin = all(resultado_corto(x, c) == 'Sin reducción' for x in ses[k - 1 - fallidas:k - 1])
                txt = f'Después de {numero(fallidas)} regeneraciones {"sin reducción" if todas_sin else "que no cumplieron los criterios"}'
                txt += f', el hollín alcanzó el {f_pct(pico)}.' if pico is not None else '.'
                txt += (f' La {ordinal(k)} regeneración duró {math.floor(s["minutos"])} minutos'
                        + (f' y alcanzó {f_temp(s["tempMax"])}.' if s['tempMax'] is not None else '.'))
                obs.append((unidad(v), txt, ''))
            fallidas = 0
        if fallidas >= 2 and fallidas == len(ses):
            txt = f'{numero(fallidas).capitalize()} regeneraciones en el turno y ninguna cumplió los criterios'
            txt += f'; al cierre el hollín estaba en {f_pct(v["r"]["hollin"])}.' if v['r']['hollin'] is not None else '.'
            obs.append((unidad(v), txt, ''))
    # 2) Regeneraciones que empezaron con tan poco hollín que no podían bajar el mínimo
    bajas = [(v, k, n, s) for v, k, n, s in regs if s['resultado'] != 'EFECTIVA' and s['hollinAntes'] is not None
             and s['hollinAntes'] < c['caidaMin']]
    if bajas:
        partes = [(f'la {ordinal(k)} regeneración de la {unidad(v)}' if n > 1 else f'la de la {unidad(v)}') +
                  f' empezó con {f_pct(s["hollinAntes"])} de hollín' for v, k, n, s in bajas]
        txt = (', '.join(partes[:-1]) + ' y ' + partes[-1] if len(partes) > 1 else partes[0])
        cierre = {1: 'No era posible', 2: 'En ambos casos no era posible'}.get(len(bajas), 'En todos los casos no era posible')
        unidades = sorted({unidad(v) for v, _, _, _ in bajas})
        obs.append((' y '.join([', '.join(unidades[:-1]), unidades[-1]]) if len(unidades) > 1 else unidades[0],
                    txt[0].upper() + txt[1:] + f'. {cierre} reducir {c["caidaMin"]} puntos porcentuales desde el valor inicial.', ''))
    # 3) Inhibiciones desde el interruptor (falla del motor SPN 3703)
    por_u = {}
    for v, ep in inh:
        por_u.setdefault(unidad(v), []).append(ep)
    for u, eps in sorted(por_u.items()):
        obs.append((u + ' · Inhibición.', texto_inhibicion(sorted(eps, key=lambda ep: ep['desde'])), 'alerta'))
    # 4) Sin regenerar al cierre
    desde_ms = desde.timestamp() * 1000
    for v, r, _ in no_realizadas:
        lamp = r['lampara']
        if lamp:
            titulo = 'Alerta anterior al turno' if lamp['desde'] < desde_ms else 'Lámpara DPF encendida sin regenerar'
            txt = (f'La lámpara DPF está encendida desde el {f_ms(lamp["desde"])} y lleva '
                   f'{str(round(lamp["horasMotor"], 1)).replace(".", ",")} h de motor sin regeneración.')
        else:
            titulo = 'Hollín sobre el umbral'
            txt = f'El hollín ({f_pct(r["hollin"])}) está sobre el umbral de su marca ({r["umbral"]:g} %) y no hubo regeneraciones en el turno.'
        en_turno = any(desde <= ts <= hasta for k in ('hollin', 'regen') for ts, _ in _serie(v['filas'].get(k)))
        if not en_turno:
            txt += ' Sin nuevas lecturas de hollín ni del testigo durante el turno, no se pudo confirmar su estado al cierre.'
        elif lamp:
            txt += f' Hollín al cierre: {f_pct(r["hollin"])}.'
        obs.append((f'{unidad(v)} · {titulo}.', txt, 'aviso'))
    return obs


def notas_tabla(regs):
    notas = []
    if any(n > 1 for _, _, n, _ in regs):
        notas.append('El número junto a la unidad indica el orden de las regeneraciones.')
    sin_hol = sorted({unidad(v) for v, _, _, s in regs if s['resultado'] != 'EN_CURSO' and (s['hollinAntes'] is None or s['hollinMin'] is None)})
    if sin_hol:
        lista = ', '.join(sin_hol[:-1]) + ' y ' + sin_hol[-1] if len(sin_hol) > 1 else sin_hol[0]
        notas.append(f'En la{"s" if len(sin_hol) > 1 else ""} {lista} faltaron lecturas de hollín para comparar el inicio y el mínimo.')
    sin_t = sorted({unidad(v) for v, _, _, s in regs if s['resultado'] == 'BAJO_SIN_T'})
    if sin_t:
        notas.append(f'En {", ".join(sin_t)} el hollín bajó, pero faltó la temperatura del DPF para confirmar la regeneración.')
    return ' '.join(notas)


def _probar_textos():
    c = {'abortadaMin': 2, 'caidaMin': 10, 'tEfectiva': 450}
    s = lambda r, a, m, t=500, minutos=30, manual=False, desde=0: {'resultado': r, 'hollinAntes': a, 'hollinMin': m, 'tempMax': t,  # noqa: E731
                                                                    'minutos': minutos, 'manual': manual, 'desde': desde}
    assert resultado_corto(s('INCOMPLETA', 0, 0), c) == 'Sin reducción'
    assert resultado_corto(s('SIN_CALENTAR', 6, 6, 328), c) == 'Sin reducción'
    assert resultado_corto(s('SIN_DATO', None, None), c) == 'Sin confirmar'
    assert resultado_corto(s('BAJO_T_BAJA', 80, 40, 400), c) == 'Redujo sin llegar a 450 °C'
    assert resultado_corto(s('BAJO_POCO', 24, 15), c) == 'Redujo menos de 10 pts'
    v = {'id': 'b1', 'nombre': '1156-NWX542', 'filas': {'hollin': []}, 'r': {'hollin': 11}}
    regs = [(v, 1, 4, s('INCOMPLETA', 82, 82)), (v, 2, 4, s('INCOMPLETA', 96, 99)), (v, 3, 4, s('INCOMPLETA', 103, 103)),
            (v, 4, 4, s('EFECTIVA', 150, 11, 563, 66, True))]
    assert destacado(regs, []) == ('La 1156 registró cuatro regeneraciones. En la última, de inicio manual, el hollín bajó del 150 % '
                                   'al 11 %. El motor no registró inhibiciones de la regeneración desde el interruptor durante el turno.')
    obs = observaciones(regs, [], [], c, datetime(2026, 12, 22, 16, 30, tzinfo=TZ), datetime(2026, 12, 23, 4, 30, tzinfo=TZ))
    assert obs == [('1156', 'Después de tres regeneraciones sin reducción, el hollín alcanzó el 150 %. '
                            'La cuarta regeneración duró 66 minutos y alcanzó 563 °C.', '')], obs
    w = {'id': 'b2', 'nombre': '1153-NWX416', 'filas': {}, 'r': {'hollin': 0}}
    obs = observaciones([(w, 1, 1, s('INCOMPLETA', 0, 0, 575))], [], [], c, datetime(2026, 12, 22, 16, 30, tzinfo=TZ),
                        datetime(2026, 12, 23, 4, 30, tzinfo=TZ))
    assert obs == [('1153', 'La de la 1153 empezó con 0 % de hollín. No era posible reducir 10 puntos porcentuales desde el valor inicial.', '')], obs


def armar_html(desde, hasta, turno, conteo, criterios, regs, no_realizadas, inh):
    e = html.escape
    c = criterios
    T, ef, nef, otras = conteo['total'], conteo['EFECTIVA'], conteo['NO_EFECTIVA'], conteo['otras']
    if T:
        titular = f'{ef} de {T} regeneraci{"ón" if T == 1 else "ones"} cumpli{"ó" if ef == 1 else "eron"} ambos criterios'
    else:
        titular = 'No hubo regeneraciones en el turno'
    no_ef = [resultado_corto(s, c) for _, _, _, s in regs if s['resultado'] in NO_EFECTIVA]
    tarjetas = [
        (ef, 'Regeneraciones efectivas'),
        (nef, 'Sin reducción de hollín registrada' if all(x == 'Sin reducción' for x in no_ef) else 'No cumplieron los criterios'),
        (otras, 'En curso o sin datos suficientes para evaluar' if any(s['resultado'] == 'EN_CURSO' for _, _, _, s in regs)
         else 'Sin datos suficientes para evaluar la reducción'),
    ]
    filas = ''.join(
        f'<tr><td class="u">{e(unidad(v))}{" · " + str(k) if n > 1 else ""}</td><td>{f_dur(s["minutos"])}</td>'
        f'<td>{f_pct(s["hollinAntes"])}</td><td>{f_pct(s["hollinMin"])}</td><td>{f_temp(s["tempMax"])}</td>'
        f'<td class="{"ok" if s["resultado"] == "EFECTIVA" else ""}">{e(resultado_corto(s, c))}</td></tr>'
        for v, k, n, s in regs)
    tabla = ('<table><tr><th>Unidad</th><th>Duración</th><th>Hollín inicial</th><th>Mínimo</th><th>Temp. máx.</th><th>Resultado</th></tr>'
             + filas + '</table>') if regs else '<p class="nota">No hubo regeneraciones en el turno.</p>'
    notas = notas_tabla(regs)

    seccion_inh = ''
    if inh:
        filas_i = ''
        for v, ep in sorted(inh, key=lambda x: (unidad(x[0]), x[1]['desde'])):
            al = ('<b class="mal">Frenó una regeneración</b>' if ep['freno'] else 'Regeneración pedida' if ep['pedida'] else
                  'Sin dato del testigo' if ep['sin_dato'] else 'Sin regeneración en curso')
            filas_i += (f'<tr><td class="u">{e(unidad(v))}</td><td class="nw">{ep["desde"].astimezone(TZ):%H:%M}</td><td>{ep["veces"]}</td>'
                        f'<td>{al}</td><td>{f_pct(ep["hollinInicio"])} → {f_pct(ep["hollinMax"])}</td>'
                        f'<td>{ {1: "Encendida", 0: "Apagada"}.get(ep["lampara"], "—") }</td></tr>')
        seccion_inh = (f'<h2>Inhibiciones desde el interruptor</h2><table><tr><th>Unidad</th><th>Hora</th><th>Registros</th>'
                       f'<th>Al inhibir</th><th>Hollín al inhibir → máx. del turno</th><th>Lámpara DPF</th></tr>{filas_i}</table>'
                       f'<p class="nota">Sale de la falla del motor «regeneración inhibida debido al interruptor» (SPN 3703; 2777 en Cummins). '
                       f'Registros a menos de {UNIR_INHIBICION_MIN} min se cuentan en la misma fila.</p>')

    def e(x):   # el número no se separa de su unidad al partir renglón («563 / °C»)
        return html.escape(x).replace(' °C', '&nbsp;°C').replace(' %', '&nbsp;%')

    obs = observaciones(regs, no_realizadas, inh, c, desde, hasta)
    html_obs = ''.join(
        (f'<div class="caja {clase}"><b>{e(t)}</b> {e(x)}</div>' if clase else f'<p class="obs"><b>{e(t)}</b> · {e(x)}</p>')
        for t, x, clase in obs) or '<p class="obs">Sin observaciones adicionales en el turno.</p>'

    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
body {{ font-family: 'Segoe UI', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif; color: #1f2d35; font-size: 11.5px; margin: 0; }}
h1 {{ font-size: 25px; color: #173847; margin: 0; letter-spacing: -0.2px; }}
.turno {{ color: #5b6b73; font-size: 13px; margin: 3px 0 16px; }}
.titular {{ background: #173847; color: #fff; border-radius: 6px; padding: 16px 22px 15px; }}
.titular h2 {{ margin: 0 0 6px; font-size: 19px; border: 0; padding: 0; color: #fff; }}
.titular p {{ margin: 0; font-size: 12.5px; line-height: 1.5; color: #e8eef1; }}
.tarjetas {{ display: flex; gap: 12px; margin: 14px 0 6px; }}
.tarjeta {{ flex: 1; border: 1px solid #d5e0e4; border-radius: 6px; padding: 12px 14px; }}
.tarjeta b {{ display: block; font-size: 22px; color: #0f6466; margin-bottom: 2px; }}
.tarjeta span {{ font-size: 12px; color: #34444c; }}
h2 {{ font-size: 16px; color: #173847; margin: 18px 0 8px; padding-bottom: 5px; border-bottom: 2px solid #cfe1e4; }}
td.nw {{ white-space: nowrap; }}
table {{ width: 100%; border-collapse: collapse; font-size: 11.5px; }}
th {{ text-align: left; background: #eaf2f4; color: #173847; padding: 7px 9px; font-weight: 700; }}
td {{ padding: 6px 9px; border-bottom: 1px solid #dce6e9; }}
tr {{ page-break-inside: avoid; }}
td.u {{ font-weight: 700; color: #0f6466; white-space: nowrap; }} td.ok {{ font-weight: 700; color: #0f6466; }} .mal {{ color: #b42318; }}
.nota {{ color: #5b6b73; font-size: 10.5px; margin: 6px 0 0; }}
.obs {{ margin: 8px 0; line-height: 1.5; }} .obs b {{ color: #0f6466; }}
.caja {{ margin: 10px 0; padding: 10px 14px; line-height: 1.5; background: #eef5f6; border-left: 4px solid #0f6466; }}
.caja.alerta {{ background: #fdf1f0; border-left-color: #b42318; }} .caja.alerta b {{ color: #b42318; }}
.criterio {{ margin-top: 16px; padding-top: 8px; border-top: 1px solid #cfdadd; color: #5b6b73; font-size: 10.5px; line-height: 1.5; }}
</style></head><body>
<h1>Regeneraciones del filtro de partículas (DPF)</h1>
<p class="turno">Turno de {turno} &nbsp;·&nbsp; {fechas_turno(desde, hasta)}</p>
<div class="titular"><h2>{e(titular)}</h2><p>{e(destacado(regs, inh))}</p></div>
<div class="tarjetas">{''.join(f'<div class="tarjeta"><b>{n}</b><span>{e(t)}</span></div>' for n, t in tarjetas)}</div>
<h2>Regeneraciones por unidad</h2>
{tabla}
{f'<p class="nota">{e(notas)}</p>' if notas else ''}
{seccion_inh}
<h2>Observaciones del turno</h2>
{html_obs}
<p class="criterio"><b>Criterio de efectividad</b> · El hollín debe bajar al menos {c['caidaMin']} puntos porcentuales y la entrada del DPF
debe alcanzar {c['tEfectiva']} °C durante la regeneración. El mínimo de hollín incluye hasta {c['hollinDespuesMin']} minutos después de cada evento.</p>
</body></html>"""


def cargar_estado():
    try:
        return json.loads(RUTA_ESTADO.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def enviar_pdf(ruta, caption):
    import telegram_alertas as tg
    ok = False
    for chat_id in tg._chat_ids_destino():
        ok = tg._enviar_documento_telegram(chat_id, ruta, ruta.name, caption) or ok
    return ok


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    ap = argparse.ArgumentParser(description='Informe de turno: regeneraciones DPF e inhibiciones desde el botón (Bogotá).')
    ap.add_argument('--telegram', action='store_true', help='Mandar el PDF por el bot de Telegram.')
    ap.add_argument('--auto', action='store_true', help='Una vez por turno, en las 4 h siguientes al cierre (para el bot).')
    ap.add_argument('--al', help='Armar el informe como si fuera esta hora de Bogotá, "AAAA-MM-DD HH:MM" (ejemplos; no envía).')
    args = ap.parse_args()
    _probar_turnos()
    _probar_inhibiciones()
    _probar_textos()

    ahora = datetime.now(timezone.utc)
    if args.al:
        ahora = datetime.strptime(args.al, '%Y-%m-%d %H:%M').replace(tzinfo=TZ).astimezone(timezone.utc)
        args.auto = args.telegram = False
    desde, hasta, turno = ultimo_turno(ahora.astimezone(TZ))
    clave = hasta.strftime('%Y-%m-%d %H:%M')
    if args.auto and (cargar_estado().get('ultimo') == clave or ahora - hasta > timedelta(hours=HORAS_TARDE_MAX)):
        print(f'Informe de turno: el de {clave} ya se envió o ya pasó su hora.')
        rrc.avisar_github(False)
        return

    api = gc.conectar_geotab()
    vehiculos = vehiculos_bogota(api, ahora)
    senales(api, vehiculos, ahora, desde)
    entrada = {'ahora': int(ahora.timestamp() * 1000), 'desde': int(desde.timestamp() * 1000), 'hasta': int(hasta.timestamp() * 1000),
               'vehiculos': vehiculos}
    ruta = CARPETA_REPO / 'reportes' / f'Regeneraciones_DPF_Bogota_turno_{turno}_{hasta:%Y%m%d}.pdf'
    ruta.parent.mkdir(parents=True, exist_ok=True)
    resumen = {}

    def html_de(res):
        _, nr, sd, conteo = clasificar(vehiculos, res)
        con_datos = [v for v in vehiculos if v['nombre'] not in sd]
        # todos los vehículos, no solo los que tienen hollín/lámpara/testigo: la falla del motor basta (revisión de Codex)
        inh = [(v, ep) for v in vehiculos for ep in inhibiciones(v.get('filas', {}), desde, hasta)]
        resumen.update(ef=conteo['EFECTIVA'], total=conteo['total'], nr=len(nr), sd=len(sd),
                       inh=len(inh))
        return armar_html(desde, hasta, turno, conteo, res['criterios'], regeneraciones(con_datos), nr, inh)

    evaluar_y_pdf(entrada, html_de, ruta)
    print(f'{ruta.name}: {resumen["ef"]} de {resumen["total"]} regeneraciones efectivas, {resumen["inh"]} inhibiciones desde el interruptor, '
          f'{resumen["nr"]} sin regenerar al cierre, {resumen["sd"]} vehículos sin datos.')
    if not args.auto:
        try:
            shutil.copyfile(ruta, pathlib.Path.home() / 'Downloads' / ruta.name)
            print('Copia en Descargas.')
        except OSError as e:
            print(f'(no se pudo copiar a Descargas: {e})')
    if args.telegram:
        caption = (f'Regeneraciones DPF Bogotá · turno de {turno} ({fechas_turno(desde, hasta)}): {resumen["ef"]} de {resumen["total"]} '
                   f'efectivas, {resumen["inh"]} inhibiciones desde el interruptor, {resumen["nr"]} sin regenerar al cierre.')
        if enviar_pdf(ruta, caption):
            RUTA_ESTADO.write_text(json.dumps({'ultimo': clave}), encoding='utf-8')
            print('Telegram: enviado.')
        else:
            print('*** Telegram: no se pudo enviar; se reintenta en la siguiente corrida ***')
    rrc.avisar_github(True)


if __name__ == '__main__':
    main()
