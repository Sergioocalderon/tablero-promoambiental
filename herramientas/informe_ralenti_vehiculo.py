"""
informe_ralenti_vehiculo.py -- ralentí FUERA de la base de un vehículo, con la
temperatura (motor, escape/DPF, SCR), el NOx y el hollín de cada episodio
==============================================================================

Pedido 2026-12-02 (caso 1148): investigar por qué los carros se saturan de hollín
tan rápido. El informe responde, por episodio de ralentí fuera de base:
  - cuándo, cuánto duró y dónde fue (dirección de Geotab);
  - temperaturas: refrigerante, entrada del DPF y salida del SCR;
  - NOx de entrada/salida y % de reducción del SCR en ese momento;
  - hollín al empezar y al terminar.
Más un resumen diario (horas de ralentí fuera/dentro de base vs. hollín máximo).

Ralentí = misma definición de la regla "Ralentí Excesivo Sin PTO" (velocidad
GPS < 1 km/h, ignición encendida, PTO no enganchado), reconstruida con
calcular_ralenti_real_geotab.calcular_intervalos_ralenti.
Base = cualquier zona de Geotab de tipo base (ZoneType 'b432').

Datos faltantes se muestran como faltantes (sin interpolar). Como Geotab guarda
las señales "al cambiar", el valor vigente al iniciar el episodio es la última
lectura previa (máximo 30 min antes); se dice así en el método del informe.

Uso:
    python informe_ralenti_vehiculo.py --movil 1148 --dias 60
    python informe_ralenti_vehiculo.py --movil 1148 --dias 60 --min-minutos 10
Salida: reportes/ralenti_<movil>_<fecha>.html y .xlsx (+ copia en Descargas)
"""
import argparse
import html
import json
import pathlib
import shutil
import sys
from datetime import datetime, timedelta, timezone

import pandas as pd

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import geotab_comun as gc  # noqa: E402
import calcular_ralenti_real_geotab as rr  # noqa: E402

TZ = timezone(timedelta(hours=-5))
TIPO_ZONA_BASE = 'b432'
VIGENCIA_PREVIA = pd.Timedelta('30min')
TEMP_SCR_MIN = 250  # °C: por debajo el SCR no convierte por diseño (ver reporte_scr_nox.py)
NOX_MIN, NOX_MAX, NOX_NO_LISTO = 50, 3000, -199
RPM_ALTO = 1100       # el ralentí del Foton ronda 550-600 rpm; por encima el motor está acelerado
PCT_ACELERADO = 25    # % del paro con rpm alto a partir del cual se marca "motor acelerado" (1148: sube a ~1.900 cada pocos s sin pulso de PTO)

SENALES = {
    'ignicion': rr.ID_DIAGNOSTICO_IGNITION,
    'pto': rr.ID_DIAGNOSTICO_PTO,
    'refrigerante': 'DiagnosticEngineCoolantTemperatureId',
    'entrada_dpf': 'a4EQ0_7ZN40eiRAgigUMXtw',
    'salida_scr': 'ao4dEeskEskqN5QDjfLkcxw',
    'nox_in': 'a711Snkq7uUiCvzA2uVX-VQ',
    'nox_out': 'aUjE9RmcGKUaGJOB-Fv2wLA',
    'hollin': 'aYtF4cSGobUSRCKo8yfjyIg',
    'rpm': 'DiagnosticEngineSpeedId',
}

CARPETA_REPO = pathlib.Path(__file__).resolve().parent.parent


def serie(muestras):
    df = pd.DataFrame(muestras, columns=['t', 'v'])
    df['t'] = pd.to_datetime(df['t'], utc=True)
    df['v'] = pd.to_numeric(df['v'], errors='coerce')
    return df.dropna().sort_values('t').reset_index(drop=True)


def limpiar_hollin(df):
    """Quita las caídas falsas sueltas de los Foton (~26 % entre dos lecturas > 50 %), ver memoria hollin_saltos_rapidos."""
    if len(df) < 3:
        return df
    falsa = (df.v <= 30) & (df.v.shift(1) > 50) & (df.v.shift(-1) > 50)
    return df[~falsa].reset_index(drop=True)


