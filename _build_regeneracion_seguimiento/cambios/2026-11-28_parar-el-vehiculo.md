# v1.31 — Sección "Parar el vehículo": hollín de 150 % o más (2026-11-28)

## Por qué
En el barrido salieron el 1148 (233 %), el 1158 (200 %), el 3804 (200 %) y el 3096 (184 %). El usuario dice que con estos
casos le toca parar el carro y necesita enterarse. Eligió el umbral de **150 %** y el aviso en el tablero y en Telegram.

## Cambios en el tablero
- **Sección roja "Parar el vehículo"**, arriba de todo en Seguimiento, con los vehículos con hollín de 150 % o más.
  - Columnas: vehículo, ciudad, hollín con barra, lectura (en ámbar "¿parqueado?" si tiene más de 6 h), estado y botón
    de WhatsApp.
  - Clic abre el expediente.
- Se exigen dos lecturas seguidas de 150 % o más: una sola se descarta como ruido (`HOLLIN_MAX_VALIDO`, que ya existía).
- La pestaña dice "Seguimiento · 🛑 N para parar". El filtro de estado tiene la opción "🛑 Parar el vehículo (N)".
- **Sonido:** cuando un vehículo **entra** en la sección suena un pitido más grave y largo que el de "próximos", y queda
  el aviso rojo "🛑 PARAR EL VEHÍCULO: …" con la hora.
  - Vigila toda la flota, aunque la pantalla esté filtrada por base.
  - Lo que ya estaba al abrir no suena: se ve en la sección.
  - El botón pasa a llamarse "Sonido de alertas" porque ahora cubre próximos y parar.
- Los vehículos de "Parar" ya no se repiten en "Próximos al umbral". "Nada por atender" no sale si hay vehículos por parar.

## Telegram (`telegram_alertas.py`, fuera del add-in)
- Aviso "🛑 PARAR EL VEHÍCULO — HOLLÍN N %" para **toda la flota**, no solo Bogotá: 2 de los 4 casos eran de Valle.
- Usa el mismo umbral y la misma regla de dos lecturas seguidas.
- Avisa una vez al entrar. Si el hollín baja de 140 %, se rearma y una nueva subida se vuelve a avisar.

Probado:
- Tablero: en el navegador con datos de ejemplo (sección, pestaña, filtro, sin duplicados en próximos), sin errores.
- Bot: con Geotab y Telegram simulados.
