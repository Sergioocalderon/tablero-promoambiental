"""efecto_ralenti_hollin.py -- ¿cuánto hollín acumula 1 h de ralentí, frente a 1 h manejando o compactando?
==========================================================================================================

Tarjeta Trello "Investigación de ralentí con carga de hollín, análisis de efecto" (2026-12-04).

Método:
  1. Por vehículo, línea de tiempo minuto a minuto con lo que hacía el motor:
       apagado | manejando | ralenti (parado, motor bajo) | acelerado (parado, > RPM_ALTO el >= 25 % del paro, sin PTO)
       | compactando (parado con algún pulso de PTO).
     Parado = misma definición de la regla de ralentí (calcular_ralenti_real_geotab.calcular_intervalos_ralenti),
     y la misma clasificación del paro que informe_ralenti_vehiculo.py.
  2. Entre cada par de lecturas de hollín limpias seguidas (limpiar_lecturas_hollin), separadas <= MAX_GAP_MIN y sin el
     testigo de regeneración en 1 (regenerando) ni en el tramo ni MARGEN_REGEN_MIN antes: Δhollín y minutos en cada modo.
  3. Por marca: Δhollín = Σ b_modo · horas_modo (mínimos cuadrados sin intercepto). b_modo = puntos de hollín por hora en ese
     modo. Intervalo de confianza por bootstrap de vehículos (se remuestrean carros, no intervalos).
  La escala del % de hollín no es la misma entre marcas: se comparan los modos dentro de una marca, no las marcas entre sí.
  Las caídas por regeneración pasiva (manejando con el escape caliente) cuentan: son parte del efecto real de cada modo.

Uso:
    python efecto_ralenti_hollin.py --dias 30                 # compactadores de Bogotá; guarda caché por vehículo
    python efecto_ralenti_hollin.py --autoprueba
Salida: tabla en pantalla + reportes/efecto_ralenti_hollin_<fecha>.csv (un renglón por intervalo).
"""
import argparse
import pathlib
import sys
import time
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
AQUI = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
sys.path.insert(0, str(AQUI.parent))

ID_HOLLIN = 'aYtF4cSGobUSRCKo8yfjyIg'
ID_REGEN = 'a2MenjAEB90iHUfy6X1oc2A'
ID_RPM = 'DiagnosticEngineSpeedId'
RPM_ALTO, PCT_ACELERADO = 1100, 25      # igual que informe_ralenti_vehiculo.py
MAX_GAP_MIN = 75                        # el hollín llega cada ~30 min con el motor encendido
MARGEN_REGEN_MIN = 30
MODOS = ['apagado', 'manejando', 'ralenti', 'acelerado', 'compactando']
CACHE = AQUI.parent / 'reportes' / 'cache_efecto_ralenti'


