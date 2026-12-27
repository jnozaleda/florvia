// Prueba del aviso por correo de cada compra nueva de Premium (Apple y Polar): una vez por compra, y nunca por una renovación.
// Uso: node tools/test-sales.mjs (necesita openssl)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { testChain } from "./apple-test-chain.mjs";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript," + encodeURIComponent("export class EmailMessage { constructor(from, to, raw) { this.raw = raw; } }"), shortCircuit: true } : next(s, c); }
`));
const { default: worker } = await import(new URL("../worker/src/worker.js", import.meta.url));
const { APPLE_ROOTS } = await import(new URL("../worker/src/apple.js", import.meta.url));

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const mails = [];
let mailFails = false;
const env = {
  DB: { prepare: (sql) => stmt(sql), batch: async (l) => Promise.all(l.map((s) => s.run())) },
  CACHE: { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [], list_complete: true }) },
  EMAIL: { send: async (m) => { if (mailFails) throw new Error("sin correo"); mails.push(m.raw); } }, NOTIFY_EMAIL: "noza@example.com",
  ALLOWED_ORIGINS: "capacitor://localhost", APPLE_BUNDLE_ID: "app.florvia",
  POLAR_WEBHOOK_SECRET: "secreto", POLAR_ENV: "production", POLAR_PRODUCT_MONTHLY: "m-id", POLAR_PRODUCT_YEARLY: "y-id", POLAR_PRODUCT_LIFETIME: "l-id",
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
console.error = () => {}; console.log = ((log) => (...a) => { if (!String(a[0]).startsWith("polar webhook")) log(...a); })(console.log);
const DAY = 86400000, KEY = "ABCDEFGHJKLMNPQR";
const GARDEN = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`usage:${KEY}`))).toString("hex").slice(0, 16);
const subject = (raw) => Buffer.from(raw.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)[1], "base64").toString();
const text = (raw) => Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString().replace(/\u00a0/g, " ");
const post = async (path, body, headers = {}) => {
  const r = await worker.fetch(new Request(`https://api.florvia.app${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "capacitor://localhost", "X-Key": KEY, ...headers }, body }), env, ctx);
  await Promise.all(pending.splice(0));
  assert.equal(r.status, 200);
};

const apple = testChain(); APPLE_ROOTS.add(apple.root);
const tx = (kind, extra = {}) => apple.sign({ bundleId: "app.florvia", environment: "Production", originalTransactionId: "100", transactionId: "100", transactionReason: "PURCHASE", productId: `florvia_premium_${kind}`, price: 9990, currency: "EUR",
  purchaseDate: Date.now(), originalPurchaseDate: Date.now(), expiresDate: Date.now() + 30 * DAY, signedDate: Date.now(), appAccountToken: `${GARDEN.slice(0, 8)}-${GARDEN.slice(8, 12)}-4${GARDEN.slice(12, 15)}-8${GARDEN[15]}00-000000000000`, ...extra });
const sync = (t) => post("/apple/sync", JSON.stringify({ signed: [t], move: true }));
const notice = (type, t) => post("/apple/webhook", JSON.stringify({ signedPayload: apple.sign({ notificationType: type, signedDate: Date.now(), data: { bundleId: "app.florvia", environment: "Production", signedTransactionInfo: t } }) }));
async function polar(type, data) {
  const body = JSON.stringify({ type, data: { customer: { external_id: GARDEN }, created_at: new Date().toISOString(), currency: "eur", ...data } });
  const ts = String(Math.floor(Date.now() / 1000));
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("secreto"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = Buffer.from(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`m.${ts}.${body}`))).toString("base64");
  await post("/polar/webhook", body, { "webhook-id": "m", "webhook-timestamp": ts, "webhook-signature": `v1,${mac}` });
}

let failed = 0;
async function test(name, fn) {
  sqlite.exec("DELETE FROM entitlements; DELETE FROM purchase_alerts"); try { sqlite.exec("DELETE FROM apple_purchases"); } catch { /* not created yet */ }
  mails.length = 0; mailFails = false;
  try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); }
}

