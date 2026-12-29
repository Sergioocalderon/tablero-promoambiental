"""Informe de regeneraciones DPF de Bogotá (PDF): 04:30 (día y noche, 24 h) y 16:00 (turno de día).

Pedido del usuario: llega como PDF por el bot de Telegram y el usuario lo reenvía. El 2026-12-28 pasó a uno solo en la
madrugada y el 2026-12-29 volvió también el de la tarde, como respaldo. Formato del reporte de diciembre que aprobó: no efectivas por motivo, efectivas, ya
estaba limpio, en curso, por confirmar y faltan lecturas, cada una con el conductor que tenía el camión según la hoja de turnos (conductores_turno.py).

  - Turnos: día (04:30 a 16:30) y noche (16:30 a 04:30), según la hora en que EMPEZÓ. Hora Bogotá.
    El de la tarde sale a las 16:00 (pedido 29-12): lo que empieza de 16:00 a 16:30 va en el de la madrugada, como Día.
  - Si el de las 04:30 no salió, se sigue intentando hasta las 20:30, antes que el de la tarde.
  - Las regeneraciones salen del add-in Seguimiento de Regeneraciones DPF (su js en un navegador sin pantalla, entrada
    `informeTurno`): efectiva = el hollín bajó al menos CAIDA_MIN puntos y la entrada del DPF llegó a `tEfectiva` °C.
    La que empezó con menos de 10 % va aparte («Ya estaba limpio») y el hollín mínimo no entra en la regeneración siguiente.
    Es la regla del tablero desde Seguimiento DPF v1.74; aquí, además, la que terminó hace menos de 1 h queda «Por confirmar».
  - Las que cerraron en curso o por confirmar salen con su resultado en el informe siguiente («Quedaron pendientes…»), sin sumar.
  - Inhibición = el motor registró la regeneración inhibida desde el interruptor (falla SPN 3703, 2777 en Cummins);
    desde el 2026-12-24 ya no se usa el botón 2991, que no coincidió con ninguna inhibición real.
  - Lleva nombres: va solo a los chats fijos (TELEGRAM_CHAT_ID) y a los que ellos autorizaron con /informe, no a quien se suscribió con /start, y no se publica como
    artefacto. Nunca imprimir nombres: el registro de Actions es público.

    python informe_regeneraciones_turno.py                  # último cierre, PDF en reportes/ y Descargas
    python informe_regeneraciones_turno.py --telegram       # además lo manda por el bot
    python informe_regeneraciones_turno.py --auto --telegram
        # lo que corre alertas-telegram.yml en cada ciclo: solo actúa si hay un cierre sin enviar y en su plazo;
        # si no, sale enseguida sin conectarse a Geotab. Solo se marca enviado si el envío salió.

Solo LEE datos de Geotab. Solo datos y observaciones, sin recomendaciones (va a gerencia y se reenvía).
"""
import argparse
import collections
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

import conductores_turno  # noqa: E402
import geotab_comun as gc  # noqa: E402
import imagen_expediente as ie  # noqa: E402
import reporte_regeneracion_ciudades as rrc  # noqa: E402
from detectar_regeneracion_dpf import UMBRAL_TECHO_PCT, limpiar_lecturas_hollin  # noqa: E402

TZ = ZoneInfo('America/Bogota')
CIUDAD = 'Bogotá (Distrito)'
CORTE_NOCHE = (4, 30)                 # (hora, minuto) en que cierra el turno de noche y sale el PDF del día completo
CORTE_DIA = (16, 30)                  # (hora, minuto) en que termina el turno de día y empieza el de noche
SALE_TARDE = (16, 0)                  # (hora, minuto) en que sale el PDF de la tarde, media hora antes de terminar el turno
CAIDA_MIN = 10                        # puntos de hollín para ser efectiva = REGEN_CAIDA_MIN_PP del add-in (28-12 se probó 3; el usuario volvió a 10)
EN_CURSO, POR_CONFIRMAR = 'sd: Seguía en curso', 'sd: Terminó menos de 1 hora antes del cierre'
SIN_CONDUCTOR = 'Pendiente actualización de conductores por controladores'
HOJA_ATRASADA_H = 3                   # en diciembre el hueco normal a las 04:30 fue < 3 h; más = la hoja puede ir atrasada
PLAZO_MADRUGADA_H = 16                # el de las 04:30 se reintenta hasta las 20:30: si falla en la mañana, sale en la tarde (pedido 29-12)
PLAZO_TARDE_H = 4                     # el de las 16:00, hasta las 20:00; después ya va dentro del de la madrugada
CLAVE = '%Y-%m-%d %H:%M'              # formato de la clave de cada cierre en el estado
ID_TEMP_DPF = 'a4EQ0_7ZN40eiRAgigUMXtw'   # temperatura de entrada del DPF (la misma del historial del add-in)
# Inhibición desde el interruptor = la falla del MOTOR «regeneración activa del DPF inhibida debido al interruptor»
# (SPN 3703, código 2777 en INSITE de Cummins). Desde 2026-12-24 reemplaza al botón 2991 (GoDiagnostic): en 120 días el
# motor la registró 5 veces (1148 ×2, 1149 ×3) y en ninguna el 2991 marcó 1; los pulsos del 2991 tampoco traen la falla.
# Dura ~24 s en Active y pasa a None. Solo se ha visto en Cummins X12; en otras marcas no se sabe si la reportan.
ID_FALLA_INHIBICION = 'a4lxDUGB1mkGySs3Ho0f6dg'
UNIR_INHIBICION_MIN = 15              # activaciones a menos de esto se cuentan como un mismo episodio (igual que las regeneraciones)
SIN_REGENERAR = {'AVISAR', 'ESCALADO', 'NO_ARRANCO'}   # NO_ARRANCO (add-in 1.57): oprimió la manual y el testigo quedó en 2
RUTA_ESTADO = CARPETA_REPO / 'reportes' / 'estado_informe_regen_turno.json'
VEHICULOS_POR_LLAMADA = 8


