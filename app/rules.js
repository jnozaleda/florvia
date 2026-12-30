// Care rules: what's due for each plant, and how the forecast changes it.
// Pure functions over plain data, so the same file can run later in the daily push job.
import { tr, labels, locale } from "./i18n.js";
import { INDOOR_SPECIES, INDOOR_NAMES } from "./indoor.js";

// Plants that live indoors get no weather: no frost, heat, wind or strong-sun alerts, and rain neither waters them nor delays their watering.
// The plant's own choice («¿Dónde vive?») wins; without one, a guess from its group, species or common name (content/conocimiento/interior.md).
const normName = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const SPECIES_NOISE = new Set(["x", "spp", "sp", "cv", "var", "subsp", "ssp", "f"]);
export function indoorGuess(plant) {
  if (plant.group) return plant.group === "interior";
  const words = normName(plant.species).split(" ").filter((w) => w && !SPECIES_NOISE.has(w));
  if (words.length && (INDOOR_SPECIES.includes(words.slice(0, 2).join(" ")) || INDOOR_SPECIES.includes(words[0]))) return true;
  const name = normName(plant.name);
  return INDOOR_NAMES.some((n) => name === n || name.startsWith(`${n} `));
}
export const isIndoor = (plant) => (typeof plant.indoor === "boolean" ? plant.indoor : indoorGuess(plant));
const rainHits = (plant) => Boolean(plant.rainReaches) && !isIndoor(plant);
const outdoors = (plants) => plants.filter((p) => !isIndoor(p));

export const CARE = labels(() => ({
  water: { label: tr`Regar`, done: tr`Regado`, icon: "💧" },
  feed: { label: tr`Abonar`, done: tr`Abonado`, icon: "🧪" },
  prune: { label: tr`Podar`, done: tr`Podado`, icon: "✂️" },
  treat: { label: tr`Tratar`, done: tr`Tratado`, icon: "🐞" },
  note: { label: tr`Nota`, done: tr`Nota`, icon: "📝" },
  task: { label: tr`Tarea`, done: tr`Tarea hecha`, icon: "☑️" },
}));

// ---------- Year calendar (checklist) ----------
// Each plant may carry `yearTasks` from the AI: [{ type, title, how, months: [1..12] }].
const monthOf = (iso) => Number(iso.slice(5, 7));
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// The run of consecutive months (wrapping the year) that contains today's month, as ISO dates;
// null if the task doesn't apply this month.
export function taskWindow(months, today) {
  const m = monthOf(today);
  if (!months.includes(m)) return null;
  const has = (k) => months.includes(((k - 1 + 12) % 12) + 1);
  let back = 0, fwd = 0;
  while (back < 11 && has(m - back - 1)) back++;
  while (fwd < 11 - back && has(m + fwd + 1)) fwd++;
  const y = Number(today.slice(0, 4));
  const sm = m - back, em = m + fwd;
  const sy = y + Math.floor((sm - 1) / 12), ey = y + Math.floor((em - 1) / 12);
  const smm = ((sm - 1 + 12) % 12) + 1, emm = ((em - 1 + 12) % 12) + 1;
  return { start: `${sy}-${pad(smm)}-01`, end: `${ey}-${pad(emm)}-${pad(lastDay(ey, emm))}`, lastMonth: fwd === 0, months: back + fwd + 1 };
}

// This month's year tasks for the given plants, with done = logged since the window opened.
// Each: { plant, i, task, window, done, ref }
export function monthTasks(plants, log, today) {
  const out = [];
  for (const plant of plants) {
    (plant.yearTasks ?? []).forEach((task, i) => {
      if (task.off) return; // «No aplica»: removed by the user
      if (task.matureOnly && plant.size === "small") return; // thinning fruit etc. doesn't apply to a small plant
      const window = taskWindow(task.months, today);
      if (!window) return;
      const ref = `${plant.id}:${i}`;
      const done = log.some((e) => e.type === "task" && e.ref === ref && e.date >= window.start);
      out.push({ plant, i, task, window, done, ref });
    });
  }
  return out.sort((a, b) => a.done - b.done || b.window.lastMonth - a.window.lastMonth || plantLabel(a.plant).localeCompare(plantLabel(b.plant)));
}

