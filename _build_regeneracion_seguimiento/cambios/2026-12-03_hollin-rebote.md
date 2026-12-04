# 2026-12-03 — v1.42: el hollín muestra que volvió a subir, no una bajada vieja

**Problema (caso 3094-GVT509, 03/12 08:46):** el testigo llevaba 18 h encendido sin apagarse (alternando 1 "regenerando" y
2 "necesaria"). En ese rato el hollín bajó y subió cuatro veces (200 → 81, 196 → 84, 200 → 69 y 63 → 147 %). La tabla decía
en verde "177 % → 126 % ▼ bajó 51 pts / ▼ pico 193 %, ya bajó 67 pts", comparando con la lectura del inicio (02/12 14:21) y
con un pico de la noche, cuando en ese momento el hollín subía 63 puntos en hora y media.

**Qué cambió:** si después del inicio el hollín llegó a un mínimo y desde ahí subió 10 puntos o más, la tendencia se mide
desde ese mínimo:
- Tabla: "63 % → 131 %" en rojo, "▲ subió 68 pts desde 03-dic 07:06". Ya no salen las líneas de "bajó" ni de "pico".
- Expediente, tarjeta Hollín: "63 % → 131 %", "bajó a 63 % el … y volvió a subir 68 puntos".
- "En curso" ya no dice "No hace falta llamar: regenera sola y el hollín baja" si el hollín volvió a subir.

**Sin cambios:** cuándo sale "Validar el sistema" (hollín ≥ 110 %), la voz, la duración y el inicio.

**Cómo se probó:** con las lecturas reales del 3094 (solo `Get`) pasadas a `analizarRegeneracionActiva` en Node: rebote
63 % → 131 %, sin pico, estado VALIDAR. No se probó dentro de MyGeotab.