def cierres(ahora_bog):
    """[(desde, hasta, horas de plazo)] de los últimos cierres: el de las 04:30 (24 h) y, si ya pasó, el de las 16:00 (turno de día)."""
    m = ahora_bog.replace(hour=CORTE_NOCHE[0], minute=CORTE_NOCHE[1], second=0, microsecond=0)
    if ahora_bog < m:
        m -= timedelta(days=1)
    t = m.replace(hour=SALE_TARDE[0], minute=SALE_TARDE[1])
    return [(m - timedelta(days=1), m, PLAZO_MADRUGADA_H)] + ([(m, t, PLAZO_TARDE_H)] if ahora_bog >= t else [])


def por_enviar(ahora_bog, ultimo):
    """(desde, hasta) del primer cierre sin enviar y dentro de su plazo, o None. ultimo = clave del último enviado."""
    return next(((d, h) for d, h, plazo in cierres(ahora_bog)
                 if ahora_bog - h <= timedelta(hours=plazo) and f'{h:{CLAVE}}' > (ultimo or '')), None)


def solo_dia(desde, hasta):
    return hasta - desde < timedelta(days=1)


def turno_de(t):
    return 'Día' if CORTE_NOCHE <= (t.hour, t.minute) < CORTE_DIA else 'Noche'


def _probar_turnos():
    def t(h, m=0, d=11):
        return datetime(2026, 12, d, h, m, tzinfo=TZ)
    madrugada, tarde = (t(4, 30, 10), t(4, 30)), (t(4, 30), t(16))
    assert cierres(t(4, 29))[0][:2] == (t(4, 30, 9), t(4, 30, 10)) and [x[:2] for x in cierres(t(16))] == [madrugada, tarde]
    ya = ('2026-12-10 16:00', '2026-12-11 04:30', '2026-12-11 16:00')
    assert por_enviar(t(4, 30), ya[0]) == por_enviar(t(4, 30), None) == por_enviar(t(12), ya[0]) == madrugada
    assert por_enviar(t(4, 31), ya[1]) is None and por_enviar(t(15, 59), ya[1]) is None
    assert por_enviar(t(16), ya[1]) == tarde and por_enviar(t(16), ya[0]) == madrugada   # falló en la mañana: primero ese
    assert por_enviar(t(16, 1), ya[2]) is None and por_enviar(t(20, 31), ya[0]) is None and por_enviar(t(4, 30, 12), ya[2])
    assert [turno_de(t(*x)) for x in ((4, 29), (4, 30), (16, 29), (16, 30), (0, 0))] == ['Noche', 'Día', 'Día', 'Noche', 'Noche']
    assert fechas_turno(t(4, 30, 10), t(4, 30)) == '10 y 11 de diciembre de 2026'
    assert fechas_turno(*tarde) == '11 de diciembre de 2026'
    assert fechas_turno(datetime(2026, 12, 31, 4, 30), datetime(2027, 1, 1, 4, 30)) == '31 de diciembre de 2026 y 1 de enero de 2027'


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
    """Mismas ventanas que el add-in (imagen_expediente.DIAGNOSTICOS) más la temperatura del DPF desde el día anterior (para las que quedaron pendientes)."""
    diags = dict(ie.DIAGNOSTICOS)
    diags['temp'] = (ID_TEMP_DPF, (ahora - desde_turno).total_seconds() / 3600 + 25)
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


def pendientes_al_cierre(vehiculos):
    """[(v, r)] que cierran con la lámpara DPF encendida, o con el hollín sobre el umbral y sin regeneraciones en el día."""
    return [(v, v['r']) for v in vehiculos if (v['r']['lampara'] and v['r']['lampara']['codigo'] in SIN_REGENERAR)
            or (not v['r']['lampara'] and v['r']['proximo'] and not v['r']['sesiones'])]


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

