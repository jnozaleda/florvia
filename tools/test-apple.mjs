// Prueba de Premium comprado en la app de iPhone: aviso y consulta a RevenueCat (simulado) y cambios de plan. Uso: node tools/test-apple.mjs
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
const env = {
  DB: { prepare: (sql) => stmt(sql), batch: async (l) => Promise.all(l.map((s) => s.run())) },
  ALLOWED_ORIGINS: "https://florvia.app,capacitor://localhost", REVENUECAT_SECRET_KEY: "sk_test", REVENUECAT_WEBHOOK_AUTH: "Bearer aviso",
  POLAR_ACCESS_TOKEN: "x", POLAR_ENV: "production", POLAR_PRODUCT_MONTHLY: "m-id",
};
const ctx = { waitUntil: () => {} };
const KEY = "ABCDEFGHJKLMNPQR";
const hash = async (k) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`usage:${k}`))).toString("hex").slice(0, 16);
const GARDEN = await hash(KEY);
const DAY = 86400000;
const iso = (d) => new Date(Date.now() + d * DAY).toISOString();

// RevenueCat simulado: lo que responde para cada jardín.
let customers = {}, asked = [], down = false;
globalThis.fetch = async (url, opts) => {
  assert.ok(String(url).startsWith("https://api.revenuecat.com/v1/subscribers/")); assert.equal(opts.headers.Authorization, "Bearer sk_test");
  const id = String(url).split("/").pop(); asked.push(id);
  return down ? new Response("", { status: 500 }) : Response.json({ subscriber: customers[id] ?? { entitlements: {}, subscriptions: {}, non_subscriptions: {} } });
};
const sub = (kind, days, extra = {}) => { const id = `florvia_premium_${kind}`; return { entitlements: { premium: { product_identifier: id, expires_date: iso(days), grace_period_expires_date: null } }, subscriptions: { [id]: { expires_date: iso(days), unsubscribe_detected_at: null, refunded_at: null, ...extra } }, non_subscriptions: {} }; };
const life = (sandbox) => ({ entitlements: { premium: { product_identifier: "florvia_premium_lifetime", expires_date: null } }, subscriptions: {}, non_subscriptions: { florvia_premium_lifetime: [{ id: "1", is_sandbox: sandbox }] } });
const call = (path, { auth, key, body = {}, method = "POST" } = {}) => worker.fetch(new Request(`https://api.florvia.app${path}`, { method, headers: { "Content-Type": "application/json", Origin: "capacitor://localhost", "X-Device": "d", ...(key ? { "X-Key": key } : {}), ...(auth ? { Authorization: auth } : {}) }, body: method === "GET" ? undefined : JSON.stringify(body) }), env, ctx);
const hook = (event, auth = "Bearer aviso") => call("/apple/webhook", { auth, body: { event } });
const sync = async (key = KEY) => (await call("/apple/sync", { key })).json();
const me = async (key = KEY) => (await call("/me", { key, method: "GET" })).json();
const ent = (g = GARDEN) => sqlite.prepare("SELECT plan, source, until, note FROM entitlements WHERE garden = ?").get(g) ?? null;
const put = (plan, source, until = null) => sqlite.prepare("INSERT OR REPLACE INTO entitlements (garden, plan, source, since, until, note) VALUES (?, ?, ?, 0, ?, '')").run(GARDEN, plan, source, until);
const reset = () => { sqlite.exec("DELETE FROM entitlements"); customers = {}; asked = []; down = false; };