// Garden-wide jobs (clean, mulch, protect from cold) are done for every plant at once, so the
// week card shows one row per type with all its plants; one tick logs it on each. Harvesting is one
// row per species: two lemon trees are picked together, though the AI words each calendar its own way
// («Cosechar limones», «Cosechar limones maduros»). Pruning, repotting and treating stay per plant.
export const GROUPED_TYPES = labels(() => ({ clean: tr`Limpiar hojas secas y flores marchitas`, mulch: tr`Acolchar`, protect: tr`Proteger del frío` }));
// «Citrus × limon», «Citrus x limon» and «Citrus limon 'Eureka'» are the same species.
const speciesKey = (plant) => normName(plant.species).split(" ").filter((w) => w && !SPECIES_NOISE.has(w)).slice(0, 2).join(" ");
function groupKey(x, seen) {
  if (GROUPED_TYPES[x.task.type]) return x.task.type;
  const species = x.task.type === "harvest" && speciesKey(x.plant);
  if (!species) return null;
  // Two harvests of one plant (flowers and fruit) are different jobs: the second goes to its own row.
  const nth = seen[x.plant.id] = (seen[x.plant.id] ?? 0) + 1;
  return `harvest:${species}:${nth}`;
}
export function groupGardenTasks(items) {
  const out = [];
  const groups = {};
  const seen = {};
  for (const x of items) {
    const key = groupKey(x, seen);
    if (!key) { out.push({ members: [x], title: x.task.title, how: x.task.how, window: x.window, done: x.done }); continue; }
    if (!groups[key]) out.push(groups[key] = { members: [], type: x.task.type });
    groups[key].members.push(x);
  }
  for (const g of Object.values(groups)) {
    // A harvest keeps the shortest of its titles, with the explanation that goes with it.
    const lead = g.type === "harvest" ? g.members.reduce((a, m) => (m.task.title.length < a.task.title.length ? m : a)) : g.members[0];
    g.how = lead.task.how;
    g.title = g.members.length > 1 && GROUPED_TYPES[g.type] ? GROUPED_TYPES[g.type] : lead.task.title;
    g.done = g.members.every((m) => m.done);
    g.window = g.members.reduce((a, m) => (m.window.lastMonth < a.lastMonth ? m.window : a), g.members[0].window);
  }
  return out.sort((a, b) => a.done - b.done);
}

// ---------- Sun ----------
export const SUN_LABEL = labels(() => ({ sun: tr`Sol`, partial: tr`Media sombra`, shade: tr`Sombra` }));
export const SUN_NEED_LABEL = labels(() => ({ sun: tr`pleno sol`, partial: tr`media sombra`, shade: tr`sombra` }));
// The exposure a plant gets: its own choice, else its zone's («Sol de cada zona» in Ajustes).
export const exposureOf = (plant, zoneSun = {}) => plant.sun || zoneSun[plant.zone || ""] || null;
// How well an exposure suits what the plant asks for: "ok" | "warn" | "no" (null when unknown).
export function sunFit(need, sensitive, exposure) {
  if (!exposure) return null;
  if (sensitive) return { sun: "no", partial: "warn", shade: "ok" }[exposure];
  return ({ sun: { sun: "ok", partial: "warn", shade: "no" }, partial: { sun: "warn", partial: "ok", shade: "warn" }, shade: { sun: "no", partial: "warn", shade: "ok" } }[need ?? "sun"])[exposure];
}
// Frost/cold: the temperature at which this plant starts to suffer, or null if it isn't a worry.
// Its own minimum (the AI's minTemp); a plant marked sensitive to frost never gets less than 2°.
export function frostLimit(plant) {
  const min = Number.isFinite(plant.minTemp) ? plant.minTemp : null;
  if (plant.frostSensitive) return Math.max(min ?? LIMITS.frostC, LIMITS.frostC);
  return min;
}
// Sun-sensitive: burns in direct sun. Plants from before the light data fall back on the calendar's risk.
export const sunTender = (plant) => (plant.sunSensitive !== undefined ? Boolean(plant.sunSensitive) : Boolean(plant.risks?.includes("sunburn")));

// How strong the sun is where the garden is, for the next 3 days: from the forecast's UV index (it follows both latitude and
// season: Málaga in July ≈ 9, a northern town in winter ≈ 1). Without UV (older cached forecast) the day's maximum temperature stands in.
// Returns { level: "low" | "mid" | "high" | "extreme", uv } or null when there is no forecast.
export function sunStrength(weather) {
  if (!weather) return null;
  const span = weather.days.slice(weather.today, weather.today + 3);
  const uvs = span.map((d) => d.uv).filter(Number.isFinite);
  if (uvs.length) {
    const uv = Math.max(...uvs);
    return { level: uv >= 8 ? "extreme" : uv >= 6 ? "high" : uv >= 3 ? "mid" : "low", uv: Math.round(uv) };
  }
  const max = Math.max(...span.map((d) => d.max).filter(Number.isFinite));
  return Number.isFinite(max) ? { level: max >= 33 ? "extreme" : max >= 28 ? "high" : max >= 18 ? "mid" : "low", uv: null } : null;
}

