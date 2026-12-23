# 2026-12-18 · v1.66 · Resumen 24 h: «desde cuándo» de la lámpara y el testigo

## Qué pasaba
En el 1155 el Resumen 24 h decía «Lámpara DPF apagada desde 05-dic 05:51». En Geotab la lámpara está apagada
en todas las lecturas desde el 19-10 (60 días consultados). El 05-dic 05:51 era solo la primera lectura de los
14 días que carga el tablero: cuando el valor no cambia en toda la serie, el «desde» caía en el borde de la ventana.
El testigo tenía el mismo defecto (ventana de 30 h del resumen).

## Cambio
- Lámpara: si no cambió en los 14 días cargados → «Lámpara DPF apagada en los últimos 14 días» (o «encendida…»).
  Si no hay serie y solo queda la última lectura del tablero → «(lectura dd-mmm HH:MM)».
- Testigo: si no cambió en lo cargado → «Testigo: sin regeneración pedida en las últimas 24 h» (igual para 1 y 2).
- Con un cambio dentro de la ventana sigue diciendo «desde <fecha>» como antes.

## Archivos
- `seguimientoRegeneracion.parte.js`: `datosResumen24h` (marca `testigo[2]`), `chipsResumen24h`.
- `config.json` y `seguimientoRegeneracion.html`: versión 1.66.
