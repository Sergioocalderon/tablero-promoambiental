"""Detecta líneas de JS que el filtro de seguridad (WAF) del portal Copiloto / Divemotor Connect confunde con inyección
y por las que rechaza el guardado del add-in con un 403 sin mensaje claro: varias instrucciones en la misma línea con un
'; if (' (informe de Connect del 25/11/2026, Baterías y Velocidad). Arreglo: poner el 'if' en su propia línea.

Uso:  python herramientas/revisar_filtro_copiloto.py <archivo.js> [...]   (sale con código 1 si encuentra alguna)
Los scripts construir_addin*.py lo llaman sobre el JS generado antes de armar el zip.
"""
import re
import sys

PATRON = re.compile(r';[ \t]*if[ \t]*\(')


def lineas_bloqueables(texto):
    """[(número de línea, línea)] con '; if ('. El filtro lee el texto crudo: también cuenta dentro de textos y comentarios."""
    return [(n, l.strip()) for n, l in enumerate(texto.splitlines(), 1) if PATRON.search(l)]


def exigir_sin_bloqueos(texto, nombre):
    """Lanza error si el JS tiene líneas que el filtro de Copiloto rechazaría."""
    malas = lineas_bloqueables(texto)
    if malas:
        detalle = '\n'.join(f'  línea {n}: {l[:140]}' for n, l in malas[:20])
        raise SystemExit(f'{nombre}: {len(malas)} línea(s) con "; if (" que el filtro de Copiloto rechaza al guardar. '
                         f'Poner cada "if" en su propia línea (en las piezas, no en el generado):\n{detalle}')


assert [n for n, _ in lineas_bloqueables("a = 1; if (a) b();\nx = 'texto; if (y)';\nif (a) {\n")] == [1, 2]

if __name__ == '__main__':
    hay = False
    for ruta in sys.argv[1:]:
        for n, l in lineas_bloqueables(open(ruta, encoding='utf-8').read()):
            hay = True
            print(f'{ruta}:{n}: {l[:160]}')
    sys.exit(1 if hay else 0)
