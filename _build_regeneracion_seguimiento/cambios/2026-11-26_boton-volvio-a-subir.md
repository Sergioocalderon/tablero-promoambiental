# v1.21 — Botón oprimido: mostrar si el hollín volvió a subir (2026-11-26)

## Por qué
Caso 1151-NWX183. El conductor oprimió el botón el 25/11 a las 12:33, con el hollín en 89 %. A las 14:24 había bajado a
66 %, así que el panel "Botón de regeneración oprimido" decía "Regeneró · 89 % → 66 %".

En la noche el vehículo siguió trabajando y el hollín volvió a subir: 126 % a las 23:55 y 142 % a las 00:29. El testigo
pasó a "necesaria" (2) a las 23:23 y la lámpara DPF se encendió a las 23:59. La fila seguía diciendo solo "89 % → 66 %,
regeneró", y parecía que el tablero no veía el 174 % actual.

## Cambios
- Si después del mínimo el hollín volvió a subir 10 puntos o más:
  - la pastilla pasa a **"Regeneró, volvió a subir"** (ámbar);
  - el texto agrega "después volvió a subir a X % (hora)";
  - la columna Hollín muestra los tres valores: "89 % → 66 % → 142 % ahora".
- No cambia cuándo se dice "Regeneró": la caída de 10 puntos o más después de oprimir sigue siendo la misma.

Probado con los datos reales del 1151.
