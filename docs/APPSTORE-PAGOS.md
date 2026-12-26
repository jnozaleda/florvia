# Cobrar Premium en la app de iPhone

Mismos planes que en la web. En el iPhone cobra Apple; en la web, Polar. Sin ninguna otra empresa ni claves que guardar.

App (compra) → Apple cobra y firma la compra → la app se la manda al Worker → el Worker comprueba la firma y activa Premium en el jardín → vale en iPhone y web.

Cuando alguien renueva, cancela o pide la devolución, Apple avisa al Worker directamente.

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

## 2. Worker

```sh
cd worker
npx wrangler deploy
```

No hay secretos que poner. `APPLE_BUNDLE_ID` ya está en `wrangler.toml`; vaciarlo cierra las compras.

## 3. Avisos de Apple

App Store Connect → la app → **Información de la app** → **Notificaciones del servidor de App Store**. Poner esta dirección en Producción y en Sandbox, versión 2:

`https://api.florvia.app/apple/webhook`

Sin esto se puede comprar, pero el Worker no se entera de las devoluciones ni de las cancelaciones, y las renovaciones solo le llegan cuando la persona abre la app.

## 4. Xcode

Target App → Signing & Capabilities → **+ Capability → In-App Purchase**.

## 5. Probar en un iPhone (cuenta Sandbox, no cobra)

- [ ] Se ven los tres precios.
- [ ] Comprar el mensual activa Premium en el iPhone y en la web con la misma clave.
- [ ] Cancelar la hoja de Apple no enseña ningún error.
- [ ] «Restaurar compras» funciona tras borrar y reinstalar.
- [ ] «Gestionar o cancelar» abre las suscripciones de Apple.
- [ ] Al cancelar la suscripción de prueba, Florvia enseña hasta cuándo dura (confirma que llegan los avisos de Apple).

## Cómo se comporta

- **Un jardín por compra:** al restaurarla en otro jardín, el plan se mueve a ese y deja el anterior.
- **Una sola suscripción:** quien ya paga en un sitio no ve botones para pagar en el otro.
- **Cancelar:** cada una se cancela donde se contrató.
- **De por vida:** las 25 plazas se cuentan entre web y iPhone. Al agotarse, el botón desaparece.
- **Compras de prueba** (TestFlight y revisores de Apple): funcionan, pero no gastan plaza de por vida.
