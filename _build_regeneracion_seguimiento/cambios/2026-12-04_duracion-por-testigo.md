# v1.45: la duración se separa en "regenerando" y "solo pedida"

**Fecha:** 2026-12-04
**Versión:** 1.44 → 1.45
**Archivos:** `seguimientoRegeneracion.parte.js`, `config.json`, zip

## Contexto

La tarjeta "Duración observada" del expediente sumaba como un solo tiempo dos valores del testigo:
- **1:** está regenerando;
- **2:** la ECU pide la regeneración pero no la hace (J1939 SPN 3700).

Por eso una racha de 18 h podía ser casi toda "pedida" sin que se notara.

## Cambio

- `analizarRegeneracionActiva` devuelve `minutosPorValor` ({1, 2}): cada lectura del testigo vale hasta la siguiente,
  y la última hasta el mismo fin que usa `minutos`.
- La tarjeta "Duración observada" sigue con el total y debajo dice "regenerando X · solo pedida Y".

## Verificación

- `node --check` sin errores.
- Prueba del cálculo: 1 de 0 a 60 min y 2 de 60 a 90 min da {1: 60, 2: 30}.
- **Sin probar dentro de MyGeotab.**
- La imagen del expediente que va por Telegram (`imagen_expediente.py`) no se cambió.

## También en esta versión

- Dora pronuncia bien los 15 móviles que no son de 4 dígitos:
  - 11004 → "once cero cero cuatro";
  - TUCAN63 → "Tucán sesenta y tres";
  - LSY868 → "ele ese ye, ocho seis ocho".

  `vozDora.js` se regrabó. El detalle está en `_build_velocidad/cambios/2026-12-04_pronunciacion-moviles.md`.
