# v1.0 — Creación del add-in "Seguimiento de Temperatura del Motor" (2026-11-28)

## Archivos
- Piezas: `logica.js` (reglas → episodios, sin Geotab), `datos.js` (API, alcance, reglas, eventos, refrigerante), `seguimientoTemperatura.parte.js` (pantalla, expediente e imagen).
- Generados por `herramientas/construir_addin_temperatura.py`: `seguimientoTemperatura.js`, `seguimientoTemperatura.html` y `SeguimientoTemperatura_addin.zip`.
- Tema oscuro y kit `_build_regeneracion_comun/ui.js`, igual que Regeneraciones y Velocidad.

## Origen
El usuario pidió un seguimiento de temperatura con el estilo del expediente: una tarjeta por evento con la gráfica del refrigerante, la duración, el inicio y el último registro. Debía llevar los tonos de nuestros add-ins. Antecedente: el informe del 1153 del 25/11, con el estilo de tarjetas por evento.

## Qué hace
- **Arriba:** recuadros con calientes ahora, vehículos con eventos, eventos, cuántos en ALTA y el tiempo total.
- **"Calientes ahora":** la última lectura del refrigerante, de los últimos 15 min, sobre el umbral del vehículo.
- **Tabla por vehículo:** eventos, ALTA, tiempo total, el más largo, la máxima y el último evento.
- **Filtros:** periodo (24 h, 7 días o 30 días), ciudad y buscador por placa o móvil. Se refresca cada 5 min.
- **Clic en un vehículo:** abre el **expediente**.
  - Arriba, una banda con el móvil, el motor y los umbrales.
  - Luego 4 recuadros y barras con la duración de cada evento.
  - Después, una tarjeta por evento: EN CURSO o CERRADO, el nivel, la regla, duración, inicio, fin y máxima, y la curva.
  - La curva lleva las bandas MEDIA y ALTA, los umbrales punteados, la zona del evento y las etiquetas Previo, Máx y Último. Una línea discontinua marca los huecos de más de 3 min, y "Ahora" aparece si el evento sigue en curso.
  - Botones para copiar o descargar la imagen en PNG (los 12 eventos más recientes).

## Criterios (medidos el 2026-11-28)
- **8 reglas de Geotab** sobre "Temperatura del refrigerante del motor". Los umbrales se leen de la condición de cada regla.
  - La **general** ('V_TEMPERATURA DE MOTOR MÁXIMA', más de 104 °C durante 30 s con ignición) se toma como **MEDIA**.
  - Las **de motor** (L9 107, B 6.7 107, X15 107, ATEGO 3133 105, ISF 3.8 110, X12 101, 4JZ1 100) se toman como **ALTA**.
- **Episodio:** los eventos del mismo vehículo que se pisan o están a menos de 3 min se cuentan como uno.
- **Volumen de datos:** el refrigerante llega cada ~1,5 min por vehículo, unas 600 filas por hora en toda la flota. Por eso solo se consulta la ventana de cada evento, con 10 min antes y después; los eventos cerrados quedan en caché.
- **Cantidad de eventos:** 63 eventos en 7 días (37 episodios), unos 240 en 30 días.
- **Alcance:** vehículos activos del grupo `*Promoambiental`.

## Probado
- Página de prueba con los datos reales de Geotab de 7 días (86 equipos, 63 eventos, 20.120 lecturas) y la API simulada.
  - Salieron 8 vehículos, 37 eventos y 21 en ALTA, sin errores.
  - Se revisaron capturas de la pantalla y del expediente.
- Imagen PNG generada en Chrome sin pantalla: 2,1 MB, con el nombre `Temperatura_<móvil>_<fecha>.png`.
- Revisión del filtro WAF de Copiloto: sin líneas bloqueadas.

## No probado
- Dentro de MyGeotab con la sesión real.
- Copiar al portapapeles: en la prueba se usó la descarga.
- Un evento "EN CURSO" con datos reales: no hubo ninguno en la prueba.

## Límites
- La máxima sale de las lecturas que Geotab guarda, cada ~1,5 min. Un pico entre lecturas no se ve.
- Si un vehículo está en el alcance de varias reglas de motor, se toma el umbral más bajo para "calientes ahora" y la tabla.
