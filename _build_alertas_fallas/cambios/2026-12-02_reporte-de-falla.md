# 2026-12-02 — v1.34: el expediente de una falla pasa a "REPORTE DE FALLA" y se ve dentro del add-in

**Problema:** el botón "Generar expediente" de cada fila descargaba directamente una imagen angosta (480 px) con pocos datos:
sin kilometraje ni horas de motor, sin hora de inicio de la falla, sin conteo de activaciones y sin poder verla antes de bajarla.

**Qué cambió (pedido del usuario, formato de referencia "REPORTE DE FALLA", tarjeta ancha de ~1500 px):**
- Al pulsar "Generar expediente" se abre una ventana sobre el add-in con el reporte (iframe), con botones "Descargar imagen" y
  "Cerrar" (Esc también cierra). La imagen descargada sale del mismo HTML (`capturarYDescargarImagen`, ahora con ancho opcional;
  el Expediente Consolidado sigue usando 480 px).
- Cabecera con borde del color de la criticidad (ALTA rojo, MEDIA naranja `#B45309`, BAJA/sin confirmar gris), píldora ACTIVO,
  MÓVIL + placa, nombre de la falla, píldora de criticidad y su origen, y EMPRESA (ciudad) / MARCA Y MODELO (grupo de marca) /
  TIPOLOGÍA.
- CÓDIGO DE FALLA con el controlador (`Controller` de Geotab, ej. "ECU Engine #1").
- ACTIVA HACE / INICIO / ÚLTIMO REGISTRO, KILOMETRAJE y HORAS DE MOTOR, Sistema + significado del FMI, aviso ámbar
  "Inicio del estado sin confirmar." (con el texto que ya existía), "Activaciones en los últimos 7 días" y DÓNDE SE REGISTRÓ EL
  PRIMER REPORTE (localidad, "Incluida en", mapa con el punto rojo y el contorno azul de la geocerca). Conductor y turno quedan
  como línea discreta al pie; pie "Reporte generado el dd/mm/aaaa HH:MM · Hora de Bogotá".

**De dónde sale cada dato (nada se rellena; lo que no se lee sale "Sin dato"):**
- Inicio / activa hace / activaciones: `FaultData` del vehículo + diagnóstico de los últimos 30 días, filtrado por modo de falla.
  Episodio = transición a Active; un Active tras None en ≤ 10 min es el mismo episodio (pulsos), y los Active repetidos sin un None
  en medio cuentan como uno (misma regla que el reporte de Mantenimiento). "Activaciones" = episodios que empezaron en los últimos
  7 días. "Activa hace" = ahora − inicio del episodio actual.
- Kilometraje: `DiagnosticOdometerId` (m → km); horas de motor: `DiagnosticEngineHoursId` (s → h). Última lectura dentro de las
  24 h anteriores al inicio.
- Origen de la criticidad (nuevo `origenCriticidad` en `agregarClasificacion`): diccionario de fallas (si sube el nivel; se añade
  "MIL encendida" si el registro la traía), lámpara roja, de protección o ámbar, o "Sin lámparas de advertencia".
- Controlador: `idControlador` ahora se guarda al leer la falla activa; el nombre se consulta a `Controller`.
- El GPS y la localidad se calculan en el inicio del episodio (primer reporte), no en el último registro.

**Mapa:** ya no usa Leaflet. Con la tarjeta ancha, Leaflet + html2canvas dejó un recuadro chico de teselas sin marcador ni contorno
(el mismo problema que en 2026-10-10 obligó a quitarlo del Consolidado). Ahora cada tesela es un `<img>`, el contorno un `<svg>` y
el punto un `<div>`, todo con una sola fórmula Web Mercator. Las teselas siguen siendo de Esri (World_Street_Map), no de
OpenStreetMap: el servidor de OSM ya había bloqueado las solicitudes de este add-in (2026-10-01).

**Límites:**
- Si el historial no se puede leer, INICIO / ACTIVA HACE / Activaciones salen "Sin dato" y el mapa usa la hora del último registro.
- Si el episodio ya estaba activo al empezar la ventana de 30 días, sale "Más de N" / "Antes de dd/mm".
- "ACTIVA HACE" cuenta hasta ahora aunque el último reporte sea viejo; para esos casos el aviso ámbar lo aclara.
- "MARCA Y MODELO" es el grupo de marca de Geotab (ej. "International - Hv607"); Geotab no trae el modelo en otro campo.
- Si se redimensiona la ventana con el reporte abierto, el borde del mapa puede quedar sin teselas hasta reabrirlo.
- `reporte_expediente_plantilla.html` de esta carpeta es una copia vieja de referencia y no se actualizó.

**Cómo se probó:** `node --check` y `revisar_filtro_copiloto.py` (sale 0). Prueba en Edge (Playwright) cargando `alertasFallas.js` con
una API de Geotab simulada: se abrió la ventana, se descargó la imagen (1560 px de ancho, mapa con punto y contorno), Esc la cerró, y
se revisaron tres casos (datos completos, falla sin confirmar y sin historial/odómetro → "Sin dato"). No se probó dentro de MyGeotab
ni con datos reales de la flota.
