"""
informe_taller_dpf.py -- caso de postratamiento (DOC/DPF) de un móvil para el taller
====================================================================================

Pedido 2026-12-05 (caso 1148): llevar al taller los datos de un vehículo que regenera
mucho más que sus pares. Es un informe para terceros: solo datos y observaciones,
sin recomendaciones (ver memoria "informes sin recomendaciones").

Contenido:
  - regeneraciones por día (testigo de regeneración en 1, tramos unidos con cortes de
    15 min o menos, igual que el add-in Seguimiento DPF) y horas por día con la
    regeneración pedida sin ejecutar (testigo en 2);
  - hollín máximo por día;
  - códigos de falla del motor (J1939) con SPN, FMI, veces, primera y última fecha,
    separando los del postratamiento;
  - cada regeneración: duración, hollín antes y después, motor apagado o interruptor
    manual en medio;
  - comparación con vehículos pares (misma marca), mismas reglas.

Uso:
    python informe_taller_dpf.py --movil 1148 --dias 90 --pares 1149 1157
    python informe_taller_dpf.py --autoprueba
Salida: reportes/taller_dpf_<movil>_<fecha>.html y .xlsx (+ copia en Descargas)
"""
import argparse
import html
import pathlib
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone

import pandas as pd

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import geotab_comun as gc  # noqa: E402
import calcular_ralenti_real_geotab as rr  # noqa: E402
from detectar_regeneracion_dpf import limpiar_lecturas_hollin  # noqa: E402
from informe_ralenti_vehiculo import f, barras_svg  # noqa: E402

TZ = timezone(timedelta(hours=-5))
REGEN, HOLLIN, INTER, IGN = 'a2MenjAEB90iHUfy6X1oc2A', 'aYtF4cSGobUSRCKo8yfjyIg', 'aXfHYX0HFtUaOOr_scNuSsg', 'DiagnosticIgnitionId'
UNIR = pd.Timedelta('15min')            # misma regla que sesionesHistorial del Seguimiento DPF
SIN_LECTURAS = pd.Timedelta('90min')    # tope por lectura del testigo (REGEN_SIN_LECTURAS_MIN del add-in)
DESPUES = pd.Timedelta('90min')         # primera lectura de hollín tras el fin (llega cada ~30 min)
ANTES = pd.Timedelta('6h')
PATRON_ESCAPE = re.compile(r'postratamiento|part[ií]culas|catalizador|\bSCR\b|\bDPF\b|\bDOC\b|\bEGR\b|recirculaci|'
                           r'regeneraci|NOx|escape di[eé]sel|urea|hollín|holl[ií]n', re.I)
RAIZ = pathlib.Path(__file__).resolve().parent.parent


def serie(api, did, dev_id, desde, hasta):
    return sorted((pd.Timestamp(t), v) for t, v in rr._muestras_statusdata(api, did, dev_id, desde, hasta))


def tramos(regen, valor, fin_total):
    """[[ini, fin]] del testigo en `valor`; cada lectura dura hasta la siguiente (tope SIN_LECTURAS)
    y los tramos separados por UNIR o menos se juntan."""
    out = []
    for i, (t, v) in enumerate(regen):
        if v != valor:
            continue
        sig = regen[i + 1][0] if i + 1 < len(regen) else fin_total
        fin = min(sig, t + SIN_LECTURAS)
        if out and t - out[-1][1] <= UNIR:
            out[-1][1] = max(out[-1][1], fin)
        else:
            out.append([t, fin])
    return out


def horas_por_dia(tramos_, dias):
    """Horas de cada tramo repartidas por día de Bogotá."""
    h = pd.Series(0.0, index=dias)
    for ini, fin in tramos_:
        t = ini
        while t < fin:
            d = t.tz_convert(TZ).normalize()
            corte = min(fin, d + pd.Timedelta('1D'))
            if d in h.index:
                h[d] += (corte - t).total_seconds() / 3600
            t = corte
    return h


