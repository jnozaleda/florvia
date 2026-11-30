# Florvia en la App Store — plan

Estado: propuesta (2026-11-30). No hay nada implementado todavía.
Relacionado: mygarden-backlog#33.

## Resumen

La app es una PWA estática (app/ + img/ + content/) sin build. El camino barato es
**envolverla con Capacitor** (ya lo hicimos con Nupcial, mismo Mac y Xcode 26.5),
añadir **funciones nativas que la web no tiene** y publicar. Sin reescribir nada.

Dos reglas de Apple mandan:

1. **4.2 Minimum Functionality** — una web metida en un WebView se rechaza. Hay que
   aportar cosas que en Safari no existen: push nativo, cámara, offline, ajustes
   nativos. No basta con el icono y el splash.
2. **3.1.1 Payments** — desbloquear funciones dentro de la app exige compra de Apple
   (o, en la UE desde el 1 oct 2026, pago alternativo/link-out con comisión y
   reporte mensual). Vender Premium con el checkout de Polar dentro de la app = rechazo.

## Lo que ya está a favor

- Xcode 26.5, Node 25 y Capacitor 8 instalados; ya hay un proyecto Capacitor iOS (Nupcial).
- Certificado de desarrollo de Apple presente (`Apple Development: Juan Nozaleda`).
- La app es local-first: funciona sin cuenta, así que el revisor puede usarla entera.
- Política de privacidad y página de borrado de datos ya publicadas.
- Iconos, manifest y diseño móvil ya resueltos.

## Bloqueos técnicos concretos en este repo

| Qué | Dónde | Qué hay que hacer |
|---|---|---|
| Origen `capacitor://localhost` no permitido | `worker/wrangler.toml` `ALLOWED_ORIGINS`, `worker/src/worker.js:370` | Añadirlo (+ `http://localhost` para Android) y desplegar. Sin esto toda llamada a api.florvia.app falla por CORS. |
| Rutas absolutas | `app/index.html` carga `/img/estilo/plantas.js` | Ensamblar un `dist/` con `app/` en la raíz y `img/` copiado dentro. |
| Service worker | `app/app.js:4218`, `app/sw.js` | No funciona en Capacitor: no registrarlo cuando corre nativo. |
| Push web (VAPID) | `app/sw.js`, Worker `sendPush` | En WKWebView no hay Web Push. Hace falta APNs con `@capacitor/push-notifications` y un emisor APNs en el Worker. |
| Google Sign-In (GIS) | `app/app.js:754` | Google bloquea OAuth en WebViews. En iOS: o solo la clave de sync, o plugin nativo de Google (y entonces Apple exige también Sign in with Apple). |
| localStorage purgeable | `app/app.js:24` | WKWebView puede vaciar el almacenamiento web. Migrar `store` a `@capacitor/preferences` (misma API) e importar lo existente una vez. |
| Cámara | `input type="file"` | Funciona (hoja del sistema), pero `@capacitor/camera` es señal nativa fuerte para 4.2. |
| Enlaces externos (blog, privacidad) | landing/blog | Abrirlos con `@capacitor/browser` (SFSafariViewController), nunca fuera. |
| Borrado de cuenta | ya existe en web | Tiene que estar dentro de la app (5.1.1(v)) si hay creación de cuenta. |

## Pagos: tres caminos

| Opción | Comisión | Trabajo | Cuándo |
|---|---|---|---|
| **A. App gratis, sin compras ni enlaces** (recomendada para v1) | 0 % dentro de iOS | Ocultar la pantalla Premium y "recibos" cuando corre nativo | Primera versión, mientras se prueba retención |
| B. In-App Purchase con StoreKit (vía RevenueCat) | 15 % (Small Business) | ~1 semana: 3 productos, entitlement en el Worker, pruebas | Cuando la conversión de iOS lo justifique |
| C. Pago alternativo / link-out UE (términos unificados 1 oct 2026) | 20 % dentro de la app · 15 % link-out (10 % Small Business) + reporte mensual | Entitlement, hoja de aviso del sistema, reporte de transacciones | Solo con volumen alto |

Con la opción A, un usuario que ya pagó en la web puede usar su clave y tener Premium;
lo que no puede haber es botón, precio ni enlace de compra dentro de la app. En la UE
las ofertas fuera de la app están permitidas desde oct 2026, pero exigen entitlement y
reporte; por eso no se hace en v1.

## Fases

0. **Cuenta y trámites (Noza).** Apple Developer Program (99 USD/año; cuenta individual
   vende a tu nombre; empresa requiere D-U-N-S). App Store Connect: ficha, bundle id
   (`app.florvia`), acuerdo de apps de pago, banca e impuestos si se vende.
1. **Envoltorio Capacitor.** Proyecto `native/`, script `tools/build-ios.mjs` que arma
   el `dist/`, plugins base (preferences, camera, browser, share, haptics), CORS del
   Worker. Primera build en el simulador.
2. **Push nativo (APNs).** Clave `.p8`, capability en Xcode, envío paralelo al push web
   desde el mismo cron de las 08:00, tokens en D1, endpoint de prueba.
3. **Sesión.** v1: solo clave de sync en iOS. Después: Google nativo + Sign in with
   Apple. Borrado de cuenta dentro de la app.
4. **Pulido de app, no de web.** Estado offline con reintento, navegación sin header de
   web, ajustes nativos, exportar copia del jardín a Archivos.
5. **TestFlight** (interno, luego beta externa con revisión ligera) y **App Store**:
   capturas 6.9"/6.5", icono 1024, ficha en español, notas de revisión con clave de
   demo y explicación de lo que la web no tiene.

## Coste, tiempos y riesgos

- 99 USD/año Apple; RevenueCat gratis por debajo de 2.500 USD/mes; el resto es tiempo.
- Trabajo realista: 2–3 semanas de sesiones para una primera build sólida; TestFlight
  inmediato; revisión de App Store típicamente 24–72 h.
- Riesgo principal: rechazo por 4.2 si la build parece una web. Se mitiga con push
  nativo, cámara, offline y almacenamiento nativo; y con notas de revisión que enseñan
  qué no existe en Safari.
- Riesgo de datos: si WKWebView purga localStorage se pierde el jardín. Migrar a
  Preferences antes de publicar.
- Android (Play): 25 USD una vez y, con cuenta personal, 12 probadores durante 14 días.
  Puede ir después; es más barato y menos estricto que Apple.

## Recomendación

Empezar por las fases 0–1 ya (son pocas horas y no tocan la web), decidir pagos con la
opción A, y no bloquear la beta pública en esto: la App Store da confianza y quita
fricción de instalación, pero no trae tráfico. La métrica que decide sigue siendo la
retención.
