"""Informe de turno de regeneraciones DPF de Bogotá: regeneraciones abortadas y no realizadas (PDF).

Pedido del usuario (2026-12-11): un informe en la mañana y otro en la tarde para Mantenimiento y Operaciones;
llega como PDF por el bot de Telegram y el usuario lo reenvía.

  - 04:30 cubre el turno de noche (16:00 de ayer a 04:30); 16:00 cubre el turno de día (04:30 a 16:00). Hora Bogotá.
  - Mismos criterios del add-in Seguimiento de Regeneraciones DPF: se carga su js en un navegador sin pantalla y se llama a
    su entrada `informeTurno` (como imagen_expediente.py), así el informe no puede contradecir al tablero.
      Abortada     = regeneración (testigo en 1) que EMPEZÓ en el turno y quedó "✗ No efectiva": menos de 2 min, no
                     calentó el filtro, no bajó el hollín o bajó poco / sin llegar a 450 °C.
      No realizada = al cierre, lámpara DPF encendida y el conductor sin regenerar (estados Avisar / Escalar), o hollín
                     sobre el umbral de la marca sin ninguna regeneración en el turno.

    python informe_regeneraciones_turno.py                  # último turno cerrado, PDF en reportes/ y Descargas
    python informe_regeneraciones_turno.py --telegram       # además lo manda por el bot
    python informe_regeneraciones_turno.py --auto --telegram
        # lo que corre alertas-telegram.yml en cada ciclo: solo actúa una vez por turno, en las 4 h siguientes al cierre;
        # si no, sale enseguida sin conectarse a Geotab. Solo se marca enviado si el envío salió.

Solo LEE datos de Geotab.
"""
import argparse
import html
import json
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
CORTE_DIA = (16, 0)                   # (hora, minuto) en que cierra el turno de día y sale su PDF
HORAS_TARDE_MAX = 4                   # pasado esto sin enviar (bot caído), ese turno ya no se manda
ID_TEMP_DPF = 'a4EQ0_7ZN40eiRAgigUMXtw'   # temperatura de entrada del DPF (la misma del historial del add-in)
# Botón de inhibir la regeneración (GoDiagnostic 2991, pareja del interruptor manual 2992). Validado 2026-12-16: reporta en los
# mismos 61 vehículos que el manual; al oprimirlo el testigo pasa de 1 a 2 (1151 la noche del 25-11: hollín 98 → 162 %).
ID_INHIBICION = 'aoQsV7O16ykqeR_r1f_hf1A'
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
    assert ultimo_turno(t(4, 29)) == (t(4, 30) - ayer, t(16) - ayer, 'día')
    assert ultimo_turno(t(4, 30)) == (t(16) - ayer, t(4, 30), 'noche')
    assert ultimo_turno(t(15, 59)) == (t(16) - ayer, t(4, 30), 'noche')
    assert ultimo_turno(t(16)) == (t(4, 30), t(16), 'día')
    assert tipo_abortadas(10, 10).startswith('las 10 abortadas fueron automáticas (las inició')
    assert tipo_abortadas(1, 1).startswith('la abortada fue automática (la inició')
    assert tipo_abortadas(3, 2) == 'de las 3 abortadas, 2 fueron automáticas (las inició el motor) y 1 manual (el conductor oprimió el interruptor).'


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
    diags['inhib'] = (ID_INHIBICION, (ahora - desde_turno).total_seconds() / 3600 + 1)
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
            pie = ('<div style="width:100%;font-size:8px;color:#64748B;font-family:Arial;padding:0 12mm;display:flex;justify-content:space-between">'
                   f'<span>{"Elaborado por: " + firma if firma else ""}</span>'
                   '<span>Página <span class="pageNumber"></span> de <span class="totalPages"></span></span></div>')
            pagina.pdf(path=str(ruta_pdf), format='A4', print_background=True, display_header_footer=True,
                       header_template='<span></span>', footer_template=pie,
                       margin={'top': '12mm', 'bottom': '16mm', 'left': '12mm', 'right': '12mm'})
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