def regeneraciones(api, dev_id, desde, hasta):
    regen = serie(api, REGEN, dev_id, desde, hasta)
    hol = limpiar_lecturas_hollin(serie(api, HOLLIN, dev_id, desde - ANTES, hasta))
    inter = serie(api, INTER, dev_id, desde, hasta)
    ign = serie(api, IGN, dev_id, desde, hasta)
    filas = []
    for ini, fin in tramos(regen, 1, hasta):
        antes = [v for t, v in hol if ini - ANTES <= t <= ini]
        desp = [v for t, v in hol if fin <= t <= fin + DESPUES]
        filas.append({
            'inicio': ini, 'fin': fin, 'min': (fin - ini).total_seconds() / 60,
            'antes': antes[-1] if antes else None, 'despues': desp[0] if desp else None,
            'apagado': any(v == 0 for t, v in ign if ini <= t < fin),
            'manual': any(v > 0 for t, v in inter if ini - pd.Timedelta('30min') <= t <= fin),
        })
    reg = pd.DataFrame(filas, columns=['inicio', 'fin', 'min', 'antes', 'despues', 'apagado', 'manual'])
    return reg, tramos(regen, 2, hasta), hol, [t for t, _ in regen]


def resumen_regen(reg, pedida, dias):
    con = reg.dropna(subset=['antes', 'despues'])
    inicios = reg.inicio.sort_values()
    return {
        'n': len(reg), 'por_semana': len(reg) / dias * 7,
        'cada_h': inicios.diff().dt.total_seconds().median() / 3600 if len(reg) > 1 else None,
        'dur_med': reg['min'].median() if len(reg) else None,
        'antes_med': con.antes.median() if len(con) else None, 'despues_med': con.despues.median() if len(con) else None,
        'baja10_pct': ((con.antes - con.despues) >= 10).mean() * 100 if len(con) else None, 'con_hollin': len(con),
        'h_pedida': sum((b - a).total_seconds() for a, b in pedida) / 3600,
    }


def codigos(api, dev_id, desde, hasta):
    fd = api.get('FaultData', search={'deviceSearch': {'id': dev_id}, 'fromDate': desde, 'toDate': hasta})
    if len(fd) >= 50000:
        print('  OJO: FaultData llegó al tope de 50.000; la tabla de códigos puede estar incompleta')
    ref = lambda x: x.get('id') if isinstance(x, dict) else x  # noqa: E731
    # solo la ECU del motor y el postratamiento: transmisión, frenos, carrocería y el GO traen códigos ajenos al caso
    df = pd.DataFrame([(pd.Timestamp(r['dateTime']), ref(r.get('diagnostic')), ref(r.get('failureMode')), r.get('faultState'))
                       for r in fd if re.search('Engine|Aftertreatment', ref(r.get('controller')) or '')],
                      columns=['t', 'diag', 'fm', 'estado'])
    if df.empty:
        return pd.DataFrame(columns=['spn', 'fmi', 'nombre', 'modo', 'veces', 'primera', 'ultima', 'escape'])
    ids = [x for x in df.diag.unique() if x]
    diags = {}
    for i in range(0, len(ids), 50):
        for r in api.multi_call([('Get', {'typeName': 'Diagnostic', 'search': {'id': x}}) for x in ids[i:i + 50]]):
            if r:
                diags[r[0]['id']] = r[0]
    modos = {}
    for m in [x for x in df.fm.unique() if x]:
        try:
            r = api.get('FailureMode', search={'id': m})
            modos[m] = (r[0].get('code'), r[0].get('name')) if r else (None, None)
        except Exception:  # sin el modo la tabla sale con el SPN solo
            modos[m] = (None, None)
    df = df[df.diag.map(lambda d: (diags.get(d) or {}).get('diagnosticType') == 'SuspectParameter')]
    df = df[df.estado != 'None']   # 'None' = la falla se apagó; contamos las veces que se reporta
    df = df.assign(spn=df.diag.map(lambda d: diags[d].get('code')), nombre=df.diag.map(lambda d: diags[d].get('name')),
                   fmi=df.fm.map(lambda m: modos.get(m, (None, None))[0]), modo=df.fm.map(lambda m: modos.get(m, (None, None))[1]))
    g = (df.groupby(['spn', 'fmi', 'nombre', 'modo'], dropna=False)
           .agg(veces=('t', 'size'), primera=('t', 'min'), ultima=('t', 'max')).reset_index())
    g['escape'] = g.nombre.fillna('').str.contains(PATRON_ESCAPE)
    return g.sort_values('primera')


