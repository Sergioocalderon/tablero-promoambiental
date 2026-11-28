# v1.27 — Las etiquetas de picos y valles ya no se enciman (2026-11-26)

## Por qué
Con la v1.26 el usuario por fin vio las etiquetas en el modal, pero en el 1148 (48 h con muchas regeneraciones) quedaban
unas encima de otras: "▲ +90" sobre "171 %", "−16" con "90 %", etc.

## Cambios (modal e imagen de WhatsApp, misma función `svgHollin`)
- Las etiquetas se ubican en orden de importancia: primero el pico más alto de la gráfica y luego los cambios más grandes.
- Cada etiqueta prueba arriba y abajo del punto, y luego un poco más lejos. Si choca con otra etiqueta o con un rótulo fijo,
  pasa a la siguiente posición. Los rótulos fijos son el valor de la última lectura, "Umbral N %" y BAJA/MEDIA/ALTA.
- Si no cabe en ningún lado, queda solo el punto de color y el valor se ve con el cursor.

Probado con datos reales de 48 h del 1148, 1151 y 1156: ningún texto se cruza con otro.
En el 1148 quedan sin texto 2 valles de 4 que hay entre picos muy juntos.