def inhibiciones(filas, desde, hasta):
    """Episodios del turno en que se activó el botón de inhibir la regeneración.
    Cuenta solo los cambios a 1 dentro del turno (un 1 sin lectura previa no cuenta: en 1156/1158 quedó un 1 'pegado'
    días enteros mientras el motor sí regeneraba). Activaciones a menos de UNIR_INHIBICION_MIN se unen en un episodio."""
    inh, regen, hol, lamp = (_serie(filas.get(k)) for k in ('inhib', 'regen', 'hollin', 'lampara'))
    activaciones = []
    for i, (t, v) in enumerate(inh):
        if v == 1 and i > 0 and inh[i - 1][1] != 1 and desde <= t < hasta:
            fin = next((ts for ts, x in inh[i + 1:] if x != 1), None)
            activaciones.append({'desde': t, 'hasta': fin, 'testigo': _valor_en(regen, t)})
    episodios = []
    for a in activaciones:
        ult = episodios[-1] if episodios else None
        if ult and ult['hasta'] and a['desde'] - ult['hasta'] < timedelta(minutes=UNIR_INHIBICION_MIN):
            ult['veces'] += 1
            ult['hasta'] = a['hasta']
            ult['minutos'] += ((a['hasta'] or hasta) - a['desde']).total_seconds() / 60
            ult['freno'] = ult['freno'] or a['testigo'] == 1
            ult['pedida'] = ult['pedida'] or a['testigo'] == 2
        else:
            episodios.append({'desde': a['desde'], 'hasta': a['hasta'], 'veces': 1, 'freno': a['testigo'] == 1,
                              'pedida': a['testigo'] == 2, 'minutos': ((a['hasta'] or hasta) - a['desde']).total_seconds() / 60})
    for ep in episodios:
        fin = ep['hasta'] or hasta
        ep['hollinInicio'] = _valor_en(hol, ep['desde'])
        dentro = [v for ts, v in hol if ep['desde'] <= ts <= fin]
        ep['hollinMax'] = max([x for x in [ep['hollinInicio']] + dentro if x is not None], default=None)
        ep['lampara'] = _valor_en(lamp, ep['desde']) == 1 or any(v == 1 for ts, v in lamp if ep['desde'] <= ts <= fin)
    return episodios


def _probar_inhibiciones():
    def f(h, m=0):
        return datetime(2026, 11, 25, h, m, tzinfo=TZ).isoformat()
    filas = {'inhib': [{'dateTime': f(22), 'data': 0}, {'dateTime': f(23, 22), 'data': 1}, {'dateTime': f(23, 30), 'data': 0},
                       {'dateTime': f(23, 33), 'data': 1}, {'dateTime': f(23, 49), 'data': 0}, {'dateTime': f(23, 55), 'data': 1}],
             'regen': [{'dateTime': f(23), 'data': 1}, {'dateTime': f(23, 31), 'data': 2}],
             'hollin': [{'dateTime': f(23), 'data': 98}, {'dateTime': f(23, 40), 'data': 130}], 'lampara': []}
    eps = inhibiciones(filas, datetime(2026, 11, 25, 17, tzinfo=TZ), datetime(2026, 11, 26, 4, 30, tzinfo=TZ))
    assert len(eps) == 1 and eps[0]['veces'] == 3 and eps[0]['freno'] and eps[0]['pedida'] and eps[0]['hasta'] is None, eps
    assert eps[0]['hollinInicio'] == 98 and eps[0]['hollinMax'] == 130 and not eps[0]['lampara']
    # un 1 sin lectura previa (pegado de antes) no cuenta
    assert inhibiciones({'inhib': [{'dateTime': f(23), 'data': 1}]}, datetime(2026, 11, 25, 17, tzinfo=TZ),
                        datetime(2026, 11, 26, 4, 30, tzinfo=TZ)) == []


def f_ms(ms, formato='%d/%m %H:%M'):
    return datetime.fromtimestamp(ms / 1000, TZ).strftime(formato)


def f_pct(v):
    return '—' if v is None else f'{round(v)} %'


def mayuscula(t):          # solo la primera letra: capitalize() dejaba "dpf" y "°c"
    return t[:1].upper() + t[1:]


def f_dur(minutos):
    m = round(minutos)
    return f'{m} min' if m < 60 else f'{m // 60} h {m % 60:02d} min'


