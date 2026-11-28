# v1.25 — Porcentajes de picos y valles también en el expediente del tablero (2026-11-26)

## Por qué
Al usuario le gustaron las etiquetas de la imagen para WhatsApp (v1.23): el % de cada pico y valle y cuánto subió o
bajó. Las quiere ver también en la gráfica del expediente en pantalla.

## Cambios
- La gráfica de hollín del expediente (modal) lleva las mismas etiquetas que la imagen:
  - el % en cada pico y valle;
  - ▲ +N en rojo o ▼ −N en verde, con cuánto subió o bajó desde el extremo anterior.
  - Solo se marcan los cambios de rumbo de 8 puntos o más.
- La nota bajo la gráfica del modal explica las etiquetas.
- Las bandas con más color siguen solo en la imagen; en el modal no cambian.
- El cursor (tooltip) de la gráfica sigue funcionando igual.

Probado con los datos reales del 1151.
