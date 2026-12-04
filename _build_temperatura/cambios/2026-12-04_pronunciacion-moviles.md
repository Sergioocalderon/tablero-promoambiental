# v1.17: Dora pronuncia bien los móviles que no son de 4 dígitos

**Fecha:** 2026-12-04
**Versión:** 1.16 → 1.17
**Archivos:** `vozDora.js` (regrabado con `herramientas/grabar_voz_dora.py`), `movilHablado` (`_build_regeneracion_comun/ui.js` / copia en `alertasFallas.js`), `config.json`, zip

## Cambio

De 85 móviles hay 15 que no son de 4 dígitos. Dora los leía como cifra ("once mil cuatro") o letra por letra a su manera.
Ahora se dicen como por radio, igual que los de 4 dígitos:

| Móvil | Antes | Ahora |
|---|---|---|
| 11004 a 11007 | "once mil cuatro" | "once cero cero cuatro" |
| TUCAN15 … TUCAN71 | "TUCAN63" leído a su manera | "Tucán sesenta y tres" |
| Placas, p. ej. LSY868 | "LSY868" | "ele ese ye, ocho seis ocho" |

La voz del navegador de respaldo (Salomé) usa la misma regla. Solo cambiaron los audios de esos 15 móviles; se
verificó que los demás quedaron iguales.

## Verificación

- `node --check` sin errores y sin "; if (" en una línea (filtro de Copiloto).
- **Sin probar dentro de MyGeotab.**
