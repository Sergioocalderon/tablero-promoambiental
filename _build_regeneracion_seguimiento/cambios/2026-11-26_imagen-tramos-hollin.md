# v1.23 — Imagen para WhatsApp: % de cada pico y valle sobre la gráfica (2026-11-26)

## Por qué
El usuario mandó la imagen del 1151 (26/11 01:15). Quiere enviar esa misma imagen, pero que en la gráfica se vean los
porcentajes de subida y bajada, porque en el celular no se distingue cuánto sube y cuánto baja el hollín.

Primero se probó a cambiar la gráfica por una lista de tramos. El usuario la rechazó: quiere la gráfica, solo con los
porcentajes. Esta versión deja la gráfica.

## Cambios
- **Solo en la imagen para WhatsApp**, la gráfica de 48 h lleva una etiqueta en letra grande en cada pico y cada valle:
  - el % de ese punto;
  - debajo, cuánto subió (▲ rojo, "+43") o bajó (▼ verde, "−54") desde el extremo anterior.
- Los picos llevan la etiqueta arriba y los valles abajo; si no cabe, va al otro lado.
- El último extremo, si está pegado a la lectura más reciente, solo muestra cuánto subió o bajó, para no repetir el valor
  actual que ya está al final de la línea.
- Cómo se eligen los picos y valles: un extremo cuenta cuando el hollín cambia de rumbo 8 puntos o más. Los vaivenes menores
  no llevan etiqueta.
- La nota al pie de la imagen explica las etiquetas.
- En el modal del tablero la gráfica no cambia: no lleva etiquetas, porque ahí está el cursor.

Probado con los datos reales del 1151 (24/11 01:15 a 26/11 01:15): 8 picos y valles, sin etiquetas encimadas.
