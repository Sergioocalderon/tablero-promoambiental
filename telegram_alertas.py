"""Revisa Geotab periodicamente y manda alertas a Telegram, sin depender de que
el tablero (app.py) este abierto. Pensado para correr como job programado
(ver .github/workflows/alertas-telegram.yml).

Usa un archivo local (ESTADO_PATH) para recordar que ya se notifico y no
repetir el mensaje en cada corrida. En GitHub Actions ese archivo se persiste
entre corridas con actions/cache (no requiere credenciales extra de Google
Sheets, a diferencia del snapshot que usa app.py, que ademas no esta
configurado actualmente).
"""
import os
import json
import re
import tempfile
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from xml.sax.saxutils import escape as escapar_xml
from zoneinfo import ZoneInfo

import mygeotab
import pandas as pd
import requests
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter, landscape
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer

ZONA_BOGOTA = ZoneInfo("America/Bogota")
ESTADO_PATH = "telegram_estado.json"
MAX_CLAVES_GUARDADAS = 5000  # evita que el estado de eventos (append-only) crezca sin limite

# Filtro temporal a una sola ciudad -- ya se esta rodando a nivel nacional, pero por
# ahora el seguimiento (Telegram) solo se quiere en Bogota mientras se mejora el
# proceso; poner en None reactiva todas las ciudades sin tocar nad  a mas del codigo.
CIUDAD_FILTRO = 'Bogotá'

# APAGADO (2026-10-05, pedido del usuario): la sobre-revolucion con PTO ya se sigue en
# los add-ins de MyGeotab (Analisis PTO y Operaciones), asi que Telegram deja de mandar
# la alerta individual de cada evento y el texto de sobre-revolucion del resumen por
# hora. Telegram queda para pruebas. El codigo sigue intacto: True lo reactiva.
ALERTAS_SOBRE_REVOLUCION = False

# APAGADO (2026-10-05, pedido del usuario): el reporte de excesos de velocidad (PDF por
# turno y comando /reporte_velocidad). Llevaba vacio desde el 2026-08-28: su regla
# 'R_LÍMITE DE VELOCIDAD DE 60 KM/H COMPACTADOR Y AMPLIROLL' (id a_12aRYgJmk2husJ3h_mFBQ)
# se borro ese dia al consolidar las reglas de velocidad en 'V_VELOCIDAD MAYOR A 50 KM/H'
# (id aY_X-HaqiSEmrNe8vpPlFFA, 50 km/h por 30 s, toda la flota), y la busqueda por nombre
# devolvia 0 eventos sin avisar. La velocidad ya se sigue en el add-in Operaciones. Para
# reactivarlo: True, y apuntar NOMBRE_REGLA_VELOCIDAD/UMBRAL_VELOCIDAD_KMH a esa regla.
REPORTE_VELOCIDAD = False

# APAGADO (2026-10-05, pedido del usuario): la alerta de temperatura de motor alta.
# Ademas no estaba avisando: NOMBRE_REGLA_TEMPERATURA_MOTOR apunta a un nombre que ya no
# existe; la regla hoy es 'V_TEMPERATURA MÁXIMA DE MOTOR (X12)' (id
# arfsZ_zRrGU2VeVLkyKKgLg). Para reactivarla: True y apuntar a esa regla por ID.
ALERTA_TEMPERATURA_MOTOR = False

# APAGADO (2026-10-05, pedido del usuario): el aviso de fallas activas nuevas (un PDF por
# corrida con las fallas que aparecen). Las fallas se siguen consultando porque
# /seguir (revisar_seguimiento) las usa, y se siguen anotando como "ya vistas" en el
# estado para que, si se reactiva, no llegue de golpe un PDF con todo lo acumulado.
# El PDF de fallas por hora y por turno NO depende de esto y sigue saliendo.
AVISO_FALLAS_ACTIVAS = False

# APAGADO (2026-10-05, pedido del usuario): el PDF de fallas del resumen por hora y del
# fin de turno. Con esto (y ALERTAS_SOBRE_REVOLUCION / REPORTE_VELOCIDAD en False) los
# resumenes por hora y por turno no tienen nada que mandar: main() no los llama, pero
# sigue adelantando su marca de tiempo en el estado para que, si se reactivan, arranquen
# desde ese momento (sin rafaga de reportes atrasados ni aviso de "estuvo detenido").
PDF_FALLAS_RESUMENES = False

VENTANA_REVISION_HORAS = 2  # margen hacia atras, por si el cron se atrasa o se salta una ejecucion

# --- Sobre-revolucion, umbral bajo (1300 RPM): el nombre de la regla en Geotab sigue
# diciendo "CON PTO" pero ya NO exige PTO en la condicion -- se confirmo con datos reales
# que el diagnostico de PTO es un pulso (mediana ~1.1s entre cambios), asi que exigirlo
# sostenido 30s casi nunca se cumplia. Ahora solo exige RPM > 1300 + velocidad < 1 km/h
# sostenido 30s (corregido el 2026-08-20); el PTO se puede confirmar aparte si hace falta.
# Los ExceptionEvent tampoco vienen pre-filtrados por duracion -- se filtra aca igual
# que con las otras reglas. ---
NOMBRE_REGLA_PTO = 'SOBRE REVOLUCIÓN CON PTO (L9-X12-OM 926-ISF 3.8)'
DURACION_MINIMA_PTO_SEG = 30
# La regla de Geotab sigue en 1300 RPM para TODAS las marcas (no se toco, a
# proposito -- ramificar por grupo dentro de una sola regla no es posible en
# Geotab). Mercedes (motor OM926) exige ademas este umbral propio, aplicado en
# codigo con _filtrar_por_umbral_mercedes, DESPUES de que la regla ya disparo
# el candidato a 1300 -- decision tomada con el usuario 2026-09-14.
UMBRAL_RPM_MERCEDES_PTO = 1500

# --- Fallas criticas: severidad tomada directo de las luces que reporta Geotab
# (mismo criterio que app.py: ALTA = roja o proteccion motor, MEDIA = ambar). ---
VENTANA_FALLAS_DIAS = 30  # rango amplio para no perder fallas activas de hace tiempo; se filtra por faultState
CONFIRMACION_HORAS = 24  # una falla 'Active' cuyo ultimo registro es mas viejo que esto NO se trata como activa (ver _obtener_fallas_activas)

REFERENCIA_MOTOR_POR_MARCA = {
    "volkswagen": "ISF 3.8", "volskwagen": "ISF 3.8", "mercedes": "OM926",
    "international": "L9", "foton": "X12", "kenworth": "ISM 11",
}
GRUPOS_RAIZ_NO_CIUDAD = {'tipologia'}


def conectar_geotab():
    # Reutiliza la sesion de la corrida anterior si el workflow la guardo (ver api_con_sesion_guardada en
    # herramientas/geotab_comun.py); si no hay, se autentica como siempre.
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "herramientas"))
    from geotab_comun import api_con_sesion_guardada
    api = api_con_sesion_guardada(
        os.environ["GEOTAB_USUARIO"], os.environ["GEOTAB_CONTRASENA"],
        os.environ["GEOTAB_DATABASE"], os.environ.get("GEOTAB_SERVER", "my.geotab.com"),
    )
    if api.credentials.session_id:
        return api
    # Un error transitorio de red/Geotab aqui tumbaba toda la corrida (exit 1 en GitHub Actions
    # y un correo de fallo); se reintenta igual que api_get_con_reintentos.
    for intento in range(1, 4):
        try:
            api.authenticate()
            break
        except (requests.exceptions.ChunkedEncodingError, requests.exceptions.ConnectionError,
                requests.exceptions.Timeout) as e:
            print(f"*** Error de red autenticando en Geotab (intento {intento}/3): {e} ***")
            if intento == 3:
                raise
            time.sleep(5)
    return api


def cargar_estado():
    """Nunca debe lanzar una excepcion: si el archivo de estado no existe, esta
    corrupto, o quedo en un formato viejo incompatible (ej. una lista en vez de un
    dict, de una version anterior del script), se sigue con estado vacio en vez de
    frenar el script -- si esto lanzara una excepcion, guardar_estado() nunca se
    ejecutaria y el mismo estado viejo se re-guardaria corrida tras corrida,
    haciendo que TODO se vuelva a notificar como "nuevo" cada 5 minutos."""
    default = {
        "revolucion_notificados": [], "fallas_activas": [], "ultima_hora_resumen": None,
        "ultimo_update_id_procesado": None, "suscriptores": [], "ultimo_turno_fin": None,
        "regeneracion_dpf_notificados": [], "temperatura_motor_notificados": [],
        "vehiculos_seguimiento": [], "seguimiento_fallas_notificadas": [],
        "seguimiento_revolucion_notificados": [], "seguimiento_dpf_notificados": [],
        "chip_nfc_notificados": [], "regen_seguidas_notificados": [], "inhibicion_dpf_notificados": [],
        "fallas_ultimo_aviso": {}, "hollin_parar_activos": [], "umbral_regen": {}, "errores_avisados": {},
        "informe_autorizados": [], "informe_pedidos": [],
    }
    # En Actions el estado solo vive en la caché: si no está, se perdieron suscriptores y /seguir (main() lo avisa).
    perdido = dict(default, _estado_perdido=True) if os.environ.get("GITHUB_ACTIONS") else default
    if not os.path.exists(ESTADO_PATH):
        return perdido
    try:
        with open(ESTADO_PATH, "r", encoding="utf-8") as f:
            datos = json.load(f)
        if not isinstance(datos, dict):
            print(f"*** Estado en '{ESTADO_PATH}' tiene formato viejo/invalido (no es un dict) -- se ignora. ***")
            return perdido
        estado = dict(default)
        for clave in (
            "revolucion_notificados", "fallas_activas", "suscriptores", "regeneracion_dpf_notificados",
            "temperatura_motor_notificados",
            "vehiculos_seguimiento", "seguimiento_fallas_notificadas",
            "seguimiento_revolucion_notificados", "seguimiento_dpf_notificados", "chip_nfc_notificados", "regen_seguidas_notificados",
            "hollin_parar_activos", "inhibicion_dpf_notificados", "informe_autorizados", "informe_pedidos",
        ):
            valor = datos.get(clave)
            if isinstance(valor, list):
                estado[clave] = valor
        for clave in ("ultima_hora_resumen", "ultimo_turno_fin"):
            valor = datos.get(clave)
            if isinstance(valor, str):
                estado[clave] = valor
        if isinstance(datos.get("fallas_ultimo_aviso"), dict):
            estado["fallas_ultimo_aviso"] = datos["fallas_ultimo_aviso"]
        if isinstance(datos.get("umbral_regen"), dict):
            estado["umbral_regen"] = datos["umbral_regen"]
        if isinstance(datos.get("errores_avisados"), dict):
            estado["errores_avisados"] = datos["errores_avisados"]
        valor_update_id = datos.get("ultimo_update_id_procesado")
        if isinstance(valor_update_id, int):
            estado["ultimo_update_id_procesado"] = valor_update_id
        return estado
    except Exception as e:
        print(f"*** No se pudo leer '{ESTADO_PATH}' ({e}) -- se sigue con estado vacio. ***")
        return perdido


