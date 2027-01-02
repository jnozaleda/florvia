// Panel privado de Florvia (florvia.app/panel/): cuánta gente la usa, qué pide, qué responde la IA y qué comentan.
// Está fuera de app/, así que no viaja en la app de iPhone. Esta página no contiene datos: los pide al Worker,
// que solo los da con el código de acceso (cabecera X-Access-Code; sin él responde 401).
import { SEASONS, SEASON_LABEL } from "/app/rules.js?v=20261227e";
import { esc, localToday, fmtDate, ICONS, DIAG_SYMPTOMS, SG_PREFS, RATE_REASONS, CASE_KIND, speciesFacts, tipsHtml, diagResultHtml, placeAdviceHtml } from "/app/shared.js?v=20261227e";

const API = "https://api.florvia.app";
const VAPID_PUBLIC = "BAgS8ly6V2km_DtMyicFWaAQ9gGQyJdX9OP-oiXx9i9OB98Lr2H5gOkqYP9RUsYPq9333c5NPpKZgLijFUlz3ZE";
const $ = (id) => document.getElementById(id);
const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- Acceso ----------
// Same browser as the app: the code and this device's ids are shared with it (same localStorage), so «Marcar este dispositivo» works.
const code = () => store.get("mj_ai_code", "");
const deviceId = store.get("mj_device", null);
const syncKey = store.get("mj_sync", null)?.key ?? null;
const sha16 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
const usageId = syncKey ? `g:${await sha16(`usage:${syncKey}`)}` : deviceId ? `d:${await sha16(`usage:${deviceId}`)}` : "";
const headers = () => ({ "Content-Type": "application/json", "X-Access-Code": code(), ...(usageId ? { "X-Usage": usageId } : {}), ...(syncKey ? { "X-Key": syncKey } : {}), ...(deviceId ? { "X-Device": deviceId } : {}) });
const post = (path, body) => fetch(`${API}${path}`, { method: "POST", headers: headers(), body: JSON.stringify(body) }).catch(() => null);

function loginView(error = "") {
  $("reload").hidden = true;
  $("main").innerHTML = `<section class="card"><div class="sec">Entrar</div>
    <p class="muted">Escribe tu código de acceso. Se queda guardado en este dispositivo.</p>
    <form id="login" class="row" style="margin-top:12px"><input type="password" name="code" class="code-input" aria-label="Código de acceso" autocomplete="current-password" autocapitalize="off" spellcheck="false" required />
      <button class="btn small" type="submit">Entrar</button></form>
    ${error ? `<p class="ai-status warn" style="margin-top:12px" role="alert">${esc(error)}</p>` : ""}</section>`;
}
async function login(value) {
  try {
    // Not /check: that one accepts anything while the AI is open to everyone (REQUIRE_CODE off).
    const res = await fetch(`${API}/stats/web?days=1`, { headers: { "X-Access-Code": value } });
    if (!res.ok) return loginView(res.status === 401 ? "Código incorrecto. Revisa que esté completo. Si has fallado muchas veces seguidas, espera una hora: hasta entonces puede no valer ni el bueno." : "No se ha podido comprobar el código. Prueba dentro de un rato.");
  } catch { return loginView("Sin conexión. Prueba otra vez."); }
  store.set("mj_ai_code", value);
  start();
}

