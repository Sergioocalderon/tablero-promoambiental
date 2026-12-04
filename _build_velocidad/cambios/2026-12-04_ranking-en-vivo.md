# v1.21: "Ranking de hoy" en la pestaña En vivo

**Fecha:** 2026-12-04
**Versión:** 1.20 → 1.21
**Archivos:** `historico.js`, `seguimientoVelocidad.parte.js`, `config.json`, zip

## Cambio

- **Sección "RANKING DE HOY"** en la pestaña En vivo, entre las alarmas y los plegables. Muestra los 10 móviles con
  más excesos hoy, ordenados por altas, luego medias y luego el total. Columnas: #, móvil, ciudad, excesos, baja,
  media, alta, sin rango, velocidad máxima, tiempo sobre 50 y último exceso.
- **Datos:** los mismos del histórico de hoy (eventos de la regla y picos de AddInData).
  - Se recargan cada 5 min, no en cada refresco de 15 s: son 2 consultas.
  - Respeta el filtro de ciudad y el filtro "Grupos" de MyGeotab.
- **Código compartido con el Histórico:** el ranking salió a `rankingDe` / `tablaRanking` en `historico.js`. La tabla
  ganó la columna "#".

## Verificación

- `node --check` sin errores; el armado pasa el filtro de Copiloto.
- Prueba en Chrome con API simulada y captura: se ve el ranking en vivo y el del histórico sigue igual, sin errores.
- **Sin probar dentro de MyGeotab.**
