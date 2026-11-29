"""
reporte_regeneracion_ciudades.py -- vehiculos que necesitan regenerar el DPF, por ciudad
=========================================================================================

Para pasarle a cada coordinador la lista de su ciudad (2026-10-13, pedido del usuario).

Dos listas por ciudad:
  REGENERAR YA  -- la lampara del DPF esta encendida (el motor pide regeneracion).
                   Mismo criterio de episodio que la vigilancia de cumplimiento
                   (vigilancia_cumplimiento_regeneracion.py): un 0 de la lampara con el
                   motor apagado o con el interruptor manual activo NO la apaga.
  PROXIMOS      -- lampara apagada pero hollin sobre el umbral DE SU MARCA: International 80 %
                   (--hollin-proximo), Foton 95 %, Kenworth 100 %. Medido en esta flota con 30 dias
                   de hollin: la lampara de los International se enciende hacia 125-148 % (mediana
                   138 %) y el 80 % da ~5 h de adelanto; los Foton no pasan de ~102 % (regeneran hacia
                   100 %) y los Kenworth casi no acumulan, asi que con 80 % solo daban ruido.

Salida (en reportes/ y copia en Descargas):
  regeneracion_por_ciudad.xlsx   resumen + una hoja por ciudad
  regeneracion_whatsapp.txt      un mensaje por ciudad, listo para copiar y pegar

Uso:
    python reporte_regeneracion_ciudades.py
    python reporte_regeneracion_ciudades.py --hollin-proximo 90 --dias 14
    python reporte_regeneracion_ciudades.py --telegram          # ademas manda un mensaje por ciudad al bot
    python reporte_regeneracion_ciudades.py --cruces            # aviso inmediato al cruzar el umbral (cada 5 min, 12 h entre avisos del mismo vehiculo)
    python reporte_regeneracion_ciudades.py --regen-activa      # aviso al encenderse el testigo de regeneracion (hollin >= 60 %) y si a los 150 min no bajo
    python reporte_regeneracion_ciudades.py --cronicos          # vehiculos con hollin alto recurrente (lista para el taller)
    python reporte_regeneracion_ciudades.py --diario --telegram
        # lo que corre alertas-telegram.yml cada 5 min: solo actua despues de las 06:00
        # (Bogota) y UNA vez al dia; si no, sale enseguida sin conectarse a Geotab. No genera
        # Excel (en GitHub no hace falta). Un mensaje por ciudad con novedad + una linea con las
        # ciudades sin novedad. Si un envio falla, reintenta solo las ciudades que faltan.

Solo LEE datos de Geotab. Demora ~1 minuto. Solo se pueden evaluar los vehiculos que
reportan hollin: los demas se cuentan aparte (no hay forma de saber su nivel).
"""
import argparse
import contextlib
import io
import json
import os
import pathlib
import shutil
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pandas as pd

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

CARPETA_HERRAMIENTAS = pathlib.Path(__file__).resolve().parent
CARPETA_REPO = CARPETA_HERRAMIENTAS.parent
sys.path.insert(0, str(CARPETA_HERRAMIENTAS))
sys.path.insert(0, str(CARPETA_REPO))

import geotab_comun as gc  # noqa: E402
import detectar_regeneracion_dpf as dd  # noqa: E402
import vigilancia_cumplimiento_regeneracion as vg  # noqa: E402

TZ = ZoneInfo('America/Bogota')
HOLLIN_PROXIMO_DEFECTO = 80      # International y las demas marcas
# Umbral de "proximo a regenerar" por marca (validado con 30 dias de hollin, 2026-10-14): los
# International suben hasta 198 % y el 80 % da ~5 h de adelanto antes de la lampara (125 %); los Foton
# no pasan de ~102 % (regeneran hacia 100 %, la lampara nunca se les vio) y los Kenworth casi no
# acumulan: con 80 % solo generaban ruido.
UMBRAL_HOLLIN_POR_MARCA = (('foton', 95), ('kenworth', 100))
COOLDOWN_AVISO_HORAS = 12        # un mismo vehiculo no vuelve a avisar antes de esto, aunque baje y vuelva a cruzar
HOLLIN_MAX_VALIDO = 150          # lecturas >= 150 se descartan como ruido en el ultimo dato (ver detectar_regeneracion_dpf)
HORAS_HOLLIN_RECIENTE = 48       # el ultimo hollin debe ser de las ultimas 48 h para contar
MARCAS = ('international', 'kenworth', 'foton', 'chevrolet', 'mercedes', 'volks', 'freightliner', 'hino')
NOMBRE_CIUDAD = {
    'PROMO AMBIENTAL DISTRITO BOGOTA': 'Bogotá (Distrito)', 'PACARIBE': 'Cartagena (Pacaribe)', 'PROMO CALI': 'Cali',
    'PROMO VALLE': 'Valle', 'SER AMBIENTAL': 'Ser Ambiental', 'ESTACIÓN DE TRANSFERENCIA ZIPA': 'Zipaquirá (Estación de transferencia)',
}
RUTA_XLSX = CARPETA_REPO / 'reportes' / 'regeneracion_por_ciudad.xlsx'
RUTA_TXT = CARPETA_REPO / 'reportes' / 'regeneracion_whatsapp.txt'
DESCARGAS = pathlib.Path.home() / 'Downloads'
RUTA_ESTADO_ENVIO = CARPETA_REPO / 'reportes' / 'estado_envio_regeneracion_ciudades.json'
HORA_ENVIO_DIARIO = 6            # hora de Bogota a partir de la cual se manda el mensaje del dia (turno R1 empieza a las 5)


def fm(t):
    return t.strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def ciudad_y_marca(dev, gpi, padre, raiz_hijos):
    ciudad, marca = None, None
    for g in dev.get('groups') or []:
        gid = gc.obtener_id(g)
        while gid:
            nombre = (gpi.get(gid, {}).get('name') or '').strip()
            if gid in raiz_hijos and nombre.lower() not in gc.GRUPOS_RAIZ_NO_CIUDAD and not ciudad:
                ciudad = nombre
            if not marca and nombre.lower().startswith(MARCAS):
                marca = nombre.title()
            gid = padre.get(gid)
    return NOMBRE_CIUDAD.get(ciudad, ciudad or 'Sin ciudad'), marca or 'Sin marca'


