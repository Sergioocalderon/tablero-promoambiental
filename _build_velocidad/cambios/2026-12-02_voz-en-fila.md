# 2026-12-02 — v1.16: la voz de Dora no se cruza

**Qué cambió (pedido del usuario: "que lo que indica Dora no se cruce ni con el mismo add-in ni con otro"):** todas las
alertas habladas pasan por una sola fila del navegador (`navigator.locks`, nombre `addinsPromo.voz`), compartida por
todos los add-ins abiertos en ese navegador, en pestañas o ventanas distintas. Cada alerta completa espera a que termine
la anterior, en orden de llegada.
- Antes, una alerta nueva del mismo add-in empezaba mientras la anterior aún decía su frase, y dos add-ins podían hablar
  a la vez.
- Una frase que no avisa que terminó suelta la fila a los 15 s, para no dejar mudos a los demás.
- Silenciar (🔊) descarta lo pendiente y suelta la fila de inmediato.

Código en `hablar`/`enFilaDeVoz` de _build_regeneracion_comun/ui.js (Alertas lleva una copia).

**Límites:** el pitido no entra en la fila; puede sonar encima de la voz de otro add-in. Solo coordina dentro del
mismo navegador: dos computadores o dos navegadores distintos no se enteran entre sí.

**Cómo se probó:** prueba en Node con dos add-ins simulados: las frases salen una tras otra y no se solapan, y
silenciar libera la fila. No se probó dentro de MyGeotab.
