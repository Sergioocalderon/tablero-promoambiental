# v1.9: al activar el sonido se anuncia lo que ya está en alarma

**Fecha:** 2026-12-01
**Versión:** 1.8 → 1.9
**Archivos:** `seguimientoVelocidad.parte.js`, `config.json`, zip

## Contexto

El usuario vio el QZZ354 en alarma (74 km/h) y no oyó nada: el sonido estaba apagado, y aunque lo activara, el
add-in solo avisa cuando un vehículo ENTRA en alarma, así que el que ya estaba no se habría dicho nunca.

## Cambios

- Al hacer clic en "Sonido apagado (clic para activar)" se olvidan las alarmas ya vistas: en el siguiente refresco
  (máximo 15 s) suenan el pitido y la voz de Dora con lo que esté en alarma en ese momento.

## Verificación

- `node --check` sin errores. **Sin probar dentro de MyGeotab.**
