# v1.48 — "Bajó menos de 10 pts" en vez de "No bajó el hollín" (2026-12-05)

**Reporte del usuario:** en "Regeneraciones de los últimos 7 días" salían como "No bajó el hollín" regeneraciones que sí bajaron (24 % → 15 %, 38 % → 30 %, 11 % → 4 %).

**Causa:** todo lo que bajaba menos de 10 puntos (`REGEN_CAIDA_MIN_PP`) caía en el estado INCOMPLETA, cuya etiqueta decía "No bajó el hollín". El criterio de "Efectiva" (bajar ≥ 10 pts y llegar a 450 °C) no cambia.

**Cambio:** estado nuevo `BAJO_POCO` ("Bajó menos de 10 pts", naranja) cuando la caída es mayor que 0 y menor que 10. "No bajó el hollín" queda solo para caída de 0 o negativa. Aplica al expediente, la ficha y la imagen (todos usan `RESULTADO_REGEN`).

**Probado:** Node con sesiones de prueba (caídas de 9, 0 y 14 puntos).

## v1.49 — "No calentó el filtro" con la temperatura (mismo día)
**Pedido del usuario:** dejar "No calentó el filtro" y mostrar la temperatura de ese momento.
**Cambio:** la barra y el título de la tarjeta dicen, por ejemplo, "No calentó el filtro (máx. 85 °C)". Es la temperatura máxima de la entrada del DPF durante la regeneración, la misma de la caja "Temp. máx. DPF". Las demás etiquetas no cambian. Función nueva `etiquetaRegen(s)`.
**Probado:** Node, con una regeneración de 85 °C.
