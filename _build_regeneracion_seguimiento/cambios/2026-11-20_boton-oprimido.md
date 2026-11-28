# v1.15 — ¿El conductor oprimió el botón y regeneró?

**Problema (caso 1159-NWY131):** se le pidió al conductor la regeneración manual y el panel no mostraba si oprimió el botón ni si el vehículo regeneró.

**Cambio:**
- Nueva sección **"Botón de regeneración oprimido"** (últimas 48 h) con todos los vehículos donde se oprimió el interruptor manual: cuándo lo oprimió (y cuántas veces), el hollín antes y el más bajo después, y el resultado:
  - **Regeneró**: el hollín bajó ≥ 10 pts.
  - **Esperando**: lo oprimió hace menos de 60 min.
  - **No regeneró**: pasó más de 1 h y el hollín no bajó.
  - **Sin lecturas**: no llegó hollín después.
- En Llamar / Revisar / Esperar, la columna Situación agrega una línea: "Botón oprimido <fecha> → <resultado>" o "Botón manual sin oprimir en 48 h".
- Si un vehículo al que se le pidió la manual no aparece en la sección, es que no oprimió el botón.
