# v1.18 — Sonido cuando un vehículo entra en "próximos" (2026-11-25)

## Por qué
El usuario pidió que el tablero suene cuando un vehículo queda próximo a la siguiente regeneración, porque
cuando está ocupado en otra cosa no se da cuenta.

## Cambios
- Nuevo botón en la cabecera, **"Sonido de próximos"**. Viene apagado al abrir, porque el navegador solo
  deja sonar después de un clic. Al activarlo suena un pitido de prueba.
- Cada actualización (automática cada 5 min o manual) compara la lista de próximos con la anterior. Si
  entra un vehículo nuevo, suenan 3 pitidos (el mismo sonido del add-in de Seguimiento de Velocidad) y la
  cabecera muestra "🔔 hora · Próximo a regenerar: móvil (hollín %)". El aviso queda fijo hasta el
  siguiente.
- Solo cuenta la base elegida en el filtro "Base"; sin filtro, todas.
- No suena por los vehículos que ya estaban en próximos al abrir el tablero, ni otra vez por uno que
  sigue en la lista. Si sale de la lista (regeneró o quedó en regeneración) y vuelve a entrar, suena de
  nuevo.
- El criterio de "próximo" no cambia: hollín sobre el umbral de la marca con la lámpara apagada y sin
  regeneración en curso.
