// What the app and the private panel (panel/) show the same way: icons, labels and the AI answers as people saw them.
// No state here: everything comes in as arguments.
import { tr, locale } from "./i18n.js";
import { SEASONS, SEASON_LABEL, seasonOf } from "./rules.js?v=20261230v";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const localToday = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
export function fmtDate(iso, opts = { day: "numeric", month: "short" }) {
  return new Date(iso + "T12:00:00").toLocaleDateString(locale(), opts);
}
export const DIAG_SYMPTOMS = [["amarillas", tr`Hojas amarillas`], ["marrones", tr`Puntas o hojas marrones`], ["mustia", tr`Hojas caídas o mustias`], ["manchas", tr`Manchas en las hojas`], ["bichos", tr`Bichos o plagas`], ["moho", tr`Moho o polvillo blanco`], ["enrolladas", tr`Hojas enrolladas`], ["sin_crecer", tr`No crece`], ["tallo_blando", tr`Tallo blando o con mal olor`], ["caen", tr`Se le caen hojas o flores`], ["sin_flor", tr`No florece`]];
export const SG_PREFS = [["facil", tr`Fácil de cuidar`], ["flores", tr`Con flores`], ["poca_agua", tr`Poca agua`], ["comestible", tr`Comestible`], ["mascotas", tr`Segura para mascotas`], ["perenne", tr`Hoja perenne`]];
export const RATE_REASONS = [["planta_equivocada", tr`Planta equivocada`], ["cuidados_no_encajan", tr`Cuidados que no encajan`], ["consejo_dudoso", tr`Consejo dudoso o peligroso`], ["generico", tr`Demasiado genérico`], ["otro", tr`Otro`]];
export const CASE_KIND = { place: tr`¿Dónde está mejor?`, care: tr`Ficha de cuidados`, identify: tr`Identificar por foto`, diagnose: tr`Diagnóstico`, suggest: tr`Ideas de plantas nuevas`, explore: tr`Explorar`, calendar: tr`Calendario del año` };
// Line icons for controls: they take the text colour, so the selected state can tint them.
// (Emoji stay for content: forecast, task rows, plant placeholders.)
const svg = (d) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  dots: svg('<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.4"/>'),
  droplet: svg('<path d="M7.5 19.4a7.2 7.2 0 0 0 9 0 6.5 6.5 0 0 0 1.6-8.5l-4.9-7.3a1.4 1.4 0 0 0-2.4 0l-4.9 7.3a6.5 6.5 0 0 0 1.6 8.5z"/>'),
  flask: svg('<path d="M9 3h6M10 9h4M10 3v6l-4 11a.7.7 0 0 0 .5 1h11a.7.7 0 0 0 .5-1l-4-11V3"/>'),
  check: svg('<path d="M5 12l5 5L20 7"/>'),
  circleCheck: svg('<circle cx="12" cy="12" r="9"/><path d="M9 12l2 2 4-4"/>'),
  pin: svg('<circle cx="12" cy="11" r="3"/><path d="M17.7 16.7l-4.3 4.2a2 2 0 0 1-2.8 0l-4.3-4.2a8 8 0 1 1 11.4 0z"/>'),
  cloud: svg('<path d="M7 18a4.6 4.4 0 0 1 0-9 5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7H7z"/>'),
  "cloud-rain": svg('<path d="M7 18a4.6 4.4 0 0 1 0-9 5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7"/><path d="M11 13v2m0 3v2m4-5v2m0 3v2"/>'),
  "cloud-storm": svg('<path d="M7 18a4.6 4.4 0 0 1 0-9 5 4.5 0 0 1 11 2h1a3.5 3.5 0 0 1 0 7h-1"/><path d="M13 14l-2 4h3l-2 4"/>'),
  "cloud-sun": svg('<path d="M9 3.5v1M4.3 5.3l.7.7M3 10h1M13.7 5.3l-.7.7"/><path d="M6 12.5a3.5 3.5 0 1 1 6.6-2"/><path d="M9.5 20a3.4 3.4 0 0 1 0-6.8 4 4 0 0 1 7.7 1.3h.6a2.8 2.8 0 0 1 0 5.5z"/>'),
  fog: svg('<path d="M5 5h3m4 0h9M3 10h11m4 0h1M5 15h5m4 0h7M3 20h9m4 0h3"/>'),
  wind: svg('<path d="M5 8h8.5a2.5 2.5 0 1 0-2.3-3.2M3 12h15.5a2.5 2.5 0 1 1-2.3 3.2M4 16h5.5a2.5 2.5 0 1 1-2.3 3.2"/>'),
  flame: svg('<path d="M12 11c2.3-3.3.2-7.8-1-9 0 3.4-2.2 5.3-3.7 6.7C5.9 10.1 5 12.3 5 14.3 5 18 8.1 21 12 21s7-3 7-6.7c0-1.7-1.2-4.4-2.3-5.6-2.1 3.4-3.3 3.4-4.7 2.3z"/>'),
  chart: svg('<path d="M3 3v18h18"/><path d="M7 16v-4M11 16V8M15 16v-6M19 16V5"/>'),
  database: svg('<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'),
  shovel: svg('<path d="M17 4l3 3M18.5 5.5L11 13M8.5 10.5l5 5-2.5 2.5a3.5 3.5 0 0 1-5 0l0 0a3.5 3.5 0 0 1 0-5z"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>'),
  chevron: svg('<path d="M9 6l6 6-6 6"/>'),
  x: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  scissors: svg('<circle cx="6" cy="7" r="3"/><circle cx="6" cy="17" r="3"/><path d="M8.6 8.6L19 19M8.6 15.4L19 5"/>'),
  bug: svg('<path d="M9 9V8a3 3 0 0 1 6 0v1"/><path d="M8 9h8a6 6 0 0 1 1 3v3a5 5 0 0 1-10 0v-3a6 6 0 0 1 1-3"/><path d="M3 13h4M17 13h4M12 20v-6M4 19l3.4-2M20 19l-3.4-2M4 7l3.8 2.8M20 7l-3.8 2.8"/>'),
  notes: svg('<path d="M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><path d="M9 7h6M9 11h6M9 15h4"/>'),
  calendar: svg('<path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M16 3v4M8 3v4M4 11h16"/>'),
  listView: svg('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'),
  gridView: svg('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  sync: svg('<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/>'),
  share: svg('<path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>'),
  bookmark: svg('<path d="M6 4h12v17l-6-4-6 4z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
  camera: svg('<path d="M5 7h1a2 2 0 0 0 2-2 1 1 0 0 1 1-1h6a1 1 0 0 1 1 1 2 2 0 0 0 2 2h1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2"/><circle cx="12" cy="13" r="3"/>'),
  bell: svg('<path d="M10 5a2 2 0 1 1 4 0 7 7 0 0 1 4 6v3a4 4 0 0 0 2 3H4a4 4 0 0 0 2-3v-3a7 7 0 0 1 4-6"/><path d="M9 17v1a3 3 0 0 0 6 0v-1"/>'),
  download: svg('<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 11l5 5 5-5M12 4v12"/>'),
  upload: svg('<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 9l5-5 5 5M12 4v12"/>'),
  refresh: svg('<path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/>'),
  alert: svg('<path d="M12 9v4M12 17h.01"/><path d="M10.4 3.9L2.6 17.5A1.8 1.8 0 0 0 4.1 20h15.8a1.8 1.8 0 0 0 1.5-2.5L13.6 3.9a1.8 1.8 0 0 0-3.2 0z"/>'),
  pot: svg('<path d="M5 10h14l-1.6 9.1a1 1 0 0 1-1 .9H7.6a1 1 0 0 1-1-.9z"/><path d="M12 10V6"/><path d="M12 6c0-2 1.5-3 3.5-3 0 2-1.5 3-3.5 3zM12 7.5C12 6 10.8 5 9 5c0 1.5 1.2 2.5 3 2.5z"/>'),
  ground: svg('<path d="M3 19h18M7 22h10"/><path d="M12 19v-8"/><path d="M12 11c0-3 2-5 5.5-5 0 3-2 5-5.5 5zM12 14c0-2.5-1.8-4-4.5-4 0 2.5 1.8 4 4.5 4z"/>'),
  rain: svg('<path d="M7 14.5A4 4 0 0 1 7.6 6.6 5.5 5.5 0 0 1 18 8.5a3 3 0 0 1-.5 6z"/><path d="M8 18l-1 2.5M12 18l-1 2.5M16 18l-1 2.5"/>'),
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z"/>'),
  home: svg('<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>'),
  umbrella: svg('<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.5a2 2 0 0 0 4 0"/><path d="M12 3v.01"/>'),
  "snow": svg('<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5 12 6l2.5-1.5M9.5 19.5 12 18l2.5 1.5"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  leaf: svg('<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15"/><path d="M5 19l7-7"/>'),
  drip: svg('<path d="M4 20h16M12 20v-5"/><path d="M12 15s-4-2.2-4-5a4 4 0 0 1 8 0c0 2.8-4 5-4 5z"/>'),
  sprout: svg('<path d="M12 20v-8"/><path d="M12 12c0-3 2-5 5.5-5 0 3-2 5-5.5 5zM12 14c0-2.5-1.8-4-4.5-4 0 2.5 1.8 4 4.5 4z"/>'),
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M4 7.5l8 5.5 8-5.5"/>'),
  sparkle: svg('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 16v4M17 18h4"/>'),
};
const SUN_NEED_FACT = { sun: ["sun", tr`Le gusta el sol directo`], partial: ["cloud", tr`Le gusta la luz media`], shade: ["umbrella", tr`Le gusta la sombra`] };
export const SEASON_ICON = { spring: "sprout", summer: "sun", autumn: "leaf", winter: "snow" };
const FIT_LV = { bien: ["check", "ok"], reservas: ["alert", "warn"], mal: ["x", "no"] };
export function speciesFacts({ sunNeed, sunSensitive, frostSensitive }) {
  const need = sunNeed || (sunSensitive ? "partial" : ""); // sensitivity needs a light need to work, so saving falls back to «media»
  const rows = [
    SUN_NEED_FACT[need] ?? ["cloud", tr`Luz que pide: la decide la IA`],
    sunSensitive ? ["sun", tr`Se le queman las hojas con el sol fuerte`] : null,
    ["snow", frostSensitive ? tr`Sensible a las heladas` : tr`No es sensible a las heladas`],
  ].filter(Boolean);
  return `<ul class="sp-facts">${rows.map(([icon, text]) => `<li>${ICONS[icon]}${text}</li>`).join("")}</ul>`;
}
// The four seasonal tips from the AI, today's season first.
export function tipsHtml(tips, lat) {
  if (!tips) return "";
  const now = seasonOf(localToday(), lat);
  const order = SEASONS.slice(SEASONS.indexOf(now)).concat(SEASONS.slice(0, SEASONS.indexOf(now)));
  return `<div class="tips"><div class="tips-title">${tr`Consejos por estación`} <span class="ai-mark">✦</span></div>${order.filter((k) => tips[k]).map((k) =>
    `<div class="tip ${k === now ? "now" : ""}">${ICONS[SEASON_ICON[k]]}<div><b>${SEASON_LABEL[k]}</b>${esc(tips[k])}</div></div>`).join("")}</div>`;
}
// The result of a diagnosis (urgency, summary, causes…), shared by the diagnosis sheet and Noza's case view.
export function diagResultHtml(r) {
  const LV = { alta: tr`Muy probable`, media: tr`Probable`, baja: tr`Posible` };
  const URG = { alta: ["warn", tr`Conviene actuar ya`], media: ["", tr`Conviene actuar esta semana`], baja: ["ok", tr`No es urgente`] };
  const [uc, ut] = URG[r.urgency] ?? URG.media;
  return `<p class="ai-status ${uc}">${esc(ut)}</p>
      ${r.summary ? `<p class="dg-summary">${esc(r.summary)}</p>` : ""}
      ${r.photo === "dudosa" ? `<p class="muted small">${tr`La foto no se ve con claridad${r.photoSeen ? ` ${tr`(parece ${esc(r.photoSeen)})`}` : ""}: el diagnóstico se apoya sobre todo en lo que has marcado.`}</p>` : ""}
      ${(r.causes ?? []).map((c) => `<section class="card dg-cause"><div class="dg-title"><b>${esc(c.title)} <span class="ai-mark">✦</span></b><span class="conf ${c.likelihood}">${LV[c.likelihood]}</span></div>
        <p class="dg-why">${esc(c.why)}</p>
        ${c.check ? `<div class="dg-label">${tr`Cómo comprobarlo`}</div><p class="dg-text">${esc(c.check)}</p>` : ""}
        <div class="dg-label">${tr`Qué hacer`}</div><p class="dg-text">${esc(c.action)}</p></section>`).join("")}
      ${r.watch ? `<section class="card dg-cause"><div class="dg-label first">${tr`Vigila`}</div><p class="dg-text">${esc(r.watch)}</p></section>` : ""}
      ${r.needMore ? `<p class="muted small">${tr`Para afinar más: ${esc(r.needMore)}`}</p>` : ""}
      <p class="muted small">${tr`Es una estimación de la IA, no una garantía. Si la planta empeora o no ves mejoría, pide consejo en un vivero.`}</p>`;
}
// The answer as rows: where it fits, the best zone and any seasonal move. `current` marks the zone it is in.
export function placeAdviceHtml(a, current = "") {
  if (!a?.zones?.length) return "";
  const row = (icon, title, text, level) => `<div class="fit-row"><span class="fit-ic ${level}">${ICONS[icon]}</span><div><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ""}</div></div>`;
  return `${a.summary ? `<p class="muted">${esc(a.summary)}</p>` : ""}
    ${a.zones.map((z) => { const [ic, lv] = FIT_LV[z.fit] ?? FIT_LV.reservas; return row(ic, `${z.name}${z.name === current ? ` ${tr`· está aquí`}` : ""}`, z.note, lv); }).join("")}
    ${a.best && a.best !== current ? row("pin", tr`Mejor en ${a.best}`, a.bestWhy, "info") : ""}
    ${(a.seasonal ?? []).map((x) => row("refresh", tr`${SEASON_LABEL[x.season] ?? x.season}: llévala a ${x.zone}`, x.why, "info")).join("")}`;
}