def f_ms(ms, formato='%d/%m %H:%M'):
    return datetime.fromtimestamp(ms / 1000, TZ).strftime(formato)


def f_pct(v):
    return '—' if v is None else f'{round(v)} %'


def f_temp(v):
    # Hacia abajo, no redondeo: 449,75 °C se veía «450 °C» al lado de «sin llegar a 450 °C» (revisión de Codex 24-12).
    return '—' if v is None else f'{math.floor(v)} °C'


def unidad(v):
    """Número interno del móvil (1156-NWX542 -> 1156), como lo nombra la operación."""
    return v['nombre'].split('-')[0].strip()


def fechas_turno(desde, hasta):
    """Fechas del turno en palabras: «22 y 23 de diciembre de 2026», o una sola si cae en un día."""
    d, h = desde.date(), hasta.date()
    if d == h:
        return f'{d.day} de {MESES[d.month - 1]} de {d.year}'
    if (d.month, d.year) == (h.month, h.year):
        return f'{d.day} y {h.day} de {MESES[h.month - 1]} de {h.year}'
    if d.year == h.year:
        return f'{d.day} de {MESES[d.month - 1]} y {h.day} de {MESES[h.month - 1]} de {h.year}'
    return f'{d.day} de {MESES[d.month - 1]} de {d.year} y {h.day} de {MESES[h.month - 1]} de {h.year}'


HORA = 3600000   # ms
# Motivos de las no efectivas, en el orden en que se muestran: título y qué pasó
MOTIVOS = {
    'apagado': ('Se apagó el motor antes de terminar', 'El camión se apagó con la regeneración en marcha.'),
    'frio': ('No calentó y el hollín no bajó lo necesario', 'El filtro no llegó a {t} °C y el hollín siguió igual o bajó menos de {p} puntos.'),
    'corto': ('Calentó, pero el hollín no bajó lo necesario', 'El filtro llegó a {t} °C, pero el hollín siguió igual o bajó menos de {p} puntos.'),
    'sintemp': ('El hollín no bajó lo necesario y no hay temperatura', 'El hollín siguió igual o bajó menos de {p} puntos y el camión no envió la temperatura.'),
    'breve': ('Duró menos de {b} minutos', 'Terminó casi enseguida, con el motor encendido.'),
    'bajo': ('El hollín sí bajó, pero no llegó a {t} °C', 'Bajó {p} puntos o más. Solo le faltó la temperatura.'),
}


def grupo(s, c, ahora_ms):
    """'efectiva', 'limpio', una clave de MOTIVOS, o 'sd: <qué falta>' si no se puede saber. Uno solo por regeneración."""
    # los porcentajes como se imprimen (f_pct): 24 % -> 14 % siempre son 10 puntos
    antes, mn = (None if s[k] is None else round(s[k]) for k in ('hollinAntes', 'hollinMin'))
    t = s['tempMax']
    caida = None if antes is None or mn is None else antes - mn
    if s['resultado'] == 'EN_CURSO':
        return EN_CURSO
    if s['minutos'] >= c['abortadaMin'] and caida is not None and caida >= c['caidaMin'] and t is not None and t >= c['tEfectiva']:
        return 'efectiva'
    if s['hasta'] + c['hollinDespuesMin'] * 60000 > ahora_ms:   # el hollín todavía puede bajar
        return POR_CONFIRMAR
    if caida is not None and antes < c['caidaMin']:
        return 'limpio'
    if s['minutos'] >= c['abortadaMin'] and not (t is not None and t < c['tSinCalentar']):
        if antes is None:
            return 'sd: ' + ('Hollín inicial en el tope del sensor' if s['topeAntes'] else 'Falta hollín inicial')
        if mn is None:
            return 'sd: ' + ('Hollín en el tope del sensor' if s['topeDespues'] else 'Falta hollín del evento')
        if t is None and caida >= c['caidaMin']:
            return 'sd: Falta la temperatura'
    if s['apagado']:
        return 'apagado'
    if s['minutos'] < c['abortadaMin']:
        return 'breve'
    if t is None:
        return 'sintemp'
    if t < c['tEfectiva']:
        return 'bajo' if caida is not None and caida >= c['caidaMin'] else 'frio'
    return 'corto'


def quedo_pendiente(s, hollin_corte, corte_ms, c):
    """True si en el informe anterior (cerrado en corte_ms) salió en curso o por confirmar. hollin_corte = mínimo hasta ese cierre."""
    return s['desde'] < corte_ms and (s['hasta'] > corte_ms or
                                      grupo({**s, 'hollinMin': hollin_corte}, c, corte_ms) == POR_CONFIRMAR)


