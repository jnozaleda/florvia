# 🌿 Florvia

Inventario de plantas de jardín y terraza, registro de cuidados y avisos según el tiempo.
Web instalable en el móvil (PWA), sin compilación: HTML + JS plano, como TempCheck.

Publicada en https://florvia.app (GitHub Pages desde la raíz de `main`, dominio propio en `CNAME`). La raíz es la landing (`index.html`), la política de privacidad está en `privacidad/` y la app en `app/`. Antes se llamó «Mi Jardín» (repositorio `jnozaleda/my-garden`, que sigue vivo solo para mudar a la gente a Florvia).

## Probar en local

```bash
python3 -m http.server 8767   # abre http://localhost:8767/app/
```

Abre http://localhost:8767/app/ (o la configuración `mijardin` del panel de previsualización).

## Archivos

| Archivo | Qué hace |
|---|---|
| `app/app.js` | Pantallas (Hoy, Jardín, Ajustes), fichas, formulario y guardado en `localStorage` |
| `app/rules.js` | Reglas puras: estación actual (meteorológica, invertida en el hemisferio sur), próximo riego/abonado con el intervalo de esa estación y cómo lo cambia el tiempo (lluvia, calor, helada, viento). Umbrales en `LIMITS` |
| `app/weather.js` | Previsión de Open-Meteo (sin clave), con los 7 días anteriores para saber lo que ha llovido |
| `app/sky.js` | Cabecera de «Hoy»: dibuja el tiempo de este momento (lluvia, nieve, niebla, nubes, sol, luna) sobre la imagen de la estación |
| `app/sync.js` | Sincronización: marcas de tiempo por planta/registro, fusión (igual que en el Worker), claves y llamadas a `/garden` |
| `app/calendar.js` | Exporta los riegos y abonados como eventos repetidos `.ics` |
| `app/sw.js` | Service worker: instalación y, en la fase 2, recepción del aviso diario |
| `worker/` | Backend en Cloudflare (`my-garden-api`): ✨ Rellenar con IA. Ver abajo |

## Riego y lluvia

Vale para las plantas a las que les llega la lluvia y no tienen riego automático. Todo está en `app/rules.js`, que usan la app y el aviso de las 8:00 (Worker).

- **Lluvia suficiente:** 5 mm en un día, o entre dos días seguidos. La prevista solo cuenta con un 60 % de probabilidad o más. La que ya ha caído se anota como riego.
- **Esperar:** si toca regar y viene lluvia suficiente hoy, mañana o pasado, sin llegar a 32° antes, no se pide regar y se dice por qué. El día de la lluvia el riego puede llevar como mucho 3 días de retraso (2 en maceta) y nunca más de un turno.
- **Si falla:** cuando la lluvia no llega, se queda corta o se retrasa demasiado, se pide regar y se explica. Lo que se esperaba se guarda en `mj_waits` (en el móvil) y junto a la suscripción del aviso (en el Worker).

## Dos idiomas
- El español es el original. En el código cada texto va en tr`…` y su versión inglesa en `app/en.js` (la Terraza, en `app/luz/i18n.js`). `node tools/test-i18n.mjs` avisa si falta alguno.
- La app usa el idioma del móvil; se cambia en Ajustes → Idioma. Quien ya tenía un jardín guardado sigue en español hasta que lo cambie.
- La app manda `lang` en cada petición. Las fichas y los calendarios se guardan solo en español y se traducen al servirlos (la traducción se guarda 180 días); el resto de respuestas de la IA se piden directamente en inglés (`worker/src/lang.js`). El aviso de las 8:00 y el email con el código van en el idioma de la persona. Los correos para Noza y el panel, siempre en español.
- Lo que ya está guardado en un jardín (fichas, notas) no se traduce.

## Publicar una versión

El sello `?v=` también es la **versión que se ve al pie de Ajustes** (fecha de la última actualización y letra del día). Al tocarla, descarga el `index.html` actual del servidor, compara su sello más reciente con el cargado en el móvil y avisa si hay uno nuevo (y lo recarga). No hay nada más que mantener: si se publica un cambio sin subir el sello, ese cambio tampoco llegaría a los navegadores que ya tienen la app, ni se vería como versión nueva.

Los archivos llevan `?v=AAAAMMDDx` (en `index.html`, en los `import` de `app.js` y en `calendar.js`). Al publicar cambios en `app/`, sube ese número en todos a la vez: así el navegador no mezcla un archivo nuevo con otro viejo de su caché.