def guardar_estado(estado):
    estado_a_guardar = {
        "revolucion_notificados": estado["revolucion_notificados"][-MAX_CLAVES_GUARDADAS:],
        "fallas_activas": estado["fallas_activas"][-MAX_CLAVES_GUARDADAS:],
        "ultima_hora_resumen": estado.get("ultima_hora_resumen"),
        "ultimo_update_id_procesado": estado.get("ultimo_update_id_procesado"),
        "suscriptores": estado.get("suscriptores", []),
        "ultimo_turno_fin": estado.get("ultimo_turno_fin"),
        "regeneracion_dpf_notificados": estado.get("regeneracion_dpf_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "temperatura_motor_notificados": estado.get("temperatura_motor_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "vehiculos_seguimiento": estado.get("vehiculos_seguimiento", []),
        "seguimiento_fallas_notificadas": estado.get("seguimiento_fallas_notificadas", [])[-MAX_CLAVES_GUARDADAS:],
        "seguimiento_revolucion_notificados": estado.get("seguimiento_revolucion_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "seguimiento_dpf_notificados": estado.get("seguimiento_dpf_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "chip_nfc_notificados": estado.get("chip_nfc_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "regen_seguidas_notificados": estado.get("regen_seguidas_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "inhibicion_dpf_notificados": estado.get("inhibicion_dpf_notificados", [])[-MAX_CLAVES_GUARDADAS:],
        "fallas_ultimo_aviso": estado.get("fallas_ultimo_aviso", {}),
        "hollin_parar_activos": estado.get("hollin_parar_activos", []),
        "umbral_regen": estado.get("umbral_regen", {}),
        "errores_avisados": estado.get("errores_avisados", {}),
        "informe_autorizados": estado.get("informe_autorizados", []),
        "informe_pedidos": estado.get("informe_pedidos", []),
    }
    with open(ESTADO_PATH, "w", encoding="utf-8") as f:
        json.dump(estado_a_guardar, f)


# Se llena en main() (desde estado['suscriptores']) antes de mandar cualquier alerta,
# asi enviar_telegram() no necesita que le pasen el estado explicitamente en cada
# llamada -- son varias a lo largo del script.
_CHAT_IDS_SUSCRITOS = []


def enviar_a_chat(token, chat_id, texto):
    """Respuesta a UN chat (comandos del bot). Nunca lanza: devuelve True si Telegram la aceptó."""
    try:
        return requests.post(f"https://api.telegram.org/bot{token}/sendMessage",
                             json={"chat_id": chat_id, "text": texto}, timeout=15).ok
    except requests.RequestException as e:
        print(f"*** Error de red respondiendo a chat_id={chat_id}: {e} ***")
        return False


def _chats_fijos():
    return [c.strip() for c in os.environ["TELEGRAM_CHAT_ID"].split(",") if c.strip()]


def _lista_guardada(clave):
    """Lista de chats del estado persistido, para los procesos que corren aparte de main() (no depende del cwd)."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), ESTADO_PATH), encoding="utf-8") as f:
            return [str(c) for c in json.load(f).get(clave, [])]
    except (OSError, ValueError):
        return []


def chats_informe():
    """Quienes reciben el informe DPF con nombres de conductores: los fijos y los que ellos autorizaron. Nunca los de /start."""
    return list(dict.fromkeys(_chats_fijos() + _lista_guardada("informe_autorizados")))


def _chat_ids_destino():
    """Lista final de chat_id a los que se manda cada alerta: los fijos en
    TELEGRAM_CHAT_ID (separados por coma, ej. '111111,222222') mas los que se
    auto-suscribieron escribiendole /start al bot (ver
    _CHAT_IDS_SUSCRITOS/responder_mensajes_nuevos), sin duplicados."""
    suscritos = _CHAT_IDS_SUSCRITOS
    if not suscritos:
        # CAMBIO (2026-10-10): _CHAT_IDS_SUSCRITOS solo se llena dentro de main() de este
        # script. Los otros procesos que importan enviar_telegram (la vigilancia DPF y la
        # de senales del motor, que corren como pasos aparte del workflow) mandaban SOLO a
        # los chats fijos: quien se suscribia con /start no recibia sus avisos. Se lee la
        # lista del estado persistido (junto a este archivo, sin depender del cwd).
        suscritos = _lista_guardada("suscriptores")
    return list(dict.fromkeys(_chats_fijos() + suscritos))


def enviar_telegram(texto, solo_fijos=False):
    """Manda el mismo mensaje a todos los chat_id de _chat_ids_destino(), sin
    necesitar que compartan un grupo. Devuelve True si se le pudo mandar a al menos
    uno -- si se exigiera que le llegue a TODOS, un solo destinatario con problemas
    (bloqueo el bot, chat_id invalido) haria que el evento se reintente sin parar.
    solo_fijos: solo a TELEGRAM_CHAT_ID (avisos internos del bot, no para los suscritos)."""
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    ok_alguno = False
    for chat_id in (_chats_fijos() if solo_fijos else _chat_ids_destino()):
        try:
            resp = requests.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": chat_id, "text": texto},
                timeout=15,
            )
        except requests.RequestException as e:   # un chat caído no debe impedir avisar a los demás
            print(f"*** Error de red enviando a Telegram (chat_id={chat_id}): {e} ***")
            continue
        if resp.ok:
            ok_alguno = True
        else:
            print(f"*** Error enviando a Telegram (chat_id={chat_id}): {resp.status_code} {resp.text} ***")
    return ok_alguno


def enviar_foto_telegram(png_bytes, caption=''):
    """Como enviar_telegram, pero con una imagen PNG (sendPhoto). True si le llegó a al menos un chat."""
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    ok_alguno = False
    for chat_id in _chat_ids_destino():
        try:
            resp = requests.post(
                f"https://api.telegram.org/bot{token}/sendPhoto",
                data={"chat_id": chat_id, "caption": caption[:1024]},
                files={"photo": ("expediente.png", png_bytes, "image/png")},
                timeout=60,
            )
        except requests.RequestException as e:
            print(f"*** Error de red enviando foto a Telegram (chat_id={chat_id}): {e} ***")
            continue
        if resp.ok:
            ok_alguno = True
        else:
            print(f"*** Error enviando foto a Telegram (chat_id={chat_id}): {resp.status_code} {resp.text} ***")
    return ok_alguno


TEXTO_BIENVENIDA = (
    "👋 ¡Hola! Este es el bot de alertas de Promoambiental.\n\n"
    "Vas a recibir automáticamente:\n"
    "🏎️ Alertas de sobre-revolución del motor\n"
    "🚨 Fallas críticas (ALTA) apenas se activen\n"
    "📊 Un resumen consolidado cada hora\n\n"
    "No necesitas hacer nada más -- ya quedaste suscrito. Para dejar de recibir "
    "mensajes, avisa a quien administra el bot para que te quite del listado.\n\n"
    "🎯 Además podés poner vehículos puntuales en SEGUIMIENTO urgente:\n"
    "/seguir <placa> -- cualquier anomalía de ese vehículo (falla nueva, "
    "sobre-revolución, DPF pendiente) te llega destacada, con PDF en el caso "
    "de fallas.\n"
    "/dejarseguir <placa> -- lo saca del seguimiento.\n"
    "/seguimiento -- lista los vehículos en seguimiento ahora mismo.\n\n"
    "📄 /informe -- pide recibir el informe de regeneraciones. Lo aprueba quien administra el bot."
)


def _telegram(metodo, **datos):
    """Una llamada a la API del bot. Nunca lanza ni imprime datos (el registro es publico): devuelve la respuesta, o {} si fallo."""
    try:
        r = requests.post(f"https://api.telegram.org/bot{os.environ['TELEGRAM_BOT_TOKEN']}/{metodo}", json=datos, timeout=15)
        if r.ok:
            return r.json()
        print(f"*** Telegram {metodo}: {r.status_code} ***")
    except (requests.RequestException, ValueError) as e:
        print(f"*** Telegram {metodo}: {type(e).__name__} ***")
    return {}


def _botones_informe(cid, *cuales):
    todos = {"si": "✅ Autorizar", "no": "❌ No autorizar", "quitar": "🚫 Quitar acceso"}
    return {"inline_keyboard": [[{"text": todos[k], "callback_data": f"informe:{'no' if k == 'quitar' else k}:{cid}"} for k in cuales]]}


def _quien(chat):
    nombre = " ".join(x for x in (chat.get("first_name"), chat.get("last_name")) if x) or "Sin nombre"
    return f"Nombre en Telegram: {nombre}" + (f"\nUsuario: @{chat['username']}" if chat.get("username") else "")


def _pedir_informe(estado, chat):
    """La solicitud les llega a los chats fijos con botones. Solo en chat privado: autorizar un grupo seria autorizar a todos."""
    cid, pedidos = str(chat["id"]), estado.setdefault("informe_pedidos", [])
    if chat.get("type") != "private":
        texto = "Escríbame /informe en un chat privado."
    elif cid in _chats_fijos() or cid in estado.get("informe_autorizados", []):
        texto = "Ya está autorizado para recibir el informe de regeneraciones."
    elif cid in pedidos:
        texto = "Su solicitud ya está pendiente de aprobación."
    elif any([_telegram("sendMessage", chat_id=fijo, reply_markup=_botones_informe(cid, "si", "no"),
                        text="📄 Solicitud para recibir el informe de regeneraciones (lleva nombres de conductores)\n\n" + _quien(chat))
              for fijo in _chats_fijos()]):
        pedidos.append(cid)
        texto = "Solicitud enviada. Le aviso cuando la respondan."
    else:
        texto = "No se pudo enviar la solicitud. Intente de nuevo en unos minutos."
    _telegram("sendMessage", chat_id=cid, text=texto)


def _responder_boton(estado, boton):
    """Autorizar o quitar a alguien del informe. Solo valen los botones pulsados en un chat fijo."""
    mensaje = boton.get("message") or {}
    chat_id = str((mensaje.get("chat") or {}).get("id"))
    m = re.fullmatch(r"informe:(si|no):(\d+)", boton.get("data") or "")
    if not m or chat_id not in _chats_fijos():
        return
    si, cid = m[1] == "si", m[2]
    autorizados, pedidos = (estado.setdefault(k, []) for k in ("informe_autorizados", "informe_pedidos"))
    cambia = cid in pedidos or si != (cid in autorizados)
    estado["informe_pedidos"] = [c for c in pedidos if c != cid]
    estado["informe_autorizados"] = [c for c in autorizados if c != cid] + [cid] * si
    if cambia:
        _telegram("sendMessage", chat_id=cid, text="✅ Quedó autorizado. Recibirá el informe de regeneraciones a las 04:30 y a las 16:00."
                  if si else "El informe de regeneraciones no está autorizado para usted.")
    _telegram("editMessageText", chat_id=chat_id, message_id=mensaje.get("message_id"),
              text=(mensaje.get("text") or "").split("\n\nEstado: ")[0] + "\n\nEstado: " + ("✅ Autorizado" if si else "❌ Sin acceso"),
              reply_markup=_botones_informe(cid, "quitar" if si else "si"))


def _listar_autorizados(estado, chat_id):
    autorizados = estado.get("informe_autorizados", [])
    _telegram("sendMessage", chat_id=chat_id, text=f"Autorizados para el informe de regeneraciones, además de los chats fijos: {len(autorizados)}")
    for cid in autorizados:
        _telegram("sendMessage", chat_id=chat_id, reply_markup=_botones_informe(cid, "quitar"),
                  text=_quien(_telegram("getChat", chat_id=cid).get("result") or {}))


def _buscar_vehiculo_por_texto(devices, texto_busqueda):
    """Busca un vehiculo por nombre/placa (coincidencia exacta primero, si no
    por substring, sin importar mayusculas/acentos de Ñ). Devuelve (vehiculo o
    None, lista_de_nombres_parecidos) -- si hay mas de un parecido y ninguna
    coincidencia exacta, se devuelve None junto con la lista para que quien
    llama le pida al usuario que sea mas especifico."""
    objetivo = texto_busqueda.strip().upper()
    if not objetivo:
        return None, []
    exactos = [d for d in devices.values() if d.get('name', '').strip().upper() == objetivo]
    if len(exactos) == 1:
        return exactos[0], []
    parecidos = [d for d in devices.values() if objetivo in d.get('name', '').strip().upper()]
    if len(parecidos) == 1:
        return parecidos[0], []
    return None, sorted(d.get('name', '') for d in parecidos)[:15]


def responder_mensajes_nuevos(api, estado):
    """Revisa (via getUpdates) mensajes nuevos que le hayan escrito al bot y
    responde segun el comando:
    - /start: agrega el chat_id a la lista de suscriptores (estado['suscriptores'])
      y manda un mensaje de bienvenida -- asi queda recibiendo alertas de una vez,
      sin que un admin tenga que actualizar el secret TELEGRAM_CHAT_ID a mano.
    - /reporte: genera al vuelo un PDF con todas las fallas activas (cualquier
      criticidad) y se lo manda a quien lo pidio.
    - /reporte_velocidad: genera al vuelo un PDF con los excesos de velocidad
      (regla NOMBRE_REGLA_VELOCIDAD) del turno en curso hasta este momento.
    - /informe: pide recibir el informe DPF con conductores; la solicitud les llega a los
      chats fijos con botones y ellos deciden (_pedir_informe/_responder_boton).
    - /autorizados (solo chats fijos): quienes lo reciben, con boton para quitarlos.
    Usa el offset guardado en el estado para no re-procesar ni re-responder los
    mismos mensajes en cada corrida del cron (cada 5 min); nunca lanza una
    excepcion que frene el resto del script."""
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    params = {"timeout": 0, "allowed_updates": '["message", "callback_query"]'}
    offset = estado.get("ultimo_update_id_procesado")
    if offset is not None:
        params["offset"] = offset + 1
    try:
        resp = requests.get(f"https://api.telegram.org/bot{token}/getUpdates", params=params, timeout=15)
        resp.raise_for_status()
        actualizaciones = resp.json().get("result", [])
    except Exception as e:
        print(f"*** No se pudieron revisar mensajes entrantes de Telegram: {e} ***")
        return

    estado.setdefault("suscriptores", [])
    for act in actualizaciones:
        estado["ultimo_update_id_procesado"] = act["update_id"]
        if act.get("callback_query"):
            _responder_boton(estado, act["callback_query"])
            continue
        mensaje = act.get("message") or {}
        texto = (mensaje.get("text") or "").strip()
        chat_id = mensaje.get("chat", {}).get("id")
        if chat_id is None:
            continue

        if texto.startswith("/start"):
            chat_id_str = str(chat_id)
            if chat_id_str not in estado["suscriptores"]:
                estado["suscriptores"].append(chat_id_str)
                print(f"Nuevo suscriptor agregado: chat_id={chat_id_str}")
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": TEXTO_BIENVENIDA},
                    timeout=15,
                )
                print(f"Bienvenida enviada a chat_id={chat_id}")
            except Exception as e:
                print(f"*** No se pudo enviar bienvenida a chat_id={chat_id}: {e} ***")

        elif texto.startswith("/informe"):
            _pedir_informe(estado, mensaje["chat"])

        elif texto.startswith("/autorizados") and str(chat_id) in _chats_fijos():
            _listar_autorizados(estado, chat_id)

        elif texto.startswith("/reporte_velocidad") and not REPORTE_VELOCIDAD:
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": "El reporte de velocidad está desactivado en Telegram. Consulta los excesos de velocidad en el add-in Operaciones de MyGeotab."},
                    timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo responder /reporte_velocidad a chat_id={chat_id}: {e} ***")

        elif texto.startswith("/reporte_velocidad"):
            ruta_pdf = None
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": "⏳ Estamos gestionando tu solicitud, dame un momento..."},
                    timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo enviar el aviso de 'procesando' a chat_id={chat_id}: {e} ***")
            try:
                ahora_local = datetime.now(ZONA_BOGOTA)
                _, inicio_turno_actual, _ = _limites_turno(ahora_local)
                ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
                generar_pdf_reporte_velocidad(api, ruta_pdf, inicio_turno_actual, ahora_local)
                nombre_archivo = f"reporte_velocidad_{ahora_local.strftime('%Y%m%d_%H%M')}.pdf"
                if not _enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, "🚨 Excesos de velocidad (turno en curso)"):
                    raise RuntimeError("Telegram no aceptó el PDF")
                print(f"Reporte de velocidad PDF enviado a chat_id={chat_id}")
            except Exception as e:
                print(f"*** No se pudo generar/enviar el reporte de velocidad PDF a chat_id={chat_id}: {e} ***")
                enviar_a_chat(token, chat_id, "❌ No se pudo generar o enviar el reporte. Intenta de nuevo en unos minutos.")
            finally:
                if ruta_pdf and os.path.exists(ruta_pdf):
                    os.remove(ruta_pdf)

        elif texto.startswith("/reporte"):
            ruta_pdf = None
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": "⏳ Estamos gestionando tu solicitud, dame un momento..."},
                    timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo enviar el aviso de 'procesando' a chat_id={chat_id}: {e} ***")
            try:
                ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
                generar_pdf_reporte_fallas(api, ruta_pdf)
                nombre_archivo = f"reporte_fallas_{datetime.now(ZONA_BOGOTA).strftime('%Y%m%d_%H%M')}.pdf"
                if not _enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, "📄 Reporte de fallas activas"):
                    raise RuntimeError("Telegram no aceptó el PDF")
                print(f"Reporte PDF enviado a chat_id={chat_id}")
            except Exception as e:
                print(f"*** No se pudo generar/enviar el reporte PDF a chat_id={chat_id}: {e} ***")
                enviar_a_chat(token, chat_id, "❌ No se pudo generar o enviar el reporte. Intenta de nuevo en unos minutos.")
            finally:
                if ruta_pdf and os.path.exists(ruta_pdf):
                    os.remove(ruta_pdf)

        elif texto.startswith("/seguimiento"):
            seguidos = estado.get("vehiculos_seguimiento", [])
            if not seguidos:
                texto_resp = "No hay ningún vehículo en seguimiento ahora mismo. Usa /seguir <placa> para agregar uno."
            else:
                lista = "\n".join(f"🎯 {v['nombre']}" for v in seguidos)
                texto_resp = f"Vehículos en seguimiento urgente ({len(seguidos)}):\n{lista}"
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": texto_resp}, timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo responder /seguimiento a chat_id={chat_id}: {e} ***")

        elif texto.startswith("/dejarseguir"):
            busqueda = texto[len("/dejarseguir"):].strip()
            seguidos = estado.setdefault("vehiculos_seguimiento", [])
            if not busqueda:
                texto_resp = "Escribe la placa a quitar del seguimiento, ej: /dejarseguir 1152-NWX541"
            else:
                objetivo = busqueda.upper()
                coincidencias = [v for v in seguidos if objetivo in v['nombre'].upper()]
                if len(coincidencias) == 1:
                    seguidos.remove(coincidencias[0])
                    # Se purga tambien la memoria de "ya notificado" de ese vehiculo -- si
                    # no, un /seguir posterior sobre el mismo vehiculo no avisaria nada de
                    # lo que ya estaba activo antes (las claves no cambian entre corridas,
                    # ver revisar_seguimiento), quedando en el mismo silencio de antes.
                    prefijo = f"{coincidencias[0]['device_id']}|"
                    for clave_estado in (
                        "seguimiento_fallas_notificadas", "seguimiento_revolucion_notificados",
                        "seguimiento_dpf_notificados",
                    ):
                        estado[clave_estado] = [
                            c for c in estado.get(clave_estado, []) if not c.startswith(prefijo)
                        ]
                    texto_resp = f"✅ '{coincidencias[0]['nombre']}' ya no está en seguimiento."
                elif len(coincidencias) > 1:
                    lista = ", ".join(v['nombre'] for v in coincidencias)
                    texto_resp = f"Hay más de un vehículo en seguimiento que coincide, sé más específico: {lista}"
                else:
                    texto_resp = f"'{busqueda}' no está en la lista de seguimiento. Usa /seguimiento para verla."
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": texto_resp}, timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo responder /dejarseguir a chat_id={chat_id}: {e} ***")

        elif texto.startswith("/seguir"):
            busqueda = texto[len("/seguir"):].strip()
            if not busqueda:
                texto_resp = "Escribe la placa a seguir, ej: /seguir 1152-NWX541"
            else:
                try:
                    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
                    vehiculo, parecidos = _buscar_vehiculo_por_texto(devices, busqueda)
                except Exception as e:
                    print(f"*** No se pudo buscar el vehiculo para /seguir (chat_id={chat_id}): {e} ***")
                    vehiculo, parecidos = None, None

                if parecidos is None:
                    texto_resp = "No se pudo consultar Geotab en este momento, intenta de nuevo en un rato."
                elif vehiculo:
                    seguidos = estado.setdefault("vehiculos_seguimiento", [])
                    ya_estaba = any(v['device_id'] == vehiculo['id'] for v in seguidos)
                    if ya_estaba:
                        texto_resp = f"'{vehiculo.get('name')}' ya estaba en seguimiento."
                    else:
                        seguidos.append({"device_id": vehiculo['id'], "nombre": vehiculo.get('name', vehiculo['id'])})
                        ciudad = None
                        if CIUDAD_FILTRO:
                            try:
                                ciudad, _ = resolver_ciudad_tipologia(vehiculo.get('groups'), obtener_mapa_grupos(api))
                            except Exception as e:
                                print(f"*** /seguir: no se pudo resolver la ciudad de {vehiculo.get('name')}: {e} ***")
                        fuera = ciudad is not None and ciudad != CIUDAD_FILTRO
                        texto_resp = (
                            f"🎯 Ahora estás siguiendo a '{vehiculo.get('name')}' con urgencia.\n"
                            "Cualquier falla nueva (con PDF), sobre-revolución o DPF pendiente de este "
                            "vehículo se avisa destacada a todos los suscriptores.\n"
                            f"Para quitarlo: /dejarseguir {vehiculo.get('name', '')}"
                            + (f"\n⚠️ Ojo: este vehículo es de {ciudad} y hoy el bot solo vigila {CIUDAD_FILTRO}: "
                               "sus fallas y su DPF NO se van a avisar." if fuera else "")
                        )
                elif parecidos:
                    lista = ", ".join(parecidos)
                    texto_resp = f"No hay una coincidencia única para '{busqueda}'. ¿Quisiste decir alguno de estos?: {lista}"
                else:
                    texto_resp = f"No se encontró ningún vehículo que coincida con '{busqueda}'."
            try:
                requests.post(
                    f"https://api.telegram.org/bot{token}/sendMessage",
                    json={"chat_id": chat_id, "text": texto_resp}, timeout=15,
                )
            except Exception as e:
                print(f"*** No se pudo responder /seguir a chat_id={chat_id}: {e} ***")


def clasificar_criticidad_geotab(falla):
    """Mismo criterio que app.py: ALTA = luz roja o de proteccion del motor,
    MEDIA = luz ambar, BAJA = solo testigo general o ninguna luz activa."""
    if falla.get('redStopLamp') or falla.get('protectWarningLamp'):
        return 'ALTA'
    if falla.get('amberWarningLamp'):
        return 'MEDIA'
    return 'BAJA'


# Muchas fallas de motor llegan solo con la luz de check engine (MIL), que no cuenta arriba: salían BAJA aunque el
# Diccionario_Fallas.csv las tenga como MEDIA/ALTA (caso 1157-NWX533, SPN 157/FMI 18, 2026-11-19). La criticidad final
# es la mayor entre luces y diccionario: el diccionario solo puede subirla, nunca bajarla.
RUTA_DICCIONARIO = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'Diccionario_Fallas.csv')
_criticidad_por_codigo = None


def criticidad_diccionario(spn, fmi, marca='', referencia_motor=''):
    """Criticidad del diccionario para un SPN/FMI J1939: la fila de la marca (Motor_Aplica = nombre del grupo de marca)
    o del motor (ej. 'X12') del vehículo si existe; si no, la 'Generico'. None si no está. Mismo orden que
    herramientas/traducir_falla.py."""
    global _criticidad_por_codigo
    if _criticidad_por_codigo is None:
        _criticidad_por_codigo = {}
        try:
            for f in pd.read_csv(RUTA_DICCIONARIO, dtype=str, encoding='utf-8-sig').fillna('').to_dict('records'):
                if f['Tipo_Codigo'].strip() != 'SPN':
                    continue   # SID/PID son J1587: su número no es un SPN de Geotab
                _criticidad_por_codigo.setdefault((f['SPN'].strip(), f['FMI'].strip()), []).append(
                    (f['Motor_Aplica'].strip().upper(), f['Criticidad'].strip().upper()))
        except Exception as e:
            print(f"*** No se pudo leer {RUTA_DICCIONARIO} (criticidad solo por luces): {e} ***")
    if spn is None or fmi is None:
        return None
    filas = [(a, c) for a, c in _criticidad_por_codigo.get((str(spn), str(fmi)), []) if c in ('ALTA', 'MEDIA', 'BAJA')]
    propias = {str(marca or '').strip().upper(), str(referencia_motor or '').strip().upper()} - {''}
    for aplica, crit in filas:
        if aplica in propias:
            return crit
    for aplica, crit in filas:
        if aplica == 'GENERICO':
            return crit
    return None


def criticidad_final(por_luces, por_diccionario):
    orden = {'ALTA': 3, 'MEDIA': 2, 'BAJA': 1}
    return por_diccionario if orden.get(por_diccionario, 0) > orden.get(por_luces, 0) else por_luces


# ---------------------------------------------------------------------------
# Sobre-revolucion (umbral general y umbral bajo 1300 RPM)
# ---------------------------------------------------------------------------

ID_DIAGNOSTICO_PTO = 'DiagnosticPowerTakeoffEngagedId'
VENTANA_PTO_MINUTOS = 3  # ni muy ancha (el PTO pulsa ~cada 1s todo el dia, asi que 10 min
# encuentra "algun" pulso por pura coincidencia) ni muy angosta (con 1 min se perdio un
# caso real de prueba: el ultimo pulso de PTO quedo ~2 min antes de que arrancara el
# evento de RPM sostenido -- el motor tarda en subir y sostenerse tras activar el PTO).
# Se probo ampliarla especificamente para Foton (donde el cruce solo confirmaba 17.6% de
# los eventos) pero un analisis por sesiones reales de PTO mostro que el PTO ahi pulsa en
# rafagas muy frecuentes y cortas (50-70 sesiones/dia, mediana de duracion 0 min) -- con
# una ventana ancha, la mayoria de las "confirmaciones" terminaban agarrando el pulso de
# OTRA parada de compactacion, no la que genero el evento (159 de 231 no caian dentro de
# ninguna sesion real). Se decidio mantener la ventana angosta para todas las marcas por
# ahora, aceptando que en Foton se pierden mas casos reales, hasta que se reemplace este
# cruce por una regla nueva basada en velocidad (el PTO debe desactivarse para moverse).


def _filtrar_por_pto_cercano(api, eventos_candidatos, ventana_minutos=VENTANA_PTO_MINUTOS):
    """De una lista de eventos (dicts con id_veh, activeFrom, activeTo -- datetimes),
    devuelve solo los que tienen al menos un pulso de PTO=1 en +/- ventana_minutos.
    El PTO es un pulso (mediana ~1.1s entre cambios, confirmado con datos reales), asi
    que no se puede exigir dentro de la condicion de la Regla -- se confirma aca aparte.
    Si falla la consulta, no se notifica nada (mejor omitir que generar ruido)."""
    if not eventos_candidatos:
        return []

    vehiculos = list({e['id_veh'] for e in eventos_candidatos})
    desde_global = min(e['activeFrom'] for e in eventos_candidatos) - timedelta(minutes=ventana_minutos)
    hasta_global = max(e['activeTo'] for e in eventos_candidatos) + timedelta(minutes=ventana_minutos)

    llamadas = [
        ('Get', {
            'typeName': 'StatusData',
            'search': {
                'diagnosticSearch': {'id': ID_DIAGNOSTICO_PTO},
                'deviceSearch': {'id': id_veh},
                'fromDate': desde_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                'toDate': hasta_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
            }
        })
        for id_veh in vehiculos
    ]
    try:
        resultados = api.multi_call(llamadas)
    except Exception as e:
        print(f"*** No se pudo consultar PTO para confirmar eventos de 1300 RPM: {e} ***")
        return []

    pulsos_por_vehiculo = {}
    for id_veh, lecturas in zip(vehiculos, resultados):
        pulsos = []
        for l in (lecturas or []):
            try:
                if float(l.get('data') or 0) > 0:
                    pulsos.append(pd.to_datetime(l['dateTime']))
            except (TypeError, ValueError):
                continue
        pulsos_por_vehiculo[id_veh] = pulsos

    confirmados = []
    for e in eventos_candidatos:
        desde = e['activeFrom'] - timedelta(minutes=ventana_minutos)
        hasta = e['activeTo'] + timedelta(minutes=ventana_minutos)
        pulsos = pulsos_por_vehiculo.get(e['id_veh'], [])
        pulsos_en_ventana = [p for p in pulsos if desde <= p <= hasta]
        if pulsos_en_ventana:
            # Pulso mas cercano al inicio del evento (activeFrom) -- es el dato que
            # importa para el mensaje: que tan cerca estuvo el PTO del arranque del RPM
            # alto, en vez de solo confirmar "hubo alguno dentro de la ventana".
            pulso_mas_cercano = min(pulsos_en_ventana, key=lambda p: abs((p - e['activeFrom']).total_seconds()))
            e['pto_pulso'] = pulso_mas_cercano
            e['pto_delta_seg'] = (pulso_mas_cercano - e['activeFrom']).total_seconds()
            confirmados.append(e)
    return confirmados


def _obtener_eventos_regla(api, nombre_regla, f_inicio, f_fin, duracion_minima_seg=0, requiere_pto_cercano=False):
    """Trae ExceptionEvent de una regla en [f_inicio, f_fin) (datetimes con tz UTC) y
    filtra por duracion minima y, si aplica, por PTO cercano. No dedupea contra
    notificaciones previas -- eso lo maneja quien llame a esta funcion, segun el caso
    (alerta individual vs. resumen consolidado por hora)."""
    reglas = api_get_con_reintentos(api, 'Rule')
    regla = next((r for r in reglas if r.get('name', '').strip().upper() == nombre_regla.strip().upper()), None)
    if not regla:
        # Antes devolvía [] (igual que "sin eventos"): la regla de velocidad se borró y el reporte salió vacío semanas.
        raise RuntimeError(f"No existe en Geotab la regla '{nombre_regla}' (¿la renombraron o borraron?)")

    eventos = api_get_con_reintentos(api, 'ExceptionEvent', search={
        'ruleSearch': {'id': regla['id']},
        'fromDate': f_inicio.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
        'toDate': f_fin.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
    })

    candidatos = []
    for ev in (eventos or []):
        dev = ev.get('device')
        id_veh = dev['id'] if isinstance(dev, dict) else dev
        activeFrom = ev.get('activeFrom')
        activeTo = ev.get('activeTo')
        if not activeFrom or not activeTo:
            continue

        dt_desde = pd.to_datetime(activeFrom)
        dt_hasta = pd.to_datetime(activeTo)
        duracion_seg = (dt_hasta - dt_desde).total_seconds()
        if duracion_seg < duracion_minima_seg:
            continue

        candidatos.append({
            'id_veh': id_veh, 'activeFrom': dt_desde, 'activeTo': dt_hasta,
            'clave': f"{id_veh}|{activeFrom}", 'duracion_seg': duracion_seg,
        })

    if requiere_pto_cercano:
        candidatos = _filtrar_por_pto_cercano(api, candidatos)

    return candidatos


def _revisar_regla_revolucion(api, devices, mapa_grupos, nombre_regla, claves_ya_notificadas, duracion_minima_seg):
    """Siempre exige PTO activo cerca (±VENTANA_PTO_MINUTOS) -- la regla de 1300 RPM no
    lo trae en su condicion (el PTO es un pulso, no se puede exigir sostenido), asi que
    se confirma aca aparte, para no generar ruido con ralenti alto sin compactador."""
    f_fin = datetime.now(timezone.utc)
    f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
    candidatos = _obtener_eventos_regla(api, nombre_regla, f_inicio, f_fin, duracion_minima_seg, requiere_pto_cercano=True)
    candidatos = [c for c in candidatos if c['clave'] not in claves_ya_notificadas]
    if CIUDAD_FILTRO:
        candidatos = [
            c for c in candidatos
            if resolver_ciudad_tipologia(devices.get(c['id_veh'], {}).get('groups'), mapa_grupos)[0] == CIUDAD_FILTRO
        ]

    # Mismo enriquecimiento de RPM que ya usa el resumen por hora (_resumen_eventos_revolucion_hora)
    # -- aca se agrega tambien a la alerta individual, que hasta ahora no lo traia.
    _agregar_rpm_pico(api, candidatos)
    candidatos = _filtrar_por_umbral_mercedes(candidatos, devices, mapa_grupos)

    claves_nuevas = []
    for c in candidatos:
        vehiculo = devices.get(c['id_veh'], {})
        nombre_veh = vehiculo.get('name', c['id_veh'])
        _, tipologia = resolver_ciudad_tipologia(vehiculo.get('groups'), mapa_grupos)
        marca = resolver_marca(vehiculo.get('groups'), mapa_grupos) or 'Sin marca'
        referencia_motor = next(
            (v for k, v in REFERENCIA_MOTOR_POR_MARCA.items() if k in marca.lower()), 'Desconocido'
        )
        hora_local = c['activeFrom'].tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
        rpm_texto = f"{c['rpm_pico']:.0f} RPM" if c.get('rpm_pico') is not None else "No disponible"

        delta_seg = c.get('pto_delta_seg')
        if delta_seg is None:
            texto_pto = f"PTO activo cerca (±{VENTANA_PTO_MINUTOS} min)."
        else:
            hora_pulso_local = c['pto_pulso'].tz_convert(ZONA_BOGOTA).strftime('%H:%M:%S')
            abs_delta = abs(delta_seg)
            if abs_delta < 60:
                n_seg = round(abs_delta)
                texto_delta = f"{n_seg} segundo" + ("" if n_seg == 1 else "s")
            else:
                minutos = abs_delta / 60
                texto_delta = f"{minutos:.1f} minuto" + ("" if abs(minutos - 1) < 0.05 else "s")
            if delta_seg < 0:
                direccion = f"{texto_delta} antes del inicio del evento"
            elif delta_seg > 0:
                direccion = f"{texto_delta} después del inicio del evento"
            else:
                direccion = "justo al inicio del evento"
            texto_pto = f"PTO detectado a las {hora_pulso_local} ({direccion})."

        texto = (
            f"🏎️ SOBRE-REVOLUCIÓN CON PTO ACTIVO\n"
            f"Vehículo: {nombre_veh}\n"
            f"Marca: {marca}\n"
            f"Tipología: {tipologia}\n"
            f"Motor: {referencia_motor}\n"
            f"Hora: {hora_local}\n"
            f"RPM registrado: {rpm_texto}\n"
            f"Duración: {c['duracion_seg']:.0f} segundos sostenidos\n"
            f"Vehículo detenido con RPM alto, {texto_pto}"
        )
        if enviar_telegram(texto):
            print(f"Notificado: {c['clave']} ({c['duracion_seg']:.0f}s, {rpm_texto})")
            claves_nuevas.append(c['clave'])

    return claves_nuevas


def revisar_sobre_revolucion(api, claves_ya_notificadas):
    """Solo la regla SOBRE REVOLUCIÓN CON PTO -- la de L9/X12 (RPM alto en recorrido,
    sin exigir vehiculo detenido) mide algo distinto y se dejo fuera de las alertas
    individuales, igual que ya se hizo en el tablero (app.py)."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)

    claves_nuevas = _revisar_regla_revolucion(
        api, devices, mapa_grupos, NOMBRE_REGLA_PTO, claves_ya_notificadas, duracion_minima_seg=DURACION_MINIMA_PTO_SEG
    )

    if claves_nuevas:
        print(f"Total sobre-revolucion notificados en esta corrida: {len(claves_nuevas)}")
    else:
        print("Sin eventos nuevos de sobre-revolucion que notificar.")

    return claves_nuevas


# ---------------------------------------------------------------------------
# Temperatura de motor alta (X12) -- riesgo de daño de motor, se avisa a TODOS
# los suscriptores apenas se detecta (no espera al resumen por hora). Regla
# validada el 2026-09-04: se probo temporalmente a 80C/2min para confirmar que
# el sensor de los 5 vehiculos del alcance reportaba bien (si reportaba, max
# real 94-96C) antes de dejarla en su umbral de produccion (101C sostenido
# 15s, con ignition=1).
# ---------------------------------------------------------------------------

NOMBRE_REGLA_TEMPERATURA_MOTOR = 'R_TEMPERATURA DE MOTOR MÁXIMA (X12)'


def revisar_temperatura_motor(api, claves_ya_notificadas):
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)

    f_fin = datetime.now(timezone.utc)
    f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
    candidatos = _obtener_eventos_regla(api, NOMBRE_REGLA_TEMPERATURA_MOTOR, f_inicio, f_fin)
    candidatos = [c for c in candidatos if c['clave'] not in claves_ya_notificadas]
    if CIUDAD_FILTRO:
        candidatos = [
            c for c in candidatos
            if resolver_ciudad_tipologia(devices.get(c['id_veh'], {}).get('groups'), mapa_grupos)[0] == CIUDAD_FILTRO
        ]

    claves_nuevas = []
    for c in candidatos:
        vehiculo = devices.get(c['id_veh'], {})
        nombre_veh = vehiculo.get('name', c['id_veh'])
        ciudad, tipologia = resolver_ciudad_tipologia(vehiculo.get('groups'), mapa_grupos)
        hora_local = c['activeFrom'].tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
        texto = (
            f"🌡️🚨 TEMPERATURA DE MOTOR ALTA\n"
            f"Vehículo: {nombre_veh}\n"
            f"Ciudad: {ciudad}\n"
            f"Tipología: {tipologia}\n"
            f"Hora: {hora_local}\n"
            f"Duración: {c['duracion_seg']:.0f} segundos sostenidos por encima del máximo\n"
            f"⚠️ Riesgo de daño de motor -- detener y revisar de inmediato."
        )
        if enviar_telegram(texto):
            print(f"Notificado (temperatura motor): {c['clave']}")
            claves_nuevas.append(c['clave'])

    if claves_nuevas:
        print(f"Total temperatura de motor notificados en esta corrida: {len(claves_nuevas)}")
    else:
        print("Sin eventos nuevos de temperatura de motor que notificar.")

    return claves_nuevas


# ---------------------------------------------------------------------------
# Fallas criticas (ALTA)
# ---------------------------------------------------------------------------

def es_grupo_marca(nombre):
    nombre_l = nombre.strip().lower()
    return any(marca in nombre_l for marca in REFERENCIA_MOTOR_POR_MARCA)


def normalizar_ciudad(nombre):
    n = nombre.upper()
    if 'BOGOTA' in n or 'BOGOTÁ' in n:
        return 'Bogotá'
    if 'CALI' in n:
        return 'Cali'
    if 'VALLE' in n:
        return 'Valle'
    return nombre.strip().title()  # ej. "SER AMBIENTAL" -> "Ser Ambiental", para que
    # quede parejo con Bogotá/Cali/Valle como encabezado de ciudad en el resumen


def obtener_mapa_grupos(api):
    """Recorre la jerarquia de grupos y devuelve, por id de grupo, la ciudad y
    tipologia (tipo de vehiculo) a las que pertenece -- mismo criterio que
    app.py (obtener_mapa_grupos/resolver_ciudad_marca), extendido para
    tambien capturar la tipologia."""
    grupos = api_get_con_reintentos(api, 'Group')
    by_id = {g['id']: g for g in grupos if isinstance(g, dict)}
    raiz = next((g for g in grupos if g.get('name', '').strip().startswith('*')), None)
    if not raiz:
        raise RuntimeError("No hay grupo raíz '*' en Geotab: sin él ningún vehículo tiene ciudad y los avisos se callan")

    def obtener_id(referencia):
        return referencia['id'] if isinstance(referencia, dict) else referencia

    mapa = {}

    def recorrer(grupo_id, ciudad_actual, tipologia_actual):
        grupo_completo = by_id.get(grupo_id)
        if not grupo_completo:
            return
        mapa[grupo_id] = {'nombre': grupo_completo.get('name', ''), 'ciudad': ciudad_actual, 'tipologia': tipologia_actual}
        for hijo in (grupo_completo.get('children') or []):
            recorrer(obtener_id(hijo), ciudad_actual, tipologia_actual)

    for hijo_raiz in (raiz.get('children') or []):
        hijo_id = obtener_id(hijo_raiz)
        hijo_completo = by_id.get(hijo_id, {})
        nombre = hijo_completo.get('name', '').strip()
        if nombre.lower() in GRUPOS_RAIZ_NO_CIUDAD:
            # Rama de Tipologia: cada subgrupo directo es un tipo de vehiculo distinto
            for sub in (hijo_completo.get('children') or []):
                sub_id = obtener_id(sub)
                sub_completo = by_id.get(sub_id, {})
                tipo_nombre = sub_completo.get('name', '').strip()
                recorrer(sub_id, 'Sin ciudad asignada', tipo_nombre)
        elif es_grupo_marca(nombre):
            recorrer(hijo_id, 'Sin ciudad asignada', None)
        else:
            recorrer(hijo_id, normalizar_ciudad(nombre), None)

    return mapa


def resolver_ciudad_tipologia(grupos_vehiculo, mapa_grupos):
    ciudad = 'Sin ciudad asignada'
    tipologia = 'Sin tipología asignada'
    for g in (grupos_vehiculo or []):
        gid = g['id'] if isinstance(g, dict) else g
        info = mapa_grupos.get(gid)
        if not info:
            continue
        if info['ciudad'] and ciudad == 'Sin ciudad asignada':
            ciudad = info['ciudad']
        if info.get('tipologia') and tipologia == 'Sin tipología asignada':
            tipologia = info['tipologia']
    return ciudad, tipologia


def resolver_marca(grupos_vehiculo, mapa_grupos):
    """Busca entre los grupos del vehiculo cual es el grupo de marca (International,
    Foton, Mercedes, Volkswagen, Kenworth) y devuelve su nombre. Se usa para mostrar la
    marca real del vehiculo en vez del codigo de motor (L9/X12), que no dice nada por
    si solo a alguien reaccionando sin el tablero."""
    for g in (grupos_vehiculo or []):
        gid = g['id'] if isinstance(g, dict) else g
        info = mapa_grupos.get(gid)
        if info and es_grupo_marca(info['nombre']):
            return info['nombre'].strip().title()
    return None


def api_get_con_reintentos(api, type_name, search=None, intentos=3, espera_seg=5):
    """Wrapper alrededor de api.get con reintentos ante errores transitorios
    de red (ej. 'Response ended prematurely' cuando la respuesta es grande y
    la conexion se corta a mitad de camino -- confirmado con datos reales el
    2026-09-01 en 'Diagnostic', y de nuevo el mismo dia en la paginacion de
    'FaultData' de 30 dias/toda la flota, que tumbo toda la corrida del cron
    con una excepcion sin manejar). No reintenta errores de logica -- solo
    problemas de red/conexion, para no ocultar bugs reales detras de
    reintentos silenciosos."""
    ultimo_error = None
    for intento in range(1, intentos + 1):
        try:
            return api.get(type_name, search=search) if search is not None else api.get(type_name)
        except (requests.exceptions.ChunkedEncodingError, requests.exceptions.ConnectionError, requests.exceptions.Timeout) as e:
            ultimo_error = e
            print(f"*** Error de red consultando {type_name} (intento {intento}/{intentos}): {e} ***")
            if intento < intentos:
                time.sleep(espera_seg)
    raise ultimo_error


def obtener_catalogos_diagnosticos(api):
    dic_diag = {}
    for d in api_get_con_reintentos(api, 'Diagnostic'):
        if isinstance(d, dict) and 'id' in d:
            dic_diag[d['id']] = {'nombre': d.get('name') or 'Diagnóstico sin nombre', 'codigo': d.get('code')}
    dic_fm = {}
    for fm in api_get_con_reintentos(api, 'FailureMode'):
        if isinstance(fm, dict) and 'id' in fm:
            dic_fm[fm['id']] = {'nombre': fm.get('name') or '', 'codigo': fm.get('code')}
    return dic_diag, dic_fm


def _codigo_o_desconocido(valor):
    """SPN/FMI para mostrar. El 0 es un código válido (FMI 0 = dato por encima del rango normal, el nivel más severo):
    con `valor or '?'` el cero se perdía y la clase más grave salía como "FMI ?"."""
    return '?' if valor is None or valor == '' else valor


LIMITE_PAGINA_FAULTDATA = 50000  # tope real que devuelve la API de Geotab por llamada a
# Get FaultData -- si el rango pedido tiene mas registros que esto (facil con
# VENTANA_FALLAS_DIAS=30 dias, TODA la flota y TODOS los diagnosticos), la respuesta se
# corta ahi, ordenada por dateTime ASCENDENTE. Sin paginar, eso significa quedarse
# siempre con los registros MAS VIEJOS del rango y perder en silencio todo lo reciente
# -- confirmado con datos reales: la llamada sin paginar traia 50000 filas pero
# terminaba el 07/08 aunque se pedian los ultimos 30 dias hasta hoy, asi que NINGUNA
# falla parecia "nueva" nunca (el reporte de turno/hora nunca encontraba nada dentro de
# su ventana) y las fallas "activas" quedaban ancladas a datos de hace mas de 2 semanas.


def _obtener_faultdata_paginado(api, f_inicio, f_fin):
    """Trae TODOS los FaultData en [f_inicio, f_fin), pidiendo pagina por pagina hasta
    que una vuelta devuelva menos de LIMITE_PAGINA_FAULTDATA. Cada vuelta arranca desde
    el dateTime del ultimo registro de la vuelta anterior (rango se solapa a proposito
    para no perder registros que compartan ese mismo instante); se dedupea por 'id' de
    FaultData al final, que es unico por registro."""
    todas = []
    desde = f_inicio
    while True:
        pagina = api_get_con_reintentos(api, 'FaultData', search={
            'fromDate': desde.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
            'toDate': f_fin.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
        }) or []
        todas.extend(pagina)
        if len(pagina) < LIMITE_PAGINA_FAULTDATA:
            break
        ultimo_dt = max(r['dateTime'] for r in pagina)
        if ultimo_dt <= desde:
            break  # resguardo: si no avanza el cursor, cortar en vez de loopear infinito
        desde = ultimo_dt

    vistos = set()
    unicas = []
    for r in todas:
        if r['id'] not in vistos:
            vistos.add(r['id'])
            unicas.append(r)
    return unicas


def _obtener_fallas_activas(api):
    """Todas las fallas activas ahora mismo (cualquier criticidad), una fila por
    vehiculo+diagnostico+modo de falla (la mas reciente). Base comun para las alertas
    individuales, el resumen por hora y el reporte PDF -- todos usan cualquier
    criticidad (ALTA/MEDIA/BAJA), para que coincida con lo que se ve directo en
    Geotab en vez de solo una parte."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    dic_diag, dic_fm = obtener_catalogos_diagnosticos(api)
    mapa_grupos = obtener_mapa_grupos(api)

    f_fin = datetime.now(timezone.utc)
    f_inicio = f_fin - timedelta(days=VENTANA_FALLAS_DIAS)
    fallas = _obtener_faultdata_paginado(api, f_inicio, f_fin)

    if not fallas:
        return pd.DataFrame(), devices, dic_diag, dic_fm, mapa_grupos

    df = pd.DataFrame(fallas)
    df['id_camion'] = df['device'].apply(lambda x: x['id'] if isinstance(x, dict) else x)
    df['diag_id'] = df['diagnostic'].apply(lambda x: x['id'] if isinstance(x, dict) else None)
    df['fm_id'] = df['failureMode'].apply(lambda x: x['id'] if isinstance(x, dict) else None)
    df['criticidad'] = df.apply(clasificar_criticidad_geotab, axis=1)
    df['dateTime'] = pd.to_datetime(df['dateTime'])

    # Primero el registro MAS RECIENTE por vehiculo+diagnostico+modo de falla (sin
    # importar su faultState), y RECIEN AHI se filtra por 'Active'. Si se filtrara por
    # 'Active' antes de dedupear (como estaba antes), un codigo que ya se resolvio --su
    # ultimo registro real es faultState=None/Inactive-- podia seguir viendose "activo"
    # mientras existiera, dentro de VENTANA_FALLAS_DIAS, CUALQUIER registro viejo en
    # 'Active': muchos diagnosticos aca pulsan Active -> None en segundos y vuelven a
    # aparecer dias despues, asi que ese orden mostraba fallas "activas hace semanas"
    # que en Geotab ya estaban resueltas (confirmado con datos reales del vehiculo 1151).
    df = df.sort_values('dateTime').drop_duplicates(
        subset=['id_camion', 'diag_id', 'fm_id'], keep='last'
    )
    activas = df[df['faultState'] == 'Active']

    # "Active" en Geotab es solo el ULTIMO estado que llego, no que la falla siga presente:
    # Geotab no registra todas las desactivaciones (caso 1226-FXW563, 2026-10-29: un unico
    # registro de hace 11 dias con luz roja se mostraba como activa y el taller no encontro
    # nada). Un codigo realmente vivo se vuelve a reportar; con mas de CONFIRMACION_HORAS sin
    # reportarse deja de contar como activo. Mismo corte que "Confirmado" del add-in Alertas
    # por Severidad (v1.20). Los dispositivos caidos tampoco reportan, pero eso se
    # distingue en el add-in (ahi si se consulta viajes/estado del equipo); aqui solo se
    # evita afirmar que una falla vieja esta activa.
    if not activas.empty:
        corte = pd.Timestamp(f_fin) - pd.Timedelta(hours=CONFIRMACION_HORAS)
        vigentes = activas[activas['dateTime'] >= corte]
        if len(vigentes) < len(activas):
            print(f"Fallas 'Active' con mas de {CONFIRMACION_HORAS} h sin reportarse "
                  f"(no se tratan como activas): {len(activas) - len(vigentes)} de {len(activas)}.")
        activas = vigentes

    if CIUDAD_FILTRO and not activas.empty:
        def _ciudad_del_vehiculo(id_camion):
            ciudad, _ = resolver_ciudad_tipologia(devices.get(id_camion, {}).get('groups'), mapa_grupos)
            return ciudad
        activas = activas[activas['id_camion'].apply(_ciudad_del_vehiculo) == CIUDAD_FILTRO]

    if not activas.empty:
        def _con_diccionario(r):
            marca = resolver_marca(devices.get(r['id_camion'], {}).get('groups'), mapa_grupos) or ''
            referencia = next((v for k, v in REFERENCIA_MOTOR_POR_MARCA.items() if k in marca.lower()), '')
            por_dic = criticidad_diccionario(dic_diag.get(r['diag_id'], {}).get('codigo'),
                                             dic_fm.get(r['fm_id'], {}).get('codigo'), marca, referencia)
            return criticidad_final(r['criticidad'], por_dic)
        activas = activas.copy()
        activas['criticidad'] = activas.apply(_con_diccionario, axis=1)

    return activas, devices, dic_diag, dic_fm, mapa_grupos


EMOJI_POR_CRITICIDAD = {'ALTA': '🚨', 'MEDIA': '⚠️', 'BAJA': 'ℹ️'}


# Una falla MEDIA/ALTA ya avisada que Geotab sigue reportando se vuelve a avisar cada
# REAVISO_HORAS (caso 1157: el SPN 157 volvió tras la reparación y nadie se enteró).
REAVISO_HORAS = 24
CRITICIDADES_REAVISO = ('MEDIA', 'ALTA')


def _debe_reavisar(clave, criticidad, ultimo_aviso, ahora):
    """True si toca re-avisar. Una clave grave sin fecha (avisada antes de esto) arranca el reloj sin avisar."""
    if criticidad not in CRITICIDADES_REAVISO:
        return False
    previo = ultimo_aviso.get(clave)
    if previo is None:
        ultimo_aviso[clave] = ahora.isoformat()
        return False
    return ahora - datetime.fromisoformat(previo) >= timedelta(hours=REAVISO_HORAS)


def revisar_fallas_activas(api, activas, devices, dic_diag, dic_fm, mapa_grupos, claves_activas_previas, ultimo_aviso=None):
    """Consolida TODAS las fallas nuevas de esta corrida (cualquier criticidad, de
    cualquier vehiculo) en UN solo PDF -- mismo generador/diseño que ya usan /reporte,
    el resumen por hora y el reporte de fin de turno (ver generar_pdf_reporte_fallas),
    en vez del mensaje de texto plano que mandaba antes por cada falla nueva por
    separado (2026-09-02: a pedido del usuario, "solo texto no me suma nada").

    Recibe los datos ya traidos de Geotab (ver _obtener_fallas_activas) en vez de
    llamarla de nuevo, para que main() los pida UNA sola vez y se los pase tambien a
    revisar_seguimiento -- si cada uno volviera a pedirlos por su cuenta, se
    duplicaria la paginacion de 30 dias de FaultData en CADA corrida del cron (cada
    5 min)."""
    if activas.empty:
        return set(), []

    ultimo_aviso = {} if ultimo_aviso is None else ultimo_aviso
    ahora = datetime.now(timezone.utc)
    claves_actuales = set()
    filas_nuevas = []
    n_reavisos = 0
    for _, row in activas.iterrows():
        clave = f"{row['id_camion']}|{row['diag_id']}|{row['fm_id']}"
        claves_actuales.add(clave)
        if clave in claves_activas_previas:
            if not _debe_reavisar(clave, row['criticidad'], ultimo_aviso, ahora):
                continue
            n_reavisos += 1
        filas_nuevas.append(row)

    if not filas_nuevas:
        print("Sin fallas nuevas que notificar.")
        return claves_actuales, filas_nuevas

    ids_vehiculos_nuevos = {row['id_camion'] for row in filas_nuevas}
    criticidad_max = max((row['criticidad'] for row in filas_nuevas), key=lambda c: ORDEN_CRITICIDAD.get(c, 0))
    emoji = EMOJI_POR_CRITICIDAD.get(criticidad_max, '🔧')
    caption = (
        f"{emoji} {len(filas_nuevas)} falla(s) nueva(s) en {len(ids_vehiculos_nuevos)} vehículo(s) "
        f"(máxima criticidad: {criticidad_max})"
    )
    if n_reavisos:
        caption += f" — {n_reavisos} ya avisada(s) que siguen activas tras {REAVISO_HORAS} h"

    ruta_pdf = None
    try:
        ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
        generar_pdf_reporte_fallas(
            api, ruta_pdf, dispositivos_filtro=ids_vehiculos_nuevos, titulo="Fallas Nuevas Detectadas",
            datos_precomputados=(activas, devices, dic_diag, dic_fm, mapa_grupos),
        )
        nombre_archivo = f"fallas_nuevas_{datetime.now(ZONA_BOGOTA).strftime('%Y%m%d_%H%M')}.pdf"
        envios = [_enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, caption) for chat_id in _chat_ids_destino()]
        if any(envios):  # el reloj de re-aviso solo arranca si Telegram confirmó la entrega
            for row in filas_nuevas:
                if row['criticidad'] in CRITICIDADES_REAVISO:
                    ultimo_aviso[f"{row['id_camion']}|{row['diag_id']}|{row['fm_id']}"] = ahora.isoformat()
        print(f"Total fallas notificadas en esta corrida: {len(filas_nuevas)} (PDF, {len(ids_vehiculos_nuevos)} vehículos, {n_reavisos} re-avisos)")
    except Exception as e:
        print(f"*** No se pudo generar/enviar el PDF de fallas nuevas: {e} ***")
    finally:
        if ruta_pdf and os.path.exists(ruta_pdf):
            os.remove(ruta_pdf)

    return claves_actuales, filas_nuevas


# ---------------------------------------------------------------------------
# Ralenti excesivo (motor encendido, detenido, sin PTO) -- clasificacion de
# criticidad por duracion. Usa la regla 'Ralentí Excesivo Sin PTO' de Geotab
# via _obtener_eventos_regla, igual que sobre-revolucion. TODAVIA NO esta
# conectada a ninguna alerta/resumen -- se deja lista aca a proposito.
#
# El umbral de la regla se probo primero en 1 min (2026-08-26) para validar
# los 3 niveles de criticidad con datos reales, pero eso genero demasiado
# ruido: en 25.5h dieron 1789 eventos en Bogota (Intl/Mercedes/Foton), 94% de
# ellos "Baja" (1-10min) -- paradas normales del ciclo de recoleccion, no
# ralenti excesivo real. Se subio a 10 min el mismo dia, que coincide con el
# limite inferior de "Media", asi que de aca en mas la regla practicamente
# nunca va a devolver "Baja" (solo eventos ya cerca de 10 min justos).
# ---------------------------------------------------------------------------

NOMBRE_REGLA_RALENTI = 'Ralentí Excesivo Sin PTO'


def clasificar_criticidad_ralenti(duracion_min):
    """Baja: 1-10 min, Media: 11-20 min, Alta: mas de 20 min (criterio acordado
    con el usuario, mismos rangos para International/Mercedes/Foton). En la
    practica "Baja" casi no va a aparecer -- ver nota arriba sobre el umbral
    de la regla en Geotab (10 min)."""
    if duracion_min > 20:
        return 'ALTA'
    elif duracion_min > 10:
        return 'MEDIA'
    else:
        return 'BAJA'


# ---------------------------------------------------------------------------
# Regeneracion DPF -- deteccion de compactadores que se quedan con la lampara
# de "regeneracion requerida" encendida sin resolverse (ni automatica ni
# manualmente). TODAVIA NO esta conectada a ninguna alerta -- se deja lista
# aca a proposito, igual que ralenti.
#
# Alcance: compactadores dobles de Bogota, marca International o Foton -- son
# los UNICOS compactadores de Bogota con esta telemetria disponible en Geotab
# (validado con datos reales el 2026-08-26/27). El resto de compactadores de
# Bogota -- el Mercedes 1164-NWY952 (doble) y los Volkswagen 1307-LSX407 /
# 1308-LSX408 (sencillos, los unicos 2 de toda la flota) -- no reportan
# NINGUNA variable de DPF en Geotab, asi que quedan fuera hasta que se revise
# la configuracion de su dispositivo con el area tecnica (no es un tema de
# umbral, es que no hay dato que leer).
#
# Como se define "resuelto": el testigo (2109) se prende, y se busca despues
# el primer 'regeneracion activa confirmada' (2740==1 -- OJO que 2740 tiene un
# tercer valor, 2=necesaria (la pide, no la ejecuta), que NO es lo mismo y no cuenta) o el interruptor
# de fuerza (2992==1).
#
# UMBRAL_SIN_REGENERAR_MINUTOS = 20, a pedido explicito del usuario -- no es
# un umbral de "cuanto tardaria en resolverse solo" (eso, validado con datos
# reales de 90 dias fleet-wide, tiene mediana 2.7h, muy por encima de 20 min).
# La idea NO es medir si el sistema automatico lo hubiera resuelto solo, sino
# avisar lo antes posible para que el conductor pare y regenere manualmente
# -- el objetivo es prevenir que se acumule demasiado holl�n en el filtro y
# se dane el sistema, no esperar a confirmar que quedo "sin resolver". Con
# este umbral tan bajo, la alerta va a dispararse practicamente cada vez que
# se prenda el testigo (el interruptor manual casi no se usa hoy en dia --
# encontrado un unico caso real en toda la flota en 90 dias).
# ---------------------------------------------------------------------------

ID_LAMPARA_DPF = 'DiagnosticDieselParticulateFilterLampId'
ID_INTERRUPTOR_DPF = 'aXfHYX0HFtUaOOr_scNuSsg'
ID_REGEN_ACTIVA_DPF = 'a2MenjAEB90iHUfy6X1oc2A'
UMBRAL_SIN_REGENERAR_MINUTOS = 20


def vehiculos_compactadores_bogota_con_dpf(devices, mapa_grupos):
    """Devuelve los id de los compactadores dobles de Bogota (International o
    Foton) -- ver nota de alcance arriba. 'devices' es {id: vehiculo}."""
    resultado = []
    for id_veh, vehiculo in devices.items():
        grupos = vehiculo.get('groups')
        ciudad, tipologia = resolver_ciudad_tipologia(grupos, mapa_grupos)
        if ciudad != 'Bogotá' or tipologia != 'COMPACTADORES DOBLES':
            continue
        marca = (resolver_marca(grupos, mapa_grupos) or '').lower()
        if marca.startswith('international') or marca.startswith('foton'):
            resultado.append(id_veh)
    return resultado


def _episodios_de_encendido(puntos, gap_max_horas=1):
    """Agrupa lecturas consecutivas en valor exacto 1 (no >=1, para no
    confundir con el 2=necesaria de 2740) separadas por menos de gap_max_horas
    en un solo episodio; devuelve el momento de inicio de cada uno."""
    episodios = []
    en_episodio = False
    ultimo_on = None
    for t, v in puntos:
        if v == 1:
            if not en_episodio:
                episodios.append(t)
                en_episodio = True
            elif ultimo_on and (t - ultimo_on).total_seconds() > gap_max_horas * 3600:
                episodios.append(t)
            ultimo_on = t
        else:
            en_episodio = False
    return episodios


def _traer_serie_statusdata(api, diagnostic_id, vehiculos_ids, f_inicio, f_fin):
    """Trae StatusData de un diagnostico para varios vehiculos (multi_call en
    lotes de 5, igual que el resto del script) y devuelve {id_veh: [(dateTime, valor), ...]}
    ordenado por fecha."""
    llamadas = [
        ('Get', {
            'typeName': 'StatusData',
            'search': {
                'diagnosticSearch': {'id': diagnostic_id},
                'deviceSearch': {'id': id_veh},
                'fromDate': f_inicio.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                'toDate': f_fin.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
            }
        })
        for id_veh in vehiculos_ids
    ]
    resultados = []
    for i in range(0, len(llamadas), 5):
        resultados.extend(api.multi_call(llamadas[i:i + 5]))
    series = {}
    for id_veh, lecturas in zip(vehiculos_ids, resultados):
        puntos = []
        for l in (lecturas or []):
            try:
                puntos.append((pd.to_datetime(l['dateTime']), float(l['data'])))
            except (TypeError, ValueError, KeyError):
                continue
        puntos.sort()
        series[id_veh] = puntos
    return series


def detectar_regeneracion_pendiente(api, devices, mapa_grupos, f_inicio, f_fin):
    """Para cada compactador de Bogota con telemetria de DPF disponible (ver
    vehiculos_compactadores_bogota_con_dpf), busca episodios de lampara
    encendida en [f_inicio, f_fin) y verifica si se resolvieron a tiempo.
    Devuelve una lista de dicts (uno por episodio SIN resolver dentro de
    UMBRAL_SIN_REGENERAR_MINUTOS) con id_veh, lampara_desde y
    minutos_transcurridos -- candidatos a alertar. No manda nada a Telegram,
    solo detecta."""
    vehiculos_ids = vehiculos_compactadores_bogota_con_dpf(devices, mapa_grupos)
    if not vehiculos_ids:
        return []

    serie_lampara = _traer_serie_statusdata(api, ID_LAMPARA_DPF, vehiculos_ids, f_inicio, f_fin)
    serie_interruptor = _traer_serie_statusdata(api, ID_INTERRUPTOR_DPF, vehiculos_ids, f_inicio, f_fin)
    serie_regen = _traer_serie_statusdata(api, ID_REGEN_ACTIVA_DPF, vehiculos_ids, f_inicio, f_fin)

    ahora = datetime.now(timezone.utc)
    pendientes = []
    for id_veh in vehiculos_ids:
        episodios = _episodios_de_encendido(serie_lampara.get(id_veh, []))
        regen_confirmada = [t for t, v in serie_regen.get(id_veh, []) if v == 1]
        interruptor_activado = [t for t, v in serie_interruptor.get(id_veh, []) if v == 1]

        for t_lampara in episodios:
            resuelto = any(t >= t_lampara for t in regen_confirmada) or any(t >= t_lampara for t in interruptor_activado)
            if resuelto:
                continue
            minutos_transcurridos = (ahora - t_lampara).total_seconds() / 60
            if minutos_transcurridos >= UMBRAL_SIN_REGENERAR_MINUTOS:
                pendientes.append({
                    'id_veh': id_veh, 'movil': devices.get(id_veh, {}).get('name', id_veh),
                    'lampara_desde': t_lampara, 'minutos_transcurridos': minutos_transcurridos,
                })

    return pendientes


def revisar_regeneracion_pendiente(api, claves_ya_notificadas):
    """Revisa compactadores de Bogota con testigo DPF pendiente (ver
    detectar_regeneracion_pendiente) y notifica los que todavia no se habian
    avisado. La clave incluye el inicio del episodio, asi que un mismo
    episodio se notifica UNA sola vez aunque el testigo siga encendido en las
    siguientes corridas del cron (misma logica anti-duplicados que fallas y
    sobre-revolucion)."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    f_fin = datetime.now(timezone.utc)
    f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
    pendientes = detectar_regeneracion_pendiente(api, devices, mapa_grupos, f_inicio, f_fin)

    claves_nuevas = []
    for p in pendientes:
        clave = f"{p['id_veh']}|{p['lampara_desde'].isoformat()}"
        if clave in claves_ya_notificadas:
            continue
        hora_local = p['lampara_desde'].astimezone(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
        texto = (
            f"🛑 REGENERACIÓN DPF PENDIENTE\n"
            f"Vehículo: {p['movil']}\n"
            f"Testigo encendido desde: {hora_local}\n"
            f"Lleva {p['minutos_transcurridos']:.0f} minutos sin regenerar (ni automática ni manual).\n"
            f"El conductor debe DETENERSE y realizar la regeneración manual."
        )
        if enviar_telegram(texto):
            print(f"Notificado (DPF pendiente): {clave}")
            claves_nuevas.append(clave)

    if not claves_nuevas:
        print("Sin regeneraciones DPF pendientes nuevas que notificar.")
    else:
        print(f"Total regeneraciones DPF pendientes notificadas en esta corrida: {len(claves_nuevas)}")

    return claves_nuevas


# Regeneraciones seguidas: un vehículo que regenera muchas veces el mismo día no está limpiando bien el DPF
# (o el sensor de hollín miente). Calibrado 2026-11-19 con 30 días de flota: lo normal es 1-2 sesiones al día;
# ">= 3 en el mismo día" pasó 13 veces en 30 días (~0,4 avisos/día) en 4 vehículos, casi todo 1148-NWW623.
# Sesión = diagnóstico de regeneración activa == 1. El 2 ("necesaria") solo la pide: no cuenta, igual que las
# "regeneraciones de hoy" del add-in Seguimiento DPF. Cortes < 15 min son la misma sesión.
ALERTA_REGEN_SEGUIDAS = True
MIN_REGENERACIONES_DIA = 3
GAP_FUSION_REGEN_MIN = 15
# Parpadeo al encender (2026-12-23): el testigo marca 1 unos 50 s, 7-13 s después de dar encendido, y pasa a 2 o a 0.
# Es el chequeo del arranque, no una regeneración: 1639 de 4659 tramos (35 %) en 23 vehículos, 17-08 a 20-12. Con él,
# del 1 al 19-12 el aviso de ">= 3 al día" salía en 92 días-vehículo; sin él, en 63. Misma regla que
# esParpadeoEncendido del add-in Seguimiento DPF v1.68: si se cambia aquí, cambiarla allá.
ID_IGNICION = 'DiagnosticIgnitionId'
PARPADEO_TRAS_ENCENDIDO_S = 90   # 2026-12-24 (add-in v1.70): 30 -> 90 s; 1156 23-12 empezó a los 49 s
PARPADEO_MAX_S = 90


def es_parpadeo_encendido(desde, hasta, encendidos):
    """Tramo cerrado de testigo 1 de <= PARPADEO_MAX_S que empieza <= PARPADEO_TRAS_ENCENDIDO_S tras un encendido."""
    if (hasta - desde).total_seconds() > PARPADEO_MAX_S:
        return False
    return any(0 <= (desde - e).total_seconds() <= PARPADEO_TRAS_ENCENDIDO_S for e in encendidos)


PAUSA_EN_DOS_MIN = 60   # 2026-12-24: igual que HIST_PAUSA_DOS_MIN del add-in Seguimiento DPF (v1.70-1.72)


def _se_unen(fin_ant, ini, puntos, apagados):
    """Misma regla que el add-in (v1.72): nunca si el motor se apagó entre los dos tramos; si no, se unen los cortes
    < GAP_FUSION_REGEN_MIN o una pausa de hasta PAUSA_EN_DOS_MIN con el testigo solo en 2 (1154 23-12: 1 -> 2 30 min -> 1)."""
    if any(fin_ant <= t <= ini for t in apagados):
        return False
    gap = (ini - fin_ant).total_seconds()
    if gap < GAP_FUSION_REGEN_MIN * 60:
        return True
    medio = [v for t, v in puntos if fin_ant <= t < ini]
    return gap <= PAUSA_EN_DOS_MIN * 60 and bool(medio) and all(v == 2 for v in medio)


def sesiones_regeneracion(puntos, ignicion=()):
    """[(dateTime, valor)] ordenados -> [inicio de cada sesión], sin los parpadeos al encender (necesita la serie de
    ignición) y uniendo los tramos que _se_unen."""
    encendidos = [t for (_, a), (t, b) in zip(ignicion, ignicion[1:]) if a < 1 and b == 1]
    apagados = [t for t, v in ignicion if v < 1]
    crudos, ini = [], None
    for t, v in puntos:
        if v == 1 and ini is None:
            ini = t
        elif v != 1 and ini is not None:
            crudos.append((ini, t)); ini = None
    sesiones, ultimo_fin = [], None
    for a, b in crudos:
        if es_parpadeo_encendido(a, b, encendidos):
            continue
        if ultimo_fin is None or not _se_unen(ultimo_fin, a, puntos, apagados):
            sesiones.append(a)   # si no, retoma la sesión anterior
        ultimo_fin = b
    if ini is not None and (ultimo_fin is None or not _se_unen(ultimo_fin, ini, puntos, apagados)):
        sesiones.append(ini)   # sigue abierta
    return sesiones


def revisar_regeneraciones_seguidas(api, claves_ya_notificadas):
    """Avisa UNA vez por vehículo y día (Bogotá) cuando un compactador de Bogotá lleva MIN_REGENERACIONES_DIA o más
    sesiones de regeneración que empezaron hoy. Clave f"{id}|{fecha}", solo si el envío salió."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    ids = vehiculos_compactadores_bogota_con_dpf(devices, mapa_grupos)
    ahora_local = datetime.now(ZONA_BOGOTA)
    inicio_dia = ahora_local.replace(hour=0, minute=0, second=0, microsecond=0)
    fecha = inicio_dia.strftime('%Y-%m-%d')
    pendientes = [i for i in ids if f"{i}|{fecha}" not in claves_ya_notificadas]
    if not pendientes:
        return []
    # 1 h antes de medianoche: una sesión que venía de ayer no se cuenta como de hoy, pero se ve que ya estaba abierta
    desde, hasta = (inicio_dia - timedelta(hours=1)).astimezone(timezone.utc), datetime.now(timezone.utc)
    series = _traer_serie_statusdata(api, ID_REGEN_ACTIVA_DPF, pendientes, desde, hasta)
    # La ignición empieza 1 h antes que el testigo: un parpadeo al inicio de la ventana necesita su encendido previo.
    ignicion = _traer_serie_statusdata(api, ID_IGNICION, pendientes, desde - timedelta(hours=1), hasta)
    claves_nuevas = []
    for id_veh in pendientes:
        de_hoy = [t for t in sesiones_regeneracion(series.get(id_veh, []), ignicion.get(id_veh, []))
                  if t.tz_convert(ZONA_BOGOTA) >= inicio_dia]
        if len(de_hoy) < MIN_REGENERACIONES_DIA:
            continue
        horas = ', '.join(t.tz_convert(ZONA_BOGOTA).strftime('%H:%M') for t in de_hoy)
        texto = (f"🔁 REGENERACIONES SEGUIDAS — {devices.get(id_veh, {}).get('name', id_veh)}\n"
                 f"{len(de_hoy)} regeneraciones hoy (inicios: {horas}).\n"
                 f"Lo normal es 1-2 al día: el DPF no está quedando limpio o el sensor de hollín puede estar fallando. "
                 f"Revisar en el panel de Seguimiento de Regeneraciones y, si sigue, llevar a taller.")
        if enviar_telegram(texto):
            claves_nuevas.append(f"{id_veh}|{fecha}")
    print(f"Regeneraciones seguidas notificadas en esta corrida: {len(claves_nuevas)}")
    return claves_nuevas


# Inhibición desde el interruptor (pedido del usuario 2026-12-24, con la pantalla de INSITE del 1148 que mandó Cummins):
# falla del MOTOR SPN 3703 «regeneración activa del DPF inhibida debido al interruptor» (2777 en Cummins). Dura ~24 s en
# Active y pasa a None, así que el aviso general de fallas activas casi nunca la ve. En 120 días: 5 registros (1148 ×2,
# 1149 ×3) y en ninguno el botón 2991 marcó 1 -> el 2991 no sirve para esto. Solo vista en Cummins X12.
# Append-only: un aviso por episodio (registros a < 15 min = el mismo). Se guarda la clave f"{id}|{hora}" de CADA registro
# del episodio, y un registro a < 15 min de uno ya avisado es continuación (revisión de Codex 24-12: con la ventana de 2 h
# un episodio partido entre corridas, 1149 17-10 03:20/03:29/03:35, daba hasta 3 avisos). Solo si el envío salió.
ALERTA_INHIBICION_DPF = True
ID_FALLA_INHIBICION_DPF = 'a4lxDUGB1mkGySs3Ho0f6dg'
UNIR_INHIBICION_MIN = 15
MISMO_INSTANTE_S = 2          # testigo y hollín llegan en el mismo milisegundo que la falla (1149: -2 ms; 1148: +1 ms)
TESTIGO_VIGENTE_MIN = 90      # igual que el add-in: sin lecturas del testigo en 90 min = sin dato


def episodios_inhibicion(tiempos):
    """[datetime] ordenados -> [[datetime, ...]] uniendo registros a menos de UNIR_INHIBICION_MIN del anterior."""
    episodios = []
    for t in tiempos:
        if episodios and (t - episodios[-1][-1]).total_seconds() < UNIR_INHIBICION_MIN * 60:
            episodios[-1].append(t)
        else:
            episodios.append([t])
    return episodios


def estado_testigo_inhibicion(regen, t):
    """'freno' / 'pedida' / 'sin_regeneracion' / None. Misma regla que estado_testigo de informe_regeneraciones_turno.py:
    «frenó» = la última lectura ANTES del instante de la falla era 1; nada posterior a la falla cuenta."""
    mismo = timedelta(seconds=MISMO_INSTANTE_S)
    vigentes = [(ts, v) for ts, v in regen if t - timedelta(minutes=TESTIGO_VIGENTE_MIN) <= ts <= t + mismo]
    if not vigentes:
        return None
    antes = [v for ts, v in vigentes if ts < t - mismo]
    if antes and antes[-1] == 1:
        return 'freno'
    return 'pedida' if vigentes[-1][1] == 2 else 'sin_regeneracion'


def _ya_avisado(ep, avisados):
    """¿El episodio es continuación de uno ya avisado? (algún aviso entre 15 min antes de su inicio y su último registro)"""
    return any(ep[0] - timedelta(minutes=UNIR_INHIBICION_MIN) < a <= ep[-1] for a in avisados)


def revisar_inhibicion_dpf(api, claves_ya_notificadas):
    f_fin = datetime.now(timezone.utc)
    f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
    fallas = api_get_con_reintentos(api, 'FaultData', {'diagnosticSearch': {'id': ID_FALLA_INHIBICION_DPF},
                                                       'fromDate': f_inicio, 'toDate': f_fin})
    activas = sorted((pd.to_datetime(f['dateTime']), f['device']['id']) for f in fallas or []
                     if f.get('faultState') == 'Active' and isinstance(f.get('device'), dict))
    if not activas:
        print("Sin inhibiciones de regeneración desde el interruptor.")
        return []
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    claves_nuevas = []
    for id_veh in sorted({d for _, d in activas}):
        ciudad, _ = resolver_ciudad_tipologia(devices.get(id_veh, {}).get('groups'), mapa_grupos)
        if CIUDAD_FILTRO and ciudad != CIUDAD_FILTRO:
            continue
        avisados = [pd.to_datetime(c.split('|', 1)[1]) for c in claves_ya_notificadas if c.startswith(f"{id_veh}|")]
        for ep in episodios_inhibicion([t for t, d in activas if d == id_veh]):
            claves_ep = [f"{id_veh}|{t.isoformat()}" for t in ep]
            if _ya_avisado(ep, avisados):
                claves_nuevas += [c for c in claves_ep if c not in claves_ya_notificadas]   # continuación: no se repite
                continue
            t = ep[0]
            mismo = timedelta(seconds=MISMO_INSTANTE_S)
            # Geotab agrega valores interpolados en los bordes de la consulta (1148 02-11: hollín 29,7 a las 06:02): se pide
            # con margen y se descartan los puntos de los bordes.
            regen = [(ts, v) for ts, v in _traer_serie_statusdata(api, ID_REGEN_ACTIVA_DPF, [id_veh],
                                                                 t - timedelta(minutes=TESTIGO_VIGENTE_MIN + 1), t + timedelta(minutes=1))[id_veh]
                     if t - timedelta(minutes=TESTIGO_VIGENTE_MIN) <= ts <= t + mismo]
            hollin = [(ts, v) for ts, v in _traer_serie_statusdata(api, ID_HOLLIN_DPF, [id_veh], t - timedelta(hours=3, minutes=1),
                                                                  t + timedelta(minutes=1))[id_veh]
                      if t - timedelta(hours=3) <= ts <= t + mismo]
            estado_regen = {'freno': "Estaba regenerando: la regeneración se frenó.",
                            'pedida': "La regeneración estaba pedida (testigo en 2).",
                            'sin_regeneracion': "No había una regeneración en curso.",
                            None: "Sin dato del testigo de regeneración en la última hora y media."}[estado_testigo_inhibicion(regen, t)]
            texto = (f"🚫 REGENERACIÓN INHIBIDA DESDE EL INTERRUPTOR — {devices.get(id_veh, {}).get('name', id_veh)}\n"
                     f"Hora: {t.tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M')}"
                     + (f" ({len(ep)} registros seguidos)" if len(ep) > 1 else "") + "\n"
                     f"El motor registró que la regeneración del DPF se inhibió con el botón (SPN 3703; 2777 en Cummins).\n"
                     f"{estado_regen}\n"
                     + (f"Hollín: {hollin[-1][1]:.0f} %.\n" if hollin else "Hollín: sin lectura en las últimas 3 h.\n") +
                     f"Confirmar con el conductor si fue por error.")
            if enviar_telegram(texto):
                print(f"Notificado (inhibición DPF): {claves_ep[0]}")
                claves_nuevas += claves_ep
    return claves_nuevas


# Hollín muy alto: PARAR el vehículo (pedido del usuario 2026-11-28, casos 1148 233 %, 1158 200 %, 3804 200 %,
# 3096 184 %). Mismo umbral que la sección "Parar el vehículo" del add-in Seguimiento de Regeneraciones v1.31
# (HOLLIN_PARAR). Toda la flota (no solo Bogotá ni CIUDAD_FILTRO): 2 de los 4 casos eran de Valle.
# Exige 2 lecturas seguidas >= umbral, igual que el add-in (una lectura >= 150 aislada se toma como ruido).
# Dedup tipo "foto de lo activo" (como revisar_seguimiento, NO append-only): se avisa al entrar; si el hollín baja de
# UMBRAL - HISTERESIS (regeneró) se rearma y una nueva subida se vuelve a avisar.
ALERTA_HOLLIN_PARAR = True
UMBRAL_HOLLIN_PARAR = 150
HISTERESIS_HOLLIN_PARAR = 10
HORAS_LECTURA_HOLLIN_PARAR = 6      # ventana leída en cada corrida (el diagnóstico llega cada ~30 min)
ID_HOLLIN_DPF = 'aYtF4cSGobUSRCKo8yfjyIg'   # "Filtro de partículas diésel 1 porcentaje de carga de hollín"


def decidir_hollin_parar(series, activos_previos, umbral=UMBRAL_HOLLIN_PARAR, histeresis=HISTERESIS_HOLLIN_PARAR):
    """series {id: [(t, valor)] ordenadas}; activos_previos: ids ya avisados que siguen altos.
    Devuelve (avisar [(id, t, valor, valor_anterior)], rearmar {ids}). Sin lecturas en la ventana: no cambia nada
    (un carro parqueado sigue 'activo' hasta que reporte un hollín bajo)."""
    avisar, rearmar = [], set()
    for id_veh, puntos in series.items():
        if not puntos:
            continue
        t, v = puntos[-1]
        if id_veh in activos_previos:
            if v < umbral - histeresis:
                rearmar.add(id_veh)
        elif len(puntos) >= 2 and v >= umbral and puntos[-2][1] >= umbral:
            avisar.append((id_veh, t, v, puntos[-2][1]))
    return avisar, rearmar


def revisar_hollin_parar(api, activos_previos):
    """Devuelve el nuevo conjunto de ids 'activos' (avisados y aún altos). Un id entra solo si Telegram confirmó el envío."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    f_fin = datetime.now(timezone.utc)
    f_ini = f_fin - timedelta(hours=HORAS_LECTURA_HOLLIN_PARAR)
    filas = api_get_con_reintentos(api, 'StatusData', {
        'diagnosticSearch': {'id': ID_HOLLIN_DPF},
        'fromDate': f_ini.strftime('%Y-%m-%dT%H:%M:%S.%fZ'), 'toDate': f_fin.strftime('%Y-%m-%dT%H:%M:%S.%fZ')})
    series = {}
    for f in filas or []:
        id_veh = (f.get('device') or {}).get('id')
        d = devices.get(id_veh)
        # Solo vehículos de la flota propia (algún grupo bajo la raíz '*'): la base de Geotab se comparte con otras cuentas.
        if not d or not any((g['id'] if isinstance(g, dict) else g) in mapa_grupos for g in (d.get('groups') or [])):
            continue
        try:
            series.setdefault(id_veh, []).append((pd.to_datetime(f['dateTime']), float(f['data'])))
        except (TypeError, ValueError, KeyError):
            continue
    for puntos in series.values():
        puntos.sort()

    avisar, rearmar = decidir_hollin_parar(series, activos_previos)
    activos = set(activos_previos) - rearmar
    for id_veh, t, v, v_prev in avisar:
        d = devices[id_veh]
        ciudad, _ = resolver_ciudad_tipologia(d.get('groups'), mapa_grupos)
        marca = resolver_marca(d.get('groups'), mapa_grupos) or 'sin marca'
        minutos = (f_fin - t.to_pydatetime()).total_seconds() / 60
        texto = (f"🛑 PARAR EL VEHÍCULO — HOLLÍN {v:.0f} %\n"
                 f"Vehículo: {d.get('name', id_veh)} ({ciudad}, {marca})\n"
                 f"Lectura: {t.tz_convert(ZONA_BOGOTA).strftime('%d/%m %H:%M')} (hace {minutos:.0f} min); la anterior era {v_prev:.0f} %.\n"
                 f"Pasó el {UMBRAL_HOLLIN_PARAR} %: el filtro de partículas está muy cargado. Hay que detener el carro.\n"
                 f"Ver el expediente en el panel de Seguimiento de Regeneraciones.")
        if enviar_telegram(texto):
            activos.add(id_veh)
            print(f"Notificado (hollín para parar): {d.get('name', id_veh)} {v:.0f} %")
    if rearmar:
        print(f"Hollín para parar: rearmados (bajaron de {UMBRAL_HOLLIN_PARAR - HISTERESIS_HOLLIN_PARAR} %): {len(rearmar)}")
    print(f"Hollín para parar: {len(avisar)} candidatos nuevos, {len(activos)} activos.")
    return activos


# ---------------------------------------------------------------------------
# Umbral de regeneración (2026-12-11, propuesta de preventivo del DPF). Señal "Umbral de regeneración de la carga de
# hollín": 100 % = el ECU pide regenerar. Simulado en 90 días (55 vehículos, 53 eventos de hollín >= 199 % por 90 min):
# avisar cuando lleva 1 h acumulada sobre 100 % atrapa 43 de 53 eventos con ~40 h (mediana) de adelanto, ~2 avisos/día.
# MISMA REGLA que el add-in Seguimiento de Regeneraciones v1.56 (analizarUmbralRegen en seguimientoRegeneracion.parte.js):
# cada lectura vale hasta la siguiente, máx. 30 min; una lectura <= 100 % reinicia; solo cuentan las últimas 24 h.
# Toda la flota propia (como el hollín para parar), no solo CIUDAD_FILTRO. Un aviso por vehículo por día de Bogotá.
# Estado: solo las lecturas > 100 % del episodio en curso de cada vehículo (lo único que la regla necesita).
# ---------------------------------------------------------------------------
ALERTA_UMBRAL_REGEN = True
ID_UMBRAL_REGEN = 'aPjallfoVZUuCp-wMm2ct-w'
UMBRAL_REGEN_NIVEL, UMBRAL_REGEN_HORAS, UMBRAL_REGEN_DT_MAX_MIN, UMBRAL_REGEN_VENTANA_H = 100, 1, 30, 24
UMBRAL_REGEN_ARRANQUE_H = 12      # sin estado previo: 24 h de toda la flota pueden pasar de 50 mil lecturas (tope de Geotab)
REGEN_SIN_LECTURAS_MIN = 90       # igual que el add-in: testigo sin lecturas en 90 min = no está regenerando


def analizar_umbral_regen(serie):
    """serie: [(ms, %)] ordenada. Devuelve None sin lecturas, o {valor, t, desde, horas, alerta} del episodio actual
    sobre 100 % (alerta = ms en que completó la hora, o None). Igual a analizarUmbralRegen del add-in."""
    if not serie:
        return None
    acum, desde, alerta = 0, None, None
    for i, (t, v) in enumerate(serie):
        if v <= UMBRAL_REGEN_NIVEL:
            acum, desde, alerta = 0, None, None
            continue
        if desde is None:
            desde = t
        if i + 1 >= len(serie):
            continue
        acum += min(serie[i + 1][0] - t, UMBRAL_REGEN_DT_MAX_MIN * 60000)
        if alerta is None and acum >= UMBRAL_REGEN_HORAS * 3600000:
            alerta = serie[i + 1][0]
    return {'valor': serie[-1][1], 't': serie[-1][0], 'desde': desde, 'horas': acum / 3600000, 'alerta': alerta}


def episodio_umbral_regen(previo, nuevas, ahora_ms):
    """Une lo guardado con lo nuevo (sin duplicar por hora), deja las últimas 24 h y solo lo que va después de la última
    lectura <= 100 %: la regla no mira nada anterior a esa lectura, así que el resultado es el mismo que con la serie entera."""
    corte = ahora_ms - UMBRAL_REGEN_VENTANA_H * 3600000
    por_t = {int(t): float(v) for t, v in list(previo) + list(nuevas) if t >= corte}
    lista = sorted(por_t.items())
    k = max((i for i, (_, v) in enumerate(lista) if v <= UMBRAL_REGEN_NIVEL), default=-1)
    return [list(p) for p in lista[k + 1:]]


def _regenerando_ahora(api, id_veh, ahora):
    """True si el testigo de regeneración está en 1 con lecturas recientes (el add-in no pide la estacionada en ese caso)."""
    filas = api_get_con_reintentos(api, 'StatusData', {
        'deviceSearch': {'id': id_veh}, 'diagnosticSearch': {'id': ID_REGEN_ACTIVA_DPF},
        'fromDate': (ahora - timedelta(minutes=REGEN_SIN_LECTURAS_MIN)).strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
        'toDate': ahora.strftime('%Y-%m-%dT%H:%M:%S.%fZ')}) or []
    filas = sorted(filas, key=lambda f: pd.to_datetime(f['dateTime']))
    return bool(filas) and float(filas[-1].get('data') or 0) == 1


def revisar_umbral_regeneracion(api, previo):
    """previo: {'hasta': iso, 'episodios': {id: [[ms, %]]}, 'avisados': [id], 'notificados': ['id|AAAA-MM-DD']}. Devuelve el estado nuevo.
    Una clave entra a 'notificados' solo si Telegram confirmó el envío."""
    ahora = datetime.now(timezone.utc)
    ahora_ms = int(ahora.timestamp() * 1000)
    hasta_prev = pd.to_datetime(previo.get('hasta')) if previo.get('hasta') else None
    if hasta_prev is not None and ahora - hasta_prev.to_pydatetime() < timedelta(hours=UMBRAL_REGEN_VENTANA_H):
        # traslape de 10 min para lecturas que llegan tarde; tope de UMBRAL_REGEN_ARRANQUE_H tras una caída larga de la cadena
        f_ini = max(hasta_prev.to_pydatetime() - timedelta(minutes=10), ahora - timedelta(hours=UMBRAL_REGEN_ARRANQUE_H))
        episodios = dict(previo.get('episodios') or {})
    else:
        f_ini = ahora - timedelta(hours=UMBRAL_REGEN_ARRANQUE_H)
        episodios = {}
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    filas = api_get_con_reintentos(api, 'StatusData', {
        'diagnosticSearch': {'id': ID_UMBRAL_REGEN},
        'fromDate': f_ini.strftime('%Y-%m-%dT%H:%M:%S.%fZ'), 'toDate': ahora.strftime('%Y-%m-%dT%H:%M:%S.%fZ')}) or []
    if len(filas) >= 50000:   # Geotab cortó la respuesta: avanzar 'hasta' perdería para siempre las lecturas que faltan
        raise RuntimeError(f"Umbral de regeneración: {len(filas)} lecturas desde {f_ini:%d/%m %H:%M} UTC, tope de Geotab")
    nuevas = {}
    for f in filas:
        id_veh = (f.get('device') or {}).get('id')
        d = devices.get(id_veh)
        if not d or not any((g['id'] if isinstance(g, dict) else g) in mapa_grupos for g in (d.get('groups') or [])):
            continue
        try:
            nuevas.setdefault(id_veh, []).append((int(pd.to_datetime(f['dateTime']).timestamp() * 1000), float(f['data'])))
        except (TypeError, ValueError, KeyError):
            continue
    for id_veh in set(episodios) | set(nuevas):
        ep = episodio_umbral_regen(episodios.get(id_veh, []), nuevas.get(id_veh, []), ahora_ms)
        if ep:
            episodios[id_veh] = ep
        else:
            episodios.pop(id_veh, None)

    # Se avisa al ENTRAR en pendiente (como el add-in), no cada vez que la ventana de 24 h corre la hora de la alerta;
    # 'avisados' = pendientes ya avisados (sale el que deja de estar pendiente). Tope: un aviso por vehículo por día.
    notificados = list(previo.get('notificados') or [])
    avisados_prev, avisados = set(previo.get('avisados') or []), set()
    hoy = ahora.astimezone(ZONA_BOGOTA).strftime('%Y-%m-%d')
    for id_veh, ep in episodios.items():
        u = analizar_umbral_regen(ep)
        if not u or u['alerta'] is None or id_veh not in devices:
            continue
        clave = f"{id_veh}|{hoy}"
        if id_veh in avisados_prev or clave in notificados:
            avisados.add(id_veh)
            continue
        if _regenerando_ahora(api, id_veh, ahora):
            continue
        d = devices[id_veh]
        ciudad, _ = resolver_ciudad_tipologia(d.get('groups'), mapa_grupos)
        marca = resolver_marca(d.get('groups'), mapa_grupos) or 'sin marca'
        desde = datetime.fromtimestamp(u['desde'] / 1000, ZONA_BOGOTA)
        lectura = datetime.fromtimestamp(u['t'] / 1000, ZONA_BOGOTA)
        texto = (f"🟠 REGENERACIÓN PENDIENTE — UMBRAL {u['valor']:.0f} %\n"
                 f"Vehículo: {d.get('name', id_veh)} ({ciudad}, {marca})\n"
                 f"El umbral de regeneración está sobre 100 % desde el {desde:%d/%m %H:%M}: suma "
                 f"{round(u['horas'] * 60) // 60} h {round(u['horas'] * 60) % 60:02d} min con lecturas sobre 100 % (última lectura "
                 f"{lectura:%d/%m %H:%M}). 100 % = el motor pide regenerar.\n"
                 f"Pedir hoy una regeneración estacionada al terminar el turno: vehículo detenido, freno de parqueo, neutro, "
                 f"PTO apagado, motor caliente; no apagar ni acelerar hasta que termine.\n"
                 f"Si ya se hicieron dos estacionadas seguidas sin bajar, llevar a revisión.")
        if enviar_telegram(texto):
            notificados.append(clave)
            avisados.add(id_veh)
            print(f"Notificado (umbral de regeneración): {d.get('name', id_veh)} {u['valor']:.0f} %, {u['horas']:.1f} h")
    print(f"Umbral de regeneración: {len(filas)} lecturas nuevas, {len(episodios)} vehículos sobre 100 %, {len(avisados)} pendientes avisados.")
    return {'hasta': ahora.isoformat(), 'episodios': episodios, 'avisados': sorted(avisados), 'notificados': notificados[-200:]}


# ---------------------------------------------------------------------------
# Excesos de velocidad -- limite operativo propio de la flota de recoleccion
# (Compactador/Ampliroll, 60 km/h), no el limite legal de cada via. Se
# valido con datos reales de 14 dias contra las otras 11 reglas de velocidad
# que existen en Geotab (varias son ruido: una regla de prueba a 10km/h que
# quedo activa sin querer, umbrales fijos que no distinguen tipo de via,
# etc.) -- el usuario eligio esta explicitamente (2026-08-27) por ser el
# limite propio de su tipo de vehiculo, con volumen de eventos manejable.
# ---------------------------------------------------------------------------

NOMBRE_REGLA_VELOCIDAD = 'R_LÍMITE DE VELOCIDAD DE 60 KM/H COMPACTADOR Y AMPLIROLL'
UMBRAL_VELOCIDAD_KMH = 60
DURACION_MINIMA_VELOCIDAD_SEG = 10  # la regla en Geotab ya exige sostenido 10s+; se repite
# aca como piso propio por si la condicion en Geotab cambia mas adelante.

ID_DIAGNOSTICO_VELOCIDAD_PICO = 'DiagnosticEngineRoadSpeedId'  # mismo diagnostico que usa la condicion de la regla
VENTANA_VELOCIDAD_PICO_SEGUNDOS = 15  # margen alrededor del evento, igual criterio que _agregar_rpm_pico


def _agregar_velocidad_pico(api, eventos_candidatos, ventana_segundos=VENTANA_VELOCIDAD_PICO_SEGUNDOS):
    """Agrega 'velocidad_pico' (float en km/h, o None) a cada evento (dict con
    id_veh, activeFrom, activeTo), consultando StatusData del diagnostico de
    velocidad de rodaje en +/-ventana_segundos -- mismo patron que
    _agregar_rpm_pico (el ExceptionEvent marca cuando la condicion se sostuvo,
    pero el pico real puede caer un poco antes/despues del activeFrom/activeTo)."""
    if not eventos_candidatos:
        return eventos_candidatos

    vehiculos = list({e['id_veh'] for e in eventos_candidatos})
    desde_global = min(e['activeFrom'] for e in eventos_candidatos) - timedelta(seconds=ventana_segundos)
    hasta_global = max(e['activeTo'] for e in eventos_candidatos) + timedelta(seconds=ventana_segundos)

    llamadas = [
        ('Get', {
            'typeName': 'StatusData',
            'search': {
                'diagnosticSearch': {'id': ID_DIAGNOSTICO_VELOCIDAD_PICO},
                'deviceSearch': {'id': id_veh},
                'fromDate': desde_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                'toDate': hasta_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
            }
        })
        for id_veh in vehiculos
    ]
    try:
        resultados = api.multi_call(llamadas)
    except Exception as e:
        print(f"*** No se pudo consultar velocidad pico para el reporte de excesos: {e} ***")
        for ev in eventos_candidatos:
            ev['velocidad_pico'] = None
        return eventos_candidatos

    lecturas_por_vehiculo = {}
    for id_veh, lecturas in zip(vehiculos, resultados):
        puntos = []
        for l in (lecturas or []):
            try:
                puntos.append((pd.to_datetime(l['dateTime']), float(l.get('data'))))
            except (TypeError, ValueError):
                continue
        lecturas_por_vehiculo[id_veh] = puntos

    for e in eventos_candidatos:
        desde = e['activeFrom'] - timedelta(seconds=ventana_segundos)
        hasta = e['activeTo'] + timedelta(seconds=ventana_segundos)
        valores = [v for (t, v) in lecturas_por_vehiculo.get(e['id_veh'], []) if desde <= t <= hasta]
        e['velocidad_pico'] = max(valores) if valores else None

    return eventos_candidatos


# ---------------------------------------------------------------------------
# Reporte PDF de fallas activas, bajo demanda (comando /reporte en Telegram)
# ---------------------------------------------------------------------------

ORDEN_CRITICIDAD = {'ALTA': 3, 'MEDIA': 2, 'BAJA': 1}
COLOR_POR_CRITICIDAD = {
    'ALTA': colors.HexColor('#EF4444'), 'MEDIA': colors.HexColor('#F59E0B'), 'BAJA': colors.HexColor('#9CA3AF'),
}
COLOR_DESTACADO = colors.HexColor('#C00000')

# Paleta del diseño tipo "tarjeta" del PDF (a pedido del usuario, mockup 2026-08-27):
# fondo gris claro de pagina, encabezado azul oscuro, aviso de filtro en verde, tarjeta
# de resumen con borde azul, y encabezado liviano gris-azulado por vehiculo.
COLOR_FONDO_PDF = colors.HexColor('#F5F7FA')
COLOR_HEADER_PDF = colors.HexColor('#0F1B3D')
COLOR_FILTRO_FONDO_PDF = colors.HexColor('#E8F5E9')
COLOR_FILTRO_BORDE_PDF = colors.HexColor('#2E7D32')
COLOR_RESUMEN_BORDE_PDF = colors.HexColor('#2563EB')
COLOR_VEHICULO_HEADER_PDF = colors.HexColor('#DCE3EC')
COLOR_TEXTO_OSCURO_PDF = colors.HexColor('#1F2937')
COLOR_TEXTO_GRIS_PDF = colors.HexColor('#6B7280')

# Categorias que no le sirven al supervisor de patio (conectividad/telemetria del
# dispositivo, no del vehiculo) -- se ocultan del PDF a pedido del usuario. 'General'
# tambien se oculta porque en la practica son diagnosticos que Geotab no nombra
# ("Unknown Diagnostic") y no se puede saber a que sistema pertenecen.
CATEGORIAS_OCULTAS_PDF = {'Telemática/GPS', 'General'}

# Categoriza por sistema del vehiculo buscando palabras clave en el NOMBRE que ya da
# Geotab para el diagnostico -- Geotab no trae un campo nativo de sistema/categoria
# (se reviso: parameterGroup y controller vienen vacios siempre), asi que esta es la
# unica forma de categorizar sin reintroducir un diccionario propio de 1000+ codigos.
# Se evalua en orden -- la primera categoria que coincida gana, por eso las mas
# especificas (ABS, Neumaticos) van antes que las generales (Motor, Electrico).
CATEGORIAS_SISTEMA = [
    ('ABS', ['abs', 'sensor de rueda', 'válvula moduladora de presión', 'antibloqueo', 'velocidad de desvío']),
    ('Neumáticos', ['neumático', 'neumatico', 'llanta']),
    ('Frenos', ['freno', 'retardador']),
    ('Postratamiento/Escape', [
        'postratamiento', 'escape', 'scr', 'egr', 'recirculación de gases', 'recirculacion de gases',
        'partículas diésel', 'particulas diesel', 'nox', 'catalizador', 'liquido de escape', 'líquido de escape',
    ]),
    ('Motor', [
        'motor', 'aceite', 'refrigerante', 'cigüeñal', 'ciguenal', 'árbol de levas', 'arbol de levas',
        'inyector', 'cilindro', 'turbocompresor', 'combustible', 'admisión', 'admision', 'ralentí', 'ralenti',
        'acelerador',
    ]),
    ('Transmisión', [
        'transmisión', 'transmision', 'embrague', 'cambio de marcha', 'palanca de cambios', 'engranaje', 'divisor',
    ]),
    ('Eje/Suspensión', ['eje', 'diferencial', 'suspensión', 'suspension', 'inclinación', 'inclinacion']),
    ('Eléctrico', [
        'eléctrico', 'electrico', 'luz', 'lámpara', 'lampara', 'batería', 'bateria', 'voltaje', 'interruptor',
        'fusible', 'bocina', 'alarma', 'panel de instrumentos', 'ventana', 'seguro', 'espejo',
    ]),
    ('HVAC', ['hvac', 'aire acondicionado', 'climatiz', 'calefac']),
    ('Dirección', ['dirección', 'direccion', 'volante']),
    ('Telemática/GPS', ['telemático', 'telematico', 'gps', 'antena']),
]


# Fallas del DISPOSITIVO Geotab (desconexion, bateria del dispositivo, comunicacion
# de red/CAN BUS) suelen mencionar "motor", "bateria" o "voltaje" de pasada en su
# descripcion (ej. "Fallo del dispositivo telematico: fuente de alimentacion de bajo
# voltaje"), lo que las hacia caer en Motor/Electrico en vez de Telematica/GPS -- y
# como esa categoria se oculta del PDF, se colaban visibles cuando no deberian. Se
# revisa esto ANTES que el resto de las categorias, sea cual sea el resto del texto.
_PATRON_FALLA_DISPOSITIVO = re.compile(r'\bfall[oa] (?:de|del) dispositivo\b', re.IGNORECASE)


def _categorizar_falla(nombre_diagnostico):
    """Sistema del vehiculo al que pertenece la falla, segun palabras clave en el
    nombre que ya da Geotab. 'General' si no coincide con ninguna categoria conocida.
    Coincide por palabra completa (limite de palabra), no por substring suelto -- si
    no, por ejemplo la palabra clave 'abs' (para ABS) coincidia dentro de 'presión
    ABSOLUTA', categorizando mal una falla real de postratamiento como si fuera ABS
    (encontrado por el usuario con datos reales, vehiculo 1308-LSX408)."""
    nombre_l = (nombre_diagnostico or '').lower()
    if _PATRON_FALLA_DISPOSITIVO.search(nombre_l):
        return 'Telemática/GPS'
    for categoria, palabras in CATEGORIAS_SISTEMA:
        if any(re.search(r'\b' + re.escape(p) + r'\b', nombre_l) for p in palabras):
            return categoria
    return 'General'


def _fondo_pagina_reporte(canvas, doc):
    """Pinta el fondo gris claro de cada pagina -- reportlab no tiene color de pagina
    nativo, hay que pintarlo a mano antes de que se dibuje el contenido."""
    canvas.saveState()
    canvas.setFillColor(COLOR_FONDO_PDF)
    canvas.rect(0, 0, doc.pagesize[0], doc.pagesize[1], fill=1, stroke=0)
    canvas.restoreState()


def _pill_criticidad(criticidad, estilo_pill):
    """Devuelve el 'badge' redondeado de criticidad (tabla de una celda) que se usa
    como primera columna de cada fila de falla."""
    pill = Table([[Paragraph(criticidad, estilo_pill)]], colWidths=[1.8 * cm], rowHeights=[0.55 * cm])
    pill.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), COLOR_POR_CRITICIDAD.get(criticidad, colors.grey)),
        ('ROUNDEDCORNERS', [8, 8, 8, 8]),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('ALIGN', (0, 0), (-1, -1), 'CENTER'),
    ]))
    return pill


