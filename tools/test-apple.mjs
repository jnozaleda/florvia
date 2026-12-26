// Prueba de Premium comprado en la app de iPhone: firma de Apple (con certificados de prueba), avisos y cambios de plan.
// Uso: node tools/test-apple.mjs (necesita openssl)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { testChain } from "./apple-test-chain.mjs";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { default: worker } = await import(new URL("../worker/src/worker.js", import.meta.url));
const { APPLE_ROOTS, gardenOfToken } = await import(new URL("../worker/src/apple.js", import.meta.url));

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
  ALLOWED_ORIGINS: "https://florvia.app,capacitor://localhost", APPLE_BUNDLE_ID: "app.florvia",
  POLAR_ACCESS_TOKEN: "x", POLAR_ENV: "production", POLAR_PRODUCT_MONTHLY: "m-id",
};
const ctx = { waitUntil: () => {} };
const KEY = "ABCDEFGHJKLMNPQR", KEY2 = "QRSTUVWXYZABCDEF";
const hash = async (k) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`usage:${k}`))).toString("hex").slice(0, 16);
const GARDEN = await hash(KEY), GARDEN2 = await hash(KEY2);
const DAY = 86400000;
const token = (g) => `${g.slice(0, 8)}-${g.slice(8, 12)}-4${g.slice(12, 15)}-8${g[15]}00-000000000000`; // como en app/native.js
globalThis.fetch = async (url) => { throw new Error(`no debería llamar a nadie: ${url}`); };
console.error = () => {};

const apple = testChain(), fake = testChain(), unmarked = testChain({ marks: false });
APPLE_ROOTS.add(apple.root); APPLE_ROOTS.add(unmarked.root);
let clock = 0;
const tx = (kind, days, extra = {}, chain = apple) => chain.sign({ bundleId: "app.florvia", environment: "Production", originalTransactionId: "100", transactionId: "100", productId: `florvia_premium_${kind}`,
  purchaseDate: Date.now(), originalPurchaseDate: Date.now(), ...(days === null ? {} : { expiresDate: Date.now() + days * DAY }), signedDate: Date.now() + ++clock, appAccountToken: token(GARDEN), ...extra });
const renewal = (on, extra = {}) => apple.sign({ originalTransactionId: "100", autoRenewStatus: on ? 1 : 0, signedDate: Date.now() + ++clock, ...extra });
const call = (path, { key, body = {}, method = "POST" } = {}) => worker.fetch(new Request(`https://api.florvia.app${path}`, { method, headers: { "Content-Type": "application/json", Origin: "capacitor://localhost", "X-Device": "d", ...(key ? { "X-Key": key } : {}) }, body: method === "GET" ? undefined : JSON.stringify(body) }), env, ctx);
const notice = (type, signedTransactionInfo, signedRenewalInfo, chain = apple) => call("/apple/webhook", { body: { signedPayload: chain.sign({ notificationType: type, signedDate: Date.now(), data: { bundleId: "app.florvia", environment: "Production", signedTransactionInfo, signedRenewalInfo } }) } });
const sync = async (signed, { key = KEY, move = true, renewals } = {}) => (await (await call("/apple/sync", { key, body: { signed: [signed].flat(), move, renewals } })).json()).active;
const me = async (key = KEY) => (await call("/me", { key, method: "GET" })).json();
const ent = (g = GARDEN) => sqlite.prepare("SELECT plan, source, until, note FROM entitlements WHERE garden = ?").get(g) ?? null;
const put = (plan, source, until = null) => sqlite.prepare("INSERT OR REPLACE INTO entitlements (garden, plan, source, since, until, note) VALUES (?, ?, ?, 0, ?, '')").run(GARDEN, plan, source, until);
const reset = () => sqlite.exec("DELETE FROM entitlements; DELETE FROM apple_purchases");

