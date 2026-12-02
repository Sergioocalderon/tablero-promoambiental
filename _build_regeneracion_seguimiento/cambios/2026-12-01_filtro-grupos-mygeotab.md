# v1.36: respeta el filtro "Grupos" de MyGeotab

**Fecha:** 2026-12-01
**Versión:** 1.35 → 1.36
**Archivos:** `seguimientoRegeneracion.parte.js, _build_regeneracion_comun/datos.js`, `_build_regeneracion_comun/ui.js` (`gruposFiltroGeotab`, `enFiltroGrupos`), `config.json`, zip

## Contexto

El usuario eligió Bogotá en el filtro "Grupos" de la barra de MyGeotab y el add-in siguió avisando de otros grupos
(caso 3201-GVU075, que está en PROMO VALLE). Los add-ins ignoraban ese filtro; solo tenían su propio filtro de ciudad.

## Cambios

- La pantalla, la alarma y la voz solo incluyen vehículos que tengan alguno de los grupos elegidos en MyGeotab, o un
  grupo que cuelgue de ellos (`state.getGroupFilter()`). "Todos los grupos" = sin filtro.
- Se suma al filtro de ciudad del add-in (los dos a la vez).
- El filtro se lee en cada refresco: un cambio se ve, a más tardar, en el siguiente (próximo refresco).
- Cada vehículo guarda sus grupos y los padres de estos (`ancestros`).

## Verificación

- `node --check` sin errores; prueba en node de `enFiltroGrupos` con: sin state, todos los grupos, solo Bogotá,
  Bogotá + Valle y un error al leer el filtro.
- **Sin probar dentro de MyGeotab.**