def completar(vehiculos, res, c, turnos, desde):
    """Agrega a cada regeneración del add-in: hollín mínimo sin entrar en la siguiente, si se apagó el motor, el conductor y si quedó pendiente ayer."""
    por_id = {r['id']: r for r in res['vehiculos']}
    salida = []
    for v in sorted(vehiculos, key=unidad):
        v['r'] = por_id[v['id']]
        crudas, ign = (_serie(v['filas'].get(k)) for k in ('hollin', 'ignicion'))
        limpias = limpiar_lecturas_hollin(crudas)
        ses = sorted(v['r']['sesiones'], key=lambda s: s['desde'])
        for s, sig in zip(ses, ses[1:] + [None]):
            a, b = (datetime.fromtimestamp(s[k] / 1000, TZ) for k in ('desde', 'hasta'))
            tope = b + timedelta(minutes=c['hollinDespuesMin'])
            if sig:
                tope = min(tope, datetime.fromtimestamp(sig['desde'] / 1000, TZ))
                s['hollinMin'] = min((x for t, x in limpias if a <= t <= tope), default=None)
            previas = [x for t, x in crudas if a - timedelta(hours=c['hollinAntesH']) <= t <= a]
            s['topeAntes'] = bool(previas) and previas[-1] >= UMBRAL_TECHO_PCT
            s['topeDespues'] = any(x >= UMBRAL_TECHO_PCT for t, x in crudas if a <= t <= tope)
            s['apagado'] = any(x < 1 and abs((t - b).total_seconds()) < 1 for t, x in ign)
            z = [(a, _valor_en(ign, a))] + [x for x in ign if a < x[0] <= b] + [(b, 0)]
            s['encendido'] = sum((t2 - t1).total_seconds() for (t1, x), (t2, _) in zip(z, z[1:]) if x != 0) / 60
            s['ini'], s['fin'] = a, None if s['resultado'] == 'EN_CURSO' else b
            s['u'], s['turno'] = unidad(v), turno_de(a)
            s['nombres'], s['obs'] = turnos.conductor(s['u'], b.replace(tzinfo=None)) if turnos else ([], '')
            corte = min(tope, desde)
            s['pendiente'] = quedo_pendiente(s, min((x for t, x in limpias if a <= t <= corte), default=None), desde.timestamp() * 1000, c)
            salida.append(s)
        v['r']['sesiones'] = [s for s in ses if s['ini'] >= desde]   # las del día; las de ayer solo cuentan si quedaron pendientes
    return salida


def detalle(s, g):
    dur = 'menos de 1 min' if s['minutos'] < 1 else f'{math.floor(s["minutos"])} min'
    temp = 'sin temperatura' if s['tempMax'] is None else f'máximo {f_temp(s["tempMax"])}'
    hollin = ('Sin lectura de hollín suficiente' if s['hollinAntes'] is None or s['hollinMin'] is None else
              f'Hollín: de {f_pct(s["hollinAntes"])} a {f_pct(s["hollinMin"])}')
    apagado = '<small>Se apagó el motor</small>' if s['apagado'] else ''
    if g == 'efectiva':
        return f'De {f_pct(s["hollinAntes"])} a {f_pct(s["hollinMin"])}, {temp}{apagado}'
    if g == 'limpio':
        return f'Empezó con {f_pct(s["hollinAntes"])} de hollín{apagado}'
    if g == EN_CURSO:
        return 'Falta hollín inicial' if s['hollinAntes'] is None else f'Empezó con {f_pct(s["hollinAntes"])} de hollín'
    if g.startswith('sd: '):
        return g[4:] + apagado
    if g == 'apagado':
        if s['minutos'] - s['encendido'] > 1:   # caso 1159 del 21-12: testigo en 1 desde un arranque anterior
            return f'Solo estuvo encendido {max(1, round(s["encendido"]))} min en ese lapso, {temp}'
        return ('Antes de 1 min' if s['minutos'] < 1 else f'A los {dur}') + f', {temp}'
    if g == 'breve':
        return f'Duró {dur}'
    return f'{hollin}<br>' + (f'Duró {dur}' if g == 'sintemp' else f'{temp[0].upper()}{temp[1:]}, {dur}')


