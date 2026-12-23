# 2026-12-18 · v1.63 · Dora dice todo: faltaban el aviso de umbral y el móvil EST229

## Qué se pidió
«Sale otra voz; la idea es que Dora lo diga todo.»

## Qué pasaba
Si una frase no está grabada en `vozDora.js`, el add-in la dice con la voz del navegador (Salomé). Una revisión
cruzada de todas las claves que el add-in puede decir contra el banco de Dora encontró dos huecos:
- `dpf|UMBRAL`: «Umbral de regeneración sobre cien por ciento: pedir regeneración estacionada hoy.» El aviso es
  de la v1.56, pero nunca se agregó a `CAMBIO_DPF` en `herramientas/grabar_voz_dora.py`.
- `EST229|MOVIL`, `EST229|PARAR` y `EST229|PROXIMO`: el vehículo entró al alcance después de la última grabación.

## Qué cambió
- `grabar_voz_dora.py`: se agregó `UMBRAL` a `CAMBIO_DPF`, con el mismo texto que `CAMBIO_TEXTO` del add-in.
- Se regeneró `vozDora.js` de este add-in: 657 frases, 8.231 KB. Solo se agregaron esas 4 claves; no se quitó
  ninguna.

## Comprobado
Todos los códigos de `CAMBIO_TEXTO` y todos los móviles tienen su frase. El banco cubre el hollín de 0 a 299 % y
«hoy» de 0 a 30.