def en_tramo(df, ini, fin):
    """Lecturas dentro del episodio + la vigente al iniciar (última previa, máx. 30 min)."""
    dentro = df[(df.t >= ini) & (df.t <= fin)]
    previa = df[(df.t < ini) & (df.t >= ini - VIGENCIA_PREVIA)].tail(1)
    return pd.concat([previa, dentro])


def ultimo_hasta(df, t):
    x = df[(df.t <= t) & (df.t >= t - VIGENCIA_PREVIA)]
    return None if x.empty else float(x.v.iloc[-1])


def pares_nox(nin, nout, stemp):
    """Pares entrada/salida (<= 60 s) con la temperatura del SCR (<= 120 s), filtrados como reporte_scr_nox."""
    if nin.empty or nout.empty:
        return pd.DataFrame(columns=['t', 'nin', 'nout', 'temp', 'red'])
    m = pd.merge_asof(nin.rename(columns={'v': 'nin'}), nout.rename(columns={'v': 'nout'}),
                      on='t', direction='nearest', tolerance=pd.Timedelta('60s')).dropna()
    m = pd.merge_asof(m, stemp.rename(columns={'v': 'temp'}), on='t', direction='nearest',
                      tolerance=pd.Timedelta('120s')) if not stemp.empty else m.assign(temp=float('nan'))
    m = m[(m.nin > NOX_MIN) & (m.nin < NOX_MAX) & (m.nout > NOX_NO_LISTO)].copy()
    m['red'] = (m.nin - m.nout.clip(lower=0)) / m.nin * 100
    return m


def r1(x):
    return None if x is None or pd.isna(x) else round(float(x), 1)


