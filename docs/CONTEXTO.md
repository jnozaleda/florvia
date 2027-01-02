# Contexto de Florvia (para retomar el trabajo en otra sesión)

> Este archivo lo lee `node tools/contexto.mjs`, que lo convierte en un texto listo para pegar en un prompt.
> Mantenlo corto y cierto: si cambias algo importante, actualiza aquí la sección correspondiente.

## Quién y cómo
- Noza es la dueña de Florvia y lidera el equipo de customer success en una empresa de IA. Habla en español.
- Quiere entender cómo funcionan las cosas y no le gusta el lenguaje complicado: explica con palabras simples.
- No publica el Worker ni crea tablas/secretos en Cloudflare una sesión de Claude: lo hace ella (o una sesión con acceso a Cloudflare).

## Qué es Florvia
App web (PWA) para cuidar plantas. Todo en `jnozaleda/florvia`.
- `index.html`, `landing.js`, `track.js`: landing y baliza de visitas anónima.
- `app/`: la PWA (JS sin framework). `app/app.js`, `app/styles.css`, `app/calendar.js`. La versión es `?v=AAAAMMDDx` en `app/index.html` y se ve en Ajustes → «Versión de la app».
- `content/{plantas,guias}/*.md` → `tools/build-blog.mjs` genera `es/…`, `sitemap.xml` y `app/pages.json`. Reglas de redacción: `content/GUIA.md`. Las valida `tools/check-blog.mjs`.
- `worker/`: backend en Cloudflare Workers (`src/worker.js`, `wrangler.toml`, `schema.sql`). Usa D1 (`florvia-usage`), KV `CACHE`, Email Routing y Web Push. Rutas documentadas en `README.md`.
- `privacidad/index.html`: política de privacidad.
- Publicación: GitHub Pages desde `main`. El Worker se publica a mano: `cd worker && npx wrangler deploy`.

## Fichas de conocimiento por grupo
- `content/conocimiento/*.md` (no públicas): reglas por grupo de plantas y estación (interior, citricos, mediterraneas, arbustos-de-flor, suculentas, huerto). Cada ficha de planta lleva `grupo:`; el comprobador valida que exista. Leerlas antes de escribir fichas.
- La IA las recibe: `node tools/build-knowledge.mjs` genera `worker/src/knowledge.js` (texto por grupo + qué especies, géneros y nombres son de cada grupo, en la cabecera `especies:`/`nombres:`). Se añaden al prompt de `/care` y `/calendar` si se sabe el grupo; si no, nada. La ficha guarda `knowledge: grupo@fecha`. Al cambiar un `.md`, regenerar y publicar el Worker.

## Cómo se trabaja
- Rama de trabajo de Claude: `claude/help-and-changes-6wfexr`.
- «Abre el pull request y mergealo» → crear PR hacia `main` y fusionarlo (método «merge»).
- «Actualiza el repo / sincroniza» → traer `main` y dejar la rama igual que `main`.
- Pruebas: `tools/test-*.mjs` (Node 22, `node:sqlite` simula D1). Se ejecutan en `.github/workflows/blog-check.yml` («Comprobar el blog»). Ejecutar todas: `for f in tools/test-*.mjs; do node $f || exit 1; done` y `node tools/build-blog.mjs`.
- Pendientes y tickets: repo `jnozaleda/mygarden-backlog` (etiquetas `Noza`, `Claude`, `técnico`, `idea`). Los tickets deben llevar detalle suficiente para retomarlos desde otra sesión.
- El entorno de Claude no llega a api.florvia.app ni florvia.app.