def ultimo_hollin(api, ahora, ids_validos):
    """{id_veh: (porcentaje, fecha)} con la ultima lectura de hollin de las ultimas 48 h."""
    llamadas = [('Get', {'typeName': 'StatusData', 'search': {
        'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_HOLLIN},
        'fromDate': fm(ahora - timedelta(hours=24 * (k + 1))), 'toDate': fm(ahora - timedelta(hours=24 * k))},
        'resultsLimit': 50000}) for k in range(2)]
    res = gc._multi_call_con_reintentos(api, llamadas, 'hollin')
    ult = {}
    for lote in res:
        for x in lote or []:
            v = gc.obtener_id(x['device'])
            try:
                val = float(x['data'])
            except (TypeError, ValueError):
                continue
            t = pd.Timestamp(x['dateTime'])
            if v in ids_validos and val < HOLLIN_MAX_VALIDO and (v not in ult or t > ult[v][1]):
                ult[v] = (val, t)
    return {v: u for v, u in ult.items() if (ahora - u[1]) <= timedelta(hours=HORAS_HOLLIN_RECIENTE)}


def fmt_fecha(t):
    return pd.Timestamp(t).tz_convert(TZ).strftime('%d-%b %H:%M').lower() if t is not None else ''


def fmt_h(h):
    return f'{h:.1f}'.replace('.', ',')


def umbral_marca(marca, base=HOLLIN_PROXIMO_DEFECTO):
    """Umbral de hollin (%) para 'proximo a regenerar' segun la marca; `base` aplica a las demas."""
    m = (marca or '').lower()
    for prefijo, umbral in UMBRAL_HOLLIN_POR_MARCA:
        if m.startswith(prefijo):
            return umbral
    return base


def construir_filas(api, vehiculos, ahora, dias, hollin_proximo):
    devs = {d['id']: d for d in api.get('Device')}
    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    raiz = next((g for g in gpi.values() if (g.get('name') or '').strip().startswith('*')), None)
    raiz_hijos = {gc.obtener_id(h) for h in (raiz or {}).get('children') or []}

    print(f'Reconstruyendo el estado de la lámpara de {len(vehiculos)} vehículos ({dias} días)...')
    with contextlib.redirect_stdout(io.StringIO()):          # el backfill imprime una linea por vehiculo
        estado = vg.ciclo_backfill(api, vehiculos, dias)
    hollin = ultimo_hollin(api, ahora, {v['id'] for v in vehiculos})

    filas, sin_hollin, total_por_ciudad = [], [], {}
    for v in vehiculos:
        e = estado.get(v['id'], {})
        ciudad, marca = ciudad_y_marca(devs[v['id']], gpi, padre, raiz_hijos)
        total_por_ciudad[ciudad] = total_por_ciudad.get(ciudad, 0) + 1
        h = hollin.get(v['id'])
        lamp = e.get('lamp_on_desde')
        if h is None:
            sin_hollin.append((ciudad, v['name']))
        base = {'Ciudad': ciudad, 'Vehículo': v['name'], 'Marca': marca, 'Hollín %': round(h[0]) if h else None,
                'Hollín leído': fmt_fecha(h[1]) if h else ''}
        if lamp:
            desde = pd.Timestamp(lamp)
            horas_motor = float(e.get('seg_motor_episodio') or 0) / 3600
            horas_total = (ahora - desde).total_seconds() / 3600
            obs = []
            if horas_total >= 24 and horas_motor < 1:
                obs.append('casi sin motor encendido: posible vehículo parqueado o fuera de servicio')
            if horas_total >= 24 * dias - 1:
                obs.append(f'lámpara encendida durante toda la ventana de {dias} días o más')
            if e.get('interruptor_activado_desde'):
                obs.append(f"interruptor manual activado desde {fmt_fecha(e['interruptor_activado_desde'])}")
            filas.append({**base, 'Prioridad': 'REGENERAR YA', 'Lámpara desde': fmt_fecha(desde),
                          'Horas con lámpara': round(horas_total, 1), 'Horas de motor con lámpara': round(horas_motor, 1),
                          'Observación': '; '.join(obs)})
        elif h and h[0] >= umbral_marca(marca, hollin_proximo):
            u = umbral_marca(marca, hollin_proximo)
            filas.append({**base, 'Prioridad': 'PRÓXIMO', 'Umbral': u, 'Lámpara desde': '', 'Horas con lámpara': None,
                          'Horas de motor con lámpara': None, 'Observación': f'hollín sobre {u} % (umbral de {marca}), lámpara aún apagada'})
    return filas, sin_hollin, total_por_ciudad


def mensaje_ciudad(ciudad, filas, ahora, hollin_proximo, total=0, sin_dato=0):
    ya = sorted([f for f in filas if f['Prioridad'] == 'REGENERAR YA'], key=lambda f: -(f['Horas de motor con lámpara'] or 0))
    prox = sorted([f for f in filas if f['Prioridad'] == 'PRÓXIMO'], key=lambda f: -(f['Hollín %'] or 0))
    L = [f'🔧 REGENERACIÓN DPF — {ciudad}', f'{ahora.astimezone(TZ):%d-%b-%Y %H:%M}'.lower(), '']
    if ya:
        L.append(f'🔴 REGENERAR YA — lámpara encendida ({len(ya)})')
        for f in ya:
            extra = f" · hollín {f['Hollín %']} %" if f['Hollín %'] is not None else ''
            nota = ' · ⚠ parqueado o fuera de servicio' if 'parqueado' in f['Observación'] else ''
            man = ' · interruptor manual activo' if 'interruptor' in f['Observación'] else ''
            L.append(f"• {f['Vehículo']} · desde {f['Lámpara desde']} · {fmt_h(f['Horas de motor con lámpara'])} h de motor{extra}{man}{nota}")
        L.append('')
    if prox:
        L.append(f'🟡 PRÓXIMOS — hollín sobre el umbral de su marca, lámpara apagada ({len(prox)})')
        for f in prox:
            L.append(f"• {f['Vehículo']} · hollín {f['Hollín %']} % (umbral {f['Umbral']} %)")
        L.append('')
    if not ya and not prox:
        L.append('✅ Sin vehículos para regenerar por ahora.')
        L.append('')
    L.append(f'Umbral de "próximo": International {hollin_proximo:g} %, Foton 95 %, Kenworth 100 %. La lámpara se enciende hacia 125 % o más.')
    if sin_dato:
        L.append(f'({sin_dato} de {total} vehículos de esta ciudad no reportan hollín: solo se les detecta la lámpara encendida.)')
    return '\n'.join(L)