## Mejoras que necesitan datos nuevos de la IA

Cada planta guarda `careVersion`. Cuando una mejora necesita datos nuevos (como la pauta por estación), se añade a `UPGRADES` en `app/app.js` con su versión, un texto y una función que rellena solo lo nuevo. Las plantas con versión anterior aparecen en un aviso arriba en Hoy (con «Más tarde», que lo oculta hasta la siguiente mejora), con un punto rojo en la pestaña Ajustes y en la tarjeta «Fichas por actualizar»; al pulsar «Actualizar» la IA completa lo que falta sin tocar lo que puso el usuario.

## Fases

1. ✅ Inventario, registro de cuidados, previsión, avisos en la app, exportar al calendario, copia de seguridad.
2. ✅ (adelantado) Rellenar con IA desde el nombre de la planta.
3. Aviso diario push a las 8:00 (reutilizando el Worker de Cloudflare y la GitHub Action de TempCheck) y calendario por suscripción (webcal) que se actualiza solo.
4. Identificación por foto (Pl@ntNet + Claude para la ficha de cuidados) y chat con el contexto del jardín.
5. Diagnóstico de plagas por foto y calendario de temporada. Opcional: sensores de humedad de PlantPulse.

## Backend: `worker/` (my-garden-api)

Cloudflare Worker en https://api.florvia.app (la dirección antigua `my-garden-api.tempcheck-app.workers.dev` sigue activa para las apps ya instaladas)