// One line for the plant sheet when its light doesn't match, or null. The severity follows the sun where you are:
// a sun-sensitive plant in full sun is an emergency under strong sun and only a heads-up when the sun is weak.
export function sunAdvice(plant, zoneSun = {}, weather = null) {
  const exposure = exposureOf(plant, zoneSun);
  let fit = sunFit(plant.sunNeed, plant.sunSensitive, exposure);
  if (!fit || fit === "ok") return null;
  const asks = `${plant.sunSensitive ? tr`Es muy sensible al sol directo` : tr`Pide ${SUN_NEED_LABEL[plant.sunNeed ?? "sun"]}`}`;
  const move = plant.sunSensitive || plant.sunNeed === "shade" ? tr`sombra` : plant.sunNeed === "sun" ? tr`una zona más soleada` : tr`media sombra`;
  let text = tr`${asks} y recibe ${SUN_LABEL[exposure].toLowerCase()}: mejor en ${move}.`;
  const tooMuchSun = exposure !== "shade" && (plant.sunSensitive || plant.sunNeed === "shade" || (plant.sunNeed === "partial" && exposure === "sun"));
  const sun = tooMuchSun && !isIndoor(plant) ? sunStrength(weather) : null;
  if (sun) {
    const uv = sun.uv != null ? ` ${tr`(UV ${sun.uv})`}` : "";
    if (sun.level === "extreme") {
      if (plant.sunSensitive || exposure === "sun") fit = "no";
      text += ` ${tr`Aquí el sol aprieta mucho ahora${uv}: se le quemarán las hojas si no la mueves.`}`;
    } else if (sun.level === "high") {
      text += ` ${tr`El sol es fuerte ahora${uv}: no lo dejes para luego.`}`;
    } else if (sun.level === "low") {
      if (fit === "warn" && plant.sunSensitive) return null;
      fit = "warn";
      text += ` ${tr`Ahora el sol es suave${uv}, así que no corre prisa, pero en verano le quemará.`}`;
    }
  }
  return { level: fit, text };
}

// Why an exposure does or doesn't suit a plant, in one short sentence.
export function zoneReason(need, sensitive, exposure) {
  const fit = sunFit(need, sensitive, exposure);
  if (!fit) return "";
  if (fit === "ok") return tr`Recibe ${SUN_LABEL[exposure].toLowerCase()}: le va bien.`;
  if (sensitive) return exposure === "sun" ? tr`Demasiado sol: se le queman las hojas.` : tr`Sol directo unas horas: mejor donde le dé sombra a mediodía.`;
  const table = {
    sun: { partial: tr`Algo justa de luz: florecerá menos.`, shade: tr`Muy poca luz: no prosperará.` },
    partial: { sun: tr`Mucho sol: mejor con sombra a mediodía.`, shade: tr`Algo escasa de luz.` },
    shade: { sun: tr`Demasiado sol para una planta de sombra.`, partial: tr`Aguanta, pero prefiere más sombra.` },
  };
  return table[need ?? "sun"]?.[exposure] ?? "";
}

// «Explorar»: how a plant (its care sheet from the AI) fits the user's garden.
// Returns { verdict: "good" | "mid" | "bad", headline, chips, zones, rows, similar }.
export function fitReport(care, plants, zoneSun, season, place) {
  const rows = [];
  const names = (list) => list.map(plantLabel).join(", ").replace(/, ([^,]*)$/, ` ${tr`y`} $1`);
  const climate = [care.climateNote, care.minTemp != null ? tr`Aguanta hasta ${care.minTemp}°.` : ""].filter(Boolean).join(" ");
  rows.push({ kind: "climate", level: care.climateFit ?? "warn", title: tr`Clima`, text: climate || (care.frostSensitive ? tr`Sufre con las heladas.` : tr`Sin problemas de clima.`) });
  const every = care.seasons?.[season]?.water;
  if (every) {
    const like = plants.filter((p) => { const e = intervalFor(p, "water", season); return e && Math.abs(e - every) <= 1; });
    rows.push({
      kind: "water", level: every <= 2 ? "warn" : "ok", title: tr`Agua`,
      text: tr`${every <= 2 ? tr`Muy exigente: riego casi diario en maceta` : tr`Riego cada ${every} días`} en ${SEASON_LABEL[season].toLowerCase()}.${like.length ? ` ${tr`Parecido a ${names(like.slice(0, 3))}.`}` : ""}`,
    });
  }
  // Each of the user's zones against the light the plant asks for.
  const zoneNames = [...new Set([...plants.map((p) => p.zone || ""), ...Object.keys(zoneSun)])];
  const order = { ok: 0, warn: 1, no: 2, info: 3 };
  const zones = zoneNames.map((z) => {
    const level = sunFit(care.sunNeed, care.sunSensitive, zoneSun[z]) ?? "info";
    return { zone: z || tr`Sin zona`, level, text: zoneSun[z] ? zoneReason(care.sunNeed, care.sunSensitive, zoneSun[z]) : tr`Sin dato de sol: indícalo en Ajustes.` };
  }).sort((a, b) => order[a.level] - order[b.level] || a.zone.localeCompare(b.zone, "es"));
  const known = zones.filter((z) => z.level !== "info");
  rows.push({
    kind: "sun", level: !known.length ? "info" : known.some((z) => z.level === "ok") ? "ok" : known.some((z) => z.level === "warn") ? "warn" : "no", title: tr`Sol`,
    text: tr`Pide ${SUN_NEED_LABEL[care.sunNeed ?? "sun"]}${care.sunSensitive ? tr`; el sol directo le perjudica` : ""}.`,
  });
  const genus = String(care.species ?? "").split(" ")[0].toLowerCase();
  const kin = genus ? plants.filter((p) => String(p.species ?? "").split(" ")[0].toLowerCase() === genus) : [];
  if (kin.length) rows.push({ kind: "similar", level: "ok", title: tr`Parecidas en tu jardín`, text: tr`Ya tienes ${names(kin.slice(0, 3))}, de la misma familia.` });
  const level = (kind) => rows.find((r) => r.kind === kind)?.level;
  const bad = level("climate") === "no";
  const concern = rows.find((r) => r.level === "warn" || r.level === "no");
  const verdict = bad ? "bad" : concern ? "mid" : "good";
  const where = place || tr`tu zona`;
  return {
    verdict,
    headline: { good: tr`Encaja bien en ${where}`, mid: tr`Encaja con reservas en ${where}`, bad: tr`No es buena idea en ${where}` }[verdict],
    chips: [["climate", tr`Clima`], ["water", tr`Agua`], ["sun", tr`Sol`]].map(([kind, label]) => ({ kind, label, level: level(kind) ?? "info" })),
    zones,
    rows,
    similar: compareWith(care, plants, season),
  };
}

