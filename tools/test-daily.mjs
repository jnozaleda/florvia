// Prueba del aviso de las 8:00 cuando depende de la lluvia (dailyMessage del Worker, con las reglas de app/rules.js).
// Uso: node tools/test-daily.mjs  (sale con código 1 si algo falla)
import { register } from "node:module";
import assert from "node:assert/strict";

// El Worker importa "cloudflare:email", que solo existe en Cloudflare.
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(s, c, next) { return s === "cloudflare:email" ? { url: "data:text/javascript,export class EmailMessage {}", shortCircuit: true } : next(s, c); }
`));
const { dailyMessage } = await import(new URL("../worker/src/worker.js", import.meta.url));

const START = "2026-10-10"; // sábado
const iso = (n) => new Date(Date.parse(`${START}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// Tiempo visto el día n: `rain` y `max` van por día (0 = START).
const wx = (n, rain = {}, max = {}) => ({ today: 7, days: Array.from({ length: 14 }, (_, i) => { const d = n + i - 7; return { date: iso(d), max: max[d] ?? 22, min: 14, rain: rain[d] ?? 0, rainProb: rain[d] ? 90 : 0, gust: 10, code: 1, uv: 4 }; }) });
const every = (d) => Object.fromEntries(["spring", "summer", "autumn", "winter"].map((k) => [k, { water: d, feed: 0 }]));
const plant = { id: "a", name: "Geranio", rainReaches: true, inPot: true, created: iso(-30), seasons: every(4) };
const garden = (plants = [plant]) => ({ plants, log: plants.map((p) => ({ id: `w${p.id}`, plantId: p.id, type: "water", date: iso(-4) })) });
const on = (g, n, w, before) => dailyMessage(g, w, iso(n), 40, before);
let failed = 0;
function test(name, fn) { try { fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

test("lluvia en dos días: dice que no riegues y por qué, y lo recuerda", () => {
  const r = on(garden(), 0, wx(0, { 2: 12 }));
  assert.equal(r.msg.title, "Hoy no hace falta regar");
  assert.equal(r.msg.body, "🌧️ Hoy no riegues Geranio: se esperan 12 mm el lunes");
  assert.deepEqual(r.waits, { a: { from: iso(0), on: iso(2), mm: 12 } });
});
test("llovió bastante: lo da por regado y deja de esperar", () => {
  const { waits } = on(garden(), 0, wx(0, { 1: 12 }));
  const r = on(garden(), 2, wx(2, { 1: 12 }), waits);
  assert.equal(r.msg.body, "🌧️ Han caído 12 mm: Geranio ya no necesita riego");
  assert.deepEqual(r.waits, {});
  assert.equal(on(garden(), 3, wx(3, { 1: 12 }), r.waits).msg, null);
});
test("cayó poco: pide regar y dice cuánto cayó, una sola vez", () => {
  const { waits } = on(garden(), 0, wx(0, { 1: 12 }));
  const r = on(garden(), 2, wx(2, { 1: 3 }), waits);
  assert.equal(r.msg.title, "Hoy en el jardín: 1 tarea");
  assert.equal(r.msg.body, "Regar: Geranio\nGeranio: solo han caído 3 de los 12 mm previstos: riega hoy");
  assert.equal(on(garden(), 3, wx(3, { 1: 3 }), r.waits).msg.body, "Regar: Geranio");
});
test("lluvia anunciada cada día para mañana que nunca cae: la maceta espera dos mañanas y a la tercera pide agua", () => {
  let waits = {};
  const titles = [0, 1, 2].map((n) => { const r = on(garden(), n, wx(n, { [n + 1]: 12 }), waits); waits = r.waits; return r.msg.title; });
  assert.deepEqual(titles, ["Hoy no hace falta regar", "Hoy no hace falta regar", "Hoy en el jardín: 1 tarea"]);
});
test("calor hoy y lluvia mañana: pide regar", () => assert.match(on(garden(), 0, wx(0, { 1: 12 }, { 0: 38 })).msg.body, /^Regar: Geranio/));
test("si ya la regaste mientras esperaba, no dice nada", () => {
  const { waits } = on(garden(), 0, wx(0, { 1: 12 }));
  const g = garden(); g.log.push({ id: "x", plantId: "a", type: "water", date: iso(1) });
  assert.equal(on(g, 2, wx(2), waits).msg, null);
});
test("sin previsión del tiempo: pide regar y conserva lo que esperaba", () => {
  const waits = { a: { from: iso(0), on: iso(1), mm: 12 } };
  const r = on(garden(), 1, null, waits);
  assert.equal(r.msg.body, "Regar: Geranio"); assert.deepEqual(r.waits, waits);
});
test("varias plantas: una línea por motivo", () => {
  const g = garden([plant, { ...plant, id: "b", name: "Lavanda" }, { ...plant, id: "c", name: "Helecho", rainReaches: false }]);
  assert.equal(on(g, 0, wx(0, { 1: 9 })).msg.body, "Regar: Helecho\n🌧️ Hoy no riegues Geranio y Lavanda: se esperan 9 mm mañana");
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas del aviso de las 8:00 pasan");
