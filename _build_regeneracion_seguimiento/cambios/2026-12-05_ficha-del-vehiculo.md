# v1.46 — Pestaña "Ficha del vehículo" (2026-12-05)

**Pedido del usuario:** "poder hacer seguimiento a un vehículo que yo quiera elegir y que me arroje todo solo de ese vehículo".

## Qué hay nuevo
Una tercera pestaña, **Ficha del vehículo**, al lado de Seguimiento y Barrido de hollín:

- **Elegir el vehículo y el período.** Lista con los vehículos de la base y los grupos elegidos (respeta el filtro "Grupos" de MyGeotab) y botones de 7, 30 o 60 días; por defecto, 30.
- **Resumen:**
  - regeneraciones del período;
  - cada cuánto regenera (mediana entre inicios);
  - horas con el testigo en 2, es decir, pidiéndola sin hacerla;
  - hollín al terminar (mediana);
  - cuántos códigos de falla del escape tiene.
- **Regeneraciones por día:** barras por día de Bogotá. Muestra un cambio de comportamiento como el del 1148, que pasó de 1 a 3-4 por día el 29-10.
- **Hollín del período:** la curva de todo el período, con las regeneraciones como franjas azules y la raya del umbral de la marca. La línea se corta donde pasan más de 3 h sin lecturas.
- **Códigos de falla del escape:** DOC, DPF, SCR, EGR, urea, NOx y regeneración, reconocidos por el nombre que da Geotab. Muestra SPN, FMI, cuántas veces, la primera y la última. Un botón muestra todos los códigos del vehículo.
- **Cada regeneración:** las mismas tarjetas del expediente (duración, hollín antes → mín, manual o automática, resultado), con las 10 más recientes y un botón para ver el resto.

## Cómo consulta
- La ficha se consulta solo al elegir el vehículo o el período, y solo para ese vehículo: el testigo de regeneración, el hollín, la temperatura del DPF, el interruptor manual y los FaultData. El refresco automático de 5 min no la vuelve a consultar.
- Si la temperatura del DPF trae demasiadas lecturas o falla, la ficha sale igual: las regeneraciones se califican solo por el hollín y se dice así.
- Si Geotab no devuelve el modo de falla (FMI), la tabla de códigos sale con el SPN solo.

## Cambios en lo existente
- `pintarHistorialRegen` recibe un parámetro opcional `{ dias, maxTarjetas }`. Sin él, el expediente de 7 días queda igual.
- El mensaje "Demasiadas lecturas" ya no dice "7 días": lo usan la ficha y el expediente.
- El filtro de estado solo se muestra en la pestaña Seguimiento.

## Probado
- Node, con la API simulada: conteo por día, horas con el testigo en 2 (con el tope de testigo mudo) y códigos agrupados, con el FMI fallando.
- Chromium (Playwright), con datos de prueba: sin errores de página, y un nombre de Geotab con HTML sale como texto.
- **No se ha probado en MyGeotab con datos reales.**

## Avisos solo de este vehículo (mismo día, pedido del usuario)
- **Qué hace:** en la ficha hay un botón **"🔈 Avisos solo de este vehículo"**. Encendido, Dora, el pitido y el aviso de la línea superior hablan solo del móvil de la ficha: próximos, parar y cambios de estado. Además se siguen respetando la base y el filtro "Grupos".
- **Cómo se ve que está encendido:** una franja naranja aparece arriba en todas las pestañas, con el botón "Volver a avisar de todos", y la pestaña dice "· 🔈 solo este".
- **Cuándo se apaga solo:** al salir del add-in (`blur`), al recargar la página o al quitar el vehículo de la ficha. No se guarda, para no perder sin darse cuenta un "Parar el vehículo" de otro carro.
- **Al volver a todos:** la siguiente carga es la base de "próximos", así que no se anuncian de golpe los que ya estaban.
- **Código:** los tres filtros de avisos (`revisarSonidoProximos`, `revisarSonidoParar` y `revisarCambiosEstado`) ahora usan una sola función, `avisaDe(r)`.
- **Probado en Node:** con el modo encendido avisa solo del vehículo de la ficha; el filtro "Grupos" sigue mandando; `blur` lo apaga.
- **También en el expediente del móvil** (el usuario buscó el botón ahí): "🔔 Avisos solo de este móvil" va junto a "Copiar imagen". Si había otro móvil en modo solo, pasa a este. Al abrir después la pestaña Ficha, se consulta este móvil. Probado en Chromium: el clic enciende el modo y aparece la franja.

**v1.47:** el mismo contenido. Se sube el número para que MyGeotab no sirva desde la caché el js de una 1.46 que se haya montado antes del botón del expediente.
