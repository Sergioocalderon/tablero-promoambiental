# 2026-12-03 — v1.16: Dora dice cuántos eventos de temperatura lleva hoy

**Pedido:** que la voz diga "lleva N hoy", igual que Velocidad v1.17.

**Cambio:**
- Nueva última oración del aviso, después del lugar: "Es su primer evento de temperatura hoy." / "Lleva N eventos de temperatura hoy."
- Cuenta los episodios del móvil (eventos de las reglas de temperatura, ya unidos) que tocan el día de Bogotá desde medianoche. No hace consulta nueva: el periodo más corto (24 h) siempre cubre el día.
- "Caliente ahora" sin evento de regla todavía cuenta como uno más. Un evento ALTA de ayer (la alarma mira 24 h) no dice conteo si hoy no hay ninguno.
- Frases `hoy|1` a `hoy|30` grabadas con Dora por `herramientas/grabar_voz_dora.py`.

**Ajuste del mismo día (antes de subirlo):** el usuario quiere que todo lo diga Dora. Se ampliaron los rangos grabados para que ningún número caiga en la voz del navegador:
- Hollín de 0 a 299 % (antes desde 40: el hollín tras regenerar salía con otra voz).
- Velocidad hasta 160 km/h.
- Grados de 60 a 150.
- Conteos del día y "Y N alertas más" ampliados.

Se verificó con un script que cada clave que el add-in puede pedir esté en `vozDora.js`.
