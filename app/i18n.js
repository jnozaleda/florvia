// The two languages of Florvia. The Spanish text is the key: tr`Regar cada ${n} días` looks up "Regar cada {0} días" in en.js
// and falls back to the Spanish text when it isn't there. tools/test-i18n.mjs checks that nothing is missing.
// Always import this file without «?v=»: with two different addresses there would be two copies, each with its own language.
import { EN } from "./en.js";

// Languages of people who read Spanish without trouble; everybody else gets English.
const READS_SPANISH = /^(es|ca|gl|eu|ast|an)\b/i;

// The language chosen in Ajustes, else the phone's. Gardens from before English existed stay in Spanish until their owner changes it.
export function detectLang() {
  try {
    if (typeof document === "undefined" || location.pathname.startsWith("/panel/")) return "es";
    const chosen = localStorage.getItem("mj_lang");
    if (chosen === "es" || chosen === "en") return chosen;
    if (!localStorage.getItem("mj_lang_auto")) {
      if (localStorage.getItem("mj_data")) return "es";
      localStorage.setItem("mj_lang_auto", "1");
    }
    return READS_SPANISH.test(navigator.language || "es") ? "es" : "en";
  } catch { return "es"; }
}

let current = detectLang();
export const lang = () => current;
// Runs fn (never async) in another language: the Worker serves both at once.
export function withLang(l, fn) {
  const before = current;
  current = l === "en" ? "en" : "es";
  try { return fn(); } finally { current = before; }
}

export function tr(strings, ...values) {
  let key = strings[0];
  for (let i = 1; i < strings.length; i++) key += `{${i - 1}}${strings[i]}`;
  const text = (current === "en" && EN[key]) || key;
  return text.replace(/\{(\d+)\}/g, (whole, i) => (i < values.length ? String(values[i]) : whole));
}
// For a text that comes from a variable (static HTML).
export const trText = (text) => (current === "en" && EN[text]) || text;

// Dates. In English, the order of the person's own country (5 January or January 5).
export const locale = () => {
  if (current === "es") return "es-ES";
  const own = typeof document === "undefined" ? "" : navigator.language || "";
  return /^en-/i.test(own) ? own : "en-GB";
};

// A fixed table of labels whose texts are looked up each time they are read, so they follow withLang.
export function labels(make) {
  const out = {};
  for (const k of Object.keys(make())) Object.defineProperty(out, k, { enumerable: true, get: () => make()[k] });
  return out;
}

// The texts written straight in the HTML page, plus the attributes read aloud.
export function translateDom(root = document) {
  if (current === "es") return;
  if (root === document) document.documentElement.lang = current;
  const walker = document.createTreeWalker(root.body ?? root, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const text = n.data.trim();
    if (text && !/^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName)) n.data = n.data.replace(text, () => trText(text));
  }
  for (const el of root.querySelectorAll("[aria-label],[placeholder],[title],[alt]")) {
    for (const a of ["aria-label", "placeholder", "title", "alt"]) if (el.hasAttribute(a)) el.setAttribute(a, trText(el.getAttribute(a)));
  }
}
