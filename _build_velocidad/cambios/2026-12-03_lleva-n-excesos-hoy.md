# 2026-12-03 — v1.17: Dora dice cuántos excesos lleva hoy

**Pedido:** que la voz diga "lleva N hoy" en cada aviso (pendiente acordado desde el 2026-12-01).

**Cambio:**
- Tercera oración en el aviso: "Es su primer exceso hoy." / "Lleva N excesos hoy.", después de "Va a N kilómetros por hora."
- El conteo sale de los eventos de la regla `V_VELOCIDAD MAYOR A 50 KM/H` (id `aY_X-HaqiSEmrNe8vpPlFFA`) desde la medianoche de Bogotá. La primera carga del día trae el día completo (~1.000 eventos de toda la flota) y los refrescos traen solo los últimos 15 min.
- Incluye el exceso que está sonando. Un evento de Geotab que toca la racha actual, o que termina menos de 1 min antes, se toma como ese mismo exceso. Así no se cuenta doble, esté o no registrado ya en Geotab.
- Si la consulta de eventos falla, el tablero sigue igual y la voz solo omite el conteo.
- Frases grabadas por `herramientas/grabar_voz_dora.py` (`hoy|1` a `hoy|99`, con "veintiún / treinta y un"). De 100 en adelante las dice la voz del navegador.

**Ajuste del mismo día (antes de subirlo):** el usuario quiere que todo lo diga Dora. Se ampliaron los rangos grabados para que ningún número caiga en la voz del navegador:
- Hollín de 0 a 299 % (antes desde 40: el hollín tras regenerar salía con otra voz).
- Velocidad hasta 160 km/h.
- Grados de 60 a 150.
- Conteos del día y "Y N alertas más" ampliados.

Se verificó con un script que cada clave que el add-in puede pedir esté en `vozDora.js`.