// The plant of the garden most like this one (same genus first, then closest watering) and how they differ.
export function compareWith(care, plants, season) {
  if (!plants.length) return null;
  const every = care.seasons?.[season]?.water;
  const genus = String(care.species ?? "").split(" ")[0].toLowerCase();
  const score = (p) => (String(p.species ?? "").split(" ")[0].toLowerCase() === genus ? 0 : 10) + Math.abs((intervalFor(p, "water", season) ?? 30) - (every ?? 30));
  const best = [...plants].sort((a, b) => score(a) - score(b))[0];
  const lines = [];
  const e2 = intervalFor(best, "water", season);
  if (every && e2) lines.push(Math.abs(e2 - every) <= 1 ? tr`Riego: parecido (cada ${every} días frente a ${e2}).` : every < e2 ? tr`Riego: más exigente (cada ${every} días frente a ${e2}).` : tr`Riego: más tranquila (cada ${every} días frente a ${e2}).`);
  if (best.sunNeed && care.sunNeed) lines.push(best.sunNeed === care.sunNeed ? tr`Luz: la misma (${SUN_NEED_LABEL[care.sunNeed]}).` : tr`Luz: pide ${SUN_NEED_LABEL[care.sunNeed]} (la tuya, ${SUN_NEED_LABEL[best.sunNeed]}).`);
  if (Number.isFinite(best.minTemp) && Number.isFinite(care.minTemp)) lines.push(care.minTemp === best.minTemp ? tr`Frío: aguanta lo mismo (${care.minTemp}°).` : care.minTemp > best.minTemp ? tr`Frío: aguanta menos (${care.minTemp}° frente a ${best.minTemp}°).` : tr`Frío: aguanta más (${care.minTemp}° frente a ${best.minTemp}°).`);
  return lines.length ? { plant: best, lines } : null;
}

