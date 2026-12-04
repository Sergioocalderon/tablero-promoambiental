"""Ensambla el add-in "Seguimiento de Velocidad" de MyGeotab a partir de sus piezas.

    _build_velocidad/logica.js                    lógica pura (velocidad sostenida, severidad) -- se prueba aparte
    _build_velocidad/datos.js                     API de Geotab, alcance y lectura de la velocidad del motor
    _build_regeneracion_comun/ui.js               kit de diseño compartido con los demás add-ins
    _build_velocidad/historico.js                    pestaña "Histórico por ciudad" (antes de la .parte.js, que termina en return)
    _build_velocidad/seguimientoVelocidad.parte.js  pantalla
    _build_velocidad/config.json                  manifiesto (nombre y versión)

Escribe seguimientoVelocidad.js y seguimientoVelocidad.html en _build_velocidad/ (ARCHIVOS
GENERADOS: se editan las piezas, no el resultado) y arma SeguimientoVelocidad_addin.zip en la
raíz del repo, listo para subir a MyGeotab.

    python construir_addin_velocidad.py
"""
import json
import pathlib
import zipfile

from revisar_filtro_copiloto import exigir_sin_bloqueos   # filtro WAF de Copiloto (informe Connect 25/11/2026)

CARPETA_REPO = pathlib.Path(__file__).resolve().parent.parent
CARPETA = CARPETA_REPO / '_build_velocidad'
UI_COMUN = CARPETA_REPO / '_build_regeneracion_comun' / 'ui.js'
ARCHIVO = 'seguimientoVelocidad'

CABECERA_JS = """/* ARCHIVO GENERADO por herramientas/construir_addin_velocidad.py -- NO EDITAR A MANO.
   Editar _build_velocidad/*.js (o _build_regeneracion_comun/ui.js) y volver a ejecutar el script. */

geotab.addin.seguimientoVelocidad = function () {
  'use strict';
"""

HTML = """<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <!-- Geotab elimina las etiquetas <style>: todo el estilo se aplica por JS (CSSOM) en seguimientoVelocidad.js -->
</head>
<body>
  <div id="seguimientoVelocidadRoot"></div>
  <!-- ?v= obliga al navegador a bajar el js nuevo en cada versión (si no, MyGeotab sirve el viejo de caché) -->
  <script src="seguimientoVelocidad.js?v=__VERSION__"></script>
  <!-- voz Dora grabada (herramientas/grabar_voz_dora.py); va al final para no frenar la pantalla -->
  <script src="vozDora.js?v=__VERSION__"></script>
</body>
</html>
"""


def main():
    piezas = [CARPETA / 'logica.js', CARPETA / 'datos.js', UI_COMUN, CARPETA / 'historico.js', CARPETA / f'{ARCHIVO}.parte.js']
    js = CABECERA_JS + ''.join(p.read_text(encoding='utf-8') for p in piezas) + '\n};\n'
    exigir_sin_bloqueos(js, f'{ARCHIVO}.js')
    (CARPETA / f'{ARCHIVO}.js').write_text(js, encoding='utf-8', newline='\n')
    config = json.loads((CARPETA / 'config.json').read_text(encoding='utf-8'))
    (CARPETA / f'{ARCHIVO}.html').write_text(HTML.replace('__VERSION__', config['version']), encoding='utf-8', newline='\n')
    destino = CARPETA_REPO / 'SeguimientoVelocidad_addin.zip'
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