| Ruta | Qué hace |
|---|---|
| `GET /health` | Comprobación |
| `POST /identify` | `{ image (JPEG en base64, ~640 px), place }` → `{ isPlant, candidates: [{commonName, species, confidence}] }` (1–3 candidatos). Claude o Gemini (los de la cadena `PROVIDER` que ven fotos; Workers AI no); cuenta en la cuota diaria. Sin memoria: cada foto es una consulta |
| `POST /share` · `GET /share/:id` | Copias compartidas de solo lectura. `{ kind: "garden", plants, zoneSun }` o `{ kind: "plant", care, calendar, refPhoto, photo, place }` → `{ id, expires }`. Solo se guardan los campos de una lista (nada de notas, historial ni ubicación); caduca a los 90 días; 20 por conexión y día. Sin IA, sin edición. Enlaces `#ver=ID` (jardín) y `#planta=ID` (planta) |
| `POST /push/subscribe` · `/push/unsubscribe` · `/push/test` | Aviso diario: guarda la suscripción del navegador (endpoint de Apple/Google/Mozilla, clave del jardín, ubicación). Un cron a las 06:00 y 07:00 UTC envía a las 8:00 de Madrid lo que toca hoy (mismas reglas que la app, `app/rules.js`) y los avisos del tiempo, solo si hay algo. Cifrado Web Push y firma VAPID hechos en el Worker (clave privada en el secreto `VAPID_PRIVATE_JWK`) |
| `GET/PUT /garden/:clave` | Sincronización («clave del jardín», 16 caracteres). PUT envía el jardín entero; el Worker lo combina con lo guardado (gana el cambio más reciente por planta y registro, los borrados se guardan como marcas) y devuelve el resultado. Se guarda en KV bajo el hash de la clave. Quien tiene la clave lo lee y edita: así se comparte |
| `POST /event` | `{ device, events: [...] }` (texto plano, sin código) → suma recuentos anónimos al resumen del día (`stats:AAAA-MM-DD` en KV: eventos, dispositivos con hash, uso de la IA). La app los envía en lotes |
| `GET /stats?days=30` | Resúmenes por día para «Uso de la app». **Siempre** exige el código de acceso, aunque la IA esté abierta. Incluye `u`: consultas de IA por jardín (`X-Usage`, un hash anónimo del jardín sincronizado o del móvil) y tipo: `care`, `care_edit`, `care_upgrade`, `care_explore`, `calendar`, `identify`; `*_hit` = respondidas desde la memoria (gratis); `limit`, `error` |
| `POST /calendar` | `{ name, species, lat, lon, place }` → calendario de tareas del año (`tasks`: tipo, título, cómo, meses, `matureOnly` = solo para plantas adultas) y riesgos (`risks`: hongos, caracoles, quemaduras, viento). Se pide aparte y en segundo plano porque tarda más. Memoria propia (`cal:`). Cabecera `X-Access-Code` obligatoria |
| `POST /care` | `{ name, lat, lon, place }` → ficha de cuidados para todo el año: especie, luz que pide (`sunNeed`: sun/partial/shade) y si el sol directo la perjudica (`sunSensitive`), temperatura mínima (`minTemp`), encaje con ese clima (`climateFit` ok/warn/no + `climateNote`), y «sobre la planta» (`plantIn`, `potAdvice`, `windSensitive`, `plantMonths`, `plantWhen`, `matureSize`, `matureNote`, `bloomMonths`, `bloomWhat`, `difficulty`, `buyTips`, `toxic`, `toxicNote`, `invasive`), `seasons` (riego y abono por estación), `tips` (un consejo por estación), heladas, notas para todo el año, confianza y `alternatives` (otras plantas que se llaman igual, p. ej. «jazmín» → falso jazmín). Si el nombre no es una planta responde `422 { error: "not_plant" }`. Si llega `month` (versiones antiguas de la app), añade también `waterEvery`/`feedEvery` de esa estación. Cabecera `X-Access-Code` obligatoria |
| `POST /chat` | «Chat» sobre tus plantas (`src/chat.js`): `{ messages: [{role, text, image?}], plants: [resumen de cada planta], focus, weather, date, place, lat }` → `{ reply, actions: [{type: add/log/edit, …}], used, limit }`. Claude o Gemini. No guarda la conversación (vive en el móvil) ni cambia nada: la app enseña cada acción y solo la guarda si la persona la confirma. `403 closed` si el chat no está abierto para esa persona, `402 chat_trial` o `chat_month` si ha gastado sus mensajes |
| `POST /diagnose` | «¿Qué le pasa?»: `{ plant: {name, species, zone, pot, sun, waterEvery, lastWatered, lastFed, minTemp, frostSensitive}, symptoms: [...], note, image (JPEG base64, opcional), place }` → `{ isPlant, photo, photoSeen, urgency, summary, causes: [{title, likelihood, why, check, action}], watch, needMore }`. Claude o Gemini, sin memoria (cada respuesta es de una planta en un momento). **Si hay foto, la IA primero dice qué ve y si coincide con la planta indicada** (`photo`: `coincide` · `otra_planta` · `no_es_planta` · `dudosa` · `sin_foto`): con `otra_planta` o `no_es_planta` no se diagnostica (`causes` vacío) y la consulta se registra como `not_plant`, así que **no gasta** uno de los diagnósticos del mes (5 gratis, 30 Premium). Cuenta en la cuota diaria. Prueba: `node tools/test-diagnose.mjs` |
| `POST /hit` · `GET /stats/web` | Visitas a la landing y al blog (`track.js`). `/hit` recibe `{ path, ref }` (texto plano; `ref` es solo el host de origen), solo si viene de florvia.app, y cuenta **una persona por día y página** con una huella diaria no reversible (salada con `ACCESS_CODE`, se borra a los 2 días). Cada visita se clasifica por su User-Agent (`person`, `search`, `ai`, `preview`, `bot`): los robots no se descartan, se muestran aparte. `/stats/web?days=30` (código de acceso) alimenta la tarjeta «Visitas a la web» de «Uso de la app». Tablas `pv_*` en `schema.sql` |
| `POST /ci-alert` | `{ subject, text }` → manda un correo a la dirección de avisos (`NOTIFY_EMAIL`, por Email Routing, igual que los comentarios). Lo usa la acción de GitHub `.github/workflows/blog-check.yml` cuando falla la comprobación del blog. Exige la cabecera `X-CI-Token` igual al secreto `CI_ALERT_TOKEN` del Worker |
| `GET /check` | Dice si el código de acceso enviado (`X-Access-Code`) vale: 200 o 401. La app lo usa en Ajustes → Asistente IA |
| `POST /suggest` | «Ideas de plantas nuevas»: `{ site: {name, sun, every, mins, desc}, prefs: [...], note, owned: [...], place, lat, lon }` → `{ picks: [{commonName, species, why, fit, sunNeed, waterDays, size}], provider }`. Cadena de IA como `/care`; memoria propia (`suggest:v1:`, no gasta si se repite la misma búsqueda); cuenta en el límite mensual `suggest` |
| `POST /place` | «¿Dónde está mejor?»: `{ name, species, needs: {sunNeed, sunSensitive, minTemp, frostSensitive, windSensitive, waterDays, inPot}, current, zones: [{name, sun, every, mins, desc}], place, lat, lon }` → `{ zones: [{name, fit, note}], best, bestWhy, seasonal: [{season, zone, why}], summary }`. Memoria propia (`place:v1:`) |
| `GET /me` | El plan de quien pregunta, según `X-Key` (jardín sincronizado, comprobado en el servidor) o `X-Device`: `{ plan (free, trial, premium o lifetime; `trial` = el mes gratis de Premium, 30 días desde el más tardío de su primer uso y `meta.paywall_start`), premium, enforced, start, trialEnds, freeLimits, limits, used: {suggest, identify, diagnose}, synced, lifetimeLeft }`. Los límites (`PLAN_LIMITS` en `worker.js`) solo se aplican desde `meta.paywall_start` (2026-10-19); antes todo es gratis y quien ya usaba la app es «founder» |
| `POST /premium/intent` | «Quiero Premium»: `{ choice: monthly\|yearly\|lifetime, contact? }` → apunta el interés (tabla `premium_intent`; aún no hay pagos) y avisa por correo y push. 10 al día por móvil |
| `POST /apple/sync` · `POST /apple/webhook` | Premium comprado en la app de iPhone (`worker/src/apple.js`). `/apple/sync` (con `X-Key`) recibe de la app las compras firmadas por Apple; `/apple/webhook` recibe los avisos de Apple (renovación, cancelación, devolución). El Worker comprueba la firma de Apple y guarda el plan en `entitlements` con `source = apple`. Sin secretos. Puesta en marcha: `docs/APPSTORE-PAGOS.md` |
| `POST /feedback` · `GET /feedback` · `POST /feedback/status` | Comentarios (Ajustes → Enviar un comentario y formulario de la web). `POST`: `{ type, text, contact?, tech?, website }` (`website` es una trampa para robots; las preguntas exigen correo; 5 al día por conexión o móvil); se guarda en D1 y avisa por correo y push. `GET` (código de acceso): comentarios, cuántos son nuevos y los errores de 14 días agrupados. `POST /feedback/status`: `{ id, status: new\|read\|done }` |
| `POST /error` | Errores técnicos del navegador de la app: `{ msg, device, garden, version, at }`; 10 al día por móvil; se borran a los 90 días |
| `GET /stats2?days=30` | El informe del panel privado (`panel/`) desde D1 (código de acceso): real contra pruebas, personas, IA por función con tokens, interés en Premium, cuentas por plan (`accounts`) y procedencia del blog (`refs`). Es la que lee el panel; `/stats` (KV) es la versión antigua |
| `GET /person?id=` · `GET /news?since=` | Para el panel (código de acceso): lo que ha hecho una persona, día a día, con las respuestas de la IA guardadas; y qué hay de nuevo desde una fecha (ms). Solo uso real. |
| `POST /internal` · `POST /usage/label` · `POST /usage/delete` | Marcar este móvil como tuyo (`{ on }`, no cuenta como uso real), poner un nombre a una persona del uso (`{ id, label }`), y «Borrar mis datos del servidor» (quita sus filas de uso, comentarios, errores, nombres y marcas). Los dos primeros exigen el código de acceso |
| `POST /push/admin` | Activa o desactiva el aviso de comentarios nuevos en este dispositivo (`{ sub, on }`, código de acceso) |
| `POST /email/start` · `POST /email/verify` | Email de la persona (`worker/src/email.js`). `start`: `{ email }` → envía un código de 6 cifras (Resend); `{ error: later }` si hoy no se puede enviar y `wait` si esa dirección ya ha pedido varios. `verify`: `{ email, code, key }` o `{ token, key }` (el enlace del correo) → `{ key, existing, email }`: la clave del jardín de ese email, o la enviada si no tenía. Vale 10 minutos, una vez y 5 intentos |
| `POST /garden/move` | `{ from, to }` (dos claves): al juntar dos jardines, el plan pagado en el primero pasa al segundo |
| `DELETE /garden/:clave` · `DELETE /share/:id` | Borrar la copia sincronizada (y sus avisos, y el vínculo con Google si lo tuvo) o una copia compartida |

