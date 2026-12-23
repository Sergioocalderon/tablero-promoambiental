# 2026-12-18 · v1.62 · «Manual en curso» en vez de «Validar el sistema» recién oprimida la manual

## Qué se pidió
«Si está en curso, ¿por qué el sistema dice "Validar el sistema"?» (1153-NWX416, 18/12 01:28).

## Qué pasaba
- El expediente seguía la lámpara. Se encendió a las 01:02, el interruptor se oprimió a las 01:03 y por eso
  mostraba «Manual en curso».
- La tabla (Barrido, Seguimiento) seguía la regeneración. El hollín estaba en 122 %, que es 110 % o más, y eso daba
  «Validar el sistema · revisar el vehículo». La manual llevaba 25 minutos y el testigo seguía en 1 (regenerando).

## Qué cambió
Cuando se oprime la manual y el testigo está en 1, la regeneración tiene `REGEN_ATENCION_MIN` (60 min) desde la
última pulsación antes de pasar a «Validar el sistema» o «Atención».
- Mientras tanto el estado es **«Manual en curso»** (grupo Esperar), con el texto: «Se oprimió la manual el …;
  si a las HH:MM el hollín no bajó, revisar el vehículo».
- Pasados los 60 min sin que baje, vuelve a «Validar el sistema» con «Ya se activó la manual… conviene revisar
  el vehículo», igual que antes.
- No hay gracia en el tope del sensor (199 % o más): ahí la manual no entra y se sigue pidiendo revisar.

## Pruebas
- `node --check` OK; sin líneas `; if (`.
- `analizarRegeneracionActiva` con los datos reales del 1153 (17/12 22:32 a 18/12 01:32):
  - a la 01:28 da «Manual en curso»;
  - a las 02:10 y 02:20 da «Validar el sistema», con los mismos datos y el hollín aún en 122 %.
