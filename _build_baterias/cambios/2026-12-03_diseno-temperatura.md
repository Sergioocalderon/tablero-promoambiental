# 2026-12-03 — v1.6: diseño estándar (el de Seguimiento de Temperatura)

**Qué cambió (pendiente del pedido del 2026-12-02: llevar el diseño de Temperatura a todos los add-ins). Solo aspecto:**
estados, umbrales, filtros, tabla, CSV y mensaje de WhatsApp no cambian.
- Paleta azul marino (fondo #0D1526, paneles #152036, borde #2A3A57) y paneles con sombra.
- Los 6 recuadros de arriba pasan a tarjetas con degradado del color del estado, borde y brillo, e icono en cuadro a la
  derecha (camión, triángulo, batería, reloj). El clic sigue filtrando la tabla por ese estado; la tarjeta elegida queda
  con anillo de su color y las que están en 0 se ven atenuadas.
- "Actualizar" con degradado verde y brillo; selectores con sombra; chips y "Ver detalle" en el azul suave del estándar.
- Las píldoras de estado de la tabla conservan sus colores sólidos.

**Cómo se probó:** build, `node --check` y filtro de Copiloto; arnés local con datos reales de Geotab (solo `Get`) y
captura en Edge sin ventana: 85 vehículos, 2 Alerta, 1 Vigilar, 78 Normal, 4 Sin datos. No se probó dentro de MyGeotab.
