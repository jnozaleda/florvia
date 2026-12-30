// «Chat»: what the conversation about your plants sends and how it is shown. The screen and what each action saves are in app.js.
import { tr } from "./i18n.js";
import { esc, fmtDate } from "./shared.js?v=20261230o";
import { CARE, addDays, daysBetween, exposureOf, intervalFor, irrigated, isIndoor, lastDone, nextDue, plantLabel, seasonOf } from "./rules.js?v=20261230o";

// The summary of the garden that goes with each message: what the answer needs to be about YOUR plants. `isAi(p, "notes")` = notes written by the
// AI (it doesn't need to read them back).
export function gardenSummary({ plants, log, zoneSun, weather, loc, today, focus, isAi }) {
  const season = seasonOf(today, loc.lat);
  const ago = (d) => (d ? Math.max(0, daysBetween(d, today)) : null);
  return {
    date: today, place: loc.name, lat: Math.round(loc.lat), focus,
    weather: (weather?.days ?? []).slice(weather?.today ?? 0).map((d) => ({ date: d.date, min: Math.round(d.min), max: Math.round(d.max), rain: Math.round(d.rain) })),
    plants: plants.map((p) => {
      const due = nextDue(p, log, "water", today, loc.lat);
      return {
        id: p.id, name: p.name, nick: p.nick || "", species: p.species || "", zone: p.zone || "", pot: Boolean(p.inPot), indoor: isIndoor(p), auto: irrigated(p),
        sun: exposureOf(p, zoneSun) ?? "", minTemp: p.minTemp ?? null, water: intervalFor(p, "water", season) || 0, watered: ago(lastDone(log, p.id, "water")),
        waterDue: due ? daysBetween(today, due) : null, feed: intervalFor(p, "feed", season) || 0, fed: ago(lastDone(log, p.id, "feed")), notes: p.notes && !isAi(p, "notes") ? p.notes.slice(0, 200) : "",
      };
    }),
  };
}

// The conversation as the server wants it. After each answer goes what the person did with its proposals, so the AI doesn't propose them again.
const DONE_ES = { done: "la persona lo guardó", no: "la persona dijo que no", ask: "sin contestar todavía" };
export const turnsFor = (messages, plantById) => messages.slice(-12).map((m) => ({
  role: m.role,
  text: m.role === "assistant" && m.actions?.length ? `${m.text}\n\n[Propuesto: ${m.actions.map((a) => `${actionCard(a, { plantById }).lines.join(", ")}: ${DONE_ES[a.state] ?? DONE_ES.ask}`).join("; ")}]` : m.text,
  ...(m.image && { image: m.image.split(",")[1] }),
}));

// The AI's text: only bold and lists, everything else is shown as it comes (never as HTML).
export function replyHtml(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const out = [];
  for (const line of String(text).split("\n")) {
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) { if (Array.isArray(out.at(-1))) out.at(-1).push(item[1]); else out.push([item[1]]); }
    else if (line.trim()) out.push(line.trim());
  }
  return out.map((b) => (Array.isArray(b) ? `<ul>${b.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` : `<p>${inline(b)}</p>`)).join("");
}

// What an action would save, in words: { icon, title, lines, button }. `place` = where a new plant goes when the person hasn't said.
export function actionCard(a, { plantById, place = {}, today = "" }) {
  const plants = (a.plantIds ?? []).map(plantById).filter(Boolean);
  const names = plants.map(plantLabel).join(", ");
  const pot = (v) => (v ? tr`en maceta` : tr`en el suelo`);
  if (a.type === "add") {
    const at = { ...place, ...a };
    return { icon: "sprout", title: tr`Añadir a tu jardín`, button: tr`Añadir`, lines: [`${a.nick ? `${a.nick} · ` : ""}${a.name}${a.species ? ` (${a.species})` : ""}`, [at.zone || tr`Sin zona`, "indoor" in a ? (a.indoor ? tr`dentro de casa` : tr`fuera`) : "", pot(at.inPot)].filter(Boolean).join(" · "), ...(a.usePhoto ? [tr`Con la foto que has mandado`] : [])] };
  }
  if (a.type === "log") {
    const when = !a.daysAgo ? tr`hoy` : a.daysAgo === 1 ? tr`ayer` : today ? `el ${fmtDate(addDays(today, -a.daysAgo), { day: "numeric", month: "long" })}` : tr`hace ${a.daysAgo} días`;
    return { icon: { water: "droplet", feed: "flask", prune: "scissors", treat: "bug", note: "notes" }[a.care], title: a.care === "note" ? tr`Guardar una nota` : tr`Apuntar: ${CARE[a.care].label.toLowerCase()}`, button: tr`Guardar`, lines: [names, when, ...(a.note ? [`«${a.note}»`] : [])] };
  }
  const was = (f) => (plants.length === 1 ? f(plants[0]) : "");
  const line = (label, before, now) => `${label}: ${before && before !== now ? `${before} → ` : ""}${now}`;
  return { icon: "sprout", title: tr`Cambiar datos`, button: tr`Guardar`, lines: [names,
    ...(a.nick ? [line(tr`Nombre propio`, was((p) => p.nick), a.nick)] : []), ...(a.zone ? [line(tr`Zona`, was((p) => p.zone), a.zone)] : []),
    ...("indoor" in a ? [line(tr`Vive`, was((p) => (isIndoor(p) ? tr`dentro de casa` : tr`fuera`)), a.indoor ? tr`dentro de casa` : tr`fuera`)] : []),
    ...("inPot" in a ? [line(tr`Plantada`, was((p) => pot(p.inPot)), pot(a.inPot))] : []),
    ...(a.waterDays ? [line(tr`Riego en esta estación`, today ? was((p) => { const n = intervalFor(p, "water", place.season); return n ? tr`cada ${n} días` : ""; }) : "", tr`cada ${a.waterDays} días`)] : []),
    ...(a.note ? [tr`Nota: «${a.note}»`] : [])] };
}
