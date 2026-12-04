# 2026-12-03 — v1.21: número de eventos encima de cada barra de la tendencia

**Pedido:** que la gráfica "Tendencia de eventos en el tiempo" muestre los datos (antes había que pasar el mouse).

**Cambio:**
- Se dibuja el número de eventos encima de cada barra, con un plugin propio de Chart.js (`valoresBarras`), sin librerías nuevas.
- Las barras en 0 no llevan número.
- Se dejaron 18 px arriba para que el número de la barra más alta no se corte.
