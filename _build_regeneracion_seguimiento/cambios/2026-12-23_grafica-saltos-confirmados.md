# v1.67 — La gráfica de hollín ya no esconde saltos que se repiten (2026-12-23)

## Qué pasaba
Caso 1156-NWX542, 23/12 01:26: la tarjeta «Hollín actual» decía 85 % y la gráfica terminaba en 35 %.
Geotab reportó 11 → 35 → 85 → 85 % en 13 segundos y 78 % cuatro minutos después: el motor recalcula el
hollín unos 10 min después de terminar la regeneración. La gráfica trataba como ruido toda subida de 40
puntos o más en menos de 5 min, aunque se repitiera; la tarjeta sí usaba la lectura.

## Qué cambia
- `lecturasParaGrafica` (`_build_regeneracion_comun/logica_1_hollin.js`): una subida brusca solo se esconde
  si la lectura siguiente no la repite (pico suelto). Si se repite, se dibuja y la línea sigue desde ahí.
  Si es la última lectura, se dibuja (la tarjeta también la muestra).
- Lecturas de techo (≥ 199 %): igual que antes (sueltas fuera, repetidas dentro).
- Afecta todo lo que dibuja con esa función en este add-in: expediente, Ficha del vehículo, informe de turno,
  «Resumen 24 h» y la imagen del expediente que manda el bot (carga este mismo JS).

## Qué NO cambia
- La detección de regeneraciones y sus conteos (`limpiarLecturasHollin`, igual que el script Python).
- La tarjeta «Hollín actual».

## Comprobado
- Pruebas con el caso 1156, un pico suelto, salto final, techo suelto/repetido y salto seguido de techo.
- Imagen del expediente del 1156 a las 01:30: tarjeta 64 % y gráfica terminando en 64 %.
