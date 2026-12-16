# 2026-12-10 · v1.54 · La gráfica de hollín etiqueta también los movimientos medianos

**Pedido:** que la gráfica del expediente comente los cambios medianos de hollín, no solo los grandes.

**Cambio:** `TRAMO_HOLLIN_MIN_PP` pasa de 8 a 5 puntos. Un pico o valle se etiqueta (% y ▲/▼ cuánto subió o bajó)
cuando el hollín se devuelve 5 puntos o más desde ahí. Antes los vaivenes de 5 a 7 puntos quedaban dentro de un tramo
grande y no se veían. El texto de ayuda bajo la gráfica dice "cambios de 5 puntos o más".

Aplica al modal del expediente y a la imagen (Copiar/Descargar y la del bot de Telegram, que usa este mismo js).

**Prueba (1153, 10/12):** con 8 puntos salían 17 tramos; con 5, 22. Aparecen p. ej. +19 hasta 78 % (08/12 18:44),
−6, +13 hasta 61 % (10/12 06:47) y −5. Las etiquetas siguen sin encimarse: si una no cabe queda solo el punto.

**Archivos:** `seguimientoRegeneracion.parte.js`, `config.json` y `seguimientoRegeneracion.html` (1.54).
