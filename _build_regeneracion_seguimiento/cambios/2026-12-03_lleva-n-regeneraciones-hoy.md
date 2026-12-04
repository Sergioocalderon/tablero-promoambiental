# 2026-12-03 — v1.44: Dora dice cuántas regeneraciones lleva hoy

**Pedido:** que la voz diga "lleva N hoy", igual que Velocidad v1.17.

**Cambio:**
- Última oración en los avisos de parar, próximo y cambios de estado: "No ha regenerado hoy." / "Lleva una regeneración hoy." / "Lleva N regeneraciones hoy."
- Cuenta los tramos del testigo en 1 (regenerando) que terminan hoy o siguen abiertos. El 2 ("la pide sin hacerla") no cuenta.
- Dos tramos separados por 15 min o menos son una sola regeneración. Medido en 48 h de la flota: 190 tramos sueltos quedan en 161 unidos, y casi igual uniendo 30 min.
- Sale del testigo de 48 h que el add-in ya lee: no hay consulta nueva. Si el móvil no reporta el testigo, no se dice nada.
- Frases `hoy|0` a `hoy|20` grabadas con Dora.

**Ajuste del mismo día (antes de subirlo):** el usuario quiere que todo lo diga Dora. Se ampliaron los rangos grabados para que ningún número caiga en la voz del navegador:
- Hollín de 0 a 299 % (antes desde 40: el hollín tras regenerar salía con otra voz).
- Velocidad hasta 160 km/h.
- Grados de 60 a 150.
- Conteos del día y "Y N alertas más" ampliados.

Se verificó con un script que cada clave que el add-in puede pedir esté en `vozDora.js`.
