# Cobrar Premium en la app de iPhone

Mismos planes que en la web. En el iPhone cobra Apple; en la web, Polar. RevenueCat comprueba las compras de Apple.

App (compra) → Apple cobra → RevenueCat lo comprueba → el Worker pregunta a RevenueCat y activa Premium en el jardín → vale en iPhone y web.

El código está hecho. Falta esto, en este orden.

## 1. App Store Connect

1. **Negocios** → aceptar el acuerdo de **Apps de pago** y rellenar banco e impuestos. Sin esto no se cargan los precios.
2. Apuntarse al **App Store Small Business Program** (comisión del 15 % en vez del 30 %). Hay que pedirlo.
3. Crear la app con el bundle id `app.florvia`.
4. **Suscripciones** → grupo «Florvia Premium», con dos:
   - `florvia_premium_monthly` · 1 mes
   - `florvia_premium_yearly` · 1 año
5. **Compras dentro de la app** → `florvia_premium_lifetime` · tipo **No consumible**.
6. En los tres: precio, nombre y descripción en español y una captura de la pantalla de Premium.

Precios de la web: 1 € al mes, 9,99 € al año y 20 € de por vida. Elegir el más cercano que ofrezca Apple; la app enseña siempre el de Apple.
No poner prueba gratuita en Apple: el primer mes gratis ya lo da Florvia.

## 2. RevenueCat

1. Crear cuenta, proyecto y una app de iOS con el bundle id `app.florvia`, y subir la clave de compras de App Store Connect que pide.
2. Crear los tres productos con los mismos identificadores.
3. Crear el entitlement **`premium`** (en minúsculas) y añadirle los tres.
4. Copiar la **clave pública** de iOS (`appl_…`) en `STORE_KEY`, en `app/native.js`.
5. Crear una **clave secreta** (`sk_…`, API v1).
6. **Webhooks** → URL `https://api.florvia.app/apple/webhook` y, en Authorization, una contraseña larga inventada.

## 3. Worker

```sh
cd worker
npx wrangler secret put REVENUECAT_SECRET_KEY     # la clave sk_…
npx wrangler secret put REVENUECAT_WEBHOOK_AUTH   # lo mismo que en Authorization
npx wrangler deploy
```

Hasta que estén los dos secretos, la app no deja comprar: así nadie paga sin recibir Premium.

## 4. Xcode

Target App → Signing & Capabilities → **+ Capability → In-App Purchase**.

## 5. Probar en un iPhone (cuenta Sandbox, no cobra)

- [ ] Se ven los tres precios.
- [ ] Comprar el mensual activa Premium en el iPhone y en la web con la misma clave.
- [ ] Cancelar la hoja de Apple no enseña ningún error.
- [ ] «Restaurar compras» funciona tras borrar y reinstalar.
- [ ] «Gestionar o cancelar» abre las suscripciones de Apple.
- [ ] En RevenueCat, el webhook sale entregado (200).

## Cómo se comporta

- **Una sola suscripción:** quien ya paga en un sitio no ve botones para pagar en el otro.
- **Cancelar:** cada una se cancela donde se contrató.
- **De por vida:** las 25 plazas se cuentan entre web y iPhone. Al agotarse, el botón desaparece.
- **Compras de prueba** (TestFlight y revisores de Apple): funcionan, pero no gastan plaza de por vida.