// Weather-driven checks for the week, beyond the alerts: rain spells (fungus, snails), cold
// nights above frost, heat for sun-sensitive plants. Each: { kind, code? (the irrigation ones), title, text, plantIds }
export function weatherChecks(allPlants, weather, today, zoneSun = {}) {
  if (!weather) return [];
  const plants = outdoors(allPlants);
  const { days, today: t } = weather;
  const recent = days.slice(Math.max(0, t - 2), t + 1);
  const week = days.slice(t, t + 7);
  const out = [];
  const names = (list) => list.map(plantLabel).join(", ").replace(/, ([^,]*)$/, ` ${tr`y`} $1`);
  const wet = recent.reduce((sum, d) => sum + d.rain, 0) >= 15 || recent.filter((d) => d.rain >= 2).length >= 2;
  if (wet) {
    const fungus = plants.filter((p) => rainHits(p) && p.risks?.includes("fungus"));
    const snails = plants.filter((p) => rainHits(p) && p.risks?.includes("snails"));
    const hit = [...new Set([...fungus, ...snails])];
    if (hit.length) {
      const what = fungus.length && snails.length ? tr`hongos y caracoles` : fungus.length ? tr`hongos` : tr`caracoles y babosas`;
      out.push({ kind: "rain", title: tr`Tras los días de lluvia`, text: tr`Revisa ${what} en ${names(hit)}.`, plantIds: hit.map((p) => p.id) });
    }
  }
  // Cold nights: within 3° above each plant's own limit (those already in the frost alert are left out).
  const cool = plants.map((p) => {
    const lim = frostLimit(p);
    if (lim == null || week.slice(0, 3).some((d) => d.min <= lim)) return null;
    const d = week.find((x) => x.min > lim && x.min <= lim + 3);
    return d && { p, d };
  }).filter(Boolean);
  if (cool.length) {
    const first = cool.reduce((a, h) => (h.d.date < a.date ? h.d : a), cool[0].d);
    out.push({ kind: "cold", title: tr`Noches frías ${whenLabel(today, first.date)} (${Math.round(first.min)}°)`, text: tr`Ten a mano protección para ${names(cool.map((h) => h.p))}.`, plantIds: cool.map((h) => h.p.id) });
  }
  const hot = week.find((d) => d.max >= LIMITS.heatC);
  const strongSun = week.find((d) => d.uv >= LIMITS.uvStrong);
  const sunny = plants.filter((p) => sunTender(p) && exposureOf(p, zoneSun) !== "shade");
  if ((hot || strongSun) && sunny.length) {
    out.push({
      kind: "heat",
      title: hot ? tr`Calor ${whenLabel(today, hot.date)} (${Math.round(hot.max)}°)` : tr`Sol muy fuerte ${whenLabel(today, strongSun.date)} (UV ${Math.round(strongSun.uv)})`,
      text: tr`Da sombra en las horas centrales a ${names(sunny)}.`, plantIds: sunny.map((p) => p.id),
    });
  }
  // Automatic irrigation: tell when the timer could pause (rain reached them) or needs checking (heat).
  const auto = plants.filter(irrigated);
  // The same sum as the «Hoy» card (irrigationRain), so the 08:00 push and the app never disagree.
  const pause = irrigationRain(auto, weather, today).pause;
  if (pause.length) {
    const list = pause.flatMap((z) => z.plants);
    out.push({ kind: "rain", code: "irrigation-pause", title: tr`Riego automático: puedes pausarlo`, text: tr`Entre lo que ha llovido y lo que viene, unos ${pause[0].past + pause[0].soon} mm. ${names(list).replace(/^./, (c) => c.toUpperCase())} ${list.length === 1 ? tr`no necesita` : tr`no necesitan`} el riego estos días.`, plantIds: list.map((p) => p.id) });
  }
  if (hot && auto.length) {
    out.push({ kind: "heat", code: "irrigation-check", title: tr`Calor: revisa el goteo (${Math.round(hot.max)}° ${whenLabel(today, hot.date)})`, text: tr`Comprueba que el riego automático llega bien a ${names(auto)} o añade un riego más.`, plantIds: auto.map((p) => p.id) });
  }
  return out;
}

// Thresholds (tunable once there's real use behind them).
export const LIMITS = { rainSkipMm: 5, rainProb: 60, heatC: 32, heatwaveC: 35, frostC: 2, gustKmh: 50, uvStrong: 8, rainPauseMm: 8, waitLate: 3, waitLatePot: 2 };

const DAY = 86400000;
export const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
export const addDays = (iso, n) => isoDay(new Date(iso + "T12:00:00Z").getTime() + n * DAY);
export const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / DAY);

export function lastDone(log, plantId, type) {
  let last = null;
  for (const e of log) if (e.plantId === plantId && e.type === type && (!last || e.date > last)) last = e.date;
  return last;
}

// ---------- Seasons ----------
// Meteorological seasons (whole months: spring = March–May in the north), flipped south of the
// equator. Each plant keeps a water/feed interval per season; the one in force is today's.
export const SEASONS = ["spring", "summer", "autumn", "winter"];
export const SEASON_LABEL = labels(() => ({ spring: tr`Primavera`, summer: tr`Verano`, autumn: tr`Otoño`, winter: tr`Invierno` }));
const pad = (n) => String(n).padStart(2, "0");

export function seasonOf(iso, lat) {
  const m = Number(iso.slice(5, 7));
  const north = lat < 0 ? ((m + 5) % 12) + 1 : m;
  return SEASONS[Math.floor(((north + 9) % 12) / 3)];
}

// First day of the season that contains `iso`.
export function seasonStart(iso, lat) {
  const season = seasonOf(iso, lat);
  let y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  for (let i = 0; i < 2; i++) {
    const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y;
    if (seasonOf(`${py}-${pad(pm)}-01`, lat) !== season) break;
    m = pm; y = py;
  }
  return `${y}-${pad(m)}-01`;
}

export function nextSeasonStart(iso, lat) {
  const start = seasonStart(iso, lat);
  let y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7)) + 3;
  if (m > 12) { m -= 12; y += 1; }
  return `${y}-${pad(m)}-01`;
}

