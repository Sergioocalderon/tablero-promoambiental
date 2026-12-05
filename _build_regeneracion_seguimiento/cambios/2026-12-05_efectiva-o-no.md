# v1.52 — Cada regeneración dice si fue efectiva; regeneración activa vs. pasiva (2026-12-05)

**Pregunta del usuario (1161):** por qué la gráfica del expediente marca más "regeneraciones" que la lista "Cada regeneración".
**Respuesta verificada con datos:** la gráfica marcaba toda bajada de hollín ("Regeneración detectada"), incluidas las bajadas manejando con el testigo apagado (regeneración pasiva, DPF a 400-490 °C). La lista cuenta solo las regeneraciones activas (testigo de la ECU en 1). Del 03 al 05-12 el 1161 tuvo 2 activas y 5 bajadas pasivas.

**Cambios (aprobados por el usuario):**
- La leyenda de la gráfica dice **"Bajada de hollín (activa o pasiva)"** en vez de "Regeneración detectada (caída del hollín)" (pantalla e imagen).
- Debajo del resumen de regeneraciones (expediente y ficha): *"Solo regeneraciones activas (la ECU enciende el testigo). Las bajadas de hollín manejando, sin testigo, son regeneración pasiva y se ven solo en la gráfica."*

**Pedido del usuario:** que cada regeneración diga si fue efectiva o no.
- Cada barra, el título de cada tarjeta, el cuadro del mouse y la tabla del PDF empiezan con el veredicto, con el mismo criterio del KPI "Efectivas" (bajó ≥ 10 pts y llegó a 450 °C):
  - **✓ Efectiva**
  - **✗ No efectiva · <motivo>** (bajó menos de 10 pts, no bajó el hollín, el DPF no llegó a 450 °C, no calentó el filtro (máx. N °C), abortada)
  - **? Sin confirmar · <motivo>** (bajó pero sin dato de temperatura, o sin hollín para medir): no se puede afirmar ni negar.
  - "En curso" queda igual.
- Los colores y el conteo no cambian.

**Probado:** Node (veredicto en efectiva, bajó poco, DPF frío, no bajó, no calentó); Chromium con datos reales.
