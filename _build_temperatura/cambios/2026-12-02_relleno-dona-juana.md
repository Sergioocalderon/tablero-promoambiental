# 2026-12-02 — v1.13: "Relleno Sanitario Doña Juana" como lugar

**Qué cambió (pedido del usuario, con captura del mapa: "los que salgan en el relleno colócalos como sale"):**
- Dentro del relleno Geotab da direcciones sin sentido ("Vía Sin Nombre, Bogotá", "Cl. 71 Sur #3 A"). Ahora, si el punto
  cae en la zona de Geotab "BOGOTÁ-PARQUE DE INNOVACION DOÑA JUANA" (id b28CA; GetAddresses devuelve las zonas del
  punto), el lugar es **"Relleno Sanitario Doña Juana"**, igual que en el mapa: tabla, tarjetas, franja de la alarma y
  expediente.
- Voz de Dora: "En el relleno Doña Juana." (grabada; va primera en LUGARES_HABLADOS).

**Ojo:** el id de la zona está fijo en datos.js (ZONAS_CON_NOMBRE). Si la zona se borra o se rehace en Geotab, hay que
poner el id nuevo. Ahí mismo se pueden agregar otras zonas con nombre propio.

**Cómo se probó:** arnés local con datos reales: los eventos del 1156 y el 1155 salen como "Relleno Sanitario Doña
Juana"; los demás siguen con su dirección. No se probó dentro de MyGeotab.
