# v1.19: los excesos de hoy van en la tarjeta, separados por rango (ya no los dice la voz)

**Fecha:** 2026-12-04
**Versión:** 1.18 → 1.19
**Archivos:** `datos.js`, `seguimientoVelocidad.parte.js`, `vozDora.js` (regrabado sin las frases `hoy|N`),
`herramientas/grabar_voz_dora.py`, `config.json`, zip

## Contexto

Desde la v1.17, Dora decía "Lleva N excesos hoy". El usuario pidió verlo en la tarjeta, porque con solo el número no
sabe qué exceso tuvo en cada rango.

## Cambios

- **Voz:** dice el móvil, la severidad y la velocidad; ya no dice el conteo. Se quitaron las 150 frases `hoy|N` de
  `vozDora.js`, que pasó de ~8,6 MB a 7,1 MB.
- **Tarjeta de cada vehículo en alarma:** nueva fila con el conteo y una pastilla por rango, apagada si está en 0. El
  exceso de ahora se cuenta con su pico actual. Ejemplo:

  > Hoy: 4 excesos · Baja (50-60 km/h): 2 · Media (60-70 km/h): 1 · Alta (70+ km/h): 1

- **El rango sale del pico de cada exceso:**
  - Para cada evento de la regla de hoy ya cerrado, se lee la velocidad del motor dentro del evento.
  - Se descarta la lectura anterior al inicio que Geotab devuelve también.
  - Se consulta solo para los vehículos en alarma, una vez por evento, en un multiCall de hasta 100 por refresco.
  - Lo que aún no se leyó aparece como "N sin rango todavía". Si la lectura falla, se ve el conteo sin rango.
- Un pico leído por debajo de 50 se cuenta como baja, porque la regla ya disparó por encima de 50 km/h.

## Verificación

- `node --check` sin errores y sin "; if (" en una línea.
- Prueba con API simulada:
  - clasifica 63 → media, 75 → alta y el actual 55 → baja;
  - ignora la lectura anterior al evento;
  - no repite consultas;
  - no consulta vehículos que no están en alarma.
- **Sin probar dentro de MyGeotab.**
