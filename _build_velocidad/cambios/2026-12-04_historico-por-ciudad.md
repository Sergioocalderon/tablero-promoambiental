# v1.20: pestaña "Histórico por ciudad"

**Fecha:** 2026-12-04
**Versión:** 1.19 → 1.20
**Archivos:**
- `historico.js` (nuevo) y `seguimientoVelocidad.parte.js` (pestañas);
- `herramientas/construir_addin_velocidad.py` (incluye `historico.js`) y `config.json`, zip;
- `herramientas/picos_velocidad.py` (nuevo) y el paso nuevo en `.github/workflows/alertas-telegram.yml`.

## Pedido

El usuario pidió un apartado para ver el histórico de la ciudad con cuatro cosas: resumen por ciudad, ranking de
móviles, tendencia por día y lista de excesos. El periodo se elige entre hoy, 7 y 30 días.

## Cómo se arma

- **Pestañas:** "En vivo" (lo de siempre) e "Histórico por ciudad". La alarma y la voz siguen funcionando con la
  pestaña de histórico abierta.
- **Excesos:** los eventos de la regla `V_VELOCIDAD MAYOR A 50 KM/H`.
  - Se piden en tramos de 5 días, porque son ~1.900 al día y una consulta trae como máximo 50.000.
  - El día de un exceso es el de su inicio.
  - Respeta el filtro "Grupos" de MyGeotab y el filtro de ciudad.
- **Rango (baja/media/alta):** sale de la velocidad máxima de cada exceso.
  - El navegador no puede pedir una velocidad por exceso, así que la calcula aparte `herramientas/picos_velocidad.py`.
  - El script lee la velocidad del motor dentro de cada evento y guarda el máximo en Geotab como AddInData:
    - `addInId` `aJAg3CGyPT42Jrc3f7QBPhw`, visible para el grupo *Promoambiental;
    - un registro por día y parte, con hasta 300 pares `[id del evento, km/h]`.
  - Se guarda como lista de pares y no como diccionario, porque mygeotab pasa a camelCase las claves con "_" y
    rompía los ids.
  - El workflow del bot lo corre en cada ciclo con `--una-vez`: hoy y ayer, hasta 200 excesos por corrida.
  - Los 30 días anteriores se llenaron una vez con `--backfill 30`.
  - Lo que todavía no se calcula sale "sin rango"; nunca se inventa un valor.
- **Lo que muestra:**
  - KPIs: total, baja, media y alta;
  - una tarjeta por ciudad (clic para filtrar);
  - barras apiladas por día, o por hora si el periodo es hoy;
  - ranking de móviles: alta, luego media y luego total, con velocidad máxima, tiempo sobre 50 y último exceso;
  - lista de excesos, la más reciente primero, de a 100, con un botón de mapa que busca la posición GPS al inicio
    del exceso.

## Verificación

- `node --check` sin errores y sin "; if (" en una línea.
- Prueba en Chrome con API simulada y capturas: 7 días, filtro Cali, hoy por hora; sin errores en la consola.
- `picos_velocidad.py --autoprueba` pasa. Día completo real: 1.766 excesos en 253 s, y una segunda pasada no
  repite nada.
- **Sin probar dentro de MyGeotab.**