def ultimo_valor(api, did, dev_id, hasta):
    try:
        r = api.get('StatusData', search={'diagnosticSearch': {'id': did}, 'deviceSearch': {'id': dev_id},
                                          'fromDate': hasta - timedelta(days=7), 'toDate': hasta})
        return max(r, key=lambda x: x['dateTime'])['data'] if r else None
    except Exception:
        return None


def buscar_device(devs, movil):
    dev = next((d for d in devs if d['name'].split('-')[0] == movil), None)
    if not dev:
        sys.exit(f'No encontré el móvil {movil}')
    return dev


def fecha(t, fmt='%d-%m-%Y'):
    return '—' if t is None or pd.isna(t) else pd.Timestamp(t).tz_convert(TZ).strftime(fmt)


def tabla_codigos(g):
    if g.empty:
        return '<p class="sub">Sin códigos en el período.</p>'
    filas = ''.join(
        f'<tr><td class="n">{html.escape(str(r.spn))}</td><td class="n">{"—" if pd.isna(r.fmi) else int(r.fmi)}</td>'
        f'<td>{html.escape(str(r.nombre))}<br><small>{"" if pd.isna(r.modo) else html.escape(str(r.modo))}</small></td>'
        f'<td class="n">{r.veces}</td><td>{fecha(r.primera, "%d-%m-%Y %H:%M")}</td><td>{fecha(r.ultima, "%d-%m-%Y %H:%M")}</td></tr>'
        for r in g.itertuples())
    return ('<table><thead><tr><th class="n">SPN</th><th class="n">FMI</th><th>Descripción (Geotab)</th>'
            f'<th class="n">Veces</th><th>Primera</th><th>Última</th></tr></thead><tbody>{filas}</tbody></table>')


