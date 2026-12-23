# Seguimiento de Regeneraciones DPF v1.57: «Manual no arrancó»

**Fecha:** 2026-12-16

## Caso que lo originó

En el 1148-NWW623, el 15/12 a las 22:09 el conductor oprimió el interruptor de regeneración. El carro estaba detenido, frenado y con el motor caliente (hay video). El testigo de regeneración pasó a 1 durante un minuto. Desde las 22:10 quedó en 2: el motor pide la regeneración pero no la ejecuta.

Desde ese momento:
- No hubo lecturas de temperatura del filtro.
- El hollín siguió subiendo, de 166 a 196 %.

Aun así, el expediente mostraba «MANUAL EN CURSO 2 h 11 min», «Interruptor manual activo desde 22:09:49» y «El testigo de regeneración está activo desde 20:21». La etiqueta contradecía el dato: el interruptor había vuelto a 0 a las 22:10 y el testigo estaba en 2.

## Cambios

- **Estado nuevo `NO_ARRANCO` («Manual no arrancó»)**, en naranja. Reemplaza a «Manual en curso» cuando se cumplen tres condiciones:
  - la lámpara está encendida y ya se oprimió el interruptor;
  - pasaron 10 minutos o más desde que se oprimió (`MANUAL_GRACIA_MIN`);
  - el testigo de regeneración está ahora en 2 («necesaria») y tiene lecturas recientes.
- Ese estado va al grupo **Revisar**. El texto pide confirmar con el conductor que el carro siga detenido, frenado y sin acelerar; si la regeneración no arranca, taller.
- **Nota del expediente:**
  - Decía «Interruptor manual activo desde…»; ahora dice «Interruptor manual oprimido…». El interruptor es un pulso, no queda activo.
  - Con el testigo en 2 ahora dice «El testigo de regeneración está en "necesaria" (pedida, sin hacer) desde…», no «activo».
- `analizarRegeneracionActiva` devuelve también `testigoDesde`, la hora en que el testigo tomó su valor actual.
- `herramientas/informe_regeneraciones_turno.py`: `NO_ARRANCO` cuenta como «Lámpara DPF encendida, sin regenerar» en el informe de turno, igual que `AVISAR` y `ESCALADO`.

## Lo que no cambia

- La lógica común de la lámpara (`_build_regeneracion_comun/logica_2_lampara.js`) sigue igual. El ajuste se hace en `resultadoDe`, después de leer el testigo, así que Análisis y Reportes no se tocan.
- Si el vehículo no reporta el testigo, o el testigo está sin lecturas, se mantiene «Manual en curso», como antes.

## Verificación

Se generó el expediente del 1148 con `herramientas/imagen_expediente.py`, con datos reales al 16/12 00:32:
- Título: «LÁMPARA DPF ENCENDIDA — MANUAL NO ARRANCÓ».
- Pastilla: «MANUAL NO ARRANCÓ».
- Nota: «Interruptor manual oprimido 15/12 22:09:49… testigo en "necesaria" (pedida, sin hacer) desde 15/12 22:10:34».