## Cómo funciona la IA
- Cadena de proveedores: Claude Sonnet 5.6 (`claude-sonnet-5-6`, de pago, secreto `ANTHROPIC_API_KEY`, tope propio `CLAUDE_DAILY_LIMIT=50` al día contado en D1 `claude_calls`) → Gemini `gemini-flash-latest` → `gemini-flash-lite-latest` → Workers AI (`@cf/qwen/qwen3.8-27b`).
- Fichas de cuidados: en D1 (`species_parent`, `species_child`, `species_alias`): «padre» por especie (365 días), «hijas» por zona y alias (180 días). Un padre puede estar `bloqueada` (no se sustituye ni caduca; hoy solo el olivo). Gestión: `node tools/ficha-admin.mjs listar|ver|bloquear|desbloquear|invalidar|retiradas|recuperar`.
- Puesta al día: cada ficha guarda una huella (`fp` en el padre, `fpc` en la zona) de la referencia y la nota de grupo con que se escribió. Si al pedirla ya no coincide con lo actual, se escribe de nuevo (máx. 1 vez por especie, zona y día; cuenta en el tope diario como `care_refresh`, no en el cupo de la persona; si falla, se sirve la vieja). Bloqueadas: el padre no se toca (correo a Noza), solo la zona. Los calendarios del año (KV `cal:v4:`) llevan la misma huella (`fp`) y se rehacen igual (`calendar_refresh`).
- Chat sobre tus plantas (`worker/src/chat.js`, `app/chat.js`, prueba `tools/test-chat.mjs`): decidido el 2026-12-27. Irá en un plan nuevo de 5 €/mes que incluye Premium, con 80 mensajes al mes; 5 de prueba por persona, una vez; el mes gratis y «de por vida» no lo incluyen. Primera versión: sin compra, con `CHAT_MODE = "internal"` (solo Noza). La IA propone cambios (añadir planta, apuntar un cuidado, cambiar datos) y nada se guarda sin confirmarlo; no puede borrar. **Aparcado el 2026-12-30** a petición de Noza: `CHAT_MODE` = `off`, no se ve en ningún dispositivo. El código y los recuentos siguen; para recuperarlo, volver a `internal` y desplegar el Worker.
- Fichas escritas a mano: `content/fichas/<planta>.json` (ficha general + zonas, con calendario), escritas por Claude con las fuentes. `node tools/fichas-curadas.mjs` las comprueba y `subir <planta>` las sube bloqueadas (zona con `curatedZone`, calendario con `curated`): no caducan ni las pisa la IA. Empezamos por la zona de Madrid (40:-4), donde está casi todo el uso.
- Panel privado: `/panel/` (antes «Uso de la app», en Ajustes). Fuera de `app/`, así que no entra en la app de iPhone. La página no lleva datos: los pide al Worker con el código de acceso (`X-Access-Code`; `tools/test-panel.mjs` comprueba el 401 de cada ruta). Lo que se pinta igual en la app y en el panel está en `app/shared.js`. Los enlaces `#caso=ID` de los correos abren la app, que los manda al panel.
- Panel, desde el 2026-12-30: arriba «Desde tu última visita» (`GET /news?since=`; la visita se guarda en ese navegador) y el resto en secciones plegadas. Al tocar una persona se ve su historia (`GET /person?id=`). «Sin actividad» = una apertura y nada más. «Qué IA responde» sale de la tabla `ai_tries` (cada intento con un modelo y su motivo si falla, sin decir quién preguntó, 90 días; el Worker la crea solo). El uso del chat no sale en la historia: Noza lo aparcó. Código en `worker/src/panel.js`; prueba: `node tools/test-panel-history.mjs`.
- País y ciudad aproximada de cada persona nueva en el panel (`worker/src/places.js`, tabla `person_places`, campo `place` de cada persona en `/stats2`): la estimación de Cloudflare (`request.cf`) la primera vez que abre Florvia, desde enero de 2027. Sin IP, no se actualiza, se borra con «Borrar mis datos del servidor» y a los 400 días. En App Store Connect, «Ubicación aproximada» tiene que llevar también «Analítica». Prueba: `node tools/test-places.mjs`.
- Tarjeta «Cuentas» del panel (`worker/src/accounts.js`, campo `accounts` de `/stats2`): cuántas personas están en gratis, en el mes gratis, de pago, con Premium regalado o con compras de prueba, y el precio de lista de cada una. Mismas reglas que `planOf`; si cambian los precios, cambia `PLAN_PRICES`. El importe cobrado de verdad no se guarda: está en Polar y en App Store Connect. Prueba: `node tools/test-accounts.mjs`.
- Explorador web: `/explorar/` (explorar/index.html + explorar.js) lee `GET /explore?name=` y `GET /explore/plants` del Worker. Solo lectura, sin IA ni cupo; zona fija Madrid (40:-4); tope 300 búsquedas/día por IP (hash); no guarda casos. Niveles: revisada (a mano), fuentes (con referencia), ia. Las búsquedas se cuentan en topics (`web_search`, `web_miss`).
- Retirada: una ficha de especie se aparta (tabla `species_retired`) y se escribe de nuevo en la siguiente petición si recibe un 👎 «Planta equivocada» o «Consejo dudoso», 👎 de dos personas distintas, o Noza marca un caso «Malo». Nunca las bloqueadas (correo a Noza); como mucho una vez por especie y día; los 👎 de los dispositivos de Noza no cuentan solos.
- Referencia: `content/referencia/plantas.json` (20 especies con fuentes) → `tools/build-species-seed.mjs` genera alias, sinónimos y el texto de referencia que se pasa a la IA. Reglas en `content/referencia/README.md`.
- Límites: `DAILY_LIMIT=200` consultas al día, `IP_DAILY_LIMIT=50`; límites por plan (gratis/prueba/premium) y totales mensuales 40/150/300.
- Errores: `quota` (503, sin cuota), `ai` (502, otro fallo), `limit` (429, tope). `alertOnce` manda correo y push a Noza al 80 % y 100 % del tope y cuando se agota la cuota (una vez por tipo y día).
- Diagnóstico («¿Qué le pasa?»): la IA comprueba antes si la foto es de esa planta (`coincide`, `otra_planta`, `no_es_planta`, `dudosa`, `sin_foto`). Una foto equivocada no se diagnostica y no gasta cuota mensual (se registra como `not_plant`). Nota libre de hasta 300 caracteres.
- Valoración «¿Te sirvió?»: cada respuesta se guarda como caso en D1 (`ai_cases`, 180 días; foto en KV `case-photo:ID`). A Noza le llega un correo con enlace al caso y un resumen diario. Rutas: `POST /rating`, `GET /cases`, `POST /case/status`, `POST /ratings/summary`.

