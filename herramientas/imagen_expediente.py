"""Imagen del "Expediente del móvil" (la misma del add-in Seguimiento de Regeneraciones DPF) para mandarla por Telegram.

No se redibuja en Python: se carga el js del add-in (_build_regeneracion_seguimiento/seguimientoRegeneracion.js) en un
navegador sin pantalla y se llama a su entrada `imagenExpediente`, así la imagen es idéntica a la del tablero.
Navegador: Google Chrome del sistema (viene instalado en los runners ubuntu-latest de GitHub) o el Chromium de
Playwright si está. Si no hay navegador o algo falla, devuelve None y el aviso sale solo con texto.

Pedido del usuario (2026-11-28): que el aviso de "próximo a regenerar" traiga de una vez la imagen del expediente.

    python imagen_expediente.py 1148        # prueba manual: genera la imagen de ese móvil en Descargas
"""
import base64
import json
import pathlib
import sys
from datetime import datetime, timedelta, timezone

CARPETA_REPO = pathlib.Path(__file__).resolve().parent.parent
JS_ADDIN = CARPETA_REPO / '_build_regeneracion_seguimiento' / 'seguimientoRegeneracion.js'

# Mismos diagnósticos y ventanas que el add-in (logica_1_hollin.js y seguimientoRegeneracion.parte.js).
DIAGNOSTICOS = {
    'hollin': ('aYtF4cSGobUSRCKo8yfjyIg', 48),                          # horas
    'regen': ('a2MenjAEB90iHUfy6X1oc2A', 48),
    'lampara': ('DiagnosticDieselParticulateFilterLampId', 14 * 24),
    'interruptor': ('aXfHYX0HFtUaOOr_scNuSsg', 14 * 24),
    'ignicion': ('DiagnosticIgnitionId', 14 * 24),
}


def _fm(t):
    return t.strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def filas_vehiculo(api, id_veh, ahora=None):
    """{señal: [{dateTime, data}]} de un vehículo, con las ventanas del add-in. Una sola multi_call."""
    ahora = ahora or datetime.now(timezone.utc)
    claves = list(DIAGNOSTICOS)
    llamadas = [('Get', {'typeName': 'StatusData', 'search': {
        'deviceSearch': {'id': id_veh}, 'diagnosticSearch': {'id': DIAGNOSTICOS[k][0]},
        'fromDate': _fm(ahora - timedelta(hours=DIAGNOSTICOS[k][1])), 'toDate': _fm(ahora)}}) for k in claves]
    res = api.multi_call(llamadas)
    return {k: [{'dateTime': (x['dateTime'].isoformat() if hasattr(x['dateTime'], 'isoformat') else str(x['dateTime'])), 'data': x['data']}
                for x in (lote or [])] for k, lote in zip(claves, res)}


def _lanzar(p):
    for opciones in ({'channel': 'chrome'}, {}):       # Chrome del sistema primero; si no, el Chromium de Playwright
        try:
            return p.chromium.launch(**opciones)
        except Exception as e:  # noqa: BLE001 -- se prueba la siguiente opción
            ultimo = e
    raise ultimo


def png_expediente(vehiculo, filas, ahora=None):
    """vehiculo = {id, nombre, ciudad, marca}. Devuelve los bytes del PNG, o None si no se pudo (se explica por consola)."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print('(imagen del expediente: falta playwright -- pip install playwright; el aviso sale solo con texto)')
        return None
    ahora = ahora or datetime.now(timezone.utc)
    html = ('<!doctype html><html><head><meta charset="utf-8"></head><body><script>var geotab = { addin: {} };</script>'
            '<script>' + JS_ADDIN.read_text(encoding='utf-8') + '</script></body></html>')
    entrada = {'ahora': int(ahora.timestamp() * 1000), 'vehiculo': vehiculo, 'filas': filas}
    try:
        with sync_playwright() as p:
            navegador = _lanzar(p)
            try:
                pagina = navegador.new_page()
                pagina.set_content(html)
                b64 = pagina.evaluate('e => geotab.addin.seguimientoRegeneracion().imagenExpediente(e)', entrada)
            finally:
                navegador.close()
        return base64.b64decode(b64)
    except Exception as e:  # noqa: BLE001 -- una imagen que falla no debe tumbar el aviso
        print(f'(imagen del expediente de {vehiculo.get("nombre")}: no se pudo generar -- {e})')
        return None


def png_expediente_desde_geotab(api, vehiculo, ahora=None):
    return png_expediente(vehiculo, filas_vehiculo(api, vehiculo['id'], ahora), ahora)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    import geotab_comun as gc
    movil = sys.argv[1]
    api = gc.conectar_geotab()
    dev = next(d for d in api.get('Device', search={'fromDate': datetime.now(timezone.utc)}) if d['name'].startswith(movil))
    png = png_expediente_desde_geotab(api, {'id': dev['id'], 'nombre': dev['name'], 'ciudad': '—', 'marca': '—'})
    if png:
        destino = pathlib.Path.home() / 'Downloads' / f'Expediente_{dev["name"]}.png'
        destino.write_bytes(png)
        print('Imagen:', destino)