def modos_por_minuto(desde, minutos, ign, paros):
    """Array de códigos de modo (índice en MODOS) por minuto desde `desde`.
    ign: [(t, 0/1)] ordenado; paros: [(ini, fin, modo)] con modo en ralenti/acelerado/compactando."""
    t0 = pd.Timestamp(desde)
    arr = np.zeros(minutos, dtype=np.int8)                      # 0 = apagado por defecto (sin dato de ignición)
    estado, k = 0, 0
    for i in range(minutos):
        t = t0 + pd.Timedelta(minutes=i)
        while k < len(ign) and ign[k][0] <= t:
            estado = 1 if ign[k][1] else 0
            k += 1
        arr[i] = 1 if estado else 0                             # encendido = manejando salvo que esté en un paro
    for ini, fin, modo in paros:
        a = max(0, int((ini - t0).total_seconds() // 60))
        b = min(minutos, int(np.ceil((fin - t0).total_seconds() / 60)))
        if b > a:
            arr[a:b] = MODOS.index(modo)
    return arr


def intervalos_hollin(hollin, regen, arr, desde):
    """Filas {t, delta, horas por modo} entre lecturas de hollín seguidas sin regeneración activa."""
    t0 = pd.Timestamp(desde)
    activos = [t for t, v in regen if v == 1]
    filas = []
    for (ta, va), (tb, vb) in zip(hollin, hollin[1:]):
        if ta < t0 or (tb - ta).total_seconds() / 60 > MAX_GAP_MIN:
            continue
        # el testigo llega cada ~30 min: una lectura en 1 hasta MARGEN antes del tramo ya puede estar regenerando dentro
        if any(ta - pd.Timedelta(minutes=MARGEN_REGEN_MIN) <= t <= tb for t in activos):
            continue
        a, b = int((ta - t0).total_seconds() // 60), int((tb - t0).total_seconds() // 60)
        cuenta = np.bincount(arr[a:b], minlength=len(MODOS))
        filas.append({'t': ta, 'delta': vb - va, **{m: cuenta[i] / 60 for i, m in enumerate(MODOS)}})
    return filas


def procesar(api, dev, desde, hasta):
    import calcular_ralenti_real_geotab as rr
    from detectar_regeneracion_dpf import limpiar_lecturas_hollin
    pre = desde - timedelta(days=1)
    m = lambda did, d=desde: [(pd.Timestamp(t), v) for t, v in rr._muestras_statusdata(api, did, dev['id'], d, hasta)]
    hollin = limpiar_lecturas_hollin(m(ID_HOLLIN, pre))
    if len(hollin) < 50:
        return []
    ign, pto = m(rr.ID_DIAGNOSTICO_IGNITION, pre), m(rr.ID_DIAGNOSTICO_PTO, pre)
    regen, rpm = m(ID_REGEN, pre), m(ID_RPM)
    logs = rr._logrecords(api, dev['id'], pre, hasta)
    gps = [(pd.Timestamp(r['dateTime']), r.get('speed')) for r in logs]
    intervalos, _ = rr.calcular_intervalos_ralenti(gps, ign, pto, pd.Timestamp(desde), pd.Timestamp(hasta))
    rpm_t = np.array([t.value for t, _ in rpm], dtype=np.int64)
    rpm_v = np.array([v for _, v in rpm], dtype=float)
    pto_t = np.array([t.value for t, v in pto if v > 0], dtype=np.int64)
    paros = []
    for ini, fin in intervalos:
        if ((pto_t >= ini.value) & (pto_t <= fin.value)).any():
            paros.append((ini, fin, 'compactando'))
            continue
        a, b = np.searchsorted(rpm_t, ini.value), np.searchsorted(rpm_t, fin.value, side='right')
        seg = np.diff(np.append(rpm_t[a:b], fin.value)) / 1e9      # cada lectura vale hasta la siguiente
        alto = seg[rpm_v[a:b] > RPM_ALTO].sum() / seg.sum() * 100 if seg.sum() > 0 else 0
        paros.append((ini, fin, 'acelerado' if alto >= PCT_ACELERADO else 'ralenti'))
    minutos = int((hasta - desde).total_seconds() // 60)
    arr = modos_por_minuto(desde, minutos, ign, paros)
    return intervalos_hollin(hollin, regen, arr, desde)


def ajustar(df):
    X, y = df[MODOS].to_numpy(), df['delta'].to_numpy()
    return np.linalg.lstsq(X, y, rcond=None)[0]


def bootstrap(df, n=300, semilla=1):
    rng = np.random.default_rng(semilla)
    carros = df.movil.unique()
    grupos = {c: df[df.movil == c] for c in carros}
    coef = [ajustar(pd.concat([grupos[c] for c in rng.choice(carros, len(carros))])) for _ in range(n)]
    return np.percentile(coef, [5, 95], axis=0)


def vehiculos_bogota_compactadores(api):
    import telegram_alertas as ta
    mapa = ta.obtener_mapa_grupos(api)
    ahora = datetime.now(timezone.utc)
    out = []
    for d in api.get('Device'):
        if d.get('activeTo') and d['activeTo'] < ahora:
            continue
        ciudad, tipo = ta.resolver_ciudad_tipologia(d.get('groups'), mapa)
        if ciudad == 'Bogotá' and 'COMPACTADOR' in str(tipo).upper():
            out.append((d, ta.resolver_marca(d.get('groups'), mapa) or 'Sin marca'))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dias', type=int, default=30)
    a = ap.parse_args()
    import geotab_comun as gc
    api = gc.conectar_geotab()
    hasta = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    desde = hasta - timedelta(days=a.dias)
    CACHE.mkdir(parents=True, exist_ok=True)
    carros = vehiculos_bogota_compactadores(api)
    print(f'{len(carros)} compactadores de Bogotá; {desde:%Y-%m-%d} a {hasta:%Y-%m-%d}', flush=True)
    todas = []
    for i, (dev, marca) in enumerate(carros, 1):
        movil = dev['name'].split('-')[0]
        archivo = CACHE / f'{movil}_{a.dias}d_{hasta:%Y%m%d}.pkl'
        if archivo.exists():
            filas = pd.read_pickle(archivo)
        else:
            for intento in range(3):
                try:
                    filas = pd.DataFrame(procesar(api, dev, desde, hasta))
                    break
                except Exception as e:      # tope de llamadas o 5xx de Geotab: esperar y repetir
                    print(f'  {movil}: {type(e).__name__} {str(e)[:80]}; reintento en 60 s', flush=True)
                    time.sleep(60)
            else:
                continue
            filas.to_pickle(archivo)
        print(f'[{i}/{len(carros)}] {movil} {marca}: {len(filas)} intervalos', flush=True)
        if len(filas):
            todas.append(filas.assign(movil=movil, marca=marca))
    df = pd.concat(todas, ignore_index=True)
    salida = AQUI.parent / 'reportes' / f'efecto_ralenti_hollin_{hasta:%Y%m%d}.csv'
    df.to_csv(salida, index=False)
    resumen(df)
    print(f'\nDetalle: {salida}')


def resumen(df):
    for marca, g in df.groupby('marca'):
        if g.movil.nunique() < 3:
            continue
        b, (lo, hi) = ajustar(g), bootstrap(g)
        horas = g[MODOS].sum()
        print(f'\n== {marca}: {g.movil.nunique()} carros, {len(g)} intervalos')
        for k, m in enumerate(MODOS):
            print(f'  {m:12s} {b[k]:+6.2f} pts/h  (90 %: {lo[k]:+.2f} a {hi[k]:+.2f})  {horas[m]:7.0f} h observadas')
        # cuántos puntos aporta cada modo en el total del período (b × horas)
        aporte = {m: b[k] * horas[m] for k, m in enumerate(MODOS)}
        tot = sum(v for v in aporte.values() if v > 0)
        print('  aporte al hollín acumulado: ' + ', '.join(f'{m} {v / tot * 100:.0f} %' for m, v in aporte.items() if v > 0))


def _autoprueba():
    t0 = pd.Timestamp('2026-01-01', tz='UTC')
    ign = [(t0, 1), (t0 + pd.Timedelta(minutes=100), 0)]
    paros = [(t0 + pd.Timedelta(minutes=10), t0 + pd.Timedelta(minutes=40), 'ralenti'),
             (t0 + pd.Timedelta(minutes=50), t0 + pd.Timedelta(minutes=60), 'compactando')]
    arr = modos_por_minuto(t0, 120, ign, paros)
    c = np.bincount(arr, minlength=5)
    assert list(c) == [20, 60, 30, 0, 10], c        # apagado, manejando, ralentí, acelerado, compactando
    hol = [(t0, 50), (t0 + pd.Timedelta(minutes=30), 53), (t0 + pd.Timedelta(minutes=60), 55),
           (t0 + pd.Timedelta(minutes=200), 60)]   # el último tramo excede MAX_GAP_MIN
    f = intervalos_hollin(hol, [], arr, t0)
    assert len(f) == 2 and f[0]['delta'] == 3 and abs(f[0]['ralenti'] - 20 / 60) < 1e-9
    assert intervalos_hollin(hol, [(t0 + pd.Timedelta(minutes=35), 1)], arr, t0)[0]['delta'] == 3   # solo cae el 2.º
    assert len(intervalos_hollin(hol, [(t0 + pd.Timedelta(minutes=35), 1)], arr, t0)) == 1
    # regresión: datos sintéticos con 2 pts/h ralentí y 1 pt/h manejando
    rng = np.random.default_rng(0)
    h = rng.uniform(0, 1, (400, 5))
    d = pd.DataFrame(h, columns=MODOS).assign(delta=h[:, 1] * 1 + h[:, 2] * 2)
    assert np.allclose(ajustar(d), [0, 1, 2, 0, 0], atol=1e-9)
    print('autoprueba OK')


if __name__ == '__main__':
    if sys.argv[1:] == ['--autoprueba']:
        _autoprueba()
    else:
        main()
