// Prueba del email de la persona: código, enlace, límites, volver al jardín y juntar dos (D1 simulada en SQLite). Uso: node tools/test-email.mjs
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { default: worker } = await import(new URL("../worker/src/worker.js", import.meta.url));

let sqlite, env, mails, resendStatus;
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
function reset(extra = {}) {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
  const kv = new Map();
  mails = [];
  resendStatus = 200;
  env = {
    DB: { prepare: (sql) => stmt(sql), batch: async (l) => { for (const s of l) await s.run(); } },
    CACHE: { get: async (k, t) => { const v = kv.get(k) ?? null; return v && t === "json" ? JSON.parse(v) : v; }, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
    ALLOWED_ORIGINS: "https://florvia.app", RESEND_API_KEY: "re_test", EMAIL_MODE: "required", ACCESS_CODE: "abc",
    POLAR_ACCESS_TOKEN: "x", POLAR_ENV: "production", POLAR_PRODUCT_MONTHLY: "m-id", POLAR_PRODUCT_LIFETIME: "l-id", POLAR_WEBHOOK_SECRET: "s", ...extra,
  };
}
globalThis.fetch = async (url, init) => {
  if (String(url) === "https://api.resend.com/emails") {
    if (resendStatus !== 200) return new Response("no", { status: resendStatus });
    mails.push({ ...JSON.parse(init.body), auth: init.headers.Authorization });
    return Response.json({ id: "x" });
  }
  throw new Error(`fetch inesperado: ${url}`);
};
const call = async (method, path, body, headers = {}) => {
  const jobs = [];
  const r = await worker.fetch(new Request(`https://api.florvia.app${path}`, { method, headers: { Origin: "https://florvia.app", "CF-Connecting-IP": "1.1.1.1", ...headers }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: (p) => jobs.push(p) });
  await Promise.allSettled(jobs);
  return { status: r.status, body: await r.json() };
};
const start = (email, ip = "1.1.1.1") => call("POST", "/email/start", { email }, { "CF-Connecting-IP": ip });
const verify = (body) => call("POST", "/email/verify", body);
const codeIn = (m) => m.subject.match(/(\d{3}) (\d{3})$/).slice(1).join("");
const linkIn = (m) => m.text.match(/#entrar=([a-f0-9]+)/)?.[1];
const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, "0");
const garden = async (key) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`usage:${key}`))).toString("hex").slice(0, 16);
const n = (sql, ...a) => sqlite.prepare(sql).get(...a).n;
const K1 = "AAAABBBBCCCCDDDD", K2 = "EEEEFFFFGGGGHHHH", K3 = "JJJJKKKKMMMMNNNN";
const ANA = "ana@ejemplo.com";
async function link(email, key, ip) { await start(email, ip); return verify({ email, code: codeIn(mails.at(-1)), key }); }

