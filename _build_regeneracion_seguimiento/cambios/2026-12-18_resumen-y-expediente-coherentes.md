# 2026-12-18 · v1.65 · El Resumen 24 h y el expediente dicen lo mismo

## Qué se pidió
«No entiendo por qué la información es distinta» (1153-NWX416, 18/12 03:28): el Resumen 24 h y el expediente
mostraban datos que no cuadraban.

## Qué pasaba (datos de Geotab)
Testigo en 1 de 00:43 a 02:49; en 1 a las 02:56:12; en 2 («pide, no hace») a las 02:56:52; en 1 otra vez a las
03:21:45. La lámpara se encendió a las 03:00:30 y se apagó a las 03:00:55, al oprimir la manual. El hollín estaba en
150 % a las 03:21 y en 119 % a las 03:28.

1. **Hollín 150 % y 119 % en la misma imagen.** El chip usaba la lectura del último refresco del tablero; la sección
   de hollín usaba la lectura traída al abrir el resumen, que era más nueva.
2. **«Testigo activo desde 02:56» contra «regenerando · 03:21».** El expediente contaba desde que se encendió el
   testigo, incluido el rato en 2. El chip del resumen mostraba la hora de la última lectura y no decía «desde».
3. **«LÁMPARA DPF ENCENDIDA» contra «Lámpara DPF apagada».** El episodio sigue abierto hasta que termine la
   regeneración, pero la lámpara ya se había apagado al oprimir la manual.

## Qué cambió
- Chips del Resumen 24 h:
  - el hollín usa la lectura más reciente y muestra su hora: «Hollín 119 % (03:28)»;
  - la lámpara y el testigo dicen «desde» la hora en que tomaron su valor actual.
- Nota del expediente: si el testigo pasó por 2, dice las dos horas: «El testigo se encendió el 02:56:12 y está
  regenerando desde 03:21:45 (manual)».
- Título del expediente: si el episodio está abierto pero la lámpara ya se apagó, dice «LÁMPARA DPF (APAGADA 03:00) —
  MANUAL EN CURSO».
- Pie del resumen más corto, porque se cortaba.

## Pruebas
- Imagen del 1153 con datos reales: hollín 119 % (03:28) en el chip y en la sección, lámpara apagada desde 03:00,
  testigo regenerando desde 03:21.
- Durante el cambio se borraron por error las funciones de la sección de hollín; se recuperaron del build 1.64. La
  lista de funciones es igual a la de la 1.64.
- `node --check` OK; sin `; if (`.
