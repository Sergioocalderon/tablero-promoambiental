# Seguimiento de Regeneraciones DPF v1.56 — alerta del umbral de regeneración (2026-12-11)

## Qué cambia

- **Nueva alerta "Regeneración pendiente" (grupo Llamar ya).** Se lee la señal "Umbral de regeneración de la carga de
  hollín" (`aPjallfoVZUuCp-wMm2ct-w`, 100 % = el motor pide regenerar). Si lleva **1 h acumulada sobre 100 %** (cada
  lectura cuenta hasta la siguiente, máximo 30 min; una lectura ≤ 100 % reinicia), el vehículo pasa a "Llamar ya" con
  el texto "Pedir hoy una regeneración estacionada al terminar el turno". No se pide si ya está regenerando (testigo en 1
  con lecturas recientes). Lámpara/regeneración que ya piden llamar o revisar mandan sobre esta alerta.
- Pitido, aviso en pantalla y voz ("Umbral de regeneración sobre cien por ciento: pedir regeneración estacionada hoy")
  **solo al entrar** en pendiente; respeta la base elegida y el filtro Grupos de MyGeotab.
- Columna Situación, mensaje por ciudad y expediente muestran el umbral (valor, desde cuándo, horas sobre 100 %).
- **Ficha del vehículo:** línea morada del umbral en la gráfica de hollín (con tooltip y leyenda) e indicador
  "Umbral de regeneración sobre 100 %" (horas en el período).
- **Corrección:** la duración de cada regeneración en la ficha, el expediente y el informe de turno se corta cuando se
  apaga el motor. Antes llegaba hasta la siguiente lectura del testigo (caso 1148, 10-12: "8 h 6 min" que fueron 3 min).

## Por qué

Propuesta de preventivo del DPF. Simulación en 90 días (12-09 a 11-12, 55 vehículos, 53 eventos de hollín ≥ 199 %
sostenido 90 min): esta regla atrapa 43 de 53 eventos, con ~40 h de adelanto (mediana) y ~2 avisos por día en la flota.

## Datos y carga

- Primera carga: 24 h del umbral de toda la flota (~31 mil lecturas); cada refresco trae solo lo nuevo (caché en memoria).
- Si la consulta del umbral falla, el tablero sigue con lo demás.
- Ficha: el umbral y la ignición del período son opcionales (sin ellos sale "—" y la duración como antes).

## Validación

La regla del add-in se repitió lectura a lectura sobre 90 días de 6 vehículos (1091, 1123, 1148, 1149, 1155, 3095) y dio
las mismas alertas que la simulación en Python, salvo 3 de 90: vehículos parqueados más de 24 h con el umbral alto,
que al volver a operar avisan de nuevo (el tablero solo mira 24 h). El bot de Telegram (`revisar_umbral_regeneracion`
en `telegram_alertas.py`) usa la misma regla.
