# v1.70 — Dos «abortadas» que no lo eran (2026-12-24)

## Qué pasaba
El informe de turno del 23-12 (día) mostró dos regeneraciones «Abortada (< 2 min)» que no fueron abortadas:
- **1154, 05:14:** el testigo pasó 1 → 2 → 1 a mitad de la regeneración (05:14 en 1, 05:15 en 2, 05:45 en 1, 07:09 en
  0). En ese rato el DPF siguió entre 400 y 487 °C y el hollín bajó de 61 % a 0 %. Era una sola regeneración de unos
  115 min y salía partida en «Abortada 1 min» + «Efectiva 84 min».
- **1156, 07:40:** el parpadeo del testigo al encender (encendido 07:39:17, testigo en 1 a las 07:40:06 por 12 s). La v1.68
  solo lo reconocía si empezaba en los primeros 30 s tras encender; este empezó a los 49 s.

## Qué cambia
- Historial de regeneraciones (y con él la Ficha, el expediente y el informe de turno): dos tramos del testigo en 1 se unen
  si entre ellos el testigo estuvo **solo en 2**, hasta **60 min**, y el motor no se apagó. Si pasó por 0, se apagó el
  motor o estuvo más de 60 min en 2, siguen siendo dos regeneraciones.
- El parpadeo al encender se descarta si empieza hasta **90 s** después de encender (antes 30 s). Igual en el bot
  (`telegram_alertas.py`, `PARPADEO_TRAS_ENCENDIDO_S`).

## Medido (23 vehículos, 17-08 a 20-12; `investigacion_dpf/revision_claude/criterio_union_testigo2.py`)
- Tramos de testigo 1 de ≤ 90 s: 1647 empiezan en los primeros 30 s tras encender, solo 2 entre 30 y 90 s.
- Patrón 1 → 2 → 1 sin 0 ni apagado: 1071 casos; minutos en 2: mediana 30, p90 90. Hasta 60 min: 834 casos con el tiempo exacto (921 si se redondea a minutos, como hacía mi script; corregido tras la revisión de Codex). 192 de menos de 15 min ya se unían antes.

## Qué NO cambia
- El conteo «regeneraciones de hoy» y el aviso de ≥ 3 al día (siguen contando cada tramo; solo cambia el parpadeo).
- Criterios de efectiva / no efectiva.

## Comprobado
- Informe de turno del 23-12 (día): pasa de «5 de 9» con dos abortadas a «4 de 7» sin abortadas; la 1154 sale como una
  regeneración de 115 min, efectiva (58 % → 0 %, 496 °C).
- `node --check` y filtro de Copiloto sin hallazgos.
