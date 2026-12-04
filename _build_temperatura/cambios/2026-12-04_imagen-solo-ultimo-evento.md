# v1.18: la imagen del expediente lleva solo el evento más reciente

**Fecha:** 2026-12-04
**Versión:** 1.17 → 1.18
**Archivos:** `seguimientoTemperatura.parte.js`, `config.json`, zip

## Pedido

Al copiar la imagen del expediente para WhatsApp salía el listado de hasta 12 eventos. El usuario quiere solo:
- el encabezado del móvil;
- los recuadros de resumen;
- las barras de duración de cada evento;
- la tarjeta del evento más reciente, con su gráfica.

## Cambio

- `EVENTOS_EN_IMAGEN` pasa de 12 a 1. El modal en pantalla sigue mostrando todos los eventos.
- La nota de la imagen dice "La imagen lleva el evento más reciente de N; el resto está en el tablero."

## Verificación

- `node --check` sin errores; el armado pasa el filtro de Copiloto.
- **Sin probar dentro de MyGeotab.**