def html_criterios(c):
    """«Cómo leer este informe», con los umbrales que entrega el add-in (no se escriben a mano)."""
    e = html.escape
    marcas = ', '.join(f'{m.capitalize()} {u} %' for m, u in c['umbralesMarca'])
    motivos = [
        (f'Abortada (menos de {c["abortadaMin"]} min)', f'El testigo de regeneración se encendió y se apagó en menos de {c["abortadaMin"]} minutos: '
         'la regeneración se cortó casi al empezar.'),
        ('No calentó el filtro (máx. N °C)', f'La entrada del filtro no pasó de {c["tSinCalentar"]} °C: nunca llegó a la temperatura para quemar el hollín. '
         'Entre paréntesis, la temperatura más alta que alcanzó.'),
        ('No bajó el hollín', 'El hollín nunca bajó del valor que tenía al empezar.'),
        (f'Bajó menos de {c["caidaMin"]} pts', f'El hollín bajó, pero menos de {c["caidaMin"]} puntos.'),
        (f'Bajó el hollín (el DPF no llegó a {c["tEfectiva"]} °C)', f'Bajó {c["caidaMin"]} puntos o más, pero el filtro no llegó a la temperatura '
         f'de una regeneración completa ({c["tEfectiva"]} °C).'),
    ]
    filas = ''.join(f'<tr><td><b>{e(m)}</b></td><td>{e(t)}</td></tr>' for m, t in motivos)
    return f"""<div class="criterios">
<h2>Cómo leer este informe</h2>
<p><b>Qué es una regeneración.</b> El motor quema el hollín acumulado en el filtro de partículas (DPF) calentándolo. Puede ser automática
(el motor la hace sola mientras trabaja) o manual (el conductor oprime el interruptor). Los datos vienen de Geotab: el testigo de
regeneración del tablero, el % de hollín del filtro, la temperatura a la entrada del filtro, la lámpara DPF y el interruptor manual.
Se usan los mismos criterios del add-in Seguimiento de Regeneraciones DPF.</p>

<h3>Regeneraciones abortadas</h3>
<p>Regeneraciones que <b>empezaron en el turno</b> y no fueron efectivas. Una regeneración es <b>efectiva</b> cuando el hollín baja
{c['caidaMin']} puntos o más y la entrada del filtro llega a {c['tEfectiva']} °C; esas no aparecen en la lista. El motivo de cada abortada:</p>
<table class="motivos"><tr><th>Motivo</th><th>Qué significa</th></tr>{filas}</table>
<p class="col"><b>Inicio y duración:</b> desde que se enciende el testigo de regeneración hasta que se apaga; si se apaga por menos de {c['unirMin']} min
y vuelve a encenderse, se cuenta como la misma regeneración.
<b>Hollín antes → mínimo:</b> la última lectura en las {c['hollinAntesH']} h antes de empezar → la más baja desde el inicio hasta {c['hollinDespuesMin']} min
después de terminar. <b>Temp. máx. DPF:</b> la más alta a la entrada del filtro durante la regeneración.
<b>Interruptor manual:</b> «Sí» si el conductor oprimió el interruptor entre {c['manualAntesMin']} min antes del inicio y el final.
<b>—</b> = Geotab no tiene ese dato (no se rellena).</p>

<h3>Inhibición desde el botón</h3>
<p>El tablero tiene un botón para <b>inhibir</b> (frenar) la regeneración, pensado para sitios donde el calor del escape es un riesgo.
Geotab registra cuándo está activado. Cada vez que se activa en el turno cuenta; si se vuelve a activar antes de {UNIR_INHIBICION_MIN} min
se suma al mismo episodio (columna <b>Veces</b>). <b>Tiempo inhibido:</b> suma de los minutos en que estuvo activado.
<b>Al oprimirlo:</b> «Frenó una regeneración en curso» si el testigo de regeneración estaba encendido; «Regeneración pedida» si el
motor la estaba pidiendo (testigo en 2). <b>Hollín inicio → máx.:</b> al activarlo → el más alto mientras estuvo activado.
Inhibir con el hollín alto deja que el filtro se siga llenando.</p>

<h3>Regeneraciones no realizadas</h3>
<p>Vehículos que, <b>al generar el informe</b>, necesitan regenerar y no lo han hecho:</p>
<ul>
<li><b>Lámpara DPF encendida, sin regenerar:</b> la lámpara del tablero pide regeneración y, con el motor encendido, ya pasaron
{c['avisarH']} h (avisar al conductor) o {c['escalarH']} h (escalar al supervisor) sin que se active el interruptor manual.
Se cuentan solo las horas con el motor encendido, no las de calendario.</li>
<li><b>Hollín sobre el umbral de la marca, sin regenerar en el turno:</b> la lámpara está apagada, pero el hollín ya pasó el umbral
de su marca ({marcas}; International y las demás {c['umbralDefecto']} %) y no hubo ninguna regeneración en el turno. La lámpara suele encenderse
cerca de {c['lamparaAprox']} %.</li>
</ul>
</div>"""


