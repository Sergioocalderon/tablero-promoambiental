"""Graba con Kokoro "Dora" (la voz del muro del Centro de Monitoreo) las frases completas de las alarmas de los add-ins
y las empaca en _build_<addin>/vozDora.js, que viaja dentro del zip: el add-in no depende de nada externo.

Cada frase se graba entera (el usuario eligió "Dora completa" el 2026-12-01: en pedazos sonaba cortada), así que lleva
el móvil y el nivel, no el número exacto (ese se ve en pantalla). Un móvil que no esté grabado lo dice la voz del
navegador (Salomé en Edge) hasta volver a correr esto y reconstruir el add-in.

    python grabar_voz_dora.py [carpeta ...]   # sin carpetas: los 4 add-ins; luego construir_addin_velocidad.py y construir_addin_temperatura.py

Necesita: pip install kokoro-onnx lameenc, y los modelos oficiales de kokoro-onnx (model-files-v1.0) en
C:\\Users\\<usuario>\\Voces_kokoro: kokoro-v1.0.int8.onnx y voices-v1.0.bin (115 MB, fuera del repo).
"""
import base64
import hashlib
import json
import pathlib
import re
import sys
from datetime import datetime, timezone

import lameenc
import numpy as np

from geotab_comun import conectar_geotab, grupo_o_ancestro_en, obtener_arbol_grupos, obtener_id

CARPETA_REPO = pathlib.Path(__file__).resolve().parent.parent
VOCES = pathlib.Path.home() / 'Voces_kokoro'
CACHE = VOCES / 'cache_dora'                  # una grabación por texto: volver a correr solo graba lo nuevo
NOMBRE_GRUPO_RAIZ = '*Promoambiental'          # el mismo alcance de los add-ins
VOZ, VELOCIDAD, LANG = 'ef_dora', 1.05, 'es'   # ajustes del muro (wall_tts_engine.py del compañero)
KBPS = 32

UNIDADES = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce',
            'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno',
            'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho',
            'veintinueve']
DECENAS = {3: 'treinta', 4: 'cuarenta', 5: 'cincuenta', 6: 'sesenta', 7: 'setenta', 8: 'ochenta', 9: 'noventa'}


def numero(x):
    """0-299 en palabras."""
    if x >= 200:
        return 'doscientos' + (' ' + numero(x - 200) if x > 200 else '')
    if x >= 100:
        return 'cien' if x == 100 else 'ciento ' + numero(x - 100)
    return UNIDADES[x] if x < 30 else DECENAS[x // 10] + (' y ' + UNIDADES[x % 10] if x % 10 else '')


def par(p):
    return 'cero ' + UNIDADES[int(p[1])] if p[0] == '0' else numero(int(p))


def clave_movil(nombre):
    """Igual que en ui.js: lo que va antes del primer guion o espacio ("1094-LSX408" -> "1094")."""
    return re.split(r'[-\s]', str(nombre).strip())[0].upper()


LETRAS = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ', ['a', 'be', 'ce', 'de', 'e', 'efe', 'ge', 'hache', 'i', 'jota', 'ka', 'ele',
    'eme', 'ene', 'o', 'pe', 'cu', 'erre', 'ese', 'te', 'u', 'uve', 'uve doble', 'equis', 'ye', 'zeta']))


def movil_hablado(clave):
    """Como por radio (igual que movilHablado en ui.js y alertasFallas.js):
    1094 -> "Móvil diez noventa y cuatro", 11004 -> "Móvil once cero cero cuatro",
    TUCAN63 -> "Móvil Tucán sesenta y tres", LSY868 -> "Móvil ele ese ye, ocho seis ocho". Otros: tal cual."""
    if re.fullmatch(r'\d{4}', clave):
        return f'Móvil {par(clave[:2])} {par(clave[2:])}'
    if re.fullmatch(r'\d{5}', clave):
        return f'Móvil {par(clave[:2])} {UNIDADES[int(clave[2])]} {par(clave[3:])}'
    if t := re.fullmatch(r'TUCAN(\d{1,2})', clave):
        return f'Móvil Tucán {numero(int(t.group(1)))}'
    if t := re.fullmatch(r'([A-Z]{3})(\d{3})', clave):
        return f"Móvil {' '.join(LETRAS[l] for l in t.group(1))}, {' '.join(UNIDADES[int(d)] for d in t.group(2))}"
    return f'Móvil {clave}'