let failed = 0;
async function test(name, fn) { reset(); try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

await test("un aviso sin la contraseña correcta se rechaza y no pregunta nada", async () => {
  for (const a of ["", "Bearer otro"]) assert.equal((await hook({ app_user_id: GARDEN }, a)).status, 401);
  assert.equal(asked.length, 0);
});
await test("decir «he comprado» sin haber pagado no da nada", async () => {
  assert.equal((await sync()).active, false); assert.equal(ent(), null);
});
await test("sin jardín sincronizado no se puede activar", async () => { assert.equal((await call("/apple/sync")).status, 400); });
await test("suscripción mensual: Premium en iPhone y web, sin fecha de fin a la vista", async () => {
  customers[GARDEN] = sub("monthly", 30);
  assert.equal((await sync()).active, true);
  const m = await me();
  assert.equal(m.plan, "premium"); assert.equal(m.accessUntil, null); assert.deepEqual(m.paid, { plan: "premium", source: "apple", until: null });
});
await test("cancelada: sigue hasta el final y se ve la fecha", async () => {
  customers[GARDEN] = sub("yearly", 10, { unsubscribe_detected_at: iso(-1) });
  await hook({ type: "CANCELLATION", app_user_id: GARDEN });
  const m = await me(); assert.equal(m.plan, "premium"); assert.ok(Math.abs(m.paid.until - Date.now() - 10 * DAY) < 60000);
});
await test("caducada o devuelta: se quita", async () => {
  customers[GARDEN] = sub("monthly", 5); await sync(); assert.ok(ent());
  customers[GARDEN] = sub("monthly", -1); await hook({ type: "EXPIRATION", app_user_id: GARDEN }); assert.equal(ent(), null);
  customers[GARDEN] = sub("monthly", 5); await sync();
  customers[GARDEN] = sub("monthly", 5, { refunded_at: iso(0) }); await hook({ type: "CANCELLATION", app_user_id: GARDEN }); assert.equal(ent(), null);
});
await test("de por vida: gasta plaza; la compra de prueba no", async () => {
  const before = (await me()).lifetimeLeft;
  customers[GARDEN] = life(true); await sync(); assert.equal(ent().plan, "premium"); assert.equal((await me()).lifetimeLeft, before);
  customers[GARDEN] = life(false); await sync(); assert.equal(ent().plan, "lifetime"); assert.equal((await me()).lifetimeLeft, before - 1);
});
await test("no pisa ni borra lo pagado en la web, salvo para subir a «de por vida»", async () => {
  put("premium", "polar"); await sync(); assert.equal(ent().source, "polar");
  customers[GARDEN] = sub("monthly", 30); await sync(); assert.equal(ent().source, "polar");
  customers[GARDEN] = life(false); await sync(); assert.deepEqual([ent().source, ent().plan], ["apple", "lifetime"]);
  put("lifetime", "polar"); customers[GARDEN] = sub("monthly", 30); await sync(); assert.equal(ent().plan, "lifetime");
  put("premium", "polar", Date.now() - 1000); await sync(); assert.equal(ent().source, "apple");
});
await test("restaurar en otro jardín: el plan pasa de uno a otro", async () => {
  const K2 = "QRSTUVWXYZABCDEF", G2 = await hash(K2);
  customers[GARDEN] = sub("yearly", 100); await sync();
  customers = { [G2]: sub("yearly", 100) };
  assert.equal((await hook({ type: "TRANSFER", transferred_from: [GARDEN], transferred_to: [G2] })).status, 200);
  assert.equal(ent(), null); assert.equal(ent(G2).plan, "premium");
});
await test("si RevenueCat falla: error para que reintente y nadie pierde el plan", async () => {
  customers[GARDEN] = sub("monthly", 30); await sync(); down = true;
  assert.equal((await hook({ app_user_id: GARDEN })).status, 502); assert.equal(ent().plan, "premium");
});
await test("quien ya paga en el iPhone no puede pagar otra vez en la web", async () => {
  customers[GARDEN] = sub("monthly", 30); await sync();
  const r = await call("/polar/checkout", { key: KEY, body: { choice: "monthly" } }); assert.equal(r.status, 409);
});
await test("sin los secretos puestos, las compras salen cerradas", async () => {
  const k = env.REVENUECAT_SECRET_KEY; env.REVENUECAT_SECRET_KEY = "";
  try { assert.equal((await me()).applePayments, false); assert.equal((await call("/apple/sync", { key: KEY })).status, 403); } finally { env.REVENUECAT_SECRET_KEY = k; }
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas de Apple pasan");
