# 2026-12-02 — v1.12: la alerta dice dónde

**Qué cambió (pedido del usuario: "¿pero lo comenta en la alerta?"):**
- Franja roja de la alarma: cada aviso termina con el lugar, p. ej. "TUCAN65-SSX685 — evento ALTA 02/12 10:42, máx 112 °C ·
  📍 Cl. 2a # 12-10, Guamo, Tolima". En "caliente ahora" es el lugar del evento en curso (si aún no hay evento, no va).
- Voz de Dora: después de la temperatura dice la localidad de Bogotá o el municipio: "… Llegó a ciento doce grados. En
  Guamo." Se busca en la dirección un trozo igual a uno de los 53 lugares grabados (20 localidades de Bogotá primero,
  luego municipios de Cundinamarca, Tolima, Valle, Bolívar y Boyacá donde opera la flota). La dirección completa no se
  dice; si el lugar no está en la lista, la voz no lo menciona.
- herramientas/grabar_voz_dora.py: lista LUGARES_HABLADOS (debe ser igual a la del add-in) y frases "En <lugar>.".

**Cómo se probó:** arnés local con datos reales (solo lectura) y la franja en captura; las frases que dispara la alarma,
interceptadas en Edge: "TUCAN65|EVENTO / llego|112 / en|Guamo / … / en|Flandes / … / en|Girardot". Lugares de prueba:
"Cdad. Bolívar" → Ciudad Bolívar, "Cartagena de Indias" → Cartagena. No se escuchó dentro de MyGeotab.