def tabla(ses, c, ahora_ms, cab, hay_hoja):
    filas = ''
    for s in ses:
        g = grupo(s, c, ahora_ms)
        res = ('<b class="si">Efectiva</b>' if g == 'efectiva' else '<b class="sd">Ya estaba limpio</b>' if g == 'limpio' else
               '<b class="cu">En curso de regeneración</b>' if g == EN_CURSO else '<b class="sd">Por confirmar</b>' if g == POR_CONFIRMAR else
               '<b class="sd">Faltan lecturas</b>' if g.startswith('sd: ') else '<b class="no">No efectiva</b>')
        quien = html.escape(' / '.join(s['nombres'])) if s['nombres'] else f'<i>{SIN_CONDUCTOR if hay_hoja else "No se pudo leer la hoja de turnos"}</i>'
        quien += f'<small>{html.escape(s["obs"])}</small>' if s['obs'] else ''
        filas += (f'<tr><td class="u">{html.escape(s["u"])}</td><td>{s["turno"]}</td><td>{s["ini"]:%d/%m %H:%M}</td>'
                  f'<td>{s["fin"].strftime("%d/%m %H:%M") if s["fin"] else "—"}</td><td class="c">{quien}</td><td class="r1">{res}</td><td class="m">{detalle(s, g).replace(" °C", "&nbsp;°C").replace(" %", "&nbsp;%")}</td></tr>')
    return ('<table><thead><tr><th>Unidad</th><th>Turno</th><th>Empezó</th><th>Terminó</th><th class="c">Conductor</th><th>Resultado</th>'
            f'<th>{cab}</th></tr></thead><tbody>{filas}</tbody></table>')


def _probar_grupos():
    c = {'abortadaMin': 2, 'caidaMin': CAIDA_MIN, 'tEfectiva': 450, 'tSinCalentar': 100, 'hollinDespuesMin': 60}

    def g(antes, mn, t, minutos=30, apagado=False, resultado='', hasta=0, tope=False):
        return grupo({'hollinAntes': antes, 'hollinMin': mn, 'tempMax': t, 'minutos': minutos, 'apagado': apagado, 'resultado': resultado,
                      'hasta': hasta, 'topeAntes': tope, 'topeDespues': tope}, c, 10 * HORA)
    assert g(80, 10, 500) == g(80, 10, 500, apagado=True) == g(80, 70, 450, hasta=10 * HORA) == g(23.6, 14.4, 500) == 'efectiva'
    assert g(80, 80, 500) == g(24, 15, 552) == g(80, 95, 500) == 'corto'   # igual, bajó 9 o subió
    assert g(80, 71, 449.9) == 'frio' and g(80, 70, 449.9) == 'bajo' and g(80, 80, None) == 'sintemp'
    assert g(9, 0, 500) == g(0, 0, 300, apagado=True) == 'limpio' and g(80, 80, 300, apagado=True) == 'apagado'
    assert g(80, 80, 300, minutos=1) == 'breve' and g(80, 10, 500, resultado='EN_CURSO') == 'sd: Seguía en curso'
    assert g(None, 10, 500) == 'sd: Falta hollín inicial' and g(None, 10, 500, tope=True) == 'sd: Hollín inicial en el tope del sensor'
    assert g(80, None, 500) == g(5, None, 500) == 'sd: Falta hollín del evento' and g(80, 10, None) == 'sd: Falta la temperatura'
    assert g(80, 80, 500, hasta=9.5 * HORA) == POR_CONFIRMAR

    def q(desde, hasta, mn):
        return quedo_pendiente({'desde': desde * HORA, 'hasta': hasta * HORA, 'hollinAntes': 80, 'hollinMin': 10, 'tempMax': 500, 'minutos': 60,
                                'apagado': False, 'resultado': '', 'topeAntes': False, 'topeDespues': False}, mn, 10 * HORA, c)
    assert q(9, 10.1, 80) and q(8, 9.5, 80)          # seguía en curso / terminó hacía media hora sin bajar todavía
    assert not q(8, 9.5, 10) and not q(7, 8, 80) and not q(10, 11, 80)   # ya era efectiva / ya se había dado / es de hoy


