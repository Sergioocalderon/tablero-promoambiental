# 2026-12-03 — v1.19: diseño estándar (el de Seguimiento de Temperatura)

**Qué cambió (pendiente del pedido del 2026-12-02: llevar el diseño de Temperatura a todos los add-ins). Solo aspecto:**
reglas, niveles Confirmado/Probable, descarte por regeneración, criticidad, filtros cruzados y tabla no cambian.
- Pasa de tema claro a azul marino (fondo #0D1526, paneles #152036, borde #2A3A57); la página llena todo el alto.
- Las 6 tarjetas de arriba: degradado, borde y brillo, con el icono en cuadro oscuro a la derecha. Tonos: Eventos y
  Vehículos azul, Confirmados/probables rojo, RPM pico naranja, Tiempo total gris, Más reincidente verde (sigue
  filtrando por ese vehículo con un clic; elegido = anillo verde).
- "Analizar rango" con degradado verde y brillo; fechas con sombra; chips de filtro sin elegir sobre el panel oscuro.
- Gráficas (Chart.js) con ejes y rejilla en gris sobre oscuro.

**Cómo se probó:** `node --check` y filtro de Copiloto; arnés local con datos reales de Geotab (solo `Get`) y captura en
Edge sin ventana (última semana: 636 eventos, 30 vehículos). No se probó dentro de MyGeotab.
