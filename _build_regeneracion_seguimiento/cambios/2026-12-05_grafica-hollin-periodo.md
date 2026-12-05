# v1.50 — Gráfica "Hollín del período" más legible (2026-12-05)

**Pedido del usuario:** mejorar visualmente la gráfica de hollín de la Ficha del vehículo.

**Problemas de la v1.46-1.49:**
- Las regeneraciones eran franjas de 1-2 px que se confundían con la rejilla.
- El texto decía "raya amarilla" para una raya que se ve naranja.
- No se podía leer un valor ni una fecha puntual.

**Cambios:**
- **Carril "regen." arriba de la gráfica:** cada regeneración es una marca de al menos 4 px, con el color de su resultado (el mismo de las tarjetas: verde efectiva, naranja bajó poco o no bajó, etc.). En la gráfica queda una franja tenue del mismo color.
- **Curva con relleno suave** (degradado), línea de 1,6 px; se sigue cortando donde hay más de 3 h sin lecturas.
- **Eje en %**, gráfica más alta (260 en vez de 220).
- **Leyenda con muestras dibujadas** en vez de nombrar colores. Solo aparecen los resultados que hay en el período, con las mismas etiquetas de las tarjetas.
- **Al pasar el mouse:** cursor, punto en la lectura más cercana y cuadro con fecha y hollín. Si el cursor cae en una regeneración, también su fecha, duración, hollín antes → mín y resultado. Si no hay lectura a menos de 90 min, dice "sin lecturas cerca".

**Probado:** Chromium (Playwright) con datos de prueba, captura y hover; Node (pruebas de etiquetas y de avisos solo de un móvil).