// ---------- Página ----------
// One folded section: `hint` is what can be read without opening it.
const group = (title, hint, html) => `<details class="grp"><summary>${title}<span class="meta">${hint}</span></summary><div class="grp-in">${html}</div></details>`;
// Redraws keep the scroll and the folded lists that were open.
function show(html) {
  const main = $("main");
  const name = (d) => d.querySelector("summary").firstChild.textContent.trim();
  const open = new Map([...main.querySelectorAll("details")].map((d) => [name(d), d.open]));
  main.innerHTML = html;
  for (const d of main.querySelectorAll("details")) if (open.has(name(d))) d.open = open.get(name(d));
  $("reload").hidden = false;
}
const sheet = $("sheet");
function openSheet(html) {
  sheet.innerHTML = `<div class="grabber" aria-hidden="true"></div><div class="sheet-in">${html}</div>`;
  if (!sheet.open) sheet.showModal();
}
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Tarjetas ----------
let adminPushMsg = "";
let feedbackData = null;
async function loadFeedback() {
  try {
    const res = await fetch(`${API}/feedback`, { headers: headers() });
    if (!res.ok) return;
    feedbackData = await res.json();
    usageView();
  } catch {}
}
const FB_LABEL = { idea: "Idea", bug: "Algo no funciona", other: "Otro", question: "Duda (web)" };
function feedbackAdminCards() {
  const d = feedbackData;
  if (!d) return "";
  const items = d.items.map((f) => `<div class="fb-item ${f.status}">
      <div class="fb-top"><span class="fb-type ${f.type}">${FB_LABEL[f.type] ?? f.type}</span><small>${esc(f.label || `${f.person.length === 16 ? "Jardín" : "Móvil"} ${f.code}`)}${f.mine ? " · tuyo" : ""} · ${fmtDate(new Date(f.ts).toISOString().slice(0, 10))}${f.src !== "prod" ? ` · ${esc(f.src)}` : ""}</small></div>
      <p>${esc(f.text).replace(/\n/g, "<br>")}</p>
      ${f.contact ? `<small>Contacto: ${esc(f.contact)}</small>` : ""}
      ${f.tech ? `<small>${esc([f.tech.version, f.tech.mode, f.tech.lang, f.tech.screen].filter(Boolean).join(" · "))}</small>` : ""}
      <div class="fb-acts">${f.status === "new" ? `<button type="button" class="btn small secondary" data-action="fb-status" data-id="${f.id}" data-s="read">Leído</button>` : ""}${f.status !== "done" ? `<button type="button" class="btn small secondary" data-action="fb-status" data-id="${f.id}" data-s="done">Hecho</button>` : `<button type="button" class="btn small secondary" data-action="fb-status" data-id="${f.id}" data-s="new">Reabrir</button>`}</div></div>`).join("");
  const errs = d.errors.map((e) => `<div class="u-row"><span class="u-garden">${esc(e.msg)}<small>${esc(e.at)} · ${esc(e.versions.join(", ") || "—")}</small></span><b>${e.count}<small>${e.people} ${e.people === 1 ? "persona" : "personas"}</small></b></div>`).join("");
  return `<section class="card"><div class="sec">Comentarios <span class="meta">${d.newCount ? `${d.newCount} nuevos` : "al día"}</span></div>${items || `<p class="muted small">Todavía no hay comentarios.</p>`}</section>
    <section class="card"><div class="sec">Errores de la app <span class="meta">14 días</span></div>${errs || `<p class="muted small">Ninguno registrado.</p>`}</section>`;
}
const KIND_LABEL = { chat: "Chat", care: "Ficha (alta)", care_explore: "Explorar", care_edit: "Editar con IA", care_upgrade: "Actualizar fichas", care_refresh: "Fichas puestas al día", calendar_refresh: "Calendarios puestos al día", calendar: "Calendario del año", place: "¿Dónde está mejor?", suggest: "Qué planto aquí", identify: "Identificar por foto", diagnose: "¿Qué le pasa?", translate: "Traducir al inglés" };
// «Qué se pide»: the plants, symptoms and preferences people asked for in the last 30 days (anonymous counts from /stats2).
let topicsMine = false;
const TOPIC_LABEL = { web_search: "Explorador web: buscadas", web_miss: "Explorador web: sin ficha", care: "Fichas pedidas al añadir", explore: "Explorar", identify: "Identificadas por foto", added: "Añadidas al jardín", diagnose: "Diagnósticos: planta", symptom: "Diagnósticos: síntomas", place: "«¿Dónde está mejor?»", suggest_pref: "«Qué planto aquí»: preferencias", suggest_pick: "«Qué planto aquí»: sugeridas" };
function topicName(kind, key) {
  if (kind === "symptom") return DIAG_SYMPTOMS.find(([k]) => k === key)?.[1] ?? key;
  if (kind === "suggest_pref") return SG_PREFS.find(([k]) => k === key)?.[1] ?? key;
  return key.replace(/^./, (c) => c.toUpperCase());
}
let topicsAll = false; // «Qué se pide»: the last 30 days (top 10 per kind) or everything since it is measured (full lists)
function topicsCsv() {
  const t = usage?.topics?.all;
  const rows = [["tipo", "nombre", "veces", "origen"]];
  for (const [origin, set] of [["real", t?.real], ["mis_dispositivos", t?.mine]]) for (const [kind, list] of Object.entries(set ?? {})) for (const [key, n] of list) rows.push([TOPIC_LABEL[kind] ?? kind, topicName(kind, key), n, origin]);
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
}
function topicsCard() {
  const t = usage?.topics;
  if (!t) return "";
  const src = topicsAll ? t.all : t;
  const set = topicsMine ? src.mine : src.real;
  const kinds = Object.keys(TOPIC_LABEL).filter((k) => set[k]?.length);
  const toggle = `<button type="button" class="btn small secondary" data-action="topics-mine" aria-pressed="${topicsMine}">${topicsMine ? "Ver el uso real" : "Ver mis pruebas"}</button>`;
  const range = `<div class="seg" role="radiogroup" aria-label="Periodo" style="margin:6px 0 10px">${[[false, "30 días"], [true, "Desde el principio"]].map(([v, l]) => `<button type="button" role="radio" aria-checked="${topicsAll === v}" data-action="topics-range" data-all="${v}">${l}</button>`).join("")}</div>`;
  const meta = `${topicsAll ? `desde ${t.since ? fmtDate(t.since, { day: "numeric", month: "short", year: "numeric" }) : "el principio"}` : "30 días"} · ${topicsMine ? "mis dispositivos" : "uso real"}`;
  return `<section class="card"><div class="sec">Qué se pide <span class="meta">${meta}</span></div>${range}
    ${kinds.length ? kinds.map((k) => `<details class="pf-plain"><summary>${TOPIC_LABEL[k]} <span class="meta">${set[k].length > 10 ? `${set[k].length} distintas · ` : ""}${set[k].reduce((a, [, n]) => a + n, 0)}</span></summary>${set[k].map(([key, n]) => `<div class="u-row"><span>${esc(topicName(k, key))}</span><b>${n}</b></div>`).join("")}</details>`).join("") : `<p class="muted small">${topicsMine ? "Todavía no hay datos de tus dispositivos." : "Todavía no hay datos de uso real. Se cuenta desde que se activó esta tarjeta."}</p>`}
    <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">${toggle}<button type="button" class="btn small secondary" data-action="topics-csv">Descargar todo (CSV)</button></div></section>`;
}
// «Retención»: of the real people whose first day is old enough, how many came back (next day, within the week, later in the month).
function retentionCard() {
  const r = usage?.retention;
  if (!r || !r.overall.people) return "";
  const pct = (m) => (m.n ? `${Math.round((m.back / m.n) * 100)} %` : "—");
  const frac = (m) => (m.n ? `${m.back} de ${m.n}` : "aún pronto");
  const o = r.overall;
  const rows = [["Al día siguiente (D1)", o.d1], ["Esa primera semana (días 1–7)", o.w1], ["Más adelante (días 8–30)", o.m1]];
  return `<section class="card"><div class="sec">Retención <span class="meta">personas reales</span></div>
    ${rows.map(([label, m]) => `<div class="u-row"><span>${label}</span><b>${pct(m)}<small>${frac(m)}</small></b></div>`).join("")}
    <details class="pf-plain"><summary>Por semana de alta <span class="meta">${r.cohorts.length}</span></summary>
      ${r.cohorts.map((c) => `<div class="u-row"><span>Semana del ${fmtDate(c.week, { day: "numeric", month: "short" })}<small>${c.people} ${c.people === 1 ? "persona" : "personas"}</small></span><b>D1 ${pct(c.d1)} · sem. ${pct(c.w1)} · mes ${pct(c.m1)}</b></div>`).join("")}</details>
    <p class="muted small">Solo cuenta a quien ya ha tenido tiempo de volver. Con pocas personas los porcentajes bailan mucho: mira también «de cuántas».</p></section>`;
}
// «Del alta al jardín» (#68): how many real people reached each step of adding a plant in the period, and how Florvia is used
// (installed app or browser tab). Only counts since these signals exist (15 Oct 2026).
function funnelCard() {
  const f = usage?.funnel;
  if (!f) return "";
  const top = Math.max(1, f.steps[0]?.people ?? 0);
  const steps = f.steps.map((x, i) => `<div class="fn-row"><span>${x.label}</span><i style="--w:${Math.max(2, Math.round((x.people / top) * 100))}%" class="${i === f.steps.length - 1 ? "ok" : ""}"></i><b>${x.people}</b></div>`).join("");
  const m = f.modes;
  const known = m.installed + m.browser;
  const pct = (n) => (known ? Math.round((n / known) * 100) : 0);
  const row = (label, n, small = "") => `<div class="u-row"><span>${label}</span><b>${n}${small ? `<small>${small}</small>` : ""}</b></div>`;
  return `<section class="card"><div class="sec">Del alta al jardín <span class="meta">personas · 30 días</span></div>${steps}
    ${row("Fotos para reconocer una planta", f.scans.n, `${f.scans.people} ${f.scans.people === 1 ? "persona" : "personas"}`)}
    ${row("Añadidas solas tras «Sí, es esta»", f.auto.added, f.auto.undone ? `${f.auto.undone} deshechas` : "")}
    ${row("Dejadas a medio añadir", f.drafts.saved, `${f.drafts.resumed} retomadas · ${f.drafts.discarded} descartadas`)}
    ${f.email?.asked ? row("Se les pidió el email al guardar", f.email.asked, `${f.email.done} lo pusieron${f.email.later ? ` · ${f.email.later} para otro día` : ""}`) : ""}
    ${row("Llegadas desde el explorador o el blog", f.fromLink)}
    <p class="muted small">«Empezaron» cuenta abrir «Nueva planta» (también desde el explorador); «Vieron su ficha», que la IA la preparó.</p></section>
    <section class="card"><div class="sec">Cómo usan la app <span class="meta">${known} ${known === 1 ? "persona" : "personas"}</span></div>
    ${known ? `<div class="mode-split"><span class="a" style="flex:${Math.max(1, m.installed)}">Instalada<b>${pct(m.installed)} %</b></span><span class="b" style="flex:${Math.max(1, m.browser)}">Navegador<b>${pct(m.browser)} %</b></span></div>` : `<p class="muted small">Aún sin datos: se mide desde el 15 de octubre.</p>`}
    ${row("Con la app instalada", m.installed, `${m.plantedInstalled} con alguna planta`)}
    ${row("Solo en el navegador", m.browser, `${m.plantedBrowser} con alguna planta`)}
    ${row("iPhone · Android · otros", `${m.ios} · ${m.android} · ${m.other}`)}
    ${row("Invitación a instalar vista", f.install.views, `${f.install.later} «Ahora no» · ${f.install.handoff} códigos · ${f.install.claimed} jardines recuperados`)}
    ${row("Tarjeta «Guarda tu jardín» vista", f.install.keepViews, f.install.keepDismiss ? `${f.install.keepDismiss} ocultadas` : "")}
    <p class="muted small">Cuenta como instalada quien la abrió al menos una vez desde el icono.</p></section>`;
}
// «Análisis de la IA»: every answer the AI gave to someone (care sheet, photo identification, diagnosis, «¿Dónde está mejor?», «Qué planto aquí»),
// newest first, with who got it. Opens the same read-only view as the email link. Unrated ones are kept 60 days, rated ones 180.
let analyses = { list: [], more: false, loading: false, kind: "", bad: false, mine: false, loaded: false };
async function loadAnalyses(reset = true) {
  const a = analyses;
  if (a.loading) return;
  a.loading = true;
  if (reset) { a.list = []; a.more = false; }
  usageView();
  try {
    const q = new URLSearchParams({ limit: "30", ...(a.kind ? { kind: a.kind } : {}), ...(a.bad ? { bad: "1" } : {}), ...(a.mine ? { mine: "1" } : {}), ...(!reset && a.list.length ? { before: String(a.list[a.list.length - 1].ts) } : {}) });
    const res = await fetch(`${API}/cases?${q}`, { headers: headers() });
    if (res.ok) { const d = await res.json(); a.list = reset ? d.cases : [...a.list, ...d.cases]; a.more = d.more; }
  } catch { /* keep what is shown */ }
  a.loading = false;
  a.loaded = true;
  usageView();
}
function analysesCard() {
  const a = analyses;
  const chip = (label, on, action, data) => `<button type="button" class="chip ${on ? "on" : ""}" data-action="${action}" ${data} aria-pressed="${on}">${label}</button>`;
  const kinds = [["", "Todos"], ["care", "Fichas"], ["identify", "Fotos"], ["diagnose", "Diagnósticos"], ["place", "Dónde"], ["suggest", "Qué planto"], ["explore", "Explorar"]];
  return `<section class="card"><div class="sec">Análisis de la IA <span class="meta">lo que respondió a cada persona</span></div>
    <div class="chips">${kinds.map(([k, l]) => chip(l, a.kind === k, "analyses-kind", `data-kind="${k}"`)).join("")}</div>
    <div class="chips" style="margin-top:6px">${chip("Solo 👎", a.bad, "analyses-bad", "")}${chip("Mis pruebas", a.mine, "analyses-mine", "")}</div>
    ${a.loaded || a.list.length ? "" : `<button type="button" class="btn small" style="margin-top:10px" data-action="analyses-load">Cargar los últimos análisis</button>`}
    ${a.list.map((c) => `<button type="button" class="u-person" data-action="case-open" data-id="${esc(c.id)}"><span class="u-garden">${caseState(c)} ${esc(CASE_KIND[c.kind] ?? c.kind)}${c.name ? ` · ${esc(c.name)}` : ""}${c.photo ? " 📷" : ""}</span><b><small>${esc(c.person)} · ${esc(new Date(c.ts).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</small></b></button>`).join("")}
    ${a.loading ? `<p class="muted small"><span class="spinner" aria-hidden="true"></span> Cargando…</p>` : a.loaded && !a.list.length ? `<p class="muted small">Todavía no hay análisis guardados con estos filtros. Se guardan desde que se activó esta función.</p>` : ""}
    ${a.more && !a.loading ? `<button type="button" class="btn small secondary" style="margin-top:8px" data-action="analyses-more">Ver más</button>` : ""}</section>`;
}
// «Calidad percibida»: satisfaction per AI function (real people) and the saved cases to review, 👎 first.
function qualityCard() {
  const q = usage?.quality;
  if (!q) return "";
  const pct = (u, d) => (u + d ? `${Math.round((u / (u + d)) * 100)} %` : "—");
  const kinds = Object.entries(q.byKind ?? {});
  const reasons = Object.entries(q.reasons ?? {}).sort((a, b) => b[1] - a[1]);
  const STATUS = { new: "sin revisar", revisado: "revisado", bueno: "bueno", malo: "malo", caso_de_prueba: "caso de prueba" };
  return `<section class="card"><div class="sec">Calidad percibida <span class="meta">«¿Te sirvió?»</span></div>
    ${kinds.length ? kinds.map(([k, v]) => `<div class="u-row"><span>${esc(CASE_KIND[k] ?? k)}</span><b>${pct(v.up7, v.down7)}<small>7 d: 👍 ${v.up7} · 👎 ${v.down7} · 30 d: ${pct(v.up30, v.down30)} (${v.up30 + v.down30})</small></b></div>`).join("") : `<p class="muted small">Todavía nadie ha valorado un resultado.</p>`}
    ${reasons.length ? `<p class="muted small">Motivos de los 👎: ${reasons.map(([k, n]) => `${esc(RATE_REASONS.find(([x]) => x === k)?.[1] ?? k)} (${n})`).join(", ")}</p>` : ""}
    ${q.cases?.length ? `<details class="pf-plain"${q.cases.some((c) => !c.rating && c.status === "new") ? " open" : ""}><summary>Casos para revisar <span class="meta">${q.cases.length}</span></summary>${q.cases.map((c) => `<button type="button" class="u-person" data-action="case-open" data-id="${esc(c.id)}"><span class="u-garden">${c.rating ? "👍" : "👎"} ${esc(CASE_KIND[c.kind] ?? c.kind)}${c.name ? ` · ${esc(c.name)}` : ""}</span><b><small>${esc(STATUS[c.status] ?? c.status)}${c.internal ? " · tuyo" : ""} · ${esc(fmtDate(new Date(c.ts).toISOString().slice(0, 10)))}</small></b></button>`).join("")}</details>` : ""}</section>`;
}
// Real tokens per kind of AI call (from the provider's own count), to know what costs what.
function tokensCard() {
  const k = usage?.aiKinds ?? {};
  const rows = Object.entries(k).sort((a, b) => b[1].tin + b[1].tout - (a[1].tin + a[1].tout));
  if (!rows.length) return `<section class="card"><div class="sec">Tokens de la IA <span class="meta">30 días</span></div><p class="muted small">Aún no hay consultas con tokens registrados.</p></section>`;
  const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)} k` : String(n));
  const totIn = rows.reduce((a, [, v]) => a + v.tin, 0), totOut = rows.reduce((a, [, v]) => a + v.tout, 0);
  return `<section class="card"><div class="sec">Tokens de la IA <span class="meta">30 días · ${fmt(totIn)} entrada · ${fmt(totOut)} salida</span></div>
    ${rows.map(([name, v]) => `<div class="u-row"><span>${esc(KIND_LABEL[name] ?? name)}</span><b>${v.n}<small>media ${fmt(Math.round(v.tin / v.n))} ent. · ${fmt(Math.round(v.tout / v.n))} sal.</small></b></div>`).join("")}</section>`;
}
let pageTitles = null; // app/pages.json (generated with the blog): ref or path → real page title; falls back to the slug
const REF_LABEL = (ref) => pageTitles?.[ref] ?? ref.replace(/^planta-/, "Planta: ").replace(/^guia-/, "Guía: ").replace(/-/g, " ");
// Where people came from (links from the blog): who opened the app and who added a plant.
function refsCard() {
  const refs = usage?.refs ?? [];
  if (!refs.length) return `<section class="card"><div class="sec">Procedencia (blog)</div><p class="muted small">Aún nadie ha entrado desde una página del blog.</p></section>`;
  return `<section class="card"><div class="sec">Procedencia (blog)</div>${refs.map((r) => `<div class="u-row"><span>${esc(REF_LABEL(r.ref))}</span><b>${r.people}<small>${r.planted} ${r.planted === 1 ? "añadió una planta" : "añadieron una planta"}</small></b></div>`).join("")}</section>`;
}
const WEB_SRC = { direct: "Directo (sin origen)", google: "Google", search: "Otros buscadores", social: "Redes sociales", ai: "Asistentes de IA", other: "Otras webs" };
const WEB_BOTS = [["search", "Buscadores (Googlebot, Bingbot…)"], ["ai", "Robots de IA (GPTBot, ClaudeBot…)"], ["preview", "Previsualizaciones de enlaces (WhatsApp…)"], ["bot", "Otros robots"]];
const WEB_PAGE = (path) => pageTitles?.[path] ?? (path === "/" ? "Inicio (landing)" : path === "/es/plantas/" ? "Fichas de plantas (índice)" : path === "/es/guias/" ? "Guías (índice)" : REF_LABEL(path.replace(/^\/es\/(plantas|guias)\/([^/]+)\/$/, (_, t, s) => `${t === "plantas" ? "planta" : "guia"}-${s}`)));
// Chart range shared by «Aperturas» and «Visitas a la web»: the last 30 days, or the last 24 hours (hour by hour, local time).
let chartRange = "30d";
const rangeToggle = () => `<div class="seg" role="radiogroup" aria-label="Periodo del gráfico" style="margin:6px 0 10px">${[["30d", "30 días"], ["24h", "24 horas"]].map(([v, t]) =>
  `<button type="button" role="radio" aria-checked="${chartRange === v}" data-action="chart-range" data-range="${v}">${t}</button>`).join("")}</div>`;
// One bar per hour: `value(h)` is the height, `label(h)` the tooltip («hoy 14:00 · 3 aperturas»).
function hourChart(hours, value, label, ariaLabel) {
  const max = Math.max(4, ...hours.map(value));
  const bars = hours.map((h) => {
    const d = new Date(h.t);
    const when = `${d.toDateString() === new Date().toDateString() ? "hoy" : "ayer"} ${d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`;
    const text = `${when} · ${label(h)}`;
    return `<span class="u-bar ${value(h) ? "" : "zero"}" style="height:${Math.max(3, (value(h) / max) * 100)}%" tabindex="0" title="${esc(text)}" aria-label="${esc(text)}"></span>`;
  }).join("");
  return `<div class="u-chart" role="img" aria-label="${esc(ariaLabel)}">${bars}</div><div class="u-axis"><span>hace 24 h</span><span>ahora</span></div><div class="u-tip" aria-live="polite"></div>`;
}
// Which emails Noza gets when someone adds a plant, identifies one from a photo or runs a diagnosis (Worker: meta «notify»).
const NOTIFY_LABEL = { install: ["Cuando alguien instala la app", "La primera vez que abre Florvia desde el icono, y si es iPhone o Android"], plant: ["Cuando alguien añade una planta", "El nombre y si se añadió con IA o a mano"], identify: ["Cuando alguien identifica una planta con una foto", "La especie más probable; nunca la foto"], diagnose: ["Cuando alguien hace un diagnóstico", "La planta y los síntomas marcados"], rating_up: ["Cada 👍 de «¿Te sirvió?»", "Con el enlace al caso tal como lo vio"], rating_down: ["Cada 👎 de «¿Te sirvió?»", "Motivos, nota y enlace al caso; también un aviso en el móvil"] };
const NOTIFY_ICON = { install: "share", plant: "sprout", identify: "camera", diagnose: "alert", rating_up: "check", rating_down: "alert" };
function notifyCard() {
  const n = usage?.notify;
  if (!n) return "";
  return `<section class="card"><div class="sec">Avisos por correo de actividad</div>
    <p class="muted small">Un correo por cada vez, solo del uso real (no de tus dispositivos). Con un tope de 40 al día.</p>
    ${Object.entries(NOTIFY_LABEL).map(([k, [t, sub]]) => `<button type="button" class="switch-row" role="switch" aria-checked="${n[k]}" data-action="notify-toggle" data-kind="${k}"><span>${ICONS[NOTIFY_ICON[k]]}<span>${t}<small class="sub">${sub}</small></span></span><span class="switch" aria-hidden="true"></span></button>`).join("")}</section>`;
}
function webCard() {
  const w = usageWeb;
  if (!w) return "";
  if (w.error) return `<section class="card"><div class="sec">Visitas a la web</div><p class="muted small">${w.error === "missing" ? "Todavía no hay datos: falta publicar el Worker con las tablas de visitas." : w.error === "code" ? "El código guardado no es válido para ver las visitas." : "No se han podido cargar las visitas."}</p></section>`;
  const last = (n, key = "person") => w.days.slice(-n).reduce((a, d) => a + d[key], 0);
  const max = Math.max(4, ...w.days.map((d) => d.person));
  const bars = w.days.map((d) => {
    const label = `${fmtDate(d.date, { weekday: "short", day: "numeric", month: "short" })} · ${d.person} ${d.person === 1 ? "visita" : "visitas"} de personas`;
    return `<span class="u-bar ${d.person ? "" : "zero"}" style="height:${Math.max(3, (d.person / max) * 100)}%" tabindex="0" title="${esc(label)}" aria-label="${esc(label)}"></span>`;
  }).join("");
  const row = (icon, label, n, small = "") => `<div class="u-row">${ICONS[icon]}<span>${label}</span><b>${n}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const refs = usage?.refs ?? [];
  const fromBlog = refs.reduce((a, r) => a + r.people, 0), planted = refs.reduce((a, r) => a + r.planted, 0);
  const robots = w.totals.search + w.totals.ai + w.totals.preview + w.totals.bot;
  const crawled = w.crawled.search || w.crawled.ai ? `Han visitado ${w.crawled.search} ${w.crawled.search === 1 ? "página" : "páginas"} los buscadores y ${w.crawled.ai} los robots de IA.` : "Ningún buscador ni robot de IA ha visitado todavía el blog.";
  const hourly = chartRange === "24h";
  const chart = !hourly ? `<div class="u-chart" role="img" aria-label="Visitas de personas por día en los últimos 30 días">${bars}</div>
    <div class="u-axis"><span>${fmtDate(w.days[0].date)}</span><span>hoy</span></div>
    <div class="u-tip" aria-live="polite"></div>`
    : w.hours ? hourChart(w.hours, (h) => h.person, (h) => `${h.person} ${h.person === 1 ? "visita" : "visitas"}`, "Visitas de personas por hora en las últimas 24 horas")
      : `<p class="muted small">Todavía no hay datos por horas: se empiezan a guardar tras publicar la última versión.</p>`;
  return `<section class="card"><div class="sec">Visitas a la web <span class="meta">landing y blog · ${hourly ? "24 horas" : "30 días"}</span></div>
    <div class="u-tiles"><div><span>Hoy</span><b>${last(1)}</b></div><div><span>7 días</span><b>${last(7)}</b></div><div><span>30 días</span><b>${last(30)}</b></div></div>
    ${rangeToggle()}
    ${chart}
    ${w.pages.length ? `<div class="sec" style="margin-top:14px">Páginas más leídas</div>${w.pages.map((p) => row("notes", esc(WEB_PAGE(p.path)), p.n)).join("")}` : `<p class="muted small">Aún no hay visitas de personas.</p>`}
    ${w.sources.length ? `<div class="sec" style="margin-top:14px">De dónde llegan</div>${w.sources.map((s) => row("search", WEB_SRC[s.src] ?? s.src, s.n)).join("")}` : ""}
    <div class="sec" style="margin-top:14px">Recorrido</div>
    ${row("sprout", "Visitas de personas", last(30))}
    ${row("check", "Han abierto la app desde el blog", fromBlog, "desde que se mide")}
    ${row("plus", "Y han añadido una planta", planted)}
    <div class="sec" style="margin-top:14px">Robots <span class="meta">${robots} en 30 días · no cuentan como personas</span></div>
    ${WEB_BOTS.map(([k, label]) => row("database", label, w.totals[k])).join("")}
    <p class="muted small">${crawled}</p>
    <p class="muted small">Una <b>visita</b> es una persona en un día: si lee tres guías, cuenta una vez por cada página y una sola vez en el total. Sin cookies. Quien use un bloqueador de anuncios o «no rastrear» no aparece. Los robots se separan por cómo se identifican y solo se ven los que ejecutan JavaScript (Googlebot sí; muchos otros no): uno que se haga pasar por navegador cuenta como persona.</p></section>`;
}
// «Cuentas»: how many people are on each plan, and what each paying one pays (list price; the Worker's accounts.js).
const euros = (n) => n.toLocaleString("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
const PERIOD = { monthly: "al mes", yearly: "al año", lifetime: "una sola vez" };
const STORE = { polar: "web (Polar)", apple: "iPhone (Apple)" };
const dayOf = (ms) => fmtDate(new Date(ms).toISOString().slice(0, 10), { day: "numeric", month: "short", year: "numeric" });
const personName = (p) => p.label || p.email || `${p.kind === "garden" ? "Jardín" : p.kind === "device" ? "Móvil" : "Sin identificar"} ${p.code}`;
function planText(a) {
  if (!a) return "";
  if (a.plan === "free") return "Gratis";
  if (a.plan === "trial") return `Mes gratis hasta el ${fmtDate(a.ends)}`;
  if (a.plan === "gift") return "Premium regalado";
  return `${a.plan === "test" ? "Compra de prueba" : "De pago"} · ${a.price == null ? "plan sin identificar" : `${euros(a.price)} ${PERIOD[a.period]}`}`;
}
function accountsCard() {
  const a = usage?.accounts;
  if (!a) return "";
  const c = a.counts;
  const row = (label, n, small = "") => `<div class="u-row"><span>${label}</span><b>${n}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const kinds = [[a.kinds.monthly, "mensual"], [a.kinds.yearly, "anual"], [a.kinds.lifetime, "de por vida"]].filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(" · ");
  const order = { paid: 0, gift: 1, test: 2 };
  const list = [...a.list].sort((x, y) => order[x.plan] - order[y.plan] || (y.price ?? 0) - (x.price ?? 0));
  return `<section class="card"><div class="sec">Cuentas <span class="meta">ahora mismo</span></div>
    <div class="u-tiles"><div><span>Gratis</span><b>${c.free}</b></div><div><span>Mes gratis</span><b>${c.trial}</b></div><div><span>De pago</span><b>${c.paid}</b></div></div>
    ${row("Ingresos al mes por suscripciones", euros(a.perMonth), kinds)}
    ${c.gift ? row("Premium regalado", c.gift) : ""}
    ${c.test ? row("Compras de prueba", c.test, "no cuentan como de pago") : ""}
    <div class="sec" style="margin-top:14px">Quién tiene Premium</div>
    ${list.length ? list.map((p) => `<button type="button" class="u-person" data-action="person-open" data-id="${esc(p.id)}"><span class="u-garden">${esc(personName(p))}<small>${esc([STORE[p.from], p.renews ? "se renueva sola" : p.until ? `termina el ${dayOf(p.until)}` : ""].filter(Boolean).join(" · "))}</small></span><b>${esc(planText(p))}</b></button>`).join("") : `<p class="muted small">Todavía nadie.</p>`}
    <p class="muted small">Son precios de lista, antes de impuestos y comisiones. En los ingresos, un plan anual cuenta como la doceava parte, y no entran los planes de por vida ni las suscripciones canceladas. Lo cobrado de verdad está en Polar y en App Store Connect.</p></section>`;
}
function intentCard() {
  const i = usage?.intent;
  if (!i) return "";
  return `<section class="card"><div class="sec">Interés en Premium</div>
    <div class="u-row"><span>Han pulsado «Quiero»</span><b>${i.total}<small>${i.yearly} anual · ${i.monthly} mensual · ${i.lifetime} de por vida</small></b></div>
    ${i.recent.map((r) => `<div class="u-row"><span>${esc(r.contact || `Persona ${r.code}`)}</span><b>${esc({ monthly: "mensual", yearly: "anual", lifetime: "de por vida" }[r.choice])}<small>${fmtDate(new Date(r.ts).toISOString().slice(0, 10))}</small></b></div>`).join("")}</section>`;
}
// ---------- «Desde tu última visita» ----------
// A visit ends after half an hour without loading the panel. The start of the previous one is kept in this browser; the first time, the last 24 hours.
const VISIT_GAP = 30 * 60000;
let news = null; // the /news reply · null = not loaded (or the Worker doesn't have it yet)
let visit = null; // { since, first }
function startVisit() {
  const v = store.get("mj_panel_visit", null);
  const now = Date.now();
  const fresh = !v || now - v.last > VISIT_GAP;
  visit = fresh ? { since: v?.last ?? now - 86400000, first: !v } : { since: v.since, first: Boolean(v.first) };
  store.set("mj_panel_visit", { ...visit, last: now });
}
const whenOf = (ts) => new Date(ts).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function newsCard() {
  if (!news || !visit) return "";
  const known = (id) => usage.people.find((p) => p.id === id);
  const real = news.people.filter((p) => !known(p.id)?.idle), idle = news.people.length - real.length;
  const row = (icon, label, n, small = "", warn = false) => `<div class="u-row${warn ? " warn" : ""}">${ICONS[icon]}<span>${label}</span><b>${n}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const fails = news.aiFails.reduce((a, f) => a + f.n, 0);
  const rows = [
    news.people.length ? row("plus", "Personas nuevas", news.people.length, idle ? `${idle} sin actividad` : "") : "",
    news.active ? row("home", "Personas que la han usado", news.active) : "",
    news.plants ? row("sprout", "Plantas añadidas", news.plants) : "",
    news.sales ? row("check", "Compras nuevas", news.sales) : "",
    news.comments ? row("notes", "Comentarios", news.comments) : "",
    news.down ? row("alert", "Respuestas con 👎", news.down, "", true) : "",
    fails ? row("alert", "Veces que una IA no ha respondido", fails, [...new Set(news.aiFails.map((f) => `${modelName(f.model)}: ${WHY[f.why]?.[0] ?? f.why}`))].slice(0, 3).map(esc).join(" · "), true) : "",
    news.errors ? row("bug", "Errores de la app", news.errors, "", true) : "",
  ].join("");
  return `<section class="card"><div class="sec">${visit.first ? "Últimas 24 horas" : "Desde tu última visita"} <span class="meta">${esc(whenOf(news.since))}</span></div>
    ${rows || `<p class="muted small">Nada nuevo.</p>`}
    ${real.length ? `<div class="sec" style="margin-top:14px">Quién ha llegado</div>${real.slice(0, 5).map((p) => personRow(known(p.id) ?? { id: p.id, code: p.id.slice(0, 4).toUpperCase(), kind: p.id.length === 16 ? "garden" : "device" }, `desde ${esc(whenOf(p.ts))}`)).join("")}` : ""}</section>`;
}

// ---------- Qué IA responde ----------
const MODEL = { claude: "Claude", gemini: "Gemini", "workers-ai": "IA de Cloudflare" };
const modelName = (spec) => { const [kind, model = ""] = spec.split(":"); return `${MODEL[kind] ?? kind}${kind === "gemini" && /lite/.test(model) ? " Lite" : ""}`; };
// Reason → [short, what it means]. The reasons come from tryResult in the Worker.
const WHY = {
  credit: ["sin saldo", "Falta saldo o hay un problema de pago en la cuenta de Claude."], spend: ["límite de gasto", "Se ha llegado al límite de gasto puesto en la cuenta de Claude."],
  key: ["clave no válida", "Claude no acepta la clave de Florvia."], denied: ["petición no permitida", "Claude ha rechazado la consulta sin aclarar por qué. No indica falta de saldo. Puede ser que la persona esté en un país donde Claude no funciona."],
  rate: ["demasiadas consultas", "Más consultas a la vez de las que admite. Suele pasarse solo."], quota: ["cuota gratis agotada", "Se han acabado sus consultas gratis por ahora."],
  cap: ["tope tuyo alcanzado", "Ese día ya se habían hecho todas las consultas a Claude que permites."], slow: ["tardó demasiado", "No contestó a tiempo."],
  other: ["error de cuenta", "Un error de cuota o de cuenta sin más detalle."], fail: ["otro fallo", "Un error del modelo o de la conexión, o una respuesta que no se podía usar."],
};
function healthCard() {
  const h = usage?.health;
  if (!h) return "";
  const failed = h.models.filter((m) => m.fails.length);
  return `<section class="card"><div class="sec">Qué IA responde <span class="meta">30 días</span></div>
    <div class="u-row"><span>Consultas a Claude hoy<small>sin contar el chat</small></span><b>${h.claude.used}<small>de ${h.claude.limit} permitidas</small></b></div>
    ${h.models.map((m) => `<div class="u-row"><span>${esc(modelName(m.model))}</span><b>${plural(m.ok, "respuesta", "respuestas")}<small>${m.fails.length ? `${m.fails.reduce((a, f) => a + f.n, 0)} sin responder` : "ningún fallo"}</small></b></div>`).join("")}
    ${failed.length ? `<div class="sec" style="margin-top:14px">Por qué no respondieron</div>${failed.flatMap((m) => m.fails.map((f) => `<div class="u-row"><span>${esc(modelName(m.model))}: ${esc(WHY[f.why]?.[0] ?? f.why)}<small>${esc(WHY[f.why]?.[1] ?? "")}</small></span><b>${f.n}<small>última: ${esc(whenOf(f.last))}</small></b></div>`)).join("")}` : ""}
    <p class="muted small">${h.since ? `Se cuenta desde el ${esc(whenOf(h.since))}.` : "Aún no hay datos: se cuenta desde la próxima consulta."} Se pregunta en este orden, y si una no responde pasa a la siguiente. Por eso un fallo aquí no significa que la persona se quedara sin respuesta. Incluye tus pruebas.</p></section>`;
}
// Today's rejections by Claude, for the warning at the top of the AI card.
function claudeWarn() {
  const today = (usage?.health?.models ?? []).filter((m) => m.model.startsWith("claude")).flatMap((m) => m.fails).filter((f) => f.today && f.why !== "cap");
  return today.length ? `Hoy Claude no ha respondido ${plural(today.reduce((a, f) => a + f.today, 0), "vez", "veces")}: ${today.map((f) => WHY[f.why]?.[0] ?? f.why).join(", ")}. La app pasa entonces a la siguiente IA.` : "";
}

// ---------- Personas ----------
// Country and approximate city of the connection the first time they opened Florvia (worker/src/places.js). Only people who arrived since January 2027.
const countries = new Intl.DisplayNames(["es"], { type: "region" });
const countryName = (c) => { if (c === "T1") return "Red Tor"; try { return countries.of(c); } catch { return c; } };
const placeText = (w) => (w ? [countryName(w.country), w.city].filter(Boolean).join(" · ") : "");
const OS = { ios: "iPhone o iPad", android: "Android", other: "ordenador u otro" };
const personRow = (p, small) => `<button type="button" class="u-person" data-action="person-open" data-id="${esc(p.id)}"><span class="u-garden">${esc(personName(p))}${p.account ? `<small>${esc(planText(p.account))}</small>` : ""}${p.place ? `<small>${esc(placeText(p.place))}</small>` : ""}</span><b><small>${small}</small></b></button>`;
function peopleCard() {
  const line = (p) => personRow(p, `${plural(p.activeDays, "día", "días")} · última ${fmtDate(p.last)}<br>${plural(p.opens, "apertura", "aperturas")} · ${p.aiCalls} de IA`);
  const real = usage.people.filter((p) => !p.idle && p.id !== "anon"), idle = usage.people.filter((p) => p.idle && p.id !== "anon");
  const perCountry = {};
  for (const p of usage.people) if (p.place) perCountry[p.place.country] = (perCountry[p.place.country] ?? 0) + 1;
  const byCountry = Object.entries(perCountry).sort((a, b) => b[1] - a[1]);
  return `<section class="card"><div class="sec">Quién la usa <span class="meta">${real.length}</span></div>
    ${real.length ? real.map(line).join("") : `<p class="muted small">Todavía no hay uso real desde la fecha limpia.</p>`}
    ${idle.length ? `<details class="pf-plain"><summary>Sin actividad <span class="meta">${idle.length}</span></summary><p class="muted small">Abrieron Florvia una vez y no hicieron nada. Puede ser alguien que se fue enseguida o una prueba automática. También cuentan en «Personas activas».</p>${idle.map(line).join("")}</details>` : ""}
    ${byCountry.length ? `<details class="pf-plain"><summary>Por país <span class="meta">${byCountry.length}</span></summary>${byCountry.map(([c, n]) => `<div class="u-row"><span>${esc(countryName(c))}</span><b>${n}</b></div>`).join("")}<p class="muted small">Solo quien llegó desde enero de 2027, también sin actividad. Es una estimación por la conexión: la ciudad puede fallar, y con una VPN también el país.</p></details>` : ""}
    <p class="muted small">Toca una persona para ver qué ha hecho y ponerle nombre. Cada persona ve su «Código de uso» al final de Ajustes: así sabes quién es quién.</p></section>`;
}
// What each thing they did is called. The chat is left out on purpose (Noza, 30 Dec 2026).
const DID = {
  plant_add_ai: ["planta añadida con IA", "plantas añadidas con IA"], plant_add_manual: ["planta añadida a mano", "plantas añadidas a mano"], water_done: ["riego marcado", "riegos marcados"], water_skip_rain: ["riego saltado por lluvia", "riegos saltados por lluvia"],
  feed_done: ["abono marcado", "abonos marcados"], task_done: ["tarea hecha", "tareas hechas"], premium_intent: ["vez que pulsó «Quiero Premium»", "veces que pulsó «Quiero Premium»"], paywall_view: ["vez que vio Premium", "veces que vio Premium"],
  add_start: ["vez que empezó a añadir una planta", "veces que empezó a añadir una planta"], add_draft: ["planta a medio añadir", "plantas a medio añadir"], email_ok: ["email confirmado", "emails confirmados"], email_later: ["vez que dejó el email para otro día", "veces que dejó el email para otro día"],
  plant_duplicate: ["planta duplicada", "plantas duplicadas"], install_view: ["vez que vio la invitación a instalar", "veces que vio la invitación a instalar"],
};
const ASKED = { care: ["ficha pedida", "fichas pedidas"], care_explore: ["planta explorada", "plantas exploradas"], care_edit: ["ficha rellenada con IA", "fichas rellenadas con IA"], care_upgrade: ["ficha actualizada", "fichas actualizadas"], calendar: ["calendario del año", "calendarios del año"], place: ["consulta de «¿Dónde está mejor?»", "consultas de «¿Dónde está mejor?»"], suggest: ["consulta de «Qué planto aquí»", "consultas de «Qué planto aquí»"], identify: ["foto para reconocer", "fotos para reconocer"], diagnose: ["diagnóstico", "diagnósticos"], error: ["fallo de la IA", "fallos de la IA"], quota: ["fallo de la IA por cuota", "fallos de la IA por cuota"], limit: ["vez que topó con el límite de IA", "veces que topó con el límite de IA"], not_plant: ["foto o nombre que no era la planta", "fotos o nombres que no eran la planta"] };
function dayText(d) {
  const sum = {};
  for (const x of d.did) { const k = x.kind === "ai" ? `ai:${x.name.replace(/_hit$/, "")}` : x.name; sum[k] = (sum[k] ?? 0) + x.n; }
  const parts = Object.entries(sum).map(([k, n]) => { const t = k.startsWith("ai:") ? ASKED[k.slice(3)] : DID[k]; return t ? plural(n, t[0], t[1]) : ""; }).filter(Boolean);
  return { opens: sum.app_open ?? 0, text: parts.join(" · ") || "Solo abrió la app" };
}
let personView = null; // { id, data } · data: null = loading, { error } or the /person reply
async function openPerson(id) {
  personView = { id, data: null };
  personSheet();
  let data;
  try {
    const res = await fetch(`${API}/person?id=${id}`, { headers: headers() });
    data = res.ok ? await res.json() : { error: res.status === 401 ? "code" : (await res.json().catch(() => ({}))).error === "notfound" ? "notfound" : "ai" };
  } catch { data = { error: "network" }; }
  if (personView?.id !== id) return; // closed or another one opened meanwhile
  personView.data = data;
  if (!caseOpen) personSheet();
}
function personSheet() {
  if (!personView) return;
  caseOpen = false;
  const { id, data: d } = personView;
  const p = usage?.people?.find((x) => x.id === id) ?? usage?.accounts?.list.find((x) => x.id === id) ?? { id, code: id.slice(0, 4).toUpperCase(), kind: id.length === 16 ? "garden" : "device" };
  const head = `<div class="sheet-head"><h2>${esc(personName(p))}</h2><button class="btn small secondary" data-action="close">Cerrar</button></div>`;
  const rename = `<button type="button" class="btn block secondary" data-action="usage-label" data-id="${esc(id)}" data-name="${esc(p.label ?? "")}">${p.label ? "Cambiar el nombre" : "Ponerle nombre"}</button>`;
  if (!d) return openSheet(`${head}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>Cargando…</div>`);
  if (d.error) return openSheet(`${head}<p class="ai-status warn">${{ code: "El código guardado ya no vale.", notfound: "No hay uso registrado de esta persona.", network: "Sin conexión." }[d.error] ?? "No se ha podido cargar. Quizá falta publicar el servidor."}</p>${rename}`);
  const row = (label, value) => `<div class="u-row"><span>${label}</span><b>${value}</b></div>`;
  const plan = p.account ?? (p.plan ? p : null);
  openSheet(`${head}
    ${p.idle ? `<p class="ai-status">Abrió Florvia una vez y no hizo nada. Puede ser alguien que se fue enseguida o una prueba automática.</p>` : ""}
    <section class="card">${p.label && p.email ? row("Email", esc(p.email)) : ""}
      ${row("Código", esc(p.code))}
      ${row("Primera vez", esc(whenOf(d.first)))}
      ${p.place ? row("Desde dónde", `${esc(placeText(p.place))}<small>aproximado, la primera vez</small>`) : ""}
      ${row("La abre", d.installed ? `Instalada en ${OS[d.installed.os] ?? "otro"}<small>desde ${esc(whenOf(d.installed.ts))}</small>` : d.browser ? `En el navegador<small>${OS[d.browser.os] ?? "otro"}</small>` : "Sin datos")}
      ${plan ? row("Plan", esc(planText(plan))) : ""}
      ${d.devices > 1 ? row("Móviles o navegadores", d.devices) : ""}</section>
    <section class="card"><div class="sec">Qué ha hecho <span class="meta">${plural(d.days.length, "día", "días")}</span></div>
      ${d.days.slice(0, 60).map((x) => { const t = dayText(x); return `<div class="p-day"><b>${fmtDate(x.day, { weekday: "short", day: "numeric", month: "short" })}<small>${plural(t.opens, "apertura", "aperturas")}</small></b><p>${esc(t.text)}</p></div>`; }).join("")}
      ${d.days.length > 60 ? `<p class="muted small">Se ven los últimos 60 días de uso.</p>` : ""}</section>
    <section class="card"><div class="sec">Qué le respondió la IA <span class="meta">${d.cases.length || ""}</span></div>
      ${d.cases.length ? d.cases.map((c) => `<button type="button" class="u-person" data-action="case-open" data-id="${esc(c.id)}" data-from="person"><span class="u-garden">${caseState(c)} ${esc(CASE_KIND[c.kind] ?? c.kind)}${c.name ? ` · ${esc(c.name)}` : ""}${c.photo ? " 📷" : ""}</span><b><small>${esc(whenOf(c.ts))}</small></b></button>`).join("") : `<p class="muted small">Nada guardado. Las respuestas sin valorar se borran a los 60 días.</p>`}</section>
    ${rename}`);
}
const caseState = (c) => (c.rating === 1 ? "👍" : c.rating === 0 ? "👎" : "○");

// The whole report (needs the access code): real use only, from the Worker's D1 log (/stats2).
// «Real» = opened from florvia.app (or the old address), not from a device marked as Noza's, and since the
// clean start date. Tests and your own devices are listed apart and never added to the real numbers.
let usage = null; // null = loading · { error } · the /stats2 report
let usageWeb = null; // the /stats/web report (visits to the landing and the blog) · { error }
async function loadUsage() {
  try {
    const [res, webRes] = await Promise.all([fetch(`${API}/stats2?days=30`, { headers: headers() }), fetch(`${API}/stats/web?days=30`, { headers: headers() }).catch(() => null), pageTitles ? null : fetch("/app/pages.json").then((r) => r.ok ? r.json() : null).then((t) => { pageTitles = t; }).catch(() => {})]);
    usage = res.ok ? await res.json() : { error: res.status === 401 ? "code" : "ai" };
    usageWeb = webRes?.ok ? await webRes.json() : { error: webRes?.status === 404 ? "missing" : "ai" };
  } catch { usage = { error: "network" }; }
  usageView();
  if (usage.error) return;
  loadAnalyses(true);
  loadFeedback();
  loadNews();
}
async function loadNews() {
  if (!visit) startVisit();
  try {
    const res = await fetch(`${API}/news?since=${visit.since}`, { headers: headers() });
    if (!res.ok) return; // an older Worker: the card just isn't shown
    news = await res.json();
    usageView();
  } catch { /* the rest of the panel goes on without it */ }
}
const BUCKET_LABEL = { dev: "desde localhost (desarrollo)", none: "sin origen (scripts, curl)", internal: "de dispositivos marcados como tuyos", old: "de la dirección antigua", prod: "de producción", before: "anteriores a la fecha limpia" };
function usageView() {
  if (!code()) return loginView();
  if (!usage) return show(`<div class="ai-step"><span class="spinner" aria-hidden="true"></span>Cargando…</div>`);
  if (usage.error === "code") return loginView("Ese código ya no vale. Escribe el actual.");
  if (usage.error) return show(`<p class="ai-status warn">No se han podido cargar los datos. Prueba dentro de un rato.</p><button type="button" class="btn block secondary" data-action="reload">Reintentar</button>`);
  const days = usage.days;
  const activeSince = (n) => { const from = days[Math.max(0, days.length - n)].date; return usage.people.filter((p) => p.last >= from).length; };
  const sum = (key) => days.reduce((a, d) => a + (d.events[key] ?? 0), 0);
  const ai = days.reduce((a, d) => ({ calls: a.calls + d.ai.calls, hits: a.hits + d.ai.hits, errors: a.errors + d.ai.errors, limits: a.limits + d.ai.limits, quota: a.quota + (d.ai.quota ?? 0), notPlant: a.notPlant + (d.ai.notPlant ?? 0), ms: a.ms + d.ai.ms }), { calls: 0, hits: 0, errors: 0, limits: 0, quota: 0, notPlant: 0, ms: 0 });
  // Last day with a given kind of problem, and whether something went wrong today (shown as a warning at the top of the AI card).
  const lastAiDay = (key) => { const d = [...days].reverse().find((x) => (x.ai[key] ?? 0) > 0); return d ? `última vez: ${fmtDate(d.date)}` : "ninguna vez"; };
  const todayAi = days[days.length - 1]?.ai ?? {};
  const todayWarn = (todayAi.quota ?? 0) > 0 ? "Hoy la IA ha agotado su cuota: las personas ven «La IA está saturada»." : (todayAi.limits ?? 0) > 0 ? "Hoy se ha llegado al tope diario de consultas de IA." : (todayAi.errors ?? 0) > 0 ? `Hoy la IA ha fallado ${todayAi.errors} ${todayAi.errors === 1 ? "vez" : "veces"}.` : claudeWarn();
  const opens = days.map((d) => d.opens);
  const max = Math.max(4, ...opens);
  const bars = days.map((d, i) => {
    const label = `${fmtDate(d.date, { weekday: "short", day: "numeric", month: "short" })} · ${opens[i]} ${opens[i] === 1 ? "apertura" : "aperturas"} · ${d.people} ${d.people === 1 ? "persona" : "personas"}`;
    return `<span class="u-bar ${opens[i] ? "" : "zero"}" style="height:${Math.max(3, (opens[i] / max) * 100)}%" tabindex="0" title="${esc(label)}" aria-label="${esc(label)}"></span>`;
  }).join("");
  const total = ai.calls + ai.hits;
  const people = usage.people;
  const newWeek = people.filter((p) => p.first >= days[Math.max(0, days.length - 7)].date).length;
  const returning = people.filter((p) => p.activeDays >= 2).length;
  const synced = people.filter((p) => p.kind === "garden").length;
  const row = (icon, label, n, small = "") => `<div class="u-row">${ICONS[icon]}<span>${label}</span><b>${n}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const t = usage.tests;
  const buckets = Object.entries(t.byBucket).map(([k, n]) => `${n} ${BUCKET_LABEL[k] ?? k}`).join(" · ");
  const idle = people.filter((p) => p.idle).length;
  const visits = usageWeb?.days ? usageWeb.days.slice(-7).reduce((a, d) => a + d.person, 0) : null;
  const c = usage.accounts?.counts;
  show(`${newsCard()}
    ${todayWarn ? `<p class="ai-status warn">${esc(todayWarn)}</p>` : ""}
    ${group("Personas", `${activeSince(7)} esta semana`, `<section class="card"><div class="sec">Personas activas</div>
      <div class="u-tiles"><div><span>Hoy</span><b>${activeSince(1)}</b></div><div><span>7 días</span><b>${activeSince(7)}</b></div><div><span>30 días</span><b>${activeSince(30)}</b></div></div>
      ${row("sprout", "Personas en total", people.length, `${synced} con sincronización · ${people.length - synced} sin sincronizar`)}
      ${row("check", "Nuevas esta semana", newWeek)}
      ${row("refresh", "Han vuelto (2 o más días)", returning)}
      ${idle ? row("clock", "Sin actividad", idle, "una apertura y nada más") : ""}</section>
    ${peopleCard()}
    ${retentionCard()}`)}
    ${group("Cómo llega la gente", visits == null ? "" : `${plural(visits, "visita", "visitas")} esta semana`, `${webCard()}
    ${refsCard()}`)}
    ${group("Qué hacen", `${plural(sum("plant_add_ai") + sum("plant_add_manual"), "planta", "plantas")} en 30 días`, `
    <section class="card"><div class="sec">${chartRange === "24h" ? "Aperturas por hora" : "Aperturas por día"} <span class="meta">${chartRange === "24h" ? `24 horas · ${(usage.hours ?? []).reduce((a, h) => a + h.opens, 0)}` : `30 días · ${opens.reduce((a, b) => a + b, 0)}`}</span></div>
      ${rangeToggle()}
      ${chartRange === "24h" && usage.hours
        ? hourChart(usage.hours, (h) => h.opens, (h) => `${h.opens} ${h.opens === 1 ? "apertura" : "aperturas"} · ${h.people} ${h.people === 1 ? "persona" : "personas"}`, "Aperturas por hora en las últimas 24 horas").replace('class="u-tip"', 'class="u-tip" id="usageTip"')
        : `<div class="u-chart" role="img" aria-label="Aperturas por día en los últimos 30 días">${bars}</div>
      <div class="u-axis"><span>${fmtDate(days[0].date)}</span><span>hoy</span></div>
      <div class="u-tip" id="usageTip" aria-live="polite"></div>`}</section>
    ${funnelCard()}
    <section class="card"><div class="sec">Qué se hace <span class="meta">30 días</span></div>
      ${row("sprout", "Plantas añadidas", sum("plant_add_ai") + sum("plant_add_manual"), `${sum("plant_add_ai")} con IA · ${sum("plant_add_manual")} a mano`)}
      ${row("droplet", "Riegos marcados", sum("water_done") + sum("water_skip_rain"), sum("water_skip_rain") ? `${sum("water_skip_rain")} saltados por lluvia` : "")}
      ${row("flask", "Abonos marcados", sum("feed_done"))}
      ${row("check", "Tareas del checklist", sum("task_done"))}
      ${row("refresh", "Fichas actualizadas", sum("upgrade_done"))}</section>
    ${topicsCard()}`)}
    ${group("Premium", c ? `${c.paid} de pago` : "", `${accountsCard()}
    ${intentCard()}`)}
    ${group("Inteligencia artificial", plural(total, "consulta", "consultas"), `${healthCard()}
    <section class="card"><div class="sec">Inteligencia artificial <span class="meta ai-mark">✦ 30 días</span></div>
      ${usage.cap?.limit ? row("sparkle", "Consultas de hoy", usage.cap.used, `de ${usage.cap.limit} permitidas`) : ""}
      ${row("sparkle", "Consultas", total)}
      ${row("database", "Desde la memoria (gratis)", ai.hits, total ? `${Math.round((ai.hits / total) * 100)} %` : "")}
      ${row("clock", "Tiempo medio de respuesta", ai.calls ? `${Math.round(ai.ms / ai.calls / 1000)} s` : "—")}
      ${row("alert", "Tope diario alcanzado", ai.limits, lastAiDay("limits"))}
      ${row("alert", "Sin respuesta: ninguna IA tenía cuota", ai.quota, lastAiDay("quota"))}
      ${row("alert", "Sin respuesta: otros fallos", ai.errors, lastAiDay("errors"))}
      ${row("check", "No era una planta", ai.notPlant, "no cuenta como consulta")}
      <p class="muted small">«Tope diario» es el límite propio de la app (se avisa por correo al 80 % y al 100 %). «Sin respuesta» es que fallaron todas las IA, una detrás de otra, y la persona se quedó sin ella.</p></section>
    ${analysesCard()}
    ${qualityCard()}
    ${tokensCard()}`)}
    ${group("Comentarios y avisos", feedbackData?.newCount ? plural(feedbackData.newCount, "nuevo", "nuevos") : "al día", `
    ${feedbackAdminCards()}
    ${notifyCard()}
    <section class="card"><div class="sec">Avisos de comentarios nuevos</div>
      <p class="muted small">Te llega un correo cada vez que alguien manda un comentario. Aquí puedes recibir también un aviso en este dispositivo (en el iPhone, con este panel añadido a la pantalla de inicio).</p>
      <button type="button" class="btn block secondary" data-action="admin-push" data-on="${store.get("mj_panel_push", false) ? "0" : "1"}">${store.get("mj_panel_push", false) ? "Avisos en este dispositivo activados · desactivar" : "Avisarme en este dispositivo"}</button>
      ${adminPushMsg ? `<p class="ai-status ${/No |Sin /.test(adminPushMsg) ? "warn" : "ok"}">${esc(adminPushMsg)}</p>` : ""}</section>
`)}
    ${group("Ajustes y cómo se cuenta", "", `
    <p class="ai-status ok">Solo uso real desde el ${fmtDate(usage.cleanStart)}. Tus pruebas y tus dispositivos se cuentan aparte.</p>
    <section class="card"><div class="sec">Pruebas y dispositivos tuyos</div>
      <p class="muted small">${buckets ? `Fuera de las cifras: ${esc(buckets)}.` : "Nada fuera de las cifras por ahora."}</p>
      ${deviceId ? `<button type="button" class="btn block secondary" data-action="usage-mine" data-on="${usage.me.internal ? "0" : "1"}">${usage.me.internal ? "Este dispositivo está marcado como tuyo · quitar la marca" : "Marcar este dispositivo como mío"}</button>` : `<p class="muted small">Para marcar un dispositivo como tuyo, abre el panel en el mismo navegador donde usas Florvia.</p>`}</section>
    <section class="card"><div class="sec">Cómo se cuenta</div>
      <p class="muted small">Una <b>persona</b> es un jardín sincronizado (con email o clave, aunque tenga varios móviles) o, si no sincroniza, un móvil: si cambia de móvil o reinstala sin sincronizar, cuenta como otra. Las <b>aperturas</b> son veces que se abre la app. Solo se cuenta lo que llega de florvia.app (y de la dirección antigua), no de localhost ni de scripts, y tampoco lo de dispositivos marcados como tuyos.</p></section>
    <p class="group-foot">Los recuentos no llevan notas ni ubicación. Si alguien ha puesto su email en Florvia, aparece en «Personas». Los avisos por correo de actividad sí llevan el nombre de la planta y un código de la persona (nunca fotos ni correos). Los nombres que pones a las personas solo los ves tú.</p>
    <button type="button" class="btn block secondary" data-action="logout">Salir y olvidar el código en este dispositivo</button>`)}`);
}
// Noza's view of a saved case (link #caso=ID in the email, or «Casos para revisar»): what was asked and what the AI answered.
let caseView = null; // the /case/ID reply, or { error }
let caseOpen = false; // the sheet shows a case (it may have been opened from a person: then it can go back)
const caseHead = () => `<div class="sheet-head"><h2>Caso</h2><div class="row">${personView ? `<button class="btn small secondary" data-action="person-back">Volver</button>` : ""}<button class="btn small secondary" data-action="close">Cerrar</button></div></div>`;
async function openCase(id) {
  caseView = null;
  caseOpen = true;
  openSheet(`${caseHead()}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>Cargando…</div>`, "case");
  try {
    const res = await fetch(`${API}/case/${id}`, { headers: headers() });
    caseView = res.ok ? await res.json() : { error: res.status === 401 ? "code" : res.status === 404 ? "notfound" : "ai" };
  } catch { caseView = { error: "network" }; }
  if (caseOpen) caseSheet();
}
// What «Malo» did to the sheet of that species (POST /case/status → retired.why).
const RETIRED_MSG = { malo: "Ficha retirada: se escribirá de nuevo la próxima vez que alguien la pida.", bloqueada: "La ficha está bloqueada: no se retira. Te llega un correo para revisarla.", hoy_ya: "Esta ficha ya se retiró hoy: no se vuelve a retirar hasta mañana.", ya_regenerada: "La ficha ya se escribió de nuevo después de este caso: no se toca.", sin_ficha: "No hay ficha guardada de esta especie (quizá ya se retiró).", sin_especie: "Este caso no dice la especie: no se puede retirar su ficha." };
const CASE_STATUS = [["new", "Sin revisar"], ["revisado", "Revisado"], ["bueno", "Bueno"], ["malo", "Malo"], ["caso_de_prueba", "Caso de prueba"]];
function careCaseHtml(c) {
  const rows = SEASONS.filter((s) => c.seasons?.[s]).map((s) => `<div class="u-row"><span>${SEASON_LABEL[s]}</span><b>Riego cada ${c.seasons[s].water} d<small>${c.seasons[s].feed ? `abono cada ${c.seasons[s].feed} d` : "sin abono"}</small></b></div>`).join("");
  return `<section class="card"><b>${esc(c.commonName || c.species || "")}</b>${c.species ? ` <i class="muted">${esc(c.species)}</i>` : ""}
      <p class="muted small">Confianza ${esc(c.confidence ?? "—")}${c.provider ? ` · modelo ${esc(c.provider)}` : ""}${c.minTemp != null ? ` · aguanta hasta ${esc(c.minTemp)}°` : ""}</p>
      ${speciesFacts({ sunNeed: c.sunNeed, sunSensitive: c.sunSensitive, frostSensitive: c.frostSensitive })}</section>
    <section class="card"><div class="sec">Cuidados por estación</div>${rows}</section>
    ${c.tips ? `<section class="card">${tipsHtml(c.tips, 40)}</section>` : ""}
    ${c.notes ? `<section class="card"><div class="sec">Notas de la IA</div><p class="muted">${esc(c.notes)}</p></section>` : ""}
    ${c.alternatives?.length ? `<section class="card"><div class="sec">Alternativas</div>${c.alternatives.map((x) => `<div class="u-row"><span>${esc(x.commonName ?? x.species ?? "")}</span><b><small>${esc(x.species ?? "")}</small></b></div>`).join("")}</section>` : ""}`;
}
function caseSheet() {
  const head = caseHead();
  const c = caseView;
  if (!c) return openSheet(`${head}<div class="ai-step"><span class="spinner" aria-hidden="true"></span>Cargando…</div>`, "case");
  if (c.error) return openSheet(`${head}<p class="ai-status warn">${{ code: "Ese código no vale para ver los casos.", notfound: "Ese caso no existe o ya ha caducado (se guardan 180 días).", network: "Sin conexión." }[c.error] ?? "No se ha podido cargar el caso."}</p>`, "case");
  const out = c.output ?? {};
  const inp = c.input ?? {};
  let body = "";
  if (c.kind === "diagnose") {
    body = `<section class="card"><div class="sec">Lo que se le pidió</div>
        <p><b>${esc(inp.plant?.name ?? c.name)}</b>${inp.plant?.zone ? ` · ${esc(inp.plant.zone)}` : ""}</p>
        ${inp.symptoms?.length ? `<p class="muted small">Síntomas: ${esc(inp.symptoms.map((k) => DIAG_SYMPTOMS.find(([x]) => x === k)?.[1] ?? k).join(", "))}</p>` : ""}
        ${inp.note ? `<p class="muted">«${esc(inp.note)}»</p>` : ""}
        ${c.photo ? `<img class="hero-photo" src="${esc(c.photo)}" alt="" style="max-height:260px;object-fit:cover" />` : `<p class="muted small">Sin foto.</p>`}</section>
      ${out.photo === "otra_planta" || out.photo === "no_es_planta" ? `<section class="card"><b>${out.photo === "otra_planta" ? "La foto no era de esa planta" : "La foto no era de una planta"}</b>${out.photoSeen ? `<p class="muted small">Parecía ${esc(out.photoSeen)}.</p>` : ""}</section>` : diagResultHtml(out)}`;
  } else if (c.kind === "identify") {
    const conf = { alta: "Muy probable", media: "Probable", baja: "Poco seguro" };
    body = `<section class="card">${c.photo ? `<img class="hero-photo" src="${esc(c.photo)}" alt="" style="max-height:260px;object-fit:cover" />` : `<p class="muted small">Sin foto guardada.</p>`}</section>
      <section class="card"><div class="sec">Qué dijo la IA</div>${(out.candidates ?? []).map((x) => `<div class="u-row"><span><b>${esc(x.commonName)}</b> <i class="muted">${esc(x.species)}</i></span><b>${esc(conf[x.confidence] ?? x.confidence)}</b></div>`).join("") || `<p class="muted small">Sin candidatos.</p>`}</section>`;
  } else if (c.kind === "care" || c.kind === "explore") {
    body = `${inp.place ? `<p class="muted small">Pedida para: ${esc(inp.place)}</p>` : ""}${careCaseHtml(out)}`;
  } else if (c.kind === "place") {
    body = `<section class="card"><div class="sec">Lo que se le pidió</div><p><b>${esc(inp.name ?? c.name)}</b>${inp.current ? ` · ahora en ${esc(inp.current)}` : ""}</p><p class="muted small">Zonas: ${esc((inp.zones ?? []).join(", "))}</p></section><section class="card"><div class="sec">Qué dijo la IA <span class="ai-mark">✦</span></div>${placeAdviceHtml(out, inp.current ?? "")}</section>`;
  } else {
    body = `<section class="card"><div class="sec">Entrada</div><pre class="muted small" style="white-space:pre-wrap">${esc(JSON.stringify(inp, null, 2))}</pre></section><section class="card"><div class="sec">Respuesta</div><pre class="muted small" style="white-space:pre-wrap">${esc(JSON.stringify(out, null, 2))}</pre></section>`;
  }
  openSheet(`${head}
    <section class="card"><div class="row" style="justify-content:space-between;align-items:center"><b>${c.rating === 1 ? "👍 Le sirvió" : c.rating === 0 ? "👎 No le sirvió" : "Sin valorar"}</b><span class="muted small">${CASE_KIND[c.kind] ?? c.kind}${c.internal ? " · prueba tuya" : ""}</span></div>
      ${c.reasons?.length ? `<div class="chips" style="margin-top:8px">${c.reasons.map((k) => `<span class="chip on">${esc(RATE_REASONS.find(([x]) => x === k)?.[1] ?? k)}</span>`).join("")}</div>` : ""}
      ${c.note ? `<p class="muted">«${esc(c.note)}»</p>` : ""}
      <p class="muted small">${esc(c.person)} · ${esc(new Date(c.ts).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" }))}${c.version ? ` · versión ${esc(c.version)}` : ""}${c.provider ? ` · ${esc(c.provider)}` : ""}</p></section>
    ${body}
    <section class="card"><div class="sec">Revisión</div>
      <div class="chips">${CASE_STATUS.map(([k, t]) => `<button type="button" class="chip ${c.status === k ? "on" : ""}" data-action="case-status" data-id="${esc(c.id)}" data-status="${k}" aria-pressed="${c.status === k}">${t}</button>`).join("")}</div>
      ${c.kind === "care" || c.kind === "explore" ? `<p class="muted small">${c.retired ? esc(RETIRED_MSG[c.retired.why] ?? "") : "Si la marcas «Malo», la ficha de esta especie se retira y se escribe de nuevo la próxima vez que alguien la pida (salvo que esté bloqueada)."}</p>` : ""}</section>`, "case");
}

// ---------- Acciones ----------
const swReady = () => navigator.serviceWorker.register("/panel/sw.js", { scope: "/panel/" }).then(() => navigator.serviceWorker.ready);
const actions = {
  reload: () => { usage = null; usageView(); loadUsage(); },
  logout: () => { store.set("mj_ai_code", ""); usage = usageWeb = feedbackData = caseView = news = null; analyses.list = []; loginView(); },
  close: () => sheet.close(),
  "person-open": (d) => openPerson(d.id),
  "person-back": () => personSheet(),
  "admin-push": async (d) => {
    const on = d.on === "1";
    adminPushMsg = "";
    try {
      if (!("PushManager" in window) || !("Notification" in window)) throw new Error("No se pueden recibir avisos en este navegador.");
      if (on && (await Notification.requestPermission()) !== "granted") throw new Error("No se han concedido los permisos de avisos.");
      const reg = await swReady();
      let sub = await reg.pushManager.getSubscription();
      if (on) sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) });
      if (!sub) throw new Error("Sin suscripción en este dispositivo.");
      if (!(await post("/push/admin", { sub: sub.toJSON(), on }))?.ok) throw new Error("No se ha podido guardar en el servidor.");
      store.set("mj_panel_push", on);
      // The app used to hold this notice: turn it off there so it doesn't arrive twice.
      if (on && store.get("mj_admin_push", false)) {
        const old = await (await navigator.serviceWorker.getRegistration("/app/"))?.pushManager.getSubscription();
        if (!old || (await post("/push/admin", { sub: old.toJSON(), on: false }))?.ok) store.set("mj_admin_push", false);
      }
      adminPushMsg = on ? "Avisos activados en este dispositivo." : "Avisos desactivados en este dispositivo.";
    } catch (err) { adminPushMsg = err.message || "No se ha podido activar."; }
    usageView();
  },
  "fb-status": async (d) => { await post("/feedback/status", { id: Number(d.id), status: d.s }); loadFeedback(); },
  "usage-mine": async (d) => { await post("/internal", { on: d.on === "1" }); loadUsage(); },
  "usage-label": async (d) => {
    const name = prompt("Nombre para esta persona (vacío para quitarlo):", d.name ?? "");
    if (name === null) return;
    await post("/usage/label", { id: d.id, label: name });
    await loadUsage();
    if (sheet.open && personView?.id === d.id && !caseOpen) personSheet();
  },
  "topics-mine": () => { topicsMine = !topicsMine; usageView(); },
  "topics-range": (d) => { topicsAll = d.all === "true"; usageView(); },
  "topics-csv": () => download(`florvia-plantas-pedidas-${localToday()}.csv`, `\uFEFF${topicsCsv()}`, "text/csv"),
  "case-open": (d) => { if (d.from !== "person") personView = null; openCase(d.id); },
  "analyses-load": () => loadAnalyses(true),
  "analyses-more": () => loadAnalyses(false),
  "analyses-kind": (d) => { analyses.kind = d.kind; loadAnalyses(true); },
  "analyses-bad": () => { analyses.bad = !analyses.bad; loadAnalyses(true); },
  "analyses-mine": () => { analyses.mine = !analyses.mine; loadAnalyses(true); },
  "case-status": async (d) => {
    if (caseView?.id === d.id) { caseView.status = d.status; caseView.retired = null; caseSheet(); }
    const res = await post("/case/status", { id: d.id, status: d.status });
    const retired = res?.ok ? (await res.json().catch(() => ({}))).retired : null;
    if (retired && caseView?.id === d.id) { caseView.retired = retired; caseSheet(); }
    loadUsage();
  },
  "chart-range": (d) => { chartRange = d.range === "24h" ? "24h" : "30d"; usageView(); },
  "notify-toggle": async (d) => {
    const on = !usage?.notify?.[d.kind];
    if (usage?.notify) usage.notify[d.kind] = on; // optimistic
    usageView();
    const res = await post("/notify", { kind: d.kind, on });
    if (res?.ok) usage.notify = (await res.json()).notify;
    else if (usage?.notify) usage.notify[d.kind] = !on;
    usageView();
  },
};
document.addEventListener("click", (e) => {
  if (e.target === sheet) return sheet.close();
  const el = e.target.closest?.("[data-action]");
  if (el) actions[el.dataset.action]?.(el.dataset);
});
document.addEventListener("submit", (e) => {
  if (e.target.id !== "login") return;
  e.preventDefault();
  login(e.target.elements.code.value.trim());
});
sheet.addEventListener("close", () => { personView = null; caseOpen = false; });
// Tap or hover a bar to read its day.
for (const ev of ["pointerover", "focusin"]) document.addEventListener(ev, (e) => {
  const b = e.target.closest?.(".u-bar");
  const tip = b?.closest(".card")?.querySelector(".u-tip");
  if (tip) tip.textContent = b.getAttribute("aria-label");
});

// ---------- Inicio ----------
// #caso=ID comes from the emails: it opens that case on top of the report.
function start() {
  usage = null;
  usageView();
  if (!code()) return;
  startVisit();
  loadUsage();
  const id = new URLSearchParams(location.hash.slice(1)).get("caso") ?? "";
  if (/^[A-Za-z0-9]{6,20}$/.test(id)) { personView = null; history.replaceState(null, "", location.pathname); openCase(id); }
}
window.addEventListener("hashchange", start);
start();
