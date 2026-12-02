# v1.7: la voz dice los móviles por pares

**Fecha:** 2026-12-01
**Versión:** 1.6 → 1.7
**Archivos:** `_build_regeneracion_comun/ui.js` (`movilHablado`), `config.json`, zip

## Contexto

Al usuario le sonaba feo "Móvil mil ciento cuarenta y nueve". Sigue con la voz Salomé de Edge (la del navegador);
solo cambia cómo se dice el número.

## Cambios

- Los móviles de 4 dígitos se dicen por pares, como por radio, y van escritos en palabras para que la voz no los lea
  como un número: 1149 → "Móvil once cuarenta y nueve", 1308 → "trece cero ocho", 1100 → "once cero cero".
- Los nombres que no empiezan con 4 dígitos (p. ej. TUCAN71) se dicen tal cual.

## Verificación

- `node --check` sin errores; prueba en node con 1149, 1308, 3096, 1100, 2030, 1920 y TUCAN71.
- **Sin probar dentro de MyGeotab.**