# Frases por add-in: clave -> texto. La clave la arma igual el add-in (ver la .parte.js de cada uno).
def frases_velocidad(m):
    return {f'{m}|{n}': f'{movil_hablado(m)}, exceso de velocidad, severidad {s}.'
            for n, s in ((1, 'baja'), (2, 'media'), (3, 'alta'))}


def frases_temperatura(m):
    return {f'{m}|MEDIA': f'{movil_hablado(m)}, temperatura del motor en nivel medio.',
            f'{m}|ALTA': f'{movil_hablado(m)}, temperatura del motor en nivel alto.',
            f'{m}|EVENTO': f'{movil_hablado(m)}, evento de temperatura alta.'}


def frases_fallas(m):
    return {f'{m}|FALLA': f'{movil_hablado(m)}, código nuevo.'}


# Igual que FALLA_HABLADA en _build_alertas_fallas/alertasFallas.js (claves = categorías de CATEGORIAS_SISTEMA).
FALLA_HABLADA = {
    'ABS': 'Falla de frenos a be ese', 'Neumáticos': 'Falla de neumáticos', 'Frenos': 'Falla de frenos',
    'Postratamiento/Escape': 'Falla de postratamiento y escape', 'Motor': 'Falla de motor',
    'Transmisión': 'Falla de transmisión', 'Eje/Suspensión': 'Falla de eje y suspensión', 'Eléctrico': 'Falla eléctrica',
    'HVAC': 'Falla de aire acondicionado', 'Dirección': 'Falla de dirección',
    'Telemática/GPS': 'Falla del equipo de telemática', 'General': 'Falla general',
    'Testigo del tablero': 'Testigo del tablero encendido',
}

def frases_dpf(m):
    return {f'{m}|PROXIMO': f'{movil_hablado(m)}, próximo a regenerar.',
            f'{m}|PARAR': f'Atención. {movil_hablado(m)}, parar el vehículo.',
            f'{m}|MOVIL': f'{movil_hablado(m)}.'}   # cambios de estado (v1.40): "Móvil X." + frase de CAMBIO_DPF


ADDINS = {'_build_velocidad': frases_velocidad, '_build_temperatura': frases_temperatura,
          '_build_alertas_fallas': frases_fallas, '_build_regeneracion_seguimiento': frases_dpf}
# Segunda oración con el número (2026-12-01: el usuario quiere oír la velocidad). Va como oración aparte para que la
# unión caiga en una pausa natural; fuera de este rango la dice la voz del navegador.
EXTRAS = {'_build_velocidad': {f'kmh|{n}': f'Va a {numero(n)} kilómetros por hora.' for n in range(50, 161)},
          '_build_temperatura': {**{f'esta|{n}': f'Está en {numero(n)} grados.' for n in range(60, 151)},
                                 **{f'llego|{n}': f'Llegó a {numero(n)} grados.' for n in range(60, 151)}},
          '_build_alertas_fallas': {f'cat|{c}|{k}': f'{t}, criticidad {k.lower()}.'
                                    for c, t in FALLA_HABLADA.items() for k in ('ALTA', 'MEDIA')},
          '_build_regeneracion_seguimiento': {f'hollin|{n}': f'Hollín en {numero(n)} por ciento.' for n in range(0, 300)}}
def numero_masc(n):   # ante sustantivo masculino: "veintiún / treinta y un"
    return re.sub('veintiuno$', 'veintiún', re.sub(' uno$', ' un', numero(n)))


# Tercera oración de Velocidad (2026-12-03): excesos de la regla que lleva hoy, contando el de ahora (conteoHablado en
# seguimientoVelocidad.parte.js). Más de 150: la dice la voz del navegador.
EXTRAS['_build_velocidad'].update({'hoy|1': 'Es su primer exceso hoy.',
                                   **{f'hoy|{n}': f'Lleva {numero_masc(n)} excesos hoy.' for n in range(2, 151)}})
