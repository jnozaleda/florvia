// Florvia — plant inventory, care log and weather-aware reminders. Plain template strings,
// data in localStorage (phase 1: this device only). Actions are wired by data-action attributes.

import { tr, lang, detectLang, translateDom, withLang } from "./i18n.js";
import { setSky } from "./sky.js?v=20261230z";
import { fetchWeather, searchCities, parseCoords, weatherKind } from "./weather.js?v=20261230z";
import {
  CARE, SEASONS, SEASON_LABEL, dueTasks, nextWaits, whenLabel, rainCredits, irrigationRain, lastDone, upcomingTasks, monthTasks, weatherChecks, taskWindow, weatherAlerts, nextDue, daysBetween, intervalFor, seasonOf, nextSeasonStart, irrigated, plantLabel, addDays, groupGardenTasks, SUN_LABEL, SUN_NEED_LABEL, exposureOf, sunAdvice, sunFit, zoneReason, fitReport, irrigationChecks , isIndoor, indoorGuess } from "./rules.js?v=20261230z";
import { gardenSummary, turnsFor, replyHtml, actionCard } from "./chat.js?v=20261230z";
import { buildICS } from "./calendar.js?v=20261230z";
import { scrubPlant } from "./clean.js?v=20261230z";
import { mergeGardens, gardenDoc, hashesOf, stampChanges, docHash, newKey, formatKey, parseKey, fetchGarden, putGarden, needsPush } from "./sync.js?v=20261230z";
import { esc, localToday, fmtDate, ICONS, DIAG_SYMPTOMS, SG_PREFS, RATE_REASONS, SEASON_ICON, speciesFacts, tipsHtml, diagResultHtml, placeAdviceHtml } from "./shared.js?v=20261230z";
import { isNative, bootNative, shareAny, apnsEnv, nativeToken, nativePushOn, nativePushOff, nativePushResume, appUrl, saveFileNative, storePrices, storeBuy, storeRestore, storeActive } from "./native.js?v=20261230z";

// En la app de iOS: recupera el jardín de la copia nativa y prepara cámara, enlaces y compartir.
await bootNative();
// The copy just brought back can hold another language; the texts were already chosen, so start again.
if (detectLang() !== lang()) { location.reload(); await new Promise(() => {}); }
translateDom();

const DEFAULT_LOC = { name: "Madrid", lat: 40.4168, lon: -3.7038 };
// Backend (worker/): fills a plant's care sheet with AI. Needs the access code from Ajustes.
const API = "https://api.florvia.app";
const $ = (id) => document.getElementById(id);
// The four seasonal tips, in the order of the garden's hemisphere.
const tipsList = (tips) => tipsHtml(tips, here().lat);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const here = () => state.loc ?? DEFAULT_LOC;
// No zoom with two fingers: iOS Safari ignores user-scalable=no, so its own pinch gestures are stopped here (Android follows the viewport tag).
for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

// ---------- Storage ----------
const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

const state = {
  data: store.get("mj_data", { plants: [], log: [] }),
  loc: store.get("mj_loc", null),
  tab: "today", // the app always opens on Hoy
  zone: null, // the zone open inside Jardín ("" = plants without a zone), or null
  weather: null,
  weatherError: false,
};

state.data.plants.forEach(scrubPlant);

// Sync bookkeeping (see «Sync» below): what each plant/log entry looked like at the last save.
let syncHashes = hashesOf(state.data);
let pushTimer = null;
let syncStatus = { at: store.get("mj_sync", {})?.at ?? null, error: null, devices: store.get("mj_sync", {})?.devices ?? 0 };

function save() {
  // A paused zone switches irrigation off for its plants (they keep «tiene riego»).
  for (const p of state.data.plants) {
    p.irrigationOff = Boolean(p.autoWater && pausedZones().includes(p.zone || ""));
    if (!p.irrigationOff) delete p.irrigationOffSince;
    else p.irrigationOffSince ??= localToday();
  }
  syncHashes = stampChanges(state.data, syncHashes);
  if (syncKey()) schedulePush();
  if (!store.set("mj_data", state.data)) alert(tr`No se ha podido guardar: el almacenamiento del navegador está lleno. Prueba con fotos más pequeñas o exporta una copia.`);
}

const plantById = (id) => state.data.plants.find((p) => p.id === id);

// ---------- Dates ----------
// When a care task is due, relative to today (negative = late).
function relDue(n) {
  if (n === 0) return tr`Hoy`;
  if (n === 1) return tr`Mañana`;
  if (n > 1) return tr`En ${n} días`;
  return n === -1 ? tr`Atrasado 1 día` : tr`Atrasado ${-n} días`;
}

// ---------- Weather ----------
let weatherAt = 0; // when the forecast was last fetched
// Rain that already fell counts as a watering (rules.js rainCredits): written to the log so it syncs and can be undone.
// Only with a location the user chose: the default (Madrid) is not their garden's weather.
function applyRain() {
  if (!state.loc || !state.weather) return;
  const add = rainCredits(state.data.plants, state.data.log, state.weather, localToday(), state.data.deleted ?? {});
  if (!add.length) return;
  state.data.log.push(...add);
  save();
}
// Today's tasks, with the waterings that wait for the rain apart. What each one waits for is remembered on this phone (mj_waits), to say so
// if the rain falls short; the 08:00 push keeps its own in the Worker.
function todayTasks() {
  const today = localToday();
  const prev = store.get("mj_waits", {});
  const all = dueTasks(state.data.plants, state.data.log, state.weather, today, here().lat, 0, prev);
  if (state.weather) {
    const next = nextWaits(prev, all, today);
    if (JSON.stringify(next) !== JSON.stringify(prev)) store.set("mj_waits", next);
  }
  const waiting = all.filter((t) => t.advice?.kind === "wait");
  return { tasks: all.filter((t) => t.advice?.kind !== "wait"), waiting, waitOn: Object.fromEntries(waiting.map((t) => [t.plant.id, t.advice.on])) };
}
async function loadWeather() {
  state.weather = null; state.weatherError = false;
  render();
  try { state.weather = await fetchWeather(state.loc ?? DEFAULT_LOC); weatherAt = Date.now(); applyRain(); } catch { state.weatherError = true; }
  render();
}
// Back to the app after a while: refresh the forecast without blanking the screen.
async function refreshWeather() {
  try { state.weather = await fetchWeather(state.loc ?? DEFAULT_LOC); state.weatherError = false; weatherAt = Date.now(); applyRain(); render(); } catch { /* keep what is on screen */ }
}

// The weather card: today large, the next six days with a rain bar each, and the alerts (or a
// single calm line) underneath.
function forecastCard(alerts = []) {
  if (state.weatherError) return `<section class="card"><p class="muted">${tr`No se ha podido cargar la previsión.`}</p><div class="row" style="margin-top:10px"><button class="btn small secondary" data-action="retry-weather">${tr`Reintentar`}</button></div></section>`;
  if (!state.weather) return `<section class="card"><p class="muted">${tr`Cargando el tiempo…`}</p></section>`;
  const { days, today } = state.weather;
  const t = days[today];
  const k = weatherKind(t.code);
  const rainLine = t.rain >= 1 ? tr`${Math.round(t.rain)} mm de lluvia` : tr`sin lluvia`;
  const next = days.slice(today + 1, today + 7).map((d) => {
    const w = weatherKind(d.code);
    const pct = Math.min(100, Math.round((d.rain / 20) * 100));
    return `<div class="wx-day"><span>${fmtDate(d.date, { weekday: "short" }).replace(".", "")}</span>${ICONS[w.kind]}<b>${Math.round(d.max)}°</b>
      <span class="wx-bar" aria-hidden="true"><span style="height:${pct}%"></span></span><span class="wx-mm">${d.rain >= 1 ? Math.round(d.rain) : ""}</span></div>`;
  }).join("");
  const alertRows = alerts.length
    ? alerts.map((a) => `<div class="wx-alert ${a.level}">${ICONS[a.kind] ?? ICONS.alert}<div><strong>${esc(a.title)}</strong><span>${esc(a.text)}</span></div></div>`).join("")
    : `<div class="wx-calm">${ICONS.circleCheck}${tr`Sin heladas, calor extremo ni viento fuerte`}</div>`;
  return `<section class="card wx">
    <div class="wx-now"><span class="wx-ico ${k.kind}">${ICONS[k.kind]}</span><span class="wx-temp">${Math.round(t.max)}°</span>
      <div class="wx-desc">${k.label}<small>${tr`Mín. ${Math.round(t.min)}° · ${rainLine}`}</small></div></div>
    <div class="wx-days">${next}</div>
    ${alertRows}
  </section>`;
}

// ---------- Views ----------
// The generated picture of a plant (img/estilo/plantas.js, the same as on the web): the texture of its group and a line drawing of its
// shape, for plants without a photo. Without that script (offline on first load), the sprout icon.
function genArt(p) {
  const A = window.FlorviaArte;
  if (!A) return ICONS.sprout;
  const lk = A.look(p.name, p.species, p.group);
  return `<span class="gen-art" style="background-image:url(/explorar/img/grupo-${lk.texture}.webp);background-position:${lk.seed % 100}% ${(lk.seed >>> 8) % 100}%">${A.art(lk.kind, lk.seed)}</span>`;
}
// The season pictures (img/estilo, tools/creatividades.py): texture + white line drawing.
const SEASON_ART = { spring: "primavera", summer: "verano", autumn: "otono", winter: "invierno" };
const seasonArt = (season, cls = "crea") => `<span class="${cls}" style="background-image:url(/img/estilo/${SEASON_ART[season]}.webp)"><img src="/img/estilo/${SEASON_ART[season]}.svg" alt="" /></span>`;
function thumb(plant, cls = "thumb") {
  const src = plant.photo || plant.refPhoto?.url;
  return src ? `<img class="${cls}" src="${esc(src)}" alt="" />` : `<span class="${cls} placeholder gen">${genArt(plant)}</span>`;
}

// Discreet traits on the plant list: water need this season as 1–3 drops (≤3 days much, ≤7 medium,
// more = little) and a snowflake for frost-sensitive plants.
function traits(p) {
  const every = intervalFor(p, "water", seasonOf(localToday(), here().lat));
  const level = !every ? 0 : every <= 3 ? 3 : every <= 7 ? 2 : 1;
  const drops = level ? `<span class="t-drops" aria-label="${tr`Riego ${["", tr`bajo`, tr`medio`, "alto"][level]}`}">${[1, 2, 3].map((i) => `<span class="${i <= level ? "on" : ""}">${ICONS.droplet}</span>`).join("")}</span>` : "";
  const frost = p.frostSensitive ? `<span class="t-frost" aria-label="${tr`Sensible a heladas`}">${ICONS.snow}</span>` : "";
  // Light it asks for, with the same icons as the selector in Editar: sun, cloud (partial shade), umbrella (shade).
  // A plant that burns in direct sun needs shade whatever else it says.
  const need = !p.sunNeed ? null : p.sunSensitive ? "shade" : p.sunNeed;
  const light = need ? `<span class="t-light" aria-label="${p.sunSensitive ? tr`Sensible al sol directo: sombra` : tr`Pide ${SUN_NEED_LABEL[need]}`}">${ICONS[LIGHT_ICON[need]]}</span>` : "";
  return drops || light || frost ? `<span class="p-traits">${drops}${light || frost ? `<span class="t-line">${light}${frost}</span>` : ""}</span>` : "";
}

function emptyGarden() {
  return `<section class="card empty"><div class="big">${ICONS.sprout}</div><p class="muted">${tr`Aún no tienes plantas. Añade la primera y te diremos cuándo regarla, abonarla y cuándo el tiempo cambia el plan.`}</p><button class="btn" data-action="new-plant">${tr`Añadir planta`}</button></section>`;
}

// How Florvia is being used: from the installed app or a browser tab, and on which system (counted on each opening, #68).
const isStandalone = () => isNative || matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const osName = () => (isIOS() ? "ios" : /Android/.test(navigator.userAgent) ? "android" : "other");
let installEvt = null; // Chrome/Android: its own «Instalar» prompt, kept to offer it from our button
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; });
addEventListener("appinstalled", () => { installEvt = null; });

// «Hoy» with an empty garden: one thing to do, a photo of the first plant (the weather comes once there is something to look after).
// In the app just installed on an iPhone, it first offers to bring the garden from Safari (see handoffCard).
function firstPlantCard() {
  const ai = aiGo();
  return `${handoffCard()}<section class="card first-plant">
    <span class="crea" style="background-image:url(/img/estilo/paso1.webp)"><img src="/img/estilo/paso1.svg" alt="" /></span>
    <h2>${tr`Empieza por tu primera planta`}</h2>
    <p class="muted">${ai ? tr`Hazle una foto: la reconozco y preparo su riego y abono para ${esc(here().name)}.` : tr`Dime cuál es y te diré cuándo regarla y abonarla.`}</p>
    ${ai ? `<label class="btn block">${ICONS.camera}${tr`Hacer una foto`}<input type="file" id="firstPhotoInput" accept="image/*" hidden /></label>` : ""}
    <div class="two-btns"><button type="button" class="btn ${ai ? "secondary" : ""}" data-action="new-plant">${tr`Escribir su nombre`}</button><button type="button" class="btn secondary" data-action="explore-open">${tr`Ver ideas`}</button></div>
    <div class="fp-links"><button type="button" class="link-btn" data-action="garden-back">${tr`Ya tengo un jardín`}</button></div>
  </section>`;
}

// A plant whose sheet was ready but the alta was closed: it waits here (with its sheet, so no new AI call) for 14 days.
const DRAFT = "mj_add_draft";
function saveDraft(w) {
  const keep = { ...w, nick: $("wizNick")?.value ?? w.nick, zone: $("wizZone")?.value ?? w.zone, identify: null, altPhotos: undefined, autoAdd: false };
  if (!store.set(DRAFT, { wiz: keep, photo: draftPhoto, at: Date.now() })) store.set(DRAFT, { wiz: keep, photo: null, at: Date.now() });
  track("add_draft");
}
function draftCard() {
  const d = store.get(DRAFT, null);
  if (!d?.wiz) return "";
  if (Date.now() - d.at > 14 * 86400000) { localStorage.removeItem(DRAFT); return ""; }
  const name = d.wiz.care?.commonName || d.wiz.name;
  const img = d.photo || d.wiz.refPhoto?.url;
  return `<section class="card draft-card">${img ? `<img class="thumb" src="${esc(img)}" alt="" />` : `<span class="thumb placeholder">${ICONS.sprout}</span>`}
    <div class="body"><b>${tr`${esc(name)}: a medio añadir`}</b><span class="muted small">${d.wiz.ai === "done" ? tr`Su ficha ya está hecha: añadirla no gasta otra consulta.` : tr`Sigue donde la dejaste.`}</span>
    <div class="row"><button type="button" class="btn small" data-action="draft-resume">${tr`Añadir`}</button><button type="button" class="btn small secondary" data-action="draft-discard">${tr`Descartar`}</button></div></div></section>`;
}

// «Guarda tu jardín»: for whoever has plants in a browser tab, not installed and not synced. Safari can wipe the data of a
// site not opened in 7 days. Closing it hides it for a week.
function keepCard() {
  if (isStandalone() || syncKey() || !state.data.plants.length || osName() === "other" || emailCard()) return "";
  if (Date.now() - store.get("mj_keep_off", 0) < 7 * 86400000) return "";
  if (!keepCard.seen) { keepCard.seen = true; track("keep_view"); }
  const n = state.data.plants.length;
  const yours = n === 1 ? tr`tu planta` : tr`tus ${n} plantas`;
  return `<section class="card keep-card"><button type="button" class="kc-x" data-action="keep-dismiss" aria-label="${tr`Ocultar una semana`}">${ICONS.x ?? "×"}</button>
    <span class="kc-ico">${ICONS.refresh}</span><div class="body"><b>${tr`Guarda tu jardín`}</b>
    <span class="muted small">${isIOS() ? tr`Lo estás usando desde Safari. Si pasas una semana sin entrar, Safari puede borrar ${yours}.` : tr`Lo estás usando desde el navegador: si borras sus datos o cambias de móvil, perderías ${yours}.`}</span>
    <div class="row"><button type="button" class="btn small" data-action="welcome-install">${tr`Instalar la app`}</button><button type="button" class="btn small secondary" data-action="${emailMode === "off" ? "open-sync" : "email-open"}">${emailMode === "off" ? tr`Sincronizar` : tr`Poner mi email`}</button></div></div></section>`;
}

// Terraza is a page of its own (app/luz/), shown in a frame that stays loaded: entering and leaving never loads it again.
let terrace = null, terraceReady = false, terraceWanted = 0;
function loadTerrace() {
  if (terrace) return;
  terrace = document.createElement("iframe");
  terrace.className = "terrace";
  terrace.title = tr`Terraza`;
  terrace.allow = "camera; gyroscope; accelerometer; magnetometer; geolocation";
  terrace.src = "./luz/index.html?v=barra9";
  document.body.append(terrace);
}
function openTerrace() {
  loadTerrace();
  if (terraceReady) terraceReady = terrace.contentWindow.terraceShown?.() ?? false; // false: it needs to load again, for another plant or city
  if (terraceReady) return showTerrace();
  // The tab on screen stays until Terraza is drawn; if that takes long, its empty cards are shown.
  clearTimeout(terraceWanted);
  terraceWanted = setTimeout(showTerrace, 700);
}
function showTerrace() {
  clearTimeout(terraceWanted);
  terraceWanted = 0;
  if (sheet.open) { formDirty = false; sheet.close(); }
  document.body.classList.add("in-terrace");
}
function hideTerrace() {
  clearTimeout(terraceWanted);
  terraceWanted = 0;
  document.body.classList.remove("in-terrace");
}
// What the Terraza page calls (app/luz/bar.js and cloud.js).
window.florviaTerrace = {
  ready() { terraceReady = true; if (terraceWanted) showTerrace(); },
  leave(hash) {
    readTerrace();
    adoptMapSun();
    if (hash.startsWith("#ir-")) showTab(hash.slice(4));
    else if (hash === "#sincronizar-terraza") { showTab("more"); syncSheet(); }
    else backFromLight();
  },
  // Name of the screen it was opened from, for its back link.
  from: () => (state.tab === "plants" ? (state.zone === null ? tr`Jardín` : zoneName(state.zone)) : state.tab === "more" ? tr`Ajustes` : tr`Hoy`),
  // The plants that have a place on the map, and giving (or taking) one its place. Returns whether it was saved.
  spots: () => state.data.plants.filter((p) => p.spot).sort(byName).map((p) => ({ id: p.id, name: plantLabel(p), spot: p.spot })),
  place: (id, spot) => placePlant(id, spot),
  // The scanned terrace has been deleted there: no plant has a place on it any more, and the next scan can be of another zone.
  erased() {
    state.data.plants.forEach((p) => { if (p.spot) { forgetSpot(p); scrubPlant(p); } });
    localStorage.removeItem(MAP_ZONES);
    save();
    setTerrace(false);
    backFromLight();
    toast(tr`Terraza eliminada`);
  },
  // It has saved a new picture of the map (MAP_SHOT), or has none left (deleted from another device).
  shot() { readTerrace(); adoptMapSun(); if (state.tab === "plants" && !document.body.classList.contains("in-terrace")) render(); },
  // Inside a frame the browser may not give the notch and the home bar.
  safe() {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    document.body.append(probe);
    const { paddingTop: top, paddingRight: right, paddingBottom: bottom, paddingLeft: left } = getComputedStyle(probe);
    const sides = { top, right, bottom, left };
    probe.remove();
    return sides;
  },
};
function showTab(tab) {
  hideTerrace();
  sessionStorage.removeItem("mj_light");
  if (["today", "plants", "chat", "more"].includes(tab)) state.tab = tab;
  state.zone = null;
  render();
  if (state.tab === "chat") { track("chat_open"); chatBottom(); } else scrollTo(0, 0);
}

// Whether the terrace has been scanned. Its plan lives in the Terraza page's own database (app/luz/), which is only read here.
// Until it is known nothing is shown, so nobody who has scanned is asked to do it.
let terraceScanned = null;
function readTerrace() {
  try {
    const req = indexedDB.open("florviaPlans", 1);
    let fresh = false;
    req.onupgradeneeded = () => { fresh = true; req.transaction.abort(); }; // never opened: leave its creation to Terraza
    req.onerror = (e) => { e.preventDefault(); if (fresh) setTerrace(false); };
    req.onsuccess = () => {
      const db = req.result;
      try {
        const all = db.transaction("plans").objectStore("plans").getAll();
        all.onsuccess = () => { db.close(); setTerrace(all.result.some((r) => (r?.snapshot ?? r)?.points?.some((q) => q.scan && !q.scan.demo))); };
        all.onerror = () => db.close();
      } catch { db.close(); }
    };
  } catch {}
}
function setTerrace(v) {
  if (terraceScanned === v) return;
  terraceScanned = v;
  if (v) { setTimeout(loadTerrace, 2500); adoptMapSun(); }
  if (["today", "plants"].includes(state.tab)) render();
}
// «¿Te aviso cuando toque otra vez?», right after a watering is logged, which is when the reminder makes sense. A «no» is asked
// once more a month later and then never again; it can always be turned on in Ajustes.
function pushCard(today) {
  if (store.get("mj_push", false) || emailCard() || keepCard() || trialNudge()) return "";
  const no = store.get("mj_push_no", { n: 0, at: 0 });
  if (no.n > 1 || (no.n === 1 && Date.now() - no.at < 30 * 86400000)) return "";
  if (!state.data.log.some((e) => e.type === "water" && e.date === today && !e.auto)) return "";
  const install = !isNative && isIOS() && !isStandalone(); // on iPhone only the installed app can
  if (!isNative && !install && !("serviceWorker" in navigator && "PushManager" in window && window.Notification && Notification.permission !== "denied")) return "";
  return `<section class="card keep-card push-card"><span class="kc-ico">${ICONS.bell}</span><div class="body"><b>${tr`¿Te aviso cuando toque otra vez?`}</b>
    <span class="muted small">${install ? tr`Un aviso a las 8:00 los días que haya algo que hacer. En iPhone hay que instalar antes la app.` : tr`Un aviso a las 8:00 los días que haya algo que hacer. Los demás, nada.`}</span>
    <div class="row"><button type="button" class="btn small" data-action="${install ? "welcome-install" : syncKey() && state.loc ? "push-on" : "open-push"}">${tr`Avísame a las 8:00`}</button><button type="button" class="btn small secondary" data-action="push-no">${tr`Ahora no`}</button></div></div></section>`;
}
// Invitation in Hoy: one at a time with the other cards, and closing it is for good (zones and plants keep theirs).
function scanCard() {
  if (terraceScanned !== false || store.get("mj_scan_off", false) || emailCard() || keepCard() || trialNudge()) return "";
  if (!state.data.plants.some((p) => !isIndoor(p))) return "";
  return `<section class="card keep-card scan-card"><button type="button" class="kc-x" data-action="scan-dismiss" aria-label="${tr`No volver a mostrar`}">${ICONS.x ?? "×"}</button>
    <span class="kc-ico">${ICONS.sun}</span><div class="body"><b>${tr`¿Cuánto sol da en tu terraza?`}</b>
    <span class="muted small">${tr`Escanéala girando con el móvil y verás dónde está mejor cada planta.`}</span>
    <div class="row"><button type="button" class="btn small" data-action="open-light">${tr`Escanear mi terraza`}</button></div></div></section>`;
}

// For whoever already had plants when the email started to be asked: nothing is blocked, and closing it hides it for a week.
function emailCard() {
  const n = state.data.plants.length;
  if (!n || !needsEmail() || Date.now() - store.get("mj_email_off", 0) < 7 * 86400000) return "";
  return `<section class="card keep-card email-card"><span class="kc-ico">${ICONS.mail}</span><div class="body"><b>${tr`Pon tu email`}</b>
    <span class="muted small">${tr`${n === 1 ? tr`Tu planta sigue` : tr`Tus ${n} plantas siguen`} aquí. Con tu email no ${n === 1 ? tr`la` : tr`las`} pierdes si cambias de móvil.${emailMode === "required" ? ` ${tr`Lo necesitarás para añadir más.`}` : ""}`}</span>
    <div class="row"><button type="button" class="btn small" data-action="email-open">${tr`Poner mi email`}</button><button type="button" class="btn small secondary" data-action="email-card-off">${tr`Más tarde`}</button></div></div></section>`;
}

// «Instalar Florvia». After the first plant it says why (tomorrow's reminder). On iPhone the installed app starts empty, so the
// garden is saved first (sync) and the installed app gets it back with a 4-digit code (Worker /handoff, same connection, 1 hour).
let handoff = null; // { state: "loading" | "ready" | "error", code }
function installSheet(plantName = "", plantId = "") {
  if (isNative) return; // la app instalada no se instala: nada que explicar
  const ios = isIOS();
  const standalone = isStandalone();
  if (!standalone) track("install_view");
  const name = plantName ? plantName.toLowerCase() : "";
  const steps = ios
    ? `<ol class="i-steps"><li><span class="i-ico">${ICONS.share}</span><span>${tr`Pulsa <b>Compartir</b>${/CriOS|FxiOS/.test(navigator.userAgent) ? ` ${tr`(en Safari: si no lo ves, abre florvia.app/app en Safari)`}` : tr`, abajo en Safari`}`}</span></li>
        <li><span class="i-ico">${ICONS.plus}</span><span>${tr`Elige <b>Añadir a pantalla de inicio</b>`}</span></li>
        <li><span class="i-ico app"><img src="icon-180.png" alt="" /></span><span>${tr`Ábrela desde el <b>icono nuevo</b>`}</span></li></ol>`
    : installEvt ? "" : `<ol class="i-steps"><li><span class="i-ico">⋮</span><span>${tr`Abre el menú del navegador`}</span></li><li><span class="i-ico">${ICONS.plus}</span><span>${tr`Elige <b>Instalar app</b> o <b>Añadir a pantalla de inicio</b>`}</span></li><li><span class="i-ico app"><img src="icon-180.png" alt="" /></span><span>${tr`Ábrela desde el <b>icono nuevo</b>`}</span></li></ol>`;
  const carry = ios && state.data.plants.length
    ? handoff?.state === "ready" ? `<p class="i-carry">${ICONS.circleCheck}<span>${tr`Tu jardín viene contigo. Al abrir la app instalada, escribe este código:`} <b class="i-code">${esc(handoff.code)}</b></span></p>`
      : handoff?.state === "error" ? `<p class="ai-status warn">${tr`No he podido guardar tu jardín para la app. Antes de instalarla, actívalo en Ajustes → Copia y datos.`}</p>`
      : `<p class="i-carry"><span class="spinner" aria-hidden="true"></span><span>${tr`Guardando tu jardín para que venga contigo…`}</span></p>` : "";
  openSheet(`<div class="sheet-head"><h2>${tr`Instalar Florvia`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    ${standalone ? `<p class="ai-status ok">${tr`Ya estás usando Florvia instalada.`}</p>` : `
    <span class="crea i-art" style="background-image:url(/explorar/img/luz-entre-hojas.webp)"><img src="/img/estilo/paso3.svg" alt="" /></span>
    <h3 class="q">${name ? tr`¿Te aviso mañana de regar tu ${esc(name)}?` : tr`Tenla en tu pantalla de inicio`}</h3>
    <p class="muted">${ios ? tr`En iPhone, los avisos solo llegan si pones Florvia en tu pantalla de inicio. Son 3 toques:` : tr`Se abre como una app, sin la barra del navegador, y te puede avisar cada mañana.`}</p>
    ${steps}${carry}
    <div class="sheet-actions">${!ios && installEvt ? `<button class="btn block" data-action="install-prompt">${ICONS.plus}${tr`Instalar Florvia`}</button>` : ""}<button class="btn block secondary" data-action="install-later" data-id="${esc(plantId)}">${plantId ? tr`Ahora no · ver mi ${esc(name)}` : tr`Ahora no`}</button></div>`}`, "install");
  if (ios && !standalone && state.data.plants.length && !handoff) prepareHandoff(plantName, plantId);
}
async function prepareHandoff(plantName, plantId) {
  handoff = { state: "loading" };
  try {
    if (!syncKey()) { activateSync(newKey()); await refreshUsageId(); }
    await pushNow();
    if (syncStatus.error) throw new Error("sync");
    const res = await fetch(`${API}/handoff`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: syncKey() }) });
    if (!res.ok) throw new Error("handoff");
    handoff = { state: "ready", code: (await res.json()).code };
    track("install_handoff");
  } catch { handoff = { state: "error" }; }
  if (sheet.open && sheet.dataset.view === "install") installSheet(plantName, plantId);
  setTimeout(() => { handoff = null; }, 50 * 60000); // the code lasts an hour on the server
}
// In the installed app with an empty garden: «¿Vienes de Safari?» + the code. Shown when the server has a garden waiting for this
// connection, or when the person asks for it («Ya tengo un jardín» still offers the email and the key).
let handoffUi = { checked: false, pending: false, open: false, error: "" };
function handoffCard() {
  if (isNative || !isStandalone() || state.data.plants.length) return "";
  if (!handoffUi.checked) {
    handoffUi.checked = true;
    fetch(`${API}/handoff`).then((r) => r.json()).then((b) => { if (b.pending) { handoffUi.pending = true; render(); } }).catch(() => {});
  }
  if (!handoffUi.pending && !handoffUi.open) return isIOS() ? `<div class="fp-links"><button type="button" class="link-btn" data-action="handoff-open">${tr`¿Ya añadiste plantas en Safari?`}</button></div>` : "";
  return `<section class="card handoff-card"><b>${tr`¿Vienes de Safari?`}</b><p class="muted small">${tr`Escribe el código de 4 cifras que te di antes de instalar y recupero tu jardín.`}</p>
    <div class="row"><input id="handoffCode" class="big-input" inputmode="numeric" maxlength="4" autocomplete="one-time-code" placeholder="0000" /><button type="button" class="btn" data-action="handoff-claim">${tr`Recuperar`}</button></div>
    ${handoffUi.error ? `<p class="ai-status warn">${esc(handoffUi.error)}</p>` : ""}</section>`;
}
async function handoffClaim() {
  const code = ($("handoffCode")?.value ?? "").replace(/\D/g, "");
  if (code.length !== 4) { handoffUi.error = tr`Son 4 cifras.`; return render(); }
  try {
    const res = await fetch(`${API}/handoff/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    if (res.status === 429) throw new Error(tr`Demasiados intentos. Prueba dentro de un rato, o usa «Ya tengo un jardín».`);
    if (!res.ok) throw new Error(tr`Ese código no vale o ha caducado (dura una hora). Puedes usar «Ya tengo un jardín» con tu email o con la clave.`);
    const { key } = await res.json();
    handoffUi = { checked: true, pending: false, open: false, error: "" };
    track("install_claimed");
    joinVia = "key";
    joinSheet(key);
  } catch (err) { handoffUi.error = err.message.length > 20 ? err.message : tr`No se ha podido conectar. Prueba otra vez.`; render(); }
}

// Last days of the free month of Premium: tell people before the limits start (nothing is shown the rest of the month).
function trialNudge() {
  if (!me || me.plan !== "trial" || !me.enforced || trialDaysLeft() > 5) return "";
  const n = trialDaysLeft();
  const F = me.freeLimits ?? {};
  return `<section class="card trial-nudge"><b>${n === 0 ? tr`Hoy termina tu mes de Premium gratis` : tr`Tu mes de Premium gratis termina ${n === 1 ? tr`mañana` : tr`en ${n} días`}`}</b>
    <p class="muted small">${tr`Después pasas al plan gratuito: ${F.plants ?? 8} plantas y ${F.suggest ?? 5} consultas al mes de cada función de IA. Si quieres seguir con todo, elige un plan.`}</p>
    <button type="button" class="btn small" data-action="open-premium">${tr`Ver opciones`}</button></section>`;
}
function todayView() {
  const today = localToday();
  const { plants, log } = state.data;
  const alerts = state.weather ? weatherAlerts(plants, state.weather, today).map((a) => ({ ...a, kind: ALERT_ICON[a.icon] })) : [];
  if (!plants.length) return trialNudge() + draftCard() + firstPlantCard();
  let html = trialNudge() + draftCard() + emailCard() + keepCard() + upgradeBanner() + forecastCard(alerts) + irrigationRainCard(today) + irrigationCard();

  // Para hoy: overdue and due today (tomorrow onwards lives in «Próximos días»).
  const { tasks, waiting, waitOn } = todayTasks();
  const rows = tasks.map((t) => `
    <div class="t-row">
      <span class="t-ico ${t.type}">${ICONS[TASK_ICON[t.type]]}</span>
      <div class="body">
        <div class="t-title">${CARE[t.type].label} ${esc(plantLabel(t.plant))}</div>
        ${t.type === "feed" && t.plant.feedTypes?.[seasonOf(today, here().lat)] ? `<div class="feed-type">${esc(t.plant.feedTypes[seasonOf(today, here().lat)])}</div>` : ""}
        <div class="t-when ${t.days < 0 ? "late" : ""}">${[t.days < 0 ? relDue(t.days) : "", t.plant.zone].filter(Boolean).map(esc).join(" · ") || tr`Hoy`}</div>
        ${t.advice ? `<div class="t-advice ${t.advice.kind}">${esc(t.advice.text)}</div>` : ""}
      </div>
      <button type="button" class="t-check" data-action="log" data-type="${t.type}" data-id="${t.plant.id}" aria-label="${tr`Marcar como hecho: ${CARE[t.type].label} ${esc(plantLabel(t.plant))}`}">${ICONS.check}</button>
    </div>`).join("");
  const upcoming = upcomingTasks(plants, log, today, here().lat, 7, waitOn);
  const firstNext = upcoming.find((d) => d.items.length);
  const empty = `<div class="t-empty"><span class="badge">${ICONS.check}</span><div><b>${tr`Nada pendiente hoy`}</b><span>${firstNext
    ? tr`Próxima tarea ${dayPhrase(firstNext.date, today)}: ${CARE[firstNext.items[0].type].label.toLowerCase()} ${esc(plantLabel(firstNext.items[0].plant))}`
    : tr`Sin tareas en los próximos 7 días`}</span></div></div>`;
  const toWater = tasks.filter((t) => t.type === "water").length;
  const allBtn = toWater > 1 ? `<button type="button" class="btn small secondary water-all" data-action="water-all">${ICONS.droplet}${tr`He regado todas (${toWater})`}</button>` : "";
  html += tasks.length
    ? `<section class="card"><div class="sec">${tr`Para hoy`} <span class="meta">${tasks.length}</span></div>${wateredAllRow(today)}${allBtn}${rows}</section>`
    : `<section class="card">${wateredAllRow(today)}${empty}</section>`;
  const push = pushCard(today);
  return html + (push || scanCard()) + rainWaitCard(waiting) + rainSkipCard(today) + doneTodayCard(today) + gardenWeekCard(today) + upcomingCard(today, upcoming) + locationNudge();
}

// «He regado todas»: logs a watering for each plant that asks for one today. It can be undone in one go while the app stays open;
// after that, one by one in «Hecho hoy».
let wateredAll = null; // { date, ids: the log entries it added }
function wateredAllRow(today) {
  const n = wateredAll?.date === today ? state.data.log.filter((e) => wateredAll.ids.includes(e.id)).length : 0;
  return n ? `<div class="done-row watered-all"><span class="tick">${ICONS.check}</span><span style="flex:1;min-width:0">${n === 1 ? tr`1 planta regada` : tr`${n} plantas regadas`}</span><button type="button" class="undo" data-action="water-all-undo">${tr`Deshacer`}</button></div>` : "";
}

const TASK_ICON = { water: "droplet", feed: "flask" };
const YEAR_TYPE = {
  prune: ["scissors", tr`Poda`], repot: ["sprout", tr`Trasplante`], treat: ["bug", tr`Tratamiento`], mulch: ["shovel", tr`Acolchado`],
  protect: ["snow", tr`Frío`], clean: ["leaf", tr`Limpieza`], harvest: ["leaf", tr`Cosecha`], other: ["check", tr`Otros`],
};
const MONTH_SHORT = [tr`ene`, tr`feb`, tr`mar`, tr`abr`, tr`may`, tr`jun`, tr`jul`, tr`ago`, tr`sep`, tr`oct`, tr`nov`, tr`dic`];
const WX_ICON = { rain: "cloud-rain", cold: "snow", heat: "flame" };

// When a year task is due: the last month of its window says «Hasta el 31 oct»; otherwise the range.
function windowLabel(w) {
  return w.lastMonth
    ? `<span class="yt-when soon">${ICONS.clock}${tr`Hasta el ${fmtDate(w.end, { day: "numeric", month: "short" })}`}</span>`
    : `<span class="yt-when">${ICONS.calendar}${MONTH_SHORT[Number(w.start.slice(5, 7)) - 1]} – ${MONTH_SHORT[Number(w.end.slice(5, 7)) - 1]}</span>`;
}

// «Esta semana en el jardín»: weather checks with plant names, then this month's tasks for all plants.
let weekAll = false;
// Ticks a grouped row: if every plant has it done, undo all; otherwise log it on those missing.
function toggleTasks(refs) {
  const today = localToday();
  const items = refs.map((ref) => {
    const [id, i] = ref.split(":");
    const p = plantById(id);
    const task = p?.yearTasks?.[+i];
    const w = task && taskWindow(task.months, today);
    return task && w && { p, task, ref, logs: state.data.log.filter((e) => e.type === "task" && e.ref === ref && e.date >= w.start) };
  }).filter(Boolean);
  if (items.every((x) => x.logs.length)) {
    const drop = new Set(items.flatMap((x) => x.logs));
    state.data.log = state.data.log.filter((e) => !drop.has(e));
  } else {
    const time = new Date().toTimeString().slice(0, 5);
    for (const x of items.filter((x) => !x.logs.length)) state.data.log.push({ id: uid(), plantId: x.p.id, type: "task", ref: x.ref, date: today, time, note: x.task.title });
    track("task_done");
  }
  save();
  render();
}

// «No aplica»: hides an AI year task for this plant (e.g. thinning grapes on a young vine). The task
// is marked off, not deleted, so log refs (plant:index) stay valid; its title is remembered so a
// fresh calendar from the AI doesn't bring it back. «Recuperar» in the year calendar undoes it.
const skipBtn = (x, reopen = false) => `<button type="button" class="yt-skip" data-action="task-skip" data-id="${x.plant.id}" data-i="${x.i}" ${reopen ? 'data-reopen="1"' : ""}>${tr`No aplica`}</button>`;
const removedLink = (p) => {
  const n = (p.yearTasks ?? []).filter((t) => t.off).length;
  return n ? `<button type="button" class="link-btn" data-action="task-restore" data-id="${p.id}">${tr`Recuperar ${n === 1 ? tr`1 tarea quitada` : tr`${n} tareas quitadas`}`}</button>` : "";
};
const sameTask = (a, b) => normTitle(a) === normTitle(b);
const normTitle = (t) => String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
function applyCalendar(plant, cal) {
  plant.yearTasks = (cal.tasks ?? []).map((t) => (plant.skippedTasks ?? []).some((s) => sameTask(s, t.title)) ? { ...t, off: true } : t);
  plant.risks = cal.risks ?? [];
}

function gardenWeekCard(today) {
  const { plants, log } = state.data;
  const checks = weatherChecks(plants, state.weather, today, zoneSun()).filter((c) => c.code !== "irrigation-pause");
  const items = groupGardenTasks(monthTasks(plants, log, today));
  if (!checks.length && !items.length) return "";
  const done = items.filter((x) => x.done).length;
  const shown = weekAll ? items : items.slice(0, 5);
  return `<section class="card">
    <div class="sec">${tr`Esta semana en el jardín ${items.length ? `<span class="meta">${tr`${done} de ${items.length}`}</span>` : ""}`}</div>
    ${items.length ? `<div class="progress"><span style="width:${Math.round((done / items.length) * 100)}%"></span></div>` : ""}
    ${checks.map((c) => `<div class="wx-flag">${ICONS[WX_ICON[c.kind]]}<div><b>${esc(c.title)}</b><span>${esc(c.text)}</span></div></div>`).join("")}
    ${shown.map((x) => `<div class="yt-row ${x.done ? "done" : ""}">
      <button type="button" class="yt-box" data-action="task-toggle" data-refs="${x.members.map((m) => m.ref).join(",")}" aria-pressed="${x.done}" aria-label="${x.done ? tr`Desmarcar` : tr`Marcar como hecha`}: ${esc(x.title)}">${ICONS.check}</button>
      <div class="body"><b>${esc(x.title)}</b><div class="yt-how">${esc(x.how)}</div>
        <div class="yt-meta">${x.members.map((m) => `<button type="button" class="yt-plant" data-action="open-plant" data-id="${m.plant.id}">${ICONS.sprout}${esc(plantLabel(m.plant))}</button>`).join("")}${x.members.length > 1 ? `<span class="yt-when">${tr`${x.members.length} plantas`}</span>` : ""}${x.done ? "" : windowLabel(x.window)}${x.done || x.members.length > 1 ? "" : skipBtn(x.members[0])}</div></div>
    </div>`).join("")}
    ${items.length > 5 ? `<button type="button" class="link-btn" data-action="toggle-week-tasks">${weekAll ? tr`Ver menos` : tr`Ver las ${items.length}`}</button>` : ""}
  </section>`;
}

// Ficha: «Este mes» (this plant's tasks + weather checks that name it) and the 12-month calendar.
function plantMonthCard(p, today) {
  const items = monthTasks([p], state.data.log, today);
  const checks = weatherChecks(state.data.plants, state.weather, today, zoneSun()).filter((c) => c.plantIds.includes(p.id));
  if (calendarPending.has(p.id)) {
    return `<section class="card"><div class="sec">${tr`Este mes`}</div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Preparando el calendario del año…`}</div></section>`;
  }
  if (!items.length && !checks.length) return "";
  const month = fmtDate(today, { month: "long" });
  return `<section class="card"><div class="sec">${tr`Este mes · ${month}${p.yearTasks?.length ? ` <span class="ai-mark">✦</span>` : ""}`}</div>${monthRows(p, items, checks).join("")}</section>`;
}
// The rows of «Este mes» for one plant: its year tasks and the weather checks that touch it.
function monthRows(p, items, checks) {
  return [
    ...items.map((x) => `<div class="yt-row right ${x.done ? "done" : ""}">
      <span class="yt-kind ${x.task.type}">${ICONS[YEAR_TYPE[x.task.type]?.[0] ?? "check"]}</span>
      <div class="body"><b>${esc(x.task.title)}</b><div class="yt-how">${esc(x.task.how)}</div>${x.done ? "" : `<div class="yt-meta">${windowLabel(x.window)}${skipBtn(x, true)}</div>`}</div>
      <button type="button" class="yt-box" data-action="task-toggle" data-id="${p.id}" data-i="${x.i}" data-reopen="1" aria-pressed="${x.done}" aria-label="${x.done ? tr`Desmarcar` : tr`Marcar como hecha`}: ${esc(x.task.title)}">${ICONS.check}</button>
    </div>`),
    ...checks.map((c) => `<div class="yt-row right"><span class="yt-kind weather">${ICONS[WX_ICON[c.kind]]}</span><div class="body"><b>${esc(c.title)}</b><div class="yt-how">${c.plantIds.length > 3 ? tr`Pasa en ${c.plantIds.length} plantas de tu jardín.` : esc(c.text)}</div><div class="yt-meta"><span class="yt-when wx">${ICONS.cloud}${tr`Por el tiempo`}</span></div></div></div>`),
  ];
}
// For the plant sheet: { name, count, rows } or "" when there is nothing this month.
function plantMonthParts(p, today) {
  const items = monthTasks([p], state.data.log, today);
  const checks = weatherChecks(state.data.plants, state.weather, today, zoneSun()).filter((c) => c.plantIds.includes(p.id));
  if (calendarPending.has(p.id) || (!items.length && !checks.length)) return null;
  const rows = monthRows(p, items, checks);
  const pending = items.filter((x) => !x.done).length + checks.length;
  return { name: fmtDate(today, { month: "long" }), rows, count: pending ? (pending === 1 ? tr`1 pendiente` : tr`${pending} pendientes`) : tr`Todo hecho` };
}

function yearCalendarCard(p, today) {
  const rows = [];
  // Feeding comes from the season table; the rest from the AI's year tasks, one row per type.
  const feedMonths = p.seasons ? [...Array(12).keys()].map((i) => i + 1).filter((m) => intervalFor(p, "feed", seasonOf(`2026-${String(m).padStart(2, "0")}-15`, here().lat))) : [];
  if (feedMonths.length) rows.push(["flask", tr`Abonado`, "feed", feedMonths]);
  const byType = {};
  for (const t of (p.yearTasks ?? []).filter((t) => !t.off)) (byType[t.type] ??= new Set()), t.months.forEach((m) => byType[t.type].add(m));
  for (const [type, months] of Object.entries(byType)) rows.push([YEAR_TYPE[type]?.[0] ?? "check", YEAR_TYPE[type]?.[1] ?? tr`Otros`, type, [...months]]);
  if (rows.length < 2) return removedLink(p) ? `<section class="card"><div class="sec">${tr`Calendario del año`}</div>${removedLink(p)}</section>` : "";
  const now = Number(today.slice(5, 7));
  return `<section class="card"><div class="sec">${tr`Calendario del año${p.yearTasks?.length ? ` <span class="ai-mark">✦</span>` : ""}`}</div>
    <div class="year"><span></span>${tr`EFMAMJJASOND`.split("").map((m, i) => `<span class="ym ${i + 1 === now ? "now" : ""}">${m}</span>`).join("")}
    ${rows.map(([icon, label, cls, months]) => `<span class="yr">${ICONS[icon]}${label}</span>` +
      [...Array(12).keys()].map((i) => `<span class="yc ${months.includes(i + 1) ? `on ${cls}` : ""} ${i + 1 === now ? "now" : ""}"></span>`).join("")).join("")}
    </div>${removedLink(p)}</section>`;
}
// For the plant sheet's fold: the grid, which months have any task, and a one-line summary of this month.
function yearCalendarParts(p, today) {
  const html = yearCalendarCard(p, today).replace(/^<section class="card"><div class="sec">[\s\S]*?<\/div>/, "").replace(/<\/section>$/, "");
  if (!html.trim()) return null;
  const months = new Set();
  const feedMonths = p.seasons ? [...Array(12).keys()].map((i) => i + 1).filter((m) => intervalFor(p, "feed", seasonOf(`2026-${String(m).padStart(2, "0")}-15`, here().lat))) : [];
  feedMonths.forEach((m) => months.add(m));
  for (const t of (p.yearTasks ?? []).filter((t) => !t.off)) t.months.forEach((m) => months.add(m));
  const titles = monthTasks([p], state.data.log, today).filter((x) => !x.done).map((x) => x.task.title);
  const line = titles.length ? tr`Este mes: ${titles.slice(0, 2).join(", ")}${titles.length > 2 ? "…" : ""}` : "";
  return { html, months, now: Number(today.slice(5, 7)), line };
}
const ALERT_ICON = { "🥶": "snow", "🔥": "flame", "💨": "wind" };
// "mañana", "el martes"
const dayPhrase = (iso, today) => daysBetween(today, iso) === 1 ? tr`mañana` : tr`el ${fmtDate(iso, { weekday: "long" })}`;

// «Hoy no hace falta regar»: waterings due that wait for the rain, and why. The tick is for who waters anyway.
function rainWaitCard(waiting) {
  if (!waiting.length) return "";
  const rows = waiting.map((t) => `<div class="t-row"><span class="t-ico water">${ICONS["cloud-rain"]}</span><div class="body"><div class="t-title">${esc(plantLabel(t.plant))}</div><div class="t-when">${esc(t.advice.text)}</div></div>
      <button type="button" class="t-check" data-action="log" data-type="water" data-id="${t.plant.id}" aria-label="${tr`La he regado igualmente: ${esc(plantLabel(t.plant))}`}">${ICONS.check}</button></div>`).join("");
  return `<section class="card"><div class="sec">${tr`Hoy no hace falta regar`} <span class="meta">${waiting.length}</span></div>${rows}
    <p class="muted small" style="margin:8px 0 0">${tr`Si no llueve lo suficiente, te pediremos que riegues.`}</p></section>`;
}
// «Saltado por la lluvia»: waterings the rain already did in the last two days. Folded to one line (names and the rain);
// open it to see each one's next watering and undo it (the task comes back as due).
let rainSkipOpen = false;
function rainSkipCard(today) {
  const items = state.data.log.filter((e) => e.auto && e.note === "Lluvia" && daysBetween(e.date, today) <= 2 && lastDone(state.data.log, e.plantId, "water") === e.date)
    .map((e) => ({ e, p: plantById(e.plantId) })).filter((x) => x.p)
    .sort((a, b) => plantLabel(a.p).localeCompare(plantLabel(b.p), "es"));
  if (!items.length) return "";
  const newest = items.reduce((a, x) => (x.e.date > a.date ? x.e : a), items[0].e);
  const names = items.map((x) => plantLabel(x.p));
  const list = names.length > 3 ? tr`${names.slice(0, 3).join(", ")} y ${names.length - 3} más` : names.join(", ").replace(/, ([^,]*)$/, ` ${tr`y`} $1`);
  const when = daysBetween(newest.date, today) === 1 ? tr`ayer` : tr`anteayer`;
  const rows = items.map(({ e, p }) => {
    const due = nextDue(p, state.data.log, "water", today, here().lat);
    return `<div class="done-row"><span class="tick">${ICONS["cloud-rain"]}</span><span style="flex:1;min-width:0">${esc(plantLabel(p))}${due ? ` <small class="muted">${tr`· riego ${due <= today ? tr`hoy` : dayPhrase(due, today)}`}</small>` : ""}</span><button type="button" class="undo" data-action="undo-log" data-log="${e.id}">${tr`Deshacer`}</button></div>`;
  }).join("");
  return `<section class="card done-card ${rainSkipOpen ? "open" : ""}">
    <button type="button" class="fold" data-action="toggle-rain-skip" aria-expanded="${rainSkipOpen}"><span>${tr`Saltado por la lluvia`}</span><span class="meta" style="white-space:nowrap">${items.length} <span class="chev">›</span></span></button>
    ${rainSkipOpen ? `<div class="done-list">${rows}</div>` : `<p class="muted small" style="margin:0 0 2px">${tr`${esc(list)} · ${when} cayeron ${newest.mm} mm`}</p>`}</section>`;
}
// Automatic irrigation and the rain, per zone: pause it when the rain covers it, and remember to switch it back on once the rain has passed.
function irrigationRainCard(today) {
  const r = irrigationRain(state.data.plants, state.weather, today, pausedZones());
  const name = (z) => z || tr`Sin zona`;
  const rows = [
    ...r.pause.map((x) => {
      const bits = [x.past >= 1 ? tr`han caído ${x.past} mm` : "", x.soon >= 1 ? tr`se esperan ${x.soon} mm` : ""].filter(Boolean).join(" y ");
      return `<div class="t-row"><span class="t-ico water">${ICONS.drip}</span><div class="body"><div class="t-title">${tr`Pausa el riego en ${esc(name(x.zone))}`}</div><div class="t-when">${tr`${esc(bits.replace(/^./, (c) => c.toUpperCase()))}: la lluvia lo cubre`}</div></div><button type="button" class="btn small secondary" data-action="zone-auto" data-zone="${esc(x.zone)}">${tr`Pausar`}</button></div>`;
    }),
    ...r.resume.map((x) => `<div class="t-row"><span class="t-ico water">${ICONS.drip}</span><div class="body"><div class="t-title">${tr`Riego pausado en ${esc(name(x.zone))}`}</div><div class="t-when">${tr`Ya no se espera lluvia: reanúdalo`}</div></div><button type="button" class="btn small" data-action="zone-auto" data-zone="${esc(x.zone)}">${tr`Reanudar`}</button></div>`),
  ];
  return rows.length ? `<section class="card"><div class="sec">${tr`Riego automático`}</div>${rows.join("")}</section>` : "";
}
// Without a chosen location the weather (and the rain adjustments) is Madrid's, not the garden's.
function locationNudge() {
  if (state.loc) return "";
  return locationCard(tr`Ahora ves el tiempo de Madrid${store.get("mj_push", false) ? tr`, y el aviso de las 8:00 también lo usa` : ""}. Con tu ubicación los riegos se ajustan a la lluvia que cae de verdad donde tú estás.`);
}
// `from`: the sheet to go back to once the place is chosen ("push" = «Aviso diario»); empty = just close.
const locationCard = (text, from = "") => `<section class="card"><div class="sec">${tr`¿Dónde está tu jardín?`}</div>
    <p class="muted small">${text}</p>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px"><button type="button" class="btn small" data-action="locate" data-from="${from}">${tr`Usar mi ubicación`}</button><button type="button" class="btn small secondary" data-action="open-place" data-from="${from}">${tr`Buscar ciudad`}</button><button type="button" class="btn small secondary" data-action="keep-madrid" data-from="${from}">${tr`Es Madrid`}</button></div></section>`;

// «Hecho hoy»: what was logged today, folded into one line; each entry can be undone.
let doneOpen = false;
function doneTodayCard(today) {
  const done = state.data.log.filter((e) => e.date === today && e.type !== "note").reverse();
  if (!done.length) return "";
  const rows = done.map((e) => {
    const p = plantById(e.plantId);
    const what = e.type === "water" && e.note === "Lluvia" ? tr`${esc(p ? plantLabel(p) : "")} · saltado por lluvia`
      : e.type === "task" ? `${esc(e.note)} · ${esc(p ? plantLabel(p) : "")}`
        : `${CARE[e.type]?.label ?? e.type} ${esc(p ? plantLabel(p) : "")}`;
    return `<div class="done-row"><span class="tick">${ICONS.check}</span><s>${what}</s>${e.time ? `<span class="time">${e.time}</span>` : ""}<button type="button" class="undo" data-action="undo-log" data-log="${e.id}">${tr`Deshacer`}</button></div>`;
  }).join("");
  return `<section class="card done-card ${doneOpen ? "open" : ""}">
    <button type="button" class="fold" data-action="toggle-done" aria-expanded="${doneOpen}"><span>${tr`Hecho hoy`}</span><span class="meta">${done.length} <span class="chev">›</span></span></button>
    ${doneOpen ? `<div class="done-list">${rows}</div>` : ""}</section>`;
}

// «Próximos días»: the next 7 days, 3 at first; rain or heat in the forecast is noted on its day.
let weekOpen = false;
function upcomingCard(today, days) {
  const forecast = Object.fromEntries((state.weather?.days ?? []).map((d) => [d.date, d]));
  const busy = days.filter((d) => d.items.length);
  const label = (iso) => daysBetween(today, iso) === 1 ? tr`Mañana` : fmtDate(iso, { weekday: "long" }).replace(/^./, (c) => c.toUpperCase());
  const shown = weekOpen ? busy : busy.slice(0, 3);
  const rows = shown.map(({ date, items }) => {
    const f = forecast[date];
    // Only the plants the rain reaches can skip their watering.
    const watering = items.filter((x) => x.type === "water");
    const rainy = watering.filter((x) => x.plant.rainReaches).map((x) => plantLabel(x.plant));
    const note = f && rainy.length && f.rain >= 5 && f.rainProb >= 60
      ? `<span class="day-wx">${ICONS["cloud-rain"]}${tr`${Math.round(f.rain)} mm previstos: ${rainy.length === watering.length ? tr`probablemente no haga falta regar` : tr`${esc(rainy.join(", "))} quizá no necesite${rainy.length > 1 ? "n" : ""} riego`}`}</span>`
      : f && watering.length && f.max >= 32 ? `<span class="day-wx hot">${ICONS.flame}${tr`${Math.round(f.max)}°: riega temprano`}</span>` : "";
    return `<div class="day-row"><div class="day-name">${label(date)}<small>${fmtDate(date)}</small></div><div class="day-items">
      ${items.map((x) => `<button type="button" class="day-chip ${x.type}" data-action="open-plant" data-id="${x.plant.id}">${ICONS[TASK_ICON[x.type]]}${esc(plantLabel(x.plant))}</button>`).join("")}
      ${note}</div></div>`;
  }).join("");
  const gap = busy.length && busy[0].date !== days[0].date ? `<div class="day-gap">${tr`Sin tareas hasta ${dayPhrase(busy[0].date, today).replace(/^on /, "")}`}</div>` : "";
  const body = busy.length ? gap + rows : `<div class="day-gap">${tr`Sin tareas en los próximos 7 días`}</div>`;
  return `<section class="card"><div class="sec">${tr`Próximos días`} <span class="meta">${tr`7 días`}</span></div>${body}
    ${busy.length > 3 ? `<button type="button" class="link-btn" data-action="toggle-week">${weekOpen ? tr`Ver menos` : tr`Ver la semana`}</button>` : ""}</section>`;
}

// Grid view (optional, remembered): photo and name only; a dot shows watering late (red) or today
// (blue). Without a photo, «Foto» picks one right there; the rest of the tile opens the plant.
function photoTile(p, log, today, waitOn) {
  const due = irrigated(p) ? null : nextDue(p, log, "water", today, here().lat);
  const n = due ? daysBetween(today, due) : null;
  const dot = waitOn[p.id] ? "" : n === null || n > 0 ? "" : `<span class="tile-dot ${n < 0 ? "late" : "today"}" aria-label="${n < 0 ? tr`Riego atrasado` : tr`Regar hoy`}"></span>`;
  return `<div class="tile-wrap">
    <button type="button" class="tile ${p.photo || p.refPhoto?.url || window.FlorviaArte ? "" : "empty"}" data-action="open-plant" data-id="${p.id}">
      ${p.photo || p.refPhoto?.url ? `<img src="${esc(p.photo || p.refPhoto.url)}" alt="" />` : `<span class="tile-ico gen">${genArt(p)}</span>`}${dot}${p.autoWater ? `<span class="tile-drip ${irrigated(p) ? "" : "off"}" aria-label="${irrigated(p) ? tr`Riego automático` : tr`Riego pausado`}">${ICONS.drip}</span>` : ""}<span class="tile-name">${esc(plantLabel(p))}</span>
    </button>
    ${p.photo ? "" : `<label class="tile-add">${ICONS.camera}${tr`Foto`}<input type="file" class="tile-photo" data-id="${p.id}" accept="image/*" hidden /></label>`}
  </div>`;
}

// The plant's place, in its sheet: where it is, whether it suits it and the way to change it.
function placeCard(p) {
  const zone = p.zone || "", mapped = hasMap(zone) && !isIndoor(p);
  const exposure = exposureOf(p, zoneSun());
  const known = Boolean(p.sunNeed || p.sunSensitive);
  const advice = sunAdvice(p, zoneSun(), state.weather);
  const month = Number(localToday().slice(5, 7)) - 1, hours = mapped ? p.spot?.hours : null;
  // With the sun measured at its point, the same rule as on the map: what it needs at least 9 months a year.
  const range = p.sunSensitive ? [0, 1.01] : { sun: [6, 99], partial: [3, 6], shade: [0, 3] }[p.sunNeed];
  const months = known && hours ? hours.filter((h) => h >= range[0] && h < range[1]).length : null;
  const byZone = known && exposure ? advice?.level ?? sunFit(p.sunNeed, p.sunSensitive, exposure) : null;
  const fit = months === null ? byZone : months >= 9 ? "ok" : byZone === "no" ? "no" : "warn";
  const title = fit === "ok" ? tr`Está en buen sitio` : fit === "warn" ? tr`Sitio mejorable` : fit === "no" ? tr`No es buen sitio` : tr`No sé si es buen sitio`;
  const why = !fit ? (exposure ? tr`Falta saber cuánto sol pide.` : tr`Falta saber cuánto sol le da.`)
    : months !== null && fit !== "ok" ? tr`Tiene el sol que pide (${p.sunSensitive ? tr`sombra` : SUN_NEED_LABEL[p.sunNeed]}) ${months} de los 12 meses.`
    : months === null && advice?.text ? advice.text : (fit === "ok" ? tr`Pide ${p.sunSensitive ? tr`sombra` : SUN_NEED_LABEL[p.sunNeed]} y lo tiene.` : zoneReason(p.sunNeed, p.sunSensitive, exposure));
  const sun = hours ? tr`Aquí recibe ${hoursText(mean(hours))} h de sol al día de media, y ${hoursText(hours[month])} h en ${fmtDate(localToday(), { month: "long" })}.`
    : mapped && p.spot ? tr`En este punto el escaneo no llega a medir el sol: cuento con el de la zona.` : "";
  const dot = mapped && p.spot ? shotDot(p.id) : null;
  const shot = mapped && p.spot ? `<button type="button" class="map-shot spot-shot" data-action="open-light" data-plant-id="${p.id}" aria-label="${tr`Ver su sitio en el mapa`}">${mapPicture()}${dot ? `<span class="spot-dot" style="left:${dot[0] * 100}%;top:${dot[1] * 100}%"></span>` : ""}<span class="map-tag">${esc(zoneName(zone))}</span></button>` : "";
  const go = mapped
    ? `<button type="button" class="btn block ${p.spot ? "secondary" : ""} spot-go" data-action="open-light" data-plant-id="${p.id}">${ICONS.pin}${!p.spot ? tr`Colocarla en el mapa` : fit === "ok" || !fit ? tr`Cambiar de sitio` : tr`Ver dónde estaría mejor`}</button>`
    : !exposure && zone ? `<button type="button" class="link-btn" data-action="zone-open" data-part="sun" data-zone="${esc(zone)}">${tr`Decir cuánto sol da en ${esc(zone)}`}</button>`
    : `<button type="button" class="link-btn" data-action="edit-plant" data-id="${p.id}">${tr`Cambiar de sitio`}</button>`;
  return `<section class="card spot-card">${shot}
    <div class="sec">${tr`Su sitio`}${shot ? "" : ` <span class="meta">${esc(zoneName(zone))}</span>`}</div>
    ${mapped && !p.spot ? `<p class="muted small">${tr`Aún no me has dicho en qué punto está. Colócala y sabrás el sol que recibe justo ahí.`}</p>` : `<div class="spot-fit ${fit ?? ""}"><span class="fit-ic ${fit ?? "info"}">${ICONS[fit === "ok" ? "check" : "sun"]}</span><div class="body"><b>${title}</b><span class="muted small">${esc(why)}${sun ? ` ${sun}` : ""}</span></div></div>`}
    ${go}</section>`;
}

// ---------- Jardín: the zones, and inside each one its map, sun, irrigation and plants ----------
const zoneName = (z) => z || tr`Sin zona`;
const inZone = (z) => state.data.plants.filter((p) => (p.zone || "") === z);
const isOutdoor = (z) => inZone(z).some((p) => !isIndoor(p));
// Zones with plants: outdoor first, then by name; plants without a zone at the end.
const gardenZones = () => [...new Set(state.data.plants.map((p) => p.zone || ""))]
  .sort((a, b) => (a === "") - (b === "") || isOutdoor(b) - isOutdoor(a) || a.localeCompare(b, "es"));
// Where a scan can have been made; plants without a zone only count when no outdoor zone has a name.
const outdoorZones = () => {
  const all = gardenZones().filter(isOutdoor);
  return all.some(Boolean) ? all.filter(Boolean) : all;
};
// The scan is one for the whole garden and doesn't say where it was made. With one outdoor zone it is that one; with several the
// person says which (one or more). Kept on this phone, like the picture of the map that the Terraza page leaves here.
const MAP_ZONES = "mj_map_zones", MAP_SHOT = "mj_map_shot";
function mapZones() {
  const outdoor = outdoorZones();
  const chosen = (store.get(MAP_ZONES, null) ?? []).filter((z) => outdoor.includes(z));
  return chosen.length ? chosen : outdoor.length === 1 ? outdoor : [];
}
const hasMap = (z) => terraceScanned === true && mapZones().includes(z);
const mapPicture = () => {
  let src = "";
  try { src = localStorage.getItem(MAP_SHOT) ?? ""; } catch {}
  return /^data:image\/jpeg;base64,[\w+/=]+$/.test(src) ? `<img src="${src}" alt="" />` : `<span class="map-none">${ICONS.sun}</span>`;
};
// Where each plant is in that picture, from 0 to 1. Without it (a picture from before), no mark.
const shotDot = (id) => { const d = store.get("mj_map_dots", null)?.[id]; return Array.isArray(d) && d.length === 2 && d.every((v) => v > 0 && v < 1) ? d : null; };
// Hours of direct sun a day, by month, that the scan measured ([what is sure, with what is left to measure]); null without them.
function mapSun() {
  const m = store.get("mj_map_sun", null);
  return Array.isArray(m) && m.length === 12 && m.every((x) => Array.isArray(x) && x.every(Number.isFinite)) ? m : null;
}
const sunOf = (hours) => (hours >= 6 ? "sun" : hours >= 3 ? "partial" : "shade"); // the same limits as in the map (placement.js)
const mean = (list) => list.reduce((n, x) => n + x, 0) / list.length;
// The whole year's sun of the scanned zone: { hours, sun }, or null if what is left to measure could change the answer.
function measuredSun() {
  const m = mapSun();
  if (!m) return null;
  const lo = mean(m.map((x) => x[0])), hi = mean(m.map((x) => x[1]));
  return sunOf(lo) === sunOf(hi) ? { hours: Math.round((lo + hi) / 2), sun: sunOf((lo + hi) / 2) } : null;
}
// A scanned zone whose sun nobody has set takes it from the scan. One that has it is never changed without asking (sunClash).
function adoptMapSun() {
  const sun = measuredSun();
  const empty = sun ? mapZones().filter((z) => hasMap(z) && !zoneSun()[z]) : [];
  if (!empty.length) return;
  state.data.zoneSun = { ...zoneSun(), ...Object.fromEntries(empty.map((z) => [z, sun.sun])) };
  save();
}
const sunClash = (zone) => { const m = hasMap(zone) ? measuredSun() : null; return m && zoneSun()[zone] && m.sun !== zoneSun()[zone] ? m : null; };
// The place of a plant on the map, chosen there: { dx, dy, metres, hours by month or null }. Its sun is then the one of that place.
function placePlant(id, spot) {
  const p = plantById(id);
  if (!p) return false;
  if (!spot) {
    forgetSpot(p);
  } else {
    // The first plant placed also says which zone was scanned.
    if (!mapZones().length && p.zone && !isIndoor(p)) { store.set(MAP_ZONES, [p.zone]); adoptMapSun(); }
    const zones = mapZones();
    const other = zones.length && !zones.includes(p.zone || "") ? zones[0] : null;
    if (other !== null && p.zone && !confirm(tr`${plantLabel(p)} está en ${zoneName(p.zone)}. ¿Pasarla a ${zoneName(other)}?`)) return false;
    forgetSpot(p);
    if (other !== null) p.zone = other;
    const sun = spot.hours ? sunOf(mean(spot.hours)) : "";
    p.spot = { ...spot, sun, at: localToday() };
    if (sun) p.sun = sun;
    scrubPlant(p);
  }
  save();
  render();
  return true;
}
// Off the map: the sun that came from its place goes too, unless the person has changed it since.
function forgetSpot(p) {
  if (p.spot?.sun && p.sun === p.spot.sun) p.sun = "";
  delete p.spot;
}
function mapAskCard() {
  const outdoor = outdoorZones();
  if (terraceScanned !== true || outdoor.length < 2 || mapZones().length) return "";
  return `<section class="card map-ask"><b>${tr`¿Qué zona escaneaste?`}</b><span class="muted small">${tr`Así tu mapa aparece dentro de ella.`}</span>
    <div class="chips">${outdoor.map((z) => `<button type="button" class="chip" data-action="map-zone" data-zone="${esc(z)}">${esc(zoneName(z))}</button>`).join("")}</div>
    <button type="button" class="link-btn" data-action="open-light">${tr`Ver el mapa`}</button></section>`;
}

// One plant of a list. Next watering, coloured: late (red), today (blue), later (grey). `quick`: a round button to log a due watering.
function plantRow(p, today, waitOn, quick = false) {
  const due = nextDue(p, state.data.log, "water", today, here().lat);
  const n = due ? daysBetween(today, due) : null;
  const status = irrigated(p) ? `<span class="p-status auto">${ICONS.drip}${tr`Riego automático`}</span>` : waitOn[p.id] ? `<span class="p-status">${ICONS["cloud-rain"]}${tr`Lluvia ${whenLabel(today, waitOn[p.id])}`}</span>` : n === null ? "" : n < 0
    ? `<span class="p-status late">${ICONS.droplet}${tr`Regar · atrasado ${-n === 1 ? tr`1 día` : tr`${-n} días`}`}</span>`
    : n === 0 ? `<span class="p-status today">${ICONS.droplet}${tr`Regar hoy`}</span>`
      : `<span class="p-status">${ICONS.droplet}${tr`Regar ${n === 1 ? tr`mañana` : tr`en ${n} días`}`}</span>`;
  // Connected to irrigation but its zone has it paused: say so, so it doesn't look like a plain plant.
  const pausedTag = p.autoWater && !irrigated(p) ? `<span class="p-status auto off">${ICONS.drip}${tr`Con riego · pausado`}</span>` : "";
  const check = quick && isDue(p, today, waitOn);
  // Under «Toca regar» it only says how late it is.
  const short = check ? (n < 0 ? `<span class="p-status late">${-n === 1 ? tr`1 día tarde` : tr`${-n} días tarde`}</span>` : `<span class="p-status today">${tr`Hoy`}</span>`) : "";
  const row = `<button class="p-row" data-action="open-plant" data-id="${p.id}">${thumb(p, "thumb p-thumb")}<div class="body"><div class="p-name">${esc(plantLabel(p))}</div>${p.nick ? `<div class="p-sp"><span class="p-type">${esc(p.name)}</span>${p.species ? ` · ${esc(p.species)}` : ""}</div>` : p.species ? `<div class="p-sp">${esc(p.species)}</div>` : ""}${short || status}${pausedTag}</div>${check ? "" : `${traits(p)}<span class="chev">${ICONS.chevron}</span>`}</button>`;
  return check ? `<div class="p-line">${row}<button type="button" class="btn small secondary done-btn" data-action="log" data-type="water" data-id="${p.id}" aria-label="${tr`He regado: ${esc(plantLabel(p))}`}">${ICONS.check}${tr`Regada`}</button></div>` : row;
}
const isDue = (p, today, waitOn) => {
  const due = irrigated(p) || waitOn[p.id] ? null : nextDue(p, state.data.log, "water", today, here().lat);
  return Boolean(due) && daysBetween(today, due) <= 0;
};
const byName = (a, b) => plantLabel(a).localeCompare(plantLabel(b), "es");
const gridOn = () => store.get("mj_plants_view", "list") === "grid";
const viewToggle = () => `<div class="view-toggle" role="radiogroup" aria-label="${tr`Vista`}">
    <button type="button" role="radio" aria-checked="${!gridOn()}" aria-label="${tr`Lista`}" data-action="plants-view" data-view="list">${ICONS.listView}</button>
    <button type="button" role="radio" aria-checked="${gridOn()}" aria-label="${tr`Cuadrícula`}" data-action="plants-view" data-view="grid">${ICONS.gridView}</button>
  </div>`;

function plantsView() {
  const { plants } = state.data;
  if (!plants.length) return emptyGarden();
  plants.forEach(ensureRefPhoto);
  const zones = gardenZones();
  if (state.zone !== null) return zoneView(state.zone);
  if (zones.length === 1) return zoneView(zones[0]); // one zone: nothing to choose
  const all = store.get("mj_garden_view", "zones") === "all";
  return `<div class="seg garden-seg" role="radiogroup" aria-label="${tr`Vista`}">
    <button type="button" role="radio" aria-checked="${!all}" data-action="garden-view" data-view="zones">${tr`Por zonas`}</button>
    <button type="button" role="radio" aria-checked="${all}" data-action="garden-view" data-view="all">${tr`Todas las plantas`}</button>
  </div>${all ? allPlants(zones) : mapAskCard() + zones.map(zoneCard).join("")}`;
}
function allPlants(zones) {
  const today = localToday();
  const { waitOn } = todayTasks();
  return viewToggle() + zones.map((zone) => {
    const list = inZone(zone).sort(byName);
    if (gridOn()) return `<div class="zone-title">${esc(zoneName(zone))} · ${list.length}</div><div class="p-grid">${list.map((p) => photoTile(p, state.data.log, today, waitOn)).join("")}</div>`;
    const paused = pausedZones().includes(zone);
    return `<div class="zone-title">${esc(zoneName(zone))} · ${list.length}${list.some((p) => p.autoWater) ? `<span class="zone-auto ${paused ? "off" : ""}">${ICONS.drip}${paused ? tr`Riego pausado` : tr`Riego encendido`}</span>` : ""}</div><section class="card list-card">${list.map((p) => plantRow(p, today, waitOn)).join("")}</section>`;
  }).join("");
}
function zoneCard(zone) {
  const list = inZone(zone);
  const today = localToday();
  const { waitOn } = todayTasks();
  const due = list.filter((p) => isDue(p, today, waitOn)).length;
  const sun = SUN_LABEL[zoneSun()[zone]];
  const sub = [list.length === 1 ? tr`1 planta` : tr`${list.length} plantas`, zone ? (sun ?? "") : tr`elige su zona`].filter(Boolean).join(" · ");
  return `<button type="button" class="card zone-card" data-action="zone-page" data-zone="${esc(zone)}">${hasMap(zone) ? `<span class="map-shot">${mapPicture()}</span>` : ""}
    <span class="zc-head"><span class="zc-name"><b>${esc(zoneName(zone))}</b><span class="muted small">${esc(sub)}</span></span>${due ? `<span class="zc-due">${ICONS.droplet}${tr`Regar ${due}`}</span>` : ""}<span class="chev">${ICONS.chevron}</span></span>
    <span class="zc-thumbs">${list.slice(0, 5).map((p) => thumb(p, "thumb zc-thumb")).join("")}${list.length > 5 ? `<span class="zc-more">+${list.length - 5}</span>` : ""}</span></button>`;
}
function zoneIrrigationText(zone) {
  const i = zoneInfo()[zone] ?? {};
  const auto = inZone(zone).some((p) => p.autoWater);
  if (auto && pausedZones().includes(zone)) return tr`Pausado`;
  if (i.every) return i.every === 1 ? tr`Automático, cada día` : tr`Automático, cada ${i.every} días`;
  return auto ? tr`Automático` : tr`A mano`;
}
const sunSeg = (zone) => `<div class="seg" role="radiogroup" aria-label="${tr`Sol en ${esc(zoneName(zone))}`}">${[["sun", tr`Sol`], ["partial", tr`Media sombra`], ["shade", tr`Sombra`]].map(([v, t]) =>
  `<button type="button" role="radio" aria-checked="${zoneSun()[zone] === v}" data-action="zone-sun" data-zone="${esc(zone)}" data-sun="${v}">${t}</button>`).join("")}</div>`;
function zoneView(zone) {
  const today = localToday();
  const { waitOn } = todayTasks();
  const list = inZone(zone).sort((a, b) => isDue(b, today, waitOn) - isDue(a, today, waitOn) || byName(a, b));
  const outdoor = isOutdoor(zone);
  const placed = list.filter((p) => p.spot).length;
  const clash = sunClash(zone);
  const measured = hasMap(zone) ? measuredSun() : null;
  // What the zone shows is for today: the sun of this month, and the waterings of this season.
  const month = fmtDate(today, { month: "long" });
  const nowSun = measured && !clash ? hoursText(mean(mapSun()[Number(today.slice(5, 7)) - 1])) : "";
  const lat = here().lat, change = nextSeasonStart(today, lat);
  const seasonLine = list.some(hasSeasonalCare)
    ? `<p class="season-line">${ICONS[SEASON_ICON[seasonOf(today, lat)]]}<span>${tr`Riegos de ${SEASON_LABEL[seasonOf(today, lat)].toLowerCase()}. El ${fmtDate(change, { day: "numeric", month: "long" })}, los de ${SEASON_LABEL[seasonOf(change, lat)].toLowerCase()}.`}</span></p>` : "";
  // Three different things, together: save a plant here, say where on the map each one is, and which new one to get.
  const addRow = (action, icon, label, sub) => `<button type="button" class="l-row" data-action="${action}" data-zone="${esc(zone)}"><span class="l-ico soft">${ICONS[icon]}</span><span class="l-label">${label}<small>${sub}</small></span><span class="chev">${ICONS.chevron}</span></button>`;
  const addRows = addRow("new-plant", "plus", zone ? tr`Añadir una planta aquí` : tr`Añadir una planta`, tr`Guárdala en tu jardín con sus cuidados`)
    + (hasMap(zone) && list.length ? addRow("place-plants", "pin", tr`Colocar las plantas en el mapa`, placed ? tr`${placed} de ${list.length} tienen ya su sitio` : tr`Elige su sitio y sabrás el sol que recibe`) : "")
    + addRow("suggest-open", "sprout", tr`Ideas de plantas nuevas`, zone ? tr`Para el sol y el clima de aquí` : tr`Para tu clima`);
  const map = hasMap(zone) ? `<section class="card map-card"><button type="button" class="map-shot" data-action="open-light" aria-label="${tr`Abrir el mapa`}">${mapPicture()}<span class="map-tag">${tr`Mapa`}</span></button>
      ${addRows}
      ${clash ? `<div class="sun-clash"><span class="muted small">${tr`El mapa mide unas ${clash.hours} h de sol al día de media: ${SUN_LABEL[clash.sun].toLowerCase()}. Tú pusiste ${SUN_LABEL[zoneSun()[zone]].toLowerCase()}.`}</span><button type="button" class="btn small secondary" data-action="zone-sun" data-zone="${esc(zone)}" data-sun="${clash.sun}">${tr`Usar lo medido`}</button></div>` : ""}</section>` : "";
  const scan = Boolean(zone) && outdoor && terraceScanned === false;
  const noSun = Boolean(zone) && !zoneSun()[zone];
  const sunAsk = noSun ? `<section class="card sun-ask"><div class="sec">${tr`¿Cuánto sol da aquí?`}</div>${sunSeg(zone)}${scan ? `<p class="muted small">${tr`Si no lo sabes, gira con el móvil y te lo calculo.`}</p><button type="button" class="btn small secondary" data-action="open-light">${ICONS.camera}${tr`Escanear mi terraza`}</button>` : ""}</section>` : "";
  const i = zoneInfo()[zone] ?? {};
  const line = (part, icon, color, label, value) => `<button type="button" class="l-row" data-action="zone-open" data-part="${part}" data-zone="${esc(zone)}"><span class="l-ico" style="background:${color}">${ICONS[icon]}</span><span class="l-label">${label}</span><span class="l-value">${esc(value)}<span class="chev">${ICONS.chevron}</span></span></button>`;
  const facts = `<section class="card list-card settings">${noSun || !zone ? "" : line("sun", "sun", "#e08a29", nowSun ? `${tr`Sol en ${month}`}<small>${tr`Media del año: ${measured.hours} h al día`}</small>` : tr`Sol`, nowSun ? tr`${nowSun} h al día` : SUN_LABEL[zoneSun()[zone]])}${line("water", "drip", "#2f6fd6", tr`Riego`, zoneIrrigationText(zone))}${line("desc", "notes", "#6e6e73", `${tr`Cómo es`}<small class="clamp">${i.desc ? esc(i.desc) : tr`Cuéntalo y las recomendaciones acertarán más`}</small>`, "")}${scan && !noSun ? `<button type="button" class="l-row" data-action="open-light"><span class="l-ico" style="background:#1f8f86">${ICONS.camera}</span><span class="l-label">${tr`Escanear mi terraza`}<small>${tr`Verás las horas de sol y dónde va mejor cada planta`}</small></span><span class="l-value"><span class="chev">${ICONS.chevron}</span></span></button>` : ""}</section>`;
  const checks = zoneIrrigationChecks(zone).map((c) => { const l = irrigationLine(c); return `<button type="button" class="card fit-row link-row" data-action="zone-open" data-part="water" data-zone="${esc(zone)}"><span class="fit-ic ${c.kind === "more" ? "warn" : "info"}">${ICONS.drip}</span><div><b>${esc(l.title)}</b><span>${esc(l.text)}</span></div></button>`; }).join("");
  // What asks for water now goes apart, with its button; below, the rest, only to open them.
  const due = list.filter((p) => isDue(p, today, waitOn)), rest = list.filter((p) => !due.includes(p));
  const dueCard = due.length ? `<div class="zone-title">${tr`Toca regar`} · ${due.length}</div><section class="card list-card">${due.map((p) => plantRow(p, today, waitOn, true)).join("")}</section>` : "";
  const plants = gridOn() ? `<div class="p-grid">${rest.map((p) => photoTile(p, state.data.log, today, waitOn)).join("")}</div>` : `<section class="card list-card">${rest.map((p) => plantRow(p, today, waitOn)).join("")}</section>`;
  const restPart = rest.length ? `<div class="zone-title with-toggle"><span>${due.length ? tr`Las demás` : tr`Plantas`} · ${rest.length}</span>${viewToggle()}</div>${seasonLine}${plants}` : seasonLine;
  return `${outdoorZones().includes(zone) ? mapAskCard() : ""}${map}${zone ? "" : `<p class="muted small zone-hint">${tr`Pon cada planta en su zona (terraza, patio, salón…) desde su ficha, en Editar. Así tendrás juntos su sol y su riego.`}</p>`}${sunAsk}${map ? "" : `<section class="card list-card settings">${addRows}</section>`}${facts}${checks}
    ${dueCard}${restPart}`;
}

// Automatic irrigation, two separate things: whether a plant has it (plant.autoWater, set in alta/
// Editar) and whether it's running in its zone (state.data.pausedZones, «Riego» in Ajustes). Paused,
// those plants ask for watering again; switched back on, only the ones that have it stop asking.
const pausedZones = () => state.data.pausedZones ?? [];
// Sun of each zone: set in the zone sheet (Jardín → zone); used to check a plant's light and by Explorar.
const zoneSun = () => state.data.zoneSun ?? {};
// Details the user types for each zone (Jardín → zone → Riego): programmed irrigation
// (cada N días, minutes optional) and a short description. The irrigation figure is checked against
// what each irrigated plant of the zone asks for in the current season; see irrigationChecks (rules.js).
const zoneInfo = () => state.data.zoneInfo ?? {};
const zoneIrrigationChecks = (zone) => irrigationChecks(state.data.plants, zoneInfo(), seasonOf(localToday(), here().lat)).filter((c) => zone === undefined || c.zone === zone);
const irrigationLine = (c) => {
  const names = c.items.slice(0, 3).map((x) => tr`${plantLabel(x.plant)} pide cada ${x.need}`).join(", ") + (c.items.length > 3 ? "…" : "");
  return { title: c.kind === "more" ? tr`Riegas de más en ${c.zone || tr`Sin zona`}` : tr`Riegas de menos en ${c.zone || tr`Sin zona`}`,
    text: tr`La zona se riega cada ${c.every} ${c.every === 1 ? tr`día` : tr`días`}; ${names}. Prueba con cada ${c.suggest} ${c.suggest === 1 ? tr`día` : tr`días`}.` };
};
function irrigationCard() {
  const checks = zoneIrrigationChecks();
  if (!checks.length) return "";
  return `<section class="card"><div class="sec">${tr`Riego programado`}</div>${checks.map((c) => {
    const l = irrigationLine(c);
    return `<button type="button" class="fit-row link-row" data-action="zone-open" data-part="water" data-zone="${esc(c.zone)}"><span class="fit-ic ${c.kind === "more" ? "warn" : "info"}">${ICONS.drip}</span><div><b>${esc(l.title)}</b><span>${esc(l.text)}</span></div></button>`;
  }).join("")}</section>`;
}
// `part` («sun», «water» or «desc») opens only that; without it, the three.
function zoneSheet(zone, part) {
  const has = (k) => !part || part === k;
  const i = zoneInfo()[zone] ?? {};
  const checks = zoneIrrigationChecks(zone);
  const invite = terraceScanned === false && state.data.plants.some((p) => (p.zone || "") === zone && !isIndoor(p));
  openSheet(`<div class="sheet-head"><h2>${part ? `${{ sun: tr`Sol`, water: tr`Riego`, desc: tr`Cómo es` }[part]} · ` : ""}${esc(zone || tr`Sin zona`)}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <form id="zoneForm" class="sheet-in" style="padding:0" data-zone="${esc(zone)}">
      ${has("sun") ? `${part ? "" : `<div class="group-title">${tr`Sol`}</div>`}
      ${sunSeg(zone)}
      <p class="muted small">${tr`Cuánta luz recibe la zona. Toca otra vez para quitarlo. Cada planta puede tener su propio valor en Editar.`}</p>
      ${isOutdoor(zone) ? `<button type="button" class="btn secondary block" data-action="open-light" data-zone="${esc(zone)}">${invite ? tr`Escanear para medir el sol` : tr`Añadir las horas de sol del mapa`}</button>` : ""}
      ${terraceScanned && outdoorZones().includes(zone) && outdoorZones().length > 1 ? `<button type="button" class="l-row switch-row" role="switch" aria-checked="${mapZones().includes(zone)}" data-action="map-zone-toggle" data-zone="${esc(zone)}"><span class="l-label">${tr`El mapa es de esta zona`}</span><span class="switch" aria-hidden="true"></span></button>` : ""}
      ${invite ? `<p class="muted small">${tr`¿No sabes cuánto sol recibe? Escanéala girando con el móvil y Florvia calcula las horas.`}</p>` : ""}
      ` : ""}${has("water") ? `${part ? "" : `<div class="group-title">${tr`Riego`}</div>`}
      ${(() => {
        const n = state.data.plants.filter((p) => p.autoWater && (p.zone || "") === zone).length;
        if (!n) return "";
        const on = !pausedZones().includes(zone);
        return `<button type="button" class="l-row switch-row" role="switch" aria-checked="${on}" data-action="zone-auto" data-zone="${esc(zone)}"><span class="l-label">${tr`Riego automático`} <span class="muted">· ${n === 1 ? tr`1 planta con riego` : tr`${n} plantas con riego`}</span></span><span class="switch" aria-hidden="true"></span></button>
        <p class="muted small">${tr`Qué plantas tienen riego se marca en cada una (Editar). Pausado, esas plantas vuelven a pedirte riego; encendido, solo te avisamos si la lluvia o el calor piden tocar el programador.`}</p>`;
      })()}
      <p class="muted small">${tr`Si la zona tiene programador, cada cuántos días riega. Déjalo vacío si no.`}</p>
      <div class="row zone-fields"><label class="grow">${tr`Cada`} <input type="number" name="every" min="1" max="60" inputmode="numeric" class="big-input" value="${i.every || ""}" placeholder="${tr`días`}" /></label>
      <label class="grow">${tr`Minutos`} <input type="number" name="mins" min="1" max="600" inputmode="numeric" class="big-input" value="${i.mins || ""}" placeholder="${tr`opcional`}" /></label></div>
      ${checks.map((c) => { const l = irrigationLine(c); return `<p class="ai-status warn"><b>${esc(l.title)}.</b> ${esc(l.text)}</p>`; }).join("")}
      ` : ""}${has("desc") ? `${part ? "" : `<div class="group-title">${tr`Cómo es esta zona`}</div>`}
      <p class="muted small">${tr`Con tus palabras: a qué horas da el sol, sombras, viento… No escribas datos personales.`}</p>
      <textarea name="desc" maxlength="300" rows="4" class="big-input" placeholder="${tr`Sol de mañana hasta las 12:00 en invierno y hasta las 15:00 en verano; la pared da sombra por la tarde.`}">${esc(i.desc ?? "")}</textarea>
      <p class="muted small">${tr`Florvia lo tiene en cuenta al decirte dónde va mejor cada planta y cuáles encajan aquí.`}</p>` : ""}
      ${part === "sun" ? "" : `<button class="btn block" type="submit">${tr`Guardar`}</button>`}
    </form>`);
}
function saveZoneInfo(form) {
  const zone = form.dataset.zone ?? "";
  const num = (v, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : 0; };
  const fd = new FormData(form);
  const old = zoneInfo()[zone] ?? {}; // the sheet may show only one part: the rest stays as it was
  const entry = { every: fd.has("every") ? num(fd.get("every"), 60) : old.every ?? 0, mins: fd.has("mins") ? num(fd.get("mins"), 600) : old.mins ?? 0,
    desc: fd.has("desc") ? String(fd.get("desc")).trim().slice(0, 300) : old.desc ?? "" };
  const all = { ...zoneInfo() };
  if (entry.every || entry.mins || entry.desc) all[zone] = entry; else delete all[zone];
  state.data.zoneInfo = all;
  save();
  closeSheet();
  render();
}

// The next season's interval, so the timer can be changed in time.
function autoHint(p, season) {
  const next = SEASONS[(SEASONS.indexOf(season) + 1) % 4];
  const every = intervalFor(p, "water", next);
  return every ? ` ${tr`· en ${SEASON_LABEL[next].toLowerCase()}, cada ${every}`}` : "";
}

// ---------- Sync («clave del jardín», see sync.js) ----------
// After each save the changes go up a few seconds later, in one request (the free KV allows ~1,000
// writes a day); the garden comes down when the app opens or comes back to the foreground.
// On disconnect the map remains usable offline, scoped to the garden just left.
async function detachTerrace() {
  const key = syncKey();
  if (!key) return;
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key));
  store.set("mj_local_terrace", "garden-" + Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,"0")).join(""));
}
const syncKey = () => store.get("mj_sync", null)?.key ?? null;
const gardenLink = (key) => `${appUrl()}#jardin=${key}`;
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, 4000);
}
async function pushNow() {
  clearTimeout(pushTimer);
  const key = syncKey();
  if (!key) return;
  try { applyRemote(await putGarden(API, key, state.data, deviceId)); }
  catch (err) { syncStatus.error = err.message; }
}
async function pullNow() {
  const key = syncKey();
  if (!key) return;
  try {
    const remote = await fetchGarden(API, key);
    if (!remote) return pushNow();
    applyRemote(remote);
  } catch (err) { syncStatus.error = err.message; }
}
// Merge what the server has into this phone; if this phone still has something the server lacks, push again.
function applyRemote(remote) {
  const before = docHash(state.data);
  const merged = mergeGardens(gardenDoc(state.data), gardenDoc(remote));
  state.data = { ...state.data, ...merged };
  state.data.plants.forEach(scrubPlant);
  syncHashes = hashesOf(state.data);
  for (const p of state.data.plants) p.irrigationOff = Boolean(p.autoWater && (state.data.pausedZones ?? []).includes(p.zone || ""));
  store.set("mj_data", state.data);
  syncStatus = { at: Date.now(), error: null, devices: Object.keys(remote.devices ?? {}).length };
  store.set("mj_sync", { ...store.get("mj_sync", {}), key: syncKey(), at: syncStatus.at, devices: syncStatus.devices });
  if (needsPush(state.data, remote)) schedulePush();
  if (docHash(state.data) !== before) render();
  if ($("syncSheet")) syncSheet();
}
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? tr`ahora mismo` : m < 60 ? tr`hace ${m} min` : m < 1440 ? tr`hace ${Math.round(m / 60)} h` : tr`hace ${Math.round(m / 1440)} días`;
};
function syncSheet(message = null, enterKey = false) {
  const key = syncKey();
  if (!key) {
    openSheet(`<div id="syncSheet"></div>
      <div class="sheet-head"><h2>${tr`Sincronizar`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
      <p>${tr`Guarda tu jardín en el servidor de Florvia para tenerlo igual en varios móviles o compartirlo con otra persona.`}</p>
      <p class="muted small">${tr`Tu jardín tendrá una clave secreta: quien la tenga puede verlo y editarlo. No hace falta crear cuenta.`}</p>
      ${message ? `<p class="ai-status warn">${esc(message)}</p>` : ""}
      ${needsEmail() && !enterKey ? `<button class="btn block" data-action="email-open">${ICONS.mail}${tr`Usar mi email`}</button><p class="muted small">${tr`Con tu email recuperas tu jardín en cualquier móvil, sin apuntar la clave.`}</p>` : ""}
      ${enterKey ? `<input id="syncKeyInput" class="big-input key-input" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" />
        <button class="btn block" data-action="sync-enter-key">${tr`Continuar`}</button>`
        : `<button class="btn block" data-action="sync-on">${tr`Activar sincronización`}</button>
        <button class="btn block secondary" data-action="sync-have-key">${tr`Ya tengo una clave`}</button>`}`);
    if (enterKey) setTimeout(() => $("syncKeyInput")?.focus(), 50);
    return;
  }
  const n = state.data.plants.length;
  openSheet(`<div id="syncSheet"></div>
    <div class="sheet-head"><h2>${tr`Sincronizar`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <section class="card"><div class="sync-status ${syncStatus.error ? "warn" : ""}"><span class="dot"></span>${syncStatus.error ? tr`No se ha podido sincronizar: se reintentará` : syncStatus.at ? tr`Sincronizado ${ago(syncStatus.at)}` : tr`Sincronizando…`}</div>
      <p class="muted small">${n === 1 ? tr`1 planta` : tr`${n} plantas`}${syncStatus.devices ? ` · ${syncStatus.devices === 1 ? tr`1 dispositivo` : tr`${syncStatus.devices} dispositivos`}` : ""}</p></section>
    ${message ? `<p class="ai-status ok">${esc(message)}</p>` : ""}
    <p class="muted small">${tr`En el mapa puedes activar la sincronización de la terraza. Quien tenga la clave también podrá ver y editar el plano y los escaneos sincronizados.`}</p>
    <div class="group-title">${tr`Clave del jardín`}</div>
    <div class="sync-key">${formatKey(key)}</div>
    <div class="sync-qr" id="syncQr"></div>
    <div class="two-btns"><button class="btn secondary" data-action="sync-copy">${tr`Copiar clave`}</button><button class="btn" data-action="sync-share">${tr`Compartir enlace`}</button></div>
    <p class="muted small">${tr`Para tenerlo en otro móvil o compartirlo: abre el enlace allí, escanea el QR con la cámara o escribe la clave en «Ya tengo una clave».`}</p>
    ${needsEmail() ? `<div class="group-title">${tr`Tu email`}</div><button class="btn block secondary" data-action="email-open">${ICONS.mail}${tr`Poner mi email`}</button><p class="muted small">${tr`Así recuperas este jardín en otro móvil sin la clave.`}</p>` : ""}
    <button class="btn block danger-text" data-action="sync-off">${tr`Dejar de sincronizar en este móvil`}</button>`);
  drawQr(gardenLink(key));
}
function activateSync(key) {
  for (const item of [...state.data.plants, ...state.data.log]) item._at ??= Date.now();
  store.set("mj_sync", { key });
}
let joinVia = "key"; // how the person got here: "key" or "email"

// ---------- The person's email (worker/src/email.js) ----------
// Asked when a plant is about to be saved: a 6-digit code proves the address, and the garden is tied to it. On another phone the same email
// brings the garden back. The server says whether it is asked («email» in /health): "required", "optional" (can be skipped) or "off".
let emailMode = store.get("mj_email_mode", "off");
let mail = null; // the open sheet: { why: "save" | "back" | "add", step: "email" | "code", email, name, resume, draft, error, busy }
let joinEmail = null; // { email, resume } while the person chooses what to do with two gardens
const myEmail = () => store.get("mj_email", "");
const needsEmail = () => emailMode !== "off" && !myEmail() && !me?.email && store.get("mj_email_later", "") !== localToday() && !(emailMode === "optional" && store.get("mj_email_skip", false));
// True = the email is being asked and `resume` will run once it is given. `draft` keeps the plant if the sheet is closed.
function askEmail(name, resume, draft = null) {
  if (!needsEmail()) return false;
  mail = { why: "save", step: "email", email: "", name, resume, draft, error: "" };
  track("email_view");
  mailSheet();
  return true;
}
function openEmail(why) {
  mail = { why, step: "email", email: why === "add" ? "" : myEmail(), name: "", error: "" };
  mailSheet();
}
function mailSheet() {
  const m = mail;
  const head = (title) => `<div class="sheet-head"><h2>${title}</h2><button type="button" class="btn small secondary" data-action="close">${m.why === "save" ? tr`Cancelar` : tr`Cerrar`}</button></div>`;
  const error = m.error ? `<p class="ai-status warn" role="alert">${esc(m.error)}</p>` : "";
  if (m.step === "code") {
    openSheet(`${head(tr`Escribe el código`)}
      <form id="codeForm" class="mail-form" novalidate><p>${tr`Te lo hemos enviado a`} <b class="mail-to">${esc(m.email)}</b></p>
      <input name="code" class="big-input code-digits" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000 000" aria-label="${tr`Código de 6 cifras`}" />
      ${error}<button class="btn block" type="submit" ${m.busy ? "disabled" : ""}>${m.busy ? tr`Comprobando…` : m.why === "back" ? tr`Abrir mi jardín` : tr`Guardar mi jardín`}</button>
      <div class="fp-links"><button type="button" class="link-btn" data-action="email-again" ${m.busy ? "disabled" : ""}>${tr`Enviar otro código`}</button><button type="button" class="link-btn" data-action="email-change" ${m.busy ? "disabled" : ""}>${tr`Cambiar el email`}</button></div>
      <p class="muted small">${tr`Dura 10 minutos. ¿No llega? Mira en correo no deseado.`}</p></form>`, "email");
  } else {
    const title = m.why === "back" ? tr`Volver a mi jardín` : m.why === "add" ? tr`Tu email` : m.name ? tr`Guarda tu ${esc(m.name.toLowerCase())}` : tr`Guarda tu planta`;
    const text = m.why === "back" ? tr`Pon el email con el que lo guardaste. Te enviamos un código y tus plantas vuelven a este móvil.`
      : tr`Pon tu email y tu jardín quedará guardado. Si cambias de móvil, lo recuperas con él. Sin contraseña.`;
    openSheet(`${head(title)}
      <form id="mailForm" class="mail-form" novalidate><p>${text}</p>
      <input name="email" type="email" class="big-input" inputmode="email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="120" placeholder="${tr`tu@email.com`}" aria-label="${tr`Tu email`}" value="${esc(m.email)}" />
      ${error}<button class="btn block" type="submit" ${m.busy ? "disabled" : ""}>${m.busy ? tr`Enviando…` : tr`Enviarme el código`}</button>
      ${m.why === "save" ? `<button type="button" class="btn block secondary" data-action="${emailMode === "optional" ? "email-skip" : "close"}">${emailMode === "optional" ? tr`Guardar sin email` : tr`Seguir mirando sin guardar`}</button>` : ""}
      ${m.why === "back" ? `<div class="fp-links"><button type="button" class="link-btn" data-action="sync-have-key">${tr`Tengo la clave del jardín`}</button></div>` : ""}
      <p class="muted small">${tr`Usamos tu email para guardar y devolverte tu jardín, y para saber quién usa Florvia. No enviamos publicidad. <a href="https://florvia.app/privacidad/" target="_blank" rel="noopener">Privacidad</a>`}</p></form>`, "email");
  }
  if (!m.busy) setTimeout(() => (mail === m ? sheet.querySelector(".mail-form input")?.focus() : null), 50);
}
async function mailPost(path, body) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang: lang(), ...body }), signal: AbortSignal.timeout(20000) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`api:${out.error ?? (res.status >= 500 ? "later" : "x")}`);
  return out;
}
const NO_NET = tr`No hay conexión. Comprueba internet y prueba otra vez.`;
async function sendCode(email) {
  const m = mail;
  if (!m || m.busy) return;
  Object.assign(m, { email: email.trim(), error: "" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m.email)) { m.error = tr`Revisa el email: parece que falta algo.`; return mailSheet(); }
  m.busy = true;
  mailSheet();
  try {
    await mailPost("/email/start", { email: m.email });
    m.step = "code";
    track("email_sent");
  } catch (err) {
    const code = err.message.startsWith("api:") ? err.message.slice(4) : "";
    // We can't send it now (our fault, not theirs): the plant is saved on the phone and the email is asked another day.
    if (code === "later" && m.why === "save" && mail === m) {
      store.set("mj_email_later", localToday());
      track("email_later");
      mail = null;
      m.resume();
      return toast(tr`Guardada en este móvil. Otro día te pediremos el email.`);
    }
    m.error = code === "email" ? tr`Revisa el email: parece que falta algo.` : code === "wait" ? tr`Ya te hemos enviado varios códigos. Mira en correo no deseado o espera una hora.` : code ? tr`Ahora no podemos enviar el código. Prueba más tarde.` : NO_NET;
  }
  m.busy = false;
  if (mail === m) mailSheet();
}
async function checkCode(typed) {
  const m = mail;
  if (!m || m.busy) return;
  const code = String(typed).replace(/\D/g, "");
  m.error = "";
  if (code.length !== 6) { m.error = tr`Son 6 cifras.`; return mailSheet(); }
  m.busy = true;
  mailSheet();
  let out;
  try { out = await mailPost("/email/verify", { email: m.email, code, key: syncKey() ?? newKey(), old: m.why === "add" ? myEmail() : "" }); }
  catch (err) {
    const why = err.message.startsWith("api:") ? err.message.slice(4) : "";
    m.error = why === "code" ? tr`Ese código no es. Revísalo y prueba otra vez.` : why === "expired" ? tr`Ese código ya no vale. Pide otro.` : why ? tr`No se ha podido comprobar. Prueba otra vez.` : NO_NET;
    m.busy = false;
    return mail === m ? mailSheet() : undefined;
  }
  // Closed while it was being checked: the email is proven all the same, so the garden is kept; the plant waits in «Hoy».
  const open = mail === m;
  if (open) mail = null;
  return emailProven(out, open ? m : { ...m, resume: null });
}
// The code (or the link) was right: `out` = { key, existing, email }.
async function emailProven(out, m) {
  track("email_ok");
  const done = { email: out.email, resume: m.resume, why: m.why };
  const mine = syncKey();
  if (out.existing && out.key !== mine) { joinVia = "email"; joinEmail = done; return joinSheet(out.key); }
  if (!mine) { activateSync(out.key); await refreshUsageId(); }
  store.set("mj_email", out.email);
  render();
  pushNow();
  emailDone(done, m.why === "back" && !state.data.plants.length ? tr`Con ese email no había ningún jardín. Ya puedes empezar el tuyo` : tr`Email guardado`);
}
function emailDone(done, text) {
  store.set("mj_email_later", "");
  loadMe();
  if (done.resume) done.resume(); else if (sheet.open) closeSheet();
  toast(text);
}
// Tells the server that this phone went from one garden to another, so a paid plan isn't left behind. Tried again on the next opening if it fails.
async function movePlan() {
  const mv = store.get("mj_move", null);
  if (!mv) return;
  try { await mailPost("/garden/move", mv); }
  catch (err) { if (err.message !== "api:key") return; }
  localStorage.removeItem("mj_move");
  loadMe();
}
function emailInfoSheet() {
  openSheet(`<div class="sheet-head"><h2>${tr`Tu email`}</h2><button type="button" class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <section class="card"><b class="mail-to">${esc(myEmail())}</b><p class="muted small">${tr`Tu jardín está unido a este email. En otro móvil, pulsa «Ya tengo un jardín», escríbelo y tus plantas aparecen.`}</p></section>
    <button type="button" class="btn block secondary" data-action="email-new">${tr`Cambiarlo por otro`}</button>
    <p class="muted small">${tr`Para quitarlo del todo: Ajustes → Copia y datos → «Borrar mis datos del servidor».`}</p>`, "email");
}
// The link in the email. It asks for a tap because mail filters open links by themselves, and the link works only once.
function linkSheet(token) {
  openSheet(`<div class="sheet-head"><h2>${tr`Tu jardín`}</h2><button type="button" class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p>${tr`Vas a abrir tu jardín en este navegador.`}</p><div class="sheet-actions"><button type="button" class="btn block" data-action="email-link" data-token="${esc(token)}">${tr`Abrir mi jardín`}</button></div>`, "email");
}

// QR code drawn by qrcode-generator (our own copy in vendor/, loaded on first use).
async function drawQr(text) {
  if (!window.qrcode) {
    await new Promise((resolve) => {
      const sc = document.createElement("script");
      sc.src = "vendor/qrcode.min.js?v=20261230z";
      sc.onload = resolve; sc.onerror = resolve;
      document.head.append(sc);
    });
  }
  const el = $("syncQr");
  if (!el || !window.qrcode) return;
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 3, scalable: true });
}
// Joining a garden (from a #jardin= link or a typed key): show what it is, ask about this phone's plants.
let joinRemote = null;
async function joinSheet(key) {
  if (joinVia !== "email") joinEmail = null;
  const title = joinVia === "email" ? tr`Tu jardín` : tr`Unirte a un jardín`;
  openSheet(`<div class="sheet-head"><h2>${title}</h2><button class="btn small secondary" data-action="close">${tr`Cancelar`}</button></div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Buscando el jardín…`}</div>`);
  try { joinRemote = await fetchGarden(API, key); } catch { joinRemote = undefined; }
  if (joinVia === "email") {
    if (joinRemote === undefined) return openSheet(`<div class="sheet-head"><h2>${title}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
      <p class="ai-status warn">${tr`Tu email está bien, pero no se ha podido traer el jardín. Comprueba la conexión.`}</p><div class="sheet-actions"><button class="btn block" data-action="email-join" data-key="${key}">${tr`Probar otra vez`}</button></div>`, "email");
    joinRemote ??= { plants: [], log: [] }; // the email was tied to a garden that never got to be uploaded
    if (!state.data.plants.length || !joinRemote.plants.length) return actions["sync-join"]({ key }); // nothing to choose
  }
  if (joinRemote === undefined) return syncSheet(tr`No se ha podido conectar. Prueba otra vez.`, true);
  if (joinRemote === null) return syncSheet(tr`No hay ningún jardín con esa clave.`, true);
  const names = joinRemote.plants.map(plantLabel);
  const local = state.data.plants.length;
  const shared = joinVia === "email" ? tr`de tu email` : tr`compartido`;
  openSheet(`<div class="sheet-head"><h2>${title}</h2><button class="btn small secondary" data-action="close">${tr`Cancelar`}</button></div>
    <section class="card"><b>${tr`Jardín con ${names.length === 1 ? tr`1 planta` : tr`${names.length} plantas`}`}</b><p class="muted small">${esc(names.slice(0, 6).join(", "))}${names.length > 6 ? "…" : ""}${joinRemote.updatedAt ? ` ${tr`· actualizado ${ago(joinRemote.updatedAt)}`}` : ""}</p></section>
    ${local ? `<p>${tr`Este móvil ya tiene ${local === 1 ? tr`1 planta` : tr`${local} plantas`}. ¿Qué hacemos con ${local === 1 ? tr`ella` : tr`ellas`}?`}</p>
      <label class="join-opt"><input type="radio" name="joinMode" checked /><span><b>${tr`${local === 1 ? tr`Juntarla` : tr`Juntarlas`} con el jardín`}</b><small>${tr`${local === 1 ? tr`Se añade` : tr`Se añaden`} al jardín ${shared}.`}</small></span></label>
      <label class="join-opt"><input type="radio" name="joinMode" id="joinReplace" /><span><b>${tr`Usar solo el jardín ${shared}`}</b><small>${tr`${local === 1 ? tr`Se quita la` : tr`Se quitan las`} de este móvil (antes se guarda una copia).`}</small></span></label>` : ""}
    <div class="sheet-actions"><button class="btn block" data-action="sync-join" data-key="${key}">${joinVia === "email" ? tr`Continuar` : tr`Unirme`}</button></div>`, joinVia === "email" ? "email" : "");
}

// ---------- Daily push («Aviso diario», sent by the Worker at 08:00 from the synced garden) ----------
const VAPID_PUBLIC = "BAgS8ly6V2km_DtMyicFWaAQ9gGQyJdX9OP-oiXx9i9OB98Lr2H5gOkqYP9RUsYPq9333c5NPpKZgLijFUlz3ZE";
async function subscribePush() {
  const reg = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const loc = here();
  const res = await fetch(`${API}/push/subscribe`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang: lang(), sub: sub.toJSON(), key: syncKey(), lat: loc.lat, lon: loc.lon }),
  });
  if (!res.ok) throw new Error(`servidor ${res.status}`);
}
async function subscribeApns() {
  const loc = here();
  const res = await fetch(`${API}/push/apns`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang: lang(), token: nativeToken(), key: syncKey(), env: apnsEnv, lat: loc.lat, lon: loc.lon }),
  });
  if (!res.ok) throw new Error(`servidor ${res.status}`);
}
function pushSheet(message = null) {
  const on = store.get("mj_push", false);
  // Without a place the server would use Madrid's weather: it is asked first, and to those who turned the push on before this was asked.
  const where = state.loc ? "" : locationCard(on ? tr`Ahora el aviso usa el tiempo de Madrid. Elige tu ubicación para que acierte con la lluvia, el calor y las heladas.` : tr`El aviso depende de la lluvia, el calor y las heladas de tu zona. Elige tu ubicación para activarlo.`, "push");
  if (isNative) {
    const token = nativeToken();
    openSheet(`<div class="sheet-head"><h2>${tr`Aviso diario`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
      <p>${tr`Cada mañana a las 8:00, un aviso con lo que toca hoy (regar, abonar) y los avisos del tiempo (helada, calor, viento). Si no hay nada, no llega nada.`}</p>
      ${message ? `<p class="ai-status ${/No |Sin |Error|error/.test(message) ? "warn" : "ok"}">${esc(message)}</p>` : ""}
      ${where}
      ${on && token ? `<section class="card"><div class="sync-status"><span class="dot"></span>${tr`Activado · cada día a las 8:00`}</div><p class="muted small">${tr`${state.loc ? `${tr`Para ${esc(state.loc.name)}.`} ` : ""}Usa el jardín sincronizado, así que incluye lo que hagan los demás móviles.`}</p></section>
        <button class="btn block secondary" data-action="push-test">${tr`Enviar un aviso de prueba`}</button>
        <button class="btn block danger-text" data-action="push-off">${tr`Desactivar el aviso`}</button>`
      : where ? "" : `${syncKey() ? "" : `<p class="muted small">${tr`Para avisarte con la app cerrada, el servidor tiene que conocer tus plantas: se activará también la sincronización (Ajustes → Copia y datos).`}</p>`}
        <button class="btn block" data-action="push-on">${tr`Activar aviso diario`}</button>`}
      ${apnsEnv === "sandbox" ? `<p class="muted small">${tr`Entorno de pruebas: con la app de TestFlight el aviso puede no llegar.`}</p>` : ""}`);
    return;
  }
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  openSheet(`<div class="sheet-head"><h2>${tr`Aviso diario`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p>${tr`Cada mañana a las 8:00, un aviso con lo que toca hoy (regar, abonar) y los avisos del tiempo (helada, calor, viento). Si no hay nada, no llega nada.`}</p>
    ${message ? `<p class="ai-status ${/No |Sin /.test(message) ? "warn" : "ok"}">${esc(message)}</p>` : ""}
    ${!supported || (ios && !standalone) ? `<p class="ai-status warn">${ios ? tr`En iPhone, los avisos solo funcionan con la app instalada: Compartir → «Añadir a pantalla de inicio», y ábrela desde el icono.` : tr`Este navegador no admite avisos.`}</p>`
      : on ? `${where}<section class="card"><div class="sync-status"><span class="dot"></span>${tr`Activado · cada día a las 8:00`}</div><p class="muted small">${tr`${state.loc ? `${tr`Para ${esc(state.loc.name)}.`} ` : ""}Usa el jardín sincronizado, así que incluye lo que hagan los demás móviles.`}</p></section>
        <button class="btn block secondary" data-action="push-test">${tr`Enviar un aviso de prueba`}</button>
        <button class="btn block danger-text" data-action="push-off">${tr`Desactivar el aviso`}</button>`
      : where || `${syncKey() ? "" : `<p class="muted small">${tr`Para avisarte con la app cerrada, el servidor tiene que conocer tus plantas: se activará también la sincronización (Ajustes → Copia y datos).`}</p>`}
        <button class="btn block" data-action="push-on">${tr`Activar aviso diario`}</button>`}`);
}

// ---------- Sharing (read-only copies; see the Worker's /share) ----------
// A fixed copy of a garden or of an explored plant, with a link that expires in 90 days. Nothing can be
// edited from it and nothing asks the AI. Notes, history and exact location never leave the phone.
const SHARE_PLANT_KEYS = ["name", "nick", "species", "zone", "photo", "refPhoto", "seasons", "tips", "feedTypes", "frostSensitive", "minTemp", "sunNeed", "sunSensitive", "sun", "rainReaches", "inPot", "indoor", "autoWater", "size", "info"];
const shareLink = (kind, id) => `${appUrl()}#${kind === "garden" ? "ver" : tr`planta`}=${id}`;
async function createShare(body) {
  let res;
  try { res = await fetch(`${API}/share`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }); }
  catch { throw new Error("network"); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? "ai");
  store.set("mj_shares", [...store.get("mj_shares", []), { id: out.id, expires: out.expires }]); // so «Borrar mis datos» can remove them
  return out;
}
const shareErrorText = (err) => ({ too_big: tr`Pesa demasiado: quita alguna foto y prueba otra vez.`, limit: tr`Has creado muchos enlaces hoy. Prueba mañana.`, network: tr`Sin conexión. Prueba otra vez.` }[err.message] ?? tr`No se ha podido crear el enlace.`);
async function shareOut(url, text) {
  if (isNative || navigator.share) { await shareAny({ title: "Florvia", text, url }); return; }
  await navigator.clipboard?.writeText(url).catch(() => {});
  toast(tr`Enlace copiado`);
}
function toast(text) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); }
  (sheet.open ? sheet : document.body).append(t);
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2600);
}
let gardenShare = null; // { link, expires } once created
function shareGardenSheet(message = null, busy = false) {
  const n = state.data.plants.length;
  openSheet(`<div class="sheet-head"><h2>${tr`Compartir mi jardín`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p>${tr`Crea un enlace para que otra persona vea tus plantas: fotos, zonas y cuidados. <b>Solo ver</b>: no puede cambiar nada y no gasta IA.`}</p>
    <ul class="id-tips"><li>${tr`Es una <b>copia de hoy</b>: si luego cambias algo, no se actualiza (crea otro enlace).`}</li><li>${tr`No incluye tus notas, el historial ni tu ubicación.`}</li><li>${tr`Caduca a los 90 días.`}</li></ul>
    ${message ? `<p class="ai-status warn">${esc(message)}</p>` : ""}
    ${gardenShare ? `<input class="big-input key-input select-on-focus" readonly value="${esc(gardenShare.link)}" />
      <p class="muted small">${tr`Copia del ${esc(fmtDate(localToday()))} · caduca el ${esc(fmtDate(new Date(gardenShare.expires).toISOString().slice(0, 10)))}`}</p>
      <div class="two-btns"><button class="btn secondary" data-action="share-garden-copy">${tr`Copiar enlace`}</button><button class="btn" data-action="share-garden-send">${tr`Compartir`}</button></div>`
      : n ? `<button class="btn block" data-action="share-garden-create" ${busy ? "disabled aria-busy=\"true\"" : ""}>${busy ? tr`Creando…` : tr`Crear enlace con mis ${n === 1 ? tr`planta` : tr`${n} plantas`}`}</button>` : `<p class="muted">${tr`Aún no tienes plantas que compartir.`}</p>`}`);
}
// What someone sees when they open a shared garden: the list, and each plant read-only.
let viewing = null; // { plants, zoneSun, at, expires }
const plantPills = (p) => [
  p.frostSensitive ? ["snow", tr`Sensible a heladas`] : null,
  p.sunNeed ? [LIGHT_ICON[p.sunSensitive ? "shade" : p.sunNeed], p.sunSensitive ? tr`Sensible al sol directo` : tr`Pide ${SUN_NEED_LABEL[p.sunNeed]}`] : null,
  isIndoor(p) ? ["home", tr`Dentro de casa`] : null,
  [p.inPot ? "pot" : "ground", p.inPot ? tr`Maceta` : tr`Suelo`],
  isIndoor(p) ? null : [p.rainReaches ? "rain" : "umbrella", p.rainReaches ? tr`Le llega la lluvia` : tr`A cubierto`],
  p.autoWater ? ["drip", tr`Riego automático`] : null,
  p.size ? ["sprout", tr`Tamaño ${(SIZE_LABEL[p.size] ?? "").toLowerCase()}`] : null,
].filter(Boolean);
function viewGardenSheet() {
  const v = viewing;
  const zones = [...new Set(v.plants.map((p) => p.zone || tr`Sin zona`))].sort((a, b) => a.localeCompare(b, "es"));
  openSheet(`<div class="sheet-head"><h2>${tr`Jardín compartido`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p class="muted small">${tr`Copia del ${esc(fmtDate(new Date(v.at).toISOString().slice(0, 10)))}. Solo para ver: no se actualiza.`}</p>
    ${zones.map((zone) => {
      const sun = v.zoneSun[zone === tr`Sin zona` ? "" : zone];
      return `<div class="zone-title">${esc(zone)} · ${v.plants.filter((p) => (p.zone || tr`Sin zona`) === zone).length}${sun ? `<span class="zone-auto">${ICONS[LIGHT_ICON[sun]]}${SUN_LABEL[sun]}</span>` : ""}</div><section class="card list-card">${v.plants.map((p, i) => ({ p, i })).filter(({ p }) => (p.zone || tr`Sin zona`) === zone).map(({ p, i }) =>
        `<button class="p-row" data-action="view-plant" data-i="${i}">${thumb(p, "thumb p-thumb")}<div class="body"><div class="p-name">${esc(plantLabel(p))}</div>${p.species ? `<div class="p-sp">${esc(p.species)}</div>` : ""}</div>${traits(p)}<span class="chev">${ICONS.chevron}</span></button>`).join("")}</section>`;
    }).join("")}
    <p class="muted small">${tr`¿Te gusta? Cierra esto y pulsa + para empezar el tuyo.`}</p>`, "shared");
}
function viewPlantSheet(i) {
  const p = viewing.plants[i];
  if (!p) return viewGardenSheet();
  const season = seasonOf(localToday(), here().lat);
  const hero = p.photo || p.refPhoto?.url;
  openSheet(`<div class="sheet-head"><h2>${esc(plantLabel(p))}</h2><div class="row"><button class="btn small secondary" data-action="view-back">${tr`Atrás`}</button><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div></div>
    ${hero ? `<img class="hero-photo" src="${esc(hero)}" alt="" />${!p.photo && p.refPhoto ? `<small class="hero-credit">${tr`Foto de referencia: ${esc(p.refPhoto.credit)}`}</small>` : ""}` : ""}
    ${p.species || p.zone ? `<p class="muted">${p.nick ? `${esc(p.name)} · ` : ""}${p.species ? `<em>${esc(p.species)}</em>` : ""}${p.species && p.zone ? " · " : ""}${esc(p.zone ?? "")}</p>` : ""}
    <div class="traits">${plantPills(p).map(([icon, label]) => `<span class="trait">${ICONS[icon]}${esc(label)}</span>`).join("")}</div>
    ${p.seasons ? `<section class="card"><div class="sec">${tr`Riego y abono por estación`}</div><div class="season-read"><span></span><span class="st-h">${tr`Regar cada`}</span><span class="st-h">${tr`Abonar cada`}</span>${seasonReadCells(p.seasons, season)}</div>
      ${p.tips?.[season] ? `<div class="n-tip">${ICONS[SEASON_ICON[season]]}<span>${esc(p.tips[season])}</span></div>` : ""}</section>` : ""}
    ${aboutCard(p)}`, "shared");
}
// Opens a link that came with #ver= (a garden) or #planta= (an explored plant).
async function openShared(id) {
  openSheet(`<div class="sheet-head"><h2>${tr`Compartido contigo`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Abriendo…`}</div>`);
  let doc = null;
  try { const res = await fetch(`${API}/share/${id}`, { signal: AbortSignal.timeout(20000) }); if (res.ok) doc = await res.json(); } catch {}
  if (!doc) return openSheet(`<div class="sheet-head"><h2>${tr`Compartido contigo`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div><p class="ai-status warn">${tr`Este enlace ha caducado o no existe. Pídele a quien te lo envió que cree otro.`}</p>`);
  if (doc.kind === "garden") {
    viewing = { plants: doc.data.plants.map(scrubPlant), zoneSun: doc.data.zoneSun ?? {}, at: doc.at, expires: doc.expires };
    return viewGardenSheet();
  }
  const { care, calendar, refPhoto: ph, photo, place } = doc.data;
  explore = {
    state: "done", name: care.commonName || care.species, query: null, photo, care, calendar: calendar ?? null, refPhoto: ph ?? null,
    shared: { place, at: doc.at },
    report: fitReport(care, state.data.plants, zoneSun(), seasonOf(localToday(), here().lat), here().name),
  };
  exploreSheet();
}

// Example plant sheets from the landing («Plantas populares» → «Verla en la app»): app/demo/<planta>.json (made by tools/make-demos.mjs from the
// real AI answer for Madrid). Opens the same view as a shared plant, so visitors see what a sheet is like without spending any AI.
async function openDemo(slug) {
  openSheet(`<div class="sheet-head"><h2>${tr`Ejemplo de ficha`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Abriendo la ficha…`}</div>`);
  let doc = null;
  try { const res = await fetch(`demo/${slug}.json`, { signal: AbortSignal.timeout(15000) }); if (res.ok) doc = await res.json(); } catch {}
  if (!doc?.care) return openSheet(`<div class="sheet-head"><h2>${tr`Ejemplo de ficha`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div><p class="ai-status warn">${tr`No se ha podido abrir este ejemplo. Prueba a buscar la planta en «Explorar».`}</p>`);
  const { care, calendar, refPhoto: ph, place } = doc;
  explore = {
    state: "done", name: care.commonName || care.species, query: null, photo: null, care, calendar: calendar ?? null, refPhoto: ph ?? null,
    shared: { place, at: doc.made, demo: true },
    report: fitReport(care, state.data.plants, zoneSun(), seasonOf(localToday(), here().lat), here().name),
  };
  exploreSheet();
}

function moreView() {
  const loc = state.loc ?? DEFAULT_LOC;
  const aiOn = !aiOff() && (aiOpen === true || (aiCode() && codeStatus?.kind !== "warn"));
  const pending = pendingUpgrades().length;
  const standalone = isStandalone();
  const row = (action, icon, color, label, value = "", chevron = true, disabled = false) =>
    `<button type="button" class="l-row" data-action="${action}" ${disabled ? "disabled" : ""}><span class="l-ico" style="background:${color}">${ICONS[icon]}</span><span class="l-label">${label}</span><span class="l-value">${value}${chevron ? `<span class="chev">${ICONS.chevron}</span>` : ""}</span></button>`;
  const ok = (t) => `<span class="ok">${ICONS.circleCheck}${t}</span>`;
  return `
    <div class="group-title">${tr`Tu cuenta`}</div>
    <section class="card list-card settings">
      ${emailMode !== "off" || myEmail() ? row("email-open", "mail", "#2f8f4e", tr`Tu email`, myEmail() ? `<span class="l-email">${esc(myEmail())}</span>` : me?.email ? ok(tr`Guardado`) : tr`Sin poner`) : ""}
      ${row("open-premium", "sparkle", "#7a56d6", tr`Plan`, esc(planLabel()))}
      ${row("open-data", "database", "#0a84ff", tr`Copia y datos`, syncKey() ? ok(tr`Sincronizado`) : tr`Solo en este móvil`)}
    </section>
    <div class="group-title">${tr`Avisos`}</div>
    <section class="card list-card settings">
      ${row("open-push", "bell", "#c93b30", tr`Aviso diario`, store.get("mj_push", false) && (!isNative || nativeToken()) ? ok("8:00") : `<b class="turn-on">${tr`Activar`}</b>`)}
      ${row("open-place", "pin", "#3b82f6", tr`Ubicación`, esc(loc.name))}
    </section>
    ${standalone ? "" : `<p class="group-foot">${tr`Para recibir avisos en el iPhone, instala la app: Compartir → «Añadir a pantalla de inicio».`}</p>`}
    <div class="group-title">${tr`La app`}</div>
    <section class="card list-card settings">
      ${row("open-lang", "globe", "#6e6e73", lang() === "en" ? "Language · Idioma" : "Idioma · Language", LANGS[lang()])}
      ${row("open-ai", "sparkle", "#7a56d6", tr`Asistente IA`, aiOff() ? tr`Apagada` : aiOn ? ok(tr`Activado`) : tr`Sin activar`)}
      ${row("open-feedback", "notes", "#3b82f6", tr`Ayuda y comentarios`)}
      ${pending || upgrade ? row("open-upgrades", "refresh", "#c7771a", tr`Fichas por actualizar`, pending ? `<span class="dot"></span>${pending}` : tr`Al día`) : ""}
    </section>
    ${versionFoot()}`;
}
// Ajustes → «Copia y datos»: everything about where the plants are kept, and taking them somewhere else.
function dataSheet() {
  const none = !state.data.plants.length;
  const item = (action, icon, color, label, note, value = "", disabled = false) => `<button type="button" class="l-row" data-action="${action}" ${disabled ? "disabled" : ""}><span class="l-ico" style="background:${color}">${ICONS[icon]}</span><span class="l-label">${label}<small>${note}</small></span><span class="l-value">${value}<span class="chev">${ICONS.chevron}</span></span></button>`;
  openSheet(`<div class="sheet-head"><h2>${tr`Copia y datos`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p class="muted small">${syncKey() ? tr`Tus plantas se guardan en este móvil y en el servidor de Florvia.` : tr`Tus plantas se guardan solo en este móvil.`}</p>
    <section class="card list-card settings">
      ${item("open-sync", "sync", "#0a84ff", tr`Sincronizar`, tr`Tu jardín igual en varios móviles`, syncKey() ? `<span class="ok">${ICONS.circleCheck}${tr`Activada`}</span>` : tr`Desactivada`)}
      ${item("open-share", "share", "#0a84ff", tr`Compartir mi jardín`, tr`Un enlace solo para verlo`)}
      ${item("export-ics", "calendar", "#2f8f4e", tr`Pasar al calendario`, tr`Riegos y abonados como eventos. Si cambias algo, vuelve a pasarlo.`, "", none)}
    </section>
    <section class="card list-card settings">
      ${item("export-json", "download", "#6e6e73", tr`Guardar una copia`, tr`Un archivo con tus plantas y su historial`)}
      ${item("import-json", "upload", "#6e6e73", tr`Abrir una copia`, tr`Sustituye lo que hay en este móvil`)}
    </section>
    <section class="card list-card settings">${item("delete-server", "x", "#c93b30", tr`Borrar mis datos del servidor`, tr`Tus plantas siguen en este móvil`)}</section>
    ${usageCode ? `<p class="group-foot">${tr`Código de uso: <b>${usageCode}</b>.`}</p>` : ""}
    <input type="file" id="importFile" accept="application/json" hidden />`, "data");
}

// The language: the phone's until one is chosen here (i18n.js). Every text is chosen while loading, so a change starts the app again.
const LANGS = { es: "Español", en: "English" };
function langSheet() {
  openSheet(`
    <div class="sheet-head"><h2>${tr`Idioma`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <section class="card list-card settings">${Object.entries(LANGS).map(([l, name]) =>
      `<button type="button" class="l-row" data-action="lang-set" data-lang="${l}" lang="${l}" aria-pressed="${l === lang()}"><span class="l-label">${name}</span>${l === lang() ? `<span class="ok">${ICONS.check}</span>` : ""}</button>`).join("")}</section>
    <p class="muted small">${tr`Las fichas y las notas que ya tienes guardadas se quedan en el idioma en que se crearon.`}</p>`);
}

// Sheets opened from Ajustes. They redraw on render() while open (saving the code, upgrade progress).
function aiSheet() {
  openSheet(`
    <div class="sheet-head"><h2>${tr`Asistente IA`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <p class="muted">${tr`Al añadir una planta, la IA propone sola sus cuidados por estación para tu zona; también puedes pedírselo desde Editar.${aiOpen ? ` ${tr`No hace falta código.`}` : ` ${tr`Necesita tu código de acceso.`}`}`}</p>
    <button type="button" class="l-row switch-row" role="switch" aria-checked="${!aiOff()}" data-action="ai-toggle"><span class="l-label">${tr`Usar la IA en este móvil`}</span><span class="switch" aria-hidden="true"></span></button>
    ${isNative || aiOpen ? "" : `<form id="aiCodeForm" class="row">
      <input type="text" name="code" class="code-input" placeholder="${tr`Código de acceso`}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(store.get("mj_ai_code", ""))}" />
      <button class="btn small" type="submit">${tr`Guardar`}</button>
    </form>`}
    ${codeStatus ? `<p class="ai-status ${codeStatus.kind}">${esc(codeStatus.text)}</p>` : ""}`, "ai");
}
function upgradesSheet() {
  openSheet(`
    <div class="sheet-head"><h2>${tr`Fichas por actualizar`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    ${upgradesCard() || `<p class="muted">${tr`Todas tus fichas están al día.`}</p>`}`, "upgrades");
}
// ---------- Premium: plan, limits and the «Quiero Premium» screen ----------
// The plan lives on the server (/me, from the garden key). Plants are limited here because they live on the phone; the
// AI limits are applied by the Worker (402 "paywall"). Until the start date nothing is limited and nobody pays.
const PRICES = { monthly: tr`1 € al mes`, yearly: tr`9,99 € al año`, lifetime: tr`20 € de por vida` };
let me = null; // { plan, premium, enforced, start, limits, used, lifetimeLeft } from /me
let premiumUi = { reason: "", sent: "", email: "", error: "" };
async function loadMe() {
  try {
    const res = await fetch(`${API}/me`, { headers: aiHeaders() });
    if (!res.ok) return;
    me = await res.json();
    store.set("mj_chat_on", Boolean(me.chat?.open));
    render();
    if (sheet.open && sheet.dataset.view === "premium") premiumSheet(premiumUi.reason, true);
  } catch {}
}
const plantLimitHit = () => Boolean(me && me.enforced && !me.premium && me.limits?.plants && state.data.plants.length >= me.limits.plants);
const accessDaysLeft = () => (me?.accessUntil ? Math.max(0, Math.ceil((me.accessUntil - Date.now()) / 86400000)) : 0);
const trialDaysLeft = () => (me?.plan === "trial" && me.trialEnds ? Math.max(0, daysBetween(localToday(), me.trialEnds)) : 0);
const planLabel = () => (!me ? "" : me.plan === "lifetime" ? tr`Premium · de por vida` : me.plan === "trial" ? tr`Prueba gratuita · ${trialDaysLeft()} ${trialDaysLeft() === 1 ? tr`día` : tr`días`}` : me.premium ? "Premium" : me.enforced ? tr`Gratis` : tr`Próximamente`);
function premiumSheet(reason = "", keep = false) {
  const head = `<div class="sheet-head"><h2>Florvia Premium</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>`;
  if (!keep) { premiumUi = { reason, sent: "", email: premiumUi.email, error: "", thanks: false }; track("paywall_view"); }
  if (!me) { loadMe(); return openSheet(`${head}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Cargando…`}</div>`, "premium"); }
  if (isNative) loadStore();
  const L = me.limits;
  const used = me.used ?? {};
  const row = (t, v) => `<div class="u-row"><span>${t}</span><b>${v}</b></div>`;
  const REASON = {
    plants: tr`Con el plan gratuito puedes tener ${me.limits?.plants ?? 8} plantas.`,
    suggest: tr`Has usado tus ${me.limits?.suggest ?? 5} búsquedas de «Ideas de plantas nuevas» de este mes.`,
    identify: tr`Has usado tus ${me.limits?.identify ?? 5} identificaciones por foto de este mes.`,
    diagnose: tr`Has usado tus ${me.limits?.diagnose ?? 5} diagnósticos de este mes.`,
  };
  if (me.premium && me.plan !== "trial") {
    return openSheet(`${head}
      <section class="card"><b>${tr`Tienes Premium${me.plan === "lifetime" ? ` ${tr`· de por vida`}` : ""}`}</b>
        <p class="muted">${tr`Gracias por apoyar Florvia.${me.source === "gift" && me.accessUntil ? ` ${tr`Lo tienes hasta el ${fmtDate(new Date(me.accessUntil).toISOString().slice(0, 10))}.`}` : ""}`}</p></section>
      <section class="card"><div class="sec">${tr`Este mes`}</div>${row(tr`Ideas de plantas nuevas`, tr`${used.suggest ?? 0} de ${L.suggest}`)}${row(tr`Identificar por foto`, tr`${used.identify ?? 0} de ${L.identify}`)}${row(tr`¿Qué le pasa?`, tr`${used.diagnose ?? 0} de ${L.diagnose}`)}${L.plants ? "" : row(tr`Plantas`, tr`ilimitadas`)}</section>
      <p class="muted small">${tr`Las consultas guardadas en memoria no cuentan. El contador se reinicia el día 1.`}</p>
      ${me.paid ? `<section class="card"><div class="sec">${tr`Tu suscripción`}</div><p class="muted small">${me.paid.plan === "lifetime" ? tr`Pago único «de por vida».` : me.paid.until ? tr`Cancelada: sigue activa hasta el ${fmtDate(new Date(me.paid.until).toISOString().slice(0, 10))}.` : tr`Activa.`}</p>
        ${manageHtml()}${premiumUi.error ? `<p class="ai-status warn">${esc(premiumUi.error)}</p>` : ""}</section>` : ""}
      ${isNative && String(me.source).startsWith("internal") && me.paid?.source !== "apple" ? `<section class="card"><div class="sec">${tr`Probar la compra de Apple`}</div>${applePlans()}</section>` : ""}
      ${!isNative && me.payments && String(me.source).startsWith("internal") ? `<section class="card"><div class="sec">${tr`Probar el pago${me.sandbox ? ` ${tr`(modo de prueba)`}` : ""}`}</div>
        <p class="muted small">${tr`Solo lo ves en tus dispositivos. Tarjeta de prueba de Polar: 4242 4242 4242 4242, cualquier fecha futura y cualquier CVC.`}</p>
        <button type="button" class="btn block secondary" data-action="premium-buy" data-c="monthly">${tr`Mensual · ${PRICES.monthly}`}</button>
        <button type="button" class="btn block secondary" data-action="premium-buy" data-c="yearly">${tr`Anual · ${PRICES.yearly}`}</button>
        <button type="button" class="btn block secondary" data-action="premium-buy" data-c="lifetime">${tr`De por vida · ${PRICES.lifetime}`}</button>
        ${premiumUi.error ? `<p class="ai-status warn">${esc(premiumUi.error)}</p>` : ""}</section>` : ""}`, "premium");
  }
  const sent = premiumUi.sent;
  const plan = (key, name, price, extra = "", best = false) => `<div class="pm-plan ${best ? "best" : ""}"><div><b>${name}</b><span>${price}</span>${extra ? `<small>${extra}</small>` : ""}</div>
    <button type="button" class="btn small ${best ? "" : "secondary"}" data-action="${me.payments ? "premium-buy" : "premium-intent"}" data-c="${key}" ${sent ? "disabled" : ""}>${me.payments ? tr`Elegir` : tr`Quiero esto`}</button></div>`;
  const F = me.freeLimits ?? L;
  const versus = (t, a, b, monthly = false) => `<tr><th scope="row">${t}${monthly ? "<small>"+tr`al mes`+"</small>" : ""}</th><td>${a}</td><td>${b}</td></tr>`;
  const trial = me.plan === "trial";
  const trialOver = !me.premium && me.trialEnds && me.trialEnds < localToday();
  openSheet(`${head}
    ${trial ? `<section class="card"><b>${tr`Tienes Premium gratis · ${trialDaysLeft()} ${trialDaysLeft() === 1 ? tr`día` : tr`días`}`}</b>
      <p class="muted small">${tr`Todo Florvia sin límites hasta el ${fmtDate(me.trialEnds)}. Después pasas al plan gratuito, salvo que elijas un plan.`}</p>
      ${row(tr`Ideas de plantas este mes`, `${me.used?.suggest ?? 0}`)}${row(tr`Identificaciones este mes`, `${me.used?.identify ?? 0}`)}${row(tr`Diagnósticos este mes`, `${me.used?.diagnose ?? 0}`)}</section>` : ""}
    ${trialOver ? `<section class="card"><b>${tr`Tu mes de Premium gratis terminó`}</b><p class="muted small">${tr`Ahora tienes el plan gratuito. Si quieres seguir con Premium, elige un plan.`}</p></section>` : ""}
    ${premiumUi.reason && me.enforced ? `<p class="ai-status warn">${esc(REASON[premiumUi.reason] ?? "")}</p>` : ""}
    ${premiumUi.thanks ? `<p class="ai-status ok">${tr`¡Gracias! Estamos activando tu plan: puede tardar unos segundos.`}</p>` : ""}
    <section class="card"><div class="sec">${trial ? tr`Después de la prueba` : me.enforced ? tr`Gratis y Premium` : tr`Cómo será`}</div>
      ${me.enforced || trial ? "" : `<p class="muted small">${tr`A partir del ${fmtDate(me.start)} habrá un plan gratuito y un plan Premium. Todas las personas tienen un mes de Premium gratis al empezar.`}</p>`}
      <table class="pm-table"><thead><tr><td></td><th scope="col">${tr`Gratis`}</th><th scope="col">Premium</th></tr></thead><tbody>
        ${versus(tr`Plantas`, F.plants, tr`Sin límite`)}${versus(tr`Ideas de plantas nuevas`, F.suggest, PLAN_PREMIUM.suggest, true)}${versus(tr`Identificar por foto`, F.identify, PLAN_PREMIUM.identify, true)}${versus(tr`¿Qué le pasa?`, F.diagnose, PLAN_PREMIUM.diagnose, true)}
      </tbody></table>
      <p class="muted small">${tr`Siempre gratis: ficha de cada planta, Explorar, «¿Dónde está mejor?», compartir, sincronizar y el aviso diario.`}</p></section>
    <section class="card"><div class="sec">Premium</div>
      ${isNative ? applePlans() : `${plan("yearly", tr`Anual`, PRICES.yearly, tr`La mejor opción`, true)}${plan("monthly", tr`Mensual`, PRICES.monthly)}${plan("lifetime", tr`De por vida`, PRICES.lifetime, me.lifetimeLeft ? tr`Solo para las primeras personas · quedan ${me.lifetimeLeft}` : tr`Agotado`)}
      <label class="seg-label" for="pmEmail">${me.payments ? tr`Tu correo (opcional)` : tr`Tu correo, para avisarte cuando abramos los pagos (opcional)`}</label>
      <input id="pmEmail" type="email" class="big-input" inputmode="email" autocomplete="off" maxlength="80" placeholder="${tr`nombre@correo.com`}" value="${esc(premiumUi.email)}" />
      ${sent ? `<p class="ai-status ok">${tr`¡Apuntado! Todavía no se puede pagar: te avisamos en cuanto esté abierto.`}</p>` : ""}
      ${premiumUi.error ? `<p class="ai-status warn">${esc(premiumUi.error)}</p>` : ""}
      ${me.payments ? "" : `<p class="muted small">${tr`Los pagos aún no están abiertos. Al pulsar solo apuntamos tu interés.`}</p>`}`}</section>`, "premium");
}

// Where a plan is managed: each shop looks after its own (Polar on the web, Apple on the iPhone).
function manageHtml() {
  if (me.paid.source === "apple") return me.paid.plan === "lifetime" ? "" : isNative
    ? `<button type="button" class="btn block secondary" data-action="apple-manage">${tr`Gestionar o cancelar`}</button>`
    : `<p class="muted small">${tr`La contrataste en la app de iPhone. Para cancelarla: Ajustes del iPhone → tu nombre → Suscripciones.`}</p>`;
  if (me.paid.source !== "polar") return "";
  if (isNative) return `<p class="muted small">${tr`La contrataste en la web y se gestiona allí.`}</p>`;
  return `<button type="button" class="btn block secondary" data-action="premium-portal">${tr`Ver recibos${me.paid.plan === "lifetime" ? "" : ` ${tr`o cancelar`}`}`}</button>`;
}

// ---------- Premium in the iPhone app (App Store) ----------
// Same plans as the web, charged by Apple. The prices always come from the App Store (each country has its own). The plan is tied to the
// garden key, like on the web, and the Worker turns it on after checking the purchase itself (POST /apple/sync).
let shop = { state: "idle", prices: {} }; // state: idle | loading | ready | error
let shopBusy = "";
async function loadStore(retry = false) {
  if (!me?.applePayments || shop.state === "loading" || shop.state === "ready" || (shop.state === "error" && !retry)) return;
  shop = { state: "loading", prices: {} };
  try { shop = { state: "ready", prices: await storePrices() }; } catch { shop = { state: "error", prices: {} }; }
  if (sheet.open && sheet.dataset.view === "premium") premiumSheet(premiumUi.reason, true);
}
function applePlans() {
  const legal = `<p class="muted small pm-legal">${tr`<a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">Condiciones de uso</a> · <a href="https://florvia.app/privacidad/">Privacidad</a>`}</p>`;
  if (!me.applePayments || shop.state === "error") return `<p class="ai-status warn">${tr`Ahora mismo no se puede conectar con la App Store.`}</p>${me.applePayments ? `<button type="button" class="btn block secondary" data-action="apple-retry">${tr`Reintentar`}</button>` : ""}${legal}`;
  if (shop.state !== "ready") return `<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Cargando precios…`}</div>`;
  const P = shop.prices;
  const plan = (key, name, per, extra = "", best = false) => (P[key] ? `<div class="pm-plan ${best ? "best" : ""}"><div><b>${name}</b><span>${esc(P[key])}${per}</span>${extra ? `<small>${extra}</small>` : ""}</div>
    <button type="button" class="btn small ${best ? "" : "secondary"}" data-action="apple-buy" data-c="${key}" ${shopBusy ? "disabled" : ""}>${shopBusy === key ? tr`Un momento…` : tr`Elegir`}</button></div>` : "");
  return `${plan("yearly", tr`Anual`, ` ${tr`al año`}`, tr`La mejor opción`, true)}${plan("monthly", tr`Mensual`, ` ${tr`al mes`}`)}${me.lifetimeLeft ? plan("lifetime", tr`De por vida`, tr`, pago único`, tr`Solo para las primeras personas · quedan ${me.lifetimeLeft}`) : ""}
    ${premiumUi.error ? `<p class="ai-status warn">${esc(premiumUi.error)}</p>` : ""}
    <p class="muted small">${tr`El pago se carga en tu cuenta de Apple. Los planes mensual y anual se renuevan solos salvo que los canceles al menos 24 horas antes, en Ajustes del iPhone → tu nombre → Suscripciones.${syncKey() ? "" : ` ${tr`Al comprar se activa la sincronización, para que tu plan te siga a otros móviles y a la web.`}`}`}</p>
    <button type="button" class="btn block secondary" data-action="apple-restore" ${shopBusy ? "disabled" : ""}>${shopBusy === "restore" ? tr`Buscando…` : tr`Restaurar compras`}</button>${legal}`;
}
// The plan needs a garden key; the id Apple's purchase is tied to is its hash (the Worker works out the same one from X-Key). Without sync, the
// key is only made and kept on this phone (mj_buy_key): nothing goes up to the server until Apple confirms the purchase (shopGardenOn).
async function shopGarden() {
  let key = syncKey();
  if (!key) { key = store.get("mj_buy_key", null) ?? newKey(); store.set("mj_buy_key", key); }
  return gardenId(key);
}
async function shopGardenOn() {
  if (!syncKey()) { activateSync(store.get("mj_buy_key", null) ?? newKey()); await refreshUsageId(); await pushNow(); }
  localStorage.removeItem("mj_buy_key");
}
// signed = the purchases as Apple signed them; move = the person has just bought or restored, so the plan comes to this garden.
async function appleSync({ signed = [], renewals = [] }, move) {
  const res = await fetch(`${API}/apple/sync`, { method: "POST", headers: aiHeaders(), body: JSON.stringify({ signed, renewals, move }) });
  if (!res.ok) throw new Error("sync");
  return (await res.json()).active === true;
}
// Apple has already charged: insist a few times in case the connection fails.
async function appleActivate(bought) {
  await shopGardenOn();
  for (const wait of [0, 2000, 4000, 8000]) {
    await new Promise((r) => setTimeout(r, wait));
    if (await appleSync(bought, true).catch(() => false)) { await loadMe(); return true; }
  }
  return false;
}
async function appleRun(what) {
  if (shopBusy) return;
  shopBusy = what;
  premiumUi.error = "";
  premiumSheet(premiumUi.reason, true);
  try {
    if (what === "restore") {
      const found = await storeRestore();
      if (!found.signed?.length) premiumUi.error = tr`No hay ninguna compra activa en esta cuenta de Apple.`;
      else if (await appleActivate(found)) toast(tr`Compra restaurada`);
      else premiumUi.error = tr`Hemos encontrado tu compra, pero no se ha podido activar todavía. Prueba otra vez en un minuto.`;
    } else {
      const r = await storeBuy(what, await shopGarden());
      if (r.status === "cancelled") localStorage.removeItem("mj_buy_key");
      else if (r.status === "pending") premiumUi.error = tr`La compra está pendiente de aprobación. Premium se activará cuando se apruebe.`;
      else if (r.status === "ok") {
        if (await appleActivate(r)) toast(tr`¡Gracias! Ya tienes Premium`);
        else premiumUi.error = tr`Apple ha confirmado el pago, pero Premium tarda en activarse. No vuelvas a pagar: pulsa «Restaurar compras» en un minuto.`;
      }
    }
  } catch { premiumUi.error = tr`No se ha podido completar. No hemos activado nada; prueba otra vez.`; }
  shopBusy = "";
  if (sheet.open && sheet.dataset.view === "premium") premiumSheet(premiumUi.reason, true);
}
// On opening the app: a purchase approved later (or paid just before the app closed), a renewal or a cancellation that the server doesn't
// know yet.
async function appleCheck() {
  const waiting = Boolean(store.get("mj_buy_key", null)); // a purchase begun on this phone without knowing how it ended
  if (!syncKey() && !waiting) return;
  try {
    await refreshUsageId();
    if (!me) await loadMe();
    if (!me?.applePayments) return;
    const found = await storeActive();
    if (!found.signed?.length) return;
    if (waiting) await shopGardenOn();
    await appleSync(found, false);
    await loadMe();
  } catch {}
}
const PLAN_PREMIUM = { suggest: 30, identify: 30, diagnose: 30 };
// Polar checkout / customer portal: the Worker makes the session, the person pays on Polar's page and comes back to ?premium=ok.
const PAY_ERRORS = { sync: tr`Para pagar, activa antes la sincronización (Ajustes → Copia y datos): tu plan te sigue así a todos tus móviles.`, soldout: tr`Las plazas «de por vida» se han agotado. Elige otro plan.`, closed: tr`Los pagos aún no están abiertos.`, none: tr`No hay ninguna suscripción que gestionar.`, already: tr`Ya tienes Premium: no hace falta pagar otra vez.` };
async function polarGo(path, body) {
  premiumUi.error = "";
  try {
    const res = await fetch(`${API}${path}`, { method: "POST", headers: aiHeaders(), body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.url) throw new Error(out.error in PAY_ERRORS ? out.error : "x");
    location.href = out.url;
    return;
  } catch (err) { premiumUi.error = PAY_ERRORS[err.message] ?? tr`No se ha podido abrir el pago. Prueba otra vez.`; }
  premiumSheet(premiumUi.reason, true);
}
const premiumBuy = (choice) => { if ($("pmEmail")) premiumUi.email = $("pmEmail").value.trim(); return polarGo("/polar/checkout", { choice, email: premiumUi.email }); };
const premiumPortal = () => polarGo("/polar/portal", {});
async function premiumIntent(choice) {
  if ($("pmEmail")) premiumUi.email = $("pmEmail").value.trim();
  premiumUi.error = "";
  try {
    const res = await fetch(`${API}/premium/intent`, { method: "POST", headers: aiHeaders(), body: JSON.stringify({ choice, contact: premiumUi.email }) });
    if (!res.ok) throw new Error("x");
    premiumUi.sent = choice;
    track("premium_intent");
  } catch { premiumUi.error = tr`No se ha podido apuntar. Prueba otra vez.`; }
  premiumSheet(premiumUi.reason, true);
}

// ---------- «Chat» about your plants ----------
// The conversation stays on this phone (mj_chat); each message goes to the Worker (/chat) with the recent ones and a summary of the garden. The AI
// only proposes changes: each one is a card, and nothing is saved until the person taps it. Only shown when the server says it is open (/me).
const CHAT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z"/></svg>`;
const CHAT_KEEP = 40; // messages kept on the phone
// A save cut short by closing the app can be tried again.
const chat = { messages: store.get("mj_chat", []).map((m) => ({ ...m, actions: m.actions?.map((a) => (a.state === "saving" ? { ...a, state: "ask" } : a)) })), focus: "", photo: null, busy: false, error: "", run: 0, after: null };
const chatOn = () => (me ? Boolean(me.chat?.open) : store.get("mj_chat_on", false));
const chatLeft = () => (me?.chat?.open ? Math.max(0, me.chat.limit - me.chat.used) : null);
function chatLeftText() {
  const n = chatLeft();
  if (n === null) return tr`Pregunta sobre tus plantas`;
  return me.chat.full ? tr`${n === 1 ? tr`Te queda 1 mensaje` : tr`Te quedan ${n} mensajes`} este mes` : tr`${n === 1 ? tr`Te queda 1 mensaje` : tr`Te quedan ${n} mensajes`} de prueba`;
}
// Photos are heavy: only the last two stay on the phone.
function chatSave() {
  chat.messages = chat.messages.slice(-CHAT_KEEP);
  let photos = 0;
  for (const m of [...chat.messages].reverse()) if (m.image && ++photos > 2) { delete m.image; m.hadImage = true; }
  store.set("mj_chat", chat.messages);
}
// At once, before the screen is painted: otherwise the top of the conversation shows for an instant.
function chatBottom() {
  const down = () => { if (state.tab === "chat") scrollTo(0, document.body.scrollHeight); };
  down();
  document.querySelectorAll(".chat img").forEach((img) => { if (!img.complete) img.addEventListener("load", down, { once: true }); });
}
const CHAT_ERRORS = {
  chat_trial: tr`Has usado tus mensajes de prueba. El plan con chat todavía no se puede contratar.`,
  chat_month: tr`Has usado todos los mensajes de este mes. Se renuevan el día 1.`,
  closed: tr`El chat no está disponible ahora mismo.`,
  limit: tr`Se ha alcanzado el límite de hoy. Prueba mañana.`,
  quota: tr`La IA está saturada. Prueba dentro de un rato.`,
  timeout: tr`Está tardando demasiado. Prueba otra vez.`,
  network: tr`Sin conexión. Prueba otra vez.`,
  off: tr`La IA está apagada en este móvil. Enciéndela en Ajustes → Asistente IA.`,
};
// Where a new plant goes when the person hasn't said: like the usual alta, the place of the last one.
const chatPlace = () => ({ ...PLACE_DEFAULTS, ...store.get("mj_last_place", {}), indoor: false, season: seasonOf(localToday(), here().lat) });
function chatView() {
  const n = state.data.plants.length;
  if (!chat.messages.length) {
    const some = state.data.plants.find((p) => p.id === chat.focus) ?? state.data.plants[0];
    const ideas = n ? [tr`¿Qué tengo que regar esta semana?`, tr`¿Cómo está ${plantLabel(some)}?`, tr`Me voy 10 días, ¿qué dejo hecho?`, tr`¿Tengo que proteger algo del frío?`] : [tr`¿Qué planta me recomiendas para empezar?`, tr`Quiero añadir un romero`, tr`¿Cómo sé si riego de más?`];
    return `<div class="chat"><h2 class="chat-hi">${tr`¿Qué quieres saber de tus plantas?`}</h2>
      <p class="muted">${tr`${n ? tr`Conozco ${n === 1 ? tr`tu planta` : tr`tus ${n} plantas`}, sus riegos y el tiempo que viene en ${esc(here().name)}.` : tr`Aún no tienes plantas. Puedo ayudarte a elegir la primera y añadirla.`} También puedes mandarme una foto o pedirme que añada una planta o apunte un riego.`}</p>
      <section class="card chat-ideas">${ideas.map((q) => `<button type="button" data-action="chat-example" data-q="${esc(q)}">${esc(q)}<span class="chev">${ICONS.chevron}</span></button>`).join("")}</section></div>`;
  }
  const card = (a, m, i) => {
    const c = actionCard(a, { plantById, place: chatPlace(), today: localToday() });
    const gone = a.type !== "add" && !a.plantIds.some(plantById);
    const foot = a.state === "done" ? `<div class="ca-done">${ICONS.circleCheck}${a.type === "add" ? tr`Añadida` : tr`Guardado`}${a.newId && plantById(a.newId) ? `<button type="button" class="link-btn" data-action="open-plant" data-id="${a.newId}">${tr`Ver ficha`}</button>` : ""}</div>`
      : a.state === "no" ? `<div class="ca-done muted">${tr`No se ha guardado`}</div>`
      : gone ? `<div class="ca-done muted">${tr`Esa planta ya no está`}</div>`
      : a.state === "saving" ? `<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Preparando su ficha: unos segundos…`}</div>`
      : `${a.error ? `<p class="ai-status warn">${esc(a.error)}</p>` : ""}<div class="row"><button type="button" class="btn small" data-action="chat-do" data-m="${m}" data-i="${i}">${c.button}</button><button type="button" class="btn small secondary" data-action="chat-no" data-m="${m}" data-i="${i}">${tr`No`}</button></div>`;
    return `<section class="card chat-act"><div class="ca-head">${ICONS[c.icon] ?? ""}<b>${esc(c.title)}</b></div>${c.lines.map((l, k) => `<span class="${k ? "muted small" : ""}">${esc(l)}</span>`).join("")}${foot}</section>`;
  };
  return `<div class="chat"><button type="button" class="link-btn chat-new" data-action="chat-new">${tr`Nuevo chat`}</button>
    ${chat.messages.map((m, k) => (m.role === "user"
      ? `<div class="chat-me">${m.image ? `<img src="${esc(m.image)}" alt="${tr`Tu foto`}" />` : m.hadImage ? `<small>${tr`Foto`}</small>` : ""}${m.text ? esc(m.text).replace(/\n/g, "<br>") : ""}</div>`
      : `<div class="chat-ai">${replyHtml(m.text)}</div>${(m.actions ?? []).map((a, i) => card(a, k, i)).join("")}`)).join("")}
    ${chat.busy ? `<div class="chat-dots" role="status" aria-label="${tr`Escribiendo`}"><i></i><i></i><i></i></div>` : ""}
    ${chat.error ? `<p class="ai-status warn">${esc(CHAT_ERRORS[chat.error] ?? tr`No he podido contestar. Prueba otra vez.`)}</p>${["chat_trial", "chat_month", "closed", "off"].includes(chat.error) ? "" : `<button type="button" class="btn small secondary chat-retry" data-action="chat-retry">${tr`Reintentar`}</button>`}` : ""}
    <p class="muted small chat-foot">${tr`La IA puede equivocarse. No guarda nada en tu jardín sin que lo confirmes.`}</p></div>`;
}
// The writing bar is outside <main>, so redrawing the screen (the weather arrives, a sync) doesn't lose what is being typed.
function chatBar() {
  const bar = $("chatBar");
  bar.hidden = state.tab !== "chat";
  document.body.classList.toggle("in-chat", !bar.hidden);
  if (bar.hidden) return;
  const about = plantById(chat.focus);
  $("chatExtra").innerHTML = `${about ? `<button type="button" class="chip on" data-action="chat-unfocus" aria-label="${tr`Dejar de hablar de ${esc(plantLabel(about))}`}">${tr`Hablando de: ${esc(plantLabel(about))} ${ICONS.x}`}</button>` : ""}${chat.photo ? `<span class="chat-thumb"><img src="${chat.photo}" alt="${tr`Foto para enviar`}" /><button type="button" data-action="chat-nophoto" aria-label="${tr`Quitar la foto`}">${ICONS.x}</button></span>` : ""}`;
  $("chatSendBtn").disabled = chat.busy;
}
function chatConsentSheet() {
  openSheet(`<div class="sheet-head"><h2>${tr`Antes de empezar`}</h2></div>
    <p>${tr`El chat lo contesta una inteligencia artificial: <b>Claude, de Anthropic</b>. Si no está disponible, contesta <b>Google Gemini</b> (o Cloudflare, cuando se prepara la ficha de una planta que añades).`}</p>
    <section class="card"><div class="sec">${tr`Qué se envía con cada mensaje`}</div>
      <p class="muted small">${tr`Lo que escribas, las fotos que mandes y los últimos mensajes de la conversación. También un resumen de tu jardín: tus plantas, sus zonas y sus notas, los últimos riegos y abonados, tu ciudad y el tiempo que viene.`}</p>
      <p class="muted small">${tr`La conversación se queda en este móvil y Florvia no la guarda en su servidor. Google puede usar lo que recibe para mejorar sus productos, así que no escribas datos personales.`}</p></section>
    <p class="muted small"><a href="https://florvia.app/privacidad/">${tr`Política de privacidad`}</a></p>
    <div class="sheet-actions"><button type="button" class="btn block" data-action="chat-accept">${tr`Permitir`}</button><button type="button" class="btn block secondary" data-action="close">${tr`Ahora no`}</button></div>`, "chat-consent");
}
// text = null → sends the last message again (after an error).
async function chatSend(text) {
  if (chat.busy) return;
  const said = String(text ?? "").trim().slice(0, 1500);
  if (text !== null && !said && !chat.photo) return;
  if (store.get("mj_chat_ok", false) !== true) { chat.after = () => chatSend(text); return chatConsentSheet(); }
  if (aiOff()) { chat.error = "off"; return render(), chatBottom(); }
  if (text !== null) {
    if (chat.messages.at(-1)?.role === "user") chat.messages.pop(); // the one before got no answer: this one takes its place
    chat.messages.push({ role: "user", text: said, ...(chat.photo && { image: chat.photo }) });
    chat.photo = null;
    $("chatText").value = "";
    autogrow($("chatText"));
  }
  if (chat.messages.at(-1)?.role !== "user") return;
  const run = (chat.run += 1);
  chat.busy = true;
  chat.error = "";
  chatSave();
  render(); chatBottom();
  try {
    const garden = gardenSummary({ plants: state.data.plants, log: state.data.log, zoneSun: zoneSun(), weather: state.weather, loc: here(), today: localToday(), focus: chat.focus, isAi: isAiValue });
    const res = await fetch(`${API}/chat`, { method: "POST", signal: AbortSignal.timeout(90000), headers: aiHeaders(), body: JSON.stringify({ ...garden, messages: turnsFor(chat.messages, plantById) }) })
      .catch((err) => { throw new Error(err?.name === "TimeoutError" ? "timeout" : "network"); });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error ?? "ai");
    if (me?.chat) me.chat.used = out.used;
    if (run !== chat.run) return; // «Nuevo chat» was tapped meanwhile
    chat.messages.push({ role: "assistant", text: out.reply, actions: (out.actions ?? []).map((a) => ({ ...a, state: "ask" })) });
  } catch (err) {
    if (run !== chat.run) return;
    chat.error = err.message;
    if (["chat_trial", "chat_month"].includes(err.message) && me?.chat) me.chat.used = me.chat.limit;
  }
  chat.busy = false;
  chatSave();
  render();
  if (state.tab === "chat") chatBottom();
}
// Saves one proposal, once the person has tapped it.
async function chatDo(m, i) {
  const a = chat.messages[m]?.actions?.[i];
  if (!a || ["done", "no", "saving"].includes(a.state)) return;
  a.error = "";
  const today = localToday();
  if (a.type === "add") return chatAddPlant(a, chat.messages.slice(0, m).reverse().find((x) => x.image)?.image);
  const plants = a.plantIds.map(plantById).filter(Boolean);
  if (!plants.length) return render();
  if (a.type === "log") {
    const date = addDays(today, -a.daysAgo);
    const time = a.daysAgo ? {} : { time: new Date().toTimeString().slice(0, 5) };
    for (const p of plants) {
      if (["water", "feed"].includes(a.care) && state.data.log.some((e) => e.plantId === p.id && e.type === a.care && e.date === date)) continue; // already noted that day
      state.data.log.push({ id: uid(), plantId: p.id, type: a.care, date, ...time, note: a.note ?? "" });
    }
    if (a.care === "water") track("water_done");
    if (a.care === "feed") track("feed_done");
  } else {
    const season = seasonOf(today, here().lat);
    for (const p of plants) {
      if (a.nick) p.nick = a.nick;
      if (a.zone) p.zone = a.zone;
      if ("inPot" in a) p.inPot = a.inPot;
      if ("indoor" in a) { p.indoor = a.indoor; if (a.indoor) p.rainReaches = false; }
      if (a.waterDays) { if (p.seasons?.[season]) { p.seasons[season].water = a.waterDays; withCurrentIntervals(p); } else p.waterEvery = a.waterDays; }
      if (a.note) p.notes = [p.notes, a.note].filter(Boolean).join("\n");
    }
  }
  a.state = "done";
  track("chat_action");
  save(); chatSave(); render();
}
// A plant added from the chat goes through the same steps as the usual alta: limit of the free plan, email, care sheet and calendar.
async function chatAddPlant(a, photo) {
  if (plantLimitHit()) return premiumSheet("plants");
  if (askEmail(a.name, () => { closeSheet(); chatAddPlant(a, photo); })) return;
  a.state = "saving";
  render();
  const w = { ...blankWizard(), ...chatPlace(), name: a.name, species: a.species, nick: a.nick ?? "" };
  for (const k of ["zone", "inPot", "indoor"]) if (k in a) { w[k] = a[k]; w.touched[k] = true; }
  try {
    applyCareToWizard(w, await requestCare(a.species ? altQuery({ commonName: a.name, species: a.species }) : a.name));
    w.refPhoto = await Promise.race([refPhoto(w.species), new Promise((r) => setTimeout(() => r(null), 2500))]);
    if (plantLimitHit()) { a.state = "ask"; render(); return premiumSheet("plants"); }
    const plant = plantFrom(w, a.usePhoto && photo ? photo : null);
    state.data.plants.push(plant);
    Object.assign(a, { state: "done", newId: plant.id });
    track(`plant_add_ai|${String(a.name).slice(0, 60).replace(/\|/g, " ")}`);
    track("chat_action");
    save(); chatSave(); render();
    fetchCalendarFor(plant.id);
  } catch (err) {
    a.state = "ask";
    a.error = err.message === "not_plant" ? AI_ERRORS.not_plant : tr`No he podido preparar su ficha. Prueba otra vez, o añádela desde Plantas con el botón +.`;
    chatSave(); render();
  }
}
// With the keyboard open the bar sits right on top of it and the tabs are hidden (Safari doesn't move fixed elements by itself).
{
  const vv = window.visualViewport;
  const fit = () => document.body.style.setProperty("--kb", `${vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0}px`);
  vv?.addEventListener("resize", fit);
  vv?.addEventListener("scroll", fit);
  document.addEventListener("focusin", (e) => { if (e.target.id === "chatText" && matchMedia("(pointer: coarse)").matches) { document.body.classList.add("typing"); fit(); } });
  // Tapping «Enviar» or the camera keeps the keyboard: otherwise the bar would move down before the tap lands and miss the button.
  $("chatBar").addEventListener("mousedown", (e) => { if (e.target.id !== "chatText") e.preventDefault(); });
  document.addEventListener("focusout", (e) => { if (e.target.id === "chatText") document.body.classList.remove("typing"); });
}

// ---------- Comments («Enviar un comentario») and technical errors ----------
const APP_VERSION = new URL(import.meta.url).searchParams.get("v") ?? "";
// Version shown in Ajustes: the ?v=AAAAMMDDx stamp of the app files (README, «Publicar una versión»). «Buscar actualización» compares
// the newest stamp loaded on this page with the one in the index.html the server has right now.
const versionsIn = (text) => [...String(text).matchAll(/[?&]v=(\d{8}[a-z]?)/g)].map((m) => m[1]);
const newestVersion = (list) => [...list].sort().pop() ?? "";
const RUNNING_VERSION = newestVersion([APP_VERSION, ...[...document.querySelectorAll("link[href], script[src]")].flatMap((el) => versionsIn(el.getAttribute("href") ?? el.getAttribute("src") ?? ""))]);
const versionLabel = (v) => (/^\d{8}/.test(v) ? `${fmtDate(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`, { day: "numeric", month: "short", year: "numeric" })}${v[8] ? ` · ${v[8]}` : ""}` : "");
let updateCheck = { state: "idle", latest: "" }; // state: idle | checking | ok | new | error
async function checkUpdate() {
  updateCheck = { state: "checking", latest: "" };
  render();
  try {
    const res = await fetch(`index.html?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("http");
    const latest = newestVersion(versionsIn(await res.text()));
    if (!latest) throw new Error("no version");
    updateCheck = { state: latest > RUNNING_VERSION ? "new" : "ok", latest };
  } catch { updateCheck = { state: "error", latest: "" }; }
  render();
}
// At the foot of Ajustes: the date of the version that is loaded; a tap looks for a newer one, and loads it if there is.
function versionFoot() {
  if (isNative) return `<p class="group-foot center">${tr`Florvia para iPhone · ${versionLabel(RUNNING_VERSION)} · <a href="https://florvia.app/privacidad/">Privacidad</a>`}</p>`; // se actualiza desde la App Store
  const u = updateCheck.state;
  const now = versionLabel(RUNNING_VERSION) || tr`Sin versión`;
  const text = u === "checking" ? tr`Buscando…` : u === "ok" ? tr`Tienes la última versión (${esc(now)})`
    : u === "new" ? tr`Hay una versión más nueva: toca para cargarla` : u === "error" ? tr`No se pudo comprobar. Toca para probar otra vez.` : tr`Versión del ${esc(now)} · Buscar otra más nueva`;
  return `<button type="button" class="version-foot ${u === "new" ? "new" : ""}" data-action="check-update" ${u === "checking" ? "disabled" : ""}>${text}</button>`;
}
let fb = null; // { type, text, contact, tech, state: "idle" | "sending" | "sent" | "error", error }
const FB_TYPES = [["idea", tr`Una idea`], ["bug", tr`Algo no funciona`], ["other", tr`Otra cosa`]];
function fbRead() {
  if (!fb) return;
  if ($("fbText")) fb.text = $("fbText").value;
  if ($("fbContact")) fb.contact = $("fbContact").value;
  if ($("fbTech")) fb.tech = $("fbTech").checked;
}
function feedbackSheet() {
  const head = `<div class="sheet-head"><h2>${tr`Enviar un comentario`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>`;
  if (!fb) fb = { type: "idea", text: "", contact: "", tech: true, state: "idle" };
  if (fb.state === "sent") return openSheet(`${head}<section class="card"><b>${tr`¡Gracias!`}</b><p class="muted">${tr`Lo leo yo. Si dejaste un contacto, te escribiré si hace falta.`}</p></section><button class="btn block" data-action="close">${tr`Cerrar`}</button>`, "feedback");
  openSheet(`${head}
    <p class="muted small">${tr`Una idea, algo que no funcione o lo que quieras contarme. Lo lee una persona.`}</p>
    <div class="seg" role="radiogroup" aria-label="${tr`Tipo de comentario`}">${FB_TYPES.map(([v, t]) => `<button type="button" role="radio" aria-checked="${fb.type === v}" data-action="fb-type" data-t="${v}">${t}</button>`).join("")}</div>
    <textarea id="fbText" maxlength="1000" rows="6" class="big-input" placeholder="${tr`Cuéntame…`}">${esc(fb.text)}</textarea>
    <input id="fbContact" maxlength="80" class="big-input" placeholder="${tr`Tu correo (opcional)`}" autocomplete="off" inputmode="email" value="${esc(fb.contact)}" />
    <label class="check-row"><input type="checkbox" id="fbTech" ${fb.tech ? "checked" : ""} /> <span>${tr`Incluir información técnica (versión de la app, tipo de pantalla e idioma) para poder reproducir el problema.`}</span></label>
    <p class="muted small">${tr`No se adjuntan tus plantas, notas ni ubicación. No escribas datos personales que no quieras que lea.`}</p>
    ${fb.state === "error" ? `<p class="ai-status warn">${esc(fb.error)}</p>` : ""}
    <button type="button" class="btn block" data-action="fb-send" ${fb.state === "sending" ? "disabled" : ""}>${fb.state === "sending" ? tr`Enviando…` : tr`Enviar`}</button>`, "feedback");
}
async function feedbackSend() {
  fbRead();
  if (fb.text.trim().length < 4) { fb.state = "error"; fb.error = tr`Escribe algo más para poder enviarlo.`; return feedbackSheet(); }
  fb.state = "sending";
  feedbackSheet();
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const tech = fb.tech ? { version: APP_VERSION, mode: standalone ? "instalada" : "navegador", lang: navigator.language, ua: navigator.userAgent.slice(0, 110), screen: `${innerWidth}x${innerHeight}` } : null;
  try {
    const res = await fetch(`${API}/feedback`, { method: "POST", headers: aiHeaders(), body: JSON.stringify({ type: fb.type, text: fb.text.trim(), contact: fb.contact.trim(), tech }) });
    if (res.status === 429) throw new Error("limit");
    if (!res.ok) throw new Error("ai");
    fb = { type: "idea", text: "", contact: "", tech: true, state: "sent" };
  } catch (err) {
    fb.state = "error";
    fb.error = err.message === "limit" ? tr`Has enviado varios hoy. Prueba mañana.` : tr`No se ha podido enviar. Prueba otra vez.`;
  }
  feedbackSheet();
}
// Errors the browser reports (message and file:line, a few per session): the Worker groups them for the admin.
let errorsSent = 0;
function reportError(msg, at) {
  if (errorsSent >= 3 || !msg) return;
  errorsSent += 1;
  try { fetch(`${API}/error`, { method: "POST", keepalive: true, headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ device: deviceId, garden: usageId?.startsWith("g:") ? usageId : "", version: APP_VERSION, msg: String(msg).slice(0, 160), at: String(at ?? "").slice(0, 120) }) }).catch(() => {}); } catch {}
}
window.addEventListener("error", (e) => {
  // «Script error.» with no file or line comes from a script of another origin (a browser extension…): the browser hides
  // the details, so there is nothing to act on and it only adds noise to «Errores de la app».
  if (!e.filename && !e.lineno && /^script error\.?$/i.test(String(e.message ?? "").trim())) return;
  reportError(e.message, `${String(e.filename ?? "").split("/").pop().split("?")[0]}:${e.lineno}`);
});
window.addEventListener("unhandledrejection", (e) => reportError(e.reason?.message ?? e.reason, "promesa"));


document.addEventListener("focusin", (e) => { if (e.target.classList?.contains("select-on-focus")) e.target.select(); });

const SHEET_VIEWS = { ai: aiSheet, data: dataSheet, upgrades: upgradesSheet, suggest: () => { suggestRead(); suggestSheet(); }, feedback: () => { fbRead(); feedbackSheet(); }, premium: () => premiumSheet(premiumUi.reason, true), diag: () => { diagRead(); diagSheet(); } };

// ---------- Care sheet upgrades ----------
// When an improvement needs new data from the AI, it gets a version and an entry here. Plants
// whose sheet is older are offered "Actualizar fichas" in Ajustes, which fills only the new parts.
const UPGRADES = [
  {
    version: 1,
    label: tr`pauta de riego y abono por estación`,
    // Keeps a season table the user already shaped; replaces a missing or flat (all-year) one.
    apply: (plant, care) => { if (!hasSeasonalCare(plant)) plant.seasons = care.seasons; },
  },
  {
    version: 2,
    label: tr`marcas ✦ de lo que propuso la IA`,
    // Only records the AI's proposal as a reference: no value changes. Fields that still match it get ✦.
    // `retro`: asked after the fact, so differences aren't necessarily the user's edits.
    apply: (plant, care) => { if (!plant.ai) plant.ai = { ...aiSnapshot(care), retro: true }; },
  },
  {
    version: 3,
    label: tr`consejos por estación y notas para todo el año`,
    // Adds the four seasonal tips. The notes are renewed when they're the AI's or of unknown origin
    // (plants from before provenance); notes the user rewrote are kept. Replaced notes go to the
    // plant's history as a note, so nothing is lost.
    apply: (plant, care) => {
      plant.tips = care.tips;
      const old = (plant.notes ?? "").trim();
      const userWrote = plant.ai && !plant.ai.retro && !isAiValue(plant, "notes");
      if (old && old !== care.notes && !userWrote) {
        state.data.log.push({ id: uid(), plantId: plant.id, type: "note", date: localToday(), time: new Date().toTimeString().slice(0, 5), note: tr`Notas anteriores: ${old}` });
      }
      if (!old || !userWrote) {
        plant.notes = care.notes;
        if (plant.ai) plant.ai.values.notes = care.notes;
      }
    },
  },
  {
    version: 5,
    label: tr`tipo de abono según la estación`,
    apply: (plant, care) => { plant.feedTypes = care.feedTypes; },
  },
  {
    version: 6,
    label: tr`luz que necesita y temperatura mínima`,
    apply: (plant, care) => {
      const f = sunFields(care);
      if (!plant.sunNeed) { plant.sunNeed = f.sunNeed; plant.sunSensitive = f.sunSensitive; }
      if (plant.minTemp == null) plant.minTemp = f.minTemp;
    },
  },
  {
    version: 7,
    label: tr`tareas que solo valen para plantas adultas`,
    source: "calendar",
    apply: (plant, cal) => applyCalendar(plant, cal),
  },
  {
    version: 8,
    label: tr`cómo regarla, con método y cantidad`,
    // Adds «Cómo regarla» to «Sobre la planta»; whatever else is already in the plant's info stays.
    apply: (plant, care) => { plant.info = { ...infoFields(care), ...(plant.info ?? {}), waterHow: care.waterHow ?? plant.info?.waterHow ?? "" }; },
  },
  {
    version: 4,
    label: tr`calendario de cuidados del año`,
    source: "calendar",
    apply: (plant, cal) => applyCalendar(plant, cal),
  },
];
const CARE_VERSION = Math.max(...UPGRADES.map((u) => u.version));
// What the AI says about light and cold, kept on the plant.
// What the AI says about the plant itself (shown in Explorar and in the sheet's «Sobre la planta»).
const INFO_KEYS = ["plantIn", "potAdvice", "waterHow", "windSensitive", "plantMonths", "plantWhen", "matureSize", "matureNote", "bloomMonths", "bloomWhat", "difficulty", "toxic", "toxicNote", "invasive"];
const infoFields = (care) => Object.fromEntries(INFO_KEYS.filter((k) => care[k] !== undefined).map((k) => [k, care[k]]));
const DIFFICULTY = { facil: tr`Cuidado fácil`, media: tr`Cuidado medio`, exigente: tr`Exigente de cuidar` };
const SIZE_FINAL = { pequena: tr`pequeña`, mediana: tr`mediana`, grande: tr`grande` };
const PLANT_IN = { maceta: tr`Mejor en maceta`, suelo: tr`Mejor en suelo`, ambos: tr`Maceta o suelo` };
const TOXIC_TEXT = { mascotas: tr`Tóxica para mascotas`, personas: tr`Tóxica para personas`, ambos: tr`Tóxica para mascotas y personas` };
// 12 months, E…D, with the ones in `months` filled and the current month marked.
function monthStrip(months, label, note = "") {
  if (!months?.length) return "";
  const now = Number(localToday().slice(5, 7));
  return `<div class="mstrip-row"><span class="mstrip-label">${esc(label)}</span><div class="mstrip">${tr`EFMAMJJASOND`.split("").map((m, i) => `<span class="${months.includes(i + 1) ? "on" : ""} ${i + 1 === now ? "now" : ""}">${m}</span>`).join("")}</div>${note ? `<small>${esc(note)}</small>` : ""}</div>`;
}
const sunFields = (care) => ({ sunNeed: care.sunNeed ?? "sun", sunSensitive: Boolean(care.sunSensitive), minTemp: care.minTemp ?? null });
const hasSeasonalCare = (p) => Boolean(p.seasons) && new Set(SEASONS.map((k) => `${p.seasons[k].water}/${p.seasons[k].feed}`)).size > 1;
// Plants from before versioning: a varied season table means version 1; a stored AI proposal, version 2.
const careVersionOf = (p) => Math.max(p.careVersion ?? (hasSeasonalCare(p) ? 1 : 0), p.ai ? 2 : 0);
const missingUpgrades = (p) => UPGRADES.filter((u) => u.version > careVersionOf(p));

let upgrade = null; // progress of the current "Actualizar fichas" run
const pendingUpgrades = () => state.data.plants.filter((p) => missingUpgrades(p).length);
const upgradeLabels = (pending) => [...new Set(pending.flatMap((p) => missingUpgrades(p).map((u) => u.label)))];

function upgradeStatus() {
  if (!upgrade) return "";
  if (upgrade.running) return `<p class="ai-status"><span class="spinner" aria-hidden="true"></span> ${tr`Actualizando ${upgrade.done + 1} de ${upgrade.total}…`}</p>`;
  const ok = upgrade.done - upgrade.failed;
  return `<p class="ai-status ${upgrade.failed || upgrade.stopped ? "warn" : "ok"}">${esc(upgrade.stopped ?? tr`✅ ${ok} ${ok === 1 ? tr`ficha actualizada` : tr`fichas actualizadas`}. Revisa los datos de cada planta.${upgrade.failed ? ` ${tr`${upgrade.failed} no se pudieron actualizar; prueba más tarde.`}` : ""}`)}</p>`;
}

// Top of Hoy: the same offer, compact. «Más tarde» hides it until a newer improvement arrives;
// the Ajustes card and the dot on its tab stay meanwhile.
function upgradeBanner() {
  const pending = pendingUpgrades();
  const dismissed = store.get("mj_upgrade_later", 0) >= CARE_VERSION;
  if (upgrade && !upgrade.running && !upgrade.shownOnToday) return "";
  if (!upgrade && (!pending.length || dismissed)) return "";
  return `<section class="card upgrade-banner">
    ${pending.length && !upgrade?.running ? `<p><strong><span class="ai-mark">✦</span> ${tr`${pending.length === 1 ? tr`1 ficha tiene` : tr`${pending.length} fichas tienen`} mejoras nuevas</strong>`} <span class="muted">(${esc(upgradeLabels(pending).join(", "))})</span></p>
    <div class="row"><button class="btn small" data-action="upgrade-plants">${tr`Actualizar`}</button><button class="btn small secondary" data-action="upgrade-later">${tr`Más tarde`}</button></div>` : ""}
    ${upgradeStatus()}
    ${upgrade && !upgrade.running ? `<div class="row"><button class="btn small secondary" data-action="upgrade-close">${tr`Cerrar`}</button></div>` : ""}
  </section>`;
}

function upgradesCard() {
  const pending = pendingUpgrades();
  if (!pending.length && !upgrade) return "";
  const labels = upgradeLabels(pending);
  const result = upgradeStatus();
  return `<section class="card"><div class="sec">${pending.length ? `${pending.length === 1 ? tr`1 planta` : tr`${pending.length} plantas`}` : tr`Hecho`}</div>
    ${pending.length ? `<p class="muted">${tr`Hay mejoras que ${pending.length === 1 ? tr`esta planta aún no tiene` : tr`estas plantas aún no tienen`}: <strong>${esc(labels.join(", "))}</strong>. Pulsa una vez y la IA las completará. Lo que ya has puesto (nombre, zona, heladas y notas) no cambia.`}</p>
    <div class="row" style="margin-top:10px"><button class="btn small" data-action="upgrade-plants" ${upgrade?.running ? "disabled" : ""}>${tr`✦ Actualizar fichas`}</button></div>` : ""}
    ${result}</section>`;
}

async function upgradePlants() {
  const pending = pendingUpgrades();
  upgrade = { done: 0, total: pending.length, failed: 0, running: true, stopped: null, shownOnToday: state.tab === "today" };
  render();
  for (const plant of pending) {
    try {
      const missing = missingUpgrades(plant);
      const careUps = missing.filter((u) => u.source !== "calendar");
      if (careUps.length) {
        const care = await requestCare(plant.name, "upgrade");
        for (const u of careUps) u.apply(plant, care);
        if (!plant.species) plant.species = care.species;
        if (care.knowledge) plant.group = String(care.knowledge).split("@")[0];
        if (!plant.notes) plant.notes = care.notes;
        // Not past a calendar upgrade still to come in this run: if that one fails, it is asked again next time.
        const calPending = missing.filter((u) => u.source === "calendar").map((u) => u.version);
        plant.careVersion = Math.min(Math.max(...careUps.map((u) => u.version)), ...(calPending.length ? [Math.min(...calPending) - 1] : []));
        withCurrentIntervals(plant);
        save();
      }
      const calUps = missing.filter((u) => u.source === "calendar");
      if (calUps.length) {
        const cal = await requestCalendar(plant.name, plant.species);
        for (const u of calUps) u.apply(plant, cal);
        plant.careVersion = CARE_VERSION;
        save();
      }
      track("upgrade_done");
    } catch (err) {
      if (err.message === "code" || err.message === "limit") { upgrade.stopped = aiErrorText(err.message); break; }
      upgrade.failed += 1;
    }
    upgrade.done += 1;
    render();
  }
  upgrade.running = false;
  render();
}

function render() {
  if (state.tab === "chat" && !chatOn()) state.tab = "today";
  const loc = state.loc ?? DEFAULT_LOC;
  $("placeBtn").innerHTML = `${ICONS.pin}${esc(loc.name)}`;
  // Header: the tab's name, with today's date under «Hoy» and the count under «Jardín» (or the name of the zone that is open).
  const n = state.data.plants.length;
  if (state.zone !== null && !inZone(state.zone).length) state.zone = null; // its last plant has moved
  const zone = state.tab === "plants" ? state.zone : null;
  $("backBtn").hidden = zone === null;
  $("title").textContent = zone !== null ? zoneName(zone) : { today: tr`Hoy`, plants: tr`Jardín`, chat: "Chat", more: tr`Ajustes` }[state.tab] ?? "Florvia";
  // «Hoy» sits on the picture of the season (img/estilo) with the weather of this moment on top (sky.js); the subtitle says which season it is.
  const season = seasonOf(localToday(), here().lat);
  document.body.dataset.season = state.tab === "today" ? SEASON_ART[season] : "";
  const wxNow = state.weather?.now;
  setSky(state.tab === "today", wxNow ? { kind: weatherKind(wxNow.code).kind, night: wxNow.night } : null);
  $("subtitle").textContent = state.tab === "today"
    ? `${fmtDate(localToday(), { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase())} · ${SEASON_LABEL[season]}`
    : zone !== null ? `${tr`Ahora, ${fmtDate(localToday(), { day: "numeric", month: "long" })}`} · ${SEASON_LABEL[season]}` : state.tab === "plants" ? (n === 1 ? tr`1 planta` : tr`${n} plantas`) : state.tab === "chat" ? chatLeftText() : "Florvia";
  // Plan mark next to the title: Premium (paid, given or Noza's), or the days left of the free month; nothing for the free plan.
  const pill = $("planPill");
  const pillText = !me || me.plan === "trial" ? "" : me.premium ? (me.accessUntil ? tr`Premium · ${accessDaysLeft()} d` : "Premium") : "";
  pill.hidden = !pillText;
  pill.innerHTML = pillText ? `✦ ${pillText}` : "";
  markBar();
  $("fab").hidden = ["more", "chat"].includes(state.tab);
  document.querySelector('.tabbar [data-tab="chat"]').hidden = !chatOn();
  // Dot on Ajustes while some plant sheet has improvements to fetch.
  const dot = pendingUpgrades().length > 0;
  document.querySelector('.tabbar [data-tab="more"]').classList.toggle("has-dot", dot);
  store.set("mj_more_dot", dot); // the Terraza page draws the same bar
  $("main").innerHTML = state.tab === "plants" ? plantsView() : state.tab === "more" ? moreView() : state.tab === "chat" ? chatView() : todayView();
  chatBar();
  if (sheet.open && SHEET_VIEWS[sheet.dataset.view]) SHEET_VIEWS[sheet.dataset.view]();
}

function markBar() {
  document.querySelectorAll(".tabbar button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === state.tab)));
}

// ---------- Sheets ----------
const sheet = $("sheet");
function openSheet(html, view = "") {
  sheet.dataset.view = view;
  delete sheet.dataset.plant; // plantSheet sets it again after opening
  sheet.innerHTML = `<div class="grabber" aria-hidden="true"></div><div class="sheet-in">${html}</div>`;
  if (!sheet.open) sheet.showModal();
}
function closeSheet() { sheet.close(); }

// Unsaved work in the open sheet: an edited plant form (typed or AI-filled), or a new plant
// whose name was already entered. Leaving asks first, so an AI fill isn't lost by accident.
let formDirty = false;
const hasUnsaved = () => formDirty || Boolean(wiz && ($("wizStep2") || $("wizName")?.elements.name.value.trim()));
function confirmDiscard() {
  // Leaving the email sheet with a plant waiting to be saved: it stays in «Hoy» as «a medio añadir», or the person is asked.
  if (mail) {
    const m = mail;
    if (m.why === "save" && !m.draft && !confirm(tr`La planta no se guardará. ¿Salir?`)) return false;
    mail = null;
    if (m.draft) { m.draft(); setTimeout(() => { render(); if (state.tab === "today") toast(tr`La dejo a medio añadir en Hoy`); }, 0); }
    return true;
  }
  if (joinEmail?.resume && wiz) { saveDraft(wiz); wiz = null; joinEmail = null; setTimeout(render, 0); return true; }
  joinEmail = null;
  // A new plant whose sheet is already made isn't lost: it waits in «Hoy» as «a medio añadir».
  if (wiz && !formDirty && wiz.step === 2 && wiz.ai === "done" && wiz.care) {
    saveDraft(wiz);
    wiz = null;
    setTimeout(() => { render(); if (state.tab === "today") toast(tr`La dejo a medio añadir en Hoy`); }, 0);
    return true;
  }
  if (hasUnsaved() && !confirm(tr`Tienes cambios sin guardar. ¿Descartarlos?`)) return false;
  formDirty = false;
  wiz = null;
  return true;
}
const leaveSheet = () => { if (confirmDiscard()) closeSheet(); };
sheet.addEventListener("click", (e) => { if (e.target === sheet) leaveSheet(); });
sheet.addEventListener("close", () => {
  if (!installAskFor || !plantById(installAskFor.id)) return;
  const ask = installAskFor;
  installAskFor = null;
  justAdded = null;
  setTimeout(() => { if (!sheet.open) installSheet(ask.name, ""); }, 350);
});

// Swipe down to close, as in iOS sheets: drag from the top of the sheet (or anywhere while it's
// scrolled to the top). Past 90 px it leaves (asking first if there are unsaved changes).
let drag = null;
sheet.addEventListener("touchstart", (e) => {
  if (sheet.scrollTop > 0 || e.target.closest("input, textarea, select")) return;
  drag = { y0: e.touches[0].clientY, dy: 0 };
}, { passive: true });
sheet.addEventListener("touchmove", (e) => {
  if (!drag) return;
  drag.dy = Math.max(0, e.touches[0].clientY - drag.y0);
  if (drag.dy > 0) { sheet.style.transition = "none"; sheet.style.transform = `translateY(${drag.dy}px)`; }
}, { passive: true });
sheet.addEventListener("touchend", () => {
  if (!drag) return;
  const far = drag.dy > 90;
  drag = null;
  sheet.style.transition = "transform 0.2s ease";
  if (far && confirmDiscard()) { sheet.style.transform = "translateY(100%)"; setTimeout(() => { closeSheet(); sheet.style.transform = ""; }, 180); }
  else sheet.style.transform = "";
});
sheet.addEventListener("cancel", (e) => { if (!confirmDiscard()) e.preventDefault(); }); // Esc / back gesture

// «Sobre la planta»: size, flowering, difficulty, where it does best and safety (plants added since Explorar).
const freshUi = (id) => ({ id, tab: "now", open: new Set(["month"]), monthAll: false, logAll: false, big: false, flash: null });
let plantUi = freshUi(null); // the tab and what is unfolded in the plant sheet (kept across redraws)
document.addEventListener("toggle", (e) => { const d = e.target; if (d?.id === "wizOpt" && wiz) wiz.optOpen = d.open; if (d?.classList?.contains("pf") && d.dataset.k) d.open ? plantUi.open.add(d.dataset.k) : plantUi.open.delete(d.dataset.k); }, true);
// «hoy», «ayer», «hace 3 días»
const relPast = (iso, today) => { const n = daysBetween(iso, today); return n <= 0 ? tr`hoy` : n === 1 ? tr`ayer` : tr`hace ${n} días`; };
function aboutCard(p, bare = false) {
  const i = p.info;
  if (!i) return "";
  const row = (icon, title, text, level = "info") => `<div class="fit-row"><span class="fit-ic ${level}">${ICONS[icon]}</span><div><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ""}</div></div>`;
  const inner = `${i.matureNote ? row("sprout", tr`Tamaño adulto ${SIZE_FINAL[i.matureSize] ?? ""}`.trim(), i.matureNote) : ""}
    ${monthStrip(i.bloomMonths, tr`Floración`, i.bloomWhat)}
    ${i.difficulty ? row("check", DIFFICULTY[i.difficulty], "") : ""}
    ${i.waterHow ? row("droplet", tr`Cómo regarla`, i.waterHow) : ""}
    ${i.plantIn ? row(i.plantIn === "suelo" ? "ground" : "pot", PLANT_IN[i.plantIn], i.potAdvice) : ""}
    ${i.toxic && i.toxic !== "no" ? row("alert", TOXIC_TEXT[i.toxic], i.toxicNote, "warn") : ""}
    ${i.invasive ? row("alert", tr`Puede ser invasora`, tr`Evita que se escape del jardín.`, "warn") : ""}`;
  return bare ? inner : `<section class="card"><div class="sec">${tr`Sobre la planta`}</div>${inner}</section>`;
}

const hoursText = (h) => (Math.round(h * 10) / 10).toLocaleString(lang() === "en" ? "en-GB" : "es-ES");
function plantSheet(id) {
  const p = plantById(id);
  if (!p) return closeSheet();
  ensureRefPhoto(p);
  const today = localToday();
  const log = state.data.log.filter((e) => e.plantId === id).sort((a, b) => b.date.localeCompare(a.date));
  const lat = here().lat;
  const season = seasonOf(today, lat);
  const every = intervalFor(p, "water", season);
  const due = nextDue(p, state.data.log, "water", today, lat);
  const n = due ? daysBetween(today, due) : null;
  const wait = todayTasks().waiting.find((t) => t.plant.id === id);
  const wateredToday = log.find((e) => e.type === "water" && e.date === today);
  // What the plant needs now, in one sentence, and the button that answers it.
  const cap = (t) => t.replace(/^./, (c) => c.toUpperCase());
  const rhythm = every ? (every === 1 ? tr`Cada día en ${SEASON_LABEL[season].toLowerCase()}` : tr`Cada ${every} días en ${SEASON_LABEL[season].toLowerCase()}`) : "";
  const now = irrigated(p) && every ? { title: tr`Se riega sola`, sub: tr`Para el programador: cada ${every} días en ${SEASON_LABEL[season].toLowerCase()}${autoHint(p, season)}` }
    : wateredToday ? { kind: "done", title: tr`Regada hoy`, sub: due ? tr`Vuelve a tocar ${n === 1 ? tr`mañana` : tr`en ${n} días`}` : "" }
    : wait ? { title: tr`Hoy no hace falta regar`, sub: esc(wait.advice.text), button: "secondary" }
    : n === null ? null
    : n < 0 ? { kind: "late", title: tr`Toca regar, va ${-n === 1 ? tr`1 día` : tr`${-n} días`} tarde`, sub: rhythm, button: "water" }
    : n === 0 ? { kind: "today", title: tr`Toca regar hoy`, sub: rhythm, button: "water" }
    : { title: tr`No toca regar todavía`, sub: `${tr`Próximo riego ${n === 1 ? tr`mañana` : tr`en ${n} días`}`} · ${fmtDate(due, { weekday: "long", day: "numeric", month: "short" })}`, button: "secondary" };
  const feedEvery = intervalFor(p, "feed", season);
  const feedDue = feedEvery ? nextDue(p, state.data.log, "feed", today, lat) : null;
  const feedN = feedDue ? daysBetween(today, feedDue) : null;
  const fedToday = log.some((e) => e.type === "feed" && e.date === today);
  const feedBack = p.seasons && !feedEvery ? SEASONS.slice(SEASONS.indexOf(season) + 1).concat(SEASONS).find((k) => intervalFor(p, "feed", k)) : null;
  const feedLine = feedDue
    ? `<div class="n-row"><span class="t-ico feed">${ICONS.flask}</span><div class="body"><b class="${feedN < 0 ? "late" : ""}">${tr`Abonar ${relDue(feedN).toLowerCase()}`}</b><span>${fmtDate(feedDue, { weekday: "long", day: "numeric", month: "short" })} · ${tr`cada ${feedEvery} días`}</span>${p.feedTypes?.[season] ? `<span>${esc(p.feedTypes[season])}</span>` : ""}</div>${feedN <= 0 && !fedToday ? `<button type="button" class="btn small secondary" data-action="log" data-type="feed" data-id="${p.id}" data-reopen="1">${tr`Hecho`}</button>` : ""}</div>`
    : feedBack ? `<div class="n-row"><span class="t-ico feed">${ICONS.flask}</span><div class="body"><b>${tr`Sin abonar en ${SEASON_LABEL[season].toLowerCase()}`}</b><span>${tr`Vuelve en ${SEASON_LABEL[feedBack].toLowerCase()}`}</span></div></div>` : "";
  // Heads-up when the next season changes the watering.
  const changeOn = nextSeasonStart(today, lat);
  const nextSeason = seasonOf(changeOn, lat);
  const nextWater = intervalFor(p, "water", nextSeason);
  const nextLine = p.seasons && nextWater !== intervalFor(p, "water", season)
    ? `<div class="n-next">${ICONS.calendar}${tr`El ${fmtDate(changeOn, { day: "numeric", month: "long" })} pasa a ${SEASON_LABEL[nextSeason].toLowerCase()}: regar cada ${nextWater} días`}</div>` : "";
  let provenance = "";
  if (p.ai) {
    const changed = Object.keys(p.ai.values).filter((k) => !isAiValue(p, k)).length;
    const diff = p.ai.retro
      ? tr`${changed === 1 ? tr`1 dato distinto` : tr`${changed} datos distintos`} de su propuesta`
      : tr`${changed === 1 ? tr`1 dato cambiado` : tr`${changed} datos cambiados`} por ti`;
    provenance = `<p class="provenance"><span class="ai-mark">✦</span> ${tr`${p.ai.retro ? tr`Revisado con la IA` : tr`Propuesto por la IA`} el ${fmtDate(p.ai.at, { day: "numeric", month: "long" })}${p.ai.time ? ` ${tr`a las ${p.ai.time}`}` : ""}${changed ? ` · ${diff}` : ""}`}</p>`;
  }
  if (missingUpgrades(p).length) provenance += `<p class="provenance">${tr`Hay datos nuevos para su ficha: Ajustes → Fichas por actualizar`}</p>`;
  const traits = [
    isIndoor(p) ? ["home", tr`Dentro de casa`] : null,
    p.inPot ? ["pot", tr`Maceta`] : ["ground", tr`Suelo`],
    isIndoor(p) ? null : p.rainReaches ? ["rain", tr`Le llega la lluvia`] : ["umbrella", tr`A cubierto`],
    p.frostSensitive ? ["snow", tr`Sensible a heladas`] : null,
    p.autoWater ? ["drip", p.irrigationOff ? tr`Riego automático (pausado)` : tr`Riego automático`] : null,
    p.sunNeed ? [LIGHT_ICON[p.sunNeed], tr`Pide ${SUN_NEED_LABEL[p.sunNeed]}`] : null,
    exposureOf(p, zoneSun()) ? [LIGHT_ICON[exposureOf(p, zoneSun())], tr`Recibe ${SUN_LABEL[exposureOf(p, zoneSun())].toLowerCase()}`] : null,
    p.size ? ["sprout", tr`Tamaño ${(SIZE_LABEL[p.size] ?? "").toLowerCase()}`] : null,
  ].filter(Boolean);
  const LOG_ICON = { water: "droplet", feed: "flask", prune: "scissors", treat: "bug", note: "notes", task: "check" };
  if (plantUi.id !== id) plantUi = freshUi(id);
  const open = (k) => plantUi.open.has(k);
  const fold = (k, title, preview, body) => `<details class="pf" data-k="${k}" ${open(k) ? "open" : ""}><summary><span class="pf-t"><span>${title}</span><span class="chev">${ICONS.chevron}</span></span>${preview ? `<span class="pf-prev">${preview}</span>` : ""}</summary><div class="pf-body">${body}</div></details>`;
  const month = plantMonthParts(p, today);
  const cal = yearCalendarParts(p, today);
  const about = aboutCard(p, true);
  const aboutPrev = p.info?.matureNote ? `${SIZE_FINAL[p.info.matureSize] ? `${tr`Tamaño adulto ${SIZE_FINAL[p.info.matureSize]}.`} ` : ""}${p.info.matureNote}` : (p.info?.difficulty ? DIFFICULTY[p.info.difficulty] : "");
  const photoSrc = p.photo || p.refPhoto?.url || "";
  const ref = plantRefresh?.id === p.id && (plantRefresh.running || Date.now() - plantRefresh.at < 15000) ? plantRefresh : null;
  const tab = plantUi.tab;
  const tabs = [["now", tr`Ahora`], ["care", tr`Cuidados`], ["log", tr`Diario`]];

  // Just added and without its place on the map: that is the next thing to do.
  const placeFirst = p.created === today && !p.spot && !isIndoor(p) && hasMap(p.zone || "");
  const nowTab = () => `
    ${justAdded?.id === p.id && Date.now() - justAdded.at < 10 * 60000 ? `<section class="card added-banner">${ICONS.circleCheck}<div class="body"><b>${tr`Añadida a tu jardín`}</b>${justAdded.auto ? `<span class="muted small">${tr`${esc([p.zone || tr`Sin zona`, isIndoor(p) ? tr`dentro de casa` : tr`fuera`, p.inPot ? tr`en maceta` : tr`en el suelo`, isIndoor(p) ? "" : p.rainReaches ? tr`le llega la lluvia` : tr`a cubierto`].filter(Boolean).join(" · "))}. Cámbialo en Editar si no es así.`}</span>` : `<span class="muted small">${placeFirst ? tr`Esta es su ficha. Solo falta decir en qué punto está.` : tr`Esta es su ficha.`}</span>`}</div>${justAdded.auto ? `<button type="button" class="btn small secondary" data-action="added-undo" data-id="${p.id}">${tr`Deshacer`}</button>` : ""}</section>` : ""}
    ${placeFirst ? placeCard(p) : ""}
    ${p.indoor === undefined && indoorGuess(p) ? `<section class="card indoor-ask">${ICONS.home}<div class="body"><b>${tr`La tratamos como planta de interior`}</b><span class="muted small">${tr`Así no le llegan avisos de heladas, calor, viento ni lluvia. ¿Vive dentro de casa?`}</span>
      <div class="row"><button type="button" class="btn small" data-action="indoor-set" data-id="${p.id}" data-v="1">${tr`Sí, dentro`}</button><button type="button" class="btn small secondary" data-action="indoor-set" data-id="${p.id}" data-v="0">${tr`No, está fuera`}</button></div></div></section>` : ""}
    <section class="card now-card ${now?.kind ?? ""}">
      ${now ? `<div class="now-top"><span class="t-ico water">${ICONS[now.kind === "done" ? "check" : wait ? "cloud-rain" : irrigated(p) ? "drip" : "droplet"]}</span><div class="body"><h3>${now.title}</h3>${now.sub ? `<span class="muted small">${now.sub}</span>` : ""}</div></div>` : ""}
      <div class="now-acts">${now?.button ? `<button type="button" class="btn now-btn ${now.button}" data-action="log" data-type="water" data-id="${p.id}" data-reopen="1">${ICONS.droplet}${tr`He regado`}</button>` : ""}${now?.kind === "done" ? `<button type="button" class="btn secondary now-btn" data-action="del-log" data-log="${wateredToday.id}" data-id="${p.id}">${tr`Deshacer`}</button>` : ""}<button type="button" class="btn secondary now-btn" data-action="pf-tab" data-tab="log">${tr`Apuntar otra cosa`}</button></div>
      ${feedLine}
    </section>
    ${placeFirst ? "" : placeCard(p)}
    <button type="button" class="card ask-diag" data-action="diag-open" data-id="${p.id}" ${aiOff() ? "disabled" : ""}><span class="ic" aria-hidden="true">${ICONS.camera}</span><span class="body"><b>${tr`¿Le pasa algo?`}</b><span class="muted small">${aiOff() ? tr`La IA está apagada en este móvil (Ajustes → Asistente IA).` : tr`Hazle una foto o cuéntame qué ves`}</span></span>${aiOff() ? "" : `<span class="ask-go">${tr`Consultar`}</span>`}</button>
    ${month ? `<section class="card month"><div class="sec">${tr`Este mes · ${month.name}`} <span class="meta">${month.count}</span></div><div class="pf-body ${plantUi.monthAll ? "all" : ""}">${month.rows.slice(0, plantUi.monthAll ? 99 : 2).join("")}${month.rows.length > 2 ? `<button type="button" class="link-btn" data-action="pf-month">${plantUi.monthAll ? tr`Ver menos` : month.rows.length === 3 ? tr`Ver una más` : tr`Ver las ${month.rows.length - 2} restantes`}</button>` : ""}</div></section>` : calendarPending.has(p.id) ? `<section class="card"><div class="sec">${tr`Este mes`}</div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Preparando el calendario del año…`}</div></section>` : ""}
    ${chatOn() ? `<button type="button" class="card chat-ask" data-action="chat-plant" data-id="${p.id}"><span class="ic">${CHAT_ICON}</span><span class="body"><b>${tr`Pregunta por ${esc(plantLabel(p))}`}</b><span class="muted small">${tr`Abre el chat con esta planta`}</span></span><span class="chev">${ICONS.chevron}</span></button>` : ""}`;

  const careTab = () => `
    <section class="card">${p.seasons ? `<div class="sec">${tr`Riego y abono por estación`}</div><div class="season-read"><span></span><span class="st-h">${tr`Regar cada`}</span><span class="st-h">${tr`Abonar cada`}</span>${seasonReadCells(p.seasons, season, (k) => isAiValue(p, k))}</div>${nextLine}` : `<p class="muted">${tr`Todavía no tiene sus cuidados por estación.`}</p>`}
      ${p.tips?.[season] ? `<div class="n-tip">${ICONS[SEASON_ICON[season]]}<span>${esc(p.tips[season])} <span class="ai-mark">✦</span></span></div>` : ""}
      ${p.feedTypes?.[season] && feedEvery ? `<div class="n-tip">${ICONS.flask}<span>${esc(p.feedTypes[season])}</span></div>` : ""}</section>
    <section class="card"><div class="sec">${tr`Cómo la tienes`}</div><div class="traits">${traits.map(([icon, label]) => `<span class="trait">${ICONS[icon]}${label}</span>`).join("")}</div></section>
    <div class="pf-group">
      ${placeAdviceFold(p, fold)}
      ${cal ? fold("cal", tr`Tareas del año`, `<span class="mini-year">${[...Array(12).keys()].map((i) => `<i class="${cal.months.has(i + 1) ? "on" : ""} ${i + 1 === cal.now ? "now" : ""}"></i>`).join("")}</span>`, cal.html) : ""}
      ${about ? fold("about", tr`Cómo es`, aboutPrev ? `<span class="clamp2">${esc(aboutPrev)}</span>` : "", about) : ""}
    </div>
    <button type="button" class="btn block secondary" data-action="edit-plant" data-id="${p.id}">${tr`Cambiar los cuidados`}</button>
    ${provenance}`;

  const LOG_SHOWN = 10;
  const logTab = () => `
    <section class="card reg"><div class="sec">${tr`Apuntar algo`}</div><div class="acts">
      ${Object.entries(CARE).filter(([type]) => type !== "task").map(([type, c]) => {
        const doneToday = log.some((e) => e.type === type && e.date === today);
        const flash = plantUi.flash?.type === type && Date.now() - plantUi.flash.at < 1500;
        return `<button type="button" class="act ${doneToday ? "done-today" : ""} ${flash ? "flash" : ""}" data-action="log" data-type="${type}" data-id="${p.id}" data-reopen="1">${doneToday ? ICONS.check : ICONS[LOG_ICON[type]]}${c.done}</button>`;
      }).join("")}
    </div></section>
    <section class="card"><div class="sec">${tr`Historial`}</div>${log.length ? `<ul class="log">${log.slice(0, plantUi.logAll ? undefined : LOG_SHOWN).map((e) => `
      <li><span class="log-ico ${e.type}">${ICONS[LOG_ICON[e.type]] ?? ""}</span><span class="log-what">${esc(CARE[e.type]?.done ?? e.type)}${e.note ? ` — ${esc(e.note)}` : ""}</span><span class="d">${fmtDate(e.date)}</span>
      <button class="x" data-action="del-log" data-log="${e.id}" data-id="${p.id}" aria-label="${tr`Borrar`}">${ICONS.x}</button></li>`).join("")}</ul>${log.length > LOG_SHOWN && !plantUi.logAll ? `<button type="button" class="link-btn" data-action="pf-log">${tr`Ver los ${log.length}`}</button>` : ""}` : `<p class="muted">${tr`Sin registros todavía.`}</p>`}</section>
    <section class="card"><div class="sec">${tr`Notas`}${p.notes ? aiMark(isAiValue(p, "notes")) : ""}</div>${p.notes ? `<p class="muted notes-text">${esc(p.notes).replace(/\n/g, "<br>")}</p>` : ""}<button type="button" class="link-btn" data-action="edit-plant" data-id="${p.id}">${p.notes ? tr`Cambiar las notas` : tr`Añadir una nota`}</button></section>`;

  openSheet(`
    <div class="p-head">
      <button type="button" class="p-thumb" data-action="pf-photo" aria-label="${plantUi.big ? tr`Reducir la foto` : tr`Ver la foto grande`}">${photoSrc ? `<img src="${esc(photoSrc)}" alt="" />` : genArt(p)}</button>
      <div class="p-meta"><h2>${esc(plantLabel(p))}</h2><p class="muted small">${[p.nick ? esc(p.name) : "", p.species ? `<em>${esc(p.species)}</em>` : "", esc(p.zone ?? "")].filter(Boolean).join(" · ")}</p></div>
      <details class="p-menu"><summary class="round" aria-label="${tr`Más opciones`}">${ICONS.dots}</summary><div class="p-menu-list">
        <button type="button" data-action="edit-plant" data-id="${p.id}">${ICONS.notes}${tr`Editar`}</button>
        <button type="button" data-action="plant-share" data-id="${p.id}">${ICONS.share}${tr`Compartir`}</button>
        <button type="button" data-action="dup-plant" data-id="${p.id}">${ICONS.copy}${tr`Duplicar`}</button>
        <button type="button" data-action="plant-refresh" data-id="${p.id}" ${ref?.running || aiOff() ? "disabled" : ""}>${ICONS.refresh}${tr`Actualizar ficha`}</button></div></details>
      <button type="button" class="round" data-action="close" aria-label="${tr`Cerrar`}">${ICONS.x}</button>
    </div>
    ${plantUi.big && photoSrc ? (p.photo ? `<img class="hero-photo" src="${esc(p.photo)}" alt="" />` : `<figure class="ref-photo"><img class="hero-photo" src="${esc(p.refPhoto.url)}" alt="" /><figcaption>${tr`Foto de referencia · ${esc(p.refPhoto.credit)}`}</figcaption></figure>`) : ""}
    ${ref?.text ? aiStatus(ref) : ""}
    <div class="seg p-tabs" role="tablist">${tabs.map(([k, t]) => `<button type="button" role="tab" aria-selected="${tab === k}" data-action="pf-tab" data-tab="${k}">${t}</button>`).join("")}</div>
    ${tab === "care" ? careTab() : tab === "log" ? logTab() : nowTab()}
    `);
  sheet.dataset.plant = id;
}

// «¿Qué le pasa?»: diagnosis of one plant (Worker /diagnose). Symptoms + a note + optionally a photo, plus what the app
// knows of the plant (watering rhythm, last watering and feeding, zone). Counts against the monthly «diagnose» limit.
// ---------- «¿Te sirvió?»: rating an AI result, and Noza's view of each saved case ----------
// A 👍/👎 under the result of the AI (care sheet in the alta, photo identification, diagnosis). Rating sends the case
// (what was asked, what the AI answered and, if there were, the photo and free text) to the Worker (POST /rating), which keeps it
// and emails Noza a link (#caso=ID) that opens it again here, read-only, as the person saw it.
const rateCtxs = {}; // key → { kind, name, input, output, photo, rerender }, filled while rendering
const rateUi = {};   // key → { step: "ask" | "why" | "sending" | "error", reasons: [], note }
const ratedKeys = () => store.get("mj_rated", []);
function shortHash(text) { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33) ^ text.charCodeAt(i); return (h >>> 0).toString(36); }
function ratingCard(ctx) {
  if (!hasAI()) return "";
  const key = `${ctx.kind}:${shortHash(JSON.stringify([ctx.name, ctx.output]))}`;
  if (ratedKeys().includes(key)) return "";
  rateCtxs[key] = ctx;
  const ui = (rateUi[key] ??= { step: "ask", reasons: [], note: "" });
  const note = `<p class="muted small" style="margin:6px 0 0">${tr`Al valorar, nos llega esta consulta (la planta, el resultado y, si los hay, la foto y tu texto) para mejorar Florvia.`}</p>`;
  if (ui.step === "ask") {
    return `<section class="card rate"><div class="row" style="justify-content:space-between;align-items:center"><b>${tr`¿Te sirvió?`}</b><span class="row" style="gap:8px">
      <button type="button" class="btn small secondary" data-action="rate-up" data-key="${key}" aria-label="${tr`Sí, me sirvió`}">👍</button>
      <button type="button" class="btn small secondary" data-action="rate-down" data-key="${key}" aria-label="${tr`No me sirvió`}">👎</button></span></div>${note}</section>`;
  }
  return `<section class="card rate"><b>${tr`¿Qué ha fallado?`}</b> <span class="muted small">${tr`(elige las que quieras)`}</span>
    <div class="chips" style="margin-top:8px">${RATE_REASONS.map(([k, t]) => `<button type="button" class="chip ${ui.reasons.includes(k) ? "on" : ""}" data-action="rate-reason" data-key="${key}" data-k="${k}" aria-pressed="${ui.reasons.includes(k)}">${t}</button>`).join("")}</div>
    <textarea id="rateNote" maxlength="200" rows="2" class="big-input" placeholder="${tr`Cuéntame qué esperabas (opcional)`}">${esc(ui.note)}</textarea>
    ${ui.step === "error" ? `<p class="ai-status warn">${tr`No se ha podido enviar. Prueba otra vez.`}</p>` : ""}
    <div class="row" style="gap:8px;margin-top:8px"><button type="button" class="btn small" data-action="rate-send" data-key="${key}" ${ui.step === "sending" ? "disabled" : ""}>${ui.step === "sending" ? tr`Enviando…` : tr`Enviar`}</button><button type="button" class="btn small secondary" data-action="rate-cancel" data-key="${key}">${tr`Cancelar`}</button></div>${note}</section>`;
}
async function rateSend(key, rating) {
  const ctx = rateCtxs[key];
  const ui = rateUi[key];
  if (!ctx || !ui) return;
  ui.note = $("rateNote")?.value ?? ui.note;
  ui.step = "sending";
  ctx.rerender();
  try {
    const res = await fetch(`${API}/rating`, { method: "POST", headers: aiHeaders(), body: JSON.stringify({ kind: ctx.kind, rating, reasons: rating ? [] : ui.reasons, note: rating ? "" : ui.note.trim(), name: ctx.name, caseId: ctx.caseId || undefined, version: APP_VERSION, input: ctx.input, output: ctx.output, photo: ctx.photo || undefined }) });
    if (!res.ok && res.status !== 429) throw new Error();
    store.set("mj_rated", [...ratedKeys(), key].slice(-300));
    delete rateUi[key];
    toast(rating ? tr`¡Gracias! Me alegra que te sirviera.` : tr`¡Gracias! Lo voy a revisar.`);
  } catch { ui.step = "error"; }
  ctx.rerender();
}


let diag = null; // { id, symptoms: [], note, photo, state: "idle" | "loading" | "done" | "error", res, error, saved }
// Progress or result of an AI call about this plant.
const aiStatus = (x) => `<p class="ai-status ${x.running ? "" : x.ok ? "ok" : "warn"}">${x.running ? `<span class="spinner" aria-hidden="true"></span> ` : ""}${esc(x.text)}</p>`;
// «¿Dónde está mejor?», in one place and in two steps: which zone (the AI compares them) and which spot of the terrace (the sun
// measured by its scan, without AI). They answer different things, so both are shown instead of two buttons that seem to compete.
const placeStale = (p) => (p.placeAdvice?.zone ?? "") !== (p.zone || "");
const hasPlaceHelp = (p) => (allZones().length > 0 && !aiOff()) || !isIndoor(p);
function placeAdviceFold(p, fold) {
  const a = p.placeAdvice?.zones?.length ? p.placeAdvice : null;
  if (!a && !hasPlaceHelp(p)) return "";
  const stale = a && placeStale(p);
  const busy = Boolean(plantPlace?.running);
  const place = plantPlace?.id === p.id && (plantPlace.running || (!plantPlace.ok && Date.now() - plantPlace.at < 15000)) ? plantPlace : null;
  const prev = !a ? isIndoor(p) ? tr`Compara tus zonas` : allZones().length && !aiOff() ? tr`Compara tus zonas o busca el punto exacto` : tr`Busca el punto exacto de la terraza` : a.best && a.best !== (p.zone || "") ? tr`Mejor en ${esc(a.best)}` : tr`Donde está le va bien`;
  const ask = allZones().length && !aiOff() ? `<button type="button" class="btn small secondary" data-action="plant-place-ask" data-id="${p.id}" ${busy ? "disabled" : ""}>${a ? tr`Volver a comparar` : tr`Comparar mis zonas`}</button>` : "";
  const zones = a || ask ? `<div class="sec start">${tr`Qué zona ${aiMark(true)}`}</div>
    ${a ? `<p class="muted small">${tr`Valoración de la IA, el ${fmtDate(a.at)}${stale ? ` ${tr`para «${esc(a.zone || tr`sin zona`)}»: ha cambiado de zona, vuelve a comparar`}` : ""}.`}</p>${placeAdviceHtml(a, p.zone || "")}${placeNudge()}` : `<p class="muted small">${tr`La IA compara tus zonas con lo que pide esta planta.`}</p>`}${place?.text ? aiStatus(place) : ""}${ask}` : "";
  const spot = isIndoor(p) ? "" : `<div class="sec start">${tr`Qué punto de la terraza`}</div>
    <p class="muted small">${terraceScanned === false ? tr`Escanea tu terraza una vez, girando con el móvil, y verás en 3D dónde recibe el sol que pide.` : tr`Te enseña en 3D dónde recibe el sol que pide, según tu escaneo.`}</p>
    <button type="button" class="btn small secondary" data-action="open-light" data-plant-id="${esc(p.id)}">${terraceScanned === false ? tr`Escanear mi terraza` : tr`Buscar en el mapa`}</button>`;
  return fold("place", tr`¿Dónde está mejor?`, `<span class="pf-line">${prev}${stale ? ` ${tr`· ha cambiado de zona`}` : ""}</span>`, `<div class="place-steps">${zones}${spot}</div>`);
}
// Bring the answer into view: it lands below the buttons.
function showPlaceFold() {
  requestAnimationFrame(() => {
    const el = document.querySelector('.pf[data-k="place"]');
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.add("pf-flash");
    setTimeout(() => el.classList.remove("pf-flash"), 1800);
  });
}
function diagRead() {
  if (!diag) return;
  if ($("dgNote")) diag.note = $("dgNote").value;
}
function diagSheet() {
  const dg = diag;
  const p = dg && plantById(dg.id);
  if (!p) return closeSheet();
  const head = `<div class="sheet-head"><h2>${tr`¿Qué le pasa?`}</h2><button class="btn small secondary" data-action="open-plant" data-id="${p.id}">${tr`Volver`}</button></div>`;
  if (dg.state === "loading") return openSheet(`${head}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Mirando qué puede ser: unos segundos…`}</div>`, "diag");
  if (dg.state === "done") {
    const r = dg.res;
    // The photo is not of this plant (or not of a plant): no diagnosis, and it doesn't use up one of the monthly diagnoses.
    if (r.photo === "otra_planta" || r.photo === "no_es_planta") {
      const other = r.photo === "otra_planta";
      return openSheet(`${head}<section class="card"><b>${other ? tr`La foto no parece ser de «${esc(plantLabel(p))}»` : tr`No parece que la foto muestre una planta`}</b>
        <p class="muted small">${tr`${other && r.photoSeen ? `${tr`Parece <b>${esc(r.photoSeen)}</b>.`} ` : ""}Para no darte un consejo equivocado, no he hecho el diagnóstico, y esta consulta no gasta uno de tus diagnósticos del mes. ${other ? tr`Si es otra planta, abre su ficha y diagnostícala desde allí.` : ""}`}</p></section>
        <button type="button" class="btn block secondary" data-action="dg-back">${tr`Probar con otra foto`}</button>
        <button type="button" class="btn block secondary" style="margin-top:8px" data-action="dg-dropphoto">${tr`Quitar la foto y describir el problema`}</button>
        <p class="muted small">${tr`Quitar la foto no llama a la IA. Cuando pulses Diagnosticar, ese diagnóstico sí gastará uno de tus diagnósticos del mes.`}</p>`, "diag");
    }
    if (!r.isPlant || !r.causes.length) {
      return openSheet(`${head}<section class="card"><b>${tr`No he podido sacar una causa clara`}</b>
        <p class="muted small">${esc(r.needMore || r.summary || tr`Prueba con otra foto, más cerca del problema y con luz natural.`)}</p></section>
        <button type="button" class="btn block secondary" data-action="dg-back">${tr`Volver a intentarlo`}</button>`, "diag");
    }
    return openSheet(`${head}
      ${diagResultHtml(r)}
      ${ratingCard({ kind: "diagnose", name: plantLabel(p), input: { plant: { name: p.name, species: p.species ?? "", zone: p.zone ?? "" }, symptoms: dg.symptoms, note: dg.note }, output: r, photo: dg.photo, caseId: r.caseId, rerender: diagSheet })}
      <button type="button" class="btn block" data-action="dg-save" ${dg.saved ? "disabled" : ""}>${dg.saved ? tr`Anotado en el historial` : tr`Anotar en el historial`}</button>
      <button type="button" class="btn block secondary" data-action="dg-back" style="margin-top:8px">${tr`Hacer otra consulta`}</button>`, "diag");
  }
  const left = me?.limits?.diagnose ? Math.max(0, me.limits.diagnose - (me.used?.diagnose ?? 0)) : null;
  openSheet(`${head}
    <p class="muted small">${tr`${esc(plantLabel(p))}: marca lo que ves. Cuantos más detalles, mejor. La IA tiene en cuenta su riego, su zona y la época.`}</p>
    <div class="group-title">${tr`Síntomas`}</div>
    <div class="chips">${DIAG_SYMPTOMS.map(([k, t]) => `<button type="button" class="chip ${dg.symptoms.includes(k) ? "on" : ""}" data-action="dg-sym" data-k="${k}" aria-pressed="${dg.symptoms.includes(k)}">${t}</button>`).join("")}</div>
    <div class="group-title">${tr`Cuéntalo con tus palabras`} <span class="muted">${tr`(hasta 300 caracteres)`}</span></div>
    <textarea id="dgNote" maxlength="300" rows="3" class="big-input" placeholder="${tr`Desde cuándo pasa, qué has cambiado, dónde está la mancha…`}">${esc(dg.note)}</textarea>
    ${dg.photo ? "" : `<p class="muted small">${tr`Sin foto, la IA se apoya solo en lo que marques y cuentes: cuanto más detalle, más precisa será.`}</p>`}
    <div class="group-title">${tr`Foto`} <span class="muted">${tr`(opcional, ayuda mucho)`}</span></div>
    ${dg.photo ? `<img class="hero-photo" src="${esc(dg.photo)}" alt="" style="max-height:220px;object-fit:cover" />
      <div class="row"><label class="link-btn">${tr`Cambiar foto`}<input type="file" id="dgPhotoInput" accept="image/*" hidden /></label><button type="button" class="link-btn" data-action="dg-nophoto">${tr`Quitar`}</button></div>`
      : `<label class="card id-cta">${ICONS.camera}<div><b>${tr`Añadir una foto`}</b><span class="muted small">${tr`Del problema, de cerca y con luz natural.`}</span></div><input type="file" id="dgPhotoInput" accept="image/*" hidden /></label>`}
    <p class="muted small">${tr`No escribas datos personales: el texto y la foto se envían a la IA.`}</p>
    ${dg.state === "error" ? `<p class="ai-status warn">${esc(dg.error)}</p>` : ""}
    <button type="button" class="btn block" data-action="dg-go" ${aiOff() ? "disabled" : ""}>${tr`✦ Diagnosticar`}</button>
    ${left !== null ? `<p class="muted small">${me?.premium || !me?.enforced ? "" : tr`Te quedan ${left} de ${me.limits.diagnose} este mes en el plan gratuito.`}</p>` : ""}`, "diag");
}
async function diagGo() {
  diagRead();
  const dg = diag;
  if (!dg) return;
  if (!dg.symptoms.length && !dg.note.trim() && !dg.photo) { dg.state = "error"; dg.error = tr`Marca algún síntoma, escribe qué ves o añade una foto.`; return diagSheet(); }
  const p = plantById(dg.id);
  if (!p) return;
  dg.state = "loading";
  diagSheet();
  try {
    if (aiOff()) throw new Error("off");
    if (aiOpen === false && !aiCode()) throw new Error("code");
    const today = localToday();
    const since = (type) => { const d = state.data.log.filter((e) => e.plantId === p.id && e.type === type).map((e) => e.date).sort().pop(); return d ? Math.max(0, daysBetween(d, today)) : -1; };
    const season = seasonOf(today, here().lat);
    const plant = { name: p.name, species: p.species ?? "", zone: p.zone ?? "", pot: typeof p.inPot === "boolean" ? p.inPot : null, sun: zoneSun()[p.zone] ?? p.sun ?? "", waterEvery: intervalFor(p, "water", season) ?? 0, lastWatered: since("water"), lastFed: since("feed"), minTemp: p.minTemp ?? null, frostSensitive: Boolean(p.frostSensitive) };
    let res;
    try {
      res = await fetch(`${API}/diagnose`, { method: "POST", signal: AbortSignal.timeout(85000), headers: aiHeaders(), body: JSON.stringify({ lang: lang(), plant, symptoms: dg.symptoms, note: dg.note.trim(), image: dg.photo ? dg.photo.split(",")[1] : undefined, place: here().name }) });
    } catch (err) { throw new Error(err?.name === "TimeoutError" ? "timeout" : "network"); }
    const body = await res.json().catch(() => ({}));
    if (res.status === 402) { loadMe(); throw new Error("paywall"); }
    if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
    if (diag !== dg) return;
    dg.res = body;
    dg.state = "done";
    if (body.causes?.length) track("plant_diagnose");
    loadMe();
    diagSheet();
  } catch (err) {
    if (diag !== dg) return;
    if (err.message === "paywall") { dg.state = "idle"; diagSheet(); return premiumSheet("diagnose"); }
    dg.state = "error";
    dg.error = aiErrorText(err.message);
    diagSheet();
  }
}

// «Ideas de plantas nuevas»: the AI proposes plants for one of the user's zones or for a site they describe
// (Worker /suggest). Each pick opens in Explorar, which already knows how to judge and add it.
let suggest = null; // { zone: name | null (= otro sitio), siteSun, siteDesc, prefs: [], note, state: "idle" | "loading" | "done" | "error", res, error }
// From a zone it is for that zone and doesn't ask where; from «+» it does.
function suggestOpen(zone) {
  const zones = allZones();
  suggest = { zone: zone && zones.includes(zone) ? zone : zone === "" ? null : zones[0] ?? null, siteSun: "", siteDesc: "", prefs: [], note: "", state: "idle" };
  suggest.fixed = Boolean(zone) && suggest.zone === zone;
  if (zone === undefined && !zones.length) suggest.zone = null;
  suggestSheet();
}
function suggestRead() { // keep what is typed before the sheet redraws
  if (!suggest) return;
  if ($("sgDesc")) suggest.siteDesc = $("sgDesc").value;
  if ($("sgNote")) suggest.note = $("sgNote").value;
}
function suggestSiteName() { return suggest.zone ?? tr`Otro sitio`; }
function suggestSheet() {
  const sg = suggest;
  const head = `<div class="sheet-head"><h2>${tr`Ideas de plantas nuevas`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>`;
  if (!sg) return;
  if (sg.state === "loading") return openSheet(`${head}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Buscando plantas para ${esc(suggestSiteName())}…`}</div>`, "suggest");
  if (sg.state === "done") {
    const picks = sg.res.picks;
    return openSheet(`${head}
      <p class="sub-line">${tr`Para «${esc(suggestSiteName())}»${sg.prefs.length ? ` · ${esc(sg.prefs.map((p) => SG_PREFS.find((x) => x[0] === p)?.[1]).filter(Boolean).join(" · ").toLowerCase())}` : ""}`}</p>
      ${sg.res.summary ? `<p class="muted">${esc(sg.res.summary)}</p>` : ""}
      <section class="card">${picks.map((p, i) => `<button type="button" class="sg-row" data-action="sg-open" data-i="${i}">
        <span class="sg-ph">${p.photo?.url ? `<img src="${esc(p.photo.url)}" alt="" />` : ICONS.sprout}</span>
        <span class="sg-body"><span class="verdict-dot ${p.fit === "bien" ? "good" : "mid"}">${p.fit === "bien" ? tr`Encaja bien` : tr`Con reservas`}</span>
          <b>${esc(p.commonName)}</b><i>${esc(p.species)}</i><span class="sg-why">${esc(p.why)}</span>
          <span class="sg-tags"><span>${esc(SUN_NEED_LABEL[p.sunNeed] ?? "")}</span><span>${tr`riego cada ${Number(p.waterDays)} d.`}</span><span>${esc(SIZE_FINAL[p.size] ?? "")}</span></span></span>
        <span class="chev">${ICONS.chevron}</span></button>`).join("") || `<p class="muted small">${tr`La IA no ha propuesto nada esta vez. Cambia la búsqueda y prueba otra vez.`}</p>`}</section>
      <p class="muted small">${tr`Toca una para abrirla en Explorar. Es una estimación de la IA, no una garantía.`}</p>
      <button type="button" class="btn block secondary" data-action="sg-back">${tr`Cambiar la búsqueda`}</button>`, "suggest");
  }
  const zones = allZones();
  const zoneBits = (name) => {
    const i = zoneInfo()[name] ?? {};
    return [SUN_LABEL[zoneSun()[name]] ?? "", i.every ? tr`riego cada ${i.every} ${i.every === 1 ? tr`día` : tr`días`}` : "", i.desc ? `«${i.desc.length > 70 ? `${i.desc.slice(0, 70)}…` : i.desc}»` : ""].filter(Boolean).join(" · ");
  };
  const zoneCard = (name) => {
    const bits = zoneBits(name);
    return `<button type="button" class="sg-zone ${sg.zone === name ? "on" : ""}" data-action="sg-zone" data-zone="${esc(name)}" aria-pressed="${sg.zone === name}"><b>${esc(name)}</b>${bits ? `<small>${esc(bits)}</small>` : ""}</button>`;
  };
  const where = sg.fixed ? `<p class="n-tip sg-known">${ICONS.pin}<span><b>${tr`Para ${esc(sg.zone)}`}</b>${zoneBits(sg.zone) ? `<br>${esc(zoneBits(sg.zone))}` : ""}</span></p>` : `<div class="group-title">${tr`¿Dónde?`}</div>
    ${zones.map(zoneCard).join("")}
    <button type="button" class="sg-zone ${sg.zone === null ? "on" : ""}" data-action="sg-zone" data-zone="" data-other="1" aria-pressed="${sg.zone === null}"><b>${tr`Otro sitio…`}</b><small>${tr`Un pasillo, una terraza, una ventana…`}</small></button>`;
  openSheet(`${head}
    <p class="muted small">${tr`La IA propone plantas que encajen con el sol, el riego y lo que hayas escrito del sitio.`}</p>
    ${where}
    ${sg.zone === null ? `<div class="seg" role="radiogroup" aria-label="${tr`Luz del sitio`}">${[["sun", tr`Sol`], ["partial", tr`Media sombra`], ["shade", tr`Sombra`]].map(([v, t]) => `<button type="button" role="radio" aria-checked="${sg.siteSun === v}" data-action="sg-sun" data-sun="${v}">${t}</button>`).join("")}</div>
      <textarea id="sgDesc" maxlength="300" rows="3" class="big-input" placeholder="${tr`Cómo es el sitio: luz, viento, si es maceta o suelo…`}">${esc(sg.siteDesc)}</textarea>` : ""}
    <div class="group-title">${tr`Qué busco`} <span class="muted">${tr`(opcional)`}</span></div>
    <div class="chips">${SG_PREFS.map(([k, t]) => `<button type="button" class="chip ${sg.prefs.includes(k) ? "on" : ""}" data-action="sg-pref" data-p="${k}" aria-pressed="${sg.prefs.includes(k)}">${t}</button>`).join("")}</div>
    <input id="sgNote" maxlength="120" class="big-input" placeholder="${tr`Algo más: «que no pase de 1 m»…`}" value="${esc(sg.note)}" />
    <p class="muted small">${tr`No escribas datos personales: el texto se envía a la IA.`}</p>
    ${sg.state === "error" ? `<p class="ai-status warn">${esc(sg.error)}</p>` : ""}
    <button type="button" class="btn block" data-action="sg-go" ${aiOff() ? "disabled" : ""}>${tr`✦ Proponer plantas`}</button>
    ${aiOff() ? `<p class="muted small">${tr`La IA está apagada en este móvil (Ajustes → Asistente IA).`}</p>` : ""}`, "suggest");
}
async function suggestGo() {
  suggestRead();
  const sg = suggest;
  if (!sg) return;
  if (sg.zone === null && !sg.siteSun && !sg.siteDesc.trim()) { sg.state = "error"; sg.error = tr`Elige una zona o describe el sitio (luz o cómo es).`; return suggestSheet(); }
  sg.state = "loading";
  suggestSheet();
  try {
    if (aiOff()) throw new Error("off");
    if (aiOpen === false && !aiCode()) throw new Error("code");
    const loc = here();
    const info = sg.zone !== null ? zoneInfo()[sg.zone] ?? {} : {};
    const site = sg.zone !== null ? { name: sg.zone, sun: zoneSun()[sg.zone] ?? "", every: info.every ?? 0, mins: info.mins ?? 0, desc: info.desc ?? "" } : { name: "", sun: sg.siteSun, every: 0, mins: 0, desc: sg.siteDesc.trim() };
    const owned = [...new Set(state.data.plants.map((p) => p.species || p.name).filter(Boolean))];
    let res;
    try {
      res = await fetch(`${API}/suggest`, { method: "POST", signal: AbortSignal.timeout(75000), headers: aiHeaders(), body: JSON.stringify({ lang: lang(), site, prefs: sg.prefs, note: sg.note.trim(), owned, place: loc.name, lat: loc.lat, lon: loc.lon }) });
    } catch (err) { throw new Error(err?.name === "TimeoutError" ? "timeout" : "network"); }
    const body = await res.json().catch(() => ({}));
    if (res.status === 402) throw Object.assign(new Error("paywall"), { feature: body.feature || "suggest" });
    if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
    if (suggest !== sg) return;
    sg.res = body;
    sg.state = "done";
    suggestSheet();
    body.picks.forEach((p) => refPhoto(p.species).then((ph) => { if (ph && suggest === sg && sg.state === "done") { p.photo = ph; if ($("sheet").open && sheet.dataset.view === "suggest") suggestSheet(); } }));
  } catch (err) {
    if (suggest !== sg) return;
    if (err.message === "paywall") { sg.state = "idle"; suggestSheet(); return premiumSheet("suggest"); }
    sg.state = "error";
    sg.error = aiErrorText(err.message);
    suggestSheet();
  }
}

// «¿Dónde está mejor?»: the AI judges a plant against each of the user's zones (sun, programmed
// irrigation and the description they wrote) and may suggest moving it with the seasons (Worker /place).
const allZones = () => [...new Set([...state.data.plants.map((p) => p.zone || ""), ...Object.keys(zoneSun()), ...Object.keys(zoneInfo())])].filter(Boolean).sort((a, b) => a.localeCompare(b, "es"));
const zonePayload = () => allZones().map((name) => ({ name, sun: zoneSun()[name] ?? "", every: zoneInfo()[name]?.every ?? 0, mins: zoneInfo()[name]?.mins ?? 0, desc: zoneInfo()[name]?.desc ?? "" }));
async function requestPlace({ name, species, needs, current }) {
  if (aiOff()) throw new Error("off");
  if (aiOpen === false && !aiCode()) throw new Error("code");
  const loc = here();
  let res;
  try {
    res = await fetch(`${API}/place`, { method: "POST", signal: AbortSignal.timeout(75000), headers: aiHeaders(), body: JSON.stringify({ lang: lang(), name, species, needs, current, zones: zonePayload(), place: loc.name, lat: loc.lat, lon: loc.lon }) });
  } catch (err) { throw new Error(err?.name === "TimeoutError" ? "timeout" : "network"); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
  return body;
}
const zonesDescribed = () => Object.values(zoneInfo()).some((i) => i?.desc);
const placeNudge = () => (zonesDescribed() ? "" : `<p class="muted small">${tr`Cuanto mejor describas tus zonas (en Jardín), más acertado el consejo.`}</p>`);
async function askExplorePlace() {
  const e = explore;
  if (!e?.care || e.place?.running) return;
  const care = e.care;
  const season = seasonOf(localToday(), here().lat);
  e.place = { running: true };
  exploreSheet();
  try {
    const needs = { sunNeed: care.sunNeed, sunSensitive: Boolean(care.sunSensitive), minTemp: care.minTemp ?? null, frostSensitive: Boolean(care.frostSensitive), windSensitive: Boolean(care.windSensitive), waterDays: care.seasons?.[season]?.water ?? 0, inPot: care.plantIn === "maceta" ? true : care.plantIn === "suelo" ? false : null };
    e.place = await requestPlace({ name: care.commonName || e.name, species: care.species ?? "", needs, current: "" });
  } catch (err) { e.place = { error: aiErrorText(err.message) }; }
  if (explore === e && $("sheet").open) {
    exploreSheet();
    requestAnimationFrame(() => document.querySelector(".place-ai")?.scrollIntoView({ block: "center" }));
  }
}
let plantPlace = null; // { id, running, ok, at, text }
async function askPlantPlace(id) {
  const p = plantById(id);
  if (!p || plantPlace?.running) return;
  const redraw = () => { if ($("sheet").open && sheet.dataset.plant === id) plantSheet(id); };
  plantPlace = { id, running: true, text: tr`Consultando a la IA…` };
  redraw();
  try {
    const season = seasonOf(localToday(), here().lat);
    const needs = { sunNeed: p.sunNeed, sunSensitive: Boolean(p.sunSensitive), minTemp: p.minTemp ?? null, frostSensitive: Boolean(p.frostSensitive), windSensitive: Boolean(p.info?.windSensitive), waterDays: intervalFor(p, "water", season) ?? 0, inPot: p.inPot ?? null };
    const res = await requestPlace({ name: p.name, species: p.species ?? "", needs, current: p.zone || "" });
    p.placeAdvice = { at: localToday(), zone: p.zone || "", zones: res.zones, best: res.best, bestWhy: res.bestWhy, seasonal: res.seasonal, summary: res.summary };
    save();
    plantPlace = null;
    plantUi.tab = "care"; plantUi.open.add("place");
    redraw();
    showPlaceFold();
    return;
  } catch (err) {
    plantPlace = { id, ok: false, at: Date.now(), text: aiErrorText(err.message) };
  }
  redraw();
}

// «Actualizar con la IA» in a plant's sheet: asks again for this one plant and refreshes what came from
// the AI (seasonal tips, fertiliser types, «Sobre la planta», calendar). Watering and feeding figures and
// notes are replaced only where they still are the AI's own; anything the person edited is kept.
let plantRefresh = null; // { id, running, ok, text }
async function refreshPlantAi(id) {
  const plant = plantById(id);
  if (!plant || plantRefresh?.running) return;
  const redraw = () => { if ($("sheet").open && sheet.dataset.plant === id) plantSheet(id); };
  plantRefresh = { id, running: true, text: tr`Consultando a la IA…` };
  redraw();
  try {
    const care = await requestCare(plant.name, "refresh");
    const wasAi = (key) => !plant.ai || isAiValue(plant, key);
    if (!plant.species || wasAi("species")) plant.species = care.species || plant.species;
    for (const k of SEASONS) {
      for (const kind of ["water", "feed"]) if (wasAi(`${k}.${kind}`) || !plant.seasons) { plant.seasons ??= {}; plant.seasons[k] = { ...(plant.seasons[k] ?? {}), [kind]: care.seasons[k][kind] }; }
    }
    if (!plant.notes?.trim() || wasAi("notes")) plant.notes = care.notes;
    plant.tips = care.tips;
    plant.feedTypes = care.feedTypes;
    plant.info = infoFields(care);
    const sun = sunFields(care);
    if (!plant.sunNeed) { plant.sunNeed = sun.sunNeed; plant.sunSensitive = sun.sunSensitive; }
    if (plant.minTemp == null) plant.minTemp = sun.minTemp;
    plant.ai = aiSnapshot(care);
    withCurrentIntervals(plant);
    try {
      const cal = await requestCalendar(plant.name, plant.species);
      applyCalendar(plant, cal);
    } catch (err) {
      if (err.message === "code" || err.message === "limit") throw err;
    }
    plant.careVersion = CARE_VERSION;
    save();
    plantRefresh = { id, ok: true, at: Date.now(), text: tr`Ficha actualizada.` };
  } catch (err) {
    plantRefresh = { id, ok: false, at: Date.now(), text: aiErrorText(err.message) };
  }
  render();
  redraw();
}

let draftPhoto = null;
function plantForm(id) {
  formDirty = false;
  const p = id ? plantById(id) : { name: "", species: "", zone: "", seasons: DEFAULT_SEASONS, rainReaches: true, inPot: true, frostSensitive: false, notes: "" };
  draftPhoto = p.photo ?? null;
  const zones = [...new Set(state.data.plants.map((x) => x.zone).filter(Boolean))];
  openSheet(`
    <div class="sheet-head"><h2>${id ? tr`Editar planta` : tr`Nueva planta`}</h2><button class="btn small secondary" data-action="${id ? "open-plant" : "close"}" data-id="${id ?? ""}">${tr`Cancelar`}</button></div>
    <form id="plantForm" class="sheet-in" style="padding:0">
      <section class="card ai-card edit-card ${p.ai ? "ai-halo done" : ""}" id="editCard">
        <label class="thumb-pick" aria-label="${tr`Cambiar foto`}"><span class="cam">${ICONS.camera}</span><span id="photoPreview">${draftPhoto ? `<img class="thumb" src="${draftPhoto}" alt="" />` : `<span class="thumb placeholder">${ICONS.sprout}</span>`}</span><input type="file" id="photoInput" accept="image/*" hidden /></label>
        <div class="body">
          <input name="name" class="name-input" required placeholder="${tr`Tipo de planta`}" value="${esc(p.name)}" aria-label="${tr`Tipo de planta`}" />
          <input name="nick" class="nick-input" placeholder="${tr`Nombre propio (opcional)`}" value="${esc(p.nick ?? "")}" aria-label="${tr`Nombre propio`}" />
          <input name="species" class="species-input" placeholder="${tr`Especie (opcional)`}" value="${esc(p.species)}" aria-label="${tr`Especie`}" />
          <span id="editAiLine">${p.ai ? `<span class="ai-pill">${tr`✦ ${p.ai.retro ? tr`Revisado con` : tr`Propuesto por`} la IA el ${fmtDate(p.ai.at)}${p.ai.time ? ` ${tr`a las ${p.ai.time}`}` : ""}`}</span>` : ""}</span>
        </div>
      </section>
      <button type="button" class="btn secondary ai-btn" data-action="ai-fill">${p.ai ? tr`✦ Volver a consultar a la IA` : tr`✦ Rellenar con IA`}</button>
      <p class="ai-status" id="aiStatus" hidden></p>
      <h3 class="q">${tr`¿Dónde está?`}</h3>
      <div class="chips" id="zoneChips">
        ${zones.map((z) => `<button type="button" class="chip ${z === p.zone ? "on" : ""}" data-action="edit-zone" data-zone="${esc(z)}">${esc(z)}</button>`).join("")}
        <button type="button" class="chip" data-action="edit-new-zone">${tr`+ Nueva zona`}</button>
      </div>
      <input name="zone" id="editZone" class="big-input" placeholder="${tr`Terraza sur, jardín delantero…`}" autocomplete="off" value="${esc(p.zone)}" hidden />
      <h3 class="q">${tr`Tu sitio`} <span class="muted small">${tr`(lo ves tú)`}</span></h3>
      ${radioSeg("indoor", tr`¿Dónde vive?`, isIndoor(p), [[false, "sun", tr`Fuera`], [true, "home", tr`Dentro de casa`]], tr`Dentro de casa no le avisamos de heladas, calor, viento ni lluvia.`)}
      ${radioSeg("inPot", tr`Plantada en`, p.inPot, [[true, "pot", tr`Maceta`], [false, "ground", tr`Suelo`]])}
      ${radioSeg("rainReaches", tr`La lluvia`, p.rainReaches, [[true, "rain", tr`Le llega`], [false, "umbrella", tr`A cubierto`]])}
      ${radioSeg("sun", tr`Sol que recibe`, p.sun ?? "", SUN_CHOICES, tr`El sol que le da el sitio donde está.`)}
      ${radioSeg("size", tr`Tamaño que tiene ahora`, p.size ?? "", SIZE_CHOICES, SIZE_HINT)}
      <h3 class="q">${tr`Sobre esta planta ${p.ai ? `<span class="ai-pill sp-pill">${tr`✦ propuesto por la IA`}</span>` : ""}`}</h3>
      <section class="card sp-card ${p.sunNeed || p.sunSensitive || p.frostSensitive || p.ai ? "" : "empty"}" id="speciesCard">
        <div class="sp-view">
          <div id="spFacts">${speciesFacts(p)}</div>
          <p class="muted small">${tr`No hace falta tocarlo. Si no lo sabes, déjalo así.`}</p>
          <button type="button" class="btn small secondary" data-action="sp-toggle">${tr`Cambiar`}</button>
        </div>
        <div class="sp-empty">
          <b>${tr`Aún no sabemos qué luz le gusta ni si aguanta el frío.`}</b>
          <p class="muted small">${tr`La IA lo propone en unos segundos; tú solo lo revisas si quieres.`}</p>
          <button type="button" class="btn small sp-ai-btn" data-action="ai-fill">${tr`✦ Rellenar con IA`}</button>
          <p class="muted small">${tr`¿Prefieres ponerlo tú?`} <button type="button" class="link-btn" data-action="sp-toggle">${tr`Rellenar a mano`}</button></p>
        </div>
        <div class="sp-edit">
          ${radioSeg("sunNeed", tr`¿Cuánta luz le gusta?`, p.sunNeed ?? "", SUN_NEED_CHOICES, LIGHT_HINT)}
          <label class="switch-row">
            <span>${ICONS.sun}<span>${tr`Se le queman las hojas con el sol fuerte`}<small class="sub">${SP_SUN_SUB}</small></span></span>
            <input type="checkbox" role="switch" name="sunSensitive" class="switch-input" ${p.sunSensitive ? "checked" : ""} />
            <span class="switch" aria-hidden="true"></span>
          </label>
          <label class="switch-row">
            <span>${ICONS.snow}<span>${tr`Sensible a las heladas`}<small class="sub">${SP_FROST_SUB}</small></span></span>
            <input type="checkbox" role="switch" name="frostSensitive" class="switch-input" ${p.frostSensitive ? "checked" : ""} />
            <span class="switch" aria-hidden="true"></span>
          </label>
          <button type="button" class="btn small secondary sp-done" data-action="sp-toggle">${tr`Hecho`}</button>
        </div>
      </section>
      <label class="switch-row">
        <span>${ICONS.drip}${tr`Riego automático`}</span>
        <input type="checkbox" role="switch" name="autoWater" class="switch-input" ${p.autoWater ? "checked" : ""} />
        <span class="switch" aria-hidden="true"></span>
      </label>
      <section class="card care-block">
        <h3>${tr`Cuidados${p.ai ? ` ${tr`propuestos`} <span class="ai-mark">✦</span>` : ""}`}</h3>
        ${seasonTable(p.seasons ?? legacySeasons(p), { form: true, aiCells: aiCellsOf(p) })}
        <div id="tipsBox">${tipsList(p.tips)}</div>
        <label class="field">${tr`Notas${aiMark(isAiValue(p, "notes"))}`}<textarea name="notes" class="autogrow" rows="6" placeholder="${tr`Comprada en marzo, le gusta el sol de mañana…`}">${esc(p.notes)}</textarea></label>
      </section>
      ${id ? `<button type="button" class="btn danger block delete-plant" data-action="del-plant" data-id="${id}">${tr`Eliminar planta`}</button>` : ""}
      <div class="sheet-actions"><button class="btn block" type="submit">${id ? tr`Guardar cambios` : tr`Guardar`}</button></div>
    </form>`);
  $("plantForm").dataset.id = id ?? "";
  $("plantForm").dataset.hasAi = p.ai ? "1" : "";
  autogrow($("plantForm").elements.notes);
}

// Same segmented look as the new-plant step 2, but with real radio inputs so the edit form
// reads them through FormData without redrawing.
// Redraws the summary of «Sobre esta planta» from the form's inputs (after «Hecho» or after the AI filled the form).
function refreshSpeciesCard() {
  const form = $("plantForm"), card = $("speciesCard");
  if (!form || !card) return;
  const sunNeed = form.querySelector('input[name="sunNeed"]:checked')?.value ?? "";
  const sunSensitive = Boolean(form.elements.sunSensitive?.checked), frostSensitive = Boolean(form.elements.frostSensitive?.checked);
  $("spFacts").innerHTML = speciesFacts({ sunNeed, sunSensitive, frostSensitive });
  card.classList.toggle("empty", !(sunNeed || sunSensitive || frostSensitive || form.dataset.hasAi || form.dataset.aiFilled));
}
function radioSeg(name, label, current, options, hint = "") {
  return `
    <div class="seg-label" id="eseg-${name}">${label}</div>
    <div class="seg" role="radiogroup" aria-labelledby="eseg-${name}">
      ${options.map(([value, icon, text]) => `<label><input type="radio" name="${name}" value="${value}" ${current === value ? "checked" : ""} />${ICONS[icon] ?? ""}${text}</label>`).join("")}
    </div>${hint ? `<div class="seg-hint">${hint}</div>` : ""}`;
}

// waterEvery/feedEvery mirror today's season so exports and older readers stay meaningful.
function withCurrentIntervals(plant) {
  const now = seasonOf(localToday(), here().lat);
  plant.waterEvery = plant.seasons[now].water;
  plant.feedEvery = plant.seasons[now].feed;
  return plant;
}

// Water/feed interval for each season, today's highlighted. In the edit form the inputs are
// named s-<season>-<water|feed> (read through FormData); in the new-plant step they carry
// data-season/data-kind and update the draft as you type.
const DEFAULT_SEASONS = { spring: { water: 4, feed: 30 }, summer: { water: 2, feed: 30 }, autumn: { water: 5, feed: 0 }, winter: { water: 10, feed: 0 } };

// `aiCells` holds "season.kind" keys proposed by the AI and not changed since: they carry a ✦.
function seasonTable(seasons, { form = false, busy = false, aiCells = new Set() } = {}) {
  const now = seasonOf(localToday(), here().lat);
  const cell = (k, kind, value) => {
    const attrs = form ? `name="s-${k}-${kind}"` : `data-season="${k}" data-kind="${kind}"`;
    const shown = busy ? "" : Number(value) || "";
    const cls = [busy ? "skel" : "", aiCells.has(`${k}.${kind}`) ? "ai" : ""].join(" ");
    return `<label class="st-cell ${cls}"><input type="number" ${attrs} min="${kind === "water" ? 1 : 0}" max="${kind === "water" ? 60 : 365}" inputmode="numeric" value="${shown}" placeholder="${busy ? "" : kind === "feed" ? tr`No` : ""}" aria-label="${tr`${kind === "water" ? tr`Regar` : tr`Abonar`} en ${SEASON_LABEL[k].toLowerCase()}, días`}" ${busy ? "disabled" : ""} /><span>d</span></label>`;
  };
  return `
    <div class="season-table ${aiCells.size ? "has-ai" : ""}">
      <span></span><span class="st-h">${tr`Regar cada`}</span><span class="st-h">${tr`Abonar cada`}</span>
      ${SEASONS.map((k) => `
        <span class="st-name ${k === now ? "now" : ""}">${ICONS[SEASON_ICON[k]]}${SEASON_LABEL[k]}</span>
        ${cell(k, "water", seasons[k].water)}${cell(k, "feed", seasons[k].feed)}`).join("")}
    </div>
    <p class="st-legend"><span class="ai-mark">✦</span> ${tr`Propuesto por la IA`} <span class="now-box"></span> ${tr`Estación actual`}</p>
    <p class="muted small">${tr`Cambia solo con la estación (ahora, ${SEASON_LABEL[now].toLowerCase()}) en ${esc(here().name)}. Abono vacío = no abonar esa estación.`}</p>`;
}
const ALL_CELLS = SEASONS.flatMap((k) => [`${k}.water`, `${k}.feed`]);

// ---------- AI provenance ----------
// A plant keeps what the AI proposed: { at, from, values: { "spring.water": 4, …, species, notes, frostSensitive } }.
// A field counts as the AI's while its value is still the proposed one; once changed, it's the user's.
function aiSnapshot(care, from) {
  const values = { species: care.species, notes: care.notes, frostSensitive: care.frostSensitive };
  for (const k of SEASONS) { values[`${k}.water`] = care.seasons[k].water; values[`${k}.feed`] = care.seasons[k].feed; }
  return { at: localToday(), time: new Date().toTimeString().slice(0, 5), from: from ?? `${care.commonName} (${care.species})`, values };
}
function fieldValue(plant, key) {
  const [season, kind] = key.split(".");
  return kind ? plant.seasons?.[season]?.[kind] : plant[key];
}
const isAiValue = (plant, key) => Boolean(plant.ai) && key in plant.ai.values && plant.ai.values[key] === fieldValue(plant, key);
const aiCellsOf = (plant) => new Set(ALL_CELLS.filter((c) => isAiValue(plant, c)));
const aiMark = (on) => (on ? ` <span class="ai-mark" title="${tr`Propuesto por la IA`}">✦</span>` : "");


const legacySeasons = (p) => Object.fromEntries(SEASONS.map((k) => [k, { water: p.waterEvery || 3, feed: p.feedEvery || 0 }]));
const readSeasonTable = (f) => Object.fromEntries(SEASONS.map((k) => [k, {
  water: Math.min(60, Math.max(1, parseInt(f.get(`s-${k}-water`), 10) || 1)),
  feed: Math.min(365, Math.max(0, parseInt(f.get(`s-${k}-feed`), 10) || 0)),
}]));

// Notes box grows with its text so a whole paragraph is readable without scrolling inside it.
function autogrow(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}

// Photos are shrunk to 640px JPEG so dozens of plants fit in localStorage.
function shrinkPhoto(file, max = 640) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

function placeSheet() {
  openSheet(`
    <div class="sheet-head"><h2>${tr`Ubicación`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <button class="btn block" data-action="locate">${tr`📍 Usar mi ubicación`}</button>
    <label class="field">${tr`O busca tu ciudad, barrio o código postal`}<input id="placeQuery" type="search" placeholder="${tr`Valencia, Pedregalejo, 29001…`}" autocomplete="off" /></label>
    <div class="results" id="placeResults"></div>
    <details class="pf-plain"><summary>${tr`Escribir las coordenadas exactas`}</summary>
      <label class="field">${tr`Latitud y longitud`}<input id="placeCoords" type="text" inputmode="text" placeholder="36.7213, -4.4214" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
      <p class="muted small">${tr`Cópialas de Google Maps o Apple Maps: mantén pulsado el punto de tu jardín y copia los dos números.`}</p>
      <label class="field">${tr`Nombre del sitio (opcional)`}<input id="placeCoordName" type="text" maxlength="40" placeholder="${tr`Mi jardín`}" autocomplete="off" /></label>
      <p class="ai-status warn" id="placeCoordsErr" hidden></p>
      <button type="button" class="btn block secondary" data-action="coords-save">${tr`Usar estas coordenadas`}</button>
    </details>`);
  let timer;
  $("placeQuery").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const results = await searchCities(e.target.value).catch(() => []);
      $("placeResults").innerHTML = results.length
        ? results.map((r, i) => `<button data-action="pick-place" data-i="${i}">${esc(r.name)} <small>${esc([r.admin, r.country].filter(Boolean).join(", "))}</small></button>`).join("")
        : e.target.value.trim() ? `<p class="muted">${tr`Sin resultados`}</p>` : "";
      $("placeResults").dataset.results = JSON.stringify(results);
    }, 300);
  });
  $("placeQuery").focus();
}

let placeFrom = ""; // the sheet that asked for the place (locationCard)
function setLoc(loc) {
  const back = placeFrom;
  placeFrom = "";
  state.loc = loc;
  store.set("mj_loc", loc);
  if (store.get("mj_push", false)) (isNative ? subscribeApns() : subscribePush()).catch(() => {});
  closeSheet();
  loadWeather();
  if (back === "push") pushSheet();
}

function download(name, text, type) {
  if (isNative) return void saveFileNative(name, text).catch(() => toast(tr`No se ha podido guardar el archivo. Prueba otra vez.`));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- AI fill ----------
// Asks the backend for this plant's care sheet (for the current place and month) and fills the
// form. Nothing is saved until the user reviews it and taps Guardar.
const AI_ERRORS = {
  paywall: tr`Has llegado al límite gratuito de este mes. Con Premium tienes más.`,
  fair_use: tr`Has llegado al uso razonable de este mes. Se renueva el día 1.`,
  off: tr`La IA está apagada. Puedes volver a encenderla en Ajustes → Asistente IA.`,
  code: tr`Código de acceso incorrecto o sin poner: revísalo en Ajustes.`,
  limit: tr`Se ha alcanzado el límite de hoy. Rellénalo a mano o prueba mañana.`,
  quota: tr`La IA está saturada o ha llegado a su límite por hoy. Prueba dentro de un rato o mañana, o rellénalo a mano: tus plantas no se pierden.`,
  not_plant: tr`No parece el nombre de una planta. Si es un apodo, prueba con su nombre común (por ejemplo «poto»), o rellena los cuidados a mano.`,
};

// "¿No es esta? También podría ser: …" — each button asks for that plant instead.
const altButtons = (alts, action) => alts?.length
  ? `<div class="ai-alts"><span>${tr`¿No es esta? También podría ser:`}</span>${alts.map((a, i) =>
      `<button type="button" class="chip" data-action="${action}" data-i="${i}">${esc(a.commonName)} <em>${esc(a.species)}</em></button>`).join("")}</div>`
  : "";
const altQuery = (a) => `${a.commonName} (${a.species})`;

// Whether the AI can be used: the Worker may run without the access code (REQUIRE_CODE = "off"),
// which /health reports; otherwise a saved code is needed. Unknown until /health answers.
let aiOpen = null;
const aiCode = () => store.get("mj_ai_code", "");
// En iOS la IA no se usa hasta que la persona lo acepta (Apple 5.1.2: avisar y pedir permiso antes de enviar datos a una IA externa).
const aiNeedsOk = () => isNative && store.get("mj_ai_ok", false) !== true;
const aiOff = () => aiNeedsOk() || store.get("mj_ai_off", false) === true;
function aiConsentSheet() {
  openSheet(`<div class="sheet-head"><h2>${tr`¿Usamos la IA?`}</h2></div>
    <p>${tr`Florvia puede reconocer tus plantas y preparar sus cuidados con inteligencia artificial. Para eso envía datos a nuestro servidor y a <b>Claude, de Anthropic</b>. Si Claude no está disponible, los envía a <b>Google Gemini</b> o a Cloudflare.`}</p>
    <section class="card"><div class="sec">${tr`Qué se envía, solo cuando la usas`}</div>
      <p class="muted small">${tr`El nombre de la planta y sus datos de cuidado, la foto que elijas, los síntomas o el texto que escribas, tus zonas y tu ciudad con su ubicación aproximada.`}</p>
      <p class="muted small">${tr`Google puede usar las consultas que recibe para mejorar sus productos, y nosotros las guardamos hasta 60 días (180 si las valoras) para revisar la calidad. Fuera del chat no enviamos tus notas ni tu historial, y nunca tu clave.`}</p></section>
    <p class="muted small">${tr`Sin IA puedes usar Florvia igual, rellenando los cuidados a mano. Lo cambias cuando quieras en Ajustes → Asistente IA. <a href="https://florvia.app/privacidad/">Política de privacidad</a>`}</p>
    <div class="sheet-actions"><button type="button" class="btn block" data-action="ai-accept">${tr`Permitir`}</button><button type="button" class="btn block secondary" data-action="ai-decline">${tr`Ahora no`}</button></div>`, "ai-consent");
}
const hasAI = () => !aiOff() && (aiOpen === true || Boolean(aiCode()));
// True when a lookup can be tried: AI not switched off here, and either open, with a code, or not known yet.
const aiGo = () => !aiOff() && (hasAI() || aiOpen === null);
const aiHeaders = () => ({ "Content-Type": "application/json", ...(aiCode() ? { "X-Access-Code": aiCode() } : {}), ...(usageId ? { "X-Usage": usageId } : {}), ...(syncKey() ? { "X-Key": syncKey() } : {}), "X-Device": deviceId });
// Anonymous id for the Worker's usage counters: a hash of the garden key when synced, else of this
// device. It's hashed here with its own prefix, so the garden key itself is never sent with AI requests.
let usageId = null;
const sha16 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
const gardenId = (key) => sha16(`usage:${key}`);
async function refreshUsageId() {
  const key = store.get("mj_sync", null)?.key;
  usageId = key ? `g:${await gardenId(key)}` : `d:${await sha16(`usage:${store.get("mj_device", "")}`)}`;
  // Short code of this person in the usage report (the Worker hashes the device id like this, and the garden id is used as is).
  const dev = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`mj:${store.get("mj_device", "")}`)))].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
  const code = (key ? usageId.slice(2) : dev).slice(0, 4).toUpperCase();
  if (code !== usageCode) { usageCode = code; if (typeof render === "function" && state?.data) render(); }
  if (typeof loadMe === "function") loadMe();
}
let usageCode = "";
fetch(`${API}/health`).then((r) => r.json()).then((h) => { aiOpen = h.code === false; emailMode = h.email ?? "off"; store.set("mj_email_mode", emailMode); render(); }).catch(() => {});

// Resolves to the care sheet, or throws an Error whose message is a key of AI_ERRORS
// ("code", "limit") or "timeout" / "network" / "ai".
async function requestCare(name, src = "") {
  if (aiOff()) throw new Error("off");
  if (aiOpen === false && !aiCode()) throw new Error("code");
  const loc = state.loc ?? DEFAULT_LOC;
  let res;
  try {
    res = await fetch(`${API}/care`, {
      method: "POST",
      signal: AbortSignal.timeout(75000), // Claude (up to 40 s) and, if it fails, Gemini
      headers: aiHeaders(),
      body: JSON.stringify({ lang: lang(), name, lat: loc.lat, lon: loc.lon, place: loc.name, src }),
    });
  } catch (err) {
    throw new Error(err?.name === "TimeoutError" ? "timeout" : "network");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
  return body;
}

// The year calendar comes from its own endpoint and is slower: asked in the background.
async function requestCalendar(name, species) {
  if (aiOff()) throw new Error("off");
  if (aiOpen === false && !aiCode()) throw new Error("code");
  const loc = state.loc ?? DEFAULT_LOC;
  let res;
  try {
    res = await fetch(`${API}/calendar`, {
      method: "POST",
      signal: AbortSignal.timeout(90000),
      headers: aiHeaders(),
      body: JSON.stringify({ lang: lang(), name, species, lat: loc.lat, lon: loc.lon, place: loc.name }),
    });
  } catch (err) {
    throw new Error(err?.name === "TimeoutError" ? "timeout" : "network");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
  return body;
}

// After a plant is saved with the AI, its calendar arrives a few seconds later. Until then the
// plant shows «Preparando el calendario…»; on failure it stays in «Fichas por actualizar».
const calendarPending = new Set();
async function fetchCalendarFor(plantId) {
  const p = plantById(plantId);
  if (!p || calendarPending.has(plantId)) return;
  calendarPending.add(plantId);
  render(); if (sheet.open && sheet.dataset.plant === plantId) plantSheet(plantId);
  try {
    const cal = await requestCalendar(p.name, p.species);
    const plant = plantById(plantId);
    if (plant) { applyCalendar(plant, cal); plant.careVersion = CARE_VERSION; save(); }
  } catch { /* stays pending in «Fichas por actualizar» */ }
  calendarPending.delete(plantId);
  render(); if (sheet.open && sheet.dataset.plant === plantId) plantSheet(plantId);
}

const aiErrorText = (key) => AI_ERRORS[key] ?? {
  timeout: tr`El asistente está tardando demasiado. Vuelve a intentarlo en un rato o rellénalo a mano.`,
  network: tr`Sin conexión con el asistente. Rellénalo a mano.`,
}[key] ?? tr`El asistente no está disponible ahora. Rellénalo a mano.`;

// `query` is set when the user picked one of the alternatives; otherwise the plant's name is asked.
async function aiFill(query) {
  const form = $("plantForm");
  const status = $("aiStatus");
  const show = (text, kind = "", extra = "") => { status.hidden = false; status.className = `ai-status ${kind}`; status.innerHTML = esc(text) + extra; };
  const name = form.elements.name.value.trim();
  if (!name) { form.elements.name.focus(); return show(tr`Escribe primero el nombre de la planta.`, "warn"); }
  if (aiOff()) return show(AI_ERRORS.off, "warn");
  if (!hasAI()) return show(AI_ERRORS.code, "warn");

  const btn = form.querySelector('[data-action="ai-fill"]');
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  btn.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${tr`Consultando a la IA…`}`;
  show(tr`Buscando los cuidados de «${name}». Tarda unos segundos.`, "ai");
  const loc = state.loc ?? DEFAULT_LOC;
  const cells = [...form.querySelectorAll(".st-cell")];
  cells.forEach((c) => { c.classList.add("skel"); c.classList.remove("ai"); });
  const card = $("editCard");
  const hadHalo = card.classList.contains("ai-halo");
  card.classList.remove("done");
  card.classList.add("ai-halo", "loading");
  try {
    const care = await requestCare(query ?? name, "edit");
    const f = form.elements;
    f.species.value = care.species;
    for (const k of SEASONS) {
      f[`s-${k}-water`].value = care.seasons[k].water;
      f[`s-${k}-feed`].value = care.seasons[k].feed || "";
    }
    f.frostSensitive.checked = care.frostSensitive;
    const need = form.querySelector(`input[name="sunNeed"][value="${care.sunNeed}"]`);
    if (need) need.checked = true;
    if (f.sunSensitive) f.sunSensitive.checked = Boolean(care.sunSensitive);
    form.dataset.hasAi = "1";
    refreshSpeciesCard();
    // Replace the notes if they're empty or still the AI's previous text (e.g. for another plant).
    if (!f.notes.value.trim() || f.notes.value === form.dataset.aiNotes) f.notes.value = care.notes;
    form.dataset.aiNotes = care.notes;
    form.dataset.aiSnapshot = JSON.stringify(aiSnapshot(care));
    form.dataset.sunFields = JSON.stringify({ minTemp: care.minTemp ?? null });
    form.dataset.info = JSON.stringify(infoFields(care));
    form.dataset.group = String(care.knowledge ?? "").split("@")[0];
    form.dataset.tips = JSON.stringify(care.tips ?? null);
    form.dataset.feedTypes = JSON.stringify(care.feedTypes ?? null);
    $("tipsBox").innerHTML = tipsList(care.tips);
    form.dataset.alternatives = JSON.stringify(care.alternatives ?? []);
    formDirty = true;
    form.dataset.aiFilled = "1";
    track("ai_fill_edit");
    cells.forEach((c) => c.classList.add("ai"));
    form.querySelector(".season-table").classList.add("has-ai");
    card.classList.add("done");
    $("editAiLine").innerHTML = `<span class="ai-pill">${tr`✦ Rellenado con IA · revisa los datos`}</span>`;
    autogrow(f.notes);
    show(care.confidence === "baja"
      ? tr`⚠️ No está seguro de qué planta es «${name}». Revisa los datos o prueba con otro nombre.`
      : tr`✦ Rellenado con IA para ${care.commonName} (${care.species}) en ${loc.name}. Revisa los datos y guarda.`, care.confidence === "baja" ? "warn" : "ai",
      altButtons(care.alternatives, "edit-alt"));
  } catch (err) {
    show(aiErrorText(err.message), "warn");
  } finally {
    card.classList.remove("loading");
    if (!card.classList.contains("done") && !hadHalo) card.classList.remove("ai-halo");
    if (hadHalo) card.classList.add("done");
    cells.forEach((c) => c.classList.remove("skel"));
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.innerHTML = label;
  }
}

// ---------- New plant: two steps ----------
// Step 1 asks what the plant is (and starts the AI lookup); step 2 asks where it lives, with big
// toggles pre-set from the last plant added. Editing an existing plant keeps the full form.
let wiz = null;
const PLACE_DEFAULTS = { zone: "", inPot: true, rainReaches: true };

const blankWizard = () => ({
  step: 1, name: "", ai: "idle", aiError: "", care: null, touched: {},
  ...PLACE_DEFAULTS, ...store.get("mj_last_place", {}),
  species: "", seasons: structuredClone(DEFAULT_SEASONS), frostSensitive: false, notes: "", newZone: false, sun: "", size: "medium", sunNeed: "", sunSensitive: false, indoor: false,
  autoWater: false,
  ...(state.tab === "plants" && state.zone ? { zone: state.zone } : {}),
});
// `zone`: opened from that zone, so it says which one instead of asking.
function newPlantWizard(zone) {
  if (plantLimitHit()) return premiumSheet("plants");
  draftPhoto = null;
  wiz = blankWizard();
  if (zone) Object.assign(wiz, { zone, zoneFixed: true });
  track("add_start");
  renderWizard();
}

// Reference photo of the species (iNaturalist, else Wikipedia), so the user can check the AI understood
// the right plant; shown in the alta and, while the plant has no photo of its own, in its sheet.
// Florvia sells Premium, so only photos whose licence allows commercial use (no «NC» or «ND»), credited with it.
// Cached per species on this device (the first cache, mj_ref_photos, could hold non-commercial photos).
const REF_CACHE = "mj_ref_photos2";
const REF_LICENSES = { "cc0": "CC0", "cc-by": "CC BY", "cc-by-sa": "CC BY-SA" };
const WIKI_LICENSE = /^(cc0|public domain|pd\b|cc by(-sa)? \d)/i; // «LicenseShortName» of Commons; «CC BY-NC…» and fair use don't match
const refUsable = (ph) => ph?.medium_url && REF_LICENSES[ph.license_code];
const refCredit = (author, site, lic) => [author, site, lic].filter(Boolean).join(" · ");
async function refPhoto(species) {
  const key = String(species ?? "").trim();
  if (!key) return null;
  const cache = store.get(REF_CACHE, {});
  if (key in cache) return cache[key];
  let found = null;
  try {
    const r = await fetch(`https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(key)}&per_page=5`, { signal: AbortSignal.timeout(8000) }).then((x) => x.json());
    const taxa = r.results ?? [];
    const taxon = taxa.find((t) => t.name?.toLowerCase() === key.toLowerCase()) ?? taxa[0];
    let ph = taxon?.default_photo;
    if (taxon && !refUsable(ph)) { // the main photo can't be used: look for another one of the same species
      const d = await fetch(`https://api.inaturalist.org/v1/taxa/${taxon.id}`, { signal: AbortSignal.timeout(8000) }).then((x) => x.json());
      ph = (d.results?.[0]?.taxon_photos ?? []).map((t) => t.photo).find(refUsable);
    }
    if (refUsable(ph)) found = { url: ph.medium_url, credit: refCredit(String(ph.attribution ?? "").replace(/^\(c\)\s*/, "").replace(/,.*$/, "").replace(/^no rights reserved$/i, ""), "iNaturalist", REF_LICENSES[ph.license_code]), source: "inaturalist", lic: ph.license_code };
  } catch {}
  if (!found) {
    for (const wiki of lang() === "en" ? ["en", "es"] : ["es", "en"]) {
      try {
        const w = await fetch(`https://${wiki}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(key.replace(/ /g, "_"))}`, { signal: AbortSignal.timeout(8000) }).then((x) => (x.ok ? x.json() : null));
        const file = w?.thumbnail?.source && (w.originalimage?.source ?? "").split("?")[0].split("/").pop();
        if (!file) continue;
        const q = await fetch(`https://${wiki}.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=extmetadata&titles=File:${encodeURIComponent(decodeURIComponent(file))}`, { signal: AbortSignal.timeout(8000) }).then((x) => x.json());
        const meta = Object.values(q.query?.pages ?? {})[0]?.imageinfo?.[0]?.extmetadata ?? {};
        const lic = meta.LicenseShortName?.value ?? "";
        if (!WIKI_LICENSE.test(lic)) continue;
        const author = (new DOMParser().parseFromString(meta.Artist?.value ?? "", "text/html").body.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
        found = { url: w.thumbnail.source, credit: refCredit(author, "Wikipedia", lic), source: "wikipedia", lic };
        break;
      } catch {}
    }
  }
  store.set(REF_CACHE, { ...store.get(REF_CACHE, {}), [key]: found });
  return found;
}
// Plants saved before this (or by hand) get their reference photo the first time their sheet opens.
function ensureRefPhoto(p) {
  const old = p.refPhoto && !p.refPhoto.lic; // saved before checking the licence: choose it again
  if (p.photo || !p.species || (p.refPhoto !== undefined && !old)) return;
  p.refPhoto = null;
  refPhoto(p.species).then((ph) => {
    p.refPhoto = ph;
    save();
    if (!ph) return;
    if ($("sheet").open && $("sheet").querySelector(`[data-action="edit-plant"][data-id="${p.id}"]`)) plantSheet(p.id);
    else if (state.tab === "plants") render();
  });
}
// Alta, step 2: «¿Es esta tu planta?» with the species photo; «No es esta» shows the alternatives as photo cards.
function speciesCheck() {
  const ph = wiz.refPhoto;
  const alts = wiz.care?.alternatives ?? [];
  if (wiz.showAlts) {
    return `<section class="card species-alts"><div class="sec">${tr`¿Cuál es la tuya?`}</div><div class="alt-grid">${alts.map((a, i) => {
      const aph = wiz.altPhotos?.[i];
      return `<button type="button" class="alt-card" data-action="wiz-alt" data-i="${i}">${aph ? `<img src="${esc(aph.url)}" alt="" />` : `<span class="alt-noimg">${aph === null ? tr`Sin foto` : `<span class="spinner" aria-hidden="true"></span>`}</span>`}<b>${esc(a.commonName)}</b><i>${esc(a.species)}</i></button>`;
    }).join("")}</div>
    <div class="row"><button type="button" class="link-btn" data-action="wiz-species-ok">${tr`Sí era la primera`}</button><button type="button" class="link-btn" data-action="wiz-back">${tr`Ninguna: cambiar el nombre`}</button></div></section>`;
  }
  if (ph === undefined || (ph === null && !alts.length)) return "";
  return `<section class="card species-check">
    ${ph ? `<img src="${esc(ph.url)}" alt="" /><div class="body"><b>${esc(wiz.care?.commonName || wiz.name)}</b><i>${esc(wiz.species)}</i><small>${tr`Foto: ${esc(ph.credit)}`}</small>` : `<div class="body"><b>${esc(wiz.species)}</b>`}
    ${wiz.checked ? "" : `<div class="q-row"><span>${tr`¿Es esta tu planta?`}</span><button type="button" class="btn small" data-action="wiz-species-ok">${tr`Sí`}</button><button type="button" class="btn small secondary" data-action="wiz-species-no">${tr`No es esta`}</button></div>`}</div>
  </section>`;
}
// «Duplicar planta»: same type, care, calendar, zone and irrigation, without spending the AI.
function dupSheet(id) {
  const p = plantById(id);
  if (!p) return;
  const same = state.data.plants.filter((x) => x.name === p.name).length;
  openSheet(`
    <div class="sheet-head"><h2>${tr`Duplicar ${esc(p.name)}`}</h2><button class="btn small secondary" data-action="open-plant" data-id="${p.id}">${tr`Cancelar`}</button></div>
    <label class="seg-label" for="dupNick">${tr`Nombre de la copia`}</label>
    <input id="dupNick" class="big-input" autocomplete="off" value="${esc(`${p.name.replace(/^./, (c) => c.toUpperCase())} ${same + 1}`)}" />
    <label class="seg-label" for="dupZone">${tr`Zona`}</label>
    <input id="dupZone" class="big-input" autocomplete="off" value="${esc(p.zone ?? "")}" />
    <p class="muted small">${tr`Copia los cuidados, el calendario del año y el riego. No copia el historial.`}</p>
    ${p.photo ? `<label class="switch-row"><span>${ICONS.camera}${tr`Copiar también la foto`}</span><input type="checkbox" role="switch" id="dupPhoto" class="switch-input" /><span class="switch" aria-hidden="true"></span></label>` : `<input type="checkbox" id="dupPhoto" hidden />`}
    <div class="sheet-actions"><button class="btn block" data-action="dup-save" data-id="${p.id}">${tr`Crear copia`}</button></div>`);
}

// ---------- Identify a plant from a photo (Worker /identify) ----------
// Step 1 of the alta: «¿No sabes cómo se llama?» → photo (camera or gallery, via the file input) →
// the AI proposes up to 3 species with their confidence → picking one fills the name and goes to step 2
// with the photo kept as the plant's own.
function identifyBlock() {
  const id = wiz.identify;
  const pick = `<input type="file" id="idPhotoInput" accept="image/*" hidden />`;
  if (!id) {
    return `<label class="card id-cta">${ICONS.camera}<div><b>${tr`¿No sabes cómo se llama?`}</b><span class="muted small">${tr`Hazle una foto (mejor de cerca a una hoja o una flor) o elige una de tu galería.`}</span></div>${pick}</label>`;
  }
  if (id.state === "loading") {
    return `<section class="card"><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Mirando la foto: unos segundos…`}</div></section>`;
  }
  if (id.state !== "done") {
    return `<section class="card"><b>${id.state === "none" ? tr`La foto no me basta para saber qué planta es` : tr`No he podido mirar la foto`}</b>
      <p class="muted small">${esc(id.message ?? "")}</p>
      ${id.state === "none" ? `<ul class="id-tips"><li>${tr`Acércate a una hoja o a una flor`}</li><li>${tr`Con luz natural, sin sombra encima`}</li><li>${tr`Una sola planta en el encuadre`}</li></ul>` : ""}
      <label class="btn block">${tr`Hacer otra foto${pick}`}</label>
      <button type="button" class="btn block secondary" data-action="wiz-id-cancel">${tr`Escribir el nombre`}</button></section>`;
  }
  const [top, ...others] = id.candidates;
  const photoOf = (c) => id.refs?.[c.species];
  const conf = { alta: tr`Muy probable`, media: tr`Probable`, baja: tr`Poco seguro` };
  return `<section class="card species-check">
      <img src="${esc(id.photo)}" alt="" />
      <div class="body"><b>${esc(top.commonName)} <span class="ai-mark">✦</span> <span class="conf ${top.confidence}">${conf[top.confidence]}</span></b><i>${esc(top.species)}</i>
        <small>${tr`Usaremos tu foto como foto de la planta (podrás cambiarla)`}</small>
        <div class="q-row"><button type="button" class="btn small" data-action="wiz-id-pick" data-i="0">${tr`Sí, es esta`}</button></div></div>
    </section>
    ${others.length ? `<section class="card species-alts"><div class="sec">${tr`También podría ser`}</div><div class="alt-grid">${others.map((c, i) => {
      const ph = photoOf(c);
      return `<button type="button" class="alt-card" data-action="wiz-id-pick" data-i="${i + 1}">${ph ? `<img src="${esc(ph.url)}" alt="" />` : `<span class="alt-noimg">${ph === null ? tr`Sin foto` : `<span class="spinner" aria-hidden="true"></span>`}</span>`}<b>${esc(c.commonName)}</b><i>${esc(c.species)}</i></button>`;
    }).join("")}</div></section>` : ""}
    ${ratingCard({ kind: "identify", name: top.commonName, input: { place: here().name }, output: { candidates: id.candidates }, photo: id.photo, caseId: id.caseId, rerender: renderWizard })}
    <div class="row"><label class="link-btn">${tr`Hacer otra foto${pick}`}</label><button type="button" class="link-btn" data-action="wiz-id-cancel">${tr`Escribir el nombre`}</button></div>`;
}
// The /identify call: resolves to { isPlant, candidates }, or throws an Error with a message key.
async function callIdentify(photo) {
  const res = await fetch(`${API}/identify`, {
    method: "POST", headers: aiHeaders(), signal: AbortSignal.timeout(70000),
    body: JSON.stringify({ lang: lang(), image: photo.split(",")[1], place: here().name }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 402) { loadMe(); throw new Error("paywall"); }
  if (!res.ok) throw new Error(body.error in AI_ERRORS ? body.error : "ai");
  return body;
}
const identifyErrorText = (err) => err.name === "TimeoutError" ? tr`Ha tardado demasiado.` : (AI_ERRORS[err.message] ?? tr`La IA no está disponible ahora. Prueba otra vez o escribe el nombre.`);
async function identifyFromFile(file) {
  const current = wiz;
  const name = $("wizName")?.elements.name.value.trim();
  if (name) current.name = name;
  const photo = await shrinkPhoto(file).catch(() => null);
  if (!photo) return;
  current.identify = { state: "loading", photo };
  renderWizard();
  try {
    const body = await callIdentify(photo);
    if (!body.isPlant || !body.candidates?.length) current.identify = { state: "none", photo, message: tr`Puedes repetir la foto o escribir el nombre a mano.` };
    else {
      current.identify = { state: "done", photo, candidates: body.candidates, refs: {}, caseId: body.caseId };
      track("plant_identify");
      // Reference photos for the alternatives, as in the alta by name.
      body.candidates.slice(1).forEach((c) => refPhoto(c.species).then((ph) => { if (wiz === current && current.identify) { current.identify.refs[c.species] = ph; if ($("wizName")) renderWizard(); } }));
    }
  } catch (err) {
    current.identify = { state: "error", photo, message: identifyErrorText(err) };
  }
  if (wiz === current && $("wizName")) renderWizard();
}

// ---------- Explorar: look at a plant without adding it ----------
// Name or photo → the care sheet (the Worker's memory makes known plants free) → how it fits this
// garden: climate here, water next to what you have, light per zone, similar plants. «Añadir a mi
// jardín» opens the alta already filled in.
let explore = null;
const recentExplore = () => store.get("mj_explore_recent", []);
function exploreSheet() {
  const e = explore;
  const head = `<div class="sheet-head"><h2>${tr`Explorar`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>`;
  if (!e?.shared && aiOff()) return openSheet(`${head}<p class="ai-status warn">${esc(AI_ERRORS.off)}</p>`);
  if (!e?.shared && !hasAI() && aiOpen !== null) return openSheet(`${head}<p class="ai-status warn">${esc(AI_ERRORS.code)}</p>`);
  if (!e || e.state === "idle") {
    const recent = recentExplore();
    return openSheet(`${head}
      <form id="exploreForm" class="sheet-in" style="padding:0">
        <input name="name" class="big-input" required placeholder="${tr`¿Qué planta estás mirando?`}" autocomplete="off" value="${esc(e?.name ?? "")}" />
        <button class="btn block" type="submit">${tr`Ver si encaja`}</button>
      </form>
      <label class="card id-cta">${ICONS.camera}<div><b>${tr`¿No sabes cómo se llama?`}</b><span class="muted small">${tr`Hazle una foto y la identifico.`}</span></div><input type="file" id="exploreCam" accept="image/*" hidden /></label>
      ${wishlist().length ? `<div class="group-title">${tr`Para decidir`}</div><section class="card list-card">${wishlist().map((w, i) =>
        `<div class="p-row"><button type="button" class="wish-main" data-action="explore-recent" data-w="${i}"><div class="body"><div class="p-name">${esc(w.name)}</div><div class="p-sp">${esc(w.species ?? "")}</div></div><span class="verdict-dot ${w.verdict}">${{ good: tr`Encaja bien`, mid: tr`Con reservas`, bad: tr`No encaja` }[w.verdict]}</span></button><button type="button" class="x" data-action="wish-del" data-i="${i}" aria-label="${tr`Quitar de la lista`}">${ICONS.x}</button></div>`).join("")}</section>` : ""}
      ${recent.length ? `<div class="group-title">${tr`Vistas hace poco`}</div><section class="card list-card">${recent.map((r, i) =>
        `<button type="button" class="p-row" data-action="explore-recent" data-i="${i}"><div class="body"><div class="p-name">${esc(r.name)}</div><div class="p-sp">${esc(r.species ?? "")}</div></div><span class="verdict-dot ${r.verdict}">${{ good: tr`Encaja bien`, mid: tr`Con reservas`, bad: tr`No encaja` }[r.verdict]}</span></button>`).join("")}</section>` : ""}`);
  }
  if (e.state === "loading") return openSheet(`${head}<section class="card"><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${esc(e.step ?? tr`Buscando la planta`)}…</div></section>`);
  if (e.state === "pick") {
    const conf = { alta: tr`Muy probable`, media: tr`Probable`, baja: tr`Poco seguro` };
    return openSheet(`${head}<section class="card species-check"><img src="${esc(e.photo)}" alt="" /><div class="body"><b>${tr`¿Cuál es?`}</b><small>${tr`Elige la que se parezca`}</small></div></section>
      ${e.candidates.map((c, i) => `<button type="button" class="btn block secondary" data-action="explore-pick" data-i="${i}">${esc(c.commonName)} <em>${esc(c.species)}</em> <span class="conf ${c.confidence}">${conf[c.confidence]}</span></button>`).join("")}
      <button type="button" class="link-btn" data-action="explore-again">${tr`Otra planta`}</button>`);
  }
  if (e.state !== "done") {
    return openSheet(`${head}<section class="card"><b>${esc(e.message ?? tr`No se ha podido`)}</b></section><button class="btn block" data-action="explore-again">${tr`Probar otra vez`}</button>`);
  }
  const { care, report, refPhoto: ph } = e;
  const today = localToday();
  const season = seasonOf(today, here().lat);
  const LV = { ok: "check", warn: "alert", no: "x", info: "pin" };
  const hero = e.photo ?? ph?.url;
  const pills = [
    care.frostSensitive || care.minTemp != null ? ["snow", care.frostSensitive ? tr`Sensible a heladas${care.minTemp != null ? ` ${tr`· mín. ${Number(care.minTemp)}°`}` : ""}` : tr`Aguanta hasta ${Number(care.minTemp)}°`] : null,
    [LIGHT_ICON[care.sunSensitive ? "shade" : care.sunNeed ?? "sun"], care.sunSensitive ? tr`Sensible al sol directo` : tr`Pide ${SUN_NEED_LABEL[care.sunNeed ?? "sun"]}`],
    care.plantIn ? [care.plantIn === "suelo" ? "ground" : "pot", PLANT_IN[care.plantIn]] : null,
    care.windSensitive ? ["wind", tr`Teme el viento`] : null,
    care.difficulty ? ["check", DIFFICULTY[care.difficulty]] : null,
  ].filter(Boolean);
  const row = (icon, title, text, level = "info") => `<div class="fit-row"><span class="fit-ic ${level}">${ICONS[icon]}</span><div><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ""}</div></div>`;
  const ICON = { climate: "snow", water: "droplet", sun: "sun", similar: "sprout" };
  const seasons = seasonReadCells(care.seasons, season);
  const shareHead = `<div class="sheet-head"><h2>${e.shared?.demo ? tr`Ejemplo de ficha` : e.shared ? tr`Planta compartida` : tr`Explorar`}</h2><div class="row"><button class="btn small secondary icon-btn" data-action="explore-share" aria-label="${tr`Compartir`}">${ICONS.share}</button><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div></div>`;
  openSheet(`${shareHead}
    ${e.shared?.demo ? `<p class="muted small">${tr`Así se ve la ficha de una planta en Florvia (ejemplo para ${esc(e.shared.place || "Madrid")}). Los cuidados los propone la IA y, en tu jardín, se ajustan a tu zona, a su sol y al tiempo. Pulsa «Añadir» para probarlo con esta planta.`}</p>` : e.shared ? `<p class="muted small">${tr`Alguien te ha enviado esta ficha. Está pensada para ${esc(e.shared.place || tr`otro lugar`)}${e.shared.place && e.shared.place !== here().name ? tr`; tú estás en ${esc(here().name)}, así que el clima puede variar` : ""}. El encaje es con tu jardín.`}</p>` : ""}
    <section class="explore-hero">${hero ? `<img class="hero-photo" src="${esc(hero)}" alt="" />` : ""}
      ${!e.photo && ph ? `<small class="hero-credit">${tr`Foto: ${esc(ph.credit)}`}</small>` : ""}
      <div class="body"><b>${esc(care.commonName || e.name)} <span class="ai-mark">✦</span></b><i>${esc(care.species)}</i></div></section>
    <div class="traits">${pills.map(([icon, label]) => `<span class="trait">${ICONS[icon]}${esc(label)}</span>`).join("")}</div>
    <section class="verdict ${report.verdict}"><b>${esc(report.headline)}</b>
      <div class="vchips">${report.chips.map((c) => `<span class="vchip ${c.level}">${ICONS[LV[c.level]]}${c.label}</span>`).join("")}</div></section>
    <section class="card">${report.rows.map((r) => row(ICON[r.kind], r.title, r.text, r.level)).join("")}</section>
    <section class="card"><div class="sec">${tr`Dónde ponerla`}</div>
      ${(() => {
        if (!allZones().length) return "";
        const pl = e.place;
        return `<div class="place-ai">${pl?.zones ? `<div class="sec start">${tr`Con la IA y tus descripciones`} <span class="ai-mark">✦</span></div>${placeAdviceHtml(pl)}` : ""}
          ${pl?.running ? `<p class="ai-status"><span class="spinner" aria-hidden="true"></span> ${tr`Consultando a la IA…`}</p>` : ""}${pl?.error ? `<p class="ai-status warn">${esc(pl.error)}</p>` : ""}
          ${pl?.running ? "" : `<button type="button" class="btn block secondary" style="margin:10px 0 4px" data-action="explore-place">✦ ${pl?.zones ? tr`Volver a valorar` : tr`Valorar con mis zonas`}</button>${pl?.zones ? "" : placeNudge()}`}</div>`;
      })()}
      ${report.zones.length ? report.zones.map((z) => row(LV[z.level], z.zone, z.text, z.level)).join("") : `<p class="muted small">${tr`Aún no tienes zonas. Cuando añadas plantas y marques el sol de cada zona (en Jardín), te diré dónde encaja.`}</p>`}
      ${care.waterHow ? row("droplet", tr`Cómo regarla`, care.waterHow) : ""}
      ${care.plantIn ? row(care.plantIn === "suelo" ? "ground" : "pot", PLANT_IN[care.plantIn], care.potAdvice) : ""}
      ${care.windSensitive ? row("wind", tr`Mejor al abrigo del viento`, tr`El viento fuerte la daña.`, "warn") : ""}</section>
    <section class="card"><div class="sec">${tr`Cuándo y cómo será`}</div>
      ${care.plantWhen ? `<p class="muted">${esc(care.plantWhen)}</p>` : ""}
      ${monthStrip(care.plantMonths, tr`Mejores meses para plantarla`)}
      ${monthStrip(care.bloomMonths, tr`Floración`, care.bloomWhat)}
      ${care.matureNote ? row("sprout", tr`Tamaño adulto ${SIZE_FINAL[care.matureSize] ?? ""}`.trim(), care.matureNote) : ""}</section>
    <section class="card"><div class="sec">${tr`Riego y abono por estación`}</div>
      <div class="season-read"><span></span><span class="st-h">${tr`Regar cada`}</span><span class="st-h">${tr`Abonar cada`}</span>${seasons}</div>
      ${care.tips?.[season] ? `<div class="n-tip">${ICONS[SEASON_ICON[season]]}<span>${esc(care.tips[season])} <span class="ai-mark">✦</span></span></div>` : ""}</section>
    <div id="exploreCal">${exploreCalendar(e)}</div>
    ${report.similar ? `<section class="card"><div class="sec">${tr`Comparada con tu ${esc(plantLabel(report.similar.plant))}`}</div>${report.similar.lines.map((l) => `<p class="cmp">${esc(l)}</p>`).join("")}</section>` : ""}
    ${care.buyTips?.length ? `<section class="card"><details class="buy-tips"><summary>${tr`Qué mirar al comprarla`}</summary><ul>${care.buyTips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details></section>` : ""}
    ${(care.toxic && care.toxic !== "no") || care.invasive ? `<section class="card">
      ${care.toxic && care.toxic !== "no" ? row("alert", TOXIC_TEXT[care.toxic], care.toxicNote, "warn") : ""}
      ${care.invasive ? row("alert", tr`Puede ser invasora`, tr`Evita que se escape del jardín.`, "warn") : ""}</section>` : ""}
    ${e.shared ? "" : altButtons(care.alternatives, "explore-alt")}
    <p class="muted small">${tr`Es una estimación de la IA, no una garantía. «Añadir» abre el alta ya rellena.`}</p>
    <div class="sheet-actions two-btns"><button class="btn secondary" data-action="wish-toggle" id="wishBtn">${wishLabel(care.species)}</button><button class="btn" data-action="explore-add">${tr`Añadir a mi jardín`}</button></div>`);
}
// `ai`: whether each value («spring.water») is the one the AI proposed, to mark it.
const seasonReadCells = (seasons, now, ai = () => false) => SEASONS.map((k) => `<span class="st-name ${k === now ? "now" : ""}">${ICONS[SEASON_ICON[k]]}${SEASON_LABEL[k]}</span><span class="sr-cell">${Number(seasons[k].water) || 0} d${aiMark(ai(`${k}.water`))}</span><span class="sr-cell">${Number(seasons[k].feed) >= 300 ? tr`1 al año` : Number(seasons[k].feed) ? `${Number(seasons[k].feed)} d` : tr`No`}${aiMark(ai(`${k}.feed`))}</span>`).join("");
// The year calendar of the explored plant (same grid as the plant sheet); it arrives after the rest.
function exploreCalendar(e) {
  if (e.calendar === undefined) return `<section class="card"><div class="sec">${tr`Calendario del año`}</div><div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Preparando el calendario…`}</div></section>`;
  if (!e.calendar) return `<section class="card"><div class="sec">${tr`Calendario del año`}</div><p class="muted small">${tr`No se ha podido preparar ahora. Al añadir la planta se pedirá de nuevo.`}</p></section>`;
  return yearCalendarCard({ seasons: e.care.seasons, yearTasks: e.calendar.tasks }, localToday());
}
// Wishlist («Para decidir»): plants looked at in Explorar and kept for later. Stays on this phone.
const wishlist = () => store.get("mj_wishlist", []);
const wishLabel = (species) => (wishlist().some((w) => w.species === species) ? `${ICONS.bookmark}${tr`Guardada · quitar`}` : `${ICONS.bookmark}${tr`Guardar para después`}`);

async function exploreLookup(query, name = query, photo = null) {
  explore = { state: "loading", name, query, photo, step: tr`Buscando la planta` };
  exploreSheet();
  const current = explore;
  try {
    const care = await requestCare(query, "explore");
    if (explore !== current) return;
    const today = localToday();
    const report = fitReport(care, state.data.plants, zoneSun(), seasonOf(today, here().lat), here().name);
    explore = { state: "done", name, query, photo, care, report, refPhoto: null };
    const rec = { query, name: care.commonName || name, species: care.species, verdict: report.verdict };
    store.set("mj_explore_recent", [rec, ...recentExplore().filter((r) => r.query !== query && r.species !== rec.species)].slice(0, 6));
    track("plant_explore");
    exploreSheet();
    const done = explore;
    refPhoto(care.species).then((ph) => { if (explore === done) { done.refPhoto = ph; if ($("sheet").open && sheet.querySelector('[data-action="explore-add"]')) exploreSheet(); } });
    requestCalendar(care.commonName || name, care.species)
      .then((cal) => { done.calendar = cal; }, () => { done.calendar = null; })
      .then(() => { if (explore === done && $("exploreCal")) $("exploreCal").innerHTML = exploreCalendar(done); });
  } catch (err) {
    if (explore === current) { explore = { state: "error", message: AI_ERRORS[err.message] ?? tr`La IA no está disponible ahora. Prueba otra vez en un rato.` }; exploreSheet(); }
  }
}
async function exploreFromFile(file) {
  const photo = await shrinkPhoto(file).catch(() => null);
  if (!photo) return;
  explore = { state: "loading", photo, step: tr`Mirando la foto` };
  exploreSheet();
  const current = explore;
  try {
    const body = await callIdentify(photo);
    if (explore !== current) return;
    if (!body.isPlant || !body.candidates?.length) explore = { state: "error", message: tr`La foto no me basta para saber qué planta es. Acércate a una hoja o a una flor, con luz natural, o escribe el nombre.` };
    else if (body.candidates.length === 1 || body.candidates[0].confidence === "alta") return exploreLookup(altQuery(body.candidates[0]), body.candidates[0].commonName, photo);
    else explore = { state: "pick", photo, candidates: body.candidates };
  } catch (err) {
    if (explore === current) explore = { state: "error", message: identifyErrorText(err) };
  }
  exploreSheet();
}

// «Zona» = the sun set for its zone in Ajustes.
const SUN_CHOICES = [["", "pin", tr`Zona`], ["sun", "sun", tr`Sol`], ["partial", "cloud", tr`Media`], ["shade", "umbrella", tr`Sombra`]];
const SUN_NEED_CHOICES = [["sun", "sun", tr`Sol`], ["partial", "cloud", tr`Media`], ["shade", "umbrella", tr`Sombra`], ["", null, tr`No lo sé`]]; // «No lo sé» = empty: the AI decides
// Same icons everywhere light is shown (selector, list, sheet).
var LIGHT_ICON = { sun: "sun", partial: "cloud", shade: "umbrella" };
// «Sobre esta planta»: what the AI proposes about the species (the light it likes, sun and frost sensitivity). Most people don't know it,
// so it's shown as a short summary with «Cambiar»; in the edit form the real inputs stay in the form (hidden) so saving reads them as before.
const LIGHT_HINT = tr`<b>Sol:</b> sol directo casi todo el día · <b>Media:</b> luz clara, sin sol fuerte · <b>Sombra:</b> poca luz`;
const SIZE_HINT = tr`El de tu planta hoy, no el que llegará a tener.`;
const SP_SUN_SUB = tr`Actívalo si has visto hojas secas o marrones tras el sol`;
const SP_FROST_SUB = tr`Si no lo sabes, déjalo como está`;
const SIZE_CHOICES = [["small", "sprout", tr`Pequeña`], ["medium", "sprout", tr`Mediana`], ["large", "sprout", tr`Grande`]];
const SIZE_LABEL = { small: tr`Pequeña`, medium: tr`Mediana`, large: tr`Grande` };

function renderWizard() {
  if (!wiz) return;
  const head = (right) => `<div class="sheet-head"><h2>${tr`Nueva planta`}</h2><div class="row"><span class="muted">${tr`${wiz.step} de 2`}</span>${right}</div></div>`;
  if (wiz.step === 1) {
    const hasCode = aiGo();
    openSheet(`
      ${head(`<button class="btn small secondary" data-action="close">${tr`Cancelar`}</button>`)}
      <form id="wizName" class="sheet-in" style="padding:0">
        ${wiz.zoneFixed ? `<p class="n-tip sg-known">${ICONS.pin}<span><b>${tr`Para ${esc(wiz.zone)}`}</b></span></p>` : ""}
        <h3 class="q">${tr`¿Qué planta es?`}</h3>
        <input name="name" class="big-input" required placeholder="${tr`Olivo, limonero, geranio…`}" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" value="${esc(wiz.name)}" />
        <p class="muted">${hasCode ? `<span class="ai-mark">✦</span> ${tr`Con el nombre, la IA propondrá sus cuidados por estación para tu zona.`}` : (aiOff() ? tr`La IA está apagada: rellena los cuidados a mano.` : tr`Activa el asistente IA en Ajustes para que proponga los cuidados.`)}</p>
      </form>
      ${hasCode ? identifyBlock() : ""}
      <div class="sheet-actions">${wiz.identify?.state === "loading"
        ? `<button class="btn block" type="submit" form="wizName" disabled aria-busy="true"><span class="spinner" aria-hidden="true"></span> ${tr`Mirando la foto…`}</button>`
        : `<button class="btn block" type="submit" form="wizName">${tr`Siguiente`}</button>`}</div>`);
    setTimeout(() => $("wizName")?.elements.name.focus(), 50);
    return;
  }
  const zones = [...new Set([...state.data.plants.map((p) => p.zone), wiz.zone].filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  // Indoors or out: until the AI's sheet says it (or the person chose), a guess from the name (ficus, monstera… → dentro de casa).
  if (!wiz.touched.indoor && wiz.ai !== "done") wiz.indoor = indoorGuess({ name: wiz.name, species: wiz.species, group: wiz.group });
  // While the AI is answering, the fields it fills (and Guardar) wait; the place choices stay free.
  const busy = wiz.ai === "loading";
  const lock = busy ? "disabled" : "";
  // Two mutually exclusive options → one segmented control per question.
  const segmented = (key, label, options, hint = "") => `
    <div class="seg-label" id="seg-${key}">${label}</div>
    <div class="seg" role="radiogroup" aria-labelledby="seg-${key}">
      ${options.map(([value, icon, text]) => `<button type="button" role="radio" aria-checked="${wiz[key] === value}" data-action="wiz-set" data-key="${key}" data-value="${value}">${ICONS[icon] ?? ""}${text}</button>`).join("")}
    </div>${hint ? `<div class="seg-hint">${hint}</div>` : ""}`;
  const aiLine = {
    loading: `<span class="ai-step"><span class="spinner" aria-hidden="true"></span><span id="wizAiStep">${AI_STEPS[wiz.aiStep ?? 0]}</span>…</span>`,
    done: `<span class="muted">${esc(wiz.species || tr`Especie sin identificar`)}</span><span class="ai-pill">${tr`✦ Rellenado con IA · revisa los datos`}</span>`,
    error: `<span class="muted">${esc(wiz.aiError)}</span>`,
    notplant: `<span class="ai-warn">${tr`«${esc(wiz.name)}» no parece una planta.`}</span><span class="muted small">${esc(wiz.aiError.replace(/^No parece el nombre de una planta\. /, ""))}</span>
      <button type="button" class="btn small secondary" data-action="wiz-back" style="align-self:flex-start;margin-top:6px">${tr`Cambiar el nombre`}</button>`,
    idle: `<span class="muted">${tr`Cuidados a mano: ajústalos abajo.`}</span>`,
  }[wiz.ai];
  openSheet(`
    ${head(`<button class="btn small secondary" data-action="wiz-back">${tr`Atrás`}</button>`)}
    <section class="card ai-card ${wiz.ai} ${wiz.ai === "loading" || wiz.ai === "done" ? "ai-halo" : ""}" id="wizStep2">
      ${draftPhoto ? `<img class="thumb" src="${draftPhoto}" alt="" />` : `<span class="thumb placeholder">${ICONS.sprout}</span>`}
      <div class="body"><div class="name">${esc(wiz.name)}</div>${aiLine}</div>
    </section>
    ${wiz.ai === "done" ? speciesCheck() : ""}
    ${wiz.care?.confidence === "baja" ? `<p class="ai-status warn">${tr`⚠️ La IA no está segura de qué planta es. Revisa los días o vuelve atrás y prueba con otro nombre.`}</p>` : ""}
    <section class="card care-block">
      <h3>${tr`Cuidados${wiz.ai === "done" ? ` ${tr`propuestos`} <span class="ai-mark">✦</span>` : ""}`}</h3>
      ${seasonTable(wiz.seasons, { busy, aiCells: wiz.ai === "done" ? new Set(ALL_CELLS.filter((c) => !wiz.touched[c])) : undefined })}
      ${wiz.ai === "done" ? tipsList(wiz.tips) : ""}
      ${wiz.ai === "done" && wiz.notes ? `
      <div class="ai-notes ${wiz.notesOpen ? "open" : ""}">
        <p>${esc(wiz.notes)}</p>
        <button type="button" class="more" data-action="wiz-notes" aria-expanded="${Boolean(wiz.notesOpen)}">${wiz.notesOpen ? tr`Ver menos` : tr`Ver más`}</button>
      </div>` : ""}
    </section>
    <section class="card wiz-place"><div class="sec">${tr`Su sitio`} <span class="meta">${store.get("mj_last_place", null) ? tr`como la última que añadiste` : tr`lo puedes cambiar después`}</span></div>
    ${wiz.zoneFixed ? `<p class="n-tip sg-known">${ICONS.pin}<span><b>${tr`En ${esc(wiz.zone)}`}</b> <button type="button" class="link-btn" data-action="wiz-zone-change">${tr`Cambiar`}</button></span></p>` : `<h3 class="q">${tr`¿Dónde está?`}</h3>
    <div class="chips">
      ${zones.map((z) => `<button type="button" class="chip ${!wiz.newZone && wiz.zone === z ? "on" : ""}" data-action="wiz-zone" data-zone="${esc(z)}">${esc(z)}</button>`).join("")}
      <button type="button" class="chip ${wiz.newZone ? "on" : ""}" data-action="wiz-new-zone">${tr`+ Nueva zona`}</button>
    </div>
    ${wiz.newZone ? `<input id="wizZone" class="big-input" placeholder="${tr`Terraza sur, jardín delantero…`}" autocomplete="off" value="${esc(wiz.zone)}" />` : ""}`}
    ${segmented("indoor", tr`¿Dónde vive?`, [[false, "sun", tr`Fuera`], [true, "home", tr`Dentro de casa`]], wiz.indoor ? tr`Dentro de casa no le avisamos de heladas, calor, viento ni lluvia.` : "")}
    ${segmented("inPot", tr`Plantada en`, [[true, "pot", tr`Maceta`], [false, "ground", tr`Suelo`]])}
    ${wiz.indoor ? "" : segmented("rainReaches", tr`La lluvia`, [[true, "rain", tr`Le llega`], [false, "umbrella", tr`A cubierto`]])}
    ${segmented("sun", tr`Sol que recibe`, SUN_CHOICES, tr`El sol que le da el sitio donde está.`)}
    </section>
    <details class="card wiz-opt" id="wizOpt" ${wiz.optOpen ? "open" : ""}><summary><span class="pf-t"><span>${tr`Más detalles`} <span class="muted small">${tr`· opcional`}</span></span><span class="chev">${ICONS.chevron}</span></span>
      <span class="pf-prev">${tr`Nombre propio, tamaño, luz y frío que aguanta, riego automático y foto.`}</span></summary>
    <div class="wiz-opt-in">
    <h3 class="q">${tr`Nombre propio`} <span class="muted small">${tr`(opcional)`}</span></h3>
    <input id="wizNick" class="big-input" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="${tr`Para distinguirla: «${esc(wiz.name)} del patio»…`}" autocomplete="off" value="${esc(wiz.nick ?? "")}" />
    ${segmented("size", tr`Tamaño que tiene ahora`, SIZE_CHOICES, SIZE_HINT)}
    <h3 class="q">${tr`Sobre esta planta ${wiz.ai === "done" ? `<span class="ai-pill sp-pill">${tr`✦ propuesto por la IA`}</span>` : ""}`}</h3>
    <section class="card sp-card">
      ${wiz.spOpen ? `<div class="sp-edit-open">
        ${segmented("sunNeed", tr`¿Cuánta luz le gusta?`, SUN_NEED_CHOICES, LIGHT_HINT)}
        <button type="button" class="switch-row" role="switch" aria-checked="${wiz.sunSensitive && !busy}" data-action="wiz-set" data-key="sunSensitive" ${lock}>
          <span>${ICONS.sun}<span>${tr`Se le queman las hojas con el sol fuerte`}<small class="sub">${SP_SUN_SUB}</small></span></span><span class="switch" aria-hidden="true"></span>
        </button>
        <button type="button" class="switch-row" role="switch" aria-checked="${wiz.frostSensitive && !busy}" data-action="wiz-set" data-key="frostSensitive" ${lock}>
          <span>${ICONS.snow}<span>${tr`Sensible a las heladas`}<small class="sub">${SP_FROST_SUB}</small></span></span><span class="switch" aria-hidden="true"></span>
        </button>
        <button type="button" class="btn small secondary sp-done" data-action="wiz-sp-toggle">${tr`Hecho`}</button>
      </div>` : busy ? `<p class="muted small" style="margin:0">${tr`La IA está mirando qué luz le gusta y si aguanta el frío…`}</p>`
      : wiz.ai === "done" || wiz.sunNeed || wiz.sunSensitive || wiz.frostSensitive ? `${speciesFacts(wiz)}
        <p class="muted small">${tr`No hace falta tocarlo. Si no lo sabes, déjalo así.`}</p>
        <button type="button" class="btn small secondary" data-action="wiz-sp-toggle">${tr`Cambiar`}</button>`
      : `<b>${tr`Aún no tenemos estos datos.`}</b>
        <p class="muted small">${tr`Ponlos tú si los sabes, o déjalos así: la IA los propondrá cuando pueda.`}</p>
        <button type="button" class="btn small secondary" data-action="wiz-sp-toggle">${tr`Rellenar a mano`}</button>`}
    </section>
    <button type="button" class="switch-row" role="switch" aria-checked="${wiz.autoWater}" data-action="wiz-set" data-key="autoWater">
      <span>${ICONS.drip}${tr`Riego automático`}</span><span class="switch" aria-hidden="true"></span>
    </button>
    <h3 class="q">${tr`Foto de tu planta`} <span class="muted small">${tr`(opcional)`}</span></h3>
    <div class="photo-pick"><span id="photoPreview">${draftPhoto ? `<img class="thumb" src="${draftPhoto}" alt="" />` : `<span class="thumb placeholder">${ICONS.camera}</span>`}</span>
      <div style="display:grid;gap:8px;min-width:0">
        <span class="muted small">${draftPhoto && wiz.photoFromId ? tr`Es la foto con la que la reconociste.` : tr`Para encontrarla de un vistazo en tu lista.`}</span>
        <div class="row" style="gap:8px"><label class="btn small secondary">${draftPhoto ? tr`Cambiar foto` : tr`Añadir foto`}<input type="file" id="photoInput" accept="image/*" hidden /></label>${draftPhoto ? `<button type="button" class="btn small secondary" data-action="wiz-photo-remove">${tr`Quitar`}</button>` : ""}</div>
      </div></div>
    </div></details>
    ${wiz.ai === "done" && wiz.care ? ratingCard({ kind: "care", name: wiz.name, input: { name: wiz.name, place: here().name }, output: wiz.care, caseId: wiz.care.caseId, rerender: renderWizard }) : ""}
    <div class="sheet-actions">${busy
      ? `<button class="btn block" data-action="wiz-save" disabled aria-busy="true"><span class="spinner" aria-hidden="true"></span> ${wiz.autoAdd ? tr`Preparando su ficha para añadirla…` : tr`Esperando a la IA…`}</button>`
      : `<button class="btn block" data-action="wiz-save">${ICONS.plus}${tr`Añadir a mi jardín`}</button>`}</div>`);
  if (wiz.newZone) setTimeout(() => $("wizZone")?.focus(), 50);
}

// What the AI card says while waiting: it advances every couple of seconds.
const AI_STEPS = [tr`Identificando la planta`, tr`Calculando el riego por estación`, tr`Revisando el abonado`, tr`Escribiendo consejos`];

// Fills the alta from a care sheet (the AI's, or one that came with a shared plant), keeping what the user touched.
function applyCareToWizard(current, care) {
  current.care = care;
  current.ai = "done";
  current.species = care.species;
  for (const k of SEASONS) for (const kind of ["water", "feed"]) {
    if (!current.touched[`${k}.${kind}`]) current.seasons[k][kind] = care.seasons[k][kind];
  }
  if (!current.touched.frostSensitive) current.frostSensitive = care.frostSensitive;
  if (!current.touched.sunNeed) current.sunNeed = care.sunNeed ?? "";
  if (!current.touched.sunSensitive) current.sunSensitive = Boolean(care.sunSensitive);
  current.group = care.knowledge ? String(care.knowledge).split("@")[0] : current.group;
  if (!current.touched.indoor) current.indoor = care.indoor === true || indoorGuess({ name: current.name, species: care.species, group: current.group });
  current.notes = care.notes;
  current.tips = care.tips;
  current.feedTypes = care.feedTypes;
}

async function wizLookup() {
  const current = wiz;
  current.ai = "loading";
  current.aiStep = 0;
  renderWizard();
  const ticker = setInterval(() => {
    current.aiStep = Math.min(current.aiStep + 1, AI_STEPS.length - 1);
    const el = $("wizAiStep");
    if (el && wiz === current) el.textContent = AI_STEPS[current.aiStep];
  }, 2200);
  try {
    const care = await requestCare(current.query ?? current.name);
    applyCareToWizard(current, care);
    if (!current.sheetSeen) { current.sheetSeen = true; track("add_sheet"); }
    current.refPhoto = null;
    current.checked = false;
    refPhoto(care.species).then((ph) => { current.refPhoto = ph; if (wiz === current && $("wizStep2")) renderWizard(); });

  } catch (err) {
    current.ai = err.message === "not_plant" ? "notplant" : "error";
    current.aiError = aiErrorText(err.message);
  }
  clearInterval(ticker);
  // From a photo the person already said «Sí, es esta»: save it now (not when the AI is unsure or failed).
  if (wiz === current && current.autoAdd && current.ai === "done" && current.care?.confidence !== "baja" && $("wizStep2")) {
    current.checked = true;
    current.refPhoto = await Promise.race([refPhoto(current.species), new Promise((r) => setTimeout(() => r(null), 2500))]);
    if (wiz === current) return wizSave(true);
  }
  // Redraw only if this draft's step 2 is still what the sheet shows.
  if (wiz === current && $("wizStep2")) renderWizard();
}

// Plant just added straight from the photo (banner with «Deshacer» in its sheet), and the plant to mention when asking to install.
let justAdded = null;
let installAskFor = null;
// A finished alta → the plant that is saved (also for the ones added from the chat).
function plantFrom(w, photo) {
  const zone = w.zone.trim();
  const plant = {
    id: uid(), created: localToday(), name: w.name, nick: (w.nick ?? "").trim(), species: w.species, zone, refPhoto: w.refPhoto ?? undefined,
    seasons: w.seasons, rainReaches: w.rainReaches && !w.indoor, inPot: w.inPot,
    indoor: Boolean(w.indoor), ...(w.group ? { group: w.group } : {}),
    frostSensitive: w.frostSensitive, autoWater: w.autoWater, notes: w.notes, tips: w.tips, feedTypes: w.feedTypes, photo,
  };
  if (w.ai === "done" && w.care) { plant.ai = aiSnapshot(w.care); plant.minTemp = w.care.minTemp ?? null; plant.info = infoFields(w.care); }
  if (w.sunNeed || w.sunSensitive) { plant.sunNeed = w.sunNeed || "partial"; plant.sunSensitive = w.sunSensitive; }
  plant.sun = w.sun || "";
  plant.size = w.size || "";
  // With the AI, the calendar (version 4) arrives in the background; by hand, nothing to fetch.
  plant.careVersion = w.ai === "done" ? 3 : CARE_VERSION;
  withCurrentIntervals(plant);
  return plant;
}
function wizSave(auto = false) {
  if (wiz.ai === "loading") return;
  wiz.nick = $("wizNick")?.value ?? wiz.nick;
  wiz.zone = $("wizZone")?.value ?? wiz.zone;
  const current = wiz;
  if (askEmail(wiz.name, () => {
    wiz = current;
    if (plantLimitHit()) { saveDraft(wiz); wiz = null; render(); return premiumSheet("plants"); } // the garden that came back was full
    wizSave(auto);
  }, () => { saveDraft(current); wiz = null; })) return;
  track(`${wiz.ai === "done" ? "plant_add_ai" : "plant_add_manual"}|${String(wiz.name ?? "").slice(0, 60).replace(/\|/g, " ")}`);
  const zone = wiz.zone.trim();
  const plant = plantFrom(wiz, draftPhoto);
  store.set("mj_last_place", { zone, inPot: wiz.inPot, rainReaches: wiz.rainReaches });
  // A plant that came shared brings its calendar: no need to ask the AI for it.
  const sharedCal = wiz.sharedCalendar?.tasks?.length ? wiz.sharedCalendar : null;
  if (sharedCal) { applyCalendar(plant, sharedCal); plant.careVersion = CARE_VERSION; }
  state.data.plants.push(plant);
  save();
  render();
  const askCalendar = wiz.ai === "done" && !sharedCal;
  wiz = null;
  justAdded = { id: plant.id, at: Date.now(), auto };
  if (auto) track("add_auto");
  // First plant on this phone, in a browser tab: when its sheet closes, ask to install (once).
  if (state.data.plants.length === 1 && !isStandalone() && osName() !== "other" && !store.get("mj_install_asked", false)) {
    store.set("mj_install_asked", true);
    installAskFor = { name: plant.name, id: plant.id };
  }
  plantSheet(plant.id);
  if (askCalendar) fetchCalendarFor(plant.id);
}

// Saving the access code checks it against the backend so the user sees at once whether it works.
let codeStatus = null;
async function saveCode(code) {
  store.set("mj_ai_code", code);
  if (!code) { codeStatus = { kind: "warn", text: tr`Escribe o pega el código antes de guardar.` }; return render(); }
  codeStatus = { kind: "", text: tr`Comprobando…` };
  render();
  try {
    const res = await fetch(`${API}/check`, { headers: { "X-Access-Code": code } });
    codeStatus = res.ok
      ? { kind: "ok", text: tr`Código correcto. La IA ya puede proponer los cuidados de tus plantas.` }
      : { kind: "warn", text: tr`Código incorrecto. Revisa que esté completo, sin espacios.` };
  } catch {
    codeStatus = { kind: "warn", text: tr`Guardado, pero no se ha podido comprobar: sin conexión.` };
  }
  render();
}

// ---------- Actions ----------
function addLog(plantId, type, note = "") {
  state.data.log.push({ id: uid(), plantId, type, date: localToday(), time: new Date().toTimeString().slice(0, 5), note });
  save();
}

const actions = {
  "new-plant": (d) => newPlantWizard(d.zone),
  "wiz-back": () => { wiz.step = 1; renderWizard(); },
  "wiz-photo-remove": () => { wiz.nick = $("wizNick")?.value ?? wiz.nick; if ($("wizZone")) wiz.zone = $("wizZone").value; draftPhoto = null; wiz.photoFromId = false; renderWizard(); },
  "wiz-alt": (d) => { wiz.nick = $("wizNick")?.value ?? wiz.nick; wiz.query = altQuery(wiz.care.alternatives[+d.i]); wiz.showAlts = false; wizLookup(); },
  "wiz-id-cancel": () => { wiz.identify = null; renderWizard(); },
  "wiz-id-pick": (d) => {
    const id = wiz.identify;
    const c = id?.candidates?.[+d.i];
    if (!c) return;
    draftPhoto = id.photo;
    // «Sí, es esta» is already the yes: once its sheet arrives the plant is saved with the usual place, and can be undone (#68).
    Object.assign(wiz, { photoFromId: true, name: c.commonName, query: altQuery(c), identify: null, care: null, step: 2, autoAdd: true });
    if (aiGo()) wizLookup(); else renderWizard();
  },
  "wiz-species-ok": () => { wiz.nick = $("wizNick")?.value ?? wiz.nick; wiz.checked = true; wiz.showAlts = false; renderWizard(); },
  "wiz-species-no": () => {
    wiz.nick = $("wizNick")?.value ?? wiz.nick;
    if (!wiz.care?.alternatives?.length) return actions["wiz-back"]();
    wiz.showAlts = true;
    renderWizard();
    wiz.care.alternatives.forEach((a, i) => refPhoto(a.species).then((ph) => { (wiz.altPhotos ??= {})[i] = ph; if ($("wizStep2")) renderWizard(); }));
  },
  "dup-plant": (d) => (plantLimitHit() ? premiumSheet("plants") : dupSheet(d.id)),
  "dup-save": (d) => {
    const src = plantById(d.id);
    if (!src) return;
    const copy = structuredClone(src);
    Object.assign(copy, { id: uid(), created: localToday(), nick: $("dupNick").value.trim(), zone: $("dupZone").value.trim() });
    forgetSpot(copy); // the copy is another plant: it has its own place
    if (!$("dupPhoto").checked) delete copy.photo;
    const add = () => {
      if (plantLimitHit()) return premiumSheet("plants");
      state.data.plants.push(copy);
      track("plant_duplicate");
      save();
      render();
      plantSheet(copy.id);
    };
    if (!askEmail(plantLabel(copy), add)) add();
  },
  "wiz-zone": (d) => { wiz.zone = d.zone; wiz.newZone = false; renderWizard(); },
  "wiz-zone-change": () => { wiz.zoneFixed = false; renderWizard(); },
  "wiz-new-zone": () => { wiz.newZone = true; wiz.zone = ""; renderWizard(); },
  "wiz-set": (d) => {
    wiz[d.key] = ["sun", "size", "sunNeed"].includes(d.key) ? d.value : ["frostSensitive", "autoWater", "sunSensitive"].includes(d.key) ? !wiz[d.key] : d.value === "true";
    if (d.key === "sunNeed" && d.value === "") delete wiz.touched.sunNeed; // «No lo sé»: the AI may still fill it
    else wiz.touched[d.key] = true;
    renderWizard();
  },
  "wiz-sp-toggle": () => { wiz.spOpen = !wiz.spOpen; renderWizard(); },
  "wiz-save": () => wizSave(),
  "wiz-notes": () => { wiz.notesOpen = !wiz.notesOpen; renderWizard(); },
  "edit-plant": (d) => plantForm(d.id),
  "plant-refresh": (d) => refreshPlantAi(d.id),
  "open-premium": () => premiumSheet(""),
  "premium-intent": (d) => premiumIntent(d.c),
  "premium-buy": (d) => premiumBuy(d.c),
  "premium-portal": () => premiumPortal(),
  "apple-buy": (d) => appleRun(d.c),
  "apple-restore": () => appleRun("restore"),
  "apple-retry": () => loadStore(true),
  "apple-manage": () => { location.href = "https://apps.apple.com/account/subscriptions"; }, // iOS opens it in the App Store
  "open-feedback": () => { fb = null; feedbackSheet(); },
  "fb-type": (d) => { fbRead(); fb.type = d.t; fb.state = "idle"; feedbackSheet(); },
  "fb-send": () => feedbackSend(),
  "plant-place-ask": (d) => askPlantPlace(d.id),
  "pf-photo": () => { plantUi.big = !plantUi.big; plantSheet(plantUi.id); },
  "pf-tab": (d) => { plantUi.tab = d.tab; plantSheet(plantUi.id); },
  "pf-log": () => { plantUi.logAll = true; plantSheet(plantUi.id); },
  "pf-month": () => { plantUi.monthAll = !plantUi.monthAll; plantSheet(plantUi.id); },
  "diag-open": (d) => { diag = { id: d.id, symptoms: [], note: "", photo: null, state: "idle", saved: false }; if (!me) loadMe(); diagSheet(); },
  "dg-sym": (d) => { diagRead(); diag.symptoms = diag.symptoms.includes(d.k) ? diag.symptoms.filter((x) => x !== d.k) : [...diag.symptoms, d.k]; diagSheet(); },
  "dg-nophoto": () => { diagRead(); diag.photo = null; diagSheet(); },
  "check-update": () => { if (updateCheck.state === "new") location.reload(); else checkUpdate(); },
  "dg-go": () => diagGo(),
  "dg-back": () => { diag.state = "idle"; diag.res = null; diag.saved = false; diagSheet(); },
  "dg-dropphoto": () => { diag.photo = null; diag.state = "idle"; diag.res = null; diag.saved = false; diagSheet(); setTimeout(() => $("dgNote")?.focus(), 60); },
  "dg-save": () => {
    const r = diag?.res;
    if (!r?.causes?.length || diag.saved) return;
    addLog(diag.id, "note", tr`Diagnóstico IA: ${r.causes[0].title}${r.causes[0].action ? ` — ${r.causes[0].action}` : ""}`.slice(0, 280));
    diag.saved = true;
    diagSheet();
  },
  "place-plants": () => openTerrace(),
  "suggest-open": (d) => suggestOpen(d.zone),
  "sg-zone": (d) => { suggestRead(); suggest.zone = d.other ? null : d.zone; suggest.state = "idle"; suggestSheet(); },
  "sg-sun": (d) => { suggestRead(); suggest.siteSun = suggest.siteSun === d.sun ? "" : d.sun; suggestSheet(); },
  "sg-pref": (d) => { suggestRead(); suggest.prefs = suggest.prefs.includes(d.p) ? suggest.prefs.filter((x) => x !== d.p) : [...suggest.prefs, d.p]; suggestSheet(); },
  "sg-go": () => suggestGo(),
  "sg-back": () => { suggest.state = "idle"; suggestSheet(); },
  "sg-open": (d) => { const p = suggest?.res?.picks?.[+d.i]; if (p) exploreLookup(p.species, p.commonName); },
  "explore-place": () => askExplorePlace(),
  "open-plant": (d, el) => { if (!confirmDiscard()) return; if (!el?.closest("#sheet")) plantUi.tab = "now"; plantSheet(d.id); },
  close: leaveSheet,
  "retry-weather": loadWeather,
  "open-place": (d) => { placeFrom = d.from ?? ""; placeSheet(); },
  "keep-madrid": (d) => { placeFrom = d.from ?? ""; setLoc({ ...DEFAULT_LOC }); },
  "coords-save": () => {
    const c = parseCoords($("placeCoords").value);
    if (!c) { const e = $("placeCoordsErr"); e.textContent = tr`No entiendo esas coordenadas. Escribe latitud y longitud, por ejemplo 36.7213, -4.4214.`; e.hidden = false; return; }
    setLoc({ name: $("placeCoordName").value.trim().slice(0, 40) || `${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}`, ...c });
  },
  "open-light": (d) => {
    const form = $("zoneForm");
    try {
      const draft = form ? Object.fromEntries(new FormData(form)) : null;
      sessionStorage.setItem("mj_light", JSON.stringify({ zone: d.zone, draft, loc: state.loc, from: state.tab, plant: d.plantId }));
    } catch {
      if (form) return toast(tr`Guarda la zona y abre el mapa desde ella.`);
    }
    openTerrace();
  },
  "zone-open": (d) => zoneSheet(d.zone ?? "", d.part),
  "zone-page": (d) => { state.zone = d.zone ?? ""; render(); scrollTo(0, 0); },
  "zone-close": () => { state.zone = null; render(); scrollTo(0, 0); },
  "garden-view": (d) => { store.set("mj_garden_view", d.view); render(); },
  "map-zone": (d) => { store.set(MAP_ZONES, [d.zone]); adoptMapSun(); render(); },
  "map-zone-toggle": (d, el) => {
    const on = mapZones();
    store.set(MAP_ZONES, on.includes(d.zone) ? on.filter((z) => z !== d.zone) : [...on, d.zone]);
    adoptMapSun();
    render();
    el.setAttribute("aria-checked", String(mapZones().includes(d.zone)));
  },
  "welcome-install": () => installSheet(),
  "indoor-set": (d) => {
    const p = plantById(d.id);
    if (!p) return;
    p.indoor = d.v === "1";
    if (p.indoor) p.rainReaches = false;
    save(); render(); plantSheet(p.id);
  },
  "scan-dismiss": () => { store.set("mj_scan_off", true); render(); },
  "keep-dismiss": () => { store.set("mj_keep_off", Date.now()); track("keep_dismiss"); render(); },
  "install-prompt": async () => { const e = installEvt; if (!e) return; installEvt = null; e.prompt(); await e.userChoice.catch(() => null); closeSheet(); },
  "install-later": (d) => { track("install_later"); if (d.id && plantById(d.id)) plantSheet(d.id); else closeSheet(); },
  "handoff-open": () => { handoffUi.open = true; render(); setTimeout(() => $("handoffCode")?.focus(), 50); },
  "handoff-claim": handoffClaim,
  "draft-resume": () => {
    const d = store.get(DRAFT, null);
    if (!d?.wiz) return render();
    if (plantLimitHit()) return premiumSheet("plants");
    localStorage.removeItem(DRAFT);
    track("add_draft_resume");
    wiz = d.wiz;
    draftPhoto = d.photo ?? null;
    renderWizard();
  },
  "draft-discard": () => { localStorage.removeItem(DRAFT); track("add_draft_discard"); render(); },
  "added-undo": (d) => {
    const p = plantById(d.id);
    if (!p) return closeSheet();
    state.data.plants = state.data.plants.filter((x) => x.id !== d.id);
    state.data.log = state.data.log.filter((e) => e.plantId !== d.id);
    justAdded = null;
    installAskFor = null;
    track("add_undo");
    save(); closeSheet(); render();
    toast(tr`${plantLabel(p)} quitada`);
  },
  "open-ai": () => aiSheet(),
  "open-lang": () => langSheet(),
  "lang-set": async (d) => {
    if (d.lang === lang()) return closeSheet();
    localStorage.setItem("mj_lang", d.lang);
    // The daily reminder is written by the server: it has to know too.
    if (store.get("mj_push", false)) await withLang(d.lang, () => (isNative ? subscribeApns() : subscribePush())).catch(() => {});
    location.reload();
  },
  "ai-accept": () => { store.set("mj_ai_ok", true); store.set("mj_ai_off", false); store.set("mj_ai_asked", true); closeSheet(); render(); },
  "ai-decline": () => { store.set("mj_ai_asked", true); closeSheet(); render(); },
  "ai-toggle": () => { if (aiNeedsOk()) return aiConsentSheet(); store.set("mj_ai_off", !aiOff()); render(); },
  "open-upgrades": () => upgradesSheet(),
  noop: () => {},
  "chat-plant": (d) => {
    if (!confirmDiscard()) return;
    closeSheet();
    chat.focus = d.id;
    state.tab = "chat";
    track("chat_open");
    render(); chatBottom(); $("chatText").focus();
  },
  "chat-unfocus": () => { chat.focus = ""; render(); },
  "chat-example": (d, el) => chatSend(el.dataset.q),
  "chat-retry": () => chatSend(null),
  "chat-new": () => { if (!confirm(tr`¿Empezar un chat nuevo? Este se borra.`)) return; chat.messages = []; chat.run += 1; chat.busy = false; chat.error = ""; chat.focus = ""; chatSave(); render(); },
  "chat-nophoto": () => { chat.photo = null; chatBar(); },
  "chat-accept": () => { store.set("mj_chat_ok", true); if (isNative) store.set("mj_ai_ok", true); store.set("mj_ai_asked", true); closeSheet(); render(); const next = chat.after; chat.after = null; next?.(); },
  "chat-do": (d) => chatDo(+d.m, +d.i),
  "chat-no": (d) => { const a = chat.messages[+d.m]?.actions?.[+d.i]; if (a && a.state !== "done" && a.state !== "saving") { a.state = "no"; chatSave(); render(); } },
  log: (d) => {
    let note = "";
    if (d.type === "note" || d.type === "treat") {
      note = prompt(d.type === "note" ? tr`Nota` : tr`¿Qué tratamiento? (opcional)`) ?? null;
      if (note === null || (d.type === "note" && !note.trim())) return;
    }
    addLog(d.id, d.type, note.trim());
    if (d.reopen) plantUi.flash = { type: d.type, at: Date.now() };
    if (d.type === "water") track("water_done");
    if (d.type === "feed") track("feed_done");
    render();
    if (d.reopen) plantSheet(d.id);
  },
  "water-all": () => {
    const due = todayTasks().tasks.filter((t) => t.type === "water");
    if (!due.length) return;
    const date = localToday(), time = new Date().toTimeString().slice(0, 5);
    const added = due.map((t) => ({ id: uid(), plantId: t.plant.id, type: "water", date, time, note: "" }));
    state.data.log.push(...added);
    wateredAll = { date, ids: added.map((e) => e.id) };
    save();
    track("water_done");
    render();
  },
  "water-all-undo": () => {
    const ids = new Set(wateredAll?.ids);
    wateredAll = null;
    state.data.log = state.data.log.filter((e) => !ids.has(e.id));
    save();
    render();
  },
  "undo-log": (d) => { state.data.log = state.data.log.filter((e) => e.id !== d.log); save(); render(); },
  "task-toggle": (d) => {
    if (d.refs) return toggleTasks(d.refs.split(","));
    const p = plantById(d.id);
    const task = p?.yearTasks?.[+d.i];
    if (!task) return;
    const ref = `${p.id}:${d.i}`;
    const w = taskWindow(task.months, localToday());
    const doneLogs = state.data.log.filter((e) => e.type === "task" && e.ref === ref && w && e.date >= w.start);
    if (doneLogs.length) state.data.log = state.data.log.filter((e) => !doneLogs.includes(e));
    else { state.data.log.push({ id: uid(), plantId: p.id, type: "task", ref, date: localToday(), time: new Date().toTimeString().slice(0, 5), note: task.title }); track("task_done"); }
    save();
    render();
    if (d.reopen) plantSheet(p.id);
  },
  "zone-sun": (d) => {
    const z = { ...zoneSun() };
    if (z[d.zone] === d.sun) delete z[d.zone]; else z[d.zone] = d.sun;
    state.data.zoneSun = z;
    save();
    render();
    // Inside the zone sheet only the buttons change, so what is being typed there isn't lost.
    const form = $("zoneForm");
    if (form && form.dataset.zone === d.zone) form.querySelectorAll('[data-action="zone-sun"]').forEach((b) => b.setAttribute("aria-checked", String(z[d.zone] === b.dataset.sun)));
  },
  "zone-auto": (d) => {
    const paused = pausedZones().includes(d.zone);
    state.data.pausedZones = paused ? pausedZones().filter((z) => z !== d.zone) : [...pausedZones(), d.zone];
    save();
    render();
    const form = $("zoneForm");
    if (form && form.dataset.zone === d.zone) form.querySelector('[data-action="zone-auto"]')?.setAttribute("aria-checked", String(!pausedZones().includes(d.zone)));
  },
  "task-skip": (d) => {
    const p = plantById(d.id);
    const task = p?.yearTasks?.[+d.i];
    if (!task || !confirm(tr`¿Quitar «${task.title}» de ${plantLabel(p)}? No volverá a aparecer (puedes recuperarla en su ficha, en el calendario del año).`)) return;
    task.off = true;
    p.skippedTasks = [...(p.skippedTasks ?? []), task.title];
    save();
    render();
    if (d.reopen) plantSheet(p.id);
  },
  "task-restore": (d) => {
    const p = plantById(d.id);
    if (!p) return;
    for (const t of p.yearTasks ?? []) delete t.off;
    p.skippedTasks = [];
    save();
    render();
    plantSheet(p.id);
  },
  "open-sync": () => { mail = null; syncSheet(); },
  "garden-back": () => (emailMode === "off" ? syncSheet() : openEmail("back")),
  "email-open": () => (myEmail() ? emailInfoSheet() : openEmail("add")),
  "email-new": () => openEmail("add"),
  "email-card-off": () => { store.set("mj_email_off", Date.now()); render(); },
  "email-again": () => (mail ? sendCode(mail.email) : undefined),
  "email-change": () => { if (mail) { Object.assign(mail, { step: "email", error: "" }); mailSheet(); } },
  "email-skip": () => { const m = mail; if (!m) return; store.set("mj_email_skip", true); mail = null; m.resume?.(); },
  "email-join": (d) => joinSheet(d.key),
  "email-link": async (d) => {
    openSheet(`<div class="ai-step"><span class="spinner" aria-hidden="true"></span>${tr`Abriendo tu jardín…`}</div>`, "email");
    try { await emailProven(await mailPost("/email/verify", { token: d.token, key: syncKey() ?? newKey() }), { why: "back" }); }
    catch (err) {
      if (!err.message.startsWith("api:")) { linkSheet(d.token); return toast(NO_NET); }
      openEmail("back");
      mail.error = tr`Ese enlace ya no vale: dura 10 minutos y sirve una vez. Pide un código nuevo.`;
      mailSheet();
    }
  },
  "open-push": () => pushSheet(),
  "push-no": () => { store.set("mj_push_no", { n: store.get("mj_push_no", { n: 0 }).n + 1, at: Date.now() }); render(); },
  "push-on": async () => {
    if (!state.loc) return pushSheet();
    pushSheet(tr`Activando…`);
    try {
      if (isNative) {
        const err = await nativePushOn();
        if (err) throw new Error(err);
        if (!syncKey()) {
          for (const item of [...state.data.plants, ...state.data.log]) item._at ??= Date.now();
          store.set("mj_sync", { key: newKey() });
          await refreshUsageId();
          await pushNow();
        }
        await subscribeApns();
        store.set("mj_push", true);
        render();
        pushSheet(tr`Aviso diario activado.`);
        return;
      }
      if (!syncKey()) {
        for (const item of [...state.data.plants, ...state.data.log]) item._at ??= Date.now();
        store.set("mj_sync", { key: newKey() });
        await refreshUsageId();
        await pushNow();
      }
      if ((await Notification.requestPermission()) !== "granted") return pushSheet(tr`Sin permiso no se pueden enviar avisos. Puedes darlo en los ajustes del móvil, en Notificaciones.`);
      await subscribePush();
      store.set("mj_push", true);
      render();
      pushSheet(tr`Aviso diario activado.`);
    } catch (err) { pushSheet(tr`No se ha podido activar (${err.message}).`); }
  },
  "push-test": async () => {
    pushSheet(tr`Enviando…`);
    try {
      if (isNative) {
        const r = await fetch(`${API}/push/apns/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: nativeToken() }) }).then((x) => x.json());
        pushSheet(r.sent ? tr`Enviado: debería llegarte en unos segundos.` : tr`No se ha podido enviar${r.error ? ` (${r.error})` : ""}.`);
        return;
      }
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      const r = await fetch(`${API}/push/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub?.endpoint }) }).then((x) => x.json());
      pushSheet(r.sent ? tr`Enviado: debería llegarte en unos segundos.` : tr`No se ha podido enviar. Prueba a desactivar y activar el aviso.`);
    } catch { pushSheet(tr`No se ha podido enviar.`); }
  },
  "push-off": async () => {
    try {
      if (isNative) {
        const token = await nativePushOff();
        if (token) await fetch(`${API}/push/apns/unsubscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }).catch(() => {});
        store.set("mj_push", false);
        render();
        pushSheet();
        return;
      }
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await fetch(`${API}/push/unsubscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
        await sub.unsubscribe();
      }
    } catch {}
    store.set("mj_push", false);
    render();
    pushSheet();
  },
  "sync-on": async () => {
    activateSync(newKey());
    await refreshUsageId();
    syncSheet(tr`Activando…`);
    await pushNow();
    syncSheet();
  },
  "sync-have-key": () => { mail = null; syncSheet(null, true); },
  "sync-enter-key": () => {
    const key = parseKey($("syncKeyInput")?.value);
    if (!key) return syncSheet(tr`Esa clave no es válida: son 16 letras y números.`, true);
    joinVia = "key";
    joinSheet(key);
  },
  "sync-copy": async () => { await navigator.clipboard?.writeText(formatKey(syncKey())).catch(() => {}); syncSheet(tr`Clave copiada.`); },
  "sync-share": async () => {
    const url = gardenLink(syncKey());
    if (isNative || navigator.share) await shareAny({ title: "Florvia", text: tr`Únete a mi jardín en Florvia:`, url });
    else { await navigator.clipboard?.writeText(url).catch(() => {}); syncSheet(tr`Enlace copiado.`); }
  },
  "sync-off": async () => {
    if (!confirm(tr`¿Dejar de sincronizar en este móvil? Tus plantas se quedan aquí, pero los cambios ya no llegarán a los otros móviles.`)) return;
    await detachTerrace();
    localStorage.removeItem("mj_sync");
    refreshUsageId();
    render();
    syncSheet();
  },
  "sync-join": async (d) => {
    const remote = joinRemote;
    if (!remote) return;
    const from = syncKey();
    const byEmail = joinVia === "email" ? joinEmail : null;
    store.set("mj_sync", { key: d.key });
    joinVia = "key";
    await refreshUsageId();
    if ($("joinReplace")?.checked) {
      store.set("mj_backup_before_join", state.data);
      state.data = { ...state.data, ...gardenDoc(remote) };
      state.data.plants.forEach(scrubPlant);
      syncHashes = hashesOf(state.data);
      store.set("mj_data", state.data);
    } else {
      for (const item of [...state.data.plants, ...state.data.log]) item._at ??= Date.now();
      applyRemote(remote);
    }
    if (byEmail) {
      store.set("mj_email", byEmail.email);
      if (from && from !== d.key) { store.set("mj_move", { from, to: d.key }); movePlan(); } // what was paid in the garden this phone leaves comes along
      joinEmail = null;
    }
    if (store.get("mj_push", false)) (isNative ? subscribeApns() : subscribePush()).catch(() => {}); // the daily reminder is about this garden now
    if (!byEmail?.resume) closeSheet(); // with a plant waiting, its sheet opens next
    render();
    pushNow();
    if (byEmail) { const n = state.data.plants.length; emailDone(byEmail, n ? tr`Aquí tienes tu jardín: ${n === 1 ? tr`1 planta` : tr`${n} plantas`}` : tr`Email guardado`); }
  },
  "add-menu": () => openSheet(`<div class="sheet-head"><h2>${tr`Añadir`}</h2><button class="btn small secondary" data-action="close">${tr`Cerrar`}</button></div>
    <button type="button" class="menu-row" data-action="new-plant"><span class="menu-ic add">${ICONS.plus}</span><span><b>${tr`Añadir planta`}</b><small>${tr`Guardarla en tu jardín`}</small></span></button>
    <button type="button" class="menu-row" data-action="explore-open"><span class="menu-ic explore">${ICONS.search}</span><span><b>${tr`Explorar una planta`}</b><small>${tr`Ver si encaja, sin añadirla`}</small></span></button>
    <button type="button" class="menu-row" data-action="suggest-open"><span class="menu-ic suggest">${ICONS.sparkle}</span><span><b>${tr`Ideas de plantas nuevas`}</b><small>${tr`Si aún no sabes cuál quieres`}</small></span></button>`),
  "explore-open": () => { explore = { state: "idle" }; exploreSheet(); },
  "explore-again": () => { explore = { state: "idle" }; exploreSheet(); },
  "explore-recent": (d) => { const r = d.w !== undefined ? wishlist()[+d.w] : recentExplore()[+d.i]; if (r) exploreLookup(r.query, r.name); },
  "wish-toggle": () => {
    const e = explore;
    if (!e?.care) return;
    const list = wishlist();
    const has = list.some((w) => w.species === e.care.species);
    store.set("mj_wishlist", has ? list.filter((w) => w.species !== e.care.species) : [{ query: e.query ?? altQuery(e.care), name: e.care.commonName || e.name, species: e.care.species, verdict: e.report.verdict, at: localToday() }, ...list]);
    $("wishBtn").innerHTML = wishLabel(e.care.species);
  },
  "wish-del": (d) => { store.set("mj_wishlist", wishlist().filter((_, i) => i !== +d.i)); exploreSheet(); },
  "explore-alt": (d) => { const a = explore?.care?.alternatives?.[+d.i]; if (a) exploreLookup(altQuery(a), a.commonName); },
  "explore-pick": (d) => { const c = explore?.candidates?.[+d.i]; if (c) exploreLookup(altQuery(c), c.commonName, explore.photo); },
  "delete-server": async () => {
    // What was paid for is kept on purpose (Privacidad): it isn't lost, but it is tied to the garden key, which this phone forgets.
    const paid = !me?.paid ? "" : isNative && me.paid.source === "apple" ? `\n\n${tr`Tu plan Premium no se cancela ni se borra. Para volver a usarlo en este iPhone: Ajustes → Plan → Restaurar compras.`}`
      : `\n\n${tr`Tu plan Premium no se cancela ni se borra, pero va unido a la clave de tu jardín. Apúntala antes para poder recuperarlo: ${formatKey(syncKey() ?? "")}`}`;
    if (!confirm(tr`Se borrará de nuestro servidor tu email, tu jardín y terraza sincronizados, el aviso diario y los enlaces que has compartido. Tus plantas siguen en este móvil. Otros móviles que usen la misma clave dejarán de sincronizar.${paid}\n\n¿Borrar?`)) return;
    toast(tr`Borrando…`);
    const calls = [fetch(`${API}/usage/delete`, { method: "POST", headers: aiHeaders() })]; // the usage counts tied to this phone and garden
    const key = syncKey();
    if (key) calls.push(fetch(`${API}/garden/${key}`, { method: "DELETE" }));
    if (isNative) {
      const token = await nativePushOff();
      if (token) calls.push(fetch(`${API}/push/apns/unsubscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }));
    } else try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) { calls.push(fetch(`${API}/push/unsubscribe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) })); await sub.unsubscribe(); }
    } catch {}
    for (const sh of store.get("mj_shares", [])) calls.push(fetch(`${API}/share/${sh.id}`, { method: "DELETE" }));
    const results = await Promise.allSettled(calls);
    if (results.some((r) => r.status === "rejected" || !r.value.ok)) return toast(tr`No se ha podido borrar todo. Prueba otra vez.`);
    await detachTerrace();
    for (const k of ["mj_sync", "mj_shares", "mj_buy_key", "mj_email", "mj_email_later", "mj_email_skip", "mj_move"]) localStorage.removeItem(k);
    store.set("mj_device", crypto.randomUUID()); // a new anonymous id from the next time the app opens
    store.set("mj_events", []);
    store.set("mj_push", false);
    clearTimeout(pushTimer);
    refreshUsageId();
    render();
    toast(tr`Datos borrados del servidor`);
  },
  "open-data": () => dataSheet(),
  "open-share": () => { gardenShare = null; shareGardenSheet(); },
  "share-garden-create": async () => {
    shareGardenSheet(null, true);
    try {
      const plants = state.data.plants.map((p) => Object.fromEntries(SHARE_PLANT_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])));
      const { id, expires } = await createShare({ kind: "garden", plants, zoneSun: zoneSun() });
      gardenShare = { link: shareLink("garden", id), expires };
      shareGardenSheet();
    } catch (err) { shareGardenSheet(shareErrorText(err)); }
  },
  "share-garden-copy": async () => { await navigator.clipboard?.writeText(gardenShare.link).catch(() => {}); toast(tr`Enlace copiado`); },
  "share-garden-send": () => shareOut(gardenShare.link, tr`Mira mi jardín en Florvia`),
  "view-plant": (d) => viewPlantSheet(+d.i),
  "view-back": () => viewGardenSheet(),
  "plant-share": async (d) => {
    const p = plantById(d.id);
    if (!p) return;
    toast(tr`Preparando el enlace…`);
    try {
      // The care sheet of this plant, as a fixed copy. Notes only if they are the AI's; history, nickname and exact location stay on the phone.
      const care = {
        commonName: p.name, species: p.species || p.name,
        seasons: p.seasons, feedTypes: p.feedTypes ?? {}, tips: p.tips ?? {},
        frostSensitive: Boolean(p.frostSensitive), sunNeed: p.sunNeed || "sun", sunSensitive: Boolean(p.sunSensitive), minTemp: p.minTemp ?? null,
        climateFit: "ok", climateNote: "", ...(p.info ?? {}),
        buyTips: [], alternatives: [], notes: isAiValue(p, "notes") ? p.notes : "",
      };
      const calendar = (p.yearTasks ?? []).length ? { tasks: p.yearTasks.filter((t) => !t.off), risks: p.risks ?? [] } : null;
      const { id } = await createShare({ kind: "plant", care, calendar, refPhoto: p.refPhoto ?? null, photo: p.photo ?? null, place: here().name });
      await shareOut(shareLink(tr`planta`, id), tr`Mira mi ${p.name} en Florvia`);
    } catch (err) { toast(shareErrorText(err)); }
  },
  "explore-share": async () => {
    const e = explore;
    if (!e?.care) return;
    toast(tr`Preparando el enlace…`);
    try {
      const { id } = await createShare({ kind: "plant", care: e.care, calendar: e.calendar ?? null, refPhoto: e.refPhoto ?? null, photo: e.photo ?? null, place: e.shared?.place ?? here().name });
      await shareOut(shareLink(tr`planta`, id), tr`Mira esta planta: ${e.care.commonName || e.name}`);
    } catch (err) { toast(shareErrorText(err)); }
  },
  "explore-add": () => {
    const e = explore;
    if (!e?.care) return;
    newPlantWizard();
    draftPhoto = e.photo ?? null;
    if (e.shared) {
      // The sheet came with the link: fill the alta from it, no AI.
      Object.assign(wiz, { name: e.name, step: 2, refPhoto: e.refPhoto ?? null, checked: true, sharedCalendar: e.calendar ?? null });
      applyCareToWizard(wiz, e.care);
      return renderWizard();
    }
    Object.assign(wiz, { name: e.name, query: e.query, step: 2 });
    if (aiGo()) wizLookup(); else renderWizard();
  },
  "plants-view": (d) => { store.set("mj_plants_view", d.view); render(); },
  "toggle-week-tasks": () => { weekAll = !weekAll; render(); },
  "toggle-done": () => { doneOpen = !doneOpen; render(); },
  "toggle-rain-skip": () => { rainSkipOpen = !rainSkipOpen; render(); },
  "rate-up": (d) => rateSend(d.key, 1),
  "rate-down": (d) => { rateUi[d.key].step = "why"; rateCtxs[d.key].rerender(); },
  "rate-reason": (d) => {
    const ui = rateUi[d.key];
    ui.note = $("rateNote")?.value ?? ui.note;
    ui.reasons = ui.reasons.includes(d.k) ? ui.reasons.filter((x) => x !== d.k) : [...ui.reasons, d.k];
    rateCtxs[d.key].rerender();
  },
  "rate-send": (d) => rateSend(d.key, 0),
  "rate-cancel": (d) => { const ctx = rateCtxs[d.key]; delete rateUi[d.key]; ctx.rerender(); },
  "toggle-week": () => { weekOpen = !weekOpen; render(); },
  "del-log": (d) => {
    state.data.log = state.data.log.filter((e) => e.id !== d.log);
    save(); render(); plantSheet(d.id);
  },
  "del-plant": (d) => {
    const p = plantById(d.id);
    if (!confirm(tr`¿Eliminar «${plantLabel(p)}» y todo su historial?`)) return;
    formDirty = false;
    state.data.plants = state.data.plants.filter((x) => x.id !== d.id);
    state.data.log = state.data.log.filter((e) => e.plantId !== d.id);
    save(); closeSheet(); render();
  },
  locate: (d) => {
    if (d.from !== undefined) placeFrom = d.from; // the button inside «Ubicación» keeps where it came from
    if (!navigator.geolocation) return alert(tr`Este navegador no permite obtener la ubicación.`);
    navigator.geolocation.getCurrentPosition(
      (pos) => setLoc({ name: tr`Mi ubicación`, lat: +pos.coords.latitude.toFixed(2), lon: +pos.coords.longitude.toFixed(2) }),
      () => alert(tr`No se ha podido obtener tu ubicación. Busca tu ciudad.`),
      { timeout: 10000, maximumAge: 3600000 },
    );
  },
  "pick-place": (d) => {
    const r = JSON.parse($("placeResults").dataset.results)[+d.i];
    setLoc({ name: r.name, lat: r.lat, lon: r.lon });
  },
  "export-ics": () => download("mi-jardin.ics", buildICS(state.data.plants, state.data.log, localToday(), here().lat), "text/calendar"),
  "export-json": () => download(`mi-jardin-${localToday()}.json`, JSON.stringify(state.data), "application/json"),
  "import-json": () => $("importFile").click(),
  "ai-fill": () => aiFill(),
  "sp-toggle": () => {
    const card = $("speciesCard");
    if (!card) return;
    if (card.classList.contains("open")) { refreshSpeciesCard(); card.classList.remove("open"); } else card.classList.add("open");
  },
  "edit-zone": (d, el) => {
    $("editZone").value = d.zone;
    $("editZone").hidden = true;
    $("zoneChips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === el));
    formDirty = true;
  },
  "edit-new-zone": (d, el) => {
    $("editZone").value = "";
    $("editZone").hidden = false;
    $("zoneChips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === el));
    $("editZone").focus();
    formDirty = true;
  },
  "edit-alt": (d) => aiFill(altQuery(JSON.parse($("plantForm").dataset.alternatives)[+d.i])),
  "upgrade-plants": () => { if (!upgrade?.running) upgradePlants(); },
  "upgrade-later": () => { store.set("mj_upgrade_later", CARE_VERSION); render(); },
  "upgrade-close": () => { upgrade = null; render(); },
};

document.addEventListener("click", (e) => {
  const menu = document.querySelector(".p-menu[open]");
  if (menu && !e.target.closest(".p-menu summary")) menu.open = false;
  const tab = e.target.closest(".tabbar button[data-tab]");
  if (tab) return showTab(tab.dataset.tab);
  if (e.target.closest("#placeBtn")) return placeSheet();
  const el = e.target.closest("[data-action]");
  if (el && actions[el.dataset.action]) {
    e.preventDefault();
    if (!wiz && el.dataset.action.startsWith("wiz-")) return; // a button left over from a closed «Nueva planta»
    actions[el.dataset.action](el.dataset, el);
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "wizNick" && wiz) wiz.nick = e.target.value;
  if (e.target.classList?.contains("autogrow")) autogrow(e.target);
  if (e.target.closest("#plantForm")) formDirty = true;
  e.target.closest(".st-cell")?.classList.remove("ai");
  if (!wiz) return;
  if (e.target.id === "wizZone") wiz.zone = e.target.value;
  const { season, kind } = e.target.dataset ?? {};
  if (season && kind) {
    wiz.seasons[season][kind] = Math.max(kind === "water" ? 1 : 0, parseInt(e.target.value, 10) || 0);
    wiz.touched[`${season}.${kind}`] = true;
  }
});

document.addEventListener("change", async (e) => {
  if (e.target.closest("#plantForm")) formDirty = true;
  if (e.target.id === "exploreCam" && e.target.files[0]) {
    const file = e.target.files[0];
    e.target.value = "";
    return exploreFromFile(file);
  }
  if (e.target.id === "dgPhotoInput" && e.target.files[0] && diag) {
    const file = e.target.files[0];
    e.target.value = "";
    diagRead();
    diag.photo = await shrinkPhoto(file, 900).catch(() => null) ?? diag.photo;
    return diagSheet();
  }
  if (e.target.id === "chatPhoto" && e.target.files[0]) {
    const file = e.target.files[0];
    e.target.value = "";
    chat.photo = await shrinkPhoto(file).catch(() => null);
    if (!chat.photo) toast(tr`No se ha podido abrir esa foto`);
    return chatBar();
  }
  if (e.target.id === "firstPhotoInput" && e.target.files[0]) {
    const file = e.target.files[0];
    e.target.value = "";
    track("first_photo");
    newPlantWizard();
    return wiz && identifyFromFile(file);
  }
  if (e.target.id === "idPhotoInput" && e.target.files[0] && wiz) {
    const file = e.target.files[0];
    e.target.value = "";
    return identifyFromFile(file);
  }
  if (e.target.id === "photoInput" && e.target.files[0]) {
    const picked = await shrinkPhoto(e.target.files[0]).catch(() => null);
    if (!picked) return;
    draftPhoto = picked;
    if (wiz?.step === 2) {
      wiz.photoFromId = false;
      wiz.nick = $("wizNick")?.value ?? wiz.nick;
      if ($("wizZone")) wiz.zone = $("wizZone").value;
      renderWizard();
    } else $("photoPreview").innerHTML = `<img class="thumb" src="${draftPhoto}" alt="" />`;
  }
  if (e.target.classList.contains("tile-photo") && e.target.files[0]) {
    const p = plantById(e.target.dataset.id);
    const photo = await shrinkPhoto(e.target.files[0]).catch(() => null);
    if (p && photo) { p.photo = photo; save(); render(); }
  }
  if (e.target.id === "importFile" && e.target.files[0]) {
    try {
      const data = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(data.plants) || !Array.isArray(data.log)) throw new Error("formato");
      if (!confirm(tr`Importar ${data.plants.length} plantas? Sustituye lo que hay ahora en este dispositivo.`)) return;
      data.plants.forEach(scrubPlant);
      state.data = data; save(); render();
    } catch { alert(tr`Ese archivo no es una copia de Florvia.`); }
    e.target.value = "";
  }
});

document.addEventListener("submit", (e) => {
  if (e.target.id === "chatBar") { e.preventDefault(); return chatSend($("chatText").value); }
  if (e.target.id === "mailForm" || e.target.id === "codeForm") {
    e.preventDefault();
    const f = new FormData(e.target);
    if (e.target.id === "mailForm") sendCode(String(f.get("email") ?? "")); else checkCode(f.get("code") ?? "");
    return;
  }
  if (e.target.id === "zoneForm") {
    e.preventDefault();
    saveZoneInfo(e.target);
    return;
  }
  if (e.target.id === "aiCodeForm") {
    e.preventDefault();
    saveCode(new FormData(e.target).get("code").trim());
    return;
  }
  if (e.target.id === "exploreForm") {
    e.preventDefault();
    const name = new FormData(e.target).get("name").trim();
    if (name) exploreLookup(name);
    return;
  }
  if (e.target.id === "wizName") {
    e.preventDefault();
    if (!wiz) return; // the wizard was closed but its old form is still in the page (e.g. «Intro» on a keyboard that kept the focus)
    if (wiz.identify?.state === "loading") return;
    const name = new FormData(e.target).get("name").trim();
    if (!name) return;
    const changed = name !== wiz.name;
    wiz.name = name;
    if (changed) wiz.query = null;
    wiz.step = 2;
    if (changed || wiz.ai === "error" || wiz.ai === "notplant") {
      wiz.care = null;
      if (aiGo()) return wizLookup();
      wiz.ai = "idle";
    }
    renderWizard();
    return;
  }
  if (e.target.id !== "plantForm") return;
  formDirty = false;
  e.preventDefault();
  const f = new FormData(e.target);
  const id = e.target.dataset.id;
  const fields = {
    name: f.get("name").trim(),
    nick: (f.get("nick") ?? "").trim(),
    species: f.get("species").trim(),
    zone: f.get("zone").trim(),
    seasons: readSeasonTable(f),
    rainReaches: f.get("rainReaches") === "true" && f.get("indoor") !== "true",
    inPot: f.get("inPot") === "true",
    indoor: f.get("indoor") === "true",
    frostSensitive: f.has("frostSensitive"),
    autoWater: f.has("autoWater"),
    sun: f.get("sun") ?? "",
    size: f.get("size") ?? "",
    notes: f.get("notes").trim(),
    ...(f.get("sunNeed") || f.has("sunSensitive") ? { sunNeed: f.get("sunNeed") || "partial", sunSensitive: f.has("sunSensitive") } : { sunNeed: "", sunSensitive: false }),
    photo: draftPhoto,
  };
  withCurrentIntervals(fields);
  if (e.target.dataset.aiFilled) fields.careVersion = Math.max(3, Math.min(careVersionOf(plantById(id) ?? {}), CARE_VERSION));
  if (e.target.dataset.aiSnapshot) fields.ai = JSON.parse(e.target.dataset.aiSnapshot);
  if (e.target.dataset.sunFields) Object.assign(fields, JSON.parse(e.target.dataset.sunFields));
  if (e.target.dataset.info) fields.info = JSON.parse(e.target.dataset.info);
  if (e.target.dataset.group) fields.group = e.target.dataset.group;
  if (e.target.dataset.tips && e.target.dataset.tips !== "null") fields.tips = JSON.parse(e.target.dataset.tips);
  if (e.target.dataset.feedTypes && e.target.dataset.feedTypes !== "null") fields.feedTypes = JSON.parse(e.target.dataset.feedTypes);
  if (id) {
    const moved = plantById(id);
    const { spot, zone } = moved;
    Object.assign(moved, fields);
    if (spot && zone !== moved.zone) forgetSpot(moved); // it isn't where the map says any more
  }
  else state.data.plants.push({ id: uid(), created: localToday(), ...fields });
  save();
  render();
  const savedId = id || state.data.plants.at(-1).id;
  plantSheet(savedId);
  if (e.target.dataset.aiFilled) fetchCalendarFor(savedId);
});

// ---------- Usage (anonymous counts) ----------
// Event names only (no plant names, notes or location) plus a random id per install, batched and
// sent to the Worker on start, after a few seconds of activity and when the app goes to the
// background. Noza reads them in the private panel (panel/, outside the app).
const deviceId = store.get("mj_device", null) ?? (() => { const id = crypto.randomUUID(); store.set("mj_device", id); return id; })();
let eventQueue = store.get("mj_events", []);
let flushTimer = null;
function track(name) {
  eventQueue.push(name);
  store.set("mj_events", eventQueue);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushEvents, 5000);
}
function flushEvents() {
  if (!eventQueue.length) return;
  const batch = eventQueue.splice(0, 50);
  store.set("mj_events", eventQueue);
  // text/plain keeps it a "simple" request (no CORS preflight); keepalive lets it finish on close.
  fetch(`${API}/event`, { method: "POST", keepalive: true, headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ device: deviceId, garden: usageId?.startsWith("g:") ? usageId : "", ref: store.get("mj_ref", ""), events: batch }) })
    .catch(() => { eventQueue = batch.concat(eventQueue); store.set("mj_events", eventQueue); });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { flushEvents(); if (pushTimer) pushNow(); }
  else { pullNow(); if (weatherAt && Date.now() - weatherAt > 30 * 60000) refreshWeather(); }
});

// ---------- Start ----------
if (!isNative && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
render();
refreshUsageId();
// A shared-garden link (#jardin=KEY) opens the join sheet; otherwise bring the synced garden down.
// Links from the blog: ?ref=<page> (first touch is remembered for the usage report), #anadir=<plant> starts adding it
// and #explorar[=<plant>] opens Explorar.
{
  const ref = new URLSearchParams(location.search).get("ref");
  if (ref && /^[a-z0-9-]{1,60}$/.test(ref) && !store.get("mj_ref", "")) store.set("mj_ref", ref);
  const hash = new URLSearchParams(location.hash.slice(1));
  const linked = parseKey(hash.get("jardin"));
  const entry = /^[a-f0-9]{48}$/.test(hash.get("entrar") ?? "") ? hash.get("entrar") : ""; // the link in the email with the code
  const sharedId = hash.get("ver") ?? hash.get(tr`planta`);
  const caseLink = /^[A-Za-z0-9]{6,20}$/.test(hash.get("caso") ?? "") ? hash.get("caso") : "";
  const demoSlug = /^[a-z0-9-]{2,30}$/.test(hash.get("ejemplo") ?? "") ? hash.get("ejemplo") : "";
  const addName = hash.get("anadir");
  if (entry) {
    history.replaceState(null, "", location.pathname + location.search);
    pullNow();
    linkSheet(entry);
  } else
  if (demoSlug && !(sharedId || linked)) {
    history.replaceState(null, "", location.pathname + location.search);
    pullNow();
    setTimeout(() => openDemo(demoSlug), 400);
  } else
  if (caseLink && !(sharedId || linked)) {
    // Emails already sent link here: the saved cases now live in the private panel (panel/).
    if (!isNative) location.replace(`/panel/#caso=${caseLink}`);
  } else
  if (addName && addName.length <= 60 && !(sharedId || linked)) {
    history.replaceState(null, "", location.pathname);
    pullNow();
    setTimeout(() => {
      newPlantWizard();
      if (!wiz) return;
      track("add_from_link");
      Object.assign(wiz, { name: addName.trim(), query: null, step: 2 });
      if (aiGo()) wizLookup(); else renderWizard();
    }, 600);
  } else if (hash.has("explorar") && !(sharedId || linked)) {
    const name = (hash.get("explorar") ?? "").trim().slice(0, 60);
    history.replaceState(null, "", location.pathname);
    pullNow();
    setTimeout(() => { if (name && aiGo()) exploreLookup(name); else { explore = { state: "idle" }; exploreSheet(); } }, 600);
  } else
  if (sharedId && /^[a-z0-9]{10}$/.test(sharedId)) {
    history.replaceState(null, "", location.pathname + location.search);
    openShared(sharedId);
    pullNow();
  } else if (linked) {
    history.replaceState(null, "", location.pathname + location.search);
    if (linked === syncKey()) pullNow();
    else joinSheet(linked);
  } else pullNow();
}
// Back from the payment page (success_url ?premium=ok): the plan changes when Polar's webhook arrives, so look again a few times.
if (new URLSearchParams(location.search).get("premium") === "ok") {
  history.replaceState(null, "", location.pathname + location.hash);
  premiumUi.thanks = true;
  setTimeout(() => { loadMe(); premiumSheet("", true); }, 800);
  [4000, 9000, 18000].forEach((ms) => setTimeout(loadMe, ms));
}
movePlan();
loadWeather();

readTerrace();
addEventListener("pageshow", (e) => { if (e.persisted) readTerrace(); });

// Only the explicit return from the map can populate an unsaved zone draft.
if (location.hash === "#sincronizar-terraza") {
  history.replaceState(null, "", location.pathname);
  state.tab = "more";
  render();
  syncSheet();
}
// A tab tapped in the bar of the Terraza page.
if (location.hash.startsWith("#ir-")) {
  const tab = location.hash.slice(4);
  history.replaceState(null, "", location.pathname);
  showTab(tab);
}
if (location.hash === "#mapa-luz") {
  history.replaceState(null, "", location.pathname);
  backFromLight();
}
// Back from Terraza to the zone or plant it was opened from, with the unsaved text and the sun hours.
function backFromLight() {
  hideTerrace();
  let context;
  try {
    context = JSON.parse(sessionStorage.getItem("mj_light"));
    sessionStorage.removeItem("mj_light");
  } catch {}
  state.tab = ["plants","more","today","chat"].includes(context?.from) ? context.from : state.tab;
  render();
  if (context?.plant && plantById(context.plant)) plantSheet(context.plant);
  if (typeof context?.zone === "string" && state.data.plants.some(p => (p.zone || "") === context.zone)) {
    zoneSheet(context.zone);
    const form = $("zoneForm");
    for (const key of ["desc", "every", "mins"]) {
      if (typeof context.draft?.[key] === "string") form.elements[key].value = context.draft[key];
    }
    if (context.summary) {
      const desc = form.elements.desc;
      const note = document.createElement("p");
      note.className = "muted small";
      note.textContent = context.summary;
      form.querySelector('[data-action="open-light"]').before(note);
      const next = [desc.value.trim(), context.summary].filter(Boolean).join("\n");
      if (!desc.value.includes(context.summary)) {
        if (next.length <= desc.maxLength) desc.value = next;
        else note.textContent += ` ${tr`No cabe en la descripción. Acórtala para añadir el resultado.`}`;
      }
    }
  }
}
if (isNative) {
  setTimeout(appleCheck, 3000);
  if (store.get("mj_push", false)) nativePushResume(() => { if (syncKey()) subscribeApns().catch(() => {}); });
  if (aiNeedsOk() && !store.get("mj_ai_asked", false)) aiConsentSheet();
}
// One «open» per half hour at most, so switching apps back and forth doesn't inflate it.
if (Date.now() - store.get("mj_last_open", 0) > 30 * 60000) { store.set("mj_last_open", Date.now()); track("app_open"); track(`open_${isStandalone() ? "installed" : "browser"}_${osName()}`); }
setTimeout(flushEvents, 1500);
