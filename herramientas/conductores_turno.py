"""Conductor que tenía cada camión a una hora, según la hoja de turnos (para informe_regeneraciones_turno.py).

La hoja trae nombres y cédulas y el repo es público: su enlace llega por la variable HOJA_TURNOS_URL (secret de GitHub;
también acepta la ruta de un .xlsx) y aquí nunca se imprimen ni el enlace ni los nombres.
Orden (validado con diciembre de 2026): turno que cubre la hora; si no, viaje del camión (salida y regreso a base); si no,
turno a 15 min o todavía sin hora de salida. Lo que no sea seguro va como observación debajo del nombre.
"""
import collections
import io
import os
import re
from datetime import datetime, timedelta

import openpyxl

ADELANTO = timedelta(hours=3)        # las horas de la hoja van 3 h adelantadas (medido con la ignición: 97 % del viaje encendido)
TOLERANCIA = timedelta(minutes=15)
DIA = timedelta(days=1)


def _limpio(nombre):
    return ' '.join(str(nombre).split()).title()


def _unidad(valor):
    return re.split(r'[/.]', str(valor))[0].strip()


class Turnos:
    def __init__(self, base, resumen):
        """base y resumen: filas (sin encabezado) de BASE_RAW y RESUMEN_1148_1171."""
        self.turnos = collections.defaultdict(list)      # unidad -> [(inicio, fin, nombre, sin hora de salida)]
        self.viajes = collections.defaultdict(list)      # unidad -> [(salida, regreso, {conductores})]
        for r in resumen:
            r = tuple(r) + (None,) * (10 - len(r))
            if r[1]:
                self._turno(_unidad(r[1]), r[7], r[8], r[5])
        u = viaje = None
        for r in base:
            r = tuple(r) + (None,) * (15 - len(r))
            if r[1]:                                     # las filas de la cuadrilla no repiten el vehículo
                u, viaje = _unidad(r[1]), None
                if isinstance(r[6], datetime) and isinstance(r[7], datetime):
                    a, z = r[6] - ADELANTO, r[7] - ADELANTO
                    z += DIA * (z < a)
                    viaje = (a, z, set())
                    if z - a <= timedelta(hours=16):
                        self.viajes[u].append(viaje)
            if u and r[10] and str(r[11]).strip() == 'Conductor':
                if viaje:
                    viaje[2].add(_limpio(r[10]))
                self._turno(u, r[12], r[13], r[10])

    def _turno(self, u, a, b, nombre):
        if not nombre or not isinstance(a, datetime):
            return
        a, abierto = a - ADELANTO, not isinstance(b, datetime)
        b = a + timedelta(hours=12) if abierto else b - ADELANTO
        self.turnos[u].append((a, b + DIA * (b < a), _limpio(nombre), abierto))   # el turno de noche trae la fecha del día anterior

    def _cerrados(self, u, t):
        return [x for x in self.turnos.get(u, ()) if not x[3] and x[0] <= t <= x[1]]

    def _en_viaje(self, u, t):
        return set().union(*[x[2] for x in self.viajes.get(u, ()) if x[0] <= t <= x[1]])

    def _aproximado(self, u, t):
        for margen in (timedelta(0), TOLERANCIA):
            z = [x for x in self.turnos.get(u, ()) if x[0] - margen <= t <= x[1] + margen]
            if not z:
                continue
            obs = []
            if margen:
                k = round(max((z[0][0] - t).total_seconds(), (t - z[0][1]).total_seconds()) / 60)
                obs.append(f'Ocurrió {k} min ' + ('antes de empezar su turno' if t < z[0][0] else 'después de terminar su turno'))
            if any(x[1] - x[0] > timedelta(hours=16) for x in z):
                obs.append('El turno figura con más de 16 h')
            if all(x[3] for x in z):
                obs.append('El turno no tiene hora de salida')
            return {x[2] for x in z}, '. '.join(obs)
        return set(), ''

    def datos_hasta(self, t):
        """Último inicio de turno anotado hasta t: la hoja se llena por tandas y puede ir atrasada (28-12: seis horas igual)."""
        return max((x[0] for z in self.turnos.values() for x in z if x[0] <= t), default=None)

    def conductor(self, u, t):
        """([nombres], observación) de quien tenía la unidad u a la hora t (Bogotá, sin zona)."""
        c, w = {x[2] for x in self._cerrados(u, t)}, self._en_viaje(u, t)
        if len(c) > 1 and len(c & w) == 1:
            c &= w
        if len(c) > 1:
            return sorted(c), f'La hoja pone {len(c)} turnos a esa hora'
        if c:
            otras = sorted(v for v in self.turnos if v != u and any(x[2] in c for x in self._cerrados(v, t))
                           and not (c <= w and not c & self._en_viaje(v, t)))
            return sorted(c), 'A esa hora también figura en la ' + ' y '.join(otras) if otras else ''
        q, obs = self._aproximado(u, t)
        if w and q & w:
            return sorted(q & w), obs
        if w:
            return sorted(w), ('Fuera de su turno, con el camión en ruta' if len(w) == 1 else 'Entre turnos, durante un mismo viaje'
                               + ('. No se sabe cuál de los dos' if len(w) == 2 else ''))
        return sorted(q), obs


