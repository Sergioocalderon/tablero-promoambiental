# v1.2.2 — Líneas que bloqueaba el filtro de Copiloto (2026-11-26)

## Por qué
Informe de Connect (Carlos Dávila, 25/11/2026): el portal Copiloto / Divemotor Connect tiene un filtro de seguridad (WAF) que
rechaza el guardado del add-in (403, sin mensaje claro) cuando una línea junta varias instrucciones con un `; if (`. Así se
frenaron Baterías y Velocidad. Ese mismo patrón está en otros add-ins del proyecto; algunos se han guardado bien igual
(probablemente el filtro bloquea por acumulación, no confirmado), pero se corrige en todos para no volver a tropezar.

## Cambios
- seguimientoVelocidad.parte.js (orden por severidad) y datos.js (describirError): cada `if` que venía después de un `;` en la misma línea pasa a su propia línea. Solo cambian saltos de línea
  y sangría; el código sin espacios es idéntico al anterior y la sintaxis se validó con Node. **No cambia la lógica.**
- Los scripts que arman los add-ins (`herramientas/construir_addin*.py`) ahora se niegan a generar el zip si el JS trae
  una línea así (`herramientas/revisar_filtro_copiloto.py`).

## Montaje
No hay que volver a montarlo: es el mismo arreglo que Connect hizo y subió como 1.2.2. Con esto el proyecto queda igual a lo publicado y el próximo cambio no vuelve a traer las líneas bloqueadas.
