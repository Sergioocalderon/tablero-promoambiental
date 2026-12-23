# Seguimiento de Regeneraciones DPF v1.58: nota en lenguaje simple para «Manual no arrancó»

**Fecha:** 2026-12-16

## Por qué

En la 1.57 el expediente del 1148 mostraba esta nota:

> «Umbral de regeneración en 148 %, sobre 100 % desde 15-dic 20:52: suma 4 h 15 min con lecturas sobre 100 %. Interruptor manual oprimido 15/12 22:09:49 (hace 2 h 58 min). El testigo de regeneración está en "necesaria" (pedida, sin hacer) desde 15/12 22:10:34.»

El usuario la encontró «muy enredadora»: junta tres datos técnicos en un solo párrafo.

## Cambio

- **Nota del expediente:** cuando el estado es «Manual no arrancó», la nota se reemplaza por una sola idea con tres partes: qué se hizo, qué pasó y cómo está el hollín. Ejemplo:
  > «Se oprimió la regeneración manual el 15-dic 22:09 (hace 2 h 58 min), pero el motor no la está haciendo: solo la pide. Desde entonces el hollín subió de 166 % a 196 %.»

  El hollín de antes es la última lectura de la gráfica antes de oprimir; el de ahora, la última lectura. Si falta alguno de los dos, la frase del hollín no se muestra.
- **Texto del estado** (columna del tablero): «Se oprimió la manual el …, pero el motor no la está haciendo. Confirmar con el conductor que el carro sigue quieto, frenado y sin acelerar; si no arranca, taller.»
- Los demás estados conservan su nota.
