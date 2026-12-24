# v1.72 — «Lleva N regeneraciones hoy» cuenta igual que el historial (2026-12-24)

## Qué pasaba
Desde la v1.70 el historial (y el informe de turno) une como una sola regeneración los dos tramos del testigo en 1
separados por una pausa con el testigo solo en 2, hasta 60 min, sin apagar el motor (caso 1154 23-12). El conteo de
«regeneraciones de hoy» (tarjeta, voz) y el aviso del bot de «≥ 3 regeneraciones al día» seguían contándolos como dos.
Lo señaló Codex en su revisión. El usuario aprobó igualarlos el 24-12.

## Qué cambia
- `regeneracionesHoy` usa las mismas reglas que el historial: nunca se une si el motor se apagó entre los tramos; si no, se
  unen los cortes de ≤ 15 min o una pausa de hasta 60 min con el testigo solo en 2.
- Las dos reglas quedan en funciones compartidas (`apagoEntreTramos`, `pausaEnDosTramos`) que usa también el historial.
- Bot: `sesiones_regeneracion` de `telegram_alertas.py` con la misma regla (`_se_unen`, `PAUSA_EN_DOS_MIN = 60`).

## Efecto medido
23 vehículos del estudio (17-08 a 20-12): días con ≥ 3 regeneraciones pasan de 216 a 131.

## Comprobado
- Pruebas del bot: 1154 23-12 = una sesión; pausa de 70 min = dos; pasa por 0 = dos; apagado en medio = dos.
- Informe de turno 23-12 (día) sin cambios (4 de 7).
- `node --check` y filtro de Copiloto sin hallazgos.
