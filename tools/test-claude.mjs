// Prueba de Claude como primera IA, contra el Worker real, con D1/KV simulados y Claude y Gemini simulados.
// Comprueba: que responde Claude en las seis funciones, que Gemini lo releva (fallo, rechazo, sin clave, sin saldo, tope diario) y los avisos.
// Uso: node tools/test-claude.mjs   (Node 22.13+; sale con código 1 si algo falla)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript," + encodeURIComponent("export class EmailMessage { constructor(from, to, raw) { this.from = from; this.to = to; this.raw = raw; } }"), shortCircuit: true } : next(s, c); }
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
let kv = new Map();
const emails = [];
const BASE = {
  DB: { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) },
  CACHE: { get: async (k, t) => { const v = kv.get(k) ?? null; return v && t === "json" ? JSON.parse(v) : v; }, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
  EMAIL: { send: async (m) => void emails.push(m) }, NOTIFY_EMAIL: "noza@example.com",
  AI: { run: async () => { throw new Error("no debería llegar aquí"); } }, MODEL: "test",
  ACCESS_CODE: "test-code", REQUIRE_CODE: "off", ALLOWED_ORIGINS: "https://florvia.app",
  PROVIDER: "claude:claude-sonnet-5-6,gemini:m1,workers-ai", ANTHROPIC_API_KEY: "clave-de-prueba\n", CLAUDE_DAILY_LIMIT: "50", CLAUDE_EFFORT: "low",
  GEMINI_API_KEY: "k", GEMINI_MODEL: "m1", DAILY_LIMIT: "1000", IP_DAILY_LIMIT: "1000",
};
let env = { ...BASE };
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };

const SEASONS = ["spring", "summer", "autumn", "winter"];
const ANSWERS = {
  "/care": { isPlant: true, commonName: "Limonero", species: "Citrus limon", ...Object.fromEntries(SEASONS.flatMap((k) => [[`water_${k}`, 5], [`feed_${k}`, 30], [`feedtype_${k}`, "Cítricos"], [`tip_${k}`, "Consejo."]])), confidence: "alta", alternatives: [], notes: "Nota." },
  "/calendar": { tasks: [{ type: "prune", title: "Podar ramas secas", how: "Con tijera limpia.", months: [3], matureOnly: false }], risks: ["wind"] },
  "/place": { zones: [{ name: "Terraza", fit: "bien", note: "Mucho sol." }], best: "Terraza", bestWhy: "Sol.", seasonal: [], summary: "Bien ubicada." },
  "/suggest": { summary: "Plantas de sol.", picks: [{ commonName: "Lavanda", species: "Lavandula angustifolia", fit: "bien", why: "Sol.", sunNeed: "sol", waterDays: 7, size: "mediana" }] },
  "/identify": { isPlant: true, candidates: [{ commonName: "Limonero", species: "Citrus limon", confidence: "alta" }] },
  "/diagnose": { photoSeen: "limonero", photo: "coincide", isPlant: true, urgency: "media", summary: "Exceso de riego.", causes: [{ title: "Exceso de riego", likelihood: "alta", why: "a", check: "b", action: "c" }], watch: "", needMore: "" },
};
const IMG = "A".repeat(400);
const BODIES = {
  "/care": { name: "Limonero", lat: 40.4, lon: -3.7, place: "Madrid" }, "/calendar": { name: "Limonero", lat: 40.4, lon: -3.7, place: "Madrid" },
  "/place": { name: "Limonero", lat: 40.4, zones: [{ name: "Terraza", sun: "sun" }] }, "/suggest": { site: { name: "Terraza", sun: "sun" }, lat: 40.4 },
  "/identify": { image: IMG, place: "Madrid" }, "/diagnose": { plant: { name: "Limonero" }, symptoms: ["amarillas"], image: IMG },
};
let path, claude, sent, geminiCalls;
const okClaude = () => ({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: JSON.stringify(ANSWERS[path]) }], usage: { input_tokens: 100, output_tokens: 50 } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) === "https://api.anthropic.com/v1/messages") {
    sent.push({ headers: init.headers, body: JSON.parse(init.body) });
    const r = claude();
    return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 });
  }
  if (String(url).includes("generativelanguage.googleapis.com")) {
    geminiCalls++;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWERS[path]) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 });
  }
  throw new Error(`petición inesperada: ${url}`);
};
let n = 0;
const call = async (p) => {
  path = p;
  const res = await worker.fetch(new Request(`https://api.florvia.app${p}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://florvia.app", "CF-Connecting-IP": "9.9.9.9", "X-Device": `dispositivo-${++n}` }, body: JSON.stringify(BODIES[p]) }), env, ctx);
  await Promise.all(pending.splice(0));
  return { status: res.status, body: await res.json() };
};
const subjects = () => emails.map((m) => Buffer.from(m.raw.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)[1], "base64").toString("utf8"));
const apiError = (status, message) => new Response(JSON.stringify({ type: "error", error: { type: "x", message } }), { status });
// Palabras que Claude rechaza en un esquema, y objetos sin cerrar.
const badSchema = (s, at = "") => !s || typeof s !== "object" ? [] : [
  ...["minimum", "maximum", "maxItems"].filter((k) => k in s).map((k) => `${at}.${k}`),
  ...(s.type === "object" && s.additionalProperties !== false ? [`${at} abierto`] : []),
  ...Object.entries(s.properties ?? {}).flatMap(([k, v]) => badSchema(v, `${at}.${k}`)), ...badSchema(s.items, `${at}[]`)];

let failed = 0;
async function test(name, fn) {
  kv = new Map(); emails.length = 0; sent = []; geminiCalls = 0; claude = okClaude; env = { ...BASE };
  for (const t of ["events", "claude_calls", "meta"]) sqlite.exec(`DELETE FROM ${t}`);
  for (const t of ["species_parent", "species_child", "species_alias", "ai_cases"]) try { sqlite.exec(`DELETE FROM ${t}`); } catch { /* aún no existe */ }
  sqlite.prepare("INSERT INTO meta (k, v) VALUES ('notify', ?)").run(JSON.stringify({ plant: false, identify: false, diagnose: false }));
  try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); }
}

for (const p of Object.keys(ANSWERS)) await test(`${p}: responde Claude, con una petición válida y sin llamar a Gemini`, async () => {
  const r = await call(p);
  assert.equal(r.status, 200);
  assert.equal(geminiCalls, 0);
  assert.equal(sent.length, 1);
  const { headers, body } = sent[0];
  assert.equal(headers["x-api-key"], "clave-de-prueba");
  assert.equal(body.model, "claude-sonnet-5-6");
  assert.ok(!("temperature" in body) && !("thinking" in body));
  assert.deepEqual(badSchema(body.output_config.format.schema), []);
  assert.equal(body.output_config.effort, "low");
  const image = body.messages[0].content.find((b) => b.type === "image");
  assert.equal(image?.source.data, ["/identify", "/diagnose"].includes(p) ? IMG : undefined);
  const row = sqlite.prepare("SELECT tin, tout FROM events WHERE kind = 'ai' AND name = ?").get(p.slice(1));
  assert.deepEqual([row.tin, row.tout], [100, 50]);
});
await test("los rangos del esquema no se pierden: pasan a la descripción", async () => {
  await call("/care");
  assert.match(sent[0].body.output_config.format.schema.properties.water_spring.description, /entre 1 y 60/);
});
const FAILS = {
  "error 500": () => apiError(500, "boom"), "saturada (529)": () => apiError(529, "Overloaded"),
  "tiempo agotado": () => { throw new DOMException("timeout", "TimeoutError"); },
  "respuesta rechazada": () => ({ ...okClaude(), stop_reason: "refusal" }), "respuesta cortada": () => ({ ...okClaude(), stop_reason: "max_tokens" }),
  "no cumple el esquema": () => ({ ...okClaude(), stop_reason: "schema_enforcement_failed" }),
};
for (const [why, fn] of Object.entries(FAILS)) await test(`${why}: responde Gemini, en texto y en foto`, async () => {
  claude = fn;
  for (const p of ["/care", "/identify", "/diagnose"]) assert.equal((await call(p)).status, 200);
  assert.equal(geminiCalls, 3);
});
await test("sin clave, Claude ni se llama ni cuenta, y no hay avisos", async () => {
  delete env.ANTHROPIC_API_KEY;
  assert.equal((await call("/care")).status, 200);
  assert.equal((await call("/identify")).status, 200);
  assert.deepEqual([sent.length, geminiCalls, emails.length], [0, 2, 0]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM claude_calls").get().n, 0);
});
await test("tope diario: al llegar responde Gemini y Noza recibe un solo correo", async () => {
  env.CLAUDE_DAILY_LIMIT = "2";
  for (let i = 0; i < 5; i++) assert.equal((await call("/identify")).status, 200);
  assert.deepEqual([sent.length, geminiCalls], [2, 3]);
  assert.equal(sqlite.prepare("SELECT n FROM claude_calls").get().n, 2);
  assert.deepEqual(subjects(), ["Florvia · Claude ha llegado a su tope de hoy"]);
});
await test("diez consultas a la vez no se saltan el tope", async () => {
  env.CLAUDE_DAILY_LIMIT = "3";
  await Promise.all(Array.from({ length: 10 }, () => call("/diagnose")));
  assert.equal(sent.length, 3);
});
await test("tope 0 o sin definir: Claude apagado", async () => {
  env.CLAUDE_DAILY_LIMIT = "0"; await call("/identify");
  delete env.CLAUDE_DAILY_LIMIT; await call("/identify");
  assert.equal(sent.length, 0);
});
const REASONS = [
  ["sin saldo", 400, "Your credit balance is too low to access the Anthropic API.", "sin saldo o problema de pago"],
  ["problema de pago", 402, "billing problem", "sin saldo o problema de pago"],
  ["límite de gasto", 400, "You have reached your specified API usage limits.", "límite de gasto alcanzado"],
  ["clave mala", 401, "invalid x-api-key", "clave no válida"],
  ["petición no permitida", 403, "Request not allowed", "petición no permitida"],
  ["demasiadas consultas", 429, "rate limit", "demasiadas consultas"],
];
for (const [why, status, msg, title] of REASONS)
  await test(`${why}: responde Gemini y Noza recibe un solo aviso con el motivo`, async () => {
    claude = () => apiError(status, msg);
    assert.equal((await call("/identify")).status, 200);
    assert.equal((await call("/care")).status, 200);
    assert.deepEqual(subjects(), [`Florvia · Claude no ha respondido: ${title}`]);
  });
await test("un rechazo sin explicar no tapa una falta de saldo del mismo día", async () => {
  claude = () => apiError(403, "Request not allowed"); await call("/identify");
  claude = () => apiError(400, "Your credit balance is too low"); await call("/identify");
  assert.deepEqual(subjects(), ["petición no permitida", "sin saldo o problema de pago"].map((t) => `Florvia · Claude no ha respondido: ${t}`));
});
await test("un error 400 cualquiera no se confunde con falta de saldo", async () => {
  claude = () => apiError(400, "messages: invalid");
  assert.equal((await call("/identify")).status, 200);
  assert.equal(emails.length, 0);
});
await test("los casos guardados dicen qué IA respondió, también en fotos", async () => {
  await call("/identify"); await call("/diagnose");
  assert.deepEqual(sqlite.prepare("SELECT DISTINCT provider FROM ai_cases").all().map((r) => r.provider), ["claude:claude-sonnet-5-6"]);
});

globalThis.fetch = realFetch;
console.log(failed ? `\n${failed} prueba(s) fallan` : "\nTodas las pruebas de Claude pasan");
process.exit(failed ? 1 : 0);