def direcciones(api, puntos):
    salida = []
    for i in range(0, len(puntos), 100):
        lote = puntos[i:i + 100]
        try:
            res = api.call('GetAddresses', coordinates=[{'x': lon, 'y': lat} for lat, lon in lote], movingAddresses=False)
            salida += [(r or {}).get('formattedAddress') or '' for r in res]
        except Exception as e:  # la dirección es un adorno: si falla, quedan las coordenadas
            print(f'  Aviso: GetAddresses falló ({e}); se dejan solo coordenadas.')
            salida += [''] * len(lote)
    return salida


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[1])
    ap.add_argument('--movil', required=True, help='número de móvil o placa (ej. 1148)')
    ap.add_argument('--dias', type=int, default=60)
    ap.add_argument('--min-minutos', type=float, default=5, help='duración mínima de episodio a listar')
    args = ap.parse_args()

    api = gc.conectar_geotab()
    devs = [d for d in api.get('Device') if args.movil.lower() in str(d.get('name', '')).lower()]
    if len(devs) != 1:
        sys.exit(f'Se esperaba 1 vehículo para "{args.movil}", hay {len(devs)}: {[d.get("name") for d in devs]}')
    dev = devs[0]
    hasta = datetime.now(timezone.utc)
    desde = hasta - timedelta(days=args.dias)
    pre = desde - timedelta(days=1)  # para arrastrar el estado previo (ignición, PTO, velocidad)
    print(f'{dev["name"]}: {desde.astimezone(TZ):%Y-%m-%d} a {hasta.astimezone(TZ):%Y-%m-%d %H:%M}')

    zonas = [z for z in api.get('Zone') if z.get('points') and any(
        (t if isinstance(t, str) else t.get('id')) == TIPO_ZONA_BASE for t in z.get('zoneTypes', []))]
    poligonos = [(z['name'], [(p['x'], p['y']) for p in z['points']]) for z in zonas]

    print('  GPS...')
    logs = rr._logrecords(api, dev['id'], pre, hasta)
    gps = pd.DataFrame([(r['dateTime'], r.get('latitude'), r.get('longitude'), r.get('speed')) for r in logs],
                       columns=['t', 'lat', 'lon', 'vel'])
    gps['t'] = pd.to_datetime(gps['t'], utc=True)
    gps = gps.sort_values('t').reset_index(drop=True)

    s = {}
    for k, did in SENALES.items():
        print(f'  {k}...')
        s[k] = serie(rr._muestras_statusdata(api, did, dev['id'], pre if k in ('ignicion', 'pto') else desde, hasta))
    s['hollin'] = limpiar_hollin(s['hollin'])

    intervalos, _ = rr.calcular_intervalos_ralenti(
        list(zip(gps.t, gps.vel)), list(zip(s['ignicion'].t, s['ignicion'].v)),
        list(zip(s['pto'].t, s['pto'].v)), pd.Timestamp(desde), pd.Timestamp(hasta))
    print(f'  {len(intervalos)} intervalos de ralentí')

    pares = pares_nox(s['nox_in'], s['nox_out'], s['salida_scr'])
    episodios = []
    for ini, fin in intervalos:
        dur = (fin - ini).total_seconds() / 60
        g = gps[(gps.t >= ini) & (gps.t <= fin)]
        if g.empty:
            g = gps[gps.t < ini].tail(1)  # quieto: la última posición antes de parar es donde está
        lat, lon = (float(g.lat.median()), float(g.lon.median())) if not g.empty else (None, None)
        zona = next((n for n, pol in poligonos if lat is not None and gc.punto_en_poligono(lon, lat, pol)), None)
        e = {'inicio': ini, 'fin': fin, 'min': dur, 'lat': lat, 'lon': lon, 'zona_base': zona}
        for k in ('rpm', 'refrigerante', 'entrada_dpf', 'salida_scr'):
            # RPM llega seguido: la lectura previa sería del camión aún andando, así que solo cuenta lo de adentro
            x = s[k][(s[k].t >= ini) & (s[k].t <= fin)] if k == 'rpm' else en_tramo(s[k], ini, fin)
            e[k + '_med'] = r1(x.v.median()) if not x.empty else None
            e[k + '_max'] = r1(x.v.max()) if not x.empty else None
            e[k + '_n'] = len(x)
        p = pares[(pares.t >= ini) & (pares.t <= fin)]
        e.update(nox_in=r1(p.nin.median()) if len(p) else None, nox_out=r1(p.nout.clip(lower=0).median()) if len(p) else None,
                 reduccion=r1(p.red.median()) if len(p) else None, nox_n=len(p))
        r = s['rpm'][(s['rpm'].t >= ini) & (s['rpm'].t <= fin)]
        seg = (r.t.shift(-1).fillna(fin) - r.t).dt.total_seconds()  # cada lectura vale hasta la siguiente
        e['pct_rpm_alto'] = r1(seg[r.v > RPM_ALTO].sum() / seg.sum() * 100) if seg.sum() > 0 else None
        # PTO es un pulso (~2 s), no un nivel: un paro con algún pulso es recolección, no ralentí (ver CLAUDE.md)
        e['pulsos_pto'] = int(((s['pto'].t >= ini) & (s['pto'].t <= fin) & (s['pto'].v > 0)).sum())
        e['hollin_ini'] = r1(ultimo_hasta(s['hollin'], ini))
        e['hollin_fin'] = r1(ultimo_hasta(s['hollin'], fin))
        episodios.append(e)

    df = pd.DataFrame(episodios)
    if df.empty:
        sys.exit('Sin ralentí en el período.')
    df['fuera'] = df.zona_base.isna() & df.lat.notna()
    df['puro'] = df.pulsos_pto == 0
    df['dia'] = df.inicio.dt.tz_convert(TZ).dt.date

    # Resumen diario (todo el ralentí, sin piso de duración)
    dias = pd.date_range(desde.astimezone(TZ).date(), hasta.astimezone(TZ).date()).date
    diario = pd.DataFrame({'dia': dias})
    diario['h_fuera'] = diario.dia.map(df[df.fuera & df.puro].groupby('dia')['min'].sum() / 60).fillna(0).round(2)
    diario['h_base'] = diario.dia.map(df[~df.fuera & df.puro].groupby('dia')['min'].sum() / 60).fillna(0).round(2)
    diario['h_compactando'] = diario.dia.map(df[df.fuera & ~df.puro].groupby('dia')['min'].sum() / 60).fillna(0).round(2)
    h = s['hollin'].assign(dia=s['hollin'].t.dt.tz_convert(TZ).dt.date)
    diario['hollin_max'] = diario.dia.map(h.groupby('dia').v.max())  # NaN = sin lectura ese día

    lista = df[df.fuera & df.puro & (df['min'] >= args.min_minutos)].copy().sort_values('inicio', ascending=False)
    print(f'  {len(lista)} episodios de ralentí puro fuera de base >= {args.min_minutos} min; buscando direcciones...')
    lista['direccion'] = direcciones(api, list(zip(lista.lat, lista.lon)))

    # Referencia del SCR en caliente durante todo el período (mismo criterio que reporte_scr_nox)
    caliente = pares[pares.temp >= TEMP_SCR_MIN]
    ref = {'reduccion_caliente': r1(caliente.red.median()) if len(caliente) else None, 'n_caliente': len(caliente),
           'reduccion_total': r1(pares.red.median()) if len(pares) else None, 'n_total': len(pares)}

    fecha = datetime.now(TZ).strftime('%Y%m%d')
    movil = dev['name'].split('-')[0]
    base = CARPETA_REPO / 'reportes' / f'ralenti_{movil}_{fecha}'
    exportar_excel(lista, diario, base.with_suffix('.xlsx'))
    base.with_suffix('.html').write_text(generar_html(dev, desde, hasta, df, lista, diario, ref, args, poligonos),
                                         encoding='utf-8')
    for ext in ('.html', '.xlsx'):
        shutil.copy(base.with_suffix(ext), pathlib.Path.home() / 'Downloads' / base.with_suffix(ext).name)
    print(f'Listo: {base}.html / .xlsx (copia en Descargas)')