PRIORIDADES = (('ALTA', '#DC2626'), ('MEDIA', '#D97706'), ('BAJA', '#16A34A'), ('SIN DATO', '#64748B'))


def prioridad(r, c):
    """Regla fija por el hollín al cierre: ALTA en zona de lámpara, MEDIA sobre el umbral de la marca, BAJA por debajo."""
    h = r['hollin']
    return 'SIN DATO' if h is None else 'ALTA' if h >= c['lamparaAprox'] else 'MEDIA' if h >= r['umbral'] else 'BAJA'


def f_pct1(n, total):
    return '—' if not total else f'{n / total * 100:.1f} %'.replace('.', ',')


def texto_inhibicion(eps):
    """Una frase por vehículo con lo que pasó con el botón de inhibir en el turno."""
    veces = sum(ep['veces'] for ep in eps)
    frenos = sum(1 for ep in eps if ep['freno'])
    txt = f'Inhibió la regeneración con el botón {veces} {"vez" if veces == 1 else "veces"}'
    if frenos:
        txt += f'; frenó {frenos} regeneraci{"ón" if frenos == 1 else "ones"} en curso'
    ini = eps[0]['hollinInicio']
    mx = max((ep['hollinMax'] for ep in eps if ep['hollinMax'] is not None), default=None)
    if ini is not None and mx is not None and mx > ini:
        txt += f' y el hollín subió de {round(ini)} % a {round(mx)} %'
    if any(ep['lampara'] for ep in eps):
        txt += ', con la lámpara DPF encendida'
    return txt


def html_vehiculos(abortadas, no_realizadas, c, inh):
    """Una fila por vehículo con abortadas, sin regenerar o con el botón de inhibir; por prioridad y número de abortadas."""
    e = html.escape
    por_v = {}
    for v, s in abortadas:
        por_v.setdefault(v['id'], {'v': v, 'ses': [], 'sit': None, 'inh': []})['ses'].append(s)
    for v, _, sit in no_realizadas:
        por_v.setdefault(v['id'], {'v': v, 'ses': [], 'sit': None, 'inh': []})['sit'] = sit
    for v, ep in inh:
        por_v.setdefault(v['id'], {'v': v, 'ses': [], 'sit': None, 'inh': []})['inh'].append(ep)
    orden = [p for p, _ in PRIORIDADES]
    filas = []
    for d in sorted(por_v.values(), key=lambda d: (orden.index(prioridad(d['v']['r'], c)), -len(d['ses']), d['v']['nombre'])):
        v, r, ses = d['v'], d['v']['r'], sorted(d['ses'], key=lambda s: s['desde'])
        p = prioridad(r, c)
        # Una línea por regeneración (hora · duración · motivo · temperatura): un solo máximo por vehículo dejaba 486 °C
        # al lado de "el DPF no llegó a 450 °C" (1159, 11/12), y los motivos agrupados no casaban con las duraciones.
        lineas = []
        for s in ses:
            m = mayuscula(s['etiqueta'].split(' · ', 1)[-1])
            temp = '' if s['tempMax'] is None or s['resultado'] == 'SIN_CALENTAR' else f' · {round(s["tempMax"])} °C'
            lineas.append(f'{f_ms(s["desde"], "%H:%M")} · {f_dur(s["minutos"])} · {m}{temp}')
        filas.append(
            f'<tr><td><b style="color:{dict(PRIORIDADES)[p]}">{p}</b></td>'
            f'<td><b class="mv">{e(v["nombre"])}</b><br><span class="g">{e(v["marca"])}</span></td>'
            f'<td class="c"><b>{len(ses)}</b></td>'
            f'<td>{"<br>".join(e(x) for x in lineas)}'
            f'{"<br>" if lineas and d["sit"] else ""}{"<b>" + e(d["sit"]) + "</b>" if d["sit"] else ""}'
            f'{"<br>" if (lineas or d["sit"]) and d["inh"] else ""}'
            f'{"<b style=" + chr(34) + "color:#DC2626" + chr(34) + ">" + e(texto_inhibicion(d["inh"])) + "</b>" if d["inh"] else ""}</td>'
            f'<td class="c">{f_pct(r["hollin"])}<br><span class="g">umbral {r["umbral"]:g} %</span></td></tr>')
    if not filas:
        return '<p class="vacio">Ningún vehículo con novedad en el turno.</p>'
    return ('<table><tr><th>Prioridad</th><th>Móvil</th><th class="c">Abortadas</th>'
            '<th>Qué pasó (regeneraciones: hora · duración · motivo · temp. máx. DPF)</th><th class="c">Hollín al cierre</th>'
            '</tr>' + ''.join(filas) + '</table>'
            f'<p class="g">Prioridad según el hollín al generar el informe: <b>ALTA</b> desde {c["lamparaAprox"]} % (zona donde se enciende '
            'la lámpara), <b>MEDIA</b> sobre el umbral de su marca, <b>BAJA</b> por debajo, <b>SIN DATO</b> si no hay lectura de hollín.</p>')


