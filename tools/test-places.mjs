// Prueba del país y la ciudad de cada persona nueva en el panel (worker/src/places.js), contra el Worker real con D1 simulada en SQLite.
// Uso: node tools/test-places.mjs   (Node 22.13+; sale con código 1 si algo falla)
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
sqlite.exec("DROP TABLE person_places"); // el Worker la crea solo: así está la base real antes de publicar
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const env = {
  DB: { prepare: (sql) => stmt(sql), batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; } },
  ACCESS_CODE: "test-code", REQUIRE_CODE: "off", ALLOWED_ORIGINS: "https://florvia.app",
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
async function call(path, { method = "POST", body, headers = {}, cf } = {}) {
  const request = new Request(`https://api.florvia.app${path}`, { method, headers: { "Content-Type": "application/json", Origin: "capacitor://localhost", "CF-Connecting-IP": "203.0.113.7", ...headers }, body: body && JSON.stringify(body) });
  if (cf) Object.defineProperty(request, "cf", { value: cf });
  const res = await worker.fetch(request, env, ctx);
  await Promise.all(pending.splice(0));
  return { status: res.status, body: await res.json() };
}
const open = (device, cf, { garden, headers } = {}) => call("/event", { body: { device, events: ["app_open", "open_installed_ios"], ...(garden ? { garden: `g:${garden}` } : {}) }, cf, headers });
const rows = () => sqlite.prepare("SELECT * FROM person_places ORDER BY rowid").all();
const report = () => call("/stats2?days=30", { method: "GET", headers: { "X-Access-Code": "test-code" } });
const places = async () => (await report()).body.people.map((p) => p.place);
const US = { country: "US", city: "Ashburn", latitude: "39.0", postalCode: "20147" }, ES = { country: "ES", city: "Málaga" };
const reset = () => sqlite.exec("DELETE FROM events; DELETE FROM internal; DELETE FROM meta; DELETE FROM person_places; INSERT INTO meta (k, v) VALUES ('clean_start', '2020-01-01')");

let failed = 0;
async function test(name, fn) { try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

await test("sin la tabla, el informe sale igual y la crea", async () => {
  assert.equal((await report()).status, 200);
  assert.deepEqual(rows(), []);
});
await test("alguien nuevo: país y ciudad, y nada más (ni IP, ni coordenadas, ni código postal)", async () => {
  reset();
  await open("uno", US);
  assert.deepEqual(Object.keys(rows()[0]), ["device", "country", "city", "day"]);
  assert.deepEqual(await places(), [{ country: "US", city: "Ashburn" }]);
  assert.doesNotMatch(JSON.stringify(rows()), /203\.0|39\.0|20147/);
});
await test("se queda el de la primera vez aunque luego se conecte desde otro sitio", async () => {
  await open("uno", ES);
  assert.deepEqual(await places(), [{ country: "US", city: "Ashburn" }]);
});
await test("quien ya estaba antes no recibe país", async () => {
  reset();
  await open("viejo", undefined);
  await open("viejo", ES);
  assert.deepEqual(rows(), []);
  assert.deepEqual(await places(), [null]);
});
await test("un móvil nuevo de un jardín que ya existía tampoco", async () => {
  reset();
  await open("movil-a", undefined, { garden: "a1".repeat(8) });
  await open("movil-b", ES, { garden: "a1".repeat(8) });
  assert.deepEqual(rows(), []);
});
await test("al sincronizar, el país pasa a la persona del jardín", async () => {
  reset();
  await open("uno", ES);
  await open("uno", US, { garden: "b2".repeat(8) });
  assert.deepEqual(await places(), [{ country: "ES", city: "Málaga" }]);
});
await test("sin ciudad vale el país; sin país o desconocido no se guarda nada", async () => {
  reset();
  await open("uno", { country: "VE" });
  await open("dos", { country: "XX", city: "x" });
  await open("tres", undefined);
  assert.deepEqual(rows().map((r) => [r.country, r.city]), [["VE", ""]]);
});
await test("las pruebas en local y los dispositivos de Noza no cuentan", async () => {
  reset();
  await open("uno", ES, { headers: { Origin: "http://localhost:8767" } });
  await open("dos", undefined);
  sqlite.exec("INSERT INTO internal (id, ts) SELECT DISTINCT device, 1 FROM events WHERE src = 'prod'; DELETE FROM events");
  await open("dos", ES);
  assert.deepEqual(rows(), []);
});
await test("«Borrar mis datos del servidor» borra el país, también el del otro móvil del jardín, y deja el de los demás", async () => {
  reset();
  const g = "c3".repeat(8);
  await open("uno", ES);
  await open("otro", US);
  await open("dos", ES);
  await open("uno", ES, { garden: g });
  await open("dos", ES, { garden: g });
  assert.equal(rows().length, 3);
  assert.equal((await call("/usage/delete", { headers: { "X-Device": "uno", "X-Usage": `g:${g}` } })).status, 200);
  assert.deepEqual(rows().map((r) => r.country), ["US"]);
});
await test("si falla guardar el país, la apertura se cuenta igual", async () => {
  reset();
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => { if (/INTO person_places/.test(sql)) throw new Error("fallo simulado"); return prepare(sql); };
  await open("uno", ES);
  env.DB.prepare = prepare;
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM events").get().n, 2);
});
process.exit(failed ? 1 : 0);