def generar_pdf_reporte_fallas(api, ruta_salida, desde_local=None, hasta_local=None,
                                dispositivos_filtro=None, titulo=None, datos_precomputados=None):
    """Genera un PDF con fallas activas (cualquier criticidad), una tarjeta por
    vehiculo con sus fallas ordenadas por criticidad -- diseño acordado con el
    usuario (mockup 2026-08-27): tarjetas redondeadas, badges de color por
    criticidad, y un resumen arriba con los totales y los sistemas mas afectados.
    Usa directo el nombre/codigo/criticidad que da Geotab (sin el diccionario manual
    de 1000+ codigos), para no mantener esa misma informacion duplicada en dos
    lugares distintos.

    Se ocultan las fallas de CATEGORIAS_OCULTAS_PDF (telemetria/conectividad y
    diagnosticos sin nombre reconocible) -- no le sirven al supervisor de patio, y
    un vehiculo cuyas UNICAS fallas sean de esas categorias no aparece en el PDF.

    Sin desde_local/hasta_local: TODAS las fallas activas ahora mismo (usado por
    /reporte y por el reporte de fin de turno). Con ambos: solo las que aparecieron
    dentro de ese rango (usado por el resumen por hora, que solo quiere lo nuevo).

    dispositivos_filtro: set opcional de device_id -- si se pasa, solo se incluyen
    esos vehiculos (usado por el seguimiento urgente de vehiculos puntuales, ver
    revisar_seguimiento). titulo: reemplaza el encabezado "Reporte de Fallas
    Activas" por defecto (mismo uso).

    datos_precomputados: tupla opcional (activas, devices, dic_diag, dic_fm,
    mapa_grupos) ya calculada por el llamador (ver _obtener_fallas_activas) --
    evita pedirle a Geotab la misma paginacion de 30 dias de FaultData otra vez
    (usado por revisar_fallas_activas, que corre cada 5 min y ya la trae en
    main() para el chequeo general)."""
    if datos_precomputados is not None:
        activas, devices, dic_diag, dic_fm, mapa_grupos = datos_precomputados
    else:
        activas, devices, dic_diag, dic_fm, mapa_grupos = _obtener_fallas_activas(api)
    if desde_local is not None and hasta_local is not None and not activas.empty:
        desde_utc = desde_local.astimezone(timezone.utc)
        hasta_utc = hasta_local.astimezone(timezone.utc)
        activas = activas[(activas['dateTime'] >= desde_utc) & (activas['dateTime'] < hasta_utc)]
    if dispositivos_filtro is not None and not activas.empty:
        activas = activas[activas['id_camion'].isin(dispositivos_filtro)]

    estilos = getSampleStyleSheet()
    estilo_celda = ParagraphStyle('celda', parent=estilos['Normal'], fontSize=8.5, leading=12, textColor=COLOR_TEXTO_OSCURO_PDF)
    estilo_sistema = ParagraphStyle('sistema', parent=estilo_celda, fontName='Helvetica-Bold')
    estilo_fecha = ParagraphStyle('fecha', parent=estilo_celda, textColor=COLOR_TEXTO_GRIS_PDF, alignment=2)
    estilo_codigo = ParagraphStyle('codigo', parent=estilo_celda, fontName='Courier-Bold', textColor=colors.HexColor('#0284C7'), fontSize=8)
    estilo_pill = ParagraphStyle('pill', parent=estilos['Normal'], fontName='Helvetica-Bold', fontSize=8, textColor=colors.white, alignment=1)
    estilo_titulo = ParagraphStyle('titulo', parent=estilos['Title'], textColor=colors.white, alignment=1)
    estilo_subtitulo = ParagraphStyle('subtitulo', parent=estilos['Normal'], textColor=colors.HexColor('#C7D2E0'), alignment=1)
    estilo_filtro = ParagraphStyle('filtro', parent=estilos['Normal'], textColor=COLOR_FILTRO_BORDE_PDF, fontSize=9, leading=13)
    estilo_movil = ParagraphStyle('movil', parent=estilos['Heading4'], textColor=COLOR_TEXTO_OSCURO_PDF, spaceAfter=0, spaceBefore=0)
    estilo_movil_detalle = ParagraphStyle('movil_detalle', parent=estilos['Normal'], textColor=COLOR_TEXTO_GRIS_PDF, fontSize=9, alignment=2)
    estilo_resumen_titulo = ParagraphStyle('resumen_titulo', parent=estilos['Heading3'], textColor=COLOR_TEXTO_OSCURO_PDF, spaceAfter=6)
    estilo_resumen_texto = ParagraphStyle('resumen_texto', parent=estilos['Normal'], textColor=COLOR_TEXTO_OSCURO_PDF, fontSize=9, leading=13)

    if desde_local is not None and hasta_local is not None:
        subtitulo = (
            f"Fallas nuevas entre {desde_local.strftime('%H:%M')} y {hasta_local.strftime('%H:%M')} del "
            f"{desde_local.strftime('%d/%m/%Y')}"
        )
    else:
        subtitulo = f"Estado de Flota Geotab | {CIUDAD_FILTRO or 'Toda la flota'} | Generado: {datetime.now(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M')}"

    encabezado = Table(
        [[Paragraph(titulo or "Reporte de Fallas Activas", estilo_titulo)], [Paragraph(subtitulo, estilo_subtitulo)]],
        colWidths=[25 * cm]
    )
    encabezado.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), COLOR_HEADER_PDF),
        ('ROUNDEDCORNERS', [10, 10, 10, 10]),
        ('TOPPADDING', (0, 0), (0, 0), 14), ('BOTTOMPADDING', (0, 0), (0, 0), 2),
        ('TOPPADDING', (0, 1), (0, 1), 2), ('BOTTOMPADDING', (0, 1), (0, 1), 14),
    ]))
    elementos = [encabezado, Spacer(1, 0.4 * cm)]
    filas_reporte = []

    if activas.empty:
        elementos.append(Paragraph("No hay fallas activas en este momento.", estilos['Normal']))
    else:
        por_vehiculo = {}
        for _, fila in activas.iterrows():
            por_vehiculo.setdefault(fila['id_camion'], []).append(fila)

        filas_reporte = []
        total_ocultas = 0
        for id_camion, filas in por_vehiculo.items():
            vehiculo = devices.get(id_camion, {})
            marca = resolver_marca(vehiculo.get('groups'), mapa_grupos) or 'Sin marca'
            marca_l = marca.lower()
            referencia_motor = next(
                (v for k, v in REFERENCIA_MOTOR_POR_MARCA.items() if k in marca_l), 'Desconocido'
            )
            vin = vehiculo.get('engineVehicleIdentificationNumber') or ''
            n_motor = vin[-6:] if vin else 'Sin registrar'

            items = []
            for fila in filas:
                diag_info = dic_diag.get(fila['diag_id'], {'nombre': 'Diagnóstico desconocido', 'codigo': None})
                fm_info = dic_fm.get(fila['fm_id'], {'nombre': '', 'codigo': None})
                categoria = _categorizar_falla(diag_info['nombre'])
                if categoria in CATEGORIAS_OCULTAS_PDF:
                    total_ocultas += 1
                    continue
                nombre = diag_info['nombre']
                if fm_info['nombre']:
                    nombre += f" — {fm_info['nombre']}"
                items.append({
                    'nombre': nombre,
                    'spn': _codigo_o_desconocido(diag_info.get('codigo')),
                    'fmi': _codigo_o_desconocido(fm_info.get('codigo')),
                    'criticidad': fila['criticidad'],
                    'hora': fila['dateTime'].tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y'),
                    'categoria': categoria,
                    'destacado': categoria in ('ABS', 'Neumáticos', 'Postratamiento/Escape', 'Motor'),
                })

            if not items:
                continue  # este vehiculo solo tenia fallas de categorias ocultas

            items.sort(key=lambda it: (-ORDEN_CRITICIDAD.get(it['criticidad'], 0), it['hora']))
            criticidad_max = items[0]['criticidad']
            filas_reporte.append({
                'criticidad': criticidad_max,
                'movil': vehiculo.get('name', id_camion), 'marca': marca,
                'referencia_motor': referencia_motor, 'n_motor': n_motor, 'items': items,
            })

        if not filas_reporte:
            elementos.append(Paragraph(
                "No hay fallas activas relevantes en este momento "
                f"(se ocultaron {total_ocultas} de conectividad/diagnóstico desconocido).", estilos['Normal']
            ))
        else:
            if total_ocultas:
                aviso_filtro = Table(
                    [[Paragraph(
                        f"<b>Filtro aplicado:</b> se ocultaron {total_ocultas} falla(s) de conectividad "
                        f"telemática y diagnósticos sin nombre reconocible -- no aportan al mantenimiento del vehículo.",
                        estilo_filtro
                    )]],
                    colWidths=[25 * cm]
                )
                aviso_filtro.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, -1), COLOR_FILTRO_FONDO_PDF),
                    ('ROUNDEDCORNERS', [6, 6, 6, 6]),
                    ('BOX', (0, 0), (-1, -1), 1, COLOR_FILTRO_BORDE_PDF),
                    ('LEFTPADDING', (0, 0), (-1, -1), 10), ('RIGHTPADDING', (0, 0), (-1, -1), 10),
                    ('TOPPADDING', (0, 0), (-1, -1), 8), ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
                ]))
                elementos.append(aviso_filtro)
                elementos.append(Spacer(1, 0.35 * cm))

            # --- Resumen de novedades ---
            vehiculos_alta = [f for f in filas_reporte if f['criticidad'] == 'ALTA']
            vehiculos_media_baja = [f for f in filas_reporte if f['criticidad'] != 'ALTA']
            conteo_sistemas = Counter(it['categoria'] for f in filas_reporte for it in f['items'])
            top_sistemas = [c for c, _ in conteo_sistemas.most_common(3)]
            texto_sistemas = "<br/>".join(f"{i}. {s}" for i, s in enumerate(top_sistemas, 1)) or "—"

            fila_resumen = [[
                Paragraph(
                    f"<b>Vehículos en Alerta Crítica (ALTA):</b><br/>{len(vehiculos_alta)} unidad(es) "
                    f"(Prioridad de ingreso a taller)", estilo_resumen_texto
                ),
                Paragraph(
                    f"<b>Vehículos con fallas (MEDIA/BAJA):</b><br/>{len(vehiculos_media_baja)} unidad(es) "
                    f"(Monitoreo preventivo)", estilo_resumen_texto
                ),
                Paragraph(f"<b>Sistemas más afectados:</b><br/>{texto_sistemas}", estilo_resumen_texto),
            ]]
            # Se arma en dos tablas -- titulo a lo ancho, y una fila de 3 columnas debajo --
            # porque Table exige que todas las filas tengan la misma cantidad de columnas.
            tabla_resumen_titulo = Table([[Paragraph("Resumen de Novedades", estilo_resumen_titulo)]], colWidths=[25 * cm])
            tabla_resumen_titulo.setStyle(TableStyle([
                ('LEFTPADDING', (0, 0), (-1, -1), 14), ('TOPPADDING', (0, 0), (-1, -1), 12), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
            ]))
            tabla_resumen_cuerpo = Table([fila_resumen[0]], colWidths=[8.3 * cm, 8.3 * cm, 8.4 * cm])
            tabla_resumen_cuerpo.setStyle(TableStyle([
                ('LEFTPADDING', (0, 0), (0, 0), 14), ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 14),
            ]))
            resumen_envoltorio = Table([[tabla_resumen_titulo], [tabla_resumen_cuerpo]], colWidths=[25 * cm])
            resumen_envoltorio.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, -1), colors.white),
                ('ROUNDEDCORNERS', [8, 8, 8, 8]),
                ('LINEBEFORE', (0, 0), (0, -1), 3, COLOR_RESUMEN_BORDE_PDF),
                ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
                ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
            ]))
            elementos.append(resumen_envoltorio)
            elementos.append(Spacer(1, 0.4 * cm))

            # --- Una tarjeta por vehiculo, ordenadas por criticidad (ALTA primero) ---
            filas_reporte.sort(key=lambda f: (-ORDEN_CRITICIDAD.get(f['criticidad'], 0), f['movil']))
            for f in filas_reporte:
                encabezado_veh = Table(
                    [[
                        Paragraph(f"Placa: {f['movil']}", estilo_movil),
                        Paragraph(f"{f['marca']} | Motor: {f['referencia_motor']} ({f['n_motor']})", estilo_movil_detalle),
                    ]],
                    colWidths=[14 * cm, 11 * cm]
                )
                encabezado_veh.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, -1), COLOR_VEHICULO_HEADER_PDF),
                    ('ROUNDEDCORNERS', [8, 8, 8, 8]),
                    ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                    ('LEFTPADDING', (0, 0), (0, 0), 12), ('RIGHTPADDING', (1, 0), (1, 0), 12),
                    ('TOPPADDING', (0, 0), (-1, -1), 8), ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
                ]))
                elementos.append(encabezado_veh)
                elementos.append(Spacer(1, 0.15 * cm))

                # Una fila por FALLA (no una celda gigante con todas las fallas del
                # vehiculo adentro) -- con muchas fallas en un solo vehiculo, esa celda
                # puede terminar mas alta que una pagina entera, y reportlab no puede
                # partir el contenido de una sola celda entre paginas (LayoutError).
                datos_tabla = [['Nivel', 'Código', 'Sistema', 'Descripción del diagnóstico', 'Fecha reporte']]
                for it in f['items']:
                    nombre = it['nombre'].upper() if it['destacado'] else it['nombre']
                    texto_desc = escapar_xml(nombre)
                    if it['destacado']:
                        texto_desc = f"<font color='#C00000'><b>{texto_desc}</b></font>"
                    datos_tabla.append([
                        _pill_criticidad(it['criticidad'], estilo_pill),
                        Paragraph(f"SPN {it['spn']}/FMI {it['fmi']}", estilo_codigo),
                        Paragraph(it['categoria'], estilo_sistema),
                        Paragraph(texto_desc, estilo_celda),
                        Paragraph(it['hora'], estilo_fecha),
                    ])

                tabla = Table(datos_tabla, colWidths=[2.4 * cm, 3.4 * cm, 3.3 * cm, 12.4 * cm, 3.5 * cm], repeatRows=1)
                tabla.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, 0), colors.white),
                    ('TEXTCOLOR', (0, 0), (-1, 0), COLOR_TEXTO_GRIS_PDF),
                    ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
                    ('FONTSIZE', (0, 0), (-1, 0), 7.5),
                    ('LINEBELOW', (0, 0), (-1, 0), 0.75, colors.HexColor('#D1D5DB')),
                    ('FONTSIZE', (0, 1), (-1, -1), 8.5),
                    ('LINEBELOW', (0, 1), (-1, -1), 0.5, colors.HexColor('#EEF0F3')),
                    ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                    ('TOPPADDING', (0, 0), (-1, -1), 7), ('BOTTOMPADDING', (0, 0), (-1, -1), 7),
                    ('LEFTPADDING', (0, 0), (0, -1), 0),
                ]))
                elementos.append(tabla)
                elementos.append(Spacer(1, 0.35 * cm))

    doc = SimpleDocTemplate(
        ruta_salida, pagesize=landscape(letter),
        leftMargin=1 * cm, rightMargin=1 * cm, topMargin=1 * cm, bottomMargin=1 * cm,
    )
    doc.build(elementos, onFirstPage=_fondo_pagina_reporte, onLaterPages=_fondo_pagina_reporte)
    return sum(len(f['items']) for f in filas_reporte)  # cuantas fallas quedaron incluidas
    # (ya sin las categorias ocultas) -- para que el llamador decida si vale la pena
    # mandar el PDF (ej. el resumen por hora no manda nada si dio 0)