let failed = 0;
async function test(name, fn, extra) { reset(extra); try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

await test("/health dice si se pide el email; sin la clave de envío, no se pide", async () => {
  assert.equal((await call("GET", "/health")).body.email, "required");
  env.EMAIL_MODE = "optional"; assert.equal((await call("GET", "/health")).body.email, "optional");
  delete env.RESEND_API_KEY; assert.equal((await call("GET", "/health")).body.email, "off");
  assert.deepEqual(await start(ANA), { status: 503, body: { error: "later" } });
});
await test("email nuevo: el código une el email a la clave de este móvil", async () => {
  assert.equal((await start("  Ana@Ejemplo.com ")).status, 200);
  assert.deepEqual(mails[0].to, [ANA]); assert.equal(mails[0].auth, "Bearer re_test");
  assert.equal(linkIn(mails[0]), undefined, "sin jardín no lleva enlace");
  assert.deepEqual((await verify({ email: ANA, code: codeIn(mails[0]), key: K1 })).body, { key: K1, existing: false, email: ANA });
  assert.equal((await call("GET", "/me", null, { "X-Key": K1 })).body.email, true);
  assert.equal((await call("GET", "/me", null, { "X-Key": K2 })).body.email, false);
});
await test("el código no se guarda a la vista", async () => {
  await start(ANA);
  assert.ok(!JSON.stringify(sqlite.prepare("SELECT * FROM email_codes").all()).includes(codeIn(mails[0])));
});
await test("en otro móvil, el mismo email devuelve la clave del jardín", async () => {
  await link(ANA, K1);
  assert.deepEqual((await link(ANA, K2)).body, { key: K1, existing: true, email: ANA });
});
await test("pedir el código responde igual tenga o no jardín", async () => {
  await link(ANA, K1);
  assert.deepEqual(await start(ANA), await start("nadie@ejemplo.com"));
});
await test("el enlace abre el jardín una sola vez, y gasta también el código", async () => {
  await link(ANA, K1); await start(ANA);
  const token = linkIn(mails.at(-1));
  assert.deepEqual((await verify({ token, key: K2 })).body, { key: K1, existing: true, email: ANA });
  assert.equal((await verify({ token, key: K2 })).status, 410);
  assert.equal((await verify({ email: ANA, code: codeIn(mails.at(-1)), key: K2 })).status, 410);
  assert.equal((await verify({ token: "x", key: K2 })).status, 410);
});
await test("un código sirve una vez y caduca a los 10 minutos", async () => {
  await link(ANA, K1);
  assert.equal((await verify({ email: ANA, code: codeIn(mails[0]), key: K2 })).status, 410);
  await start(ANA);
  sqlite.exec("UPDATE email_codes SET expires = 1");
  assert.equal((await verify({ email: ANA, code: codeIn(mails[1]), key: K2 })).status, 410);
});
await test("cinco intentos por código, aunque lleguen a la vez", async () => {
  await start(ANA);
  const code = codeIn(mails[0]);
  assert.equal((await verify({ email: ANA, code: wrong(code), key: K2 })).body.error, "code");
  await Promise.all([...Array(8)].map(() => verify({ email: ANA, code: wrong(code), key: K2 })));
  assert.equal((await verify({ email: ANA, code, key: K2 })).status, 410);
  assert.equal(n("SELECT COUNT(*) AS n FROM emails"), 0);
});
await test("un código nuevo anula el anterior", async () => {
  await start(ANA); await start(ANA);
  if (codeIn(mails[0]) !== codeIn(mails[1])) assert.equal((await verify({ email: ANA, code: codeIn(mails[0]), key: K1 })).status, 401);
  assert.equal((await verify({ email: ANA, code: codeIn(mails[1]), key: K1 })).status, 200);
});
await test("tres códigos por hora y dirección", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await start(ANA, `2.2.2.${i}`)).status, 200);
  assert.deepEqual(await start(ANA, "2.2.2.9"), { status: 429, body: { error: "wait" } });
  assert.equal(mails.length, 3);
});
await test("diez códigos al día por conexión: después, «más tarde»", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await start(`p${i}@ejemplo.com`)).status, 200);
  assert.deepEqual(await start("p11@ejemplo.com"), { status: 503, body: { error: "later" } });
  assert.equal((await start("p11@ejemplo.com", "3.3.3.3")).status, 200);
});
await test("el tope diario de todos se respeta y avisa una vez", async () => {
  for (let i = 0; i < 4; i++) await start(`p${i}@ejemplo.com`, `4.4.4.${i}`);
  assert.equal(mails.length, 2);
  assert.ok(await env.CACHE.get(`alert:email-cap:${new Date().toISOString().slice(0, 10)}`));
}, { EMAIL_DAILY_LIMIT: "2" });
await test("si el proveedor falla: «más tarde», aviso, y no gasta intentos", async () => {
  resendStatus = 500;
  for (let i = 0; i < 5; i++) assert.deepEqual(await start(ANA), { status: 503, body: { error: "later" } });
  assert.ok(await env.CACHE.get(`alert:email-fail:${new Date().toISOString().slice(0, 10)}`));
  resendStatus = 200;
  assert.equal((await start(ANA)).status, 200);
});
await test("direcciones y claves mal escritas se rechazan", async () => {
  for (const e of ["", "ana", "ana@", "ana@x", "a b@c.es", "ana@c.es,otro@c.es", "<ana@c.es>", null, {}]) assert.equal((await start(e)).body.error, "email", String(e));
  assert.equal((await verify({ email: ANA, code: "123456", key: "corta" })).status, 400);
  assert.equal((await verify({ email: ANA, code: "12", key: K1 })).status, 400);
  assert.equal(mails.length, 0);
});
await test("cambiar de email quita el anterior, solo si es de ese jardín", async () => {
  await link(ANA, K1); await link("otra@ejemplo.com", K2);
  await start("nueva@ejemplo.com");
  await verify({ email: "nueva@ejemplo.com", code: codeIn(mails.at(-1)), key: K1, old: ANA });
  await start("mala@ejemplo.com");
  await verify({ email: "mala@ejemplo.com", code: codeIn(mails.at(-1)), key: K3, old: "otra@ejemplo.com" });
  assert.deepEqual(sqlite.prepare("SELECT email FROM emails ORDER BY email").all().map((r) => r.email), ["mala@ejemplo.com", "nueva@ejemplo.com", "otra@ejemplo.com"]);
});
await test("«Borrar mis datos del servidor» borra el email", async () => {
  await link(ANA, K1); await link("otra@ejemplo.com", K2);
  assert.equal((await call("DELETE", `/garden/${K1}`)).status, 200);
  assert.deepEqual(sqlite.prepare("SELECT email FROM emails").all().map((r) => r.email), ["otra@ejemplo.com"]);
});
await test("en «Uso de la app» sale el email de cada jardín, solo con el código de acceso", async () => {
  await link(ANA, K1);
  await call("POST", "/event", { device: "d1", garden: `g:${await garden(K1)}`, events: ["app_open", "email_view", "email_ok"] });
  const r = (await call("GET", "/stats2", null, { "X-Access-Code": "abc" })).body;
  assert.equal(r.people[0].email, ANA); assert.equal(r.funnel.email.done, 1);
  assert.ok(!JSON.stringify(r).includes(K1), "nunca la clave");
  assert.equal((await call("GET", "/stats2")).status, 401);
});