def generar_html(dev, desde, hasta, dias, reg, res, por_dia, pedida_dia, hol_dia, cod, pares, odo, horas_motor, semanas):
    et = [d.strftime('%d-%m') for d in por_dia.index]
    nombre = html.escape(dev['name'])
    vin = html.escape(dev.get('vehicleIdentificationNumber') or '—')
    obs = []
    for p in pares:
        obs.append(f'{html.escape(p["nombre"])}: {p["res"]["n"]} regeneraciones en el mismo período '
                   f'({f(p["res"]["por_semana"])} por semana) y {f(p["res"]["h_pedida"])} h con la regeneración pedida sin ejecutar.')
    esc = cod[cod.escape]
    if len(esc):
        primero = esc.iloc[0]
        obs.append(f'Primer código del postratamiento en el período: SPN {primero.spn}'
                   f'{"" if pd.isna(primero.fmi) else f" FMI {int(primero.fmi)}"} ({html.escape(str(primero.nombre))}), el {fecha(primero.primera)}.')

    filas_reg = ''.join(
        f'<tr><td>{fecha(r.inicio, "%d-%m-%Y %H:%M")}</td><td class="n">{f(r.min)}</td><td class="n">{f(r.antes, " %")} → {f(r.despues, " %")}</td>'
        f'<td>{"sí" if r.apagado else "no"}</td><td>{"sí" if r.manual else "no"}</td></tr>'
        for r in reg.sort_values('inicio', ascending=False).itertuples())
    filas_pares = ''.join(
        f'<tr><td>{html.escape(p["nombre"])}</td><td class="n">{p["res"]["n"]}</td><td class="n">{f(p["res"]["por_semana"])}</td>'
        f'<td class="n">{f(p["res"]["cada_h"], " h")}</td><td class="n">{f(p["res"]["dur_med"], " min")}</td>'
        f'<td class="n">{f(p["res"]["antes_med"], " %")} → {f(p["res"]["despues_med"], " %")}</td>'
        f'<td class="n">{f(p["res"]["h_pedida"], " h")}</td></tr>'
        for p in [{'nombre': dev['name'], 'res': res}] + pares)
    return f'''<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Postratamiento (DOC/DPF) · {nombre}</title>
<style>
body{{font-family:Segoe UI,Arial,sans-serif;margin:0;background:#f4f5f8;color:#1d2230}}
main{{max-width:1100px;margin:auto;padding:24px}} h1{{margin:0 0 4px;font-size:24px}} h2{{font-size:17px;margin:28px 0 8px}}
.sub{{color:#5b6170;font-size:13px}} .kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:18px}}
.kpi{{background:#fff;border-radius:10px;padding:14px;border-left:4px solid #2a6fdb}} .kpi b{{display:block;font-size:24px;margin-top:4px}}
.kpi span{{font-size:12px;color:#5b6170}} .caja{{background:#fff;border-radius:10px;padding:14px}}
table{{border-collapse:collapse;width:100%;background:#fff;font-size:12.5px}} th,td{{padding:6px 8px;border-bottom:1px solid #e6e8ee;text-align:left;vertical-align:top}}
th{{background:#eef0f5}} .n{{text-align:right;white-space:nowrap}} .scroll{{max-height:520px;overflow:auto}}
@page{{size:A4;margin:10mm}} @media print{{body{{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}} main{{padding:0}} .kpi,.caja{{border:1px solid #e6e8ee}} tr,.kpi,.caja{{break-inside:avoid}} .scroll{{max-height:none}}}}
ul{{font-size:13.5px;color:#3a4050;line-height:1.55}}
</style></head><body><main>
<h1>Postratamiento (DOC/DPF) · {nombre}</h1>
<div class="sub">VIN {vin} · {desde.astimezone(TZ):%d-%m-%Y} a {hasta.astimezone(TZ):%d-%m-%Y} ({dias} días) · odómetro {f(odo / 1000 if odo else None, " km")} ·
horas de motor {f(horas_motor / 3600 if horas_motor else None, " h")} · generado {datetime.now(TZ):%d-%m-%Y %H:%M} · fuente: Geotab</div>
<div class="kpis">
<div class="kpi"><span>Regeneraciones en el período</span><b>{res["n"]}</b><span>{f(res["por_semana"])} por semana</span></div>
<div class="kpi"><span>Tiempo entre regeneraciones (mediana)</span><b>{f(res["cada_h"], " h")}</b><span>entre inicios</span></div>
<div class="kpi"><span>Duración (mediana)</span><b>{f(res["dur_med"], " min")}</b><span>testigo de regeneración encendido</span></div>
<div class="kpi"><span>Hollín antes → después (mediana)</span><b>{f(res["antes_med"], " %")} → {f(res["despues_med"], " %")}</b>
<span>{f(res["baja10_pct"], " %")} baja 10 puntos o más ({res["con_hollin"]} con lectura)</span></div>
<div class="kpi" style="border-color:#c0392b"><span>Regeneración pedida sin ejecutar</span><b>{f(res["h_pedida"], " h")}</b><span>testigo en 2</span></div>
<div class="kpi" style="border-color:#c0392b"><span>Códigos del postratamiento</span><b>{len(esc)}</b><span>{int(esc.veces.sum()) if len(esc) else 0} reportes</span></div>
</div>

<h2>Observaciones</h2><ul>{"".join(f"<li>{o}</li>" for o in obs)}</ul>

<h2>Por semana</h2>
<table style="max-width:640px"><thead><tr><th>Semana (lunes)</th><th class="n">Regeneraciones</th><th class="n">Horas pedida<br>sin ejecutar</th>
<th class="n">Lecturas del testigo<br>(cobertura)</th></tr></thead><tbody>{"".join(
    f'<tr><td>{d:%d-%m-%Y}</td><td class="n">{int(r.reg)}</td><td class="n">{f(r.ped)}</td><td class="n">{int(r.lect)}</td></tr>'
    for d, r in semanas.iterrows())}</tbody></table>

<h2>Regeneraciones por día</h2><div class="caja">{barras_svg([float(v) for v in por_dia], et, '', '#2a6fdb')}</div>
<h2>Horas por día con la regeneración pedida sin ejecutar (testigo en 2)</h2><div class="caja">{barras_svg([float(v) for v in pedida_dia], et, ' h', '#c0392b')}</div>
<h2>Hollín máximo por día (%)</h2><div class="caja">{barras_svg(hol_dia, et, ' %', '#8a5a00')}</div>

<h2>Comparación con vehículos de la misma marca (mismo período y mismas reglas)</h2>
<table><thead><tr><th>Vehículo</th><th class="n">Regeneraciones</th><th class="n">Por semana</th><th class="n">Tiempo entre<br>regeneraciones</th>
<th class="n">Duración<br>mediana</th><th class="n">Hollín antes → después<br>(mediana)</th><th class="n">Pedida sin<br>ejecutar</th></tr></thead><tbody>{filas_pares}</tbody></table>

<h2>Códigos de falla del postratamiento</h2>{tabla_codigos(esc)}
<h2>Otros códigos de la ECU del motor</h2>{tabla_codigos(cod[~cod.escape])}

<h2>Cada regeneración (más recientes primero)</h2>
<div class="scroll"><table><thead><tr><th>Inicio</th><th class="n">Minutos</th><th class="n">Hollín antes → después</th>
<th>Motor apagado en medio</th><th>Interruptor manual</th></tr></thead><tbody>{filas_reg}</tbody></table></div>

<h2>Cómo se calcula</h2><ul>
<li>Regeneración = tramo con el testigo de regeneración de la ECU en 1 (regenerando). Tramos separados por 15 min o menos se cuentan como uno. Cada lectura cuenta hasta la siguiente, con un máximo de 90 min si el testigo deja de reportar.</li>
<li>Regeneración pedida sin ejecutar = tiempo con el mismo testigo en 2, con las mismas reglas.</li>
<li>Hollín antes = última lectura de las 6 h previas al inicio; después = primera lectura de los 90 min siguientes al fin. Se descartan las lecturas en el techo del sensor (199 % o más) y las subidas de 40 puntos o más en 5 min o menos. Donde no hay lectura se muestra "—".</li>
<li>Códigos = FaultData J1939 (SPN/FMI) que reportan la ECU del motor y la del postratamiento (no se incluyen transmisión, frenos, carrocería ni el equipo GPS); descripción tal como la da Geotab. "Veces" cuenta los reportes de la falla activa o pendiente, no los de borrado. Los del postratamiento se separan por el nombre (DPF, DOC, SCR, EGR, NOx, urea, regeneración, hollín).</li>
<li>Días en hora de Bogotá.</li>
</ul></main></body></html>'''


