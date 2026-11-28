# v1.24 — Imagen para WhatsApp: solo lo esencial y diseño nuevo (2026-11-26)

## Por qué
El usuario quiere que la imagen que se envía por WhatsApp tenga solo el expediente y la gráfica, sin el texto de "Qué hacer"
y sin la sección de 7 días. Mandó un diseño de referencia para inspirarse.

## Cambios en la imagen (el modal del tablero no cambia)
- **Fuera de la imagen:**
  - la sección "Regeneraciones de los últimos 7 días" (v1.22), que sigue en el expediente del tablero;
  - el texto "Qué hacer". Solo queda la nota del testigo o del motor, por ejemplo "El testigo de regeneración está activo
    desde…", sobre fondo ámbar. Si no hay nota, no hay caja.
- **Diseño, tomado de la referencia:**
  - banda del móvil con borde azul y la marca en una pastilla gris;
  - ícono "DPF" en ámbar junto al título cuando la lámpara está encendida;
  - íconos de reloj (Duración) y calendario (Inicio) en los recuadros;
  - "Último registro" con la pastilla "hace X min";
  - "Hollín actual" en rojo cuando está sobre el umbral de la marca, con una barra de 0 a 200 % y una marca blanca en el umbral;
  - bandas de la gráfica con más color: BAJA verde, MEDIA ámbar, ALTA rojo.
- Se mantienen las etiquetas de picos y valles de la v1.23.
- Código: se quitó lo que dibujaba la sección de 7 días en la imagen (`dibujarHistorialImg`). El botón verde de la fila
  vuelve a generar la imagen sin consultar los 7 días.

Probado generando la imagen con los datos reales del 1151.