def armar_html(desde, hasta, ses, ayer, c, nr, inh, ahora_ms, turnos):
    e = html.escape
    fmt = {'t': c['tEfectiva'], 'p': c['caidaMin'], 'b': c['abortadaMin']}
    por = collections.defaultdict(list)
    for s in ses:
        por[grupo(s, c, ahora_ms)].append(s)
    ef, lim = por['efectiva'], por['limpio']
    cur, conf = por[EN_CURSO], por[POR_CONFIRMAR]
    sd = [s for k in por if k.startswith('sd: ') and k not in (EN_CURSO, POR_CONFIRMAR) for s in por[k]]
    ne = [s for k in MOTIVOS for s in por[k]]
    assert len(ne) + len(ef) + len(lim) + len(cur) + len(conf) + len(sd) == len(ses)
    tarjetas = [(ne, 'No efectivas'), (ef, 'Efectivas'), (lim, 'Ya estaba limpio')] + [
        x for x in ((cur, 'En curso de regeneración'), (conf, 'Por confirmar'), (sd, 'Faltan lecturas')) if x[0]]
    por_turno = ''.join(f'<tr{" class=tot" if n == "Total" else ""}><td>{n}</td>' + ''.join(
        f'<td>{sum(n in ("Total", s["turno"]) for s in z)}</td>' for z in [z for z, _ in tarjetas] + [ses]) + '</tr>' for n in (('Total',) if solo_dia(desde, hasta) else ('Día', 'Noche', 'Total')))
    motivos = ''.join(f'<tr><td>{t.format(**fmt)}</td><td>{x.format(**fmt)}</td><td>{len(por[k])}</td></tr>' for k, (t, x) in MOTIVOS.items() if por[k])

    sec = []
    if ne:
        sec.append(f'<h1>No efectivas ({len(ne)})</h1>' + ''.join(
            f'<h2>{t.format(**fmt)} ({len(por[k])})</h2><p class="x">{x.format(**fmt)}</p>' + tabla(por[k], c, ahora_ms, 'Detalle', turnos)
            for k, (t, x) in MOTIVOS.items() if por[k]))
    for z, titulo, texto, cab in (
            (ef, 'Efectivas', f'El filtro llegó a {fmt["t"]} °C y el hollín bajó al menos {fmt["p"]} puntos.', 'Hollín'),
            (lim, 'Ya estaba limpio', f'Empezó con menos de {fmt["p"]} % de hollín y no podía bajar {fmt["p"]} puntos. Por eso no se cuenta como no efectiva.', 'Hollín inicial'),
            (cur, 'En curso de regeneración', f'A las {hasta:%H:%M} el camión todavía estaba regenerando. El resultado sale en el informe siguiente.', 'Hollín inicial'),
            (conf, 'Por confirmar', 'Terminó menos de 1 hora antes del cierre y el hollín todavía podía bajar. El resultado sale en el informe siguiente.', 'Motivo'),
            (sd, 'Faltan lecturas', 'No llegó una lectura útil del hollín o de la temperatura, así que no se puede decir si limpió o no.', 'Motivo'),
            (ayer, f'Quedaron pendientes el {desde:%d/%m} a las {desde:%H:%M}', 'A esa hora todavía no se sabía su resultado. No se suman al total de este informe.', 'Detalle')):
        if z:
            sec.append(f'<h1>{titulo} ({len(z)})</h1><p class="x">{texto}</p>' + tabla(z, c, ahora_ms, cab, turnos))
    if inh:
        filas = ''
        for v, ep in sorted(inh, key=lambda x: (unidad(x[0]), x[1]['desde'])):
            al = ('Frenó una regeneración' if ep['freno'] else 'Regeneración pedida' if ep['pedida'] else
                  'Sin dato del testigo' if ep['sin_dato'] else 'Sin regeneración en curso')
            filas += (f'<tr><td class="u">{e(unidad(v))}</td><td>{ep["desde"].astimezone(TZ):%d/%m %H:%M}</td><td>{ep["veces"]}</td><td>{al}</td>'
                      f'<td>{f_pct(ep["hollinInicio"])} → {f_pct(ep["hollinMax"])}</td><td>{ {1: "Encendida", 0: "Apagada"}.get(ep["lampara"], "—") }</td></tr>')
        sec.append(f'<h1>Inhibiciones desde el interruptor ({len(inh)})</h1><p class="x">El motor registró la regeneración inhibida desde el interruptor (SPN 3703).</p>'
                   '<table><thead><tr><th>Unidad</th><th>Hora</th><th>Registros</th><th>Al inhibir</th><th>Hollín al inhibir → máximo</th>'
                   f'<th>Lámpara DPF</th></tr></thead><tbody>{filas}</tbody></table>')
    if nr:
        filas = ''
        for v, r in nr:
            lamp = r['lampara']
            lecturas = [t for k in ('hollin', 'regen') for t, _ in _serie(v['filas'].get(k)) if desde <= t <= hasta]
            filas += (f'<tr><td class="u">{e(unidad(v))}</td><td>' + (f'Lámpara encendida desde el {f_ms(lamp["desde"])}' if lamp else
                      f'Hollín sobre el umbral de su marca ({r["umbral"]:g} %)') + '</td><td>' +
                      (str(round(lamp['horasMotor'], 1)).replace('.', ',') + ' h' if lamp else '—') +
                      f'</td><td>{f_pct(r["hollin"]) if lecturas else "Sin lecturas en el día"}</td></tr>')
        sec.append(f'<h1>Lámpara encendida o hollín alto al cierre ({len(nr)})</h1><p class="x">Así estaban a las {hasta:%H:%M}, aunque hayan tenido alguna regeneración en el día.</p><table><thead><tr><th>Unidad</th><th>Qué se ve</th><th>Horas de motor así</th>'
                   f'<th>Hollín al cierre</th></tr></thead><tbody>{filas}</tbody></table>')
    con = sum(bool(s['nombres']) for s in ses)
    nota = (f'{con} de {len(ses)} regeneraciones tienen conductor en la hoja de turnos. Es quien tenía el camión a la hora en que terminó. '
            'El nombre no indica quién hizo una acción ni quién causó el resultado.'
            + (f' «{SIN_CONDUCTOR}» = la hoja no tenía turno para ese camión a esa hora.' if any(not s['nombres'] for s in ses + ayer) else '') if turnos else
            'La hoja de turnos no se pudo leer, por eso este informe sale sin conductores.')
    ultimo = turnos and turnos.datos_hasta(hasta.replace(tzinfo=None))
    if ultimo and hasta.replace(tzinfo=None) - ultimo > timedelta(hours=HOJA_ATRASADA_H):
        nota += f' <b>La hoja tenía turnos hasta el {ultimo:%d/%m %H:%M}; pueden faltar nombres.</b>'
    return f"""<!doctype html><html lang="es"><head><meta charset="utf-8"><style>
* {{ box-sizing: border-box; }} body {{ margin: 0; color: #173648; font: 11.5px/1.35 'Segoe UI', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif; }}
h1 {{ font-size: 18px; margin: 20px 0 0; border-top: 4px solid #00786c; padding-top: 7px; break-after: avoid; }} h1.t {{ font-size: 23px; margin: 0; }}
h2 {{ font-size: 14px; margin: 13px 0 4px; break-after: avoid; }} p {{ margin: 3px 0 0; color: #33505f; }} .x {{ margin: 0 0 6px; break-after: avoid; }}
table {{ width: 100%; border-collapse: collapse; }} thead {{ display: table-header-group; }} tr {{ break-inside: avoid; }} thead tr {{ break-after: avoid; }}
th {{ background: #173648; color: #fff; padding: 5px 7px; text-align: left; }} td {{ padding: 4px 7px; border-bottom: 1px solid #cfe0e2; white-space: nowrap; }}
tbody tr:nth-child(even) {{ background: #f3f7f8; }} td.u {{ font-weight: 700; color: #006560; }} td.c {{ font-weight: 600; white-space: normal; width: 29%; }}
td.m, .r td {{ white-space: normal; }} .si {{ color: #00786c; }} .no {{ color: #b3380f; }} .sd {{ color: #5b6b73; }} .cu {{ color: #8a5a00; }} td.r1 {{ white-space: normal; }} td i {{ font-weight: 400; color: #496579; }}
small {{ display: block; font-weight: 400; font-size: 9.6px; line-height: 1.2; color: #9a4a00; }}
.r td:last-child, .r th:last-child {{ text-align: right; font-weight: 700; }} .tot td {{ background: #d6ebe8; font-weight: 700; }}
.tar {{ display: flex; gap: 10px; margin: 10px 0 8px; }} .tar div {{ flex: 1; border: 1px solid #c5dcdc; border-radius: 7px; padding: 7px 13px; }}
.tar b {{ display: block; font-size: 24px; line-height: 1.2; color: #00786c; }}
.n {{ font-size: 10.5px; color: #496579; margin-top: 9px; }}
</style></head><body>
<h1 class="t">Regeneraciones efectivas y no efectivas</h1><p>Bogotá, {"turno de día" if solo_dia(desde, hasta) else "turnos de día y de noche"}. Del {desde:%d/%m/%Y %H:%M} al {hasta:%d/%m/%Y %H:%M}.</p>
<div class="tar">{''.join(f'<div><b>{len(z)}</b>{t}</div>' for z, t in tarjetas)}</div>
<p><b>Efectiva</b> = el filtro llegó a {fmt['t']} °C y el hollín bajó al menos {fmt['p']} puntos. <b>Ya estaba limpio</b> = empezó con menos de {fmt['p']} % de hollín, así que no podía bajar {fmt['p']} puntos.</p>
<h2>{"Turno de día" if solo_dia(desde, hasta) else "Por turno"}</h2><table class="r"><thead><tr><th>Turno</th>{''.join(f'<th>{t}</th>' for _, t in tarjetas)}<th>Total</th></tr></thead><tbody>{por_turno}</tbody></table>
{f'<h2>¿Por qué no fueron efectivas?</h2><table class="r"><thead><tr><th>Motivo</th><th>Qué pasó</th><th>Eventos</th></tr></thead><tbody>{motivos}</tbody></table>' if ne else ''}
{'' if ses else '<p>No hubo regeneraciones en este período.</p>'}
<p class="n">{nota}</p>
{''.join(sec)}
</body></html>"""