let failed = 0;
async function test(name, fn) { reset(); try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

await test("el jardín va y vuelve dentro del UUID de la compra", () => { assert.equal(gardenOfToken(token(GARDEN).toUpperCase()), GARDEN); assert.equal(gardenOfToken(crypto.randomUUID()), ""); });
await test("compras falsas: no activan nada", async () => {
  const good = tx("monthly", 30), [h, , s] = good.split(".");
  const swapped = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(good.split(".")[1], "base64url")), productId: "florvia_premium_lifetime" })).toString("base64url");
  const mixed = (() => { const [a, b, c] = tx("monthly", 30, {}, fake).split("."); const x = JSON.parse(Buffer.from(a, "base64url")); x.x5c[2] = JSON.parse(Buffer.from(h, "base64url")).x5c[2]; return [Buffer.from(JSON.stringify(x)).toString("base64url"), b, c].join("."); })();
  const bad = { "otra raíz": tx("monthly", 30, {}, fake), "contenido cambiado": `${h}.${swapped}.${s}`, "raíz buena pegada a otra cadena": mixed, "certificado que no es de la App Store": tx("monthly", 30, {}, unmarked), "otra app": tx("monthly", 30, { bundleId: "otra.app" }), "de Xcode": tx("monthly", 30, { environment: "Xcode" }), "otro producto": tx("diario", 30), "fecha imposible": tx("monthly", 30, { signedDate: 1000 }), basura: "a.b.c", vacía: "" };
  for (const [name, jws] of Object.entries(bad)) { assert.equal(await sync(jws), false, name); assert.equal(ent(), null, name); }
  assert.equal(await sync([]), false);
});
await test("un aviso que no firma Apple se rechaza", async () => {
  assert.equal((await notice("SUBSCRIBED", tx("monthly", 30), renewal(1), fake)).status, 401);
  assert.equal((await notice("SUBSCRIBED", tx("monthly", 30, {}, fake), renewal(1))).status, 401);
  assert.equal((await call("/apple/webhook", { body: {} })).status, 401); assert.equal(ent(), null);
});
await test("el aviso de prueba de Apple se contesta bien", async () => { assert.equal((await notice("TEST")).status, 200); });
await test("sin jardín sincronizado no se puede activar", async () => { assert.equal((await call("/apple/sync")).status, 400); });
await test("suscripción mensual: Premium en iPhone y web, sin fecha de fin a la vista", async () => {
  assert.equal(await sync(tx("monthly", 30)), true);
  const m = await me(); assert.equal(m.plan, "premium"); assert.equal(m.accessUntil, null); assert.deepEqual(m.paid, { plan: "premium", source: "apple", until: null });
});
await test("si la app se cierra tras pagar, basta el aviso de Apple", async () => { assert.equal((await notice("SUBSCRIBED", tx("monthly", 30), renewal(1))).status, 200); assert.equal(ent().plan, "premium"); });
await test("cancelada: sigue hasta el final y se ve la fecha; si se arrepiente, vuelve a renovarse", async () => {
  await sync(tx("yearly", 10)); await notice("DID_CHANGE_RENEWAL_STATUS", tx("yearly", 10), renewal(0));
  const m = await me(); assert.equal(m.plan, "premium"); assert.ok(Math.abs(m.paid.until - Date.now() - 10 * DAY) < 60000);
  await notice("DID_CHANGE_RENEWAL_STATUS", tx("yearly", 10), renewal(1)); assert.equal((await me()).paid.until, null);
});
await test("renovada: se alarga; caducada: se quita; en gracia por un cobro fallido: sigue", async () => {
  await sync(tx("monthly", 1)); await notice("DID_RENEW", tx("monthly", 31), renewal(1)); assert.ok(ent().until > Date.now() + 30 * DAY);
  reset(); await sync(tx("monthly", -2)); await notice("DID_FAIL_TO_RENEW", tx("monthly", -2), renewal(1, { gracePeriodExpiresDate: Date.now() + 5 * DAY })); assert.equal(ent().plan, "premium");
  await notice("EXPIRED", tx("monthly", -2), renewal(0)); assert.equal(ent(), null);
});
await test("devuelta: se quita, y reenviar la compra de antes no la revive", async () => {
  const before = tx("lifetime", null); await sync(before); assert.equal(ent().plan, "lifetime");
  await notice("REFUND", tx("lifetime", null, { revocationDate: Date.now() })); assert.equal(ent(), null);
  assert.equal(await sync(before), false); assert.equal(ent(), null);
});
await test("devuelta la anual y contratada la mensual (Apple repite el número): Premium se activa, por la app o por el aviso", async () => {
  for (const again of [(t) => sync(t), (t) => notice("SUBSCRIBED", t, renewal(1))]) {
    const year = tx("yearly", 365);
    reset(); await sync(year); await notice("REFUND", tx("yearly", 365, { revocationDate: Date.now() })); assert.equal(ent(), null);
    await again(tx("monthly", 30, { transactionId: "200" })); assert.ok(ent()?.note.startsWith("monthly")); assert.ok(ent().until < Date.now() + 32 * DAY);
    await sync(year); assert.ok(ent().note.startsWith("monthly"), "la anual devuelta no vuelve");
  }
});
await test("cancelada antes de que lo sepa el servidor: la app también dice que no se renueva", async () => {
  await sync(tx("monthly", 10), { renewals: [renewal(0)] }); assert.ok(Math.abs((await me()).paid.until - Date.now() - 10 * DAY) < 60000);
  await sync(tx("monthly", 10), { renewals: [renewal(1)] }); assert.equal((await me()).paid.until, null);
  await sync(tx("monthly", 10), { renewals: [renewal(0, { originalTransactionId: "otra" }), fake.sign({ originalTransactionId: "100", autoRenewStatus: 0, signedDate: Date.now() + 1e6 }), "basura"] });
  assert.equal((await me()).paid.until, null, "ni la de otra compra ni una falsa cuentan");
});
await test("«Borrar mis datos» conserva lo pagado (lo dice Privacidad)", async () => {
  await sync(tx("monthly", 30)); assert.equal((await call("/usage/delete", { key: KEY })).status, 200); assert.equal(ent().source, "apple");
});
await test("devolver un mes ya pasado no quita el actual", async () => {
  await sync(tx("monthly", 20)); await notice("REFUND", tx("monthly", -10, { revocationDate: Date.now() })); assert.equal(ent().plan, "premium");
});
await test("cambiar de mensual a anual", async () => { await sync(tx("monthly", 20)); await notice("DID_CHANGE_RENEWAL_PREF", tx("yearly", 365), renewal(1)); assert.ok(ent().note.startsWith("yearly")); });
await test("de por vida: gasta plaza; la compra de prueba no", async () => {
  const before = (await me()).lifetimeLeft;
  await sync(tx("lifetime", null, { environment: "Sandbox", originalTransactionId: "9" })); assert.equal(ent().plan, "premium"); assert.equal((await me()).lifetimeLeft, before);
  await sync(tx("lifetime", null)); assert.equal(ent().plan, "lifetime"); assert.equal((await me()).lifetimeLeft, before - 1);
});
await test("no pisa ni borra lo pagado en la web, salvo para subir a «de por vida»", async () => {
  put("premium", "polar"); await sync([]); assert.equal(ent().source, "polar");
  await sync(tx("monthly", 30)); assert.equal(ent().source, "polar");
  await sync(tx("lifetime", null, { originalTransactionId: "101" })); assert.deepEqual([ent().source, ent().plan], ["apple", "lifetime"]);
  reset(); put("lifetime", "polar"); await sync(tx("monthly", 30)); assert.equal(ent().source, "polar");
  put("premium", "polar", Date.now() - 1000); await sync(tx("monthly", 30)); assert.equal(ent().source, "apple");
});
await test("restaurar en otro jardín mueve el plan; abrir la app allí, no", async () => {
  const t = tx("yearly", 100); await sync(t);
  assert.equal(await sync(t, { key: KEY2, move: false }), false); assert.equal(ent().plan, "premium"); assert.equal(ent(GARDEN2), null);
  assert.equal(await sync(t, { key: KEY2 }), true); assert.equal(ent(), null); assert.equal(ent(GARDEN2).plan, "premium");
  await notice("DID_RENEW", tx("yearly", 400), renewal(1)); assert.equal(ent(), null); assert.ok(ent(GARDEN2).until > Date.now() + 300 * DAY);
});
await test("quien ya paga en el iPhone no puede pagar otra vez en la web", async () => {
  await sync(tx("monthly", 30)); assert.equal((await call("/polar/checkout", { key: KEY, body: { choice: "monthly" } })).status, 409);
});
await test("con las compras cerradas no se puede comprar", async () => {
  env.APPLE_BUNDLE_ID = "";
  try { assert.equal((await me()).applePayments, false); assert.equal((await call("/apple/sync", { key: KEY })).status, 403); } finally { env.APPLE_BUNDLE_ID = "app.florvia"; }
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas de Apple pasan");
