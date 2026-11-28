# v1.29 — Pestaña "Barrido de hollín": el % actual de todos los vehículos (2026-11-27)

## Por qué
El usuario quiere ver el porcentaje actual de hollín de todos los vehículos en una pestaña aparte, para hacer un barrido.

## Cambios
- Debajo de los filtros hay dos pestañas: **Seguimiento** (lo de siempre) y **Barrido de hollín (N)**.
- El barrido usa los datos ya cargados: no hace consultas nuevas a Geotab. Respeta el filtro de base. El filtro de
  estado se oculta porque no aplica al barrido.
- **Resumen** con 4 recuadros:
  - en zona de lámpara (≥ 125 %);
  - sobre el umbral de la marca;
  - bajo el umbral;
  - sin lectura en 48 h.
- **Tabla de todos los vehículos**, de mayor a menor hollín. Las columnas se pueden ordenar con clic.
  - Columnas: vehículo, ciudad, marca, hollín actual, umbral de la marca, lectura y estado.
  - El hollín actual va con una barra de 0 a 200 % y una raya blanca en el umbral de la marca.
  - La lectura muestra la fecha y hace cuánto. Si tiene más de 6 h sale en ámbar con "¿parqueado?".
  - El estado muestra la pastilla de seguimiento (lámpara o regeneración), "Próximo" o "—".
  - Las filas en zona de lámpara se resaltan en rojo.
- Hollín actual = el mismo que usa el tablero. Durante una regeneración es el de la regeneración. Sin lectura válida
  se muestra "—" con el motivo: "no reporta hollín" o "sin lectura válida en 48 h". No se rellena.
- Clic en una fila con lectura abre el expediente. Para un vehículo bajo el umbral, el expediente dice "NORMAL" y
  "Hollín bajo el umbral de la marca: no pide acción por ahora". Antes solo se abría para próximos, lámpara o regeneración.

Probado en el navegador con datos de ejemplo (6 vehículos: zona de lámpara, sobre el umbral, bajo el umbral, lectura
vieja y sin hollín): pestañas, orden, resumen y expediente de un vehículo normal, sin errores.