# Tercera oración "lleva N hoy" en los otros add-ins (2026-12-03): mismo texto que conteoHablado / conteoRegenHablado.
EXTRAS['_build_temperatura'].update({'hoy|1': 'Es su primer evento de temperatura hoy.',
                                     **{f'hoy|{n}': f'Lleva {numero_masc(n)} eventos de temperatura hoy.' for n in range(2, 61)}})
EXTRAS['_build_alertas_fallas'].update({'hoy|1': 'Es su primer código nuevo hoy.',
                                        **{f'hoy|{n}': f'Lleva {numero_masc(n)} códigos nuevos hoy.' for n in range(2, 61)}})
EXTRAS['_build_regeneracion_seguimiento'].update({'hoy|0': 'No ha regenerado hoy.', 'hoy|1': 'Lleva una regeneración hoy.',
                                                  **{f'hoy|{n}': f'Lleva {re.sub("uno$", "una", numero(n))} regeneraciones hoy.' for n in range(2, 31)}})
# Lugar del evento de temperatura (2026-12-02): localidad de Bogotá o municipio. Misma lista y orden que LUGARES_HABLADOS
# en _build_temperatura/seguimientoTemperatura.parte.js (las localidades van antes que "Bogotá" para decir la más precisa).
LUGARES_HABLADOS = ['Relleno Sanitario Doña Juana', 'Usaquén', 'Chapinero', 'Santa Fe', 'San Cristóbal', 'Usme', 'Tunjuelito', 'Bosa', 'Kennedy', 'Fontibón', 'Engativá', 'Suba', 'Barrios Unidos', 'Teusaquillo', 'Los Mártires', 'Antonio Nariño', 'Puente Aranda', 'La Candelaria', 'Rafael Uribe Uribe', 'Ciudad Bolívar', 'Sumapaz', 'Bogotá', 'Soacha', 'Mosquera', 'Funza', 'Madrid', 'Facatativá', 'Chía', 'Cota', 'Cajicá', 'Zipaquirá', 'Tocancipá', 'Sopó', 'La Calera', 'Sibaté', 'Fusagasugá', 'Girardot', 'Ricaurte', 'Agua de Dios', 'Tocaima', 'Nilo', 'Flandes', 'Guamo', 'Espinal', 'Melgar', 'Ibagué', 'Chiquinquirá', 'Cali', 'Jamundí', 'Yumbo', 'Palmira', 'Candelaria', 'Cartagena', 'Turbaco']
LUGAR_DICHO = {'Relleno Sanitario Doña Juana': 'En el relleno Doña Juana.'}   # como se dice en la operación
EXTRAS['_build_temperatura'].update({f'en|{n}': LUGAR_DICHO.get(n, f'En {n}.') for n in LUGARES_HABLADOS})
# Cambios de estado de Seguimiento DPF (v1.40): mismo texto que CAMBIO_TEXTO en seguimientoRegeneracion.parte.js.
CAMBIO_DPF = {'REVISAR': 'Necesita revisión.', 'LLAMAR': 'Hay que llamar al conductor.',
              'BOTON_NO': 'Oprimió el botón y no regeneró.', 'LAMPARA': 'Se encendió la lámpara del filtro.',
              'REGENERA_MANUAL': 'Empezó la regeneración manual.', 'BOTON': 'Oprimieron el botón de regeneración.',
              'REGENERA_AUTO': 'Empezó a regenerar sola.', 'TERMINO': 'Terminó la regeneración.'}
EXTRAS['_build_regeneracion_seguimiento'].update({f'dpf|{k}': t for k, t in CAMBIO_DPF.items()})
# "Y N alertas más" (frasesParaDecir en ui.js)
FRASES_COMUNES = {'mas|1': 'Y una alerta más.', **{f'mas|{n}': f'Y {numero(n)} alertas más.' for n in range(2, 60)}}


