# 2026-12-02 — v1.32: la pantalla no se apaga con el add-in abierto

**Qué cambió (pedido del usuario: "quiero que la pantalla no se apague en 5 minutos"):** con el add-in abierto y
visible, el equipo ya no apaga ni bloquea la pantalla por inactividad (Screen Wake Lock del navegador,
`mantenerPantallaEncendida` en _build_regeneracion_comun/ui.js; Alertas lleva una copia). Al salir del add-in se suelta.
Si se minimiza la ventana o se cambia de pestaña, el navegador la suelta solo y el add-in la vuelve a pedir al regresar.

**Límites:** funciona en Edge y Chrome. No evita un bloqueo forzado por la política del dominio (si TI obliga a
bloquear a los N minutos, eso manda). Si el navegador no lo permite, no pasa nada visible: queda un aviso en la consola.

**Cómo se probó:** en Edge, la petición real de pantalla encendida fue aceptada y el add-in la pide al abrir (arnés local).
No se probó dentro de MyGeotab.
