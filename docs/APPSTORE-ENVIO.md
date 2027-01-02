# Enviar Florvia a la App Store: pasos y textos

Versión 1.0: descarga gratis, con Premium por compra de Apple (`APPSTORE-PAGOS.md`). Solo iPhone.

## 1. Antes de compilar

- [ ] Clave APNs creada y los tres secretos puestos en el Worker (`APPSTORE.md`, «Activar APNs»).
- [ ] Compras configuradas (`APPSTORE-PAGOS.md`).
- [ ] Worker desplegado con `capacitor://localhost` en `ALLOWED_ORIGINS`.
- [ ] Esta rama en `main`, para que la política de privacidad publicada coincida con la app.

## 2. Probar en un iPhone de verdad

```sh
npm ci
npm run ios:run
```

- [ ] Aceptar la IA, hacer una foto y que reconozca la planta.
- [ ] Activar el aviso diario y recibir el de prueba.
- [ ] Comprar y restaurar Premium con una cuenta Sandbox.
- [ ] Usar mi ubicación.
- [ ] Compartir el jardín y abrir el enlace en otro móvil.
- [ ] Exportar copia y exportar al calendario.
- [ ] Borrar mis datos del servidor.
- [ ] Cerrar y abrir: las plantas siguen ahí.

## 3. Subir a TestFlight

```sh
npm run ios:build
npm run ios:open
```

En Xcode: target App → Signing & Capabilities → elegir el equipo. Después, destino «Any iOS Device» →
Product → Archive → Distribute App → App Store Connect. En cada subida nueva hay que aumentar «Build».

## 4. Ficha

- **Nombre:** Florvia: cuidado de plantas
- **Subtítulo:** Riego y avisos según el tiempo
- **Compras:** al enviar la primera versión, añadir las tres compras en la página de la versión, para que se revisen juntas.
- **Categoría:** Estilo de vida
- **Palabras clave:** jardin,terraza,regar,maceta,huerto,abono,poda,identificar,plagas,hojas,suculentas,balcon
- **Privacidad:** https://florvia.app/privacidad/
- **Soporte:** https://florvia.app/

**Descripción**

> Florvia te dice qué necesita cada planta hoy, según dónde vives y el tiempo que hace.
>
> Añade una planta con una foto o con su nombre y tendrás su ficha: cuánto regarla en cada estación, cuándo abonarla, cuánta luz pide y qué temperatura aguanta.
>
> • Tareas de cada día: qué regar y qué abonar.
> • Avisos de helada, calor, lluvia y viento para tus plantas.
> • Un aviso a las 8:00, solo si hay algo que hacer.
> • Reconoce plantas con una foto.
> • ¿Le pasa algo? Describe los síntomas y recibe causas posibles y qué hacer.
> • Ideas de plantas para tu terraza, tu jardín o tu casa.
> • Comparte tu jardín y cuídalo con otra persona.
>
> Florvia es gratis hasta 8 plantas, y el primer mes lo tienes todo incluido. Premium (mensual, anual o pago único) quita el límite de plantas y da más consultas de IA. Las suscripciones se renuevan solas salvo que las canceles al menos 24 horas antes, en los ajustes de tu cuenta de Apple.
>
> Condiciones: https://www.apple.com/legal/internet-services/itunes/dev/stdeula/
> Privacidad: https://florvia.app/privacidad/
>
> Sin publicidad y sin contraseñas: para guardar tus plantas basta con tu email. La inteligencia artificial es opcional y sus respuestas son orientativas.

**Capturas (6,9", 1320 × 2868 o 1290 × 2796):** Hoy, ficha de una planta, identificar por foto, aviso de helada, ideas de plantas.

## 5. Privacidad en App Store Connect

Propuesta según la política publicada; revisarla antes de enviarla. Nada se usa para rastrear (tracking: no).

| Dato | Para qué | Vinculado a la persona |
|---|---|---|
| Ubicación aproximada | Funcionamiento (aviso diario, sincronización) y analítica (país y ciudad aproximada de cada persona nueva, desde enero de 2027) | Sí |
| Fotos | Funcionamiento y analítica (se guardan con la consulta de IA) | Sí |
| Otro contenido del usuario (plantas, notas, comentarios) | Funcionamiento | Sí (si sincroniza) |
| Correo (al guardar la primera planta; también si lo escribe en un comentario) | Funcionamiento (guardar y recuperar el jardín), analítica (saber quién usa la app) y atención al usuario | Sí |
| ID de dispositivo | Funcionamiento y analítica | Sí |
| Interacción con el producto | Analítica | Sí |
| Historial de compras | Funcionamiento | Sí |
| Datos de fallos | Funcionamiento | Sí |

## 6. Notas para el revisor

> Florvia has no passwords. Exploring plants, viewing care sheets, identifying a plant by photo, plant ideas and buying Premium work without giving any data.
>
> When the user saves their first plant, the app asks for an email and sends a 6-digit code. The email is needed for this feature: it stores the garden on our server and is the way to recover it on another device. Any email address you can read works; if the code does not arrive, check the spam folder. The email and all server data can be deleted in the app: Ajustes > Borrar mis datos del servidor.
>
> To test: open the app, allow AI, tap "Hacer una foto" or "Escribir su nombre" (for example "lavanda") and save the plant (enter your email and the code). The "Hoy" tab then shows its care tasks and weather alerts.
>
> Native features: daily push notification (Ajustes > Aviso diario, with a test button), system camera, location, share sheet, export to Files and Calendar.
>
> AI: before any data is sent to a third-party AI (Anthropic Claude, or Google Gemini / Cloudflare as fallback), the app explains what is sent and asks for permission. It can be turned off in Ajustes > Asistente IA.
>
> Data deletion: Ajustes > Borrar mis datos del servidor.
>
> Purchases: Ajustes > Florvia Premium. Monthly, yearly and one-time plans, all through Apple In-App Purchase, with "Restaurar compras". New users get every feature free for 30 days without buying anything.
