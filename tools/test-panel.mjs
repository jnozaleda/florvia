// Prueba del panel privado (panel/): todo lo que pide al Worker exige el código de acceso, y ni la app ni la build de iOS lo llevan dentro.
// Uso: node tools/test-panel.mjs   (Node 22.13+; sale con código 1 si algo falla)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { default: worker } = await import(new URL("../worker/src/worker.js", import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(read("worker/schema.sql"));
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const kv = new Map();
const CACHE = { get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
// REQUIRE_CODE off, as in production: the AI is open to everyone, but the panel must stay closed.
const env = { DB: { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) }, CACHE, ACCESS_CODE: "test-code", REQUIRE_CODE: "off", ALLOWED_ORIGINS: "https://florvia.app" };
const call = (path, method, code) => worker.fetch(new Request(`https://api.florvia.app${path}`, { method, headers: { "Content-Type": "application/json", Origin: "https://florvia.app", "CF-Connecting-IP": "1.2.3.4", ...(code ? { "X-Access-Code": code } : {}) }, body: method === "POST" ? "{}" : undefined }), env, { waitUntil() {} });

let failed = 0;
async function test(name, fn) { try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

const ROUTES = [["GET", "/stats2?days=30"], ["GET", "/stats/web?days=30"], ["GET", "/feedback"], ["GET", "/cases?limit=30"], ["GET", "/case/abcdef123456"], ["GET", "/person?id=abcdef123456"], ["GET", "/news?since=1"],
  ["POST", "/feedback/status"], ["POST", "/case/status"], ["POST", "/internal"], ["POST", "/usage/label"], ["POST", "/notify"], ["POST", "/push/admin"]];
for (const [method, path] of ROUTES) await test(`${method} ${path}: 401 sin código y con uno equivocado`, async () => {
  assert.equal((await call(path, method)).status, 401);
  assert.equal((await call(path, method, "otro-codigo")).status, 401);
});
for (const path of ["/stats2?days=30", "/stats/web?days=30", "/feedback", "/cases?limit=30", "/news?since=1"]) await test(`GET ${path}: con el código, 200`, async () => assert.equal((await call(path, "GET", "test-code")).status, 200));

const panel = read("panel/panel.js");
await test("el panel no pide ninguna ruta que falte en esta prueba", () => {
  const used = [...panel.matchAll(/(?:\$\{API\}|post\(")(\/[a-z0-9]+(?:\/[a-z]+)?)/g)].map((m) => m[1]);
  const known = ROUTES.map(([, p]) => p.split("?")[0].replace(/^\/case\/abc.*/, "/case"));
  assert.ok(used.length >= 10);
  assert.deepEqual([...new Set(used)].filter((p) => !known.includes(p)), []);
});
await test("la app no pide los datos del panel", () => assert.doesNotMatch(read("app/app.js"), /\/stats2|\/stats\/web|\$\{API\}\/(feedback`, \{ headers|cases|case\/|usage\/label|notify|internal)/));
await test("la build de iOS no copia panel/", () => assert.doesNotMatch(read("tools/build-ios.mjs"), /panel/));
process.exit(failed ? 1 : 0);
