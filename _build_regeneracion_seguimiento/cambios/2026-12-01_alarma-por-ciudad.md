# v1.35: la alarma suena solo para la ciudad elegida

**Fecha:** 2026-12-01
**Versión:** 1.34 → 1.35
**Archivos:** `seguimientoRegeneracion.parte.js`, `config.json`, zip

## Contexto

El usuario pidió que, al elegir una ciudad (p. ej. Bogotá), la alarma y la voz solo avisen de esa ciudad. Antes la
alarma vigilaba y sonaba para toda la flota aunque la pantalla estuviera filtrada.

## Cambios

- Suenan, hablan y se muestran en el aviso solo las alertas nuevas de la ciudad del base elegida (también "Parar el vehículo", que antes sonaba para toda la flota).
- Se sigue llevando la cuenta de toda la flota: lo nuevo de otras ciudades queda como visto, así que al volver a
  "Todas" no suena de golpe lo que ya pasó.

## Verificación

- `node --check` sin errores. Prueba en node (Velocidad): con Bogotá suena solo el móvil de Bogotá; al pasar a
  Todas no repite el de Zipaquirá.
- **Sin probar dentro de MyGeotab.**
