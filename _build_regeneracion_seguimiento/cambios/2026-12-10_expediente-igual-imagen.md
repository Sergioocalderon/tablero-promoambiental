# 2026-12-10 · v1.53 · Expediente del móvil igual a la imagen de Telegram

**Pedido:** que el expediente del add-in se vea como la imagen que manda el bot de Telegram (caso 1153).

**Cambios (solo el modal del expediente; la imagen no cambia):**
- Banda del móvil con borde azul, número más grande y la marca en pastilla.
- Título más grande, con el recuadro "DPF" en ámbar cuando la lámpara está encendida.
- Se quita el recuadro "Qué hacer": queda solo la nota (lámpara / testigo / motor) sobre fondo ámbar.
  La acción sigue en la columna "Qué hacer" del tablero.
- Recuadros con ícono (reloj, calendario), "hace X" en pastilla, hollín actual en rojo si pasa el umbral
  y barra 0-200 % con la raya del umbral de la marca. Con 4 recuadros van en 2x2, como en la imagen.
- Gráfica con las bandas de color (BAJA verde, MEDIA ámbar, ALTA rojo), igual que la imagen.
- El historial de regeneraciones sigue debajo de la gráfica (la imagen no lo lleva).

**Archivos:** `seguimientoRegeneracion.parte.js` (modeloExpediente, generarImagenExpediente, abrirExpediente, ícono calendario),
`config.json` y `seguimientoRegeneracion.html` (1.53).

**Prueba:** expediente del 1153 con datos reales (navegador sin pantalla): se ve igual que la imagen de Telegram.