def exportar_excel(reg, cod, por_dia, pedida_dia, hol_dia, ruta):
    x = reg.copy()
    for c in ('inicio', 'fin'):
        x[c] = x[c].dt.tz_convert(TZ).dt.tz_localize(None)
    c = cod.copy()
    for col in ('primera', 'ultima'):
        c[col] = c[col].dt.tz_convert(TZ).dt.tz_localize(None)
    d = pd.DataFrame({'Día': por_dia.index.tz_localize(None), 'Regeneraciones': por_dia.values,
                      'Horas pedida sin ejecutar': pedida_dia.round(2).values, 'Hollín máximo %': hol_dia})
    with pd.ExcelWriter(ruta) as w:
        x[['min', 'antes', 'despues']] = x[['min', 'antes', 'despues']].round(1)
        x.rename(columns={'inicio': 'Inicio', 'fin': 'Fin', 'min': 'Minutos', 'antes': 'Hollín antes %',
                                   'despues': 'Hollín después %', 'apagado': 'Motor apagado en medio',
                                   'manual': 'Interruptor manual'}).to_excel(w, sheet_name='Regeneraciones', index=False)
        c.rename(columns={'spn': 'SPN', 'fmi': 'FMI', 'nombre': 'Descripción', 'modo': 'Modo de falla', 'veces': 'Veces',
                          'primera': 'Primera', 'ultima': 'Última', 'escape': 'Postratamiento'}).to_excel(w, sheet_name='Códigos', index=False)
        d.to_excel(w, sheet_name='Por día', index=False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--movil')
    ap.add_argument('--dias', type=int, default=90)
    ap.add_argument('--pares', nargs='*', default=[])
    ap.add_argument('--autoprueba', action='store_true')
    a = ap.parse_args()
    if a.autoprueba:
        return _autoprueba()
    api = gc.conectar_geotab()
    hasta = datetime.now(timezone.utc)
    desde = hasta - timedelta(days=a.dias)
    devs = api.get('Device')
    dev = buscar_device(devs, a.movil)
    print(f'{dev["name"]}: regeneraciones…')
    reg, pedida, hol, lect = regeneraciones(api, dev['id'], desde, hasta)
    if not lect:
        sys.exit('El móvil no reporta el testigo de regeneración en el período.')
    res = resumen_regen(reg, pedida, a.dias)
    dias = pd.date_range(pd.Timestamp(desde).tz_convert(TZ).normalize(), pd.Timestamp(hasta).tz_convert(TZ).normalize(), freq='D')
    por_dia = reg.inicio.dt.tz_convert(TZ).dt.normalize().value_counts().reindex(dias, fill_value=0)
    pedida_dia = horas_por_dia(pedida, dias)
    h = pd.Series({t: v for t, v in hol if t >= pd.Timestamp(desde)}, dtype=float)
    hmax = h.groupby(h.index.tz_convert(TZ).normalize()).max().reindex(dias) if len(h) else pd.Series(index=dias, dtype=float)
    lect_dia = pd.Series(pd.DatetimeIndex(lect).tz_convert(TZ).normalize()).value_counts().reindex(dias, fill_value=0)
    semanas = pd.DataFrame({'reg': por_dia, 'ped': pedida_dia, 'lect': lect_dia}).resample('W-MON', label='left', closed='left').sum()
    hol_dia = [None if pd.isna(v) else float(v) for v in hmax]
    print('  códigos…')
    cod = codigos(api, dev['id'], desde, hasta)
    odo, horas_motor = ultimo_valor(api, 'DiagnosticOdometerId', dev['id'], hasta), ultimo_valor(api, 'DiagnosticEngineHoursId', dev['id'], hasta)
    pares = []
    for m in a.pares:
        p = buscar_device(devs, m)
        print(f'{p["name"]}: regeneraciones…')
        preg, pped, _, _ = regeneraciones(api, p['id'], desde, hasta)
        pares.append({'nombre': p['name'], 'res': resumen_regen(preg, pped, a.dias)})
    base = RAIZ / 'reportes' / f'taller_dpf_{a.movil}_{datetime.now(TZ):%Y%m%d}'
    base.with_suffix('.html').write_text(
        generar_html(dev, desde, hasta, a.dias, reg, res, por_dia, pedida_dia, hol_dia, cod, pares, odo, horas_motor, semanas), encoding='utf-8')
    exportar_excel(reg, cod, por_dia, pedida_dia, hol_dia, base.with_suffix('.xlsx'))
    for ext in ('.html', '.xlsx'):
        shutil.copy(base.with_suffix(ext), pathlib.Path.home() / 'Downloads' / base.with_suffix(ext).name)
    print(f'Listo: {base}.html / .xlsx (copia en Descargas)')
    print(f'  {res["n"]} regeneraciones, cada {f(res["cada_h"])} h; pedida sin ejecutar {f(res["h_pedida"])} h;'
          f' {int(cod.escape.sum())} códigos del postratamiento')


def _autoprueba():
    t0 = pd.Timestamp('2026-12-01 10:00', tz='UTC')
    m = lambda x: t0 + pd.Timedelta(minutes=x)  # noqa: E731
    lect = [(m(0), 1), (m(10), 1), (m(20), 0), (m(30), 1), (m(40), 0), (m(200), 2), (m(500), 0)]
    tr = tramos(lect, 1, m(600))
    assert [(a, b) for a, b in tr] == [(m(0), m(40))], tr          # corte de 10 min se une
    tr2 = tramos(lect, 2, m(600))
    assert tr2 == [[m(200), m(290)]], tr2                           # testigo mudo: tope de 90 min
    dias = pd.date_range('2026-11-30', '2026-12-02', freq='D', tz=TZ)
    h = horas_por_dia([[pd.Timestamp('2026-12-01 04:00', tz='UTC'), pd.Timestamp('2026-12-01 07:00', tz='UTC')]], dias)
    assert round(h.iloc[0], 2) == 1 and round(h.iloc[1], 2) == 2, h  # 23:00-02:00 Bogotá se reparte en dos días
    assert PATRON_ESCAPE.search('Filtro de partículas diésel') and not PATRON_ESCAPE.search('Nivel de refrigerante')
    print('autoprueba OK')


if __name__ == '__main__':
    main()
