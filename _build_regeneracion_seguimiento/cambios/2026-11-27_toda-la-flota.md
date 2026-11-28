# v1.28 — Toma todos los vehículos de la flota, no solo los de una regla (2026-11-27)

## Por qué
El usuario quiere identificar si **cualquier** vehículo necesita regenerar, sin importar los grupos. Antes la lista
salía de los grupos de la regla "Regeneración Manual Inactiva y Lámpara DPF Encendida - C" (83 vehículos el
2026-10-27). Un grupo nuevo que nadie agregaba a esa regla dejaba vehículos sin vigilar.

## Cambios
- Alcance: todos los vehículos **activos** del grupo raíz `*Promoambiental`, igual que Validación de Baterías. Los
  dados de baja (`activeTo` vencido) no entran. La base de Geotab se comparte con otras cuentas: por eso se acota al
  grupo raíz.
- Ya no se consulta ninguna regla. Si el grupo raíz no existe, la pantalla lo dice.
- Los vehículos sin DPF o sin señal (no reportan hollín ni lámpara: Atego, NHR, N400, modelos viejos) no generan
  alertas: quedan en el aviso de "sin señal", como antes.
- Pieza común `_build_regeneracion_comun/datos.js` y `logica_1_hollin.js`: el cambio aplica a los tres add-ins de
  regeneración.
- El html carga el js con `?v=<versión>`.

Probado con Geotab simulado (Node): solo entran los vehículos del grupo raíz, los dados de baja no entran, y la ciudad y
la marca se leen igual. Sin probar contra Geotab real: la red de hoy bloquea la conexión (firewall Fortinet).
