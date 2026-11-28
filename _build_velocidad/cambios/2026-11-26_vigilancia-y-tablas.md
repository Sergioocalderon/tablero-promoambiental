# v1.4 — "Acaban de pasar el límite" y tablas plegables según el diseño de referencia (2026-11-26)

## Por qué
El usuario mandó dos diseños nuevos de referencia: la fila de "Acaban de pasar el límite" y la tabla de
"En movimiento, bajo el límite".

## Cambios (solo pantalla; la regla y la lógica no cambian)
- **Acaban de pasar el límite**: cada vehículo va en una tarjeta con borde ámbar.
  - A la izquierda: nombre y velocidad con un ícono de velocímetro.
  - La barra tiene degradado amarillo y un globo "⚠ N s" sobre la punta. Lleva marcas en 10 s y 20 s y la escala
    "0 s · 10 s · 20 s · 30 s (Límite)".
  - A la derecha: un anillo de avance y "N s de 30 s" en grande.
- **Tablas plegables** (En movimiento / Sin movimiento o sin señal):
  - la tabla va enmarcada;
  - columnas: Vehículo, Ciudad o grupo, Velocidad, Última lectura y Acciones;
  - "Hace …" con mayúscula inicial;
  - en movimiento, la velocidad va en verde;
  - cada fila tiene un botón de mapa (solo ícono). Si el equipo no reportó posición, el botón queda gris;
  - la fila se resalta al pasar el mouse.
- **Corrección de la v1.3**: el ancho que se le dio al nombre en la v1.3 hacía bajar la velocidad debajo del nombre en
  las tarjetas de alarma. Se reparten de nuevo los anchos (nombre 200 px, medidor 170 px) y el nombre baja a 1,3 rem.
  Si aun así no cabe, se corta con "…" y el nombre completo sale al pasar el mouse.

Probado en el navegador con datos de ejemplo: 2 alarmas, 1 vehículo "en alerta" y las 2 tablas abiertas, sin errores.
