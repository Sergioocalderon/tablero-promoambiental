"""Ensambla el add-in "Seguimiento de Temperatura del Motor" de MyGeotab a partir de sus piezas.

    _build_temperatura/logica.js                    lógica pura (reglas -> episodios) -- se prueba aparte
    _build_temperatura/datos.js                     API de Geotab, alcance, reglas, eventos y refrigerante
    _build_regeneracion_comun/ui.js               kit de diseño compartido con los demás add-ins
    _build_temperatura/seguimientoTemperatura.parte.js  pantalla
    _build_temperatura/config.json                  manifiesto (nombre y versión)

Escribe seguimientoTemperatura.js y seguimientoTemperatura.html en _build_temperatura/ (ARCHIVOS
GENERADOS: se editan las piezas, no el resultado) y arma SeguimientoTemperatura_addin.zip en la
raíz del repo, listo para subir a MyGeotab.

    python construir_addin_temperatura.py
"""
import json
import pathlib
import zipfile

from revisar_filtro_copiloto import exigir_sin_bloqueos   # filtro WAF de Copiloto (informe Connect 25/11/2026)

CARPETA_REPO = pathlib.Path(__file__).resolve().parent.parent
CARPETA = CARPETA_REPO / '_build_temperatura'
UI_COMUN = CARPETA_REPO / '_build_regeneracion_comun' / 'ui.js'
ARCHIVO = 'seguimientoTemperatura'

CABECERA_JS = """/* ARCHIVO GENERADO por herramientas/construir_addin_temperatura.py -- NO EDITAR A MANO.
   Editar _build_temperatura/*.js (o _build_regeneracion_comun/ui.js) y volver a ejecutar el script. */

geotab.addin.seguimientoTemperatura = function () {
  'use strict';
"""

HTML = """<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <!-- Geotab elimina las etiquetas <style>: todo el estilo se aplica por JS (CSSOM) en seguimientoTemperatura.js -->
</head>
<body>
  <div id="seguimientoTemperaturaRoot"></div>
  <!-- ?v= obliga al navegador a bajar el js nuevo en cada versión (si no, MyGeotab sirve el viejo de caché) -->
  <script src="seguimientoTemperatura.js?v=__VERSION__"></script>
  <!-- voz Dora grabada (herramientas/grabar_voz_dora.py); va al final para no frenar la pantalla -->
  <script src="vozDora.js?v=__VERSION__"></script>
</body>
</html>
"""


def main():
    piezas = [CARPETA / 'logica.js', CARPETA / 'datos.js', UI_COMUN, CARPETA / f'{ARCHIVO}.parte.js']
    js = CABECERA_JS + ''.join(p.read_text(encoding='utf-8') for p in piezas) + '\n};\n'
    exigir_sin_bloqueos(js, f'{ARCHIVO}.js')
    (CARPETA / f'{ARCHIVO}.js').write_text(js, encoding='utf-8', newline='\n')
    config = json.loads((CARPETA / 'config.json').read_text(encoding='utf-8'))
    (CARPETA / f'{ARCHIVO}.html').write_text(HTML.replace('__VERSION__', config['version']), encoding='utf-8', newline='\n')
    destino = CARPETA_REPO / 'SeguimientoTemperatura_addin.zip'
    with zipfile.ZipFile(destino, 'w', zipfile.ZIP_DEFLATED) as z:
        voz = CARPETA / 'vozDora.js'
        if not voz.exists():
            raise SystemExit('Falta vozDora.js: correr primero herramientas/grabar_voz_dora.py')
        exigir_sin_bloqueos(voz.read_text(encoding='utf-8'), 'vozDora.js')
        for f in ('config.json', f'{ARCHIVO}.html', f'{ARCHIVO}.js', 'vozDora.js'):
            z.write(CARPETA / f, f)
    print(f"{config['name']} v{config['version']}: {destino.name} ({destino.stat().st_size // 1024} KB, {len(js.splitlines())} líneas de JS)")


if __name__ == '__main__':
    main()
