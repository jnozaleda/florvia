// Where each new person is, for the private panel (Noza, 2 Jan 2027): the country and the approximate city of their connection the first time they
// open Florvia, as Cloudflare estimates them (request.cf). Table person_places, one row per phone or browser, never updated. The IP address is not
// stored. Only real use and only people who arrive from now on: nobody who was already here gets a row. Removed with «Borrar mis datos del
// servidor» and after 400 days, like the rest of the usage statistics.
const ready = new WeakSet();
async function ensurePlaces(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS person_places (device TEXT PRIMARY KEY, country TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', day TEXT NOT NULL)").run();
  ready.add(env.DB);
}
// Cloudflare's guess, or null when it has none. T1 = Tor, XX = unknown.
export function placeOf(cf) {
  const country = String(cf?.country ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || country === "XX") return null;
  return { country, city: String(cf.city ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60) };
}
// Call it before the first events of the phone are stored: having none (nor its garden) is what makes someone new.
export async function notePlace(env, cf, { device, garden }) {
  const place = placeOf(cf);
  if (!place || !device) return;
  const known = await env.DB.prepare("SELECT 1 AS x FROM events WHERE device = ?1 OR (?2 <> '' AND garden = ?2) UNION ALL SELECT 1 FROM internal WHERE id IN (?1, ?2) LIMIT 1").bind(device, garden).first();
  if (known) return;
  await ensurePlaces(env);
  await env.DB.prepare("INSERT OR IGNORE INTO person_places (device, country, city, day) VALUES (?, ?, ?, ?)").bind(device, place.country, place.city, new Date().toISOString().slice(0, 10)).run();
}
// person (garden, or phone if it isn't synced) → { country, city }: that of the first phone they came with.
export async function placesByPerson(env) {
  await ensurePlaces(env);
  const rows = (await env.DB.prepare("SELECT COALESCE((SELECT MAX(garden) FROM events e WHERE e.device = p.device AND e.garden <> ''), p.device) AS person, country, city FROM person_places p ORDER BY day DESC").all()).results ?? [];
  return Object.fromEntries(rows.map((r) => [r.person, { country: r.country, city: r.city }])); // newest first, so the oldest stays
}
// Before the person's events are deleted: they say which phones belong to the garden.
export async function forgetPlaces(env, { device, garden }) {
  await ensurePlaces(env);
  await env.DB.prepare("DELETE FROM person_places WHERE device = ?1 OR (?2 <> '' AND device IN (SELECT device FROM events WHERE garden = ?2))").bind(device, garden).run();
}
export const cleanPlaces = async (env) => { await ensurePlaces(env); await env.DB.prepare("DELETE FROM person_places WHERE day < date('now', '-400 days')").run(); };
