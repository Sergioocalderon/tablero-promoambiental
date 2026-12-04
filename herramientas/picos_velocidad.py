"""Velocidad máxima de cada exceso de la regla "V_VELOCIDAD MAYOR A 50 KM/H", guardada en Geotab (AddInData) para la
pestaña "Histórico por ciudad" del add-in Seguimiento de Velocidad (2026-12-04).

El navegador no puede pedir la velocidad de ~1.900 excesos al día (una consulta por exceso). Esto lo hace aparte: lee la
velocidad del motor (DiagnosticEngineRoadSpeedId, la misma de la regla) dentro de cada evento y guarda el máximo.

Formato en Geotab: AddInData con addInId = ADDIN_ID, visible para el grupo *Promoambiental. Un registro por día y parte:
    {"tipo": "picosVelocidad", "dia": "2026-12-04", "parte": 0, "picos": [["<id del evento>", 63], ...]}
Lista de pares y no diccionario: mygeotab pasa a camelCase las claves con "_" (a-_Ll... -> a-Ll...) y rompía los ids.
Hasta POR_REGISTRO eventos por registro (~9.000 caracteres; Geotab aceptó 10.050 en la prueba). El pico es null si
no hubo lecturas de velocidad dentro del evento (no se inventa).

    python picos_velocidad.py --una-vez          # workflow: hoy y ayer, solo los eventos que faltan
    python picos_velocidad.py --backfill 30      # una vez: llena los últimos 30 días (~2 h por el tope de llamadas)
"""
import argparse
import sys
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import geotab_comun as gc

ADDIN_ID = 'aJAg3CGyPT42Jrc3f7QBPhw'          # el mismo en _build_velocidad/datos.js (ADDIN_ID_PICOS)
GRUPO_LECTURA = 'b2C03'                       # *Promoambiental: la base se comparte con otras cuentas
ID_REGLA = 'aY_X-HaqiSEmrNe8vpPlFFA'          # V_VELOCIDAD MAYOR A 50 KM/H
ID_DIAG = 'DiagnosticEngineRoadSpeedId'
POR_REGISTRO = 300
LOTE = 100                                    # consultas por multi_call
PAUSA_LOTE_S = 12                             # ~500 consultas/min: lejos del tope de 1.000/min del usuario compartido
TOPE_UNA_VEZ = 200                            # eventos por corrida del workflow (lo que falte, en la siguiente)
BOGOTA = ZoneInfo('America/Bogota')


def reintentar(fn, intentos=4):
    """Errores de red, 5xx o tope de llamadas (OverLimitException): espera y repite; lo demás se propaga."""
    for k in range(1, intentos + 1):
        try:
            return fn()
        except Exception as e:
            codigo = getattr(getattr(e, 'response', None), 'status_code', 0) or 0   # 502/503/504 de Geotab: pasajeros
            temporal = ('OverLimit' in str(e) or codigo >= 500 or
                        type(e).__name__ in ('ConnectionError', 'Timeout', 'ChunkedEncodingError', 'TimeoutException'))
            if not temporal or k == intentos:
                raise
            print(f'  error temporal de Geotab ({type(e).__name__}); reintento en {30 * k} s', flush=True)
            time.sleep(30 * k)


def iso(d):
    return d.astimezone(timezone.utc).isoformat()


def registros_del_dia(api, dia):
    """Registros del día con 'picos' como diccionario {id: pico}."""
    regs = reintentar(lambda: api.call('Get', typeName='AddInData',
                                       search={'addInId': ADDIN_ID, 'whereClause': f'dia = "{dia}"'}))
    for r in regs:
        r['details']['picos'] = dict(r['details'].get('picos') or [])
    return regs


def eventos_del_dia(api, dia):
    ini = datetime.fromisoformat(dia).replace(tzinfo=BOGOTA)
    fin = ini + timedelta(days=1)
    evs = reintentar(lambda: api.get('ExceptionEvent', search={
        'ruleSearch': {'id': ID_REGLA}, 'fromDate': iso(ini), 'toDate': iso(fin)}))
    # Geotab devuelve los que se cruzan con el rango: el día de un evento es el de su inicio
    return [e for e in evs if ini <= e['activeFrom'].astimezone(BOGOTA) < fin]