COLUMNAS = [('inicio', 'Inicio'), ('fin', 'Fin'), ('min', 'Minutos'), ('direccion', 'Dirección'),
            ('lat', 'Lat'), ('lon', 'Lon'), ('rpm_med', 'RPM med'), ('rpm_max', 'RPM máx'), ('pct_rpm_alto', '% tiempo > 1100 rpm'), ('refrigerante_med', 'Refrigerante med °C'),
            ('refrigerante_max', 'Refrigerante máx °C'), ('entrada_dpf_med', 'Entrada DPF med °C'),
            ('entrada_dpf_max', 'Entrada DPF máx °C'), ('salida_scr_med', 'Salida SCR med °C'),
            ('nox_in', 'NOx entrada ppm'), ('nox_out', 'NOx salida ppm'), ('reduccion', 'Reducción NOx %'),
            ('nox_n', 'Pares NOx'), ('hollin_ini', 'Hollín inicio %'), ('hollin_fin', 'Hollín fin %')]


def exportar_excel(lista, diario, ruta):
    x = lista[[c for c, _ in COLUMNAS]].copy()
    for c in ('inicio', 'fin'):
        x[c] = x[c].dt.tz_convert(TZ).dt.tz_localize(None)
    x['min'] = x['min'].round(1)
    with pd.ExcelWriter(ruta) as w:
        x.rename(columns=dict(COLUMNAS)).to_excel(w, sheet_name='Episodios fuera de base', index=False)
        diario.rename(columns={'dia': 'Día', 'h_fuera': 'Horas ralentí fuera de base',
                               'h_base': 'Horas ralentí en base',
                               'h_compactando': 'Horas parado compactando fuera de base', 'hollin_max': 'Hollín máximo %'}
                      ).to_excel(w, sheet_name='Por día', index=False)


def f(v, suf=''):
    return '—' if v is None or pd.isna(v) else f'{v:,.1f}{suf}'.replace(',', 'X').replace('.', ',').replace('X', '.')


