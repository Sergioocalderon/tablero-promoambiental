# 2026-12-03 — v1.43: Dora dice el hollín en todos los avisos

**Qué cambió (pedido del usuario: "necesito que Dora me nombre también los porcentajes de hollín de las unidades"):**
los cambios de estado que no decían el porcentaje ahora terminan con "Hollín en N por ciento.":
- Oprimió el botón y no regeneró · Se encendió la lámpara del filtro · Empezó la regeneración manual ·
  Oprimieron el botón de regeneración · Empezó a regenerar sola.

Ya lo decían: Parar, Próximos, Revisar, Llamar y Terminó la regeneración. Si el vehículo no tiene lectura de hollín,
el aviso sale sin el número (no se inventa).

Las frases ya estaban grabadas con Dora (40 a 299 %); no hubo que grabar nada.

**Cómo se probó:** build, `node --check` y filtro de Copiloto. No se escuchó dentro de MyGeotab.
