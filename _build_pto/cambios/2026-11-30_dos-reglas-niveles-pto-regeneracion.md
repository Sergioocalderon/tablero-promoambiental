# v2.0: dos reglas, PTO en dos niveles, sin regeneraciones y aviso de PTO sin señal

**Fecha:** 2026-11-30
**Versión:** sin versión (zip n.º 23 del 17-09) → 2.0
**Archivos:** `sobreRevolucionPTO.js`, `sobreRevolucionPTO.html`, `config.json` (nuevo), zip

## Contexto

Validación de la regla con datos reales de 30 días (8.120 eventos; se cruzaron 4.700 uno por uno):

- El 16-10-2026 se partió la regla en dos, por API, con el usuario Promoambiental (no desde este proyecto):
  - general: más de 1500 RPM de alta resolución, sin Mercedes;
  - exclusiva de Mercedes: más de 1600 RPM estándar.
  Este add-in seguía leyendo solo la general, con el filtro viejo de "Mercedes ≥ 1500", así que **desde el 16-10
  no mostraba ningún Mercedes**.
- Qué hay detrás de los candidatos de la regla:

  | Tipo | % | RPM pico (mediana) | Duración (mediana) |
  |---|---|---|---|
  | PTO dentro del evento | 10 % | 2.074 | 116 s |
  | PTO solo en ±3 min | 20 % | 1.835 | 57 s |
  | Regenerando (testigo en 1), sin PTO | 6 % | 1.904 | 48 s |
  | Sin PTO y sin regeneración | 64 % | 1.902 | 43 s |

- Geotab guarda unos 30 a 110 registros de PTO al día por móvil, ~1 por ciclo de compactación (no uno por segundo).
- El 1308-LSX408 no reporta PTO: 1 lectura en 7 días, en 0. Tiene 420 eventos en 30 días que no se pueden confirmar.

## Cambios

- **Las dos reglas**, buscadas por ID (respaldo por nombre). Cada una usa el diagnóstico de RPM de su propia
  condición para el pico. La de Mercedes es opcional: si falta, se sigue sin ella.
- **Se quitó `filtrarPorUmbralMercedes`**: la regla de Mercedes ya exige más de 1600 RPM.
- **Nivel de PTO por evento**:
  - "🔴 Confirmado": el pulso cae dentro del evento;
  - "🟠 Probable": el pulso solo cae en los ±3 min.
  Columna "PTO" ordenable, filtro "PTO" (Todos / Confirmado / Probable), KPI "Confirmados / probables" y una línea
  en el detalle de la fila. El filtro no bloquea el refresco automático, igual que la ciudad.
- **Descarte por regeneración**: el evento se descarta si el testigo de regeneración DPF
  (`a2MenjAEB90iHUfy6X1oc2A`) estaba en 1 al empezar o pasa a 1 durante el evento. Sin lecturas, no se descarta.
- **Aviso de PTO sin señal**: Geotab devuelve también la última lectura anterior a la ventana. Si la más nueva es de
  más de 24 h antes del último evento del vehículo, se avisa: "⚠️ 1308-LSX408: última lectura de PTO el … Sus N
  evento(s) no se pueden confirmar ni descartar." El aviso sale aunque no haya eventos que mostrar.
- Subtítulo del encabezado con los umbrales reales (ya no "RPM > 1300").
- `config.json` nuevo (el zip montado no lo traía) y `sobreRevolucionPTO.js?v=2.0` en el html.

## Verificación

- `node --check` sin errores.
- Prueba con API simulada (scratchpad `test_pto_dash.js`):
  - Confirmado y Probable bien clasificados; el evento sin pulso queda fuera;
  - vehículo con la última lectura de hace 3 días marcado sin señal;
  - evento con el testigo en 1 descartado;
  - pico del Mercedes con `DiagnosticEngineSpeedId`.
- **Sin probar dentro de MyGeotab.**
