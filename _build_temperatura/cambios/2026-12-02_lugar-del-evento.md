# 2026-12-02 — v1.11: lugar donde reporta cada evento

**Qué cambió (pedido del usuario: "que salga el lugar donde reporta"):**
- Tabla: columna nueva **"Lugar del último evento"** con la dirección (📍) y un clic abre Google Maps; la dirección completa
  sale al pasar el ratón. El clic en el lugar no abre el expediente (el resto de la fila sí).
- Tarjetas de "Calientes ahora": debajo, el lugar del evento en curso.
- Expediente (pantalla e imagen): cada evento lleva "Lugar al iniciar: …" bajo el nombre de la regla.
- "Cómo se calcula" explica de dónde sale el lugar.

**Cómo se calcula:** la posición GPS (LogRecord) más cercana al inicio del evento, buscando de 15 min antes a 2 min
después, y su dirección con GetAddresses (sin ", Colombia"). Se guarda por evento, así que cada evento se consulta una
sola vez. Si no hay GPS en esa ventana dice "Sin GPS"; si falla la dirección quedan las coordenadas.

**Cómo se probó:** arnés local con datos reales de Geotab (solo lectura: Get y GetAddresses) y captura en Edge: 8
vehículos y 58 eventos en 7 días, todos con dirección; expediente del TUCAN65 con el lugar en cada evento. No se probó
dentro de MyGeotab.
