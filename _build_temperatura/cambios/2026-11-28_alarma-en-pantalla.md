# v1.1 — Alarma en pantalla, igual que Alertas por Severidad (2026-11-28)

## Por qué
El usuario preguntó si el add-in "saca alertas así como lo de fallas". En la v1.0 solo mostraba la sección "Calientes ahora", sin sonido ni aviso.

## Cambios
- **Alarma:** se dispara cuando un vehículo entra en "Calientes ahora" o aparece un evento ALTA nuevo de las últimas 24 h.
  - Suena una sirena: cuadrada y aguda para ALTA, triangular y grave para MEDIA. Son los mismos tonos de Alertas por Severidad.
  - Sale una franja roja o naranja con la lista y se enciende la campana con un punto rojo.
  - La sirena se repite cada 5 min, hasta 6 veces, mientras nadie la marque como vista.
- **Cuándo vuelve a sonar:**
  - "Caliente ahora" se recuerda por vehículo y nivel: si un vehículo pasa de MEDIA a ALTA, suena otra vez.
  - Cuando una alerta deja de estar activa se libera, así que si el vehículo se enfría y se vuelve a calentar, avisa de nuevo.
  - Lo ya avisado se guarda en el navegador (localStorage).
  - La primera vez que se abre el add-in en un navegador no suena: lo que ya estaba activo se guarda en silencio, igual que en fallas.
- **Eventos viejos:** solo avisan los eventos ALTA de las últimas 24 h, para que al cambiar el periodo de 7 a 30 días no suenen eventos viejos.
- **Refresco:** cada 1 min en vez de cada 5. Las lecturas de los eventos cerrados siguen en caché, así que cada minuto se consultan las reglas, la última lectura de la flota y solo los eventos recientes.
- **Activar el sonido:** el primer clic dentro del add-in deja el audio listo, porque el navegador no deja sonar sin un clic.
- **"Cómo se calcula":** ahora explica la alarma.

## Probado
- Con los datos reales de 7 días y el estado ya guardado, salió la franja con 5 eventos ALTA de las últimas 24 h y la campana se encendió.
- La primera vez (sin estado guardado) no suena ni muestra la franja.
- Filtro WAF de Copiloto: sin líneas bloqueadas.

## No probado
- Que el sonido salga dentro de MyGeotab.
- Una alerta "caliente ahora" con datos reales: en la prueba no hubo ningún vehículo caliente.