- **Proveedor de IA:** `PROVIDER` en `wrangler.toml` es una lista: responde el primero que pueda. Hoy: Claude Sonnet 5.6 (de pago), dos modelos de Gemini (gratis) y Workers AI (`MODEL`, gratis, sin fotos). Claude necesita el secreto `ANTHROPIC_API_KEY`; sin él se salta y todo funciona con Gemini. `CLAUDE_DAILY_LIMIT` (50) es el máximo de consultas a Claude al día entre todas las personas (tabla `claude_calls`): al llegar, avisa a Noza y responde Gemini hasta mañana (día UTC). `0` lo apaga. `CLAUDE_EFFORT` (`low`) es cuánto piensa antes de responder. Prueba: `node tools/test-claude.mjs`.
- **Chat:** `CHAT_MODE` = `off` (nadie), `internal` (solo los móviles y jardines marcados como de Noza) u `on` (todos, con 5 mensajes de prueba por persona, una vez). Los de Noza tienen 80 al mes. `CHAT_DAILY_LIMIT` (60) es el máximo de mensajes a Claude al día entre todas las personas, aparte de `CLAUDE_DAILY_LIMIT`; al llegar responde Gemini. El plan de 5 € con chat aún no se puede comprar: falta crearlo en Polar y Apple y conectarlo (`chatAccess`). La app solo enseña el chat si `/me` dice `chat.open`.
- **Protecciones:** solo acepta peticiones desde la web publicada y desde localhost (`ALLOWED_ORIGINS`); código de acceso (secreto `ACCESS_CODE`, copia local en `worker/.access-code`, que no se sube a git) **activable con `REQUIRE_CODE`** (desde el 2026-10-02 está en `off` para compartir la app en familia; la app lo detecta con `GET /health`); tope diario total (`DAILY_LIMIT`) y por conexión (`IP_DAILY_LIMIT`). Con Claude (de pago) y la IA abierta, el gasto lo limita `CLAUDE_DAILY_LIMIT`.
- **Fallos de la IA y avisos a Noza:** cuando todos los modelos fallan, el Worker distingue `quota` (503: Google o Cloudflare se han quedado sin consultas gratis; mensaje «La IA está saturada o ha llegado a su límite por hoy…») de `ai` (502: cualquier otro fallo). `limit` (429) es el tope propio `DAILY_LIMIT`. Cada tipo se cuenta aparte en «Uso de la app» (tope diario, cuota, otros fallos, «no era una planta»), junto con las consultas de hoy (`cap`). Avisos por **correo y push** a Noza, **una vez por tipo y día** (marca `alert:<tipo>:<día>` en KV): cuota agotada de todos los modelos (`quota-all`), un modelo sin cuota con otro que responde (`quota-model:<modelo>`), 80 % del tope diario (`cap80`) y tope alcanzado (`cap100`). Ninguno de estos fallos gasta los diagnósticos o consultas del mes de nadie. Prueba: `node tools/test-ai-alerts.mjs`.
- **Memoria:** guarda cada respuesta 180 días por planta y zona de ~100 km (vale para todo el año), así que repetir una planta no gasta. No guarda las respuestas de confianza baja.

