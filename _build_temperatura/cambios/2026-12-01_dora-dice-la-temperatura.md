# v1.6: la voz dice también la temperatura

**Fecha:** 2026-12-01
**Versión:** 1.5 → 1.6
**Archivos:** `seguimientoTemperatura.parte.js`, `_build_regeneracion_comun/ui.js` (`frasesParaDecir`), `herramientas/grabar_voz_dora.py`, `vozDora.js`, `config.json`, zip

## Contexto

Igual que en Velocidad v1.10: el usuario quiere oír el número. Va en una segunda oración grabada completa con Dora.

## Cambios

- Caliente ahora: "Móvil trece cero ocho, temperatura del motor en nivel alto." + "Está en ciento seis grados."
- Evento ALTA: "Móvil trece cero ocho, evento de temperatura alta." + "Llegó a ciento ocho grados." (sin máximo, solo la
  primera oración).
- `grabar_voz_dora.py` graba "Está en N grados." y "Llegó a N grados." de 85 a 140 °C. Fuera de ese rango, la voz
  del navegador.
- El tope de 3 cuenta alertas, no oraciones. 399 frases; el zip pasa a ~4,5 MB.

## Verificación

- `node --check` sin errores; las claves de las frases nuevas existen en `vozDora.js`; `frasesParaDecir` agrupa bien.
- **Sin probar dentro de MyGeotab.**
