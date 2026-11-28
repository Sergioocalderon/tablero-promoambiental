# v1.25 — Se perdía la columna Nivel en la tabla de fallas

**Problema:** en la v1.24, al agregar la pastilla "Intermitente", se borró por error la línea que agrega la celda de Nivel a cada fila. Las filas quedaban con una celda menos y todas las columnas corridas a la izquierda: el código salía bajo NIVEL, el sistema bajo CÓDIGO, etc., y la criticidad no se veía.

**Cambio:** se restituye `fila.appendChild(celdaNivel)` en `construirFilaFalla`. Revisado el diff completo de la v1.24: no hubo otras líneas perdidas.