// Plants saved before the seasonal sheet have one interval for the whole year.
export function intervalFor(plant, type, season) {
  const s = plant.seasons?.[season];
  if (s) return type === "water" ? s.water : s.feed;
  return type === "water" ? plant.waterEvery : plant.feedEvery;
}

// Next due date for a recurring care type in today's season, or null if it doesn't apply now
// (no interval, or feeding paused this season).
// What the user calls the plant: its own name (nick, e.g. «Limonero del patio») or its type.
export const plantLabel = (plant) => plant.nick || plant.name;

// Automatic irrigation running for this plant: it has it (autoWater) and its zone hasn't paused it.
export const irrigated = (plant) => Boolean(plant.autoWater && !plant.irrigationOff);

export function nextDue(plant, log, type, today, lat) {
  // Automatic irrigation waters it: no watering turns (weather checks speak to the timer instead).
  if (type === "water" && irrigated(plant)) return null;
  const every = intervalFor(plant, type, seasonOf(today, lat));
  if (!every) return null;
  // Irrigation just paused: the timer watered it until then, so count from the pause.
  const since = [lastDone(log, plant.id, type) ?? plant.created, type === "water" ? plant.irrigationOffSince : null].filter(Boolean).sort().pop();
  const due = addDays(since, every);
  // Feeding resumes with the season: count from its first day, not from last year's feed.
  if (type === "feed") {
    const start = seasonStart(today, lat);
    if (due < start) return start;
  }
  return due;
}

// Care due on each of the next `days` days (tomorrow onwards), following each season's interval.
// Something due today or overdue is assumed done today, so its next turn is counted from today.
// A watering that waits for the rain (`waiting`: plant id → day of the rain) is counted from that day.
// Returns [{ date, items: [{ plant, type }] }], one entry per day, empty days included.
export function upcomingTasks(plants, log, today, lat, days = 7, waiting = {}) {
  const out = Array.from({ length: days }, (_, i) => ({ date: addDays(today, i + 1), items: [] }));
  const last = addDays(today, days);
  for (const plant of plants) {
    for (const type of ["water", "feed"]) {
      let due = nextDue(plant, log, type, today, lat);
      if (!due) continue;
      if (due <= today) {
        const every = intervalFor(plant, type, seasonOf(today, lat));
        due = every ? addDays((type === "water" && waiting[plant.id]) || today, every) : null;
      }
      for (let guard = 0; due && due <= last && guard < 60; guard++) {
        out[daysBetween(today, due) - 1]?.items.push({ plant, type });
        const every = intervalFor(plant, type, seasonOf(due, lat));
        due = every ? addDays(due, every) : null;
      }
    }
  }
  for (const d of out) d.items.sort((a, b) => a.type.localeCompare(b.type) || plantLabel(a.plant).localeCompare(plantLabel(b.plant)));
  return out;
}

// Weather facts for the next few days, relative to today.
function outlook(weather) {
  if (!weather) return null;
  const { days, today } = weather;
  const at = (i) => days[today + i] ?? null;
  const next = (n) => days.slice(today, today + n);
  return {
    heat: next(2).find((d) => d.max >= LIMITS.heatC) ?? null,
    heatwave: next(3).find((d) => d.max >= LIMITS.heatwaveC) ?? null,
    frost: next(3).find((d) => d.min <= LIMITS.frostC) ?? null,
    wind: next(2).find((d) => d.gust >= LIMITS.gustKmh) ?? null,
  };
}

// Whether the rain of day `i` is enough to count as a watering, in mm (0 = not enough): LIMITS.rainSkipMm on the day itself, or together
// with the day before (4 + 4 mm). The day before only adds up if it came after `since`, the last watering. Forecast days need LIMITS.rainProb.
function rainEnough(weather, i, since = "") {
  const mm = (k) => { const d = weather.days[k]; return d && d.date > since && (k < weather.today || d.rainProb >= LIMITS.rainProb) ? d.rain : 0; };
  const own = mm(i);
  if (own >= LIMITS.rainSkipMm) return own;
  const before = mm(i - 1);
  return own >= 1 && before < LIMITS.rainSkipMm && own + before >= LIMITS.rainSkipMm ? own + before : 0;
}

// Rain that already fell counts as a watering for plants it reaches: for each one, the latest day with enough rain (rainEnough)
// since its last watering (past days only; today's rain is still a forecast). Returns log entries to add, with a fixed id per
// plant and day so two phones agree and an entry the user undid (a tombstone in `deleted`) doesn't come back.
export function rainCredits(plants, log, weather, today, deleted = {}) {
  if (!weather) return [];
  const known = new Set(log.map((e) => e.id));
  const out = [];
  for (const plant of plants) {
    if (!rainHits(plant) || irrigated(plant)) continue;
    const since = lastDone(log, plant.id, "water") ?? plant.created ?? "";
    let day = null, mm = 0;
    for (let i = weather.today - 1; i >= 0 && !day; i--) {
      if (weather.days[i].date >= today) continue;
      mm = rainEnough(weather, i, since);
      if (mm) day = weather.days[i];
    }
    if (!day) continue;
    const id = `rain-${plant.id}-${day.date}`;
    if (known.has(id) || id in deleted) continue;
    out.push({ id, plantId: plant.id, type: "water", date: day.date, time: "", note: tr`Lluvia`, auto: true, mm: Math.round(mm) });
  }
  return out;
}

