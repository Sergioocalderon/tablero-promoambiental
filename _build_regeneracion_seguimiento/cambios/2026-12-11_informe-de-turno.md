# 2026-12-11 · v1.55 · Entrada `informeTurno` para el informe de turno del bot

**Pedido:** informe a las 06:00 y a las 14:00 de las regeneraciones DPF abortadas y no realizadas de Bogotá, para
Mantenimiento y Operaciones (PDF por Telegram que el usuario reenvía).

**Cambio en el add-in (no cambia nada en pantalla):** nueva entrada pública `informeTurno(e)`, junto a `imagenExpediente`.
Devuelve los umbrales del tablero (`criterios`, para la explicación del PDF) y, por vehículo, las regeneraciones que empezaron en el turno con su resultado (los mismos criterios del historial
del expediente: `sesionesHistorial` + `etiquetaRegen`) y la lámpara/hollín al cierre (`resultadoDe`). La usa
`herramientas/informe_regeneraciones_turno.py`, que carga este js en un navegador sin pantalla: el informe no puede
contradecir al tablero.

**Criterios del informe:** abortada = resultado "✗ No efectiva" (menos de 2 min, no calentó, no bajó, bajó poco o sin
450 °C); no realizada = lámpara encendida en Avisar/Escalar, o hollín sobre el umbral sin regeneración en el turno.

**Prueba:** turno de noche 10-12 14:00 → 11-12 06:00: 18 regeneraciones, 10 abortadas en 4 vehículos (1148, 1154,
1159, 1160), 0 no realizadas; 18 vehículos sin hollín ni lámpara (Atego, NHR, 1307/1308, 1925-1928).

**Archivos:** `seguimientoRegeneracion.parte.js`, `config.json` y `seguimientoRegeneracion.html` (1.55);
`herramientas/informe_regeneraciones_turno.py` y un paso en `.github/workflows/alertas-telegram.yml`.