def generar_pdf_reporte_velocidad(api, ruta_salida, desde_local, hasta_local):
    """Genera el PDF de excesos de velocidad (regla NOMBRE_REGLA_VELOCIDAD) ocurridos
    en [desde_local, hasta_local) -- mismo estilo visual que generar_pdf_reporte_fallas
    (tarjeta por vehiculo, encabezado oscuro, fondo gris). A diferencia del reporte de
    fallas (foto del estado actual), este SIEMPRE es sobre una ventana de tiempo -- un
    exceso de velocidad es un evento puntual, no un estado que sigue 'activo'."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    desde_utc = desde_local.astimezone(timezone.utc)
    hasta_utc = hasta_local.astimezone(timezone.utc)

    candidatos = _obtener_eventos_regla(api, NOMBRE_REGLA_VELOCIDAD, desde_utc, hasta_utc, DURACION_MINIMA_VELOCIDAD_SEG)
    if CIUDAD_FILTRO:
        candidatos = [
            c for c in candidatos
            if resolver_ciudad_tipologia(devices.get(c['id_veh'], {}).get('groups'), mapa_grupos)[0] == CIUDAD_FILTRO
        ]
    _agregar_velocidad_pico(api, candidatos)

    estilos = getSampleStyleSheet()
    estilo_celda = ParagraphStyle('celda_vel', parent=estilos['Normal'], fontSize=8.5, leading=12, textColor=COLOR_TEXTO_OSCURO_PDF)
    estilo_dato = ParagraphStyle('dato_vel', parent=estilo_celda, fontName='Courier-Bold', textColor=colors.HexColor('#0284C7'))
    estilo_titulo = ParagraphStyle('titulo_vel', parent=estilos['Title'], textColor=colors.white, alignment=1)
    estilo_subtitulo = ParagraphStyle('subtitulo_vel', parent=estilos['Normal'], textColor=colors.HexColor('#C7D2E0'), alignment=1)
    estilo_movil = ParagraphStyle('movil_vel', parent=estilos['Heading4'], textColor=COLOR_TEXTO_OSCURO_PDF, spaceAfter=0, spaceBefore=0)
    estilo_movil_detalle = ParagraphStyle('movil_detalle_vel', parent=estilos['Normal'], textColor=COLOR_TEXTO_GRIS_PDF, fontSize=9, alignment=2)
    estilo_resumen_titulo = ParagraphStyle('resumen_titulo_vel', parent=estilos['Heading3'], textColor=COLOR_TEXTO_OSCURO_PDF, spaceAfter=6)
    estilo_resumen_texto = ParagraphStyle('resumen_texto_vel', parent=estilos['Normal'], textColor=COLOR_TEXTO_OSCURO_PDF, fontSize=9, leading=13)

    subtitulo = (
        f"Límite operativo {UMBRAL_VELOCIDAD_KMH} km/h — Compactadores/Ampliroll | {CIUDAD_FILTRO or 'Toda la flota'} | "
        f"{desde_local.strftime('%H:%M')} a {hasta_local.strftime('%H:%M')} del {desde_local.strftime('%d/%m/%Y')}"
    )
    encabezado = Table(
        [[Paragraph("Reporte de Excesos de Velocidad", estilo_titulo)], [Paragraph(subtitulo, estilo_subtitulo)]],
        colWidths=[25 * cm]
    )
    encabezado.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), COLOR_HEADER_PDF),
        ('ROUNDEDCORNERS', [10, 10, 10, 10]),
        ('TOPPADDING', (0, 0), (0, 0), 14), ('BOTTOMPADDING', (0, 0), (0, 0), 2),
        ('TOPPADDING', (0, 1), (0, 1), 2), ('BOTTOMPADDING', (0, 1), (0, 1), 14),
    ]))
    elementos = [encabezado, Spacer(1, 0.4 * cm)]

    if not candidatos:
        elementos.append(Paragraph("No hubo excesos de velocidad en este turno.", estilos['Normal']))
    else:
        por_vehiculo = {}
        for c in candidatos:
            por_vehiculo.setdefault(c['id_veh'], []).append(c)

        filas_reporte = []
        for id_veh, eventos in por_vehiculo.items():
            vehiculo = devices.get(id_veh, {})
            marca = resolver_marca(vehiculo.get('groups'), mapa_grupos) or 'Sin marca'
            eventos.sort(key=lambda e: e['activeFrom'])
            picos_veh = [e.get('velocidad_pico') for e in eventos if e.get('velocidad_pico') is not None]
            filas_reporte.append({
                'movil': vehiculo.get('name', id_veh), 'marca': marca, 'eventos': eventos,
                'duracion_total_seg': sum(e['duracion_seg'] for e in eventos),
                'velocidad_pico_max': max(picos_veh) if picos_veh else None,
            })

        # --- Resumen del turno ---
        total_eventos = len(candidatos)
        total_vehiculos = len(filas_reporte)
        top_vehiculos = sorted(filas_reporte, key=lambda f: -len(f['eventos']))[:3]
        texto_top = "<br/>".join(
            f"{i}. {f['movil']} ({len(f['eventos'])} evento(s))" for i, f in enumerate(top_vehiculos, 1)
        ) or "—"
        picos_validos = [e.get('velocidad_pico') for e in candidatos if e.get('velocidad_pico') is not None]
        texto_pico = f"{max(picos_validos):.0f} km/h" if picos_validos else "Sin dato"

        fila_resumen = [[
            Paragraph(f"<b>Total de excesos:</b><br/>{total_eventos} evento(s) en {total_vehiculos} vehículo(s)", estilo_resumen_texto),
            Paragraph(f"<b>Vehículos más frecuentes:</b><br/>{texto_top}", estilo_resumen_texto),
            Paragraph(f"<b>Velocidad pico más alta registrada:</b><br/>{texto_pico}", estilo_resumen_texto),
        ]]
        tabla_resumen_titulo = Table([[Paragraph("Resumen del Turno", estilo_resumen_titulo)]], colWidths=[25 * cm])
        tabla_resumen_titulo.setStyle(TableStyle([
            ('LEFTPADDING', (0, 0), (-1, -1), 14), ('TOPPADDING', (0, 0), (-1, -1), 12), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
        ]))
        tabla_resumen_cuerpo = Table([fila_resumen[0]], colWidths=[8.3 * cm, 8.3 * cm, 8.4 * cm])
        tabla_resumen_cuerpo.setStyle(TableStyle([
            ('LEFTPADDING', (0, 0), (0, 0), 14), ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 14),
        ]))
        resumen_envoltorio = Table([[tabla_resumen_titulo], [tabla_resumen_cuerpo]], colWidths=[25 * cm])
        resumen_envoltorio.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.white),
            ('ROUNDEDCORNERS', [8, 8, 8, 8]),
            ('LINEBEFORE', (0, 0), (0, -1), 3, COLOR_RESUMEN_BORDE_PDF),
            ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
            ('LEFTPADDING', (0, 0), (-1, -1), 0), ('RIGHTPADDING', (0, 0), (-1, -1), 0),
        ]))
        elementos.append(resumen_envoltorio)
        elementos.append(Spacer(1, 0.4 * cm))

        # --- Detalle cuantificable por vehiculo (TODOS, no solo el top 3 del
        # resumen) -- pedido explicito del usuario 2026-08-27 despues de validar
        # el PDF, para poder comparar la flota completa de un vistazo antes de
        # entrar al detalle evento por evento de cada tarjeta. ---
        filas_reporte.sort(key=lambda f: (-len(f['eventos']), f['movil']))
        datos_tabla_vehiculos = [['Vehículo', 'Marca', 'N° Eventos', 'Duración total', 'Velocidad pico', f'Exceso máx. sobre {UMBRAL_VELOCIDAD_KMH} km/h']]
        for f in filas_reporte:
            dur_total = f['duracion_total_seg']
            texto_dur_total = f"{dur_total / 60:.1f} min" if dur_total >= 60 else f"{dur_total:.0f} seg"
            pico_max = f['velocidad_pico_max']
            texto_pico_max = f"{pico_max:.0f} km/h" if pico_max is not None else "Sin dato"
            texto_exceso_max = f"+{pico_max - UMBRAL_VELOCIDAD_KMH:.0f} km/h" if pico_max is not None else "—"
            datos_tabla_vehiculos.append([
                Paragraph(f['movil'], estilo_celda),
                Paragraph(f['marca'], estilo_celda),
                Paragraph(str(len(f['eventos'])), estilo_dato),
                Paragraph(texto_dur_total, estilo_dato),
                Paragraph(texto_pico_max, estilo_dato),
                Paragraph(texto_exceso_max, estilo_dato),
            ])

        tabla_titulo_vehiculos = Table([[Paragraph("Detalle por Vehículo", estilo_resumen_titulo)]], colWidths=[25 * cm])
        tabla_titulo_vehiculos.setStyle(TableStyle([
            ('LEFTPADDING', (0, 0), (-1, -1), 0), ('TOPPADDING', (0, 0), (-1, -1), 0), ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ]))
        elementos.append(tabla_titulo_vehiculos)

        tabla_vehiculos = Table(
            datos_tabla_vehiculos,
            colWidths=[4.5 * cm, 5 * cm, 3 * cm, 4 * cm, 4 * cm, 4.5 * cm], repeatRows=1
        )
        tabla_vehiculos.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.white),
            ('BACKGROUND', (0, 0), (-1, 0), COLOR_VEHICULO_HEADER_PDF),
            ('ROUNDEDCORNERS', [8, 8, 8, 8]),
            ('TEXTCOLOR', (0, 0), (-1, 0), COLOR_TEXTO_OSCURO_PDF),
            ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
            ('FONTSIZE', (0, 0), (-1, 0), 8),
            ('FONTSIZE', (0, 1), (-1, -1), 8.5),
            ('LINEBELOW', (0, 1), (-1, -1), 0.5, colors.HexColor('#EEF0F3')),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING', (0, 0), (-1, -1), 7), ('BOTTOMPADDING', (0, 0), (-1, -1), 7),
            ('LEFTPADDING', (0, 0), (-1, -1), 10),
        ]))
        elementos.append(tabla_vehiculos)
        elementos.append(Spacer(1, 0.5 * cm))

        # --- Una tarjeta por vehiculo, mas eventos primero ---
        for f in filas_reporte:
            encabezado_veh = Table(
                [[
                    Paragraph(f"Placa: {f['movil']}", estilo_movil),
                    Paragraph(f"{f['marca']} | {len(f['eventos'])} exceso(s) en el turno", estilo_movil_detalle),
                ]],
                colWidths=[14 * cm, 11 * cm]
            )
            encabezado_veh.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, -1), COLOR_VEHICULO_HEADER_PDF),
                ('ROUNDEDCORNERS', [8, 8, 8, 8]),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('LEFTPADDING', (0, 0), (0, 0), 12), ('RIGHTPADDING', (1, 0), (1, 0), 12),
                ('TOPPADDING', (0, 0), (-1, -1), 8), ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
            ]))
            elementos.append(encabezado_veh)
            elementos.append(Spacer(1, 0.15 * cm))

            datos_tabla = [['Hora', 'Duración sostenida', 'Velocidad pico', f'Exceso sobre {UMBRAL_VELOCIDAD_KMH} km/h']]
            for e in f['eventos']:
                hora = e['activeFrom'].tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
                pico = e.get('velocidad_pico')
                texto_pico = f"{pico:.0f} km/h" if pico is not None else "Sin dato"
                texto_exceso = f"+{pico - UMBRAL_VELOCIDAD_KMH:.0f} km/h" if pico is not None else "—"
                datos_tabla.append([
                    Paragraph(hora, estilo_celda),
                    Paragraph(f"{e['duracion_seg']:.0f} seg", estilo_celda),
                    Paragraph(texto_pico, estilo_dato),
                    Paragraph(texto_exceso, estilo_dato),
                ])

            tabla = Table(datos_tabla, colWidths=[6.5 * cm, 6 * cm, 6 * cm, 6.5 * cm], repeatRows=1)
            tabla.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, 0), colors.white),
                ('TEXTCOLOR', (0, 0), (-1, 0), COLOR_TEXTO_GRIS_PDF),
                ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
                ('FONTSIZE', (0, 0), (-1, 0), 7.5),
                ('LINEBELOW', (0, 0), (-1, 0), 0.75, colors.HexColor('#D1D5DB')),
                ('FONTSIZE', (0, 1), (-1, -1), 8.5),
                ('LINEBELOW', (0, 1), (-1, -1), 0.5, colors.HexColor('#EEF0F3')),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 7), ('BOTTOMPADDING', (0, 0), (-1, -1), 7),
            ]))
            elementos.append(tabla)
            elementos.append(Spacer(1, 0.35 * cm))

    doc = SimpleDocTemplate(
        ruta_salida, pagesize=landscape(letter),
        leftMargin=1 * cm, rightMargin=1 * cm, topMargin=1 * cm, bottomMargin=1 * cm,
    )
    doc.build(elementos, onFirstPage=_fondo_pagina_reporte, onLaterPages=_fondo_pagina_reporte)
    return len(candidatos)


def _enviar_reporte_velocidad_completo(api, desde_local, hasta_local, nombre_archivo, caption):
    """Genera y manda el PDF de excesos de velocidad del turno [desde_local, hasta_local).
    Siempre se manda, incluso sin eventos -- mismo criterio que el reporte de fallas
    (el supervisor espera un documento cada turno, silencio no es una opcion)."""
    ruta_pdf = None
    try:
        ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
        n_eventos = generar_pdf_reporte_velocidad(api, ruta_pdf, desde_local, hasta_local)
        for chat_id in _chat_ids_destino():
            _enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, caption)
        print(f"{caption}: PDF enviado ({n_eventos} excesos de velocidad).")
    except Exception as e:
        print(f"*** No se pudo generar/enviar el PDF de velocidad ({caption}): {e} ***")
    finally:
        if ruta_pdf and os.path.exists(ruta_pdf):
            os.remove(ruta_pdf)


def _enviar_documento_telegram(chat_id, ruta_archivo, nombre_archivo, caption=None):
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    try:
        with open(ruta_archivo, 'rb') as f:
            resp = requests.post(
                f"https://api.telegram.org/bot{token}/sendDocument",
                data={"chat_id": chat_id, "caption": caption or ""},
                files={"document": (nombre_archivo, f, "application/pdf")},
                timeout=60,
            )
    except requests.RequestException as e:
        print(f"*** Error de red enviando documento a Telegram (chat_id={chat_id}): {e} ***")
        return False
    if not resp.ok:
        print(f"*** Error enviando documento a Telegram (chat_id={chat_id}): {resp.status_code} {resp.text} ***")
    return resp.ok


# ---------------------------------------------------------------------------
# Seguimiento urgente de vehiculos puntuales (comandos /seguir, /dejarseguir,
# /seguimiento -- ver responder_mensajes_nuevos). A diferencia de las alertas
# generales (que ya cubren TODA la flota de CIUDAD_FILTRO), esto es para
# destacar un vehiculo concreto que alguien eligio seguir de cerca: cualquier
# falla nueva (con PDF, mismo diseño que /reporte pero filtrado a ese
# vehiculo), sobre-revolucion con PTO o DPF pendiente se avisa marcada como
# seguimiento urgente, a todos los suscriptores. Usa sus propias claves de "ya
# notificado" (separadas de las generales) para poder mandar el PDF destacado
# de un vehiculo aunque la alerta de texto general de esa misma falla ya se
# haya mandado antes.
# ---------------------------------------------------------------------------

def revisar_seguimiento(api, estado, activas, devices, dic_diag, dic_fm, mapa_grupos):
    """activas/devices/dic_diag/dic_fm/mapa_grupos: mismo resultado de
    _obtener_fallas_activas ya calculado en main() para revisar_fallas_activas --
    se reutiliza en vez de volver a pedirlo, ver nota en revisar_fallas_activas."""
    seguidos = estado.get('vehiculos_seguimiento', [])
    if not seguidos:
        return
    ids_seguidos = {v['device_id'] for v in seguidos}
    nombres_por_id = {v['device_id']: v['nombre'] for v in seguidos}

    # --- Fallas activas (cualquier criticidad) -> PDF destacado por vehiculo ---
    # OJO: el resto de esta seccion corre siempre, incluso si 'activas' (la flota
    # entera) viene vacia -- si se salteara con un 'if not activas.empty', un
    # vehiculo cuya ultima falla se acaba de resolver nunca soltaria su foto vieja
    # (ver mas abajo), y al reaparecer esa falla no se detectaria como nueva.
    activas_seguidas = activas[activas['id_camion'].isin(ids_seguidos)] if not activas.empty else activas
    notificadas_prev = set(estado.get('seguimiento_fallas_notificadas', []))
    claves_activas_por_vehiculo = {}
    for _, row in activas_seguidas.iterrows():
        clave = f"{row['id_camion']}|{row['diag_id']}|{row['fm_id']}"
        claves_activas_por_vehiculo.setdefault(row['id_camion'], set()).add(clave)

    # 'seguimiento_fallas_notificadas' es una FOTO de lo que estaba activo en la
    # ultima corrida (no una lista que solo crece) -- si no, un codigo que se
    # resuelve y vuelve a aparecer dias despues quedaria silenciado para
    # siempre, porque su clave (vehiculo+diagnostico+modo de falla) ya habia
    # quedado marcada como "avisada" una vez y nunca se soltaba (a pedido del
    # usuario, 2026-09-03: "si se quitan y vuelven a salir, ¿me los muestra?").
    # Por vehiculo: "nuevo" = esta activo ahora Y no estaba en la foto anterior
    # -- cubre tanto un codigo realmente nuevo como uno que ya se habia resuelto
    # y reaparecio. Solo se actualiza la foto de un vehiculo si no habia nada
    # nuevo que avisar, o si lo nuevo se pudo mandar con exito -- si el envio
    # falla, se deja la foto vieja para reintentar en la proxima corrida.
    notificadas_actualizado = set(notificadas_prev)
    for id_veh in ids_seguidos:
        prefijo = f"{id_veh}|"
        activas_veh = claves_activas_por_vehiculo.get(id_veh, set())
        prev_veh = {c for c in notificadas_prev if c.startswith(prefijo)}
        nuevas_veh = activas_veh - prev_veh
        if not nuevas_veh:
            notificadas_actualizado = (notificadas_actualizado - prev_veh) | activas_veh
            continue

        nombre_veh = nombres_por_id.get(id_veh, id_veh)
        ruta_pdf = None
        try:
            ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
            generar_pdf_reporte_fallas(
                api, ruta_pdf, dispositivos_filtro={id_veh},
                titulo=f"Seguimiento urgente: {nombre_veh}",
                datos_precomputados=(activas, devices, dic_diag, dic_fm, mapa_grupos),
            )
            nombre_archivo = f"seguimiento_{nombre_veh}_{datetime.now(ZONA_BOGOTA).strftime('%Y%m%d_%H%M')}.pdf"
            enviado_a_alguno = False
            for chat_id in _chat_ids_destino():
                if _enviar_documento_telegram(
                    chat_id, ruta_pdf, nombre_archivo,
                    f"🎯🚨 SEGUIMIENTO URGENTE -- {nombre_veh} tiene falla(s) nueva(s)",
                ):
                    enviado_a_alguno = True
            if enviado_a_alguno:
                notificadas_actualizado = (notificadas_actualizado - prev_veh) | activas_veh
                print(f"Seguimiento: PDF de fallas enviado para {nombre_veh}")
            else:
                print(f"*** Seguimiento: el PDF de {nombre_veh} no le llego a NINGUN suscriptor -- se reintenta la proxima corrida. ***")
        except Exception as e:
            print(f"*** Seguimiento: no se pudo generar/enviar el PDF de fallas de {nombre_veh} (se reintenta la proxima corrida): {e} ***")
        finally:
            if ruta_pdf and os.path.exists(ruta_pdf):
                os.remove(ruta_pdf)

    estado['seguimiento_fallas_notificadas'] = list(notificadas_actualizado)

    # --- Sobre-revolucion con PTO (1300 RPM), solo vehiculos seguidos ---
    try:
        f_fin = datetime.now(timezone.utc)
        f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
        candidatos = _obtener_eventos_regla(
            api, NOMBRE_REGLA_PTO, f_inicio, f_fin,
            duracion_minima_seg=DURACION_MINIMA_PTO_SEG, requiere_pto_cercano=True,
        )
    except Exception as e:
        print(f"*** Seguimiento: no se pudo revisar sobre-revolucion: {e} ***")
        candidatos = []

    # CAMBIO: antes este bloque no traia rpm_pico ni aplicaba el umbral propio de
    # Mercedes (1500 RPM) -- un Mercedes seguido podia disparar la alerta urgente
    # con solo 1300 RPM mientras la alerta normal y el resumen ya lo filtraban,
    # inconsistente entre features. Mismo filtro que usan esas dos.
    _agregar_rpm_pico(api, candidatos)
    candidatos = _filtrar_por_umbral_mercedes(candidatos, devices, mapa_grupos)

    notificados_prev_rpm = set(estado.get('seguimiento_revolucion_notificados', []))
    claves_nuevas_rpm = []
    for c in candidatos:
        if c['id_veh'] not in ids_seguidos or c['clave'] in notificados_prev_rpm:
            continue
        nombre_veh = nombres_por_id.get(c['id_veh'], c['id_veh'])
        hora_local = c['activeFrom'].tz_convert(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
        texto = (
            f"🎯🏎️ SEGUIMIENTO URGENTE -- SOBRE-REVOLUCIÓN CON PTO\n"
            f"Vehículo: {nombre_veh}\n"
            f"Hora: {hora_local}\n"
            f"Duración: {c['duracion_seg']:.0f} segundos sostenidos"
        )
        if enviar_telegram(texto):
            claves_nuevas_rpm.append(c['clave'])
    estado['seguimiento_revolucion_notificados'] = list(notificados_prev_rpm | set(claves_nuevas_rpm))

    # --- Regeneracion DPF pendiente, solo vehiculos seguidos (la deteccion misma
    # solo aplica a compactadores dobles de Bogota Intl/Foton, ver
    # vehiculos_compactadores_bogota_con_dpf -- un vehiculo seguido fuera de ese
    # subconjunto simplemente no genera candidatos aca) ---
    try:
        f_fin = datetime.now(timezone.utc)
        f_inicio = f_fin - timedelta(hours=VENTANA_REVISION_HORAS)
        pendientes = detectar_regeneracion_pendiente(api, devices, mapa_grupos, f_inicio, f_fin)
    except Exception as e:
        print(f"*** Seguimiento: no se pudo revisar DPF pendiente: {e} ***")
        pendientes = []

    notificados_prev_dpf = set(estado.get('seguimiento_dpf_notificados', []))
    claves_nuevas_dpf = []
    for p in pendientes:
        if p['id_veh'] not in ids_seguidos:
            continue
        clave = f"{p['id_veh']}|{p['lampara_desde'].isoformat()}"
        if clave in notificados_prev_dpf:
            continue
        nombre_veh = nombres_por_id.get(p['id_veh'], p['id_veh'])
        hora_local = p['lampara_desde'].astimezone(ZONA_BOGOTA).strftime('%d/%m/%Y %H:%M:%S')
        texto = (
            f"🎯🛑 SEGUIMIENTO URGENTE -- REGENERACIÓN DPF PENDIENTE\n"
            f"Vehículo: {nombre_veh}\n"
            f"Testigo encendido desde: {hora_local}\n"
            f"Lleva {p['minutos_transcurridos']:.0f} minutos sin regenerar (ni automática ni manual)."
        )
        if enviar_telegram(texto):
            claves_nuevas_dpf.append(clave)
    estado['seguimiento_dpf_notificados'] = list(notificados_prev_dpf | set(claves_nuevas_dpf))


# ---------------------------------------------------------------------------
# Reporte PDF automatico de fin de turno (R1/R2/R3)
# ---------------------------------------------------------------------------

HORAS_INICIO_TURNO = [5, 13, 21]  # R1, R2, R3 -- mismo criterio que clasificar_turno en app.py
MAX_TURNOS_CONSOLIDAR = 3  # si el bot estuvo detenido mucho tiempo, no manda un PDF
# por cada turno perdido de golpe -- avisa una vez del hueco y retoma desde los
# ultimos turnos recientes (3 turnos = 24h).


def _limites_turno(momento_local):
    """Devuelve (nombre, inicio, fin) del turno (R1/R2/R3) que contiene momento_local.
    R3 cruza medianoche (21h a 5h del dia siguiente), asi que se arman los bloques de
    hoy Y de ayer antes de buscar cual contiene el momento dado."""
    dia_base = momento_local.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset_dias in (-1, 0):
        base = dia_base + timedelta(days=offset_dias)
        for i, hora in enumerate(HORAS_INICIO_TURNO):
            inicio = base.replace(hour=hora)
            fin = inicio + timedelta(hours=8)
            if inicio <= momento_local < fin:
                return f"R{i + 1}", inicio, fin
    raise ValueError(f"No se pudo determinar el turno para {momento_local}")  # no deberia pasar


def _filtrar_fallas_persistentes(api, desde):
    """Fallas activas AHORA que ya estaban activas antes de 'desde' y siguen sin
    resolver -- devuelve la misma tupla que _obtener_fallas_activas (activas ya
    filtradas, devices, dic_diag, dic_fm, mapa_grupos), lista para pasarla como
    datos_precomputados a generar_pdf_reporte_fallas."""
    activas, devices, dic_diag, dic_fm, mapa_grupos = _obtener_fallas_activas(api)
    if not activas.empty:
        desde_utc = desde.astimezone(timezone.utc)
        activas = activas[activas['dateTime'] < desde_utc]
    return activas, devices, dic_diag, dic_fm, mapa_grupos


def _enviar_reporte_fallas(api, desde_local, etiqueta_persistentes):
    """Genera y manda un PDF (mismo diseño/generador que el resto de reportes de
    fallas -- ver generar_pdf_reporte_fallas) con las fallas que ya estaban activas
    antes de desde_local y siguen sin resolver ahora -- silencio si no hay ninguna.
    Antes esto se mandaba como texto plano; a pedido del usuario (2026-09-02, "que
    llegue en PDF como la estructura que estamos manejando") pasa a usar el mismo
    formato que /reporte, el seguimiento urgente y las fallas nuevas de cada
    corrida del cron."""
    ruta_pdf = None
    try:
        persistentes, devices, dic_diag, dic_fm, mapa_grupos = _filtrar_fallas_persistentes(api, desde_local)
        if persistentes.empty:
            print(f"Persistentes ({etiqueta_persistentes}): ninguna, no se manda nada.")
            return
        ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
        n_fallas = generar_pdf_reporte_fallas(
            api, ruta_pdf, titulo="Fallas Persistentes Sin Resolver",
            datos_precomputados=(persistentes, devices, dic_diag, dic_fm, mapa_grupos),
        )
        nombre_archivo = f"fallas_persistentes_{datetime.now(ZONA_BOGOTA).strftime('%Y%m%d_%H%M')}.pdf"
        caption = f"⏳ Fallas persistentes sin resolver ({etiqueta_persistentes}) — {n_fallas} código(s)"
        for chat_id in _chat_ids_destino():
            _enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, caption)
        print(f"Persistentes ({etiqueta_persistentes}): PDF enviado ({n_fallas} fallas).")
    except Exception as e:
        print(f"*** No se pudo generar/enviar el PDF de persistentes ({etiqueta_persistentes}): {e} ***")
    finally:
        if ruta_pdf and os.path.exists(ruta_pdf):
            os.remove(ruta_pdf)


def _enviar_reporte_fallas_completo(api, nombre_archivo, caption):
    """Genera y manda el PDF con TODAS las fallas activas ahora mismo (no solo
    las nuevas de una ventana) -- pensado para el reporte de fin de turno, que
    el supervisor recibe/imprime para hacer su debido proceso y necesita el
    panorama completo, no solo lo que cambio en las ultimas 8 horas. A
    diferencia de _enviar_reporte_fallas, este SIEMPRE se manda, incluso si no
    hay fallas activas (el PDF mismo dice "No hay fallas activas") -- el
    supervisor espera un documento cada turno, silencio no es una opcion aca."""
    ruta_pdf = None
    try:
        ruta_pdf = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False).name
        n_fallas = generar_pdf_reporte_fallas(api, ruta_pdf)
        for chat_id in _chat_ids_destino():
            _enviar_documento_telegram(chat_id, ruta_pdf, nombre_archivo, caption)
        print(f"{caption}: PDF enviado ({n_fallas} fallas activas).")
    except Exception as e:
        print(f"*** No se pudo generar/enviar el PDF ({caption}): {e} ***")
    finally:
        if ruta_pdf and os.path.exists(ruta_pdf):
            os.remove(ruta_pdf)


def enviar_resumenes_por_turno(api, estado):
    """Manda un PDF cada vez que se completa un turno (R1 termina 13h, R2 21h, R3 5h
    del dia siguiente) con el listado COMPLETO de fallas activas (cualquier
    criticidad, no solo las nuevas del turno) -- pensado para que el supervisor
    lo reciba/imprima en cada cambio de turno y tenga el panorama entero para
    su debido proceso. Siempre se manda, incluso si no hay fallas activas.
    Mismo patron de deteccion por comparacion de tiempos que
    enviar_resumenes_por_hora, para no depender de que el cron corra justo en
    el corte del turno."""
    ahora_local = datetime.now(ZONA_BOGOTA)
    _, inicio_turno_actual, _ = _limites_turno(ahora_local)

    ultimo_str = estado.get('ultimo_turno_fin')
    if not ultimo_str:
        # Primera vez que corre esta funcion -- no hay un turno de referencia previo
        # confiable, asi que solo se marca el punto de partida sin mandar nada.
        estado['ultimo_turno_fin'] = inicio_turno_actual.isoformat()
        return

    try:
        ultimo_turno_fin = datetime.fromisoformat(ultimo_str)
    except ValueError:
        estado['ultimo_turno_fin'] = inicio_turno_actual.isoformat()
        return

    if ultimo_turno_fin >= inicio_turno_actual:
        return  # el turno actual todavia no termina

    turnos_pendientes = int((inicio_turno_actual - ultimo_turno_fin).total_seconds() // (8 * 3600))
    if turnos_pendientes > MAX_TURNOS_CONSOLIDAR:
        enviar_telegram(
            f"⚠️ El reporte de fin de turno estuvo detenido ~{turnos_pendientes} turnos "
            f"(desde las {ultimo_turno_fin.strftime('%H:%M del %d/%m')}). Se retoma desde "
            f"los ultimos {MAX_TURNOS_CONSOLIDAR}."
        )
        ultimo_turno_fin = inicio_turno_actual - timedelta(hours=8 * MAX_TURNOS_CONSOLIDAR)

    while ultimo_turno_fin < inicio_turno_actual:
        nombre_turno, inicio_turno, fin_turno = _limites_turno(ultimo_turno_fin)
        ultimo_turno_fin = fin_turno
        estado['ultimo_turno_fin'] = ultimo_turno_fin.isoformat()

    if PDF_FALLAS_RESUMENES:
        nombre_archivo = f"reporte_{nombre_turno}_{fin_turno.strftime('%Y%m%d')}.pdf"
        caption = f"📄 Fallas activas — turno {nombre_turno} ({inicio_turno.strftime('%H:%M')}-{fin_turno.strftime('%H:%M')})"
        _enviar_reporte_fallas_completo(api, nombre_archivo, caption)

    if REPORTE_VELOCIDAD:
        nombre_archivo_vel = f"velocidad_{nombre_turno}_{fin_turno.strftime('%Y%m%d')}.pdf"
        caption_vel = f"🚨 Excesos de velocidad — turno {nombre_turno} ({inicio_turno.strftime('%H:%M')}-{fin_turno.strftime('%H:%M')})"
        _enviar_reporte_velocidad_completo(api, inicio_turno, fin_turno, nombre_archivo_vel, caption_vel)


# ---------------------------------------------------------------------------
# Resumen consolidado por hora (ademas de las alertas individuales de arriba)
# ---------------------------------------------------------------------------

MAX_HORAS_CONSOLIDAR = 6  # si el bot estuvo mucho tiempo sin correr, no se manda un
# mensaje por cada hora perdida (serian decenas de mensajes de golpe) -- se avisa una
# vez del hueco y se retoma desde las ultimas horas recientes.

LIMITE_TELEGRAM = 3500  # margen bajo el limite real de la API de Telegram (4096
# caracteres) -- con muchas fallas ALTA activas el resumen puede superarlo facil.

TOP_N_RESUMEN = 8  # cuantos vehiculos se listan en detalle por seccion antes de
# resumir el resto en una sola linea -- la regla de PTO sola puede generar 15-20
# eventos/hora, listar cada uno hacia el mensaje larguisimo e ilegible.


def _enviar_por_partes(lineas):
    """Manda una lista de lineas como uno o mas mensajes de Telegram, partiendo en
    varios si hace falta para no pasarse del limite de caracteres de la API. Nunca
    corta una linea a la mitad."""
    partes = []
    buffer = ""
    for linea in lineas:
        candidato = f"{buffer}\n{linea}" if buffer else linea
        if len(candidato) > LIMITE_TELEGRAM and buffer:
            partes.append(buffer)
            buffer = linea
        else:
            buffer = candidato
    if buffer:
        partes.append(buffer)

    ok = True
    total = len(partes)
    for i, parte in enumerate(partes, 1):
        prefijo = f"(parte {i}/{total})\n" if total > 1 else ""
        ok = enviar_telegram(prefijo + parte) and ok
    return ok


ID_DIAGNOSTICO_RPM_MOTOR = 'aW3Nmy-ktfEuvrdkya4z0yg'  # Engine Speed (RPM) -- mismo id que usa app.py
VENTANA_RPM_SEGUNDOS = 30  # margen alrededor del evento para capturar el pico real
# (el ExceptionEvent marca cuando la condicion se sostuvo, pero el pico de RPM puede
# caer un poco antes/despues del activeFrom/activeTo exactos), igual que app.py.


def _agregar_rpm_pico(api, eventos_candidatos, ventana_segundos=VENTANA_RPM_SEGUNDOS):
    """Agrega 'rpm_pico' (float o None) a cada evento (dict con id_veh, activeFrom,
    activeTo), consultando StatusData del diagnostico de RPM en +/-ventana_segundos.
    Si falla la consulta, deja rpm_pico=None en todos en vez de frenar el resumen."""
    if not eventos_candidatos:
        return eventos_candidatos

    vehiculos = list({e['id_veh'] for e in eventos_candidatos})
    desde_global = min(e['activeFrom'] for e in eventos_candidatos) - timedelta(seconds=ventana_segundos)
    hasta_global = max(e['activeTo'] for e in eventos_candidatos) + timedelta(seconds=ventana_segundos)

    llamadas = [
        ('Get', {
            'typeName': 'StatusData',
            'search': {
                'diagnosticSearch': {'id': ID_DIAGNOSTICO_RPM_MOTOR},
                'deviceSearch': {'id': id_veh},
                'fromDate': desde_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
                'toDate': hasta_global.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
            }
        })
        for id_veh in vehiculos
    ]
    try:
        resultados = api.multi_call(llamadas)
    except Exception as e:
        print(f"*** No se pudo consultar RPM para el resumen de sobre-revolucion: {e} ***")
        for ev in eventos_candidatos:
            ev['rpm_pico'] = None
        return eventos_candidatos

    lecturas_por_vehiculo = {}
    for id_veh, lecturas in zip(vehiculos, resultados):
        puntos = []
        for l in (lecturas or []):
            try:
                puntos.append((pd.to_datetime(l['dateTime']), float(l.get('data'))))
            except (TypeError, ValueError):
                continue
        lecturas_por_vehiculo[id_veh] = puntos

    for e in eventos_candidatos:
        desde = e['activeFrom'] - timedelta(seconds=ventana_segundos)
        hasta = e['activeTo'] + timedelta(seconds=ventana_segundos)
        valores = [v for (t, v) in lecturas_por_vehiculo.get(e['id_veh'], []) if desde <= t <= hasta]
        e['rpm_pico'] = max(valores) if valores else None

    return eventos_candidatos


def _filtrar_por_umbral_mercedes(eventos_candidatos, devices, mapa_grupos):
    """Filtro de marca aplicado DESPUES de que la regla de Geotab ya disparo el
    candidato a 1300 RPM (la regla sigue igual para todos -- no se toco en Geotab,
    a proposito, ver conversacion 2026-09-12/14): para Mercedes (motor OM926) se
    exige que el pico real de RPM llegue a UMBRAL_RPM_MERCEDES_PTO antes de
    notificar; las demas marcas pasan sin cambios con el umbral de 1300 de siempre.

    Requiere que cada candidato ya tenga 'rpm_pico' (ver _agregar_rpm_pico) --
    si la consulta de RPM fallo y rpm_pico quedo en None, NO se suprime (mismo
    criterio de "fallar abierto" que el resto del pipeline: mejor una alerta de
    mas por un pico que no se pudo confirmar, que perder una real por un hueco
    de datos)."""
    filtrados = []
    for e in eventos_candidatos:
        vehiculo = devices.get(e['id_veh'], {})
        marca = (resolver_marca(vehiculo.get('groups'), mapa_grupos) or '').lower()
        if 'mercedes' in marca and e.get('rpm_pico') is not None and e['rpm_pico'] < UMBRAL_RPM_MERCEDES_PTO:
            continue  # Mercedes por debajo de su umbral propio -- se descarta, no se notifica
        filtrados.append(e)
    return filtrados


def _resumen_eventos_revolucion_hora(api, devices, mapa_grupos, inicio_utc, fin_utc):
    """Eventos de SOBRE REVOLUCIÓN CON PTO (unica regla que interesa por ahora; la de
    L9/X12 mide algo distinto -- RPM alto en recorrido, sin exigir vehiculo detenido --
    y se dejo fuera, igual que en las alertas individuales y en el tablero) con
    activeFrom dentro de [inicio_utc, fin_utc). Se recalcula siempre desde los
    ExceptionEvent de Geotab -- no depende de que claves ya se notificaron
    individualmente."""
    candidatos = _obtener_eventos_regla(
        api, NOMBRE_REGLA_PTO, inicio_utc, fin_utc, DURACION_MINIMA_PTO_SEG, requiere_pto_cercano=True
    )
    _agregar_rpm_pico(api, candidatos)
    candidatos = _filtrar_por_umbral_mercedes(candidatos, devices, mapa_grupos)
    filas = []
    for c in candidatos:
        vehiculo = devices.get(c['id_veh'], {})
        ciudad, _ = resolver_ciudad_tipologia(vehiculo.get('groups'), mapa_grupos)
        if CIUDAD_FILTRO and ciudad != CIUDAD_FILTRO:
            continue
        marca = resolver_marca(vehiculo.get('groups'), mapa_grupos)
        filas.append({
            'nombre_veh': vehiculo.get('name', c['id_veh']),
            'ciudad': ciudad,
            'marca': marca or '1300 RPM',
            'hora_local': c['activeFrom'].tz_convert(ZONA_BOGOTA).strftime('%H:%M:%S'),
            'duracion_seg': c['duracion_seg'],
            'rpm_pico': c.get('rpm_pico'),
        })
    filas.sort(key=lambda f: f['hora_local'])
    return filas


def _agrupar_por_ciudad(items, clave_ciudad=lambda x: x['ciudad']):
    """Agrupa una lista en un dict {ciudad: [items]}, ordenado por cantidad de items
    descendente y con 'Sin ciudad asignada' siempre al final (si aparece)."""
    grupos = {}
    for item in items:
        grupos.setdefault(clave_ciudad(item), []).append(item)
    ciudades = [c for c in grupos if c != 'Sin ciudad asignada']
    ciudades.sort(key=lambda c: -len(grupos[c]))
    if 'Sin ciudad asignada' in grupos:
        ciudades.append('Sin ciudad asignada')
    return [(c, grupos[c]) for c in ciudades]


def _construir_resumen_revolucion_hora(api, inicio_local, fin_local):
    """Resumen de texto de sobre-revolucion con PTO de la hora [inicio_local, fin_local).
    Las fallas NO van aca -- desde que se ampliaron a cualquier criticidad (no solo
    ALTA) el texto se volvia largo y dificil de leer rapido en el celular; van en un
    PDF aparte (ver _enviar_reporte_fallas), con el mismo agrupado por
    ciudad/criticidad/sistema que ya usa /reporte y el reporte de turno."""
    devices = {d['id']: d for d in api_get_con_reintentos(api, 'Device')}
    mapa_grupos = obtener_mapa_grupos(api)
    inicio_utc = inicio_local.astimezone(timezone.utc)
    fin_utc = fin_local.astimezone(timezone.utc)

    eventos_revolucion = _resumen_eventos_revolucion_hora(api, devices, mapa_grupos, inicio_utc, fin_utc)

    encabezado = f"📊 RESUMEN {inicio_local.strftime('%H:%M')}–{fin_local.strftime('%H:%M')} ({inicio_local.strftime('%d/%m/%Y')})"

    # Organizado por ciudad (no una lista plana) -- con operacion en varias ciudades,
    # revisar todo mezclado obliga a leer la lista entera para encontrar lo propio.
    # Dentro de cada ciudad, agrupado por vehiculo (no una linea por evento) y sin
    # truncar: el usuario necesita el dato completo para poder reaccionar sin el tablero.
    lineas = [encabezado]
    lineas.append(f"\n🏎️ Sobre-revolución con PTO activo en esta hora ({len(eventos_revolucion)} eventos):")
    lineas.append(f"  Regla: {NOMBRE_REGLA_PTO}")
    if eventos_revolucion:
        for ciudad, eventos_ciudad in _agrupar_por_ciudad(eventos_revolucion):
            lineas.append(f"  {ciudad}:")
            por_vehiculo = {}
            for f in eventos_ciudad:
                por_vehiculo.setdefault(f['nombre_veh'], []).append(f)
            for nombre_veh, eventos_veh in sorted(por_vehiculo.items(), key=lambda kv: -len(kv[1])):
                # La marca es la misma para todos los eventos del vehiculo -- va en el
                # encabezado, no repetida en cada linea.
                marca = eventos_veh[0]['marca']
                lineas.append(f"    {nombre_veh} ({marca}, {len(eventos_veh)} evento(s)):")
                for e in sorted(eventos_veh, key=lambda x: x['hora_local']):
                    rpm = f", pico {e['rpm_pico']:.0f} RPM" if e.get('rpm_pico') is not None else ""
                    lineas.append(f"      • {e['hora_local']} — {e['duracion_seg']:.0f}s{rpm}")
    else:
        lineas.append("  Sin eventos en esta hora.")

    return lineas


def enviar_resumenes_por_hora(api, estado):
    """Manda un resumen consolidado por cada hora reloj (Bogota) ya completada desde
    el ultimo resumen enviado. Como el cron de GitHub Actions no corre exactamente
    cada 5 min (puede tardar 20-50 min en la practica), esto se detecta por
    comparacion de horas, no por conteo de corridas -- funciona sin importar cuando
    exactamente caiga cada ejecucion del workflow."""
    ahora_local = datetime.now(ZONA_BOGOTA)
    hora_actual = ahora_local.replace(minute=0, second=0, microsecond=0)

    ultima_str = estado.get('ultima_hora_resumen')
    if not ultima_str:
        # Primera vez que corre esta funcion -- no hay una hora de referencia previa
        # confiable, asi que solo se marca el punto de partida sin mandar nada.
        estado['ultima_hora_resumen'] = hora_actual.isoformat()
        return

    try:
        ultima_hora = datetime.fromisoformat(ultima_str)
    except ValueError:
        estado['ultima_hora_resumen'] = hora_actual.isoformat()
        return

    if ultima_hora >= hora_actual:
        return  # todavia no se completa una hora nueva desde el ultimo resumen

    horas_pendientes = int((hora_actual - ultima_hora).total_seconds() // 3600)
    if horas_pendientes > MAX_HORAS_CONSOLIDAR:
        enviar_telegram(
            f"⚠️ El resumen por hora estuvo detenido ~{horas_pendientes} horas "
            f"(desde las {ultima_hora.strftime('%H:%M del %d/%m')}). Se retoma desde "
            f"las {(hora_actual - timedelta(hours=MAX_HORAS_CONSOLIDAR)).strftime('%H:%M')}."
        )
        ultima_hora = hora_actual - timedelta(hours=MAX_HORAS_CONSOLIDAR)

    while ultima_hora < hora_actual:
        fin_hora = ultima_hora + timedelta(hours=1)
        try:
            if ALERTAS_SOBRE_REVOLUCION:
                lineas_revolucion = _construir_resumen_revolucion_hora(api, ultima_hora, fin_hora)
                _enviar_por_partes(lineas_revolucion)
        except Exception as e:
            print(f"*** Error armando/enviando el resumen de revolucion de {ultima_hora.strftime('%H:%M')}: {e} ***")

        if PDF_FALLAS_RESUMENES:
            _enviar_reporte_fallas(api, ultima_hora, f"antes de las {ultima_hora.strftime('%H:%M')}")

        print(f"Resumen por hora procesado: {ultima_hora.strftime('%H:%M')}-{fin_hora.strftime('%H:%M')}")
        ultima_hora = fin_hora
        estado['ultima_hora_resumen'] = ultima_hora.isoformat()


# ---------------------------------------------------------------------------
# Chip NFC del conductor (2026-11-18): avisar si un vehiculo con lector NFC arranca
# el turno y nadie pasa el chip. Geotab deja el viaje a nombre del ultimo conductor
# que lo paso (ej. el turno de dia), asi que sin este aviso el olvido no se nota.
# Vehiculos con lector = los que tuvieron algun pase de chip (DriverChange tipo
# DriverKey) en los ultimos 30 dias: los nuevos lectores entran solos.
# ---------------------------------------------------------------------------
ALERTA_CHIP_NFC = True
MINUTOS_GRACIA_CHIP = 20        # desde el primer viaje real del turno hasta avisar
MINUTOS_PASE_ANTES_TURNO = 45   # un pase poco antes de las 05:00 / 17:00 cuenta para ese turno
KM_MINIMO_VIAJE_CHIP = 0.5      # movimientos de patio no cuentan como "arranco el turno"


def _turno_de(momento_local):
    """(fecha, 'día'|'noche', inicio) del turno operativo: dia 05-17, noche 17-05 (fechada al dia en que empieza)."""
    base = momento_local.replace(minute=0, second=0, microsecond=0)
    if 5 <= momento_local.hour < 17:
        return momento_local.date(), 'día', base.replace(hour=5)
    inicio = base.replace(hour=17) if momento_local.hour >= 17 else (base - timedelta(days=1)).replace(hour=17)
    return inicio.date(), 'noche', inicio


def revisar_chip_nfc(api, claves_ya_notificadas, ahora_local=None):
    """Devuelve las claves notificadas en esta corrida (solo las que Telegram confirmo)."""
    ahora_local = ahora_local or datetime.now(ZONA_BOGOTA)
    fecha, nombre_turno, inicio = _turno_de(ahora_local)
    ahora_utc = ahora_local.astimezone(timezone.utc)
    pases = [c for c in api_get_con_reintentos(api, 'DriverChange', {'fromDate': (ahora_utc - timedelta(days=30)).isoformat(),
                                                                       'toDate': ahora_utc.isoformat()})
             if c.get('type') == 'DriverKey']
    vehiculos = {(c['device'] or {}).get('id') for c in pases if isinstance(c.get('device'), dict)}
    if not vehiculos:
        return []
    usuarios = {u['id']: f"{u.get('firstName', '')} {u.get('lastName', '')}".strip() for u in api_get_con_reintentos(api, 'User')}
    nombres = {d['id']: d.get('name', d['id']) for d in api_get_con_reintentos(api, 'Device')}
    nuevas = []
    for vid in sorted(vehiculos):
        clave = f"{vid}|{fecha.isoformat()}|{nombre_turno}"
        if clave in claves_ya_notificadas:
            continue
        pases_v = [c for c in pases if (c.get('device') or {}).get('id') == vid]
        desde_pase = (inicio - timedelta(minutes=MINUTOS_PASE_ANTES_TURNO)).astimezone(timezone.utc)
        if any(c['dateTime'] >= desde_pase for c in pases_v):
            continue   # alguien ya paso el chip en este turno
        viajes = [t for t in api_get_con_reintentos(api, 'Trip', {'deviceSearch': {'id': vid}, 'fromDate': inicio.astimezone(timezone.utc).isoformat(),
                                                                  'toDate': ahora_utc.isoformat()})
                  if float(t.get('distance') or 0) >= KM_MINIMO_VIAJE_CHIP]
        if not viajes:
            continue   # no ha salido a operar en este turno
        primero = min(t['start'] for t in viajes)
        if ahora_utc - primero < timedelta(minutes=MINUTOS_GRACIA_CHIP):
            continue
        km = sum(float(t.get('distance') or 0) for t in viajes)
        mismo_turno = [c for c in pases_v if _turno_de(c['dateTime'].astimezone(ZONA_BOGOTA))[1] == nombre_turno]
        conductor = max(mismo_turno, key=lambda c: c['dateTime'])['driver'] if mismo_turno else None
        ultimo = usuarios.get(conductor.get('id') if isinstance(conductor, dict) else conductor)
        texto = (f"🔑 Chip sin pasar — {nombres.get(vid, vid)}\n"
                 f"Arrancó el turno de {nombre_turno} a las {primero.astimezone(ZONA_BOGOTA):%H:%M} ({km:.1f} km) y nadie ha pasado el chip NFC."
                 + (f"\nÚltimo que lo pasó en turno de {nombre_turno}: {ultimo}." if ultimo else '')
                 + "\nMientras no lo pase, Geotab deja los viajes a nombre del conductor anterior.")
        if enviar_telegram(texto):
            nuevas.append(clave)
    return nuevas



REAVISO_ERROR_HORAS = 6   # el bot corre cada ~2 min: un error fijo se recuerda cada 6 h, no en cada corrida


def _avisar_errores(estado, errores):
    """errores: {nombre del aviso: error}. Lo deja en el log de Actions y lo manda a los chats fijos, máx. una vez cada
    REAVISO_ERROR_HORAS por aviso. Antes un aviso que fallaba solo hacía print: podía callarse días sin que nadie lo
    notara. Nunca lanza (corre justo antes de guardar el estado)."""
    try:
        avisados = estado.setdefault('errores_avisados', {})
        ahora = datetime.now(timezone.utc)
        for nombre, e in errores.items():
            print(f"::error::{nombre}: {str(e)[:300]}")
            previo = avisados.get(nombre)
            if previo and ahora - datetime.fromisoformat(previo) < timedelta(hours=REAVISO_ERROR_HORAS):
                continue
            texto = (f"⚠️ Falla interna del bot — {nombre}\n{str(e)[:300]}\n"
                     f"Mientras siga así, ese aviso NO llega. Se recuerda cada {REAVISO_ERROR_HORAS} h.")
            if enviar_telegram(texto, solo_fijos=True):
                avisados[nombre] = ahora.isoformat()
    except Exception as e2:
        print(f"*** No se pudo avisar de los errores del bot: {e2} ***")


def main():
    api = conectar_geotab()
    estado = cargar_estado()
    print(f"Estado cargado: {len(estado['revolucion_notificados'])} eventos de revolucion, "
          f"{len(estado['fallas_activas'])} fallas ya notificadas antes, "
          f"{len(estado['regeneracion_dpf_notificados'])} regeneraciones DPF ya notificadas antes.")
    errores = {}   # aviso -> error de esta corrida; _avisar_errores lo manda a los chats fijos y el workflow sale en rojo
    if estado.pop('_estado_perdido', False):
        errores['Estado del bot'] = ('no se encontró el estado guardado (caché de GitHub): la lista de suscritos por /start, '
                                     'los vehículos en /seguir y los autorizados con /informe quedaron vacíos; hay que volver a escribirlos')

    # Se guarda el estado pase lo que pase (incluso si algo falla a mitad de camino),
    # para no volver a notificar lo que ya se envio en esta misma corrida. Sin esto,
    # una excepcion a mitad de camino deja el estado desactualizado y TODO se vuelve a
    # notificar en la siguiente corrida (5 min despues), y en la siguiente, indefinidamente.
    try:
        responder_mensajes_nuevos(api, estado)
        global _CHAT_IDS_SUSCRITOS
        _CHAT_IDS_SUSCRITOS = estado.get('suscriptores', [])

        if ALERTAS_SOBRE_REVOLUCION:
            claves_revolucion_previas = set(estado['revolucion_notificados'])
            claves_revolucion_nuevas = revisar_sobre_revolucion(api, claves_revolucion_previas)
            estado['revolucion_notificados'] = list(claves_revolucion_previas | set(claves_revolucion_nuevas))

        # Se pide UNA sola vez y se reparte a revisar_fallas_activas y a
        # revisar_seguimiento -- ver nota en revisar_fallas_activas.
        # Aislada: si falla, antes tumbaba todos los avisos de abajo (hollín, umbral, chip, seguimiento).
        try:
            activas, devices_falla, dic_diag, dic_fm, mapa_grupos_falla = _obtener_fallas_activas(api)
        except Exception as e:
            errores['Fallas activas (consulta a Geotab)'] = e
            activas = None

        claves_fallas_previas = set(estado['fallas_activas'])
        if activas is None:
            claves_fallas_actuales = set()   # sin datos esta corrida: no se toca la memoria de "ya vistas"
        elif AVISO_FALLAS_ACTIVAS:
            ultimo_aviso = estado.setdefault('fallas_ultimo_aviso', {})
            claves_fallas_actuales, _ = revisar_fallas_activas(
                api, activas, devices_falla, dic_diag, dic_fm, mapa_grupos_falla, claves_fallas_previas, ultimo_aviso
            )
            # Se olvidan relojes viejos (>3 periodos) para que el estado no crezca sin fin. No se purga por
            # "ya no activa": un código que pulsa a None justo en la corrida reiniciaría su reloj y nunca se re-avisaría.
            limite = datetime.now(timezone.utc) - timedelta(hours=3 * REAVISO_HORAS)
            for clave, previo in list(ultimo_aviso.items()):
                if datetime.fromisoformat(previo) < limite:
                    del ultimo_aviso[clave]
        else:
            # Sin enviar nada: solo se anotan como vistas (ver AVISO_FALLAS_ACTIVAS).
            claves_fallas_actuales = set() if activas.empty else {
                f"{row['id_camion']}|{row['diag_id']}|{row['fm_id']}" for _, row in activas.iterrows()
            }
        # Union, NO reemplazo -- 'fallas_activas' en el estado es memoria de "ya se
        # notifico" (igual que revolucion_notificados), no "lo que esta activo ahora
        # mismo" (eso siempre se recalcula fresco desde Geotab via
        # _obtener_fallas_activas). Muchos diagnosticos pulsan Active -> None -> Active
        # en segundos (ver _obtener_fallas_activas); si se reemplazara por
        # claves_fallas_actuales, una falla que pulsara a 'None' justo cuando corre el
        # cron desaparecia de la memoria y se volvia a notificar como "nueva" la
        # proxima vez que volviera a 'Active', mandando la misma falla una y otra vez.
        estado['fallas_activas'] = list(claves_fallas_previas | claves_fallas_actuales)

        try:
            claves_dpf_previas = set(estado['regeneracion_dpf_notificados'])
            claves_dpf_nuevas = revisar_regeneracion_pendiente(api, claves_dpf_previas)
            estado['regeneracion_dpf_notificados'] = list(claves_dpf_previas | set(claves_dpf_nuevas))
        except Exception as e:
            errores['Regeneración DPF pendiente'] = e

        if ALERTA_REGEN_SEGUIDAS:
            try:
                claves_seg_previas = set(estado.get('regen_seguidas_notificados', []))
                estado['regen_seguidas_notificados'] = list(claves_seg_previas | set(revisar_regeneraciones_seguidas(api, claves_seg_previas)))
            except Exception as e:
                errores['Regeneraciones seguidas'] = e

        if ALERTA_INHIBICION_DPF:
            try:
                claves_inh_previas = set(estado.get('inhibicion_dpf_notificados', []))
                estado['inhibicion_dpf_notificados'] = list(claves_inh_previas | set(revisar_inhibicion_dpf(api, claves_inh_previas)))
            except Exception as e:
                errores['Inhibición DPF desde el interruptor'] = e

        if ALERTA_HOLLIN_PARAR:
            try:
                estado['hollin_parar_activos'] = sorted(revisar_hollin_parar(api, set(estado.get('hollin_parar_activos', []))))
            except Exception as e:
                errores['Hollín: parar el vehículo'] = e

        if ALERTA_UMBRAL_REGEN:
            try:
                estado['umbral_regen'] = revisar_umbral_regeneracion(api, estado.get('umbral_regen') or {})
            except Exception as e:
                errores['Umbral de regeneración'] = e

        if ALERTA_TEMPERATURA_MOTOR:
            claves_temp_previas = set(estado.get('temperatura_motor_notificados', []))
            claves_temp_nuevas = revisar_temperatura_motor(api, claves_temp_previas)
            estado['temperatura_motor_notificados'] = list(claves_temp_previas | set(claves_temp_nuevas))

        if ALERTA_CHIP_NFC:
            try:
                claves_chip_previas = set(estado.get('chip_nfc_notificados', []))
                estado['chip_nfc_notificados'] = list(claves_chip_previas | set(revisar_chip_nfc(api, claves_chip_previas)))
            except Exception as e:
                errores['Chip NFC sin pasar'] = e

        # Con la consulta de fallas caída se salta: con 'activas' vacía el seguimiento creería que todo se resolvió
        # y re-avisaría cada código al volver (su memoria es "lo activo ahora", no "ya avisado").
        if activas is not None:
            try:
                revisar_seguimiento(api, estado, activas, devices_falla, dic_diag, dic_fm, mapa_grupos_falla)
            except Exception as e:
                errores['Seguimiento /seguir'] = e

        ahora_local = datetime.now(ZONA_BOGOTA)
        if ALERTAS_SOBRE_REVOLUCION or PDF_FALLAS_RESUMENES:
            enviar_resumenes_por_hora(api, estado)
        else:
            estado['ultima_hora_resumen'] = ahora_local.replace(minute=0, second=0, microsecond=0).isoformat()
        if PDF_FALLAS_RESUMENES or REPORTE_VELOCIDAD:
            enviar_resumenes_por_turno(api, estado)
        else:
            estado['ultimo_turno_fin'] = _limites_turno(ahora_local)[1].isoformat()
    finally:
        _avisar_errores(estado, errores)
        guardar_estado(estado)
        if os.environ.get('GITHUB_OUTPUT'):   # el último paso del workflow marca la corrida en rojo si hay errores
            with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
                f.write(f"errores={len(errores)}\n")


if __name__ == "__main__":
    main()
