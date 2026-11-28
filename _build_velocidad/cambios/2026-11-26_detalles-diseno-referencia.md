# v1.3 — Detalles del diseño de referencia (2026-11-26)

## Por qué
El usuario mandó una imagen de referencia de la pantalla. Pidió mejorarla para que se parezca.

## Cambios (solo pantalla; la regla y la lógica de 50/60/70 km/h no cambian)
- Título "VEHÍCULOS SOBRE 50 km/h" con un ícono de alerta.
- Junto a "Severidad Alta" va 🚨. Junto a Media y Baja va un triángulo de alerta del color de la severidad.
- Botón "Ver Mapa" con ícono de mapa (antes decía "Mapa", con un pin).
- El nombre del vehículo va en una sola línea: "TUCAN64-SSX668" se partía en dos.
- "Acaban de pasar el límite":
  - "En alerta" es ahora una pastilla ámbar;
  - la barra de los 30 s lleva un triángulo de aviso donde va el conteo y debajo la escala 0 s – 30 s.
- Las secciones plegables llevan un ícono (camión y sin señal) y el conteo en una pastilla gris.
- El html carga `seguimientoVelocidad.js?v=<versión>`, para que el navegador no se quede con la versión vieja guardada
  (mismo caso que Seguimiento de Regeneraciones v1.26).

Probado en el navegador con datos de ejemplo: 2 alarmas, 1 vehículo "en alerta" y las 2 secciones plegables.
