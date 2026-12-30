// Every text of the app must have its English version (app/en.js, app/luz/i18n.js).
//   node tools/test-i18n.mjs
// Reads the tr`…` of the code and the texts written in the two HTML pages. No dependencies.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EN } from "../app/en.js";
import { tr, withLang } from "../app/i18n.js";
import { CARE, SEASON_LABEL, whenLabel, weatherAlerts } from "../app/rules.js";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..", "app");
const read = (f) => readFileSync(join(APP, f), "utf8");
const luzSource = read("luz/i18n.js");
const EN_LUZ = Function(`return ${luzSource.match(/const EN = (\{[\s\S]*?\n\});/)[1]}`)();
let bad = 0;
const fail = (msg) => { bad++; console.error(`✗ ${msg}`); };

// The key of each tr`…`: the text with {0}, {1}… where a value goes. Values can hold templates, with more tr inside.
export function keysOf(src) {
  const keys = [];
  // From just after a backtick: returns [key, end]. Reads the values as code.
  const template = (i) => {
    let key = "", n = 0;
    for (; src[i] !== "`"; i++) {
      if (i >= src.length) throw new Error("plantilla sin cerrar");
      if (src[i] === "\\") { const c = src[++i]; key += c === "n" ? "\n" : c; continue; }
      if (src[i] === "$" && src[i + 1] === "{") { key += `{${n++}}`; i = code(i + 2); continue; }
      key += src[i];
    }
    return [key, i];
  };
  const code = (i) => {
    for (let depth = 0; i < src.length; i++) {
      const c = src[i];
      if (c === "}" && depth-- === 0) return i;
      if (c === "{") depth++;
      else if (c === '"' || c === "'") { const q = c; for (i++; src[i] !== q; i++) if (src[i] === "\\") i++; }
      else if (c === "`") i = tagged(i);
    }
    return i;
  };
  const tagged = (i) => {
    const isTr = /(^|[^\w$.])tr$/.test(src.slice(Math.max(0, i - 3), i));
    const [key, end] = template(i + 1);
    if (isTr) keys.push(key);
    return end;
  };
  for (const m of src.matchAll(/(^|[^\w$.])tr`/g)) tagged(m.index + m[0].length - 1);
  return [...new Set(keys)];
}
const marks = (s) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join();
// Left out on purpose: English says it without that value.
const FEWER = new Set(["{0} quizá no necesite{1} riego"]);
function check(file, keys, dict) {
  for (const k of keys) {
    if (!/\p{L}{2}|^y$/u.test(k.replace(/\{\d+\}/g, ""))) continue;
    if (dict[k] === undefined) fail(`${file}: falta en inglés «${k}»`);
    else if (marks(k) !== marks(dict[k]) && !FEWER.has(k)) fail(`${file}: los valores {n} no coinciden en «${k}»`);
  }
}
// Texts written in the page, outside scripts and styles.
const staticTexts = (html) => {
  const page = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, "");
  return [...page.matchAll(/>([^<]+)</g), ...page.matchAll(/(?:aria-label|placeholder|title)="([^"]+)"/g)].map((m) => m[1].replace(/\s+/g, " ").trim()).filter((t) => /\p{L}{2}/u.test(t) && t !== "Florvia");
};

let total = 0;
for (const f of ["rules.js", "shared.js", "weather.js", "calendar.js", "native.js", "chat.js", "app.js"]) { const k = keysOf(read(f)); total += k.length; check(f, k, EN); }
check("worker.js", keysOf(read("../worker/src/worker.js")), EN); // the 8:00 alert
check("index.html", staticTexts(read("index.html")), EN);
const luz = read("luz/index.html");
for (const m of luz.matchAll(/<script>([\s\S]*?)<\/script>/g)) { const k = keysOf(m[1]); total += k.length; check("luz/index.html", k, EN_LUZ); }
for (const f of ["bar", "cloud", "dome", "integration", "photo", "placement"]) { const k = keysOf(read(`luz/${f}.js`)); total += k.length; check(`luz/${f}.js`, k, EN_LUZ); }
check("luz/index.html", staticTexts(luz), EN_LUZ);
if (total < 1500) fail(`solo se han encontrado ${total} textos: ¿ha cambiado la forma de escribirlos?`);

// The language changes for the time of one call, as the Worker needs, and the tables of labels follow it.
const same = (got, want) => { if (got !== want) fail(`esperaba «${want}» y es «${got}»`); };
same(CARE.water.label, "Regar");
same(withLang("en", () => CARE.water.label), "Water");
same(withLang("en", () => SEASON_LABEL.winter), "Winter");
same(withLang("en", () => tr`En ${3} días`), "In 3 days");
same(tr`En ${3} días`, "En 3 días");
same(withLang("en", () => whenLabel("2026-12-30", "2027-01-01")), "on Friday");
same(whenLabel("2026-12-30", "2027-01-01"), "el viernes");
if (typeof weatherAlerts !== "function") fail("rules.js");

if (bad) { console.error(`\n${bad} fallos`); process.exit(1); }
console.log(`✓ ${total} textos, todos con su versión en inglés`);
