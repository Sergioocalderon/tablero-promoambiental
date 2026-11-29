# v1.33 — El barrido mostraba un hollín viejo cuando el sensor se queda pegado arriba (2026-11-28)

## Problema (lo reportó el usuario con el 1148-NWW623)
- La pestaña Barrido decía **95 %, lectura del 27-nov 23:49 (hace 4,7 h)**. El expediente del mismo carro decía **233 %**.
- Lo que muestra Geotab: el hollín pasó de 95 a 233 % entre las 23:49 y las 23:54, y siguió en 233 % hasta las 02:35. Fueron 17 lecturas seguidas.

## Causa
- Con la regeneración activa, el barrido usa el hollín de la regeneración. Esa lectura descarta las de 199 % o más (techo del sensor) y los saltos de 40 puntos en menos de 5 min.
- La serie pegada en el techo solo se tomaba como lectura actual si tenía menos de 90 min. Pasado ese tiempo, el tablero volvía a la última lectura "limpia": el 95 % de 5 h antes.
- Por lo mismo, el carro no salía en "Parar el vehículo" (150 % o más), aunque estaba en 233 %.

## Cambio
- Si la serie en el techo es más nueva que la última lectura limpia, ahora es la lectura actual aunque tenga más de 90 min.
- Lo que se evalúa no cambia: "Validar el sistema" y los demás estados siguen pidiendo una lectura de los últimos 90 min.
- Efecto: el barrido, la tabla y "Parar el vehículo" muestran 233 % con su hora real, igual que el expediente.

## No probado
- Dentro de MyGeotab.
