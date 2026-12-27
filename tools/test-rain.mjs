// Prueba de la lluvia como riego (app/rules.js: rainCredits, dueTasks). Uso: node tools/test-rain.mjs
import assert from "node:assert/strict";
import { rainCredits, dueTasks, irrigationRain, weatherChecks, nextWaits, upcomingTasks } from "../app/rules.js";

const TODAY = "2026-10-10";
const iso = (back) => new Date(Date.parse(`${TODAY}T12:00:00Z`) - back * 86400000).toISOString().slice(0, 10);
// 7 past days (index 0 = 7 days ago … 6 = yesterday), today (7) and 6 more
const wx = (rainBy = {}, future = {}) => ({ today: 7, days: Array.from({ length: 14 }, (_, i) => ({ date: iso(7 - i), max: 22, min: 14, rain: i < 7 ? (rainBy[7 - i] ?? 0) : (future[i - 7] ?? 0), rainProb: i < 7 ? 0 : (future[i - 7] ? 90 : 0), gust: 10, code: 1, uv: 4 })) });
const seasons = { spring: { water: 4, feed: 0 }, summer: { water: 4, feed: 0 }, autumn: { water: 4, feed: 0 }, winter: { water: 4, feed: 0 } };
const out = { id: "a", name: "Lavanda", rainReaches: true, created: iso(30), seasons };
const covered = { id: "b", name: "Geranio", rainReaches: false, created: iso(30), seasons };
const drip = { id: "c", name: "Tomate", rainReaches: true, autoWater: true, created: iso(30), seasons };
const water = (plantId, back) => ({ id: `w${plantId}${back}`, plantId, type: "water", date: iso(back) });
let failed = 0;
function test(name, fn) { try { fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

test("12 mm anteayer: la lluvia cuenta como riego de ese día, solo para la planta a la que le llega", () => {
  const c = rainCredits([out, covered, drip], [], wx({ 2: 12 }), TODAY);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].plantId, c[0].date, c[0].type, c[0].note, c[0].auto, c[0].mm], ["a", iso(2), "water", "Lluvia", true, 12]);
});
test("llovizna de 3 mm no cuenta", () => assert.equal(rainCredits([out], [], wx({ 1: 3 }), TODAY).length, 0));
test("si regaste después de la lluvia, no cuenta; si regaste antes, sí", () => {
  assert.equal(rainCredits([out], [water("a", 1)], wx({ 3: 10 }), TODAY).length, 0);
  assert.equal(rainCredits([out], [water("a", 5)], wx({ 3: 10 }), TODAY).length, 1);
});
test("regar el mismo día que llovió tampoco se duplica", () => assert.equal(rainCredits([out], [water("a", 3)], wx({ 3: 10 }), TODAY).length, 0));
test("varios días de lluvia: solo se anota el último", () => {
  const c = rainCredits([out], [], wx({ 5: 8, 2: 15 }), TODAY);
  assert.deepEqual(c.map((x) => x.date), [iso(2)]);
});
test("la lluvia de hoy (previsión) no se anota", () => assert.equal(rainCredits([out], [], wx({}, { 0: 20 }), TODAY).length, 0));
test("lo deshecho no vuelve (tombstone) y no se duplica lo ya anotado", () => {
  const id = `rain-a-${iso(2)}`;
  assert.equal(rainCredits([out], [], wx({ 2: 12 }), TODAY, { [id]: 1 }).length, 0);
  assert.equal(rainCredits([out], [{ id, plantId: "a", type: "water", date: iso(2) }], wx({ 2: 12 }), TODAY).length, 0);
});
test("lluvia anterior a que existiera la planta no cuenta", () => {
  assert.equal(rainCredits([{ ...out, created: iso(1) }], [], wx({ 3: 12 }), TODAY).length, 0);
});
test("efecto en el calendario: sin lluvia el riego está atrasado; con ella toca más adelante", () => {
  const log = [water("a", 6)]; // regada hace 6 días, cada 4: atrasada 2 días
  const before = dueTasks([out], log, wx({ 2: 12 }), TODAY, 40, 0);
  assert.equal(before.find((t) => t.type === "water").days, -2);
  const after = dueTasks([out], [...log, ...rainCredits([out], log, wx({ 2: 12 }), TODAY)], wx({ 2: 12 }), TODAY, 40, 0);
  assert.equal(after.find((t) => t.type === "water"), undefined); // próxima: iso(2)+4 = dentro de 2 días
});
test("el aviso de «ayer cayó» ya no sale en la tarea (lo resuelve el registro)", () => {
  const t = dueTasks([out], [water("a", 6)], wx({ 1: 12 }), TODAY, 40, 0).find((x) => x.type === "water");
  assert.equal(t.advice, null);
});
test("la lluvia prevista hoy o mañana sigue avisando", () => {
  const t = dueTasks([out], [water("a", 5)], wx({}, { 0: 9 }), TODAY, 40, 0).find((x) => x.type === "water");
  assert.equal(t.advice.kind, "wait"); assert.match(t.advice.text, /Se esperan 9 mm hoy/);
});

