# 2026-12-18 · v1.61 · Resumen 24 h: subidas y bajadas del hollín

## Qué se pidió
«No me está comentando las subidas ni las bajadas del porcentaje de hollín» (sobre el Resumen 24 h de la v1.60).

## Qué cambió
Sección nueva **«Hollín: subidas y bajadas»** al final de la imagen del Resumen 24 h:
- Línea de resumen: con qué valor empezó, el máximo y el mínimo con su hora, la última lectura,
  cuántas veces subió o bajó y los puntos sumados. Si no hubo subidas o bajadas, dice «no subió» o «no bajó».
- Gráfica de las 24 h con las horas cada 3 h, la raya del umbral de la marca y una franja por cada
  regeneración, coloreada según su resultado (los mismos colores de la barra). Lleva etiquetas en
  picos y valles y corta la línea donde pasan más de 3 h sin lecturas.
- Lista de cada movimiento de 10 puntos o más, por hora. Cada uno muestra el valor de antes y de
  después, las horas y la duración, y un comentario:
  - «durante la regeneración de HH:MM (completa / no calentó lo suficiente / abortada)» o
    «sin testigo de regeneración en ese rato»;
  - en amarillo, «salto de +N pts en N s a las HH:MM» si dentro del tramo hubo un salto de 30 puntos
    o más entre dos lecturas separadas por menos de 2 min (caso 1159);
  - «N h sin lecturas en medio» si el tramo cruza un hueco de más de 3 h.
- Si hay más de 16 movimientos, se muestran los 16 más grandes y se dice cuántos hubo.

## Criterios
- Lecturas: `lecturasParaGrafica`, las mismas de la gráfica de la Ficha. Se descartan los valores
  sueltos fuera de rango.
- Tramos: `tramosHollin` (el zigzag de las etiquetas de la gráfica del expediente) con un corte de 10 pts,
  el mismo de `REGEN_CAIDA_MIN_PP`.
- No se dice «pasiva» ni otra causa: solo si había testigo de regeneración en ese rato.
- Los lapsos de menos de 2 min se muestran en segundos, que es el corte del salto.

## Pruebas
- `node --check` OK; sin líneas `; if (`.
- Navegador sin cabeza con datos reales:
  - 1159: 13 movimientos y 5 saltos marcados, entre ellos +148 pts en 5 s a las 22:51;
  - 1158: subió 4 → 24 % y no bajó.
- Sin errores de JS.
