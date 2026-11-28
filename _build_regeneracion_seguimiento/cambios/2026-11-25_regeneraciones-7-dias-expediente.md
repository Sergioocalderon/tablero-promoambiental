# v1.19 — Regeneraciones de los últimos 7 días en el expediente (2026-11-25)

## Por qué
El usuario pidió ver las regeneraciones de cada móvil como eventos, "de forma fácil y sencilla, cuánto duraron",
con el mismo estilo del informe de eventos de temperatura del 1153: un resumen y una tarjeta por evento.

## Cambios
- Al final del expediente del móvil, una sección nueva: **Regeneraciones de los últimos 7 días**. Se consulta en
  Geotab solo ese móvil al abrir el expediente (testigo de regeneración, hollín, temperatura de entrada del DPF y
  botón manual). No hace más lenta la carga del tablero.
- **Resumen:** cuántas regeneraciones hubo, el tiempo total regenerando, la más larga y cuántas fueron efectivas.
- **Barras:** cuánto duró cada regeneración, la más reciente arriba, con el hollín antes → mínimo y el resultado.
- **Una tarjeta por regeneración:** tipo (automática o manual, con la hora del botón), resultado, duración, inicio,
  fin, hollín antes → mínimo, temperatura máxima del DPF y la gráfica del hollín desde 90 min antes hasta 90 min
  después. La gráfica marca la franja del testigo, el botón manual, las etiquetas "Antes" y "Mín", y una línea
  discontinua donde no hubo lecturas.

## Criterios (los mismos del informe Foton y del 1158/1159)
- Regeneración = testigo en 1. El valor 2 ("necesaria") no cuenta, porque el motor no está regenerando.
  Rachas separadas por menos de 15 min se juntan.
- Resultados:
  - **Efectiva:** el hollín bajó 10 puntos o más y la entrada del DPF llegó a 450 °C.
  - **Bajó el hollín (el DPF no llegó a 450 °C):** caso 1157, 24/11: bajó 66 puntos con 441 °C.
  - **No bajó el hollín.**
  - **No calentó el filtro:** menos de 100 °C.
  - **Abortada:** menos de 2 min.
  - **Sin hollín para medir:** caso 1148, sin lecturas de hollín del 19/11 03:38 al 20/11 17:54.
  - **En curso.**
- Hollín "antes": la última lectura hasta 3 h antes del inicio. "Mín": la más baja hasta 1 h después del fin.
  Si falta un dato se muestra "—"; nunca se rellena.

## No cambia
- El tablero, sus estados ni la imagen para compartir: la imagen sigue mostrando el expediente sin esta sección.