def moviles_de_la_flota(api):
    """Claves de móvil de los vehículos activos bajo *Promoambiental (el mismo alcance de los add-ins)."""
    grupos_por_id, padre_de, _ = obtener_arbol_grupos(api)
    raiz = next(g['id'] for g in grupos_por_id.values() if g.get('name', '').strip().lower() == NOMBRE_GRUPO_RAIZ.lower())
    ahora = datetime.now(timezone.utc)
    claves = set()
    for d in api.get('Device', search={'fromDate': ahora}):
        if any(grupo_o_ancestro_en(obtener_id(g), {raiz}, padre_de) for g in d.get('groups') or []):
            claves.add(clave_movil(d.get('name') or ''))
    claves.discard('')
    return sorted(claves)


_kokoro = None


def grabar(texto):
    """MP3 (bytes) de la frase con Dora, recortado como en el muro. Usa la caché si ya existe."""
    global _kokoro
    ruta = CACHE / (hashlib.sha1(f'{VOZ}|{VELOCIDAD}|{KBPS}|{texto}'.encode()).hexdigest() + '.mp3')
    if ruta.exists():
        return ruta.read_bytes()
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(str(VOCES / 'kokoro-v1.0.int8.onnx'), str(VOCES / 'voices-v1.0.bin'))
    audio, rate = _kokoro.create(texto, voice=VOZ, speed=VELOCIDAD, lang=LANG)
    audio = np.asarray(audio, dtype=np.float32)
    fuerte = np.flatnonzero(np.abs(audio) > 0.004)
    if fuerte.size:   # margen amplio: no se come el final suave de las palabras
        m = int(rate * 0.12)
        audio = audio[max(0, fuerte[0] - m):fuerte[-1] + m]
    enc = lameenc.Encoder()
    enc.set_bit_rate(KBPS)
    enc.set_in_sample_rate(int(rate))
    enc.set_channels(1)
    enc.set_quality(2)
    mp3 = enc.encode((np.clip(audio, -1, 1) * 32767).astype('<i2').tobytes()) + enc.flush()
    CACHE.mkdir(parents=True, exist_ok=True)
    ruta.write_bytes(mp3)
    return mp3


def main():
    api = conectar_geotab()
    moviles = moviles_de_la_flota(api)
    print(f'{len(moviles)} móviles en la flota activa de {NOMBRE_GRUPO_RAIZ}')
    sin_formato = [m for m in moviles if not re.fullmatch(r'\d{4}', m)]
    if sin_formato:
        print('  sin número de 4 dígitos (se dicen tal cual):', ', '.join(sin_formato))
    elegidas = sys.argv[1:] or list(ADDINS)   # p. ej. _build_regeneracion_seguimiento: no toca los bancos de los demás
    for carpeta, frases_de in ((c, ADDINS[c]) for c in elegidas):
        frases = {**FRASES_COMUNES, **EXTRAS.get(carpeta, {})}
        for m in moviles:
            frases.update(frases_de(m))
        banco = {}
        for i, (clave, texto) in enumerate(frases.items(), 1):
            banco[clave] = base64.b64encode(grabar(texto)).decode()
            if i % 50 == 0:
                print(f'  {carpeta}: {i}/{len(frases)}')
        js = ('/* ARCHIVO GENERADO por herramientas/grabar_voz_dora.py -- NO EDITAR A MANO.\n'
              f'   Voz Kokoro "Dora" del muro, {len(frases)} frases completas en MP3, {len(moviles)} móviles. */\n'
              # Object.assign: si MyGeotab deja dos add-ins en la misma ventana, sus bancos no se pisan
              f'window.VOZ_DORA = Object.assign(window.VOZ_DORA || {{}}, '
              f'{json.dumps(banco, ensure_ascii=False, separators=(",", ":"))});\n')
        destino = CARPETA_REPO / carpeta / 'vozDora.js'
        destino.write_text(js, encoding='utf-8', newline='\n')
        print(f'{destino.relative_to(CARPETA_REPO)}: {len(frases)} frases, {destino.stat().st_size // 1024} KB')


if __name__ == '__main__':
    main()
