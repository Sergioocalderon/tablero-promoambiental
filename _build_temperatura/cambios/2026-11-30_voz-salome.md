# v1.2: la alarma habla con la voz Salomé (Colombia)

**Fecha:** 2026-11-30
**Versión:** 1.1 → 1.2
**Archivos:** `seguimientoTemperatura.parte.js`, `_build_regeneracion_comun/ui.js` (funciones de voz compartidas), `config.json`, zip

## Contexto

El Centro de Monitoreo tiene alertas por voz (Kokoro "Dora", generada en un servidor Python). Un add-in no tiene
servidor, así que se usa la voz del navegador. El usuario escuchó las opciones en una página de prueba y eligió
**Microsoft Salomé (Colombia)**, que es una voz natural de Edge.

## Cambios

- Después del pitido, una voz dice hasta 3 alertas nuevas y "Y N alertas más" si hay más. Ejemplos:
  - "Móvil 1149, temperatura del motor 106 grados, nivel alto."
  - "Móvil 1149, evento de temperatura alto, máximo 108 grados."
- La voz habla solo la primera vez; cada 5 min se repite únicamente el pitido.
- Elige Salomé; si no existe, otra voz de Colombia y si tampoco, cualquier voz en español. Si el navegador no tiene
  ninguna voz en español, suena solo el pitido.
- Botón 🔊/🔇 junto a la campana para silenciar la voz. Se recuerda en ese navegador, en una clave que comparten
  todos los add-ins.
- El primer clic dentro del add-in deja la voz lista (el navegador no deja hablar sin un clic), igual que con el
  pitido.

## Verificación

- `node --check` sin errores.
- Prueba en node con voces simuladas: elige Salomé, recorta a 3 frases y quita la placa.
- **Sin probar dentro de MyGeotab.**
