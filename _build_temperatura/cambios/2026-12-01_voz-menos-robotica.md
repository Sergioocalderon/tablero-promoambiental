# v1.3: voz menos robótica

**Fecha:** 2026-12-01
**Versión:** 1.2 → 1.3
**Archivos:** `_build_regeneracion_comun/ui.js` (voz compartida), `config.json`, zip

## Contexto

El usuario oyó la voz muy robótica. El navegador carga sus voces tarde: el primer `getVoices()` viene vacío y la
alerta salía con la voz por defecto de Windows (Sabina o Helena, de escritorio), aunque Salomé estuviera disponible.

## Cambios

- Las voces se piden al cargar el add-in, para que estén listas cuando llegue la primera alerta.
- Orden de elección: Salomé → otra voz natural o en línea (Edge "Natural"/"Online") → voz "Google" (Chrome) → voz de
  Colombia → cualquier voz en español. Las de escritorio de Windows quedan al final.
- Al pasar el mouse por 🔊 se ve qué voz está usando ese navegador.
- Trae también "Y una alerta más" en lugar de "Y 1 alertas más".

## Verificación

- `node --check` sin errores; prueba en node de la elección de voz con listas simuladas (Edge con Salomé, Chrome,
  Edge sin Salomé).
- **Sin probar dentro de MyGeotab.**
