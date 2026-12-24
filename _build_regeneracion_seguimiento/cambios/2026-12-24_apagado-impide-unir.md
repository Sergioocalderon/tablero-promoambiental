# v1.71 — Un apagado de motor separa siempre dos regeneraciones (2026-12-24)

## Qué pasaba
Lo encontró Codex al revisar la v1.70. Dos tramos del testigo a menos de 15 min se unían en una sola regeneración aunque
el motor se hubiera apagado entre ellos. Caso 1148, 17-11: testigo en 1 a las 05:00:51, apagado a las 05:07:11, encendido
a las 05:17:44 y testigo en 1 otra vez a las 05:20:21. Salía como una sola regeneración. La v1.56 ya cortaba la sesión
al apagar, pero la unión de < 15 min la volvía a pegar. La unión nueva de la v1.70 (pausa con el testigo en 2) sí
revisaba el apagado; la de < 15 min no.

## Qué cambia
- Si entre dos tramos hay una lectura de ignición en 0, no se unen, ni por < 15 min ni por pausa en 2.
- 1148 17-11 (turno de día): ahora sale «1148 · 1, 6 min» (cortada al apagar) y aparte la de las 05:20.

## Qué NO cambia
- Criterios de efectiva / no efectiva, la unión 1 → 2 → 1 de la v1.70 y el parpadeo al encender.
- El conteo «regeneraciones de hoy» (sigue sin la unión 1 → 2 → 1, decisión pendiente del usuario).

## Comprobado
- Informe de turno 17-11 (día): 1148 sale en 4 regeneraciones, la primera de 6 min. 23-12 (día): sin cambios (4 de 7).
- `node --check` y filtro de Copiloto sin hallazgos.
