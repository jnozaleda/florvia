// Prueba de la historia de cada persona, de «Desde tu última visita» y de «Qué IA responde» del panel (worker/src/panel.js), contra el Worker real
// con D1 simulada en SQLite. Uso: node tools/test-panel-history.mjs   (Node 22.13+; sale con código 1 si algo falla)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { default: worker } = await import(new URL("../worker/src/worker.js", import.meta.url));

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
sqlite.exec("DROP TABLE ai_tries"); // el Worker la crea solo: así está la base real antes de publicar
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const kv = new Map();
const env = {
  DB: { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) },
  CACHE: { get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
  ACCESS_CODE: "test-code", REQUIRE_CODE: "off", ALLOWED_ORIGINS: "https://florvia.app", DAILY_LIMIT: "1000", CLAUDE_DAILY_LIMIT: "3", ANTHROPIC_API_KEY: "k", GEMINI_API_KEY: "k", GEMINI_MODEL: "g",
  PROVIDER: "claude:c,gemini:g",
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const get = async (path) => { const r = await worker.fetch(new Request(`https://api.florvia.app${path}`, { headers: { "X-Access-Code": "test-code", Origin: "https://florvia.app" } }), env, ctx); return { status: r.status, body: await r.json() }; };

const DAY = 86400000, now = Date.now();
const put = (table, row) => sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
const iso = (ts) => new Date(ts).toISOString().slice(0, 10);
const ev = (who, back, name, extra = {}) => put("events", { ts: now - back * DAY, day: iso(now - back * DAY), src: "prod", kind: "event", name, device: who.d ?? "", garden: who.g ?? "", ...extra });
put("meta", { k: "clean_start", v: iso(now - 60 * DAY) });
const ana = { d: "a".repeat(12) }, anaSynced = { d: ana.d, g: "a1".repeat(8) }, bot = { d: "b".repeat(12) }, noza = { d: "c".repeat(12) };
ev(ana, 5, "app_open"); ev(ana, 5, "open_browser_ios"); ev(ana, 5, "plant_add_ai"); // antes de sincronizar
ev(anaSynced, 2, "app_open"); ev(anaSynced, 2, "open_installed_ios"); ev(anaSynced, 2, "plant_add_manual"); ev(anaSynced, 2, "identify", { kind: "ai" });
ev(ana, 2, "app_open", { src: "dev" }); // una prueba en local no es suya
ev(bot, 1, "app_open"); ev(bot, 1, "open_installed_ios");
ev(noza, 1, "app_open"); ev(noza, 1, "plant_add_ai"); put("internal", { id: noza.d, ts: 1 });
put("ai_cases", { id: "caso000001", ts: now - 5 * DAY, day: iso(now - 5 * DAY), src: "prod", kind: "care", rating: -1, name: "Limonero", device: ana.d });
put("ai_cases", { id: "caso000002", ts: now - 2 * DAY, day: iso(now - 2 * DAY), src: "prod", kind: "identify", rating: 0, name: "Olivo", device: ana.d, garden: anaSynced.g });
put("ai_cases", { id: "caso000003", ts: now - 2 * DAY, day: iso(now - 2 * DAY), src: "prod", kind: "care", rating: -1, name: "De otra persona", device: bot.d });

let failed = 0;
async function test(name, fn) { try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

await test("la historia junta lo de antes y después de sincronizar, por días y sin pruebas", async () => {
  const { body: p } = await get(`/person?id=${anaSynced.g}`);
  assert.deepEqual(p.days.map((d) => d.day), [iso(now - 2 * DAY), iso(now - 5 * DAY)]);
  assert.deepEqual(p.days[0].did.map((x) => `${x.name}=${x.n}`).sort(), ["app_open=1", "identify=1", "open_installed_ios=1", "plant_add_manual=1"]);
  assert.equal(p.devices, 1);
  assert.deepEqual(p.installed, { ts: now - 2 * DAY, os: "ios" });
  assert.deepEqual(p.cases.map((c) => c.id), ["caso000002", "caso000001"]);
});
await test("una persona que no existe: 404; un código mal escrito: 400", async () => {
  assert.equal((await get(`/person?id=${"f".repeat(16)}`)).status, 404);
  assert.equal((await get("/person?id=anon")).status, 400);
});
await test("«sin actividad»: quien abrió una vez y nada más, pero no quien hizo algo", async () => {
  const { body: r } = await get("/stats2?days=30");
  const by = Object.fromEntries(r.people.map((p) => [p.id, p]));
  assert.equal(by[bot.d].idle, true); assert.equal(by[bot.d].os, "ios");
  assert.equal(by[anaSynced.g].idle, false);
  assert.equal(by[noza.d], undefined);
});
await test("con nombre puesto ya no es «sin actividad»", async () => {
  put("labels", { id: bot.d, label: "Prima" });
  assert.equal((await get("/stats2?days=30")).body.people.find((p) => p.id === bot.d).idle, false);
  sqlite.exec("DELETE FROM labels");
});
await test("novedades: solo lo posterior a la fecha y sin lo de Noza", async () => {
  const { body: a } = await get(`/news?since=${now - 3 * DAY}`);
  assert.deepEqual(a.people.map((p) => p.id), [bot.d]); // Ana llegó antes
  assert.deepEqual([a.active, a.plants, a.down, a.comments, a.errors, a.sales], [2, 1, 1, 0, 0, 0]);
  const { body: b } = await get(`/news?since=${now - 10 * DAY}`);
  assert.deepEqual([b.people.length, b.plants], [2, 2]);
  assert.equal((await get("/news?since=ayer")).status, 400);
});

// La IA: Claude simulado con lo que diga `claude`; Gemini siempre responde.
let claude;
const realFetch = globalThis.fetch;
const OK = { isPlant: true, candidates: [{ commonName: "Olivo", species: "Olea europaea", confidence: "alta" }] };
globalThis.fetch = async (url) => {
  if (String(url).includes("api.anthropic.com")) return claude();
  if (String(url).includes("generativelanguage")) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(OK) }] } }] });
  throw new Error(`petición no prevista: ${url}`);
};
const identify = async () => {
  const r = await worker.fetch(new Request("https://api.florvia.app/identify", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://florvia.app", "X-Device": "otro" }, body: JSON.stringify({ image: "A".repeat(400) }) }), env, ctx);
  await Promise.all(pending.splice(0));
  return r.status;
};
await test("cada intento queda con su motivo: rechazo de Claude, tope propio y respuesta buena", async () => {
  claude = () => new Response(JSON.stringify({ error: { message: "Request not allowed" } }), { status: 403 });
  assert.equal(await identify(), 200);
  claude = () => Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(OK) }], usage: {} });
  await identify(); await identify(); await identify(); // la cuarta ya no cabe en el tope de 3
  const { health: h } = (await get("/stats2?days=30")).body;
  assert.deepEqual(h.models.map((m) => [m.model, m.ok, m.fails.map((f) => `${f.why}=${f.n}/${f.today}`).sort()]), [["claude:c", 2, ["cap=1/1", "denied=1/1"]], ["gemini:g", 2, []]]);
  assert.deepEqual(h.claude, { used: 3, limit: 3 });
});
await test("en novedades salen los fallos, pero no el tope que pone Noza", async () => assert.deepEqual((await get(`/news?since=${now - 1000}`)).body.aiFails, [{ model: "claude:c", why: "denied", n: 1 }]));
await test("un modelo sin clave no cuenta como fallo", async () => {
  sqlite.exec("DELETE FROM ai_tries"); delete env.ANTHROPIC_API_KEY;
  assert.equal(await identify(), 200);
  assert.deepEqual((await get("/stats2?days=30")).body.health.models.map((m) => [m.model, m.fails.length]), [["gemini:g", 0]]);
});
globalThis.fetch = realFetch;
process.exit(failed ? 1 : 0);