await test("Apple: la app y el aviso de Apple cuentan la misma compra, un solo correo", async () => {
  await sync(tx("yearly")); await notice("SUBSCRIBED", tx("yearly")); await sync(tx("yearly"));
  assert.equal(mails.length, 1); assert.equal(subject(mails[0]), "Florvia · ¡Nueva compra! Premium anual");
  assert.match(text(mails[0]), /9,99 €/); assert.match(text(mails[0]), /iPhone \(Apple\)/); assert.match(text(mails[0]), new RegExp(`código ${GARDEN.slice(0, 4).toUpperCase()}`));
});
await test("Apple: una renovación no avisa; volver a comprar después, sí", async () => {
  await notice("SUBSCRIBED", tx("monthly")); await notice("DID_RENEW", tx("monthly", { transactionId: "101", transactionReason: "RENEWAL" }));
  assert.equal(mails.length, 1);
  await notice("SUBSCRIBED", tx("monthly", { transactionId: "102" })); assert.equal(mails.length, 2);
});
await test("Apple: sin motivo en la firma, la renovación se reconoce por su número", async () => {
  await notice("DID_RENEW", tx("monthly", { transactionId: "101", transactionReason: undefined })); assert.equal(mails.length, 0);
  await notice("SUBSCRIBED", tx("monthly", { transactionReason: undefined })); assert.equal(mails.length, 1);
});
await test("Apple: una compra de Sandbox dice que es de prueba", async () => {
  await sync(tx("monthly", { environment: "Sandbox" })); assert.equal(subject(mails[0]), "Florvia · Compra de prueba Premium mensual"); assert.match(text(mails[0]), /nadie ha pagado/);
});
await test("Apple: ni una compra antigua restaurada ni una devuelta avisan", async () => {
  await sync(tx("lifetime", { purchaseDate: Date.now() - 10 * DAY })); await notice("REFUND", tx("yearly", { transactionId: "7", revocationDate: Date.now() })); assert.equal(mails.length, 0);
});
await test("Polar: suscripción nueva, un correo aunque lleguen dos avisos, en cualquier orden", async () => {
  const order = ["order.paid", { id: "o1", subscription_id: "s1", product_id: "m-id", status: "paid", billing_reason: "subscription_create", total_amount: 100 }];
  const active = ["subscription.active", { id: "s1", product_id: "m-id", status: "active", amount: 100 }];
  for (const list of [[order, active], [active, order]]) {
    sqlite.exec("DELETE FROM purchase_alerts"); mails.length = 0;
    for (const [type, d] of list) await polar(type, d);
    assert.equal(mails.length, 1); assert.equal(subject(mails[0]), "Florvia · ¡Nueva compra! Premium mensual"); assert.match(text(mails[0]), /1,00 €/); assert.match(text(mails[0]), /web \(Polar\)/);
  }
  await polar("order.paid", { id: "o2", subscription_id: "s1", product_id: "m-id", status: "paid", billing_reason: "subscription_cycle", total_amount: 100 });
  assert.equal(mails.length, 1, "la renovación no avisa");
});
await test("Polar: pago único de por vida", async () => {
  await polar("order.paid", { id: "o3", subscription_id: null, product_id: "l-id", status: "paid", billing_reason: "purchase", total_amount: 2000 });
  assert.equal(subject(mails[0]), "Florvia · ¡Nueva compra! Premium de por vida"); assert.match(text(mails[0]), /20,00 €/);
});
await test("si el correo falla, la compra se guarda igual y el siguiente aviso lo intenta otra vez", async () => {
  mailFails = true; await sync(tx("monthly")); assert.equal(mails.length, 0);
  assert.equal(sqlite.prepare("SELECT plan FROM entitlements WHERE garden = ?").get(GARDEN).plan, "premium");
  mailFails = false; await notice("SUBSCRIBED", tx("monthly")); assert.equal(mails.length, 1);
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas del aviso de compras pasan");
