# v1.32 — Entrada `imagenExpediente` para que el bot de Telegram genere la imagen (2026-11-28)

## Por qué
El usuario quiere que, cuando un carro pase el umbral de hollín de su marca, el aviso de Telegram traiga de una vez la
imagen del "Expediente del móvil", la misma que se copia desde el tablero para WhatsApp.

## Cambios en el add-in
- Nueva entrada `imagenExpediente(e)` en el objeto que devuelve el add-in. MyGeotab no la usa.
  - Recibe las filas de StatusData de un vehículo (hollín, lámpara, interruptor, ignición y regeneración) y devuelve el
    PNG en base64.
  - Usa el mismo código del tablero: la imagen es idéntica.
- Lo que calculaba `calcular()` por vehículo pasó a `resultadoDe(v, sen, ahora)`, para que el tablero y la imagen
  usen exactamente la misma lógica. El tablero no cambia.

## Fuera del add-in
- `herramientas/imagen_expediente.py`: baja de Geotab las señales del vehículo con las ventanas del add-in (48 h de
  hollín y regeneración, 14 días de lámpara, interruptor e ignición). Carga este js en Chrome sin pantalla y llama a
  `imagenExpediente`. Si no hay navegador o algo falla, devuelve None y el aviso sale solo con texto.
- `reporte_regeneracion_ciudades.py --cruces`: después del texto "🟡 DPF PRÓXIMO A REGENERAR", manda la imagen de
  cada vehículo nuevo, primero los de hollín más alto, con un máximo de 6 por corrida.
- `telegram_alertas.py`: nueva función `enviar_foto_telegram` (sendPhoto).
- Workflow `alertas-telegram.yml`: instala `playwright` y usa el Google Chrome que ya trae ubuntu-latest.

Probado:
- Imagen del 1151 generada por la entrada nueva desde Python (2,4 s), idéntica a la del tablero.
- Envío de 2 imágenes con Geotab y Telegram simulados.
- Vehículo sin datos: devuelve None sin romper nada.
