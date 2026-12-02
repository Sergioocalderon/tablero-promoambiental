# 2026-12-01 — v1.9: diseño con tarjetas de color (referencia del usuario)

**Qué cambió (solo apariencia; datos, alarma y voz igual que la v1.8):**
- Fondo y paneles en azul marino (#0D1526 / #152036), como la imagen de referencia que mandó el usuario.
- Las 5 tarjetas llevan degradado, borde de color e icono a la derecha: Calientes ahora (verde, o rojo si hay
  alguno), Vehículos con eventos (gris, camión), Eventos (azul, alerta), En nivel ALTA (rojo, llama) y Tiempo total
  sobre el umbral (gris, reloj).
- "Actualizar ahora" con icono, degradado verde y brillo; lupa en "Buscar placa o móvil"; campana y voz en
  cuadros.
- Tabla: móviles en azul; la temperatura máxima es una píldora roja si pasó el umbral ALTA del motor, naranja si
  solo pasó el general; cabecera más clara y sombra en el marco.

**Cómo se probó:** arnés local con datos reales de Geotab (solo `Get`) y captura en Edge: 7 vehículos, 48 eventos,
30 en ALTA (últimos 7 días). No se probó dentro de MyGeotab.