def tipo_abortadas(n, automaticas):
    """Sin interruptor = la inició el motor (automática): no es una falta del conductor (pedido del usuario 11/12)."""
    manuales = n - automaticas
    if not manuales:
        return (f'las {n} abortadas fueron automáticas (las' if n > 1 else 'la abortada fue automática (la') + \
            ' inició el motor; no se usó el interruptor manual).'
    if not automaticas:
        return (f'las {n} abortadas fueron manuales' if n > 1 else 'la abortada fue manual') + ' (el conductor oprimió el interruptor).'
    return (f'de las {n} abortadas, {automaticas} fueron automáticas (las inició el motor) y {manuales} '
            f'manual{"es" if manuales > 1 else ""} (el conductor oprimió el interruptor).')


def lo_importante(conteo, abortadas, no_realizadas, inh, vehiculos_alta):
    """3-4 frases en lenguaje simple para la gerencia, solo con datos del turno."""
    T, ab = conteo['total'], conteo['NO_EFECTIVA']
    n_veh_ab = len({v['id'] for v, _ in abortadas})
    frases = []
    if not T:
        frases.append('No hubo regeneraciones en el turno.')
    else:
        f = f'Hubo {T} regeneraci{"ón" if T == 1 else "ones"}: {conteo["EFECTIVA"]} efectiva{"" if conteo["EFECTIVA"] == 1 else "s"} y {ab} abortada{"" if ab == 1 else "s"}'
        f += f' en {n_veh_ab} vehículo{"" if n_veh_ab == 1 else "s"}.' if ab else '.'
        if ab:
            f += ' ' + mayuscula(tipo_abortadas(ab, sum(1 for _, s in abortadas if not s['manual'])))
        frases.append(f)
    por_v = {}
    for v, ep in inh:
        por_v.setdefault(v['nombre'], []).append(ep)
    if por_v:
        frases += [f'{nombre}: {texto_inhibicion(eps)[0].lower()}{texto_inhibicion(eps)[1:]}.' for nombre, eps in sorted(por_v.items())]
    else:
        frases.append('No se usó el botón de inhibir la regeneración.')
    if no_realizadas:
        frases.append('Sin regenerar al cierre: ' + ', '.join(
            f'{v["nombre"]} ({"lámpara DPF encendida, " if r["lampara"] else ""}hollín {f_pct(r["hollin"])})' for v, r, _ in no_realizadas) + '.')
    if vehiculos_alta:
        frases.append('Hollín en zona de lámpara al cierre: ' + ', '.join(f'{v["nombre"]} ({f_pct(v["r"]["hollin"])})' for v in vehiculos_alta) + '.')
    return frases


