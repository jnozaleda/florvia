// The Worker in English: sheets and calendars translated once from the Spanish ones, direct answers asked for in English, the 8:00 alert and the
// email with the code. AI, KV, D1 and email are simulated.  Usage: node tools/test-english.mjs   (Node 22.13+; exit code 1 if something fails)
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { default: worker, dailyMessage } = await import(new URL("../worker/src/worker.js", import.meta.url));
const { withLang } = await import(new URL("../app/i18n.js", import.meta.url));

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8"));
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const kv = new Map();
const env = {
  DB: { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) },
  CACHE: { get: async (k, t) => { const v = kv.get(k) ?? null; return v && t === "json" ? JSON.parse(v) : v; }, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
  AI: { run: async () => { throw new Error("not expected"); } }, MODEL: "test", ACCESS_CODE: "c", REQUIRE_CODE: "off", ALLOWED_ORIGINS: "https://florvia.app",
  PROVIDER: "claude:claude-sonnet-5-6,gemini:m1,gemini:m1-lite", ANTHROPIC_API_KEY: "k", CLAUDE_DAILY_LIMIT: "50", CLAUDE_EFFORT: "low", GEMINI_API_KEY: "k", GEMINI_MODEL: "m1",
  DAILY_LIMIT: "1000", IP_DAILY_LIMIT: "1000", RESEND_API_KEY: "re_test", EMAIL_MODE: "required",
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const SEASONS = ["spring", "summer", "autumn", "winter"];
const ANSWERS = {
  "/care": { isPlant: true, commonName: "Limonero", species: "Citrus limon", ...Object.fromEntries(SEASONS.flatMap((k) => [[`water_${k}`, 5], [`feed_${k}`, 30], [`feedtype_${k}`, "Cítricos"], [`tip_${k}`, "Consejo."]])), confidence: "alta", plantIn: "maceta", buyTips: ["Hojas verdes."], alternatives: [{ commonName: "Naranjo", species: "Citrus sinensis" }], notes: "Nota." },
  "/calendar": { tasks: [{ type: "prune", title: "Podar ramas secas", how: "Con tijera limpia.", months: [3], matureOnly: false }], risks: ["wind"] },
  "/place": { zones: [{ name: "Terraza", fit: "bien", note: "Plenty of sun." }], best: "Terraza", bestWhy: "Sun.", seasonal: [], summary: "Well placed." },
  "/suggest": { summary: "Sun lovers.", picks: [{ commonName: "Lavender", species: "Lavandula angustifolia", fit: "bien", why: "Sun.", sunNeed: "sol", waterDays: 7, size: "mediana" }] },
  "/identify": { isPlant: true, candidates: [{ commonName: "Lemon tree", species: "Citrus limon", confidence: "alta" }] },
  "/diagnose": { photoSeen: "lemon tree", photo: "coincide", isPlant: true, urgency: "media", summary: "Too much water.", causes: [{ title: "Overwatering", likelihood: "alta", why: "a", check: "b", action: "c" }], watch: "", needMore: "" },
};
const IMG = "A".repeat(400);
const BODIES = {
  "/care": { name: "Limonero", lat: 40.4, lon: -3.7, place: "Madrid" }, "/calendar": { name: "Limonero", lat: 40.4, lon: -3.7, place: "Madrid" },
  "/place": { name: "Limonero", lat: 40.4, zones: [{ name: "Terraza", sun: "sun" }] }, "/suggest": { site: { name: "Terraza", sun: "sun" }, lat: 40.4 },
  "/identify": { image: IMG, place: "London" }, "/diagnose": { plant: { name: "Limonero" }, symptoms: ["amarillas"], image: IMG },
};
let path, asked = [], mails = [], breakTranslation = false;
// The simulated translator puts «EN » before each text.
function answer(prompt) {
  const isTranslation = prompt.includes("Translate each value");
  asked.push({ prompt, isTranslation });
  if (!isTranslation) return ANSWERS[path];
  const texts = JSON.parse(prompt.slice(prompt.indexOf("same keys:") + 10));
  return Object.fromEntries(Object.entries(texts).map(([k, v], i) => [k, breakTranslation && i === 0 ? "" : `EN ${v}`]));
}
globalThis.fetch = async (url, init) => {
  const u = String(url), body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
  const flat = (x) => (typeof x === "string" ? x : Array.isArray(x) ? x.map(flat).join("\n") : x?.text ?? (x?.content ? flat(x.content) : x?.parts ? flat(x.parts) : ""));
  if (u === "https://api.anthropic.com/v1/messages") {
    const out = answer(`${flat(body.system)}\n${flat(body.messages)}`); asked.at(-1).by = "claude";
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } });
  }
  if (u.includes("generativelanguage.googleapis.com")) {
    const out = answer(`${flat(body.systemInstruction ?? "")}\n${flat(body.contents)}`); asked.at(-1).by = u.includes("m1-lite") ? "lite" : "gemini";
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: {} });
  }
  if (u === "https://api.resend.com/emails") { mails.push(body); return Response.json({ id: "x" }); }
  throw new Error(`unexpected request: ${u}`);
};
const call = async (p, extra = {}, body = BODIES[p]) => {
  path = p; asked = [];
  const res = await worker.fetch(new Request(`https://api.florvia.app${p}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://florvia.app", "CF-Connecting-IP": "9.9.9.9", "X-Device": "d1" }, body: JSON.stringify({ ...body, ...extra }) }), env, ctx);
  await Promise.all(pending.splice(0));
  return { status: res.status, body: await res.json() };
};
let failed = 0;
async function test(name, fn) { try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FAIL ", name, "\n     ", e.message); } }

await test("care sheet: written in Spanish, translated by Flash-Lite, fixed values untouched", async () => {
  const { status, body } = await call("/care", { lang: "en" });
  assert.equal(status, 200);
  assert.equal(asked.length, 2);
  assert.deepEqual(asked.map((a) => [a.isTranslation, a.by]), [[false, "claude"], [true, "lite"]]);
  assert.equal(body.commonName, "EN Limonero"); assert.equal(body.species, "Citrus limon"); assert.equal(body.notes, "EN Nota.");
  assert.equal(body.tips.summer, "EN Consejo."); assert.equal(body.feedTypes.spring, "EN Cítricos"); assert.deepEqual(body.buyTips, ["EN Hojas verdes."]);
  assert.deepEqual(body.alternatives, [{ commonName: "EN Naranjo", species: "Citrus sinensis" }]);
  assert.equal(body.plantIn, "maceta"); assert.equal(body.confidence, "alta");
});
await test("care sheet: the second time nobody is asked", async () => { const { body } = await call("/care", { lang: "en" }); assert.equal(asked.length, 0); assert.equal(body.notes, "EN Nota."); });
await test("care sheet: the Spanish one stays in Spanish", async () => { for (const extra of [{}, { lang: "es" }, { lang: "xx" }]) { const { body } = await call("/care", extra); assert.equal(asked.length, 0); assert.equal(body.notes, "Nota."); } });
await test("calendar: half a translation is an error to retry, and the retry only translates", async () => {
  breakTranslation = true;
  assert.equal((await call("/calendar", { lang: "en" })).status, 502);
  breakTranslation = false;
  const { body } = await call("/calendar", { lang: "en" });
  assert.deepEqual(asked.map((a) => a.isTranslation), [true]);
  assert.deepEqual(body.tasks[0], { type: "prune", title: "EN Podar ramas secas", how: "EN Con tijera limpia.", months: [3], matureOnly: false });
  assert.deepEqual(body.risks, ["wind"]);
});
for (const p of ["/place", "/suggest", "/identify", "/diagnose"]) await test(`${p}: asked for in English only when the app is in English`, async () => {
  assert.equal((await call(p)).status, 200); assert.doesNotMatch(asked[0].prompt, /en inglés británico/);
  assert.equal((await call(p, { lang: "en" })).status, 200); assert.equal(asked.length, 1); assert.match(asked[0].prompt, /en inglés británico/);
});
await test("8:00 alert in English", () => {
  const day = (n) => new Date(Date.parse("2026-10-10T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const every = Object.fromEntries(SEASONS.map((k) => [k, { water: 4, feed: 0 }]));
  const plants = ["Fern", "Rose"].map((name, i) => ({ id: `p${i}`, name, rainReaches: true, inPot: true, created: day(-30), seasons: every }));
  const garden = { plants, log: plants.map((p) => ({ id: `w${p.id}`, plantId: p.id, type: "water", date: day(-4) })) };
  const wx = (rain) => ({ today: 7, days: Array.from({ length: 14 }, (_, i) => ({ date: day(i - 7), max: 22, min: 14, rain: rain[i - 7] ?? 0, rainProb: rain[i - 7] ? 90 : 0, gust: 10, code: 1, uv: 4 })) });
  const say = (w) => withLang("en", () => dailyMessage(garden, w, day(0), 40, {})).msg;
  assert.deepEqual([say(wx({})).title, say(wx({})).body], ["Today in the garden: 2 jobs", "Water: Fern and Rose"]);
  assert.deepEqual([say(wx({ 2: 12 })).title, say(wx({ 2: 12 })).body], ["No need to water today", "🌧️ Don’t water Fern and Rose today: 12 mm of rain expected on Monday"]);
  assert.equal(dailyMessage(garden, wx({}), day(0), 40, {}).msg.body, "Regar: Fern y Rose");
});
await test("alert subscription keeps the language", async () => {
  const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "x", auth: "y" } };
  await call("/push/subscribe", { lang: "en" }, { sub, key: "ABCDEFGH12345678", lat: 40, lon: -3 });
  assert.equal([...kv].filter(([k]) => k.startsWith("push:")).map(([, v]) => JSON.parse(v).lang).join(), "en");
});
await test("email with the code in each language", async () => {
  await call("/email/start", { lang: "en" }, { email: "ana@example.com" });
  await call("/email/start", {}, { email: "eva@example.com" });
  assert.match(mails[0].subject, /^Your Florvia code: \d{3} \d{3}$/); assert.doesNotMatch(mails[0].text + mails[0].html, /código|jardín/i);
  assert.match(mails[1].subject, /^Tu código de Florvia: /);
});
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log("\nAll good");