```bash
cd worker
npm install
npx wrangler deploy                       # publicar
npx wrangler secret put ACCESS_CODE       # cambiar el código de acceso
npx wrangler secret put ANTHROPIC_API_KEY # clave de Claude (platform.claude.com)
npx wrangler secret put RESEND_API_KEY    # envío de los códigos por correo (resend.com); sin ella la app no pide el email
npx wrangler secret put CI_ALERT_TOKEN    # clave del aviso por correo del blog (el mismo valor va en el secreto de GitHub CI_ALERT_TOKEN)
echo 'ACCESS_CODE=local-test' > .dev.vars && npx wrangler dev --port 8788   # probar en local
```

## Backlog

El backlog vive en GitHub Issues, en el repositorio privado [jnozaleda/mygarden-backlog](https://github.com/jnozaleda/mygarden-backlog/issues) (desde el 2026-10-02). Las ideas que estaban aquí se pasaron a issues (#7–#17).

## Notas de la mudanza (2026-10)

- El Worker se llama aún `my-garden-api` (nombre interno; la app usa api.florvia.app y `workers_dev = true` mantiene la dirección antigua viva). Este repositorio es ahora su fuente de verdad: `cd worker && npx wrangler deploy`.
- Las claves de almacenamiento del navegador siguen empezando por `mj_` (cambiarlas borraría datos de la gente).
- Contacto: hello@florvia.app (Cloudflare Email Routing, reenvía al correo del autor).

## Retomar el trabajo en otra sesión
`node tools/contexto.mjs "lo que quieres hacer"` imprime un texto listo para pegar en un prompt: el contexto de `docs/CONTEXTO.md` más el estado real del repo (rama, versión, últimos cambios). Con `--copiar` lo copia al portapapeles. Si cambia algo importante del proyecto, actualiza `docs/CONTEXTO.md`.

### Terraza

Terraza (en la app, «Mapa»; con una planta elegida, «Mejores sitios») es una página aparte (`app/luz/`), que se abre desde su zona en Jardín, con la misma barra inferior que la app: si cambias la barra en `app/index.html`, cámbiala también en `app/luz/index.html`. La terraza se guarda en IndexedDB. Al activar la sincronización de la terraza, los dispositivos usan la misma clave del jardín en la cabecera X-Key. GET y PUT /terrace?revision= gestionan una copia completa de hasta 12 MB. La revisión evita sobrescribir cambios simultáneos. Cada dispositivo comprueba los cambios al abrir el mapa, al recuperar la conexión o el foco y cada minuto con el mapa visible. El enlace de solo lectura del jardín no la incluye. Al borrar los datos del servidor también se borra la terraza.

El escaneo da tres vueltas (de frente, arriba y abajo). `app/luz/vision/segment.js` dice qué hay en cada foto, sin guardarla, y `app/luz/dome.js` saca de ahí el cielo, los techos y la distancia y altura de los muros. La distancia sale del ángulo al pie del muro y de la altura del móvil. Con el escaneo se guarda qué se vio en cada dirección (números, no fotos), así que «Recalcular modelo 3D» puede volver a sacar los muros sin escanear. Una pared blanca lisa y cercana suele salir como cielo: `wallsNotSky` lo corrige, porque el cielo nunca baja del horizonte. Prueba: `node tools/test-dome.mjs`.

«Medir muros con foto o vídeo» (`app/luz/photo.js`) calcula solo la altura de los muros: la persona marca en el plano dónde estaba y qué muros se ven, y en cada uno ajusta dos líneas sobre la imagen. Con la distancia que ya midió el escaneo sale la altura. La imagen no sale del móvil ni se guarda. Se prueba con `node tools/test-photo.mjs`.

El escaneo es uno por jardín y no dice de qué zona es. Con una sola zona exterior con nombre, es de esa; con varias, la persona lo elige (`mj_map_zones`). La página guarda además una imagen pequeña del mapa (`mj_map_shot`, `savePicture`) que Jardín enseña en la zona. Las dos cosas se quedan en cada móvil, no se sincronizan.

«Eliminar terraza escaneada» (mapa, Opciones; `eraseTerrace` en `app/luz/cloud.js`) deja el ejemplo con la marca `erased`. Esa marca hace que se suba al jardín, para que la terraza se borre también en los otros dispositivos. Las plantas pierden su punto.

La ficha de la planta (pestaña Ahora, «Su sitio», `placeCard`) enseña el dibujo del mapa con su punto (`mj_map_dots`), si el sitio le va bien y el botón para cambiarlo. Cada planta puede tener su sitio en el mapa: se elige en «Elige una de tus plantas», se toca el suelo y «Colocar … aquí» (o «Mover … aquí» si ya tenía sitio). Se guarda en la propia planta (`spot`: distancia al primer punto escaneado, horas de sol de cada mes) y viaja con el jardín. Su sol pasa a ser el de ese sitio. Si la planta cambia de zona, pierde el sitio. El sol de la zona sale de la media de los escaneos (`mj_map_sun`): se pone solo si la zona no tenía ninguno; si no coincide con el que puso la persona, se ofrece «Usar lo medido».

La invitación al aviso diario (`pushCard`) sale en Hoy después de apuntar un riego. Tras un «Ahora no» vuelve una sola vez, al mes (`mj_push_no`).

La app enseña Terraza en un marco a pantalla completa que se queda cargado al cambiar de pestaña (`openTerrace` en `app/app.js`). Lo que obliga a volver a cargarla está en `terraceShown` (`app/luz/bar.js`). La página también funciona sola, en `/app/luz/`.

Antes del primer despliegue del Worker, aplicar worker/terrace.sql a la base D1 florvia-usage. Pruebas con Node 24 o superior mediante node tools/test-terrace.mjs y node tools/test-terrace-sync.mjs.