def fila_inhibicion(v, ep):
    e = html.escape
    fin = 'seguía al cierre' if ep['hasta'] is None else ep['hasta'].astimezone(TZ).strftime('%H:%M')
    if ep['freno']:
        al_oprimir = '<b style="color:#DC2626">Frenó una regeneración en curso</b>'
    else:
        al_oprimir = 'Regeneración pedida (testigo en 2)' if ep['pedida'] else 'Sin regeneración en curso'
    return (f'<tr><td><b class="mv">{e(v["nombre"])}</b><br><span class="g">{e(v["marca"])}</span></td>'
            f'<td>{ep["desde"].astimezone(TZ):%d/%m %H:%M} – {fin}</td>'
            f'<td class="c">{ep["veces"]}</td><td>{f_dur(ep["minutos"])}</td><td>{al_oprimir}</td>'
            f'<td>{f_pct(ep["hollinInicio"])} → {f_pct(ep["hollinMax"])} <span class="g">(umbral {v["r"]["umbral"]:g} %)</span></td>'
            f'<td>{"Encendida" if ep["lampara"] else "Apagada"}</td></tr>')


def fechas_turno(desde, hasta):
    """Solo fechas, sin horas (pedido del usuario 16/12): una si el turno cae en un solo día."""
    d, h = f'{desde:%d/%m/%Y}', f'{hasta:%d/%m/%Y}'
    return d if d == h else f'{d} – {h}'


