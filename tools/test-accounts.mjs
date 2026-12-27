// Prueba de «Cuentas» del panel (worker/src/accounts.js, en GET /stats2): quién está en gratis, en el mes gratis, de pago, regalado o en pruebas,
// contra el Worker real con D1 simulada en SQLite. Uso: node tools/test-accounts.mjs   (Node 22.13+; sale con código 1 si algo falla)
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
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const env = { DB: { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) }, ACCESS_CODE: "test-code", ALLOWED_ORIGINS: "https://florvia.app", POLAR_ENV: "production" };
const DAY = 86400000;
const day = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const put = (table, row) => sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
put("meta", { k: "clean_start", v: day(90) });
sqlite.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('paywall_start', ?)").run(day(80));
const id = (c, n = 16) => c.repeat(n);
const seen = (garden, device, back) => put("events", { ts: Date.now() - back * DAY, day: day(back), src: "prod", kind: "event", name: "app_open", device, garden });
const plan = (garden, p) => put("entitlements", { garden, plan: "premium", source: "polar", since: Date.now() - DAY, until: null, note: "", ...p });
const buy = (garden, sandbox) => put("apple_purchases", { id: garden, garden, product: "florvia_premium_yearly", bought: Date.now(), sandbox, signed: 1 });

seen("", id("1", 12), 60); // free: the month is over
seen("", id("2", 12), 3); // free month
seen(id("a"), id("3", 12), 60); plan(id("a"), { note: "monthly · subscription.active" });
seen(id("b"), id("4", 12), 60); plan(id("b"), { source: "apple", note: "yearly · renueva", until: Date.now() + 200 * DAY }); buy(id("b"), 0);
seen(id("c"), id("5", 12), 60); plan(id("c"), { note: "yearly · subscription.canceled", until: Date.now() + 20 * DAY });
plan(id("d"), { plan: "lifetime", note: "lifetime · order.paid" }); // no recent use
seen(id("e"), id("6", 12), 60); plan(id("e"), { source: "apple", note: "yearly · renueva", until: Date.now() + DAY }); buy(id("e"), 1); // test purchase
seen(id("f"), id("7", 12), 60); plan(id("7", 12), { source: "invite", note: "invite:X" }); // gift kept under the phone
seen("", id("8", 12), 60); plan(id("8", 12), { source: "invite", until: Date.now() - DAY }); // gift that ended → free
seen(id("9"), id("9", 12), 60); plan(id("9"), { note: "monthly · subscription.active" }); put("internal", { id: id("9"), ts: 1 }); // Noza's own

const report = async () => (await worker.fetch(new Request("https://api.florvia.app/stats2?days=30", { headers: { "X-Access-Code": "test-code", Origin: "https://florvia.app" } }), env, { waitUntil() {} })).json();
let failed = 0;
async function test(name, fn) { try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

const r = await report();
const of = (who) => r.accounts.list.find((x) => x.id === who);
await test("cada persona cuenta una vez, en su plan, y las de Noza no cuentan", () => assert.deepEqual(r.accounts.counts, { free: 2, trial: 1, paid: 4, gift: 1, test: 1 }));
await test("cuántas hay de cada plan de pago", () => assert.deepEqual(r.accounts.kinds, { monthly: 1, yearly: 2, lifetime: 1 }));
await test("ingresos al mes: solo lo que se renueva, y el anual como una doceava parte", () => assert.equal(r.accounts.perMonth, 1.83));
await test("precio, tienda y renovación de cada una", () => {
  assert.deepEqual([of(id("a")).price, of(id("a")).from, of(id("a")).renews], [1, "polar", true]);
  assert.deepEqual([of(id("b")).price, of(id("b")).from, of(id("b")).renews, of(id("b")).until], [9.99, "apple", true, null]);
  assert.equal(of(id("c")).renews, false); assert.ok(of(id("c")).until > Date.now());
});
await test("quien paga sale aunque no haya usado la app hace poco", () => assert.deepEqual([of(id("d")).price, of(id("d")).period], [20, "lifetime"]));
await test("una compra de prueba no es de pago", () => assert.equal(of(id("e")).plan, "test"));
await test("un acceso regalado al móvil sigue al jardín", () => assert.equal(of(id("f")).plan, "gift"));
await test("cada persona de la lista lleva su plan", () => {
  const p = (who) => r.people.find((x) => x.id === who).account;
  assert.equal(p(id("1", 12)).plan, "free"); assert.equal(p(id("2", 12)).plan, "trial"); assert.equal(p(id("2", 12)).ends, day(-27)); assert.equal(p(id("a")).plan, "paid");
});
await test("con Polar en pruebas, sus compras tampoco son de pago", async () => { env.POLAR_ENV = "sandbox"; assert.deepEqual((await report()).accounts.counts, { free: 2, trial: 1, paid: 1, gift: 1, test: 4 }); });
await test("sin la tabla de compras de Apple el resto sigue saliendo", async () => { sqlite.exec("DROP TABLE apple_purchases"); assert.equal((await report()).accounts.counts.trial, 1); });
process.exit(failed ? 1 : 0);
