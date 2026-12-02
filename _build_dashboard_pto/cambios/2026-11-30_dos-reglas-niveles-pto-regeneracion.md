# v1.18: dos reglas, PTO en dos niveles, sin regeneraciones y aviso de PTO sin señal

**Fecha:** 2026-11-30
**Versión:** 1.17 → 1.18
**Archivos:** `dashboardAnalisisPTO.js`, `dashboardAnalisisPTO.html`, `config.json`, zip

## Contexto

Es el mismo cambio que `_build_pto/cambios/2026-11-30_dos-reglas-niveles-pto-regeneracion.md`, que tiene las cifras
medidas. En resumen:

- desde el 16-10 la sobre-revolución con PTO son dos reglas (general > 1500 RPM y Mercedes > 1600 RPM), y este
  tablero solo leía la general;
- de los candidatos, el 10 % tiene el PTO dentro del evento, el 20 % solo en ±3 min y el 6 % es regeneración;
- el 1308 no reporta PTO.

Los dos add-ins se cambian juntos para que den las mismas cifras.

## Cambios

- `obtenerIdRegla` → `obtenerReglas` (las dos reglas por ID, respaldo por nombre; la de Mercedes es opcional).
  `obtenerEventosCandidatos` junta los eventos de ambas.
- `agregarPicoRpm` consulta cada diagnóstico de RPM por separado y en serie: alta resolución para la general,
  `DiagnosticEngineSpeedId` para la de Mercedes.
- Se quitaron `filtrarPorUmbralMercedes` y `UMBRAL_RPM_MERCEDES`. En el historial por vehículo el RPM ya no se pinta
  rojo por pasar de 1500, porque ahora lo cumplen todos.
- `confirmarPtoCercano` marca `nivelPto` (Confirmado / Probable) y detecta vehículos sin señal de PTO (última
  lectura de más de 24 h antes de su último evento).
- `descartarRegeneracion` es nuevo: testigo DPF en 1 al empezar o durante el evento. Usa una ventana por vehículo,
  como el PTO, con el diagnóstico de baja densidad.
- **El periodo anterior pasa por los mismos filtros** (dos reglas, PTO y regeneración), para comparar de igual a igual.
- En pantalla:
  - KPI "Eventos con PTO" (antes "con PTO confirmado") y KPI nuevo "Confirmados / probables";
  - chips de filtro "PTO" (Confirmado / Probable), conectados al cross-filter (`CF.nivel`) y al banner;
  - columna "Confirmados" en la tabla de vehículos y columna "PTO" en el historial;
  - panel de avisos debajo de los KPIs: vehículos sin señal de PTO y eventos descartados por regeneración.
- `dashboardAnalisisPTO.js?v=1.18` en el html.

## Ojo

- La criticidad por vehículo (600/200/50 eventos) se calibró contra candidatos crudos y ahora el conteo incluye los
  Probables. No se recalibró.
- Agrega una consulta de StatusData por vehículo (el testigo de regeneración) solo sobre los eventos con PTO. Es de
  baja densidad: no debería pesar como el RPM.

## Verificación

- `node --check` sin errores y la misma prueba con API simulada que el add-in en vivo: pasa.
- **Sin probar dentro de MyGeotab.**
