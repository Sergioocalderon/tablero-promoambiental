# v1.30 — Buscador por móvil o placa en el barrido (2026-11-27)

## Por qué
Al usuario le gustó la pestaña "Barrido de hollín" (v1.29) y pidió un buscador por placa o móvil.

## Cambios
- Encima de la tabla del barrido hay un campo "Buscar móvil o placa…". Filtra mientras se escribe y busca en el nombre
  del vehículo, que es "móvil-placa".
  - No importan mayúsculas, guiones ni espacios: "1151 nwx" encuentra 1151-NWX183 y "nww" encuentra 1148-NWW623.
  - Al lado muestra "N de M" con los que coinciden. Si no hay ninguno, lo dice.
- Solo se rehace la tabla, así el campo no pierde el foco mientras se escribe.
- Lo escrito se conserva cuando el tablero se actualiza solo (cada 5 min) o al cambiar de pestaña. Si el campo tenía
  el foco, lo recupera.
- Los recuadros del resumen siguen contando todos los vehículos de la base elegida, no solo los filtrados.

Probado en el navegador con datos de ejemplo:
- "nww", "1151 nwx" y "32" dejan 1 fila cada uno;
- "zzz" muestra el aviso de que nada coincide;
- tras un refresco, el campo conserva el foco y el texto.

Sin errores.