const drip2 = { id: "d", name: "Rosal", zone: "Terraza", rainReaches: true, autoWater: true, created: iso(30), seasons };
const dripCovered = { id: "e", name: "Helecho", zone: "Porche", rainReaches: false, autoWater: true, created: iso(30), seasons };
test("riego automático: ha llovido 9 mm y se esperan 6 → avisa de pausar la zona", () => {
  const r = irrigationRain([drip2, out], wx({ 1: 9 }, { 1: 6 }), TODAY);
  assert.deepEqual(r.pause.map((z) => [z.zone, z.past, z.soon, z.plants.length]), [["Terraza", 9, 6, 1]]);
});
test("riego automático: con poca lluvia o plantas a cubierto no avisa", () => {
  assert.equal(irrigationRain([drip2], wx({ 1: 3 }, { 1: 3 }), TODAY).pause.length, 0);
  assert.equal(irrigationRain([dripCovered], wx({ 1: 20 }), TODAY).pause.length, 0);
});
test("riego automático: la lluvia prevista con poca probabilidad no cuenta", () => {
  const w = wx({}, { 1: 20 }); w.days[8].rainProb = 30;
  assert.equal(irrigationRain([drip2], w, TODAY).pause.length, 0);
});
test("zona pausada: solo pide reanudar cuando ya no se espera lluvia (mientras llueve no dice nada)", () => {
  const calm = irrigationRain([drip2], wx({ 1: 9 }), TODAY, ["Terraza"]);
  assert.deepEqual([calm.pause.length, calm.resume.map((z) => z.zone)], [0, ["Terraza"]]);
  const wet = irrigationRain([drip2], wx({}, { 1: 12 }), TODAY, ["Terraza"]);
  assert.deepEqual([wet.pause.length, wet.resume.length], [0, 0]);
});