def calcular_picos(api, eventos, pausar):
    """{id de evento: pico km/h o None}. Una consulta de StatusData por evento, en lotes."""
    picos = {}
    for i in range(0, len(eventos), LOTE):
        lote = eventos[i:i + LOTE]
        llamadas = [('Get', {'typeName': 'StatusData', 'search': {
            'diagnosticSearch': {'id': ID_DIAG}, 'deviceSearch': {'id': e['device']['id']},
            'fromDate': iso(e['activeFrom']), 'toDate': iso(e['activeTo'])}}) for e in lote]
        respuestas = reintentar(lambda: api.multi_call(llamadas))
        for e, filas in zip(lote, respuestas):
            # Geotab devuelve también la última lectura anterior a fromDate: solo cuentan las del evento
            dentro = [f['data'] for f in filas or [] if e['activeFrom'] <= f['dateTime'] <= e['activeTo']]
            picos[e['id']] = round(max(dentro)) if dentro else None
        if pausar and i + LOTE < len(eventos):
            time.sleep(PAUSA_LOTE_S)
    return picos


def guardar(api, dia, registros, nuevos):
    """Llena la última parte del día hasta POR_REGISTRO y crea las que hagan falta."""
    registros = sorted(registros, key=lambda r: r['details'].get('parte', 0))
    pendientes = list(nuevos.items())
    if registros and len(registros[-1]['details']['picos']) < POR_REGISTRO:
        r = registros[-1]
        cabe = POR_REGISTRO - len(r['details']['picos'])
        r['details']['picos'].update(dict(pendientes[:cabe]))
        pendientes = pendientes[cabe:]
        # dia como texto: mygeotab lo devuelve como fecha y al reenviarlo cambiaría el formato (y el whereClause)
        detalles = dict(r['details'], dia=dia, picos=[list(x) for x in r['details']['picos'].items()])
        reintentar(lambda: api.set('AddInData', {'id': r['id'], 'addInId': ADDIN_ID,
                                                 'groups': [{'id': GRUPO_LECTURA}], 'details': detalles}))
    parte = (registros[-1]['details'].get('parte', 0) + 1) if registros else 0
    for i in range(0, len(pendientes), POR_REGISTRO):
        detalles = {'tipo': 'picosVelocidad', 'dia': dia, 'parte': parte, 'picos': [list(x) for x in pendientes[i:i + POR_REGISTRO]]}
        reintentar(lambda: api.add('AddInData', {'addInId': ADDIN_ID, 'groups': [{'id': GRUPO_LECTURA}],
                                                               'details': detalles}))
        parte += 1


def procesar_dia(api, dia, tope=None, pausar=True):
    ahora = datetime.now(timezone.utc)
    registros = registros_del_dia(api, dia)
    hechos = {k for r in registros for k in r['details'].get('picos', {})}
    # solo eventos cerrados hace más de 2 min: los abiertos todavía pueden crecer
    faltan = [e for e in eventos_del_dia(api, dia)
              if e['id'] not in hechos and e.get('activeTo') and e['activeTo'] < ahora - timedelta(minutes=2)]
    if tope:
        faltan = faltan[:tope]
    if not faltan:
        return 0
    guardar(api, dia, registros, calcular_picos(api, faltan, pausar))
    return len(faltan)


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument('--una-vez', action='store_true', help='hoy y ayer, lo que falte (workflow)')
    g.add_argument('--backfill', type=int, metavar='DIAS', help='llenar los últimos DIAS días')
    a = p.parse_args()
    api = gc.conectar_geotab()
    hoy = datetime.now(BOGOTA).date()
    if a.una_vez:
        quedan = TOPE_UNA_VEZ
        for d in (hoy - timedelta(days=1), hoy):
            n = procesar_dia(api, d.isoformat(), tope=quedan)
            quedan -= n
            print(f'{d}: {n} excesos nuevos con pico')
            if quedan <= 0:
                break
        return
    for k in range(a.backfill, -1, -1):
        d = (hoy - timedelta(days=k)).isoformat()
        n = procesar_dia(api, d)
        print(f'{d}: {n} excesos nuevos con pico', flush=True)


def _autoprueba():
    """Sin Geotab: el reparto por partes de guardar()."""
    class Falsa:
        def __init__(self): self.sets, self.adds = [], []
        def set(self, t, o): self.sets.append(o)
        def add(self, t, o): self.adds.append(o)
    f = Falsa()
    previo = [{'id': 'r0', 'details': {'dia': 'd', 'parte': 0, 'picos': {f'v{i}': 60 for i in range(POR_REGISTRO - 5)}}}]
    guardar(f, 'd', previo, {f'n{i}': 70 for i in range(5 + POR_REGISTRO + 1)})
    assert len(f.sets) == 1 and len(f.sets[0]['details']['picos']) == POR_REGISTRO
    assert isinstance(f.sets[0]['details']['picos'], list) and f.adds[0]['details']['picos'][0] == ['n5', 70]
    assert [len(x['details']['picos']) for x in f.adds] == [POR_REGISTRO, 1]
    assert [x['details']['parte'] for x in f.adds] == [1, 2]
    print('autoprueba OK')


if __name__ == '__main__':
    if sys.argv[1:] == ['--autoprueba']:
        _autoprueba()
    else:
        main()
