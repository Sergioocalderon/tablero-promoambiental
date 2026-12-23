# v1.68 — El parpadeo del testigo al encender ya no cuenta como regeneración (2026-12-23)

## Qué pasaba
Al dar encendido, el testigo de regeneración marca 1 unos 50 s (45–56 s), empezando 7–13 s después de que la
ignición pasa de 0 a 1, y luego pasa a 2 o a 0. Es el chequeo del arranque, no una regeneración. El add-in lo
contaba como regeneración: en «regeneraciones hoy», en el aviso de «3 o más al día» y en la Ficha / informe de
turno como «Abortada (menos de 2 min)».
Medido en 23 vehículos (17-08 a 20-12): 1639 de 4659 tramos con testigo 1 (35 %) son este parpadeo; los
International parpadean más (3096: 206, 3095: 193, 1091: 185). Entre 56 s y 5 min casi no hay tramos.

## Qué cambia
- Nueva función `esParpadeoEncendido`: se descarta un tramo **cerrado** de testigo 1 que dura ≤ 90 s y empieza
  ≤ 30 s después de un encendido (ignición 0→1).
- Se aplica en `regeneracionesHoy` (antes de unir cortes < 15 min, para que un parpadeo no haga de puente) y en
  `sesionesHistorial` (Ficha del vehículo, informe de turno, expediente y «Resumen 24 h»).
- La misma regla queda en el bot (`telegram_alertas.py`, `es_parpadeo_encendido`) para su aviso de
  regeneraciones seguidas.

## Qué NO cambia
- Un tramo abierto (testigo todavía en 1) se sigue contando: aún no se sabe si es parpadeo.
- Las regeneraciones reales que arrancan justo al encender (229 tramos de más de 5 min) se siguen contando.
- Si no hay lecturas de ignición, no se descarta nada.

## Comprobado
- Casos de prueba: parpadeo solo, sin ignición, regeneración larga tras encender, parpadeo abierto, parpadeo
  entre dos regeneraciones (no las une), fusión normal < 15 min.
- Datos reales 1–19 dic: regeneraciones 741 → 591 (−20 %); días-vehículo con 3 o más 92 → 63
  (1091: 49 → 14, 1159: 66 → 43, 1094: 52 → 35, 3096: 65 → 51, 1148: 65 → 52).
