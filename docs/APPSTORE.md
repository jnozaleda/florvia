# Florvia en la App Store — plan

Estado: app iOS preparada para probar en un iPhone. Pasos y textos del envío: `APPSTORE-ENVIO.md`.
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
- La app es local-first: se explora sin dar datos. Para guardar la primera planta pide un email con código (ver las notas para el revisor en `APPSTORE-ENVIO.md`).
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

**Decidido (2026-12-26): compra de Apple desde la primera versión, directa y sin RevenueCat.** Pasos en `APPSTORE-PAGOS.md`. Lo de abajo es el análisis de entonces.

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
1. **Envoltorio Capacitor — hecho.** Proyecto `ios/`, script `tools/build-ios.mjs` que arma
   el `dist/`, plugins base (preferences, camera, browser, share), CORS del Worker e
   icono/splash propios. Compila y arranca en simulador (commit `0e90517`).
2. **Push nativo (APNs) — código listo, falta la clave.** `@capacitor/push-notifications`,
   entitlements de desarrollo/producción, emisor ES256 en el Worker y endpoint de prueba.
   Envía el mismo mensaje de las 08:00 que el push web; los tokens viven en el KV `CACHE`
   con prefijo `apns:` (no en D1). Falta ejecutar los secretos de abajo.
3. **Sesión.** v1: solo clave de sync en iOS. Después: Google nativo + Sign in with
   Apple. Borrado de cuenta dentro de la app.
4. **Pulido de app, no de web.** Estado offline con reintento, navegación sin header de
   web, ajustes nativos, exportar copia del jardín a Archivos.
5. **TestFlight** (interno, luego beta externa con revisión ligera) y **App Store**:
   capturas 6.9"/6.5", icono 1024, ficha en español, notas de revisión con clave de
   demo y explicación de lo que la web no tiene.

## Activar APNs (paso manual de Noza)

1. En https://developer.apple.com/account/resources/authkeys/list crear una **APNs Auth Key**
   con **Apple Push Notifications service (APNs)**. Anotar el **Key ID** y el **Team ID**
   (`23PC2RW27F`) y descargar el `.p8` (solo se puede descargar una vez).
2. En el portal, identificar el app ID `app.florvia` con Push Notifications habilitado.
3. Subir los secretos al Worker (el `.p8` se pasa entero, con o sin cabeceras PEM):

   ```sh
   cd worker
   npx wrangler secret put APNS_KEY_ID       # Key ID de la clave .p8
   npx wrangler secret put APNS_TEAM_ID      # 23PC2RW27F
   npx wrangler secret put APNS_KEY_P8       # contenido del archivo .p8
   npx wrangler deploy
   ```

4. Probar con un iPhone real (el simulador no puede registrar APNs): instalar con
   `npm run ios:run` (entorno sandbox) y pulsar Ajustes → Aviso diario → Activar.
   Para TestFlight/App Store la build usa el entorno de producción automáticamente.

Mientras los secretos no existan, `/push/apns` responde `503 {"error":"config"}` y la
pantalla de Aviso diario muestra el error en lugar de fingir que está activado.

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
