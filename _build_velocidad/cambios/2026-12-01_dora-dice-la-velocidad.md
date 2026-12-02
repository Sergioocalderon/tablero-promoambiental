# v1.10: la voz dice también la velocidad

**Fecha:** 2026-12-01
**Versión:** 1.9 → 1.10
**Archivos:** `seguimientoVelocidad.parte.js`, `_build_regeneracion_comun/ui.js` (`frasesParaDecir`), `herramientas/grabar_voz_dora.py`, `vozDora.js`, `config.json`, zip

## Contexto

Con la v1.9 ya sonó, pero el usuario quiere oír la velocidad. Las frases de Dora se graban completas y no pueden
llevar el número de cada combinación, así que el número va en una segunda oración, también grabada completa: la
unión cae en la pausa entre oraciones.

## Cambios

- Cada alerta dice dos oraciones: "Móvil once cuarenta y nueve, exceso de velocidad, severidad alta." y "Va a
  setenta y cuatro kilómetros por hora." La velocidad es la de ahora (el número grande de la tarjeta).
- `grabar_voz_dora.py` graba "Va a N kilómetros por hora." de 50 a 140 (91 frases, solo para Velocidad). Fuera de
  ese rango la dice la voz del navegador.
- `frasesParaDecir` acepta una alerta con varias oraciones: el tope de 3 cuenta alertas, no oraciones.
- El zip pasa a ~4,7 MB.

## Verificación

- `node --check` sin errores; prueba en node: móvil + velocidad con Dora, móvil sin grabar con Salomé y velocidad
  con Dora, "Y dos alertas más" al final.
- **Sin probar dentro de MyGeotab.**