def armar_html(desde, hasta, turno, generado, abortadas, no_realizadas, sin_dato, conteo, n_veh, criterios, inh, vehiculos_eval):
    e = html.escape
    n_veh_inh = len({v['id'] for v, _ in inh})
    n_freno = sum(1 for _, ep in inh if ep['freno'])
    T = conteo['total']
    n_veh_ab = len({v['id'] for v, _ in abortadas})
    resumen = [
        ('Regeneraciones en el turno', T, f_pct1(T, T), '', 'Regeneraciones que empezaron en el turno.'),
        ('Efectivas', conteo['EFECTIVA'], f_pct1(conteo['EFECTIVA'], T), '#16A34A',
         f'El hollín bajó {criterios["caidaMin"]} puntos o más y el filtro llegó a {criterios["tEfectiva"]} °C.'),
        ('Abortadas (no efectivas)', conteo['NO_EFECTIVA'], f_pct1(conteo['NO_EFECTIVA'], T), '#DC2626',
         f'En {n_veh_ab} vehículo{"s" if n_veh_ab != 1 else ""}. Detalle en la sección 2 y en el anexo B.'),
        ('Sin confirmar o en curso', conteo['otras'], f_pct1(conteo['otras'], T), '',
         'El hollín bajó pero sin dato de temperatura, no hubo hollín para medir, o seguía regenerando al generar el informe.'),
        ('Vehículos sin regenerar al cierre', len(no_realizadas), '—', '#D97706' if no_realizadas else '#16A34A',
         'Lámpara DPF encendida sin regenerar, o hollín sobre el umbral sin regeneraciones en el turno. Detalle en el anexo C.'),
        ('Inhibiciones desde el botón', len(inh), '—', '#DC2626' if n_freno else '#D97706' if inh else '#16A34A',
         (f'En {n_veh_inh} vehículo{"s" if n_veh_inh != 1 else ""}; {n_freno} frenaron una regeneración en curso. Detalle en el anexo A.'
          if inh else 'No se activó el botón de inhibir la regeneración en el turno.')),
    ]
    filas_r = ''.join(f'<tr><td><b>{e(t)}</b></td><td class="c"><b style="font-size:13px;color:{col or "#1E293B"}">{n}</b></td>'
                      f'<td class="c">{p}</td><td>{e(txt)}</td></tr>' for t, n, p, col, txt in resumen
                      if n or t != 'Sin confirmar o en curso')
    filas_a = ''.join(
        f'<tr><td><b class="mv">{e(v["nombre"])}</b><br><span class="g">{e(v["marca"])}</span></td><td>{f_ms(s["desde"])}</td>'
        f'<td>{f_dur(s["minutos"])}</td><td>{e(mayuscula(s["etiqueta"].split(" · ", 1)[-1]))}</td>'
        f'<td>{f_pct(s["hollinAntes"])} → {f_pct(s["hollinMin"])}</td>'
        f'<td>{"—" if s["tempMax"] is None else str(round(s["tempMax"])) + " °C"}</td><td>{"Sí" if s["manual"] else "No"}</td></tr>'
        for v, s in sorted(abortadas, key=lambda x: (x[0]['nombre'], x[1]['desde'])))
    filas_n = ''.join(
        f'<tr><td><b class="mv">{e(v["nombre"])}</b><br><span class="g">{e(v["marca"])}</span></td><td>{e(sit)}</td>'
        f'<td>{f_ms(r["lampara"]["desde"]) if r["lampara"] else "—"}</td>'
        f'<td>{(str(round(r["lampara"]["horasMotor"], 1)).replace(".", ",") + " h") if r["lampara"] else "—"}</td>'
        f'<td>{f_pct(r["hollin"])} <span class="g">(umbral {r["umbral"]:g} %)</span></td></tr>'
        for v, r, sit in no_realizadas)
    filas_i = ''.join(fila_inhibicion(v, ep) for v, ep in sorted(inh, key=lambda x: (x[0]['nombre'], x[1]['desde'])))
    vacio = '<p class="vacio">Ninguna en el turno.</p>'
    ids_nr = {v['id'] for v, _, _ in no_realizadas}
    ids_con_novedad = {v['id'] for v, _ in abortadas} | {v['id'] for v, _ in inh}
    alta = [v for v in vehiculos_eval if v['id'] in ids_con_novedad and v['id'] not in ids_nr
            and prioridad(v['r'], criterios) == 'ALTA']
    importante = ''.join(f'<li>{e(x)}</li>' for x in lo_importante(conteo, abortadas, no_realizadas, inh, alta))
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
body {{ font-family: Arial, Helvetica, sans-serif; color: #1E293B; font-size: 11px; }}
.cinta {{ color: #0284C7; font-size: 10px; font-weight: 700; letter-spacing: 0.08em; }}
h1 {{ font-size: 21px; margin: 2px 0 0; }} .sub {{ color: #334155; margin: 5px 0 0; padding-bottom: 8px; border-bottom: 3px solid #0F172A; }}
h2 {{ font-size: 13px; margin: 18px 0 6px; padding-bottom: 4px; border-bottom: 1px solid #CBD5E1; text-transform: uppercase; letter-spacing: 0.03em; }}
.g {{ color: #64748B; font-size: 9.5px; }} .c {{ text-align: center; }} .mv, .c .g {{ white-space: nowrap; }}
tr {{ page-break-inside: avoid; }}
table {{ width: 100%; border-collapse: collapse; }} th {{ text-align: left; background: #0F172A; color: #FFFFFF; padding: 6px; font-size: 10px; }}
td {{ padding: 6px; border: 1px solid #E2E8F0; vertical-align: top; }} .vacio {{ color: #64748B; font-style: italic; }}
.importante {{ margin: 12px 0 4px; padding: 10px 14px; background: #FEF2F2; border-left: 5px solid #DC2626; font-size: 12px; line-height: 1.55; }}
.importante ul {{ margin: 4px 0 0; padding-left: 18px; }} .importante b.t {{ font-size: 12.5px; }}
.anexo {{ page-break-before: always; }}
.criterios {{ font-size: 10px; line-height: 1.5; color: #334155; }}
.criterios h3 {{ font-size: 11.5px; margin: 12px 0 4px; color: #1E293B; }} .criterios p, .criterios ul {{ margin: 4px 0; }}
.criterios ul {{ padding-left: 18px; }} .criterios li {{ margin-bottom: 4px; }}
.motivos {{ margin: 6px 0; }} .motivos td:first-child {{ width: 34%; }} .col {{ color: #475569; }}
</style></head><body>
<div class="cinta">SEGUIMIENTO DE FLOTA · TELEMETRÍA GEOTAB</div>
<h1>Informe de Regeneraciones DPF – {CIUDAD}</h1>
<p class="sub"><b>Turno:</b> {turno.capitalize()} ({fechas_turno(desde, hasta)})</p>

<div class="importante"><b class="t">Lo importante del turno</b><ul>{importante}</ul></div>

<h2>1. Resumen del turno</h2>
<table><tr><th>Indicador</th><th class="c">Cantidad</th><th class="c">Proporción</th><th>Qué significa</th></tr>{filas_r}</table>

<h2>2. Vehículos con novedad</h2>
{html_vehiculos(abortadas, no_realizadas, criterios, inh)}

<div class="anexo">
<h2>Anexo A. Inhibiciones desde el botón ({len(inh)})</h2>
{'<table><tr><th>Móvil</th><th>Inicio – fin</th><th class="c">Veces</th><th>Tiempo inhibido</th><th>Al oprimirlo</th><th>Hollín inicio → máx.</th><th>Lámpara DPF</th></tr>' + filas_i + '</table>' if inh else '<p class="vacio">No se usó el botón de inhibir en el turno.</p>'}

<h2>Anexo B. Detalle de cada regeneración abortada ({len(abortadas)})</h2>
{'<table><tr><th>Móvil</th><th>Inicio</th><th>Duración</th><th>Motivo</th><th>Hollín antes → mínimo</th><th>Temp. máx. DPF</th><th>Interruptor manual</th></tr>' + filas_a + '</table>' if abortadas else vacio}

<h2>Anexo C. Vehículos sin regenerar al cierre ({len(no_realizadas)})</h2>
{'<table><tr><th>Móvil</th><th>Situación</th><th>Lámpara encendida desde</th><th>Horas de motor con lámpara</th><th>Hollín al cierre</th></tr>' + filas_n + '</table>' if no_realizadas else vacio}
</div>
{html_criterios(criterios)}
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
    ap = argparse.ArgumentParser(description='Informe de turno: regeneraciones DPF abortadas y no realizadas (Bogotá).')
    ap.add_argument('--telegram', action='store_true', help='Mandar el PDF por el bot de Telegram.')
    ap.add_argument('--auto', action='store_true', help='Una vez por turno, en las 4 h siguientes al cierre (para el bot).')
    ap.add_argument('--al', help='Armar el informe como si fuera esta hora de Bogotá, "AAAA-MM-DD HH:MM" (ejemplos; no envía).')
    args = ap.parse_args()
    _probar_turnos()
    _probar_inhibiciones()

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
    ruta = CARPETA_REPO / 'reportes' / f'Regeneraciones_DPF_Bogota_turno_{turno}_{hasta:%Y%m%d_%H%M}.pdf'
    ruta.parent.mkdir(parents=True, exist_ok=True)
    resumen = {}

    def html_de(res):
        ab, nr, sd, conteo = clasificar(vehiculos, res)
        resumen.update(ab=len(ab), nr=len(nr), sd=len(sd), total=conteo['total'])
        inh = [(v, ep) for v in vehiculos if 'r' in v for ep in inhibiciones(v.get('filas', {}), desde, hasta)]
        resumen.update(inh=len(inh))
        return armar_html(desde, hasta, turno, ahora.astimezone(TZ), ab, nr, sd, conteo, len(vehiculos), res['criterios'], inh,
                          [v for v in vehiculos if v['nombre'] not in sd])

    evaluar_y_pdf(entrada, html_de, ruta)
    print(f'{ruta.name}: {resumen["ab"]} abortadas, {resumen["nr"]} no realizadas, {resumen["inh"]} inhibiciones, {resumen["total"]} regeneraciones en el turno, '
          f'{resumen["sd"]} vehículos sin datos.')
    if not args.auto:
        try:
            shutil.copyfile(ruta, pathlib.Path.home() / 'Downloads' / ruta.name)
            print('Copia en Descargas.')
        except OSError as e:
            print(f'(no se pudo copiar a Descargas: {e})')
    if args.telegram:
        caption = (f'Regeneraciones DPF Bogotá · turno de {turno} ({desde:%d/%m %H:%M} a {hasta:%d/%m %H:%M}): '
                   f'{resumen["ab"]} abortadas, {resumen["nr"]} no realizadas, {resumen["inh"]} inhibiciones desde el botón. Para reenviar a Mantenimiento y Operaciones.')
        if enviar_pdf(ruta, caption):
            RUTA_ESTADO.write_text(json.dumps({'ultimo': clave}), encoding='utf-8')
            print('Telegram: enviado.')
        else:
            print('*** Telegram: no se pudo enviar; se reintenta en la siguiente corrida ***')
    rrc.avisar_github(True)


if __name__ == '__main__':
    main()