// ---------- Waiting for the rain ----------
// The next enough rain for a plant within today and the two days after: { date, mm, hot }, or null. `hot` is a day of heat before it arrives.
function rainAhead(plant, weather, since) {
  if (!weather || !rainHits(plant)) return null;
  const { today: t, days } = weather;
  for (let i = t; i <= t + 2 && i < days.length; i++) {
    const mm = rainEnough(weather, i, since);
    if (mm) return { date: days[i].date, mm: Math.round(mm), hot: days.slice(t, i).find((d) => d.max >= LIMITS.heatC) ?? null };
  }
  return null;
}
// How late a watering may be on the day the rain arrives: less in a pot, which dries sooner, and never more than one whole turn.
const waitLimit = (plant, every) => Math.min(plant.inPot ? LIMITS.waitLatePot : LIMITS.waitLate, every);

// The waits to remember until the next look, so that if the rain fails we can say so. `prev` and the result: plant id → { from: day the wait
// began, on: day the rain was expected, mm }. A plant leaves the list once it is no longer due (watered, or the rain did it).
export function nextWaits(prev, tasks, today) {
  const out = {};
  for (const t of tasks) {
    if (t.type !== "water") continue;
    const old = prev?.[t.plant.id];
    if (t.advice?.kind === "wait") out[t.plant.id] = { from: old?.from ?? today, on: t.advice.on, mm: t.advice.mm };
    else if (old) out[t.plant.id] = old;
  }
  return out;
}
// Why a watering that was waiting is due after all.
function missedText(wait, weather, today) {
  if (wait.on >= today) return tr`La previsión ha cambiado y no conviene esperar más a la lluvia: riega hoy`;
  const fell = Math.round(weather.days.slice(0, weather.today).filter((d) => d.date >= wait.from).reduce((a, d) => a + d.rain, 0));
  if (fell < 1) return tr`No ha llovido lo que se esperaba: riega hoy`;
  return fell < wait.mm ? tr`Solo ${fell === 1 ? tr`ha caído` : tr`han caído`} ${fell} de los ${wait.mm} mm previstos: riega hoy` : tr`Han caído ${fell} mm, pero no bastan: riega hoy`;
}

// Automatic irrigation against the rain, per zone. Rain that fell in the last two days plus what's forecast (today and the next two
// days, only likely rain) adding up to LIMITS.rainPauseMm or more → «pause it»; a paused zone is only mentioned once no more rain is expected, to switch it back on (while it rains there is nothing to say). Only plants the rain reaches count. Returns { pause: [{ zone, plants, past, soon }], resume: [{ zone, plants, soon }] }.
export function irrigationRain(plants, weather, today, paused = []) {
  const out = { pause: [], resume: [] };
  if (!weather) return out;
  const { days, today: t } = weather;
  const sum = (list) => Math.round(list.reduce((a, d) => a + d.rain, 0));
  const past = sum(days.slice(Math.max(0, t - 2), t));
  const soon = sum(days.slice(t, t + 3).filter((d) => d.rainProb >= LIMITS.rainProb));
  const zones = new Map();
  for (const p of plants) if (p.autoWater && rainHits(p)) zones.set(p.zone || "", [...(zones.get(p.zone || "") ?? []), p]);
  for (const [zone, list] of zones) {
    if (paused.includes(zone)) { if (soon < LIMITS.rainSkipMm) out.resume.push({ zone, plants: list, soon }); }
    else if (past + soon >= LIMITS.rainPauseMm) out.pause.push({ zone, plants: list, past, soon });
  }
  return out;
}

