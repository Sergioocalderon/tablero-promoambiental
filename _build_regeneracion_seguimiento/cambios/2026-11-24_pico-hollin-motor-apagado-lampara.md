# v1.17 — Pico de hollín, motor apagado y estado de la lámpara (2026-11-24)

## Por qué
Caso 1156-NWX542 (24/11): regeneración automática desde 22:50. La tarjeta decía "90 % → 100 %, subió 10 puntos:
no está bajando", pero la gráfica mostraba el hollín bajando. Las dos tenían razón a medias. El hollín subió
a 108 % a las 22:53 y la entrada del DPF llegó a 515 °C. El motor se apagó a las 23:09, y a las 23:11 el hollín
estaba en 100 %: ya había bajado 8 puntos desde el pico. "Último registro 22:53" era la última lectura del
testigo, aunque había una lectura de hollín posterior (23:11).

## Cambios
- **Pico de hollín.** Si durante la regeneración el hollín subió sobre el valor inicial y ya bajó 5 puntos
  o más desde ese pico:
  - tarjeta: "90 % → 108 % → 100 %", con la nota "subió hasta 108 % y ya bajó 8 puntos desde ese pico";
  - lista: línea "▼ pico 108 %, ya bajó 8 pts" debajo de "▲ subió 10 pts".
- **Motor apagado durante la regeneración** (diagnóstico de ignición, que ya se consultaba). Si la última
  lectura de ignición es 0 y es posterior al inicio:
  - el texto del estado "En curso" dice que la regeneración quedó cortada;
  - la lista y el expediente muestran "Motor apagado desde …".
- **Lámpara DPF del tablero siempre visible.** Si no está encendida, la lista y el expediente dicen
  "apagada", "última lectura encendida" o "sin dato", con la hora de la última lectura. Si está encendida,
  la línea sale en rojo.
- **"Último registro" del expediente** en regeneración: ahora toma la lectura más reciente, sea del testigo
  o del hollín.

- **Tarjeta Hollín: subida contra el valor actual.** Caso 1148-NWW623 (24/11 23:18): la tarjeta decía
  "93 % → 165 %" con el subtítulo "bajó 3 puntos (mínimo 90 %)", porque medía la caída contra el punto más
  bajo. Ahora, si el valor actual está por encima del inicial, dice "subió 72 puntos (llegó a bajar hasta 90 %)".

No cambian los criterios de estado ni cuándo se pide la manual.
