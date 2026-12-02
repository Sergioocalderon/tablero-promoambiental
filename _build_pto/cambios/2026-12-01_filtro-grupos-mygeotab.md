# 2026-12-01 — v2.1: diseño de Alertas por Severidad y filtro "Grupos" de MyGeotab

**Qué cambió:**
- **Interfaz rehecha con el diseño de "Alertas por Severidad"** (el usuario lo pidió como estándar para todos
  los add-ins): encabezado "Centro de control de telemetría" con la luz de "Actualizado … · cada 10 min";
  3 tarjetas grandes con borde de color (Confirmados en rojo, Probables en naranja, Vehículos involucrados en verde
  con barra confirmados/probables, RPM máximo y tiempo total); clic en Confirmados o Probables filtra por ese nivel.
- "Más reincidentes" como fichas (clic = filtrar por ese vehículo). Reemplaza la gráfica Top 5, así que ya no se
  carga Chart.js.
- Barra de control única: rango de fechas en ventana flotante ("Aplicar" = rango fijo, "Últimas 5 horas" = en vivo),
  búsqueda, ciudad, nivel de PTO, turno, RPM mínimo, "Limpiar filtros", botón "Tripulaciones" (punto verde =
  cargado, naranja = falta) y "Actualizar" con el icono girando mientras carga.
- Resultados "Por vehículo" (tarjeta por móvil, ordenadas por confirmados) o "Más recientes primero" (toda la
  flota, clic en el móvil = filtrar). Filas teñidas por nivel, columna "Cruce con PTO" corta ("PTO 14:48:48 · 45 s
  después", el texto completo al pasar el ratón). La vista elegida se recuerda.
- En los refrescos se queda lo que había en pantalla mientras llega lo nuevo (antes se borraba con "Cargando…").
- Respeta la barra **"Grupos" de MyGeotab**: tabla, tarjetas, reincidentes y lista de ciudades solo con los
  vehículos de los grupos elegidos (o subgrupos). Se combina con el filtro de ciudad del add-in.

**Sin cambios:** la consulta (dos reglas, confirmación del PTO, descarte por regeneración, pico de RPM,
tripulaciones, refresco cada 10 min y su bloqueo con filtros finos).

**Cómo se probó:** arnés local que responde las llamadas de la API con datos reales de Geotab (solo `Get`) y
captura en Edge sin ventana: 46 eventos de 8 vehículos en las últimas 5 h; con el grupo PROMO VALLE elegido, solo
los del 3096. No se probó dentro de MyGeotab ni la carga del Excel de tripulaciones.
