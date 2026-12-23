# 2026-12-18 · v1.64 · Resumen 24 h: «Códigos activos a la hora», sin cantidades

## Qué se pidió
«¿Estos códigos son los que están activos a la hora?» y después: «Quítale las cantidades y colócale en el título
"códigos activos a la hora"».

## Qué pasaba
El panel listaba todos los códigos del motor reportados en las 24 h con un «N×». Geotab manda un registro al
activarse el código y otro «None» al apagarse, y el «N×» contaba los dos. En el 1158 decía 16× para el SPN 571, que se
activó 8 veces y estaba apagado desde la 01:38.

## Qué cambió
- `codigosDeFalla`:
  - `n` cuenta solo las activaciones;
  - guarda `apagado`, que es el estado del último registro recibido;
  - descarta los códigos que en el período solo se apagaron.

  La tabla de la Ficha («Veces») también pasa a contar activaciones.
- Panel derecho del Resumen 24 h:
  - el título es **«Códigos activos a la hora (HH:MM)»**;
  - lista solo los códigos cuyo último registro no es «apagado»;
  - no muestra cantidades;
  - cada fila dice «último reporte …».
- El cuarto recuadro es **«CÓDIGOS ACTIVOS»** con su número «a la hora (HH:MM)».
- Pie: «Códigos activos: del motor (SPN/FMI), reportados en las 24 h y cuyo último registro en Geotab no es
  "apagado"».

## Criterio
Que esté activo en Geotab quiere decir que el último estado recibido es activo, no que la falla siga presente. Por
eso solo se toman los códigos reportados en las últimas 24 h, el mismo corte de «confirmada» que usan el bot y Fallas.

## Pruebas
Datos reales, cotejados con FaultData por la API:
- 1158: 1 activo (SPN 521508 FMI 6, último reporte 17-dic 12:03); SPN 571 y 986 apagados.
- 1159: 3 activos (3251/0, 3936/15, 5298/18).

`node --check` OK y sin líneas `; if (`.
