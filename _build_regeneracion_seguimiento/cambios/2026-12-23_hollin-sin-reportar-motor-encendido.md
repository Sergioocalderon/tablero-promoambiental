# v1.69 — «¿parqueado?» solo si el motor está apagado (2026-12-23)

## Qué pasaba
En el Barrido y en «Parar el vehículo», la columna «Lectura» marcaba «¿parqueado?» cuando la última lectura de
hollín tenía más de 6 h, sin mirar el motor. Caso 1149-NWX185, 23-12 04:00: marcaba «hace 9,7 h · ¿parqueado?»
pero tenía la ignición en 1 desde el 22-12 17:53, iba a 14 km/h y las RPM seguían llegando (1760 lecturas en 11 h).
Lo que se cortó a las 18:24 fue el hollín (y su umbral). No es la primera vez: el 10-12 estuvo 19 h sin hollín con
el motor encendido y al volver pasó de 22 % a 90 %.

## Qué cambia
- Si la lectura de hollín tiene más de 6 h y la última ignición es 1 (encendido): «hace N h · motor encendido,
  hollín sin reportar». El hollín mostrado puede estar por debajo del real.
- Si la última ignición es 0 o no hay ignición: «¿parqueado?», como antes.
- Mismo color ámbar.

## Qué NO cambia
- El estado «Sin motor» (se calcula con las horas de motor de la lámpara, no con la edad del hollín).
- Los valores de hollín, los umbrales y los avisos.

## Comprobado
- En Geotab: 1148 (apagado desde 22-12 12:03) y 1091 (apagado desde 21-12 06:16) siguen como «¿parqueado?»;
  1149 (encendido) pasa a «motor encendido, hollín sin reportar».
- `node --check` y filtro de Copiloto sin hallazgos.