def barras_svg(valores, etiquetas, sufijo, color, alto=150):
    """Barras verticales simples con tooltip nativo; None = sin dato (sin barra, marca gris)."""
    n = len(valores)
    ancho_b = max(4, min(18, 860 // max(n, 1) - 2))
    w = n * (ancho_b + 2) + 40
    vmax = max([v for v in valores if v is not None] + [1])
    out = [f'<svg viewBox="0 0 {w} {alto + 34}" width="100%" role="img">',
           f'<line x1="36" y1="{alto}" x2="{w}" y2="{alto}" stroke="#c9ccd3"/>',
           f'<text x="32" y="10" font-size="10" text-anchor="end" fill="#5b6170">{f(vmax)}</text>',
           f'<text x="32" y="{alto}" font-size="10" text-anchor="end" fill="#5b6170">0</text>']
    for i, (v, et) in enumerate(zip(valores, etiquetas)):
        x = 40 + i * (ancho_b + 2)
        if v is None:
            out.append(f'<rect x="{x}" y="{alto - 2}" width="{ancho_b}" height="2" fill="#c9ccd3"><title>{et}: sin dato</title></rect>')
            continue
        hgt = max(1, v / vmax * (alto - 14))
        out.append(f'<rect x="{x}" y="{alto - hgt}" width="{ancho_b}" height="{hgt}" rx="2" fill="{color}">'
                   f'<title>{et}: {f(v, sufijo)}</title></rect>')
        if i % 7 == 0:
            out.append(f'<text x="{x}" y="{alto + 14}" font-size="10" fill="#5b6170">{et}</text>')
    out.append('</svg>')
    return ''.join(out)


def generar_html(dev, desde, hasta, df, lista, diario, ref, args, poligonos):
    fuera = df[df.fuera & df.puro]
    h_fuera, h_base = fuera['min'].sum() / 60, df[~df.fuera & df.puro]['min'].sum() / 60
    comp = df[df.fuera & ~df.puro]
    con_dpf = lista.entrada_dpf_med.dropna()
    tramos = pd.cut(lista['min'], [0, 10, 20, 40, 1e9], right=False,
                    labels=['5–10 min', '10–20 min', '20–40 min', '40 min o más']).value_counts().sort_index()
    delta = (lista.hollin_fin - lista.hollin_ini).dropna()
    et = [d.strftime('%d-%m') for d in diario.dia]
    hmax = [None if pd.isna(v) else float(v) for v in diario.hollin_max]

    filas = []
    for _, e in lista.iterrows():
        dpf_frio = e.entrada_dpf_med is not None and not pd.isna(e.entrada_dpf_med) and e.entrada_dpf_med < TEMP_SCR_MIN
        lugar = html.escape(e.direccion) if e.direccion else f'{e.lat:.5f}, {e.lon:.5f}'
        mapa = f'https://www.google.com/maps?q={e.lat:.6f},{e.lon:.6f}'
        acel = e.pct_rpm_alto is not None and not pd.isna(e.pct_rpm_alto) and e.pct_rpm_alto >= PCT_ACELERADO
        dh = e.hollin_fin - e.hollin_ini if e.hollin_fin is not None and e.hollin_ini is not None else None
        filas.append(
            f'<tr><td>{e.inicio.tz_convert(TZ):%d-%m-%Y %H:%M}</td><td>{e.fin.tz_convert(TZ):%H:%M}</td>'
            f'<td class="n">{f(e["min"])}</td><td><a href="{mapa}" target="_blank">{lugar}</a></td>'
            f'<td class="n{" frio" if acel else ""}">{f(e.rpm_med)} / {f(e.rpm_max)}<br><small>{f(e.pct_rpm_alto, " %")} &gt; {RPM_ALTO}</small></td>'
            f'<td class="n">{f(e.refrigerante_med)} / {f(e.refrigerante_max)}</td>'
            f'<td class="n{" frio" if dpf_frio else ""}">{f(e.entrada_dpf_med)} / {f(e.entrada_dpf_max)}</td>'
            f'<td class="n">{f(e.salida_scr_med)}</td>'
            f'<td class="n">{f(e.nox_in)} → {f(e.nox_out)}</td><td class="n">{f(e.reduccion, " %")}</td>'
            f'<td class="n">{f(e.hollin_ini)} → {f(e.hollin_fin)}{"" if dh is None or pd.isna(dh) else f" ({dh:+.0f})"}</td></tr>')

    tramos_html = ''.join(f'<tr><td>{k}</td><td class="n">{v}</td></tr>' for k, v in tramos.items())
    bases = ', '.join(sorted({n for n, _ in poligonos}))
    pct_frio = (con_dpf < TEMP_SCR_MIN).mean() * 100 if len(con_dpf) else None
    return f'''<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ralentí puro fuera de base · {html.escape(dev["name"])}</title>
<style>
body{{font-family:Segoe UI,Arial,sans-serif;margin:0;background:#f4f5f8;color:#1d2230}}
main{{max-width:1200px;margin:auto;padding:24px}} h1{{margin:0 0 4px;font-size:24px}} h2{{font-size:17px;margin:28px 0 8px}}
.sub{{color:#5b6170;font-size:13px}} .kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:18px}}
.kpi{{background:#fff;border-radius:10px;padding:14px;border-left:4px solid #2a6fdb}} .kpi b{{display:block;font-size:24px;margin-top:4px}}
.kpi span{{font-size:12px;color:#5b6170}} .caja{{background:#fff;border-radius:10px;padding:14px}}
table{{border-collapse:collapse;width:100%;background:#fff;font-size:12.5px}} th,td{{padding:6px 8px;border-bottom:1px solid #e6e8ee;text-align:left;vertical-align:top}}
th{{background:#eef0f5;position:sticky;top:0}} .n{{text-align:right;white-space:nowrap}} .frio{{background:#fde8e6;font-weight:600}}
@page{{size:A4 landscape;margin:10mm}} @media print{{body{{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}} main{{padding:0}} .kpi,.caja{{border:1px solid #e6e8ee}} tr,.kpi,.caja{{break-inside:avoid}} th{{position:static}}}}
a{{color:#2a6fdb;text-decoration:none}} ul{{font-size:13px;color:#3a4050;line-height:1.5}}
</style></head><body><main>
<h1>Ralentí puro fuera de base · {html.escape(dev["name"])}</h1>
<div class="sub">{desde.astimezone(TZ):%d-%m-%Y} a {hasta.astimezone(TZ):%d-%m-%Y %H:%M} · generado {datetime.now(TZ):%d-%m-%Y %H:%M}</div>
<div class="kpis">
<div class="kpi"><span>Horas de ralentí fuera de base</span><b>{f(h_fuera)} h</b><span>{len(fuera)} paros (todos)</span></div>
<div class="kpi"><span>Horas de ralentí en base</span><b>{f(h_base)} h</b><span>para comparar</span></div>
<div class="kpi" style="border-color:#8b93a5"><span>Horas parado compactando fuera de base</span><b>{f(comp["min"].sum() / 60)} h</b><span>{len(comp)} paros con PTO (no son ralentí)</span></div>
<div class="kpi"><span>Episodios fuera de base ≥ {f(args.min_minutos)} min</span><b>{len(lista)}</b><span>{f(lista["min"].sum() / 60)} h en total</span></div>
<div class="kpi"><span>RPM en esos episodios (mediana)</span><b>{f(lista.rpm_med.median() if lista.rpm_med.notna().any() else None)}</b>
<span>máximo {f(lista.rpm_max.max() if lista.rpm_max.notna().any() else None)} rpm</span></div>
<div class="kpi" style="border-color:#c0392b"><span>Paros con motor acelerado (≥ {PCT_ACELERADO} % del tiempo &gt; {RPM_ALTO} rpm)</span>
<b>{int((lista.pct_rpm_alto >= PCT_ACELERADO).sum())} · {f(lista[lista.pct_rpm_alto >= PCT_ACELERADO]["min"].sum() / 60)} h</b>
<span>{int((lista.pct_rpm_alto < PCT_ACELERADO).sum())} paros · {f(lista[lista.pct_rpm_alto < PCT_ACELERADO]["min"].sum() / 60)} h en ralentí bajo; {int(lista.pct_rpm_alto.isna().sum())} sin RPM</span></div>
<div class="kpi"><span>Entrada DPF en esos episodios (mediana)</span><b>{f(con_dpf.median() if len(con_dpf) else None, " °C")}</b>
<span>{f(pct_frio, " %")} de los episodios bajo {TEMP_SCR_MIN} °C</span></div>
<div class="kpi"><span>Reducción de NOx en ralentí (mediana)</span><b>{f(lista.reduccion.median() if lista.reduccion.notna().any() else None, " %")}</b>
<span>{int(lista.reduccion.notna().sum())} episodios con NOx</span></div>
<div class="kpi"><span>Reducción de NOx con SCR caliente (todo el período)</span><b>{f(ref["reduccion_caliente"], " %")}</b>
<span>{ref["n_caliente"]} lecturas ≥ {TEMP_SCR_MIN} °C</span></div>
</div>

<h2>Horas de ralentí puro fuera de base por día</h2><div class="caja">{barras_svg(list(diario.h_fuera), et, ' h', '#2a6fdb')}</div>
<h2>Hollín máximo por día (%)</h2><div class="caja">{barras_svg(hmax, et, ' %', '#8a5a00')}</div>

<h2>Duración de los episodios fuera de base</h2>
<table style="max-width:320px"><tr><th>Duración</th><th class="n">Episodios</th></tr>{tramos_html}</table>
<p class="sub">Hollín durante el episodio: sube en {int((delta > 0).sum())}, igual en {int((delta == 0).sum())}, baja en {int((delta < 0).sum())}
de {len(delta)} episodios con lectura al inicio y al final (mediana del cambio {f(delta.median() if len(delta) else None)} puntos).</p>

<h2>Episodios de ralentí puro fuera de base (más recientes primero)</h2>
<table><thead><tr><th>Inicio</th><th>Fin</th><th class="n">Min</th><th>Lugar</th><th class="n">RPM med / máx<br>% tiempo alto</th><th class="n">Refrigerante<br>med / máx °C</th>
<th class="n">Entrada DPF<br>med / máx °C</th><th class="n">Salida SCR<br>med °C</th><th class="n">NOx ppm<br>entrada → salida</th>
<th class="n">Reducción<br>NOx</th><th class="n">Hollín %<br>inicio → fin</th></tr></thead><tbody>{"".join(filas)}</tbody></table>

<h2>Método</h2><ul>
<li>Ralentí = velocidad GPS &lt; 1 km/h e ignición encendida, sin ningún pulso de PTO durante el paro (misma base que la regla "Ralentí Excesivo Sin PTO", sin su piso de 10 min). El PTO llega como pulsos de ~2 s, así que un paro con al menos un pulso se cuenta aparte como "parado compactando". Paros separados por menos de 60 s se cuentan como uno.</li>
<li>Base = zonas de Geotab de tipo base: {html.escape(bases)}. La posición del paro es la mediana del GPS durante el paro.</li>
<li>Geotab guarda cada señal cuando cambia; el valor al empezar un paro es la última lectura previa (máx. 30 min antes). Las RPM solo usan lecturas tomadas durante el paro; el % de tiempo alto pondera cada lectura hasta la siguiente. En rojo los paros con el motor por encima de {RPM_ALTO} rpm al menos el {PCT_ACELERADO} % del tiempo: el motor sube y baja cada pocos segundos, como cuando trabaja el compactador, aunque el PTO no haya mandado pulso. Donde no hay lectura se muestra "—".</li>
<li>Reducción de NOx = (NOx entrada − NOx salida) / NOx entrada, con pares de lecturas a ≤ 60 s, entrada entre {NOX_MIN} y {NOX_MAX} ppm y sin lecturas de sensor calentando. El SCR convierte por diseño desde unos {TEMP_SCR_MIN} °C; en rojo los paros con entrada del DPF por debajo de esa temperatura.</li>
<li>Hollín: se quitaron las caídas sueltas a ~26 % que reportan los Foton entre dos lecturas altas (lectura falsa conocida).</li>
</ul></main></body></html>'''


if __name__ == '__main__':
    main()
