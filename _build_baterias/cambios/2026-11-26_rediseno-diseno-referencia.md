# v1.4 — Pantalla rediseñada según el diseño de referencia (2026-11-26)

## Por qué
El usuario mandó un diseño de referencia y pidió mejorar la pantalla.
El diseño traía voltajes de ejemplo (12 V: crítico < 11,5 V, alerta 11,5–12,2 V) y vehículos inventados. Solo se
tomó la distribución. Los estados, umbrales y cálculos siguen siendo los nuestros (`logica.js` no cambia), incluidos
los límites de 24 V sin ESR.

## Cambios en pantalla
- **Recuadros grandes de color**:
  - "Total vehículos", con un ícono de camión;
  - uno por estado: Alerta rojo, Revisar naranja, Vigilar ámbar, Normal verde, Sin datos gris.
  - Clic en un recuadro filtra la tabla por ese estado, como antes. El recuadro elegido queda resaltado.
- **Tabla más corta:**
  - Columnas: Vehículo (con marca y 12/24 V), Ciudad, Último dato, Mín. al arrancar, ESR, Estado, mini-gráfica, Motivo y "Ver detalle".
  - El estado va en una pastilla de color sólido.
  - **Mini-gráfica**: mínimo al arrancar de los últimos 14 días, mediana diaria. Al pasar el mouse muestra el valor de
    cada día. Con menos de 2 días de datos se muestra "—".
  - Fuente, cambio vs semana previa, recuperación y arranques 7 d pasan al detalle del vehículo. Siguen completos en el CSV.
- **Detalle del vehículo**: recuadros con fuente, ESR, mínimo al arrancar, cambio vs semana previa, recuperación,
  % sin recuperar, arranques 7 d y último dato, encima de la gráfica de siempre.
- **Panel lateral**:
  - "Alertas": los vehículos en Alerta y Revisar con su motivo. Clic abre el detalle.
  - "Filtros rápidos", cada uno con su cantidad y se quita con otro clic:
    - Sin datos nuevos;
    - No recupera tras arrancar;
    - El mínimo cayó vs semana previa;
    - 24 V sin ESR de referencia.
- El buscador va primero, con el texto "Buscar vehículo…".
- En pantallas angostas el panel lateral baja debajo de la tabla.
- El html carga `validacionBaterias.js?v=<versión>`, para que el navegador no se quede con la versión vieja guardada.

Probado en el navegador con datos de ejemplo en escritorio (1500 px) y celular (420 px): sin errores. El filtro rápido
"No recupera" deja 1 fila, como se esperaba.
