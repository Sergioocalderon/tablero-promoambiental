# v1.16 — Gráfica del expediente más legible

**Problema (caso 1158-SSX744):** la gráfica de hollín siempre mostraba 48 h fijas. Si solo había lecturas de las últimas 12 h, dos tercios de la gráfica quedaban vacíos y lo importante (la subida de 87 % a 174 % de la última hora) quedaba apretado contra el borde derecho, sin poder leerse.

**Cambio:**
- El eje de tiempo arranca 1 h antes de la primera lectura (mínimo 6 h de rango, máximo 48 h), así que la curva ocupa todo el ancho.
- Las marcas de hora se ajustan al rango: cada 1, 2, 3 o 6 h.
- La lectura más reciente se marca con un punto y su valor ("174 %") al final de la línea.
- El encabezado dice "Desde <fecha> · hora Bogotá" en vez de "Últimas 48 h". Se aplica igual en el modal y en la imagen para WhatsApp.
