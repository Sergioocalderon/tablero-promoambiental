# Seguimiento de Regeneraciones DPF v1.59: «Manual no arrancó» espera 30 min, no 10

**Fecha:** 2026-12-17

## Por qué

En la v1.57 el estado «Manual no arrancó» se activaba 10 minutos después de oprimir el interruptor, si el testigo seguía en 2 («necesaria»). Se simuló con los intentos reales de toda la flota:
- 154 veces se oprimió el interruptor con el testigo en 2.
- Período: 12/09 al 11/12, 27 vehículos.

**Cuánto tarda en arrancar la regeneración después de oprimir** (101 intentos que sí arrancaron antes de apagar el motor):

| p25 | Mediana | p75 | p90 |
|---|---|---|---|
| 13 min | 22 min | 30 min | 76 min |

**Avisos «no arrancó» según la espera:**

| Espera | Marcaría «no arrancó» | Falsos (sí arrancó después) |
|---|---|---|
| 10 min (v1.57–1.58) | 119 | 80 (67 %) |
| 20 min | 91 | 59 (65 %) |
| **30 min (v1.59)** | **50** | **25 (50 %)** |
| 60 min | 29 | 12 (41 %) |

Con 10 minutos, dos de cada tres avisos eran falsos. La mayor mejora está entre 20 y 30 min: a los 20 min había arrancado el 42 % y a los 30 min el 75 %.

## Cambio

- `MANUAL_GRACIA_MIN` pasa de 10 a 30 minutos (`seguimientoRegeneracion.parte.js`).
- Durante esos 30 minutos el vehículo sigue en «Manual en curso», como antes.

## Datos de contexto de la misma medición

- **Testigo en 0** (el motor no pide la regeneración): oprimir no la arranca, 0 de 10.
- **Testigo en 2, sin apagar el motor** en 30 min: arranca alrededor del 70 % de las veces, incluso con la lámpara encendida (68–82 % entre 125 y 199 % de hollín).
- **Si se apaga el motor** antes de 30 min: arranca 2 de 29.
- **Con 199 % o más:** no arrancó ninguna vez.

## Lo que no cambia

- Las condiciones del estado: lámpara encendida y manual oprimida; testigo en 2 con lecturas.
- El informe de turno (`herramientas/informe_regeneraciones_turno.py`) usa el mismo JS, así que toma la espera nueva sin cambios propios. El bot lo usará cuando el JS se suba a GitHub.
