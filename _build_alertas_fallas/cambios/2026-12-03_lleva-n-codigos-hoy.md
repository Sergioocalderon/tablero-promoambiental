# 2026-12-03 — v1.35: Dora dice cuántos códigos nuevos lleva hoy el móvil

**Pedido:** que la voz diga "lleva N hoy", igual que Velocidad v1.17.

**Cambio:**
- Tercera oración del aviso: "Es su primer código nuevo hoy." / "Lleva N códigos nuevos hoy."
- Cuenta los códigos del móvil que sonarían (ALTA o MEDIA, confirmados) cuyo primer registro activo en los 30 días leídos es de hoy (medianoche de Bogotá).
- Los intermitentes siguen en la lista 24 h, así que entran también los que aparecieron hoy y ya se apagaron.
- Un código que ya había salido en los 30 días y volvió hoy no cuenta como nuevo. Si no hay ninguno nuevo hoy, no se dice el conteo.
- Nuevo campo `primerActivo` en cada falla activa (`obtenerFallasActivas`).
- Frases `hoy|1` a `hoy|30` grabadas con Dora.

**Ajuste del mismo día (antes de subirlo):** el usuario quiere que todo lo diga Dora. Se ampliaron los rangos grabados para que ningún número caiga en la voz del navegador:
- Hollín de 0 a 299 % (antes desde 40: el hollín tras regenerar salía con otra voz).
- Velocidad hasta 160 km/h.
- Grados de 60 a 150.
- Conteos del día y "Y N alertas más" ampliados.

Se verificó con un script que cada clave que el add-in puede pedir esté en `vozDora.js`.