// ---------- Esperar a la lluvia ----------
// `out` se riega cada 4 días: con el último riego hace 4, toca hoy.
const pot = { ...out, inPot: true };
const hot = (w, back, max) => { w.days[7 + back].max = max; return w; };
const ask = (plant, back, w, waits) => dueTasks([plant], [water("a", back)], w, TODAY, 40, 0, waits).find((t) => t.type === "water");
test("lluvia pasado mañana y sin calor: espera, también en maceta, y dice por qué", () => {
  for (const p of [out, pot]) { const t = ask(p, 4, wx({}, { 2: 12 })); assert.equal(t.advice.kind, "wait"); assert.match(t.advice.text, /12 mm el lunes/); assert.equal(t.advice.on, iso(-2)); }
});
test("lluvia dentro de 3 días o poco probable: no espera", () => {
  assert.equal(ask(out, 4, wx({}, { 3: 12 })).advice, null);
  const w = wx({}, { 1: 12 }); w.days[8].rainProb = 50;
  assert.equal(ask(out, 4, w).advice, null);
});
test("calor antes de la lluvia: riega hoy sin esperar", () => {
  const t = ask(out, 4, hot(wx({}, { 1: 12 }), 0, 38));
  assert.equal(t.advice.kind, "urgent"); assert.match(t.advice.text, /38° hoy: riega hoy, sin esperar/);
});
test("calor después de la lluvia no impide esperar; con lluvia en camino no se adelanta un riego que aún no toca", () => {
  assert.equal(ask(out, 4, hot(wx({}, { 0: 12 }), 1, 34)).advice.kind, "wait");
  assert.equal(ask(out, 2, hot(wx({}, { 1: 12 }), 0, 34)), undefined);
  assert.equal(ask(out, 2, hot(wx(), 0, 34)).advice.kind, "urgent"); // sin lluvia sí se adelanta, como siempre
});
test("la espera tiene límite: 2 días de retraso en suelo y 1 en maceta, esperando como mucho a mañana", () => {
  const rain = wx({}, { 1: 12 });
  assert.equal(ask(out, 6, rain).advice.kind, "wait"); assert.equal(ask(out, 7, rain).advice, null);
  assert.equal(ask(pot, 5, rain).advice.kind, "wait"); assert.equal(ask(pot, 6, rain).advice, null);
});
test("una planta de riego diario no espera más de un turno", () => {
  const daily = { ...out, seasons: { ...seasons, autumn: { water: 1, feed: 0 } } };
  assert.equal(ask(daily, 1, wx({}, { 1: 12 })).advice.kind, "wait");
  assert.equal(ask(daily, 1, wx({}, { 2: 12 })).advice, null);
});
test("a cubierto o en interior no espera nunca", () => {
  assert.equal(ask({ ...out, rainReaches: false }, 4, wx({}, { 1: 12 })).advice, null);
  assert.equal(ask({ ...out, indoor: true }, 4, wx({}, { 1: 12 })).advice, null);
});
test("si no llueve lo suficiente lo dice: 3 de 12 mm, nada, o la lluvia se retrasa", () => {
  const waits = { a: { from: iso(2), on: iso(1), mm: 12 } };
  assert.deepEqual([ask(out, 6, wx({ 1: 3 }), waits).advice.kind, ask(out, 6, wx({ 1: 3 }), waits).advice.text], ["missed", "Solo han caído 3 de los 12 mm previstos: riega hoy"]);
  assert.match(ask(out, 6, wx(), waits).advice.text, /No ha llovido/);
  assert.match(ask(out, 5, wx(), { a: { from: iso(1), on: iso(-1), mm: 12 } }).advice.text, /previsión ha cambiado/);
});
test("nextWaits recuerda desde cuándo se espera y olvida lo que ya no está pendiente", () => {
  const tasks = dueTasks([out], [water("a", 5)], wx({}, { 1: 9 }), TODAY, 40, 0);
  assert.deepEqual(nextWaits({}, tasks, TODAY), { a: { from: TODAY, on: iso(-1), mm: 9 } });
  assert.deepEqual(nextWaits({ a: { from: iso(1), on: TODAY, mm: 12 } }, tasks, TODAY), { a: { from: iso(1), on: iso(-1), mm: 9 } });
  assert.deepEqual(nextWaits({ a: { from: iso(1), on: TODAY, mm: 12 } }, [], TODAY), {});
});
test("«Próximos días» cuenta desde el día de la lluvia, no desde hoy", () => {
  const next = (w) => upcomingTasks([out], [water("a", 4)], TODAY, 40, 7, w).find((d) => d.items.length).date;
  assert.equal(next({}), iso(-4)); assert.equal(next({ a: iso(-2) }), iso(-6));
});
test("dos días seguidos de 4 mm cuentan como riego; 4 mm con un día seco en medio, no", () => {
  const c = rainCredits([out], [], wx({ 2: 4, 1: 4 }), TODAY);
  assert.deepEqual([c[0].date, c[0].mm], [iso(1), 8]);
  assert.equal(rainCredits([out], [], wx({ 3: 4, 1: 4 }), TODAY).length, 0);
  assert.equal(rainCredits([out], [water("a", 2)], wx({ 2: 4, 1: 4 }), TODAY).length, 0); // la del día del riego no suma
  assert.equal(rainCredits([out], [], wx({ 2: 12, 1: 1 }), TODAY)[0].date, iso(2)); // una llovizna después no mueve la fecha
});
test("riego automático: el aviso de las 8:00 y la tarjeta de la app dicen lo mismo", () => {
  const says = (w) => [weatherChecks([drip2], w, TODAY).some((c) => c.title.startsWith("Riego automático")), irrigationRain([drip2], w, TODAY).pause.length > 0];
  const unlikely = wx({}, { 1: 12 }); unlikely.days[8].rainProb = 20;
  assert.deepEqual(says(unlikely), [false, false]);
  assert.deepEqual(says(wx({}, { 1: 12 })), [true, true]);
  assert.deepEqual(says(wx({ 1: 3, 2: 3 })), [false, false]);
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas de lluvia pasan");