def escribir_excel(resumen, df, todas_ciudades):
    cols = ['Prioridad', 'Vehículo', 'Marca', 'Hollín %', 'Umbral', 'Hollín leído', 'Lámpara desde', 'Horas con lámpara', 'Horas de motor con lámpara', 'Observación']
    RUTA_XLSX.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(RUTA_XLSX, engine='openpyxl') as w:
        pd.DataFrame(resumen).to_excel(w, sheet_name='Resumen', index=False)
        for c in todas_ciudades:
            d = df[df['Ciudad'] == c][cols] if len(df) else pd.DataFrame(columns=cols)
            d = d.sort_values(['Prioridad', 'Hollín %'], ascending=[False, False]) if len(d) else d
            d.to_excel(w, sheet_name=c[:31].replace('/', '-'), index=False)
        for ws in w.book.worksheets:
            for col in ws.columns:
                ws.column_dimensions[col[0].column_letter].width = min(60, max(12, max(len(str(x.value or '')) for x in col) + 2))
            ws.freeze_panes = 'A2'


def cargar_estado_envio():
    try:
        return json.loads(RUTA_ESTADO_ENVIO.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def guardar_estado_envio(estado):
    RUTA_ESTADO_ENVIO.parent.mkdir(parents=True, exist_ok=True)
    RUTA_ESTADO_ENVIO.write_text(json.dumps(estado, ensure_ascii=False), encoding='utf-8')


def avisar_github(corrio):
    """Le dice al workflow si hubo corrida real (para guardar el cache solo entonces)."""
    salida = os.environ.get('GITHUB_OUTPUT')
    if salida:
        with open(salida, 'a', encoding='utf-8') as f:
            f.write(f'generado={"true" if corrio else "false"}\n')


def enviar_por_ciudad(mensajes_por_ciudad, hay_novedad, hoy, enviar):
    """Manda un mensaje por ciudad con novedad y una linea con las que no tienen. `enviar` devuelve
    True si el envio salio. Solo se marca como enviado lo que salio (mismo principio que
    telegram_alertas.py): si algo falla, la proxima corrida reintenta solo lo que falta, sin
    repetir lo que ya llego. Devuelve True si no quedo nada pendiente."""
    estado = cargar_estado_envio()
    enviadas = set(estado.get('enviadas', [])) if estado.get('fecha') == hoy else set()
    con_novedad = [c for c in mensajes_por_ciudad if hay_novedad[c]]
    sin_novedad = [c for c in mensajes_por_ciudad if not hay_novedad[c]]
    pendientes = [(c, mensajes_por_ciudad[c]) for c in con_novedad]
    if sin_novedad:
        pendientes.append(('_sin_novedad', '✅ Regeneración DPF — sin novedades hoy en: ' + ', '.join(sin_novedad) + '.'))
    todo_ok = True
    for clave, texto in pendientes:
        if clave in enviadas:
            continue
        if enviar(texto):
            enviadas.add(clave)
            guardar_estado_envio({'fecha': hoy, 'enviadas': sorted(enviadas)})
        else:
            todo_ok = False
            print(f'*** No se pudo enviar el mensaje de {clave}; se reintenta en la siguiente corrida ***')
    if todo_ok:
        guardar_estado_envio({'fecha': hoy, 'enviadas': sorted(enviadas), 'completo': True})
    return todo_ok


RUTA_ESTADO_CRUCES = CARPETA_REPO / 'reportes' / 'estado_cruces_hollin.json'
HISTERESIS_HOLLIN = 15            # el hollin debe bajar de (umbral - 15) para que un nuevo cruce vuelva a avisar
VENTANA_CRUCES_HORAS = 3          # el hollin llega cada ~30 min por vehiculo: 3 h de lecturas alcanzan de sobra


MAX_IMAGENES_POR_CORRIDA = 6      # cada imagen abre un navegador sin pantalla (~5 s): tope para que la corrida no se alargue


def enviar_imagenes_expediente(api, nuevos, nombre_de, ciudad_marca, umbral, ahora, enviar_imagen):
    """Pedido del usuario (2026-11-28): con el aviso de cruce, la imagen del expediente de cada vehículo (la misma del
    add-in Seguimiento de Regeneraciones). Va DESPUÉS del texto y no cambia el estado: si una imagen falla, el aviso de
    texto ya salió y no se reintenta (no se duplica el aviso)."""
    import imagen_expediente as ie
    for v, val in sorted(nuevos, key=lambda x: -x[1])[:MAX_IMAGENES_POR_CORRIDA]:
        ciudad, marca = ciudad_marca[v]
        try:
            png = ie.png_expediente_desde_geotab(api, {'id': v, 'nombre': nombre_de[v], 'ciudad': ciudad, 'marca': marca},
                                                 ahora.to_pydatetime())
            if png and enviar_imagen(png, f'🟡 {nombre_de[v]} · {ciudad} · hollín {val:.0f} % (umbral de la marca {umbral[v]:g} %)'):
                print(f'Imagen del expediente enviada: {nombre_de[v]}')
        except Exception as e:  # noqa: BLE001 -- Geotab o Telegram caídos: se sigue con el siguiente; solo el tipo (la URL de Telegram lleva el token)
            print(f'(imagen del expediente de {nombre_de[v]}: falló, {type(e).__name__})')
    if len(nuevos) > MAX_IMAGENES_POR_CORRIDA:
        print(f'({len(nuevos) - MAX_IMAGENES_POR_CORRIDA} vehículos sin imagen en esta corrida: tope de {MAX_IMAGENES_POR_CORRIDA})')


def ultimo_testigo_regen(api, ahora, ids):
    """Último valor del testigo de regeneración (SPN 3700: 0 no, 1 regenerando, 2 la pide y no la hace) en la
    ventana de cruces, por vehículo. Sin lectura en la ventana = sin dato (None)."""
    r = api.get('StatusData', search={'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_REGEN_ACTIVA},
                                      'fromDate': fm(ahora - timedelta(hours=VENTANA_CRUCES_HORAS)), 'toDate': fm(ahora)},
                resultsLimit=50000) or []
    ultimo = {}
    for x in r:
        v, t = gc.obtener_id(x['device']), pd.Timestamp(x['dateTime'])
        if v in ids and (v not in ultimo or t > ultimo[v][1]):
            ultimo[v] = (x.get('data'), t)
    return {v: val for v, (val, _) in ultimo.items()}


def texto_cruce(nombre, ciudad, hollin, testigo):
    """Pedido del usuario (2026-11-28): una línea por móvil que diga si ya regenera solo o hay que pedir la manual."""
    base = f'• Móvil {nombre} ({ciudad}) en seguimiento: carga de hollín en {hollin:.0f} % aprox. '
    if testigo == 1:
        return base + 'En regeneración activa. Confirmar con el operador la ejecución de la regeneración; si no es positiva, que la ejecute manual.'
    if testigo == 2:
        return base + 'El motor pide regeneración pero no la está haciendo. Pedir al operador que ejecute la regeneración manual.'
    if testigo == 0:
        return base + 'Sin regeneración en curso. Coordinar con el operador la regeneración manual.'
    return base + 'Sin dato del testigo de regeneración. Confirmar con el operador si está regenerando; si no, que ejecute la manual.'


def revisar_cruces(api, ahora, umbral_base, enviar, enviar_imagen=None):
    """Avisa en cuanto un vehiculo CRUZA el umbral de hollin de SU marca (International 80 %, Foton 95 %,
    Kenworth 100 %), sin esperar al mensaje diario. Un solo aviso por cruce: el vehiculo queda
    "notificado" hasta que su hollin baje de (umbral - HISTERESIS_HOLLIN), por ejemplo tras regenerar,
    y ademas no vuelve a avisar antes de COOLDOWN_AVISO_HORAS aunque baje y vuelva a subir (los
    vehiculos que oscilan alrededor del umbral generaban la mayoria del ruido).
    Primera corrida (sin estado): los vehiculos que YA estan por encima se marcan como notificados
    sin mandar nada (los cubre el mensaje diario), para no mandar un diluvio al activarlo.
    Devuelve True si el estado cambio (para que el workflow guarde el cache solo entonces)."""
    try:
        estado = json.loads(RUTA_ESTADO_CRUCES.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        estado = {}
    notificados = dict(estado.get('notificados', {}))
    ultimo_aviso = dict(estado.get('ultimo_aviso', {}))     # nombre -> ISO del ultimo aviso (para el cooldown)
    dispositivos = {d['id']: d for d in api.get('Device') if not d.get('activeTo') or pd.Timestamp(d['activeTo']) > ahora}
    lecturas = api.get('StatusData', search={'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_HOLLIN},
                                             'fromDate': fm(ahora - timedelta(hours=VENTANA_CRUCES_HORAS)), 'toDate': fm(ahora)},
                       resultsLimit=50000) or []
    ultimo = {}
    for x in lecturas:
        v = gc.obtener_id(x['device'])
        try:
            val = float(x['data'])
        except (TypeError, ValueError):
            continue
        t = pd.Timestamp(x['dateTime'])
        if v in dispositivos and val < HOLLIN_MAX_VALIDO and (v not in ultimo or t > ultimo[v][1]):
            ultimo[v] = (val, t)

    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    raiz = next((g for g in gpi.values() if (g.get('name') or '').strip().startswith('*')), None)
    raiz_hijos = {gc.obtener_id(h) for h in (raiz or {}).get('children') or []}
    ciudad_marca = {v: ciudad_y_marca(dispositivos[v], gpi, padre, raiz_hijos) for v in ultimo}
    umbral = {v: umbral_marca(ciudad_marca[v][1], umbral_base) for v in ultimo}
    nombre_de = {v: dispositivos[v]['name'] for v in ultimo}
    cambio = False

    def guardar():
        RUTA_ESTADO_CRUCES.parent.mkdir(parents=True, exist_ok=True)
        RUTA_ESTADO_CRUCES.write_text(json.dumps({'sembrado': True, 'notificados': notificados, 'ultimo_aviso': ultimo_aviso},
                                                 ensure_ascii=False), encoding='utf-8')

    if not estado.get('sembrado'):
        notificados = {nombre_de[v]: ahora.isoformat() for v, (val, _) in ultimo.items() if val >= umbral[v]}
        ultimo_aviso = dict(notificados)
        guardar()
        print(f'Primera corrida: {len(notificados)} vehículos ya estaban sobre el umbral de su marca y quedan como avisados (los cubre el mensaje diario).')
        return True

    for nombre in list(notificados):                      # los que bajaron de verdad (regeneraron) vuelven a poder avisar
        v = next((i for i in ultimo if nombre_de[i] == nombre), None)
        if v is not None and ultimo[v][0] < umbral[v] - HISTERESIS_HOLLIN:
            ultimo_aviso.setdefault(nombre, notificados[nombre])       # conserva la hora del ultimo aviso para el cooldown
            del notificados[nombre]
            cambio = True

    def en_cooldown(nombre):
        t = ultimo_aviso.get(nombre)
        return t is not None and (ahora - pd.Timestamp(t)) < timedelta(hours=COOLDOWN_AVISO_HORAS)

    nuevos = [(v, val) for v, (val, _) in ultimo.items()
              if val >= umbral[v] and nombre_de[v] not in notificados and not en_cooldown(nombre_de[v])]
    if nuevos:
        regen = ultimo_testigo_regen(api, ahora, {v for v, _ in nuevos})
        lineas = ['🟡 DPF PRÓXIMO A REGENERAR — hollín sobre el umbral de su marca']
        for v, val in sorted(nuevos, key=lambda x: (ciudad_marca[x[0]][0], -x[1])):
            lineas.append(texto_cruce(nombre_de[v], ciudad_marca[v][0], val, regen.get(v)))
        lineas.append(f'Umbral: International {umbral_base:g} %, Foton 95 %, Kenworth 100 %. La lámpara se enciende hacia 125 % o más.')
        if enviar('\n'.join(lineas)):
            for v, _ in nuevos:
                notificados[nombre_de[v]] = ahora.isoformat()
                ultimo_aviso[nombre_de[v]] = ahora.isoformat()
            cambio = True
            print(f'Avisados {len(nuevos)} vehículos que cruzaron el umbral de su marca: ' + ', '.join(nombre_de[v] for v, _ in nuevos))
            if enviar_imagen:
                guardar()   # el texto ya salió: se guarda ANTES de las imágenes, así un fallo en ellas no repite el aviso
                enviar_imagenes_expediente(api, nuevos, nombre_de, ciudad_marca, umbral, ahora, enviar_imagen)
        else:
            print('*** No se pudo enviar el aviso de cruce; se reintenta en la siguiente corrida ***')
    else:
        print(f'Sin cruces nuevos ({len(ultimo)} vehículos con hollín reciente).')
    if cambio:
        guardar()
    return cambio


RUTA_ESTADO_REGEN_ACTIVA = CARPETA_REPO / 'reportes' / 'estado_regen_activa.json'
# Aviso del testigo de "regeneracion activa" (pedido del usuario, 2026-10-14: el 1151-NWX183 mostro el
# testigo y no llego nada a Telegram). Medido en 7 dias de flota: el testigo se activa ~29 veces al dia
# (205 eventos, 49 vehiculos), casi siempre sin lampara; con hollin previo >= 60 % son ~9 al dia, y en
# ~1/3 de ellos el hollin NO baja despues (regeneracion que no surte efecto, o testigo pegado).
# CAMBIO (2026-10-15, validado con 14 dias: 111 eventos con hollin previo >= 60 %): a los 75 min el aviso
# de "sin efecto" salia de mas, porque hay regeneraciones lentas (el 1151 bajo 77 -> 66 % en 2 h). El % de
# eventos que bajan >= 10 pp segun la espera: 60 min 56 %, 90 min 69 %, 120 min 76 %, 150 min 78 %, 180 min
# 78 %, 240 min 79 %: se estabiliza en 150 min (24 sin efecto reales, casi todos testigos pegados > 10 h con
# el hollin subiendo). Ademas la temperatura de entrada al DPF separa bien: las regeneraciones que bajan
# llegan a 532 C de mediana (75 % pasa de 500 C); las que no, a 431 C (solo 12 % pasa de 500 C).
# Por eso: aviso al activarse solo si el hollin ya estaba en REGEN_HOLLIN_MIN_AVISO, 6 h entre avisos del
# mismo vehiculo, y un segundo aviso, una sola vez, si a los REGEN_EVALUAR_MIN el hollin no bajo.
REGEN_HOLLIN_MIN_AVISO = 60
REGEN_COOLDOWN_HORAS = 6
REGEN_EVALUAR_MIN = 150
REGEN_TEMP_EFECTIVA_C = 500          # una regeneracion efectiva suele pasar de esta temperatura a la entrada del DPF
ID_TEMP_ENTRADA_DPF = 'a4EQ0_7ZN40eiRAgigUMXtw'
REGEN_CAIDA_MIN_PP = 10
VENTANA_REGEN_HORAS = 4


def revisar_regeneracion_activa(api, ahora, enviar):
    """Avisa cuando el testigo "regeneracion activa" se enciende en un vehiculo con hollin >= 60 %, y avisa
    una vez mas si 150 min despues el hollin no bajo >= 10 puntos. Primera corrida (sin estado) y testigos que
    ya venian pegados en 1 antes de la ventana: se registran sin avisar. Devuelve True si el estado cambio."""
    try:
        estado = json.loads(RUTA_ESTADO_REGEN_ACTIVA.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        estado = {}
    activos = dict(estado.get('activos', {}))
    ultimo_aviso = dict(estado.get('ultimo_aviso', {}))
    sembrado = bool(estado.get('sembrado'))
    ini_ventana = ahora - timedelta(hours=VENTANA_REGEN_HORAS)
    dispositivos = {d['id']: d for d in api.get('Device') if not d.get('activeTo') or pd.Timestamp(d['activeTo']) > ahora}
    regen = api.get('StatusData', search={'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_REGEN_ACTIVA},
                                          'fromDate': fm(ini_ventana), 'toDate': fm(ahora)}, resultsLimit=50000) or []
    hollin = api.get('StatusData', search={'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_HOLLIN},
                                           'fromDate': fm(ini_ventana), 'toDate': fm(ahora)}, resultsLimit=50000) or []
    temp = api.get('StatusData', search={'diagnosticSearch': {'id': ID_TEMP_ENTRADA_DPF},
                                         'fromDate': fm(ini_ventana), 'toDate': fm(ahora)}, resultsLimit=50000) or []
    t_por = {}
    for x in temp:
        try:
            t_por.setdefault(gc.obtener_id(x['device']), []).append((pd.Timestamp(x['dateTime']), float(x['data'])))
        except (TypeError, ValueError):
            continue
    r_por, h_por = {}, {}
    for x in regen:
        try:
            r_por.setdefault(gc.obtener_id(x['device']), []).append((pd.Timestamp(x['dateTime']), float(x['data'])))
        except (TypeError, ValueError):
            continue
    for x in hollin:
        try:
            val = float(x['data'])
        except (TypeError, ValueError):
            continue
        if val < HOLLIN_MAX_VALIDO:
            h_por.setdefault(gc.obtener_id(x['device']), []).append((pd.Timestamp(x['dateTime']), val))
    for lista in list(r_por.values()) + list(h_por.values()):
        lista.sort()

    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    raiz = next((g for g in gpi.values() if (g.get('name') or '').strip().startswith('*')), None)
    raiz_hijos = {gc.obtener_id(h) for h in (raiz or {}).get('children') or []}
    cambio = False

    def en_cooldown(nombre):
        t = ultimo_aviso.get(nombre)
        return t is not None and (ahora - pd.Timestamp(t)) < timedelta(hours=REGEN_COOLDOWN_HORAS)

    # 1) testigos que se acaban de encender
    nuevos = []
    for v, lect in r_por.items():
        if v not in dispositivos or lect[-1][1] < 1:
            continue
        nombre = dispositivos[v]['name']
        if nombre in activos:
            continue
        i = len(lect) - 1
        while i > 0 and lect[i - 1][1] >= 1:
            i -= 1
        inicio = lect[i][0]
        antes = [val for t, val in h_por.get(v, []) if t <= inicio]
        hollin_antes = antes[-1] if antes else (h_por[v][-1][1] if h_por.get(v) else None)
        # si la racha de 1 llega hasta el borde de la ventana, el testigo ya venia encendido: no es un evento nuevo
        ya_venia = (i == 0 and lect[0][0] - ini_ventana < timedelta(minutes=45)) or not sembrado
        if ya_venia or hollin_antes is None or hollin_antes < REGEN_HOLLIN_MIN_AVISO or en_cooldown(nombre):
            activos[nombre] = {'inicio': inicio.isoformat(), 'hollin_antes': hollin_antes, 'avisado': False, 'evaluado': True}
            cambio = True
        else:
            nuevos.append((v, nombre, inicio, hollin_antes))
    if nuevos:
        por_ciudad = {}
        for v, nombre, inicio, h in nuevos:
            por_ciudad.setdefault(ciudad_y_marca(dispositivos[v], gpi, padre, raiz_hijos)[0], []).append((nombre, round(h), inicio))
        lineas = ['🔥 REGENERACIÓN EN CURSO — se activó el testigo de regeneración']
        for ciudad in sorted(por_ciudad):
            lineas.append(f'• {ciudad}: ' + ', '.join(f"{n} (hollín {h} %, desde {inicio.astimezone(TZ).strftime('%H:%M')})"
                                                      for n, h, inicio in sorted(por_ciudad[ciudad], key=lambda x: -x[1])))
        lineas.append(f'Si a los {REGEN_EVALUAR_MIN} min el hollín no ha bajado, te aviso otra vez.')
        if enviar('\n'.join(lineas)):
            for v, nombre, inicio, h in nuevos:
                activos[nombre] = {'inicio': inicio.isoformat(), 'hollin_antes': h, 'avisado': True, 'evaluado': False}
                ultimo_aviso[nombre] = ahora.isoformat()
            cambio = True
            print('Regeneración en curso avisada: ' + ', '.join(n for _, n, _, _ in nuevos))
        else:
            print('*** No se pudo enviar el aviso de regeneración en curso; se reintenta en la siguiente corrida ***')

    # 2) seguimiento: a los REGEN_EVALUAR_MIN, ¿bajo el hollin?
    id_de = {d['name']: v for v, d in dispositivos.items()}
    sin_efecto = []
    for nombre, e in activos.items():
        if e.get('evaluado'):
            continue
        inicio = pd.Timestamp(e['inicio'])
        minutos = (ahora - inicio).total_seconds() / 60
        if minutos < REGEN_EVALUAR_MIN:
            continue
        v = id_de.get(nombre)
        despues = [val for t, val in h_por.get(v, []) if t >= inicio]
        if not despues and minutos < 180:
            continue                                     # el hollin llega cada ~30 min: se espera un poco mas
        if despues and e['hollin_antes'] - min(despues) < REGEN_CAIDA_MIN_PP:
            tmax = max((val for t, val in t_por.get(v, []) if t >= inicio), default=None)
            sin_efecto.append((v, nombre, e, min(despues), minutos, tmax))
        else:
            e['evaluado'] = True
            cambio = True
    if sin_efecto:
        por_ciudad = {}
        for v, nombre, e, mn, minutos, tmax in sin_efecto:
            temp_txt = '' if tmax is None else f', temp. máx. {round(tmax)} °C'
            por_ciudad.setdefault(ciudad_y_marca(dispositivos[v], gpi, padre, raiz_hijos)[0], []).append(
                f"{nombre} ({round(e['hollin_antes'])} % → {round(mn)} %, {round(minutos)} min{temp_txt})")
        lineas = ['⚠️ REGENERACIÓN SIN EFECTO — se activó el testigo de regeneración y el hollín no bajó']
        for ciudad in sorted(por_ciudad):
            lineas.append(f'• {ciudad}: ' + ', '.join(por_ciudad[ciudad]))
        if any(tm is not None and tm < REGEN_TEMP_EFECTIVA_C for *_, tm in sin_efecto):
            lineas.append(f'Una regeneración efectiva suele pasar de {REGEN_TEMP_EFECTIVA_C} °C a la entrada del DPF: donde no llegó, el escape no está calentando lo suficiente.')
        lineas.append('Puede que la regeneración no esté completando (motor parado, ciclo corto de operación o falla): conviene revisar el vehículo.')
        if enviar('\n'.join(lineas)):
            for _, nombre, e, *_ in sin_efecto:
                e['evaluado'] = True
            cambio = True
            print('Regeneración sin efecto avisada: ' + ', '.join(n for _, n, *_ in sin_efecto))
        else:
            print('*** No se pudo enviar el aviso de regeneración sin efecto; se reintenta en la siguiente corrida ***')

    # 3) limpieza: testigo ya apagado y evaluado, o entradas viejas
    for nombre in list(activos):
        v = id_de.get(nombre)
        apagado = bool(r_por.get(v)) and r_por[v][-1][1] < 1
        viejo = (ahora - pd.Timestamp(activos[nombre]['inicio'])) > timedelta(hours=48)
        if (apagado and activos[nombre].get('evaluado')) or viejo:
            del activos[nombre]
            cambio = True
    if not sembrado:
        print(f'Primera corrida: {len(activos)} vehículos con el testigo ya encendido quedan registrados sin avisar.')
    elif not nuevos and not sin_efecto:
        print(f'Sin novedades de regeneración activa ({len(activos)} en seguimiento).')
    if cambio or not sembrado:
        RUTA_ESTADO_REGEN_ACTIVA.parent.mkdir(parents=True, exist_ok=True)
        RUTA_ESTADO_REGEN_ACTIVA.write_text(json.dumps({'sembrado': True, 'activos': activos, 'ultimo_aviso': ultimo_aviso},
                                                       ensure_ascii=False), encoding='utf-8')
        cambio = True
    return cambio


def lista_cronicos(api, ahora, dias=30, min_cruces=8, umbral_base=HOLLIN_PROXIMO_DEFECTO):
    """Vehiculos cuyo hollin cruza el umbral de su marca con mucha frecuencia (>= min_cruces en `dias`):
    su filtro se llena una y otra vez. Candidatos a revision de taller (DPF, sensor o ciclo de operacion).
    Un cruce empieza cuando el hollin llega al umbral de la marca y termina cuando baja de (umbral - 15)."""
    dispositivos = {d['id']: d for d in api.get('Device')}
    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    raiz = next((g for g in gpi.values() if (g.get('name') or '').strip().startswith('*')), None)
    raiz_hijos = {gc.obtener_id(h) for h in (raiz or {}).get('children') or []}
    llamadas = [('Get', {'typeName': 'StatusData', 'search': {
        'diagnosticSearch': {'id': dd.ID_DIAGNOSTICO_HOLLIN},
        'fromDate': fm(ahora - timedelta(days=k + 1)), 'toDate': fm(ahora - timedelta(days=k))}, 'resultsLimit': 50000})
        for k in range(dias)]
    por_veh = {}
    for lote in gc._multi_call_con_reintentos(api, llamadas, f'hollin {dias} dias'):
        for x in lote or []:
            try:
                por_veh.setdefault(gc.obtener_id(x['device']), []).append((pd.Timestamp(x['dateTime']).to_pydatetime(), float(x['data'])))
            except (TypeError, ValueError):
                continue
    filas = []
    for v, lect in por_veh.items():
        if v not in dispositivos:
            continue
        ciudad, marca = ciudad_y_marca(dispositivos[v], gpi, padre, raiz_hijos)
        u = umbral_marca(marca, umbral_base)
        cruces, arriba = [], False
        for t, val in dd.limpiar_lecturas_hollin(sorted(lect)):
            if not arriba and val >= u:
                arriba, ini, mx = True, t, val
            elif arriba:
                mx = max(mx, val)
                if val < u - HISTERESIS_HOLLIN:
                    cruces.append(((t - ini).total_seconds() / 3600, mx))
                    arriba = False
        if len(cruces) >= min_cruces:
            horas = pd.Series([h for h, _ in cruces])
            picos = pd.Series([p for _, p in cruces])
            filas.append({'Vehículo': dispositivos[v]['name'], 'Ciudad': ciudad, 'Marca': marca, 'Umbral %': u, 'Cruces': len(cruces),
                          'Horas por encima (mediana)': round(float(horas.median()), 1), 'Pico mediano %': round(float(picos.median())),
                          'Pico máximo %': round(float(picos.max())), '% que llegó a 125 % o más': round(float((picos >= 125).mean() * 100))})
    return sorted(filas, key=lambda f: -f['Cruces'])


def texto_cronicos(filas, dias, min_cruces):
    L = [f'🔩 VEHÍCULOS CON HOLLÍN ALTO RECURRENTE — últimos {dias} días', f'(cruzan el umbral de hollín de su marca {min_cruces} veces o más)', '']
    for f in filas:
        L.append(f"• {f['Vehículo']} ({f['Ciudad']}) · {f['Cruces']} cruces · mediana {fmt_h(f['Horas por encima (mediana)'])} h por encima · pico mediano {f['Pico mediano %']} %")
    L += ['', 'Su filtro se llena una y otra vez: conviene revisarlos en taller (DPF, sensor de hollín o ciclo de operación).']
    return '\n'.join(L)


def main():
    ap = argparse.ArgumentParser(description='Vehículos que necesitan regenerar el DPF, por ciudad.')
    ap.add_argument('--hollin-proximo', type=float, default=HOLLIN_PROXIMO_DEFECTO, help='Hollín mínimo (%%) para la lista de próximos.')
    ap.add_argument('--dias', type=int, default=14, help='Días de historia para reconstruir el estado de la lámpara.')
    ap.add_argument('--telegram', action='store_true', help='Mandar un mensaje por ciudad al bot de Telegram.')
    ap.add_argument('--diario', action='store_true', help=f'Solo corre despues de las {HORA_ENVIO_DIARIO}:00 (Bogota) y una vez al dia; sin Excel.')
    ap.add_argument('--cronicos', action='store_true', help='Lista de vehículos con hollín alto recurrente (para el taller): Excel + texto.')
    ap.add_argument('--dias-cronicos', type=int, default=30, help='Ventana (días) de la lista de crónicos.')
    ap.add_argument('--min-cruces', type=int, default=8, help='Cruces mínimos del umbral para considerar a un vehículo crónico.')
    ap.add_argument('--regen-activa', action='store_true', help='Avisa (Telegram) cuando se enciende el testigo de regeneración activa con hollín >= 60 %%, y si a los 150 min no bajó; para correr cada 5 min.')
    ap.add_argument('--cruces', action='store_true', help='Solo avisa (Telegram) de los vehículos que ACABAN de cruzar el umbral de hollín; para correr cada 5 min.')
    args = ap.parse_args()

    if args.cronicos:
        ahora = pd.Timestamp(datetime.now(timezone.utc))
        filas_c = lista_cronicos(gc.conectar_geotab(), ahora, args.dias_cronicos, args.min_cruces, args.hollin_proximo)
        texto = texto_cronicos(filas_c, args.dias_cronicos, args.min_cruces)
        ruta_x, ruta_t = CARPETA_REPO / 'reportes' / 'vehiculos_hollin_cronico.xlsx', CARPETA_REPO / 'reportes' / 'vehiculos_hollin_cronico.txt'
        ruta_x.parent.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(filas_c).to_excel(ruta_x, index=False)
        ruta_t.write_text(texto, encoding='utf-8')
        for ruta in (ruta_x, ruta_t):
            try:
                shutil.copyfile(ruta, DESCARGAS / ruta.name)
            except OSError as e:
                print(f'(no se pudo copiar {ruta.name} a Descargas: {e})')
        print(pd.DataFrame(filas_c).to_string(index=False)); print(); print(texto)
        print(f'Guardado: {ruta_x}  y  {ruta_t}  (copias en {DESCARGAS})')
        return

    if args.regen_activa:
        ahora = pd.Timestamp(datetime.now(timezone.utc))
        cambio = revisar_regeneracion_activa(gc.conectar_geotab(), ahora, vg.enviar_telegram)
        avisar_github(cambio)
        return

    if args.cruces:
        ahora = pd.Timestamp(datetime.now(timezone.utc))
        api = gc.conectar_geotab()
        from telegram_alertas import enviar_foto_telegram
        cambio = revisar_cruces(api, ahora, args.hollin_proximo, vg.enviar_telegram, enviar_foto_telegram)
        avisar_github(cambio)
        return

    hoy = datetime.now(TZ).strftime('%Y-%m-%d')
    if args.diario:
        e = cargar_estado_envio()
        if datetime.now(TZ).hour < HORA_ENVIO_DIARIO or (e.get('fecha') == hoy and e.get('completo')):
            print('Regeneración por ciudad: hoy ya se envió o aún no es la hora.')
            avisar_github(False)
            return

    ahora = pd.Timestamp(datetime.now(timezone.utc))
    api = gc.conectar_geotab()
    devs = api.get('Device')
    regla, _ = gc.buscar_regla(api, vg.NOMBRE_REGLA_ALCANCE, reglas=api.get('Rule'))
    gpi, padre, _ = gc.obtener_arbol_grupos(api)
    vehiculos = gc.resolver_vehiculos_en_alcance(devs, regla, gpi, padre)

    filas, sin_hollin, total_por_ciudad = construir_filas(api, vehiculos, ahora, args.dias, args.hollin_proximo)
    total = sum(total_por_ciudad.values())
    df = pd.DataFrame(filas)
    todas_ciudades = sorted(total_por_ciudad)      # TODAS las ciudades, tambien las que no tienen nada que regenerar

    resumen = []
    for c in todas_ciudades:
        fc = [f for f in filas if f['Ciudad'] == c]
        resumen.append({'Ciudad': c, 'Vehículos evaluados': total_por_ciudad[c], 'Regenerar ya': sum(1 for f in fc if f['Prioridad'] == 'REGENERAR YA'),
                        'Próximos': sum(1 for f in fc if f['Prioridad'] == 'PRÓXIMO'),
                        'Vehículos sin dato de hollín': sum(1 for cc, _ in sin_hollin if cc == c)})
    if not args.diario:                      # en GitHub no hace falta Excel (ni openpyxl instalado)
        escribir_excel(resumen, df, todas_ciudades)

    # --- un mensaje por ciudad (sirve igual para WhatsApp y para Telegram)
    mensajes = {c: mensaje_ciudad(c, [f for f in filas if f['Ciudad'] == c], ahora, args.hollin_proximo, total_por_ciudad[c],
                                  sum(1 for cc, _ in sin_hollin if cc == c)) for c in todas_ciudades}
    RUTA_TXT.parent.mkdir(parents=True, exist_ok=True)
    SEPARADOR = '\n\n' + '─' * 28 + '\n\n'
    RUTA_TXT.write_text(SEPARADOR.join(mensajes.values()), encoding='utf-8')
    if not args.diario:
        for ruta in (RUTA_XLSX, RUTA_TXT):
            try:
                shutil.copyfile(ruta, DESCARGAS / ruta.name)
            except OSError as e:
                print(f'(no se pudo copiar {ruta.name} a Descargas: {e})')

    n_ya = sum(1 for f in filas if f['Prioridad'] == 'REGENERAR YA')
    n_prox = sum(1 for f in filas if f['Prioridad'] == 'PRÓXIMO')
    print(f'\nVehículos evaluados: {total} | sin dato de hollín: {len(sin_hollin)} | regenerar ya: {n_ya} | próximos: {n_prox}\n')
    print(pd.DataFrame(resumen).to_string(index=False))
    print('\n' + '=' * 60 + '\n')
    print(SEPARADOR.join(mensajes.values()))

    if args.telegram:
        hay_novedad = {c: any(f['Ciudad'] == c for f in filas) for c in todas_ciudades}
        completo = enviar_por_ciudad(mensajes, hay_novedad, hoy, vg.enviar_telegram)
        print('\nTelegram: enviado.' if completo else '\n*** Telegram: quedaron mensajes sin enviar ***')
    avisar_github(True)


if __name__ == '__main__':
    main()
