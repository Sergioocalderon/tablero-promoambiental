# v1.5 — Tema oscuro (2026-11-26)

## Por qué
El usuario mandó el diseño de Baterías en oscuro, igual al de Seguimiento de Velocidad y de Regeneraciones.

## Cambios (solo pantalla; `logica.js` y `datos.js` no cambian)
- Fondo oscuro en toda la pantalla, que llega hasta el borde inferior de la ventana de MyGeotab.
- Cómo se hizo: los colores del kit `ui.js` se cambian **solo dentro de este add-in** (cada add-in lleva su propia copia de
  `ui.js`). Los controles que `ui.js` crea con fondo blanco fijo (listas y buscador) se pasan a oscuro, y el botón
  "Actualizar" lleva texto oscuro sobre el verde.
- Recuadros de estado: los que están en **0** quedan apagados (fondo tenue y número rojo claro), como "Alerta 0" en el
  diseño. El recuadro elegido como filtro se marca con un anillo claro.
- El panel "Alertas" lleva borde rojo con brillo cuando hay vehículos en Alerta o Revisar.
- ESR desactualizado: la banda y la antigüedad ("hace 5 d") van en ámbar, en dos líneas.
- "Ver detalle" y los filtros rápidos en oscuro. El filtro activo va en verde.
- La gráfica del detalle (Chart.js) usa textos y rejilla claros.

Probado en el navegador con datos de ejemplo (recuadro en 0, ESR desactualizado y detalle abierto): sin errores.
