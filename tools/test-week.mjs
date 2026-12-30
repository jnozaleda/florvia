// Prueba de «Esta semana en el jardín» (app/rules.js: groupGardenTasks). Uso: node tools/test-week.mjs
import assert from "node:assert/strict";
import { monthTasks, groupGardenTasks } from "../app/rules.js";

const TODAY = "2026-12-30";
const harvest = (title, how = title) => ({ type: "harvest", title, how, months: [11, 12, 1, 2] });
const lemon1 = { id: "a", name: "Limonero", species: "Citrus x limon", yearTasks: [harvest("Cosechar limones maduros", "Con tijeras.")] };
const lemon2 = { id: "b", name: "Limonero", nick: "Limonero 2", species: "Citrus limon", yearTasks: [harvest("Cosechar limones", "Cortando el pecíolo.")] };
const olive = { id: "c", name: "Olivo", species: "Olea europaea", yearTasks: [harvest("Cosechar aceitunas")] };
const week = (plants, log = []) => groupGardenTasks(monthTasks(plants, log, TODAY));
let failed = 0;
function test(name, fn) { try { fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FALLA", name, "\n     ", e.message); } }

test("dos limoneros con textos distintos: una sola fila, con las dos plantas", () => {
  const w = week([lemon1, lemon2]);
  assert.equal(w.length, 1);
  assert.deepEqual([w[0].title, w[0].how, w[0].members.map((m) => m.ref).sort()], ["Cosechar limones", "Cortando el pecíolo.", ["a:0", "b:0"]]);
});
test("también con «×» y con la variedad detrás", () => {
  assert.equal(week([{ ...lemon1, species: "Citrus × limon" }, { ...lemon2, species: "Citrus limon 'Eureka'" }]).length, 1);
});
test("la fila está hecha cuando lo están las dos", () => {
  const log = (plantId) => ({ id: plantId, plantId, type: "task", ref: `${plantId}:0`, date: TODAY });
  assert.equal(week([lemon1, lemon2], [log("a")])[0].done, false);
  assert.equal(week([lemon1, lemon2], [log("a"), log("b")])[0].done, true);
});
test("otra especie, otra fila; sin especie no se junta nada", () => {
  assert.equal(week([lemon1, lemon2, olive]).length, 2);
  assert.equal(week([{ ...lemon1, species: "" }, { ...lemon2, species: "" }]).length, 2);
});
test("dos cosechas distintas de la misma planta no se juntan", () => {
  assert.equal(week([{ ...lemon1, yearTasks: [harvest("Recoger flores"), harvest("Cosechar limones")] }]).length, 2);
});
test("la poda sigue planta a planta", () => {
  const prune = [{ type: "prune", title: "Podar", how: "", months: [12] }];
  assert.equal(week([{ ...lemon1, yearTasks: prune }, { ...lemon2, yearTasks: prune }]).length, 2);
});

if (failed) { console.log(`\n${failed} prueba(s) fallan`); process.exit(1); }
console.log("\nTodas las pruebas de la semana pasan");