await test("el código de acceso no se puede adivinar probando", async () => {
  const stats = (code, ip) => call("GET", "/stats2", null, { "X-Access-Code": code, "CF-Connecting-IP": ip });
  for (let i = 0; i < 25; i++) assert.equal((await stats(`mal${i}`, "5.5.5.5")).status, 401);
  assert.equal((await stats("abc", "5.5.5.5")).status, 401, "ni el bueno, hasta la hora siguiente");
  assert.equal((await stats("abc", "6.6.6.6")).status, 200, "las demás conexiones siguen");
  assert.equal((await call("GET", "/me", null, { "X-Access-Code": "viejo", "CF-Connecting-IP": "5.5.5.5" })).status, 200, "la app sigue funcionando");
  assert.equal((await call("POST", "/email/start", { email: ANA }, { "X-Access-Code": "viejo", "CF-Connecting-IP": "5.5.5.5" })).status, 200, "también lo que lleva datos");
  for (let i = 0; i < 25; i++) await stats("mal", `2001:db8:1:2::${i}`);
  assert.equal((await stats("abc", "2001:db8:1:2:9::1")).status, 401);
});

// ---- Juntar dos jardines
const plan = async (key) => { const r = sqlite.prepare("SELECT plan, source FROM entitlements WHERE garden = ?").get(await garden(key)); return r ? `${r.plan}/${r.source}` : ""; };
const give = async (key, p, source) => sqlite.prepare("INSERT INTO entitlements (garden, plan, source, since, until, note) VALUES (?, ?, ?, 1, NULL, '')").run(await garden(key), p, source);
const move = (from, to) => call("POST", "/garden/move", { from, to });
async function hook(type, key) {
  const raw = JSON.stringify({ type, data: { product_id: "m-id", status: "active", customer: { external_id: await garden(key) } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("s"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = Buffer.from(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`i.${ts}.${raw}`))).toString("base64");
  return worker.fetch(new Request("https://api.florvia.app/polar/webhook", { method: "POST", headers: { "webhook-id": "i", "webhook-timestamp": ts, "webhook-signature": `v1,${mac}` }, body: raw }), env, { waitUntil() {} });
}
await test("el Premium pagado pasa al jardín que se queda, y Polar lo sigue", async () => {
  await give(K1, "premium", "polar");
  assert.equal((await move(K1, K2)).status, 200);
  assert.equal(await plan(K1), ""); assert.equal(await plan(K2), "premium/polar");
  await move(K2, K3);
  await hook("subscription.active", K1); assert.equal(await plan(K1), ""); assert.equal(await plan(K3), "premium/polar");
  await hook("subscription.revoked", K1); assert.equal(await plan(K3), "");
});
await test("ida y vuelta entre dos jardines no deja el plan perdido", async () => {
  await give(K1, "premium", "polar");
  await move(K1, K2); await move(K2, K1);
  assert.equal(await plan(K1), "premium/polar");
  await hook("subscription.revoked", K1); assert.equal(await plan(K1), "");
});
await test("si los dos tienen Premium, cada uno conserva el suyo; el de por vida sí pasa", async () => {
  await give(K1, "premium", "polar"); await give(K2, "premium", "polar");
  await move(K1, K2);
  await hook("subscription.revoked", K1); assert.equal(await plan(K2), "premium/polar");
  await give(K3, "lifetime", "polar"); await move(K3, K2);
  assert.equal(await plan(K2), "lifetime/polar");
});
await test("las compras de Apple también pasan", async () => {
  await give(K1, "lifetime", "apple");
  sqlite.prepare("INSERT INTO apple_purchases (id, garden, product, bought, signed) VALUES ('1', ?, 'florvia_premium_lifetime', 1, 1)").run(await garden(K1));
  await move(K1, K2);
  assert.equal(await plan(K1), ""); assert.equal(await plan(K2), "lifetime/apple");
});
await test("no se mueve nada sin las dos claves", async () => {
  await give(K1, "premium", "polar");
  assert.equal((await move(await garden(K1), K2)).status, 400); assert.equal((await move(K1, K1)).status, 400);
  assert.equal(await plan(K1), "premium/polar");
});
await test("sin las tablas creadas a mano, el Worker las crea", async () => {
  for (const t of ["emails", "email_codes", "email_sends", "garden_moves", "code_tries"]) sqlite.exec(`DROP TABLE ${t}`);
  assert.equal((await call("GET", "/me", null, { "X-Key": K1 })).status, 200);
  assert.equal((await link(ANA, K1)).status, 200);
  for (let i = 0; i < 25; i++) await call("GET", "/check", null, { "X-Access-Code": "mal" });
  assert.equal((await call("GET", "/check", null, { "X-Access-Code": "abc" })).body.ok, false);
}, { REQUIRE_CODE: "on" });

if (failed) { console.error(`\n${failed} pruebas han fallado`); process.exit(1); }
console.log("\nTodo bien");