// Tasks to show today: overdue or due within `horizon` days, adjusted for the weather. `waits` are the ones remembered by nextWaits.
// Each task: { plant, type, due, days (negative = overdue), advice?: { kind, text } }. Kinds: "wait" (don't water, the rain will: also
// `on` and `mm`), "urgent" (heat: water today) and "missed" (it was waiting for a rain that fell short or changed).
export function dueTasks(plants, log, weather, today, lat, horizon = 2, waits = {}) {
  const o = outlook(weather);
  const tasks = [];
  for (const plant of plants) {
    for (const type of ["water", "feed"]) {
      const due = nextDue(plant, log, type, today, lat);
      if (!due) continue;
      let days = daysBetween(today, due);
      let advice = null;
      if (type === "water" && o && !isIndoor(plant)) {
        const rain = rainAhead(plant, weather, lastDone(log, plant.id, "water") ?? plant.created ?? "");
        const every = intervalFor(plant, "water", seasonOf(today, lat));
        if (rain && !rain.hot && daysBetween(due, rain.date) <= waitLimit(plant, every)) {
          advice = { kind: "wait", on: rain.date, mm: rain.mm, text: tr`Se esperan ${rain.mm} mm ${whenLabel(today, rain.date)}: espera a la lluvia` };
        } else if (rain?.hot && days <= 0) {
          advice = { kind: "urgent", text: tr`${Math.round(rain.hot.max)}° ${whenLabel(today, rain.hot.date)}: riega hoy, sin esperar a la lluvia` };
        } else if (o.heat && days <= (rain ? 0 : 2)) {
          advice = { kind: "urgent", text: tr`${Math.round(o.heat.max)}° ${whenLabel(today, o.heat.date)}: riega hoy, mejor al amanecer o al atardecer` };
          days = Math.min(days, 0);
        } else if (waits[plant.id] && days <= 0) {
          advice = { kind: "missed", text: missedText(waits[plant.id], weather, today) };
        }
      }
      if (days <= horizon) tasks.push({ plant, type, due, days, advice });
    }
  }
  return tasks.sort((a, b) => a.days - b.days || plantLabel(a.plant).localeCompare(plantLabel(b.plant)));
}

// Garden-wide alerts: frost, wind, heatwave. Each: { level: "warn"|"danger", icon, title, text }
export function weatherAlerts(allPlants, weather, today) {
  const o = outlook(weather);
  const plants = outdoors(allPlants);
  if (!o || (allPlants.length && !plants.length)) return [];
  const alerts = [];
  const names = (list) => list.map(plantLabel).join(", ");
  // Per plant: the next 3 days against its own limit (frostLimit), not one fixed temperature.
  const upcoming = weather.days.slice(weather.today, weather.today + 3);
  const hits = plants.map((p) => {
    const lim = frostLimit(p);
    const d = lim == null ? null : upcoming.find((x) => x.min <= lim);
    return d && { p, d };
  }).filter(Boolean);
  if (hits.length || o.frost) {
    const worst = hits.length ? hits.reduce((a, h) => (h.d.min < a.min ? h.d : a), hits[0].d) : o.frost;
    alerts.push({
      level: "danger", icon: "🥶", title: `${worst.min <= 0 ? tr`Helada` : tr`Frío`} ${whenLabel(today, worst.date)} (${Math.round(worst.min)}°)`,
      text: hits.length ? tr`Protege o resguarda: ${names(hits.map((h) => h.p))}.` : tr`Revisa las plantas más delicadas.`,
    });
  }
  if (o.heatwave) {
    const pots = plants.filter((p) => p.inPot);
    alerts.push({
      level: "danger", icon: "🔥", title: tr`Calor extremo ${whenLabel(today, o.heatwave.date)} (${Math.round(o.heatwave.max)}°)`,
      text: tr`Riega temprano y da sombra en las horas centrales${pots.length ? tr`, sobre todo a las macetas: ${names(pots)}` : ""}.`,
    });
  }
  if (o.wind) {
    const pots = plants.filter((p) => p.inPot);
    alerts.push({
      level: "warn", icon: "💨", title: tr`Rachas de ${Math.round(o.wind.gust)} km/h ${whenLabel(today, o.wind.date)}`,
      text: pots.length ? tr`Asegura o baja al suelo: ${names(pots)}.` : tr`Asegura tutores y macetas altas.`,
    });
  }
  return alerts;
}

export function whenLabel(today, date) {
  const n = daysBetween(today, date);
  if (n === 0) return tr`hoy`;
  if (n === 1) return tr`mañana`;
  return `${tr`el`} ` + new Date(date + "T12:00:00Z").toLocaleDateString(locale(), { weekday: "long" });
}

// Irrigation programmed by the user for a zone («cada N días», Ajustes → zona) against what each
// irrigated plant of that zone asks for in this season. A gap of 2× or more either way is flagged:
// less than that is noise (rain, pot size, drip flow). Returns one entry per zone and direction.
export function irrigationChecks(plants, zoneInfo = {}, season) {
  const out = [];
  for (const [zone, info] of Object.entries(zoneInfo)) {
    const every = Number(info?.every);
    if (!(every >= 1)) continue;
    const more = [];
    const less = [];
    for (const plant of plants) {
      if ((plant.zone || "") !== zone || !irrigated(plant)) continue;
      const need = intervalFor(plant, "water", season);
      if (!need) continue;
      if (every * 2 <= need) more.push({ plant, need });
      else if (every >= need * 2) less.push({ plant, need });
    }
    for (const [kind, items] of [["more", more], ["less", less]]) {
      if (items.length) out.push({ zone, kind, every, items, suggest: Math.min(...items.map((x) => x.need)) });
    }
  }
  return out;
}
