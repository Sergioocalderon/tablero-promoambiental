# v1.26 — El navegador ya no se queda con el js viejo (2026-11-26)

## Por qué
La v1.25 se montó y quedó bien publicada en Copiloto, pero el usuario seguía viendo la gráfica sin etiquetas. La nota
del modal empezaba con "Línea discontinua…", que es el texto de la v1.24: el navegador o MyGeotab servía de caché el
`seguimientoRegeneracion.js` anterior.

## Cambios
- El html carga `seguimientoRegeneracion.js?v=<versión>`. Cada versión nueva tiene otra dirección, así que el navegador
  la descarga en vez de usar la que tenía guardada.
- Lo genera `herramientas/construir_addins_regeneracion.py` a partir del `version` de `config.json`. Aplica también a
  Análisis y Reportes la próxima vez que se reconstruyan.
- Sin cambios en la lógica ni en la gráfica: siguen las etiquetas de picos y valles de la v1.25.
