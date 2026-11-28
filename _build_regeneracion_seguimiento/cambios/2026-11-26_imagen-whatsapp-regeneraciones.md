# v1.22 — La imagen para WhatsApp lleva las regeneraciones de 7 días (2026-11-26)

## Por qué
El usuario pidió que la imagen que se copia o descarga para WhatsApp tenga el mismo formato de tarjetas que la sección
"Regeneraciones de los últimos 7 días" del expediente (v1.19). Hasta ahora la imagen terminaba en la gráfica de hollín de 48 h.

## Cambios
- Debajo de la gráfica de 48 h, la imagen agrega la sección **Regeneraciones de los últimos 7 días**:
  - los 4 recuadros del resumen: cuántas, tiempo total, la más larga y cuántas efectivas;
  - las barras de duración de **todas** las regeneraciones, la más reciente arriba;
  - la **tarjeta completa de las 3 más recientes**: duración, inicio, fin, hollín, temperatura máxima del DPF y gráfica.
- Si hay más de 3, la imagen lo dice: "se muestran las 3 más recientes de N; el detalle de todas está en el expediente
  del tablero". Con 18 o 19 regeneraciones en 7 días (caso 1148) las tarjetas de todas harían una imagen ilegible en el celular.
- Vale para las dos formas de sacar la imagen: el botón de WhatsApp de cada fila del tablero y los botones
  Copiar/Descargar del expediente.
- Si se oprime "Copiar imagen" mientras la sección todavía carga, la imagen espera a que termine. Si la consulta falló,
  la imagen sale sin la sección, como antes.
- Sin testigo de regeneración o sin regeneraciones en 7 días, la imagen lo dice en una línea.

Probado generando la imagen con datos reales de 1157 (5 regeneraciones) y 1148 (19).
