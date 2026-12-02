# v1.5: la alarma habla con la voz Salomé (Colombia)

**Fecha:** 2026-12-01
**Versión:** 1.4 → 1.5
**Archivos:** `seguimientoVelocidad.parte.js`, `_build_regeneracion_comun/ui.js` (frase "Y una alerta más"), `config.json`, zip

## Contexto

Es la misma voz que Seguimiento de Temperatura v1.2 (ver `_build_temperatura/cambios/2026-11-30_voz-salome.md`):
la voz del navegador, con Microsoft Salomé (Colombia) como primera opción.

## Cambios

- Cuando un vehículo entra en alarma o sube de severidad (desde el nivel de "Sonar desde la severidad"), después de
  los 3 pitidos una voz dice hasta 3 vehículos y "Y N alertas más" si hay más. Ejemplo:
  "Móvil 1149, 72 kilómetros por hora, severidad alta." La velocidad es el pico de la racha.
- Habla solo si el sonido está activado: el mismo clic en "Sonido activado" deja lista la voz.
- Botón 🔊/🔇 junto al de sonido, para silenciar solo la voz. Comparte la clave con los demás add-ins
  (`addinsPromo.vozActiva`).
- En `ui.js`, "Y 1 alertas más" pasa a decir "Y una alerta más". Temperatura toma este cambio en su próxima versión.

## Verificación

- `node --check` sin errores.
- Prueba en node con voces simuladas: con el sonido apagado no habla; no repite al seguir el mismo vehículo en
  alarma; calla las severidades bajo el umbral; recorta a 3 y resume el resto.
- **Sin probar dentro de MyGeotab.**