def cargar():
    """Turnos de la hoja, o None si no hay enlace o no se pudo leer: el informe sale igual y lo dice."""
    origen = os.environ.get('HOJA_TURNOS_URL', '').strip()
    if not origen:
        print('Hoja de turnos: falta HOJA_TURNOS_URL; el informe sale sin conductores.')
        return None
    try:
        if origen.startswith('http'):
            import requests
            r = requests.get(re.sub(r'/pub(html)?(\?.*)?$', '/pub?output=xlsx', origen), timeout=60)
            r.raise_for_status()
            origen = io.BytesIO(r.content)
        libro = openpyxl.load_workbook(origen, read_only=True, data_only=True)
        turnos = Turnos(*(list(libro[h].iter_rows(values_only=True))[1:] for h in ('BASE_RAW', 'RESUMEN_1148_1171')))
        if not turnos.turnos:
            raise ValueError('hoja sin turnos')
        return turnos
    except Exception as e:  # noqa: BLE001 -- solo el tipo: el mensaje puede traer el enlace y el registro de Actions es público
        print(f'*** Hoja de turnos: no se pudo leer ({type(e).__name__}); el informe sale sin conductores ***')
        return None


def probar():
    h = lambda d, hh, mm=0: datetime(2026, 12, d, hh, mm) + ADELANTO   # noqa: E731 -- como viene en la hoja
    t = lambda d, hh, mm=0: datetime(2026, 12, d, hh, mm)              # noqa: E731
    def fila(u, sale, vuelve, nombre, cargo, a, b):
        return (None, u, None, None, None, None, sale, vuelve, None, None, nombre, cargo, a, b, None)
    T = Turnos([fila('1156/X', h(1, 6), h(1, 15), 'ANA  UNO', 'Conductor', h(1, 6), h(1, 14)),
                fila(None, None, None, 'BETO DOS', 'Tripulante', h(1, 6), h(1, 14)),
                fila('1157/X', h(1, 18), h(1, 4), 'CARO TRES', 'Conductor', h(1, 18), h(1, 4)),   # noche: fin con la fecha anterior
                fila('1158/X', h(2, 18), None, 'DANI CUATRO', 'Conductor', h(2, 18), None)], [])
    assert T.conductor('1156', t(1, 10)) == (['Ana Uno'], '')
    assert T.conductor('1156', t(1, 14, 30)) == (['Ana Uno'], 'Fuera de su turno, con el camión en ruta')
    assert T.conductor('1156', t(1, 15, 30)) == ([], '')
    assert T.conductor('1157', t(2, 3)) == (['Caro Tres'], '')
    assert T.conductor('1157', t(1, 17, 50)) == (['Caro Tres'], 'Ocurrió 10 min antes de empezar su turno')
    assert T.conductor('1158', t(3, 2)) == (['Dani Cuatro'], 'El turno no tiene hora de salida')
    assert T.conductor('9999', t(1, 10)) == ([], '')
    assert T.datos_hasta(t(2, 4, 30)) == t(1, 18) and T.datos_hasta(t(1, 1)) is None


if __name__ == '__main__':
    probar()
    print('ok')
