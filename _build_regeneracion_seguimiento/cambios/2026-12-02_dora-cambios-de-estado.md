# 2026-12-02 — v1.40: Dora avisa los cambios de estado de cada vehículo

**Qué cambió (pedido del usuario: "que Dora notifique los cambios de estatus de cada vehículo; un cambio de 79 a 78 %
no es relevante, que sean cosas puntuales"):** en cada refresco (5 min) se compara cada vehículo con el refresco anterior
y Dora dice solo HECHOS, nunca un cambio de porcentaje:

| Hecho | Lo que dice |
|---|---|
| Pasa a "Revisar" | "Móvil X. Necesita revisión. Hollín en N por ciento." |
| Pasa a "Llamar" | "Móvil X. Hay que llamar al conductor. Hollín en N por ciento." |
| Oprimió el botón y el hollín no bajó | "Móvil X. Oprimió el botón y no regeneró." |
| Se encendió la lámpara DPF | "Móvil X. Se encendió la lámpara del filtro." |
| Empezó una regeneración manual | "Móvil X. Empezó la regeneración manual." |
| Oprimieron el botón | "Móvil X. Oprimieron el botón de regeneración." |
| Empezó una regeneración automática | "Móvil X. Empezó a regenerar sola." |
| Terminó la regeneración | "Móvil X. Terminó la regeneración. Hollín en N por ciento." |

- Si a un vehículo le pasan varias cosas en el mismo refresco, se dice solo la más importante (orden de la tabla).
- El mismo aviso del mismo vehículo no se repite antes de 60 min (el testigo y los grupos pueden ir y venir).
- La primera carga al abrir es la base: lo que ya estaba no suena. Un vehículo que ya dijo "Parar" no repite cambio.
- Respeta la base elegida y el filtro "Grupos", igual que los demás avisos. Orden de la voz: parar, cambios, próximos.
- Frases nuevas grabadas con Dora (`herramientas/grabar_voz_dora.py _build_regeneracion_seguimiento`; el script ahora
  acepta las carpetas a grabar). El móvil va como oración aparte ("Móvil X.") para no grabar 8 frases por vehículo.

Código: `revisarCambiosEstado` en seguimientoRegeneracion.parte.js.

**Límites:** "Terminó" sale cuando el testigo de regeneración marca 0; como llega cada ~30 min, una lectura en 0
suelta en medio de una regeneración puede dar un "terminó" falso (no se repite antes de 60 min). Con el add-in
cerrado no hay comparación: al abrirlo, lo que cambió mientras tanto no se anuncia.

**Cómo se probó:** prueba en Node de la comparación (79→78 % no dice nada; empieza/termina; no repite en 60 min; solo
lo más importante). No se probó dentro de MyGeotab.