def cargar_estado():
    try:
        return json.loads(RUTA_ESTADO.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def enviar_pdf(ruta, caption):
    """Solo a los chats fijos y a los autorizados: el PDF lleva nombres y a la lista de /start se suma cualquiera que le escriba al bot."""
    import telegram_alertas as tg
    ok = False
    for chat_id in tg.chats_informe():
        ok = tg._enviar_documento_telegram(chat_id, ruta, ruta.name, caption) or ok
    return ok


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    ap = argparse.ArgumentParser(description='Informe de regeneraciones DPF de Bogotá: 04:30 (día y noche) y 16:00 (turno de día).')
    ap.add_argument('--telegram', action='store_true', help='Mandar el PDF por el bot de Telegram.')
    ap.add_argument('--auto', action='store_true', help='Solo si hay un cierre sin enviar y dentro de su plazo (para el bot).')
    ap.add_argument('--al', help='Armar el informe como si fuera esta hora de Bogotá, "AAAA-MM-DD HH:MM" (ejemplos; no envía).')
    args = ap.parse_args()
    _probar_turnos()
    _probar_inhibiciones()
    _probar_grupos()
    conductores_turno.probar()

    ahora = datetime.now(timezone.utc)
    if args.al:
        ahora = datetime.strptime(args.al, '%Y-%m-%d %H:%M').replace(tzinfo=TZ).astimezone(timezone.utc)
        args.auto = args.telegram = False
    ahora_bog = ahora.astimezone(TZ)
    cierre = por_enviar(ahora_bog, cargar_estado().get('ultimo')) if args.auto else cierres(ahora_bog)[-1][:2]
    if not cierre:
        print('Informe de regeneraciones: nada por enviar a esta hora.')
        rrc.avisar_github(False)
        return
    desde, hasta = cierre
    clave = f'{hasta:{CLAVE}}'
    ahora = hasta.astimezone(timezone.utc)   # todo se mira a la hora del cierre: si sale tarde, el informe es el mismo

    api = gc.conectar_geotab()
    vehiculos = vehiculos_bogota(api, ahora)
    senales(api, vehiculos, ahora, desde)
    turnos = conductores_turno.cargar()
    ahora_ms = int(ahora.timestamp() * 1000)
    entrada = {'ahora': ahora_ms, 'desde': int((desde - timedelta(days=1)).timestamp() * 1000), 'hasta': int(hasta.timestamp() * 1000), 'vehiculos': vehiculos}
    ruta = CARPETA_REPO / 'reportes' / f'Regeneraciones_DPF_Bogota_{"dia" if solo_dia(desde, hasta) else "dia_y_noche"}_{hasta:%Y%m%d}.pdf'
    ruta.parent.mkdir(parents=True, exist_ok=True)
    resumen = {}

    def html_de(res):
        c = {**res['criterios'], 'caidaMin': CAIDA_MIN}
        todas = completar(vehiculos, res, c, turnos, desde)
        ses, ayer = [s for s in todas if s['ini'] >= desde], [s for s in todas if s['pendiente']]
        nr = pendientes_al_cierre(vehiculos)
        # todos los vehículos, no solo los que tienen hollín/lámpara/testigo: la falla del motor basta (revisión de Codex)
        inh = [(v, ep) for v in vehiculos for ep in inhibiciones(v['filas'], desde, hasta)]
        resumen.update(ef=sum(grupo(s, c, ahora_ms) == 'efectiva' for s in ses), total=len(ses), ayer=len(ayer), nr=len(nr), inh=len(inh),
                       con=sum(bool(s['nombres']) for s in ses),
                       sd=sum(not any(v['filas'].get(k) for k in ('hollin', 'lampara', 'regen')) for v in vehiculos))
        return armar_html(desde, hasta, ses, ayer, c, nr, inh, ahora_ms, turnos)

    evaluar_y_pdf(entrada, html_de, ruta)
    print(f'{ruta.name}: {resumen["ef"]} de {resumen["total"]} regeneraciones efectivas, {resumen["con"]} con conductor, {resumen["ayer"]} pendientes de ayer, {resumen["inh"]} inhibiciones '
          f'desde el interruptor, {resumen["nr"]} con lámpara u hollín alto al cierre, {resumen["sd"]} vehículos sin datos.')
    if not args.auto:
        try:
            shutil.copyfile(ruta, pathlib.Path.home() / 'Downloads' / ruta.name)
            print('Copia en Descargas.')
        except OSError as e:
            print(f'(no se pudo copiar a Descargas: {e})')
    if args.telegram:
        caption = (f'Regeneraciones DPF Bogotá · {"turno de día" if solo_dia(desde, hasta) else "día y noche"} ({fechas_turno(desde, hasta)}): {resumen["ef"]} de {resumen["total"]} '
                   f'efectivas, {resumen["inh"]} inhibiciones desde el interruptor, {resumen["nr"]} con la lámpara encendida o el hollín alto al cierre.')
        if enviar_pdf(ruta, caption):
            RUTA_ESTADO.write_text(json.dumps({'ultimo': clave}), encoding='utf-8')
            print('Telegram: enviado.')
        else:
            print('*** Telegram: no se pudo enviar; se reintenta en la siguiente corrida ***')
    rrc.avisar_github(True)


if __name__ == '__main__':
    main()
