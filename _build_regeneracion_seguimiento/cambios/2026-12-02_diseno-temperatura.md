# 2026-12-02 — v1.41: diseño estándar (el de Seguimiento de Temperatura)

**Qué cambió (pedido: llevar Seguimiento de Regeneraciones DPF al diseño estándar del proyecto):** solo aspecto, en
`seguimientoRegeneracion.parte.js`. No se tocó lógica, umbrales, textos de criterio, voz ni el SVG/canvas del expediente
(salvo colores).
- **Paleta azul marino** en `D` (fondo #0D1526, panel #152036, panelSoft #1C2A44, borde #2A3A57, texto #F1F5F9). Se
  quitaron los grises viejos (#131722, #1E222D, #1A1D24, #262B36, #374151, #2A2E39, #4B5563, #0B0E14, #6B7280) también en
  la gráfica de hollín, el tooltip, los botones del expediente y la imagen PNG del expediente (misma imagen que manda el bot).
- **Tarjetas KPI** (`kpi()`, mismo degradado, borde, brillo e icono en cuadro oscuro que Temperatura):
  - Arriba de Seguimiento: Parar el vehículo, Llamar ya, Revisar el vehículo, Esperar y volver a mirar, Próximos al
    umbral. Es una franja nueva (antes no había) y usa los mismos conteos que ya salían en los títulos de cada sección
    (Próximos sin los que ya están en Parar, como la sección).
  - En Barrido, los cuatro recuadros de resumen (zona de lámpara, sobre el umbral, bajo el umbral, sin lectura) pasan a KPI.
- **Cabecera:** título en mayúsculas, "Actualizar ahora" con degradado verde y brillo, botones de sonido, voz y copiar en
  cuadros con sombra, móviles en azul #4EA8FF, selectores y buscador con sombra, paneles y tablas con radio 10 y sombra,
  encabezado de tabla en panelSoft, filas con resalte verde suave.
- Los colores de estado (rojo/naranja/amarillo/azul/verde de las pastillas y grupos) no cambian.

`_build_regeneracion_comun/ui.js` no se tocó (lo comparten Baterías, Análisis y Reportes).

**Límites:** el modal y la imagen del expediente conservan su estructura; solo cambió el color. La franja KPI no cambia
con el filtro de estado (cuenta toda la base elegida).

**Cómo se probó:** build con `construir_addins_regeneracion.py seguimiento`; `node --check` y `revisar_filtro_copiloto.py`
sin hallazgos; captura con Edge headless de un html local con una API simulada (vista Seguimiento, Barrido y modal del
expediente). No se probó dentro de MyGeotab ni la imagen PNG que genera el bot.