## Pagos y acceso
- Polar (`POLAR_ENV=production`), un mes de Premium gratis para todos. En la app de iPhone, los mismos planes con compra de Apple, sin intermediarios (`docs/APPSTORE-PAGOS.md`). Los códigos de «amigos y familia» se quitaron en diciembre de 2026; quien ya tenía acceso lo conserva.

## Email de la persona
- Decisión de Noza (2026-12-26): email obligatorio y comprobado con un código al guardar la primera planta, no al abrir la app. Objetivo: saber quién usa Florvia y que cada persona recupere su jardín. Sin contraseña.
- Reglas en `worker/src/email.js` (tablas `emails`, `email_codes`, `email_sends`, `garden_moves`); pantallas en `app/app.js` («The person's email»). Prueba: `node tools/test-email.mjs`.
- Interruptor: `EMAIL_MODE` en `wrangler.toml` (`required`, `optional`, `off`). La app lo lee de `/health`, así que se cambia publicando solo el Worker. Sin el secreto `RESEND_API_KEY` está apagado.
- Límites: 3 códigos por hora y 8 al día por dirección, 10 al día por conexión, 80 al día en total (`EMAIL_DAILY_LIMIT`; Resend gratis da 100). Si no se puede enviar, la planta se guarda en el móvil y el email se pide otro día; a Noza le llega un aviso.
- Quien ya tenía plantas no pierde nada: ve una tarjeta en Hoy y solo lo necesita para añadir más.
- El panel (`/panel/` → Personas) muestra el email de cada jardín (solo con el código de acceso).
- El plan Premium pasa al jardín que se queda al juntar dos por email (`/garden/move`). No pasa al unirse con clave.
- La entrada con Google se quitó en diciembre de 2026: la sustituye el email. En KV pueden quedar vínculos antiguos (`gid:`, `gk:`), que se borran con «Borrar mis datos del servidor».

## Métricas
- Visitas a la web: `track.js` → `POST /hit` → tablas `pv_*`; se ven en la app (Ajustes → visitas) vía `GET /stats/web`. Clasifica persona/buscador/IA/vista previa/robot.
- Uso de la IA: `GET /stats2` (tope diario, cuota, otros fallos, «no era una planta», consumo de hoy).

## Estado y pendientes (a fecha de la última actualización de este archivo)
- Última sincronización: `main` incluye valoraciones con casos guardados, fichas por especie, plantas populares y lista «Qué se pide» con CSV.
- **La política de privacidad está desfasada**: dice «No la guardamos» sobre la foto y «No guardamos el texto ni la foto» en el diagnóstico, pero ahora se guardan casos de la IA (180 días). Falta actualizarla (frases, fila «Valoraciones y casos de la IA», retención de 180 días).
- Revisar los tickets #55–#59 (calidad de la IA): #56 y #57 parecen hechos.
- Otros abiertos: #48, #49 (pruebas de fotos del diagnóstico, aviso de versión nueva), #54 (publicar el Worker para las alertas, quizá ya hecho).
- Sin respuesta de Noza: pruebas extra de los eventos de Polar (eventos fuera de orden, pago único frente a suscripción); comprobar en el panel de Polar la prueba gratuita.
- Ideas sin pedir: aviso automático «Hay una versión nueva»; probar en un iPhone real.
