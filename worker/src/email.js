// The person's email: asked when the first plant is saved, and the way back to the garden on another phone. There is no account and no password:
// we send a code, and whoever types it gets the key of the garden tied to that email. The garden itself keeps working with its key.
// Everything lives in D1, not in KV: codes and counters must be exact at once, and KV can take a minute to show a change.
// Emails go out through Resend (secret RESEND_API_KEY). Without the secret, or with EMAIL_MODE = "off", the app doesn't ask for it.
const CODE_MS = 10 * 60000;
const HOUR = 3600000;
const TRIES = 5;
const LIMITS = { hour: 3, day: 8, ip: 10 }; // codes per address and hour, per address and day, per connection and day
const KEY = /^[A-Z0-9]{16}$/;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const gardenOf = async (key) => (await sha(`usage:${key}`)).slice(0, 16); // the same id as in the usage log and the plans

// "required" (no email, no saved plant), "optional" (it can be skipped) or "off". The app reads it from /health, so it changes without a new version.
export const emailMode = (env) => (env.DB && env.RESEND_API_KEY && ["required", "optional"].includes(env.EMAIL_MODE) ? env.EMAIL_MODE : "off");
export function cleanEmail(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s.length <= 120 && /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+\.[^\s<>@,;:"()[\]\\.]{2,}$/.test(s) ? s : "";
}

const ready = new WeakSet();
async function ensureTables(env) {
  if (ready.has(env.DB)) return;
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS emails (email TEXT PRIMARY KEY, garden TEXT NOT NULL, key TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_emails_garden ON emails(garden)",
    "CREATE TABLE IF NOT EXISTS email_codes (email TEXT PRIMARY KEY, code TEXT NOT NULL, token TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS email_sends (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, who TEXT NOT NULL, ip TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_email_sends_day ON email_sends(day)",
    "CREATE TABLE IF NOT EXISTS garden_moves (old TEXT PRIMARY KEY, new TEXT NOT NULL, ts INTEGER NOT NULL)",
  ]) await env.DB.prepare(sql).run();
  ready.add(env.DB);
}

// ---- The message
const WORDS = {
  es: { subject: "Tu código de Florvia", is: "Tu código es", type: "Escríbelo en Florvia para guardar o recuperar tu jardín.", or: "O ábrelo en este navegador:", ask: "Escribe este código en Florvia para guardar o recuperar tu jardín:", open: "Abrir mi jardín",
    foot: "Caduca en 10 minutos y solo sirve una vez. Si no lo has pedido tú, ignora este correo." },
  en: { subject: "Your Florvia code", is: "Your code is", type: "Type it in Florvia to save your garden or get it back.", or: "Or open it in this browser:", ask: "Type this code in Florvia to save your garden or get it back:", open: "Open my garden",
    foot: "It expires in 10 minutes and works only once. If you didn’t ask for it, ignore this email." },
};
function message(code, link, lang = "es") {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const w = WORDS[lang] ?? WORDS.es;
  return {
    subject: `${w.subject}: ${spaced}`,
    text: `${w.is} ${spaced}\n\n${w.type}${link ? `\n\n${w.or}\n${link}` : ""}\n\n${w.foot}`,
    html: `<!doctype html><html lang="${lang}"><body style="margin:0;padding:24px;background:#f4f5f1;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1c1c1e">
<div style="max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:28px">
<p style="margin:0 0 16px;font-weight:700;color:#2f8f4e">Florvia</p>
<p style="margin:0 0 12px;font-size:16px;line-height:1.5">${w.ask}</p>
<p style="margin:0 0 20px;font-size:34px;font-weight:700;letter-spacing:4px">${spaced}</p>
${link ? `<p style="margin:0 0 20px"><a href="${link}" style="display:inline-block;background:#2f8f4e;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${w.open}</a></p>` : ""}
<p style="margin:0;font-size:13px;line-height:1.5;color:#6e6e73">${w.foot}</p></div></body></html>`,
  };
}
async function send(env, to, msg) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM || "Florvia <hola@florvia.app>", to: [to], ...msg }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`resend ${res.status}`); // never the body: it can repeat the address, and this ends up in the log
}

// ---- Asking for a code. Answers { status, body }. «later» = we can't send now: the app saves the plant on the phone and asks another day.
// The answer is the same whether or not the address has a garden. `alert(kind, subject, text)` tells Noza.
export async function emailStart(env, { email: raw, ip, lang = "es" }, alert = async () => {}) {
  const email = cleanEmail(raw);
  if (!email) return { status: 400, body: { error: "email" } };
  if (emailMode(env) === "off") return { status: 503, body: { error: "later" } };
  await ensureTables(env);
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const cap = Number(env.EMAIL_DAILY_LIMIT) || 80;
  const who = (await sha(`mail:${email}`)).slice(0, 24);
  const conn = (await sha(`mailip:${ip || "unknown"}`)).slice(0, 24);
  const id = crypto.randomUUID();
  const count = async (where, ...args) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM email_sends WHERE ${where}`).bind(...args).first())?.n ?? 0;
  // Counted and written in one step, so requests at the same instant can't go past a limit.
  const took = await env.DB.prepare(`INSERT INTO email_sends (id, ts, day, who, ip) SELECT ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM email_sends WHERE day = ?) < ? AND (SELECT COUNT(*) FROM email_sends WHERE who = ? AND ts > ?) < ?
      AND (SELECT COUNT(*) FROM email_sends WHERE who = ? AND day = ?) < ? AND (SELECT COUNT(*) FROM email_sends WHERE ip = ? AND day = ?) < ?`)
    .bind(id, now, day, who, conn, day, cap, who, now - HOUR, LIMITS.hour, who, day, LIMITS.day, conn, day, LIMITS.ip).run();
  if (!took.meta?.changes) {
    if ((await count("who = ? AND ts > ?", who, now - HOUR)) >= LIMITS.hour || (await count("who = ? AND day = ?", who, day)) >= LIMITS.day) return { status: 429, body: { error: "wait" } };
    if ((await count("day = ?", day)) >= cap) await alert("email-cap", "Florvia · Tope diario de correos con código", `Hoy ya se han enviado ${cap} códigos y no salen más hasta mañana.\nMientras tanto la gente puede guardar plantas en su móvil sin poner el email; se lo pediremos otro día.\nSi es uso real, sube EMAIL_DAILY_LIMIT y el plan de Resend.`);
    return { status: 503, body: { error: "later" } };
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const token = hex(crypto.getRandomValues(new Uint8Array(24)));
  await env.DB.prepare("INSERT OR REPLACE INTO email_codes (email, code, token, expires, tries) VALUES (?, ?, ?, ?, 0)")
    .bind(email, await sha(`code:${email}:${code}`), await sha(`token:${token}`), now + CODE_MS).run();
  // The link opens the garden in a browser, so it only goes to an address that has one already. Only its owner sees the difference.
  const known = await env.DB.prepare("SELECT 1 AS x FROM emails WHERE email = ?").bind(email).first();
  try { await send(env, email, message(code, known ? `https://florvia.app/app/#entrar=${token}` : "", lang)); }
  catch (err) {
    console.error("email send", err?.message);
    await env.DB.prepare("DELETE FROM email_sends WHERE id = ?").bind(id).run();
    await alert("email-fail", "Florvia · No salen los correos con el código", `El envío ha fallado (${err?.message}).\nLa gente puede guardar plantas en su móvil sin poner el email; se lo pediremos otro día.\nRevisa la clave, el dominio y el límite en resend.com.`);
    return { status: 503, body: { error: "later" } };
  }
  return { status: 200, body: { ok: true } };
}

// ---- Checking it: with the code (email + code) or the link (token). `key` = the garden of this phone, or a new one. If the email already had a
// garden, its key comes back (existing: true); if not, the email is tied to `key`. `old` = the address this one replaces in the same garden.
export async function emailVerify(env, { email: raw, code: typed, token, key, old }) {
  if (!env.DB) return { status: 500, body: { error: "db" } };
  if (!KEY.test(key ?? "")) return { status: 400, body: { error: "key" } };
  await ensureTables(env);
  const now = Date.now();
  let email = "";
  if (token) {
    if (!/^[a-f0-9]{48}$/.test(token)) return { status: 410, body: { error: "expired" } };
    const row = await env.DB.prepare("DELETE FROM email_codes WHERE token = ? AND expires > ? RETURNING email").bind(await sha(`token:${token}`), now).first();
    if (!row) return { status: 410, body: { error: "expired" } };
    email = row.email;
  } else {
    email = cleanEmail(raw);
    const code = String(typed ?? "").replace(/\D/g, "");
    if (!email || code.length !== 6) return { status: 400, body: { error: "code" } };
    // The try is spent before looking at the code, so many requests at once don't get more than five.
    const row = await env.DB.prepare("UPDATE email_codes SET tries = tries + 1 WHERE email = ? AND expires > ? AND tries < ? RETURNING code, tries").bind(email, now, TRIES).first();
    if (!row) return { status: 410, body: { error: "expired" } };
    const hash = await sha(`code:${email}:${code}`);
    if (row.code !== hash) return row.tries >= TRIES ? { status: 410, body: { error: "expired" } } : { status: 401, body: { error: "code" } };
    const used = await env.DB.prepare("DELETE FROM email_codes WHERE email = ? AND code = ?").bind(email, hash).run();
    if (!used.meta?.changes) return { status: 410, body: { error: "expired" } };
  }
  const garden = await gardenOf(key);
  const made = await env.DB.prepare("INSERT INTO emails (email, garden, key, created, seen) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET seen = excluded.seen RETURNING key, created")
    .bind(email, garden, key, now, now).first();
  const prev = cleanEmail(old);
  if (prev && prev !== email && made.key === key) await env.DB.prepare("DELETE FROM emails WHERE email = ? AND garden = ?").bind(prev, garden).run();
  return { status: 200, body: { key: made.key, existing: made.key !== key, email } };
}

// ---- Two gardens become one: what was paid in the garden that is left goes to the one that stays. Both keys prove the person holds both.
export async function gardenMove(env, { from, to }, moveApple) {
  if (!env.DB) return { status: 500, body: { error: "db" } };
  if (!KEY.test(from ?? "") || !KEY.test(to ?? "") || from === to) return { status: 400, body: { error: "key" } };
  await ensureTables(env);
  const [a, b] = [await gardenOf(from), await gardenOf(to)];
  const now = Date.now();
  const inForce = (g) => env.DB.prepare("SELECT plan, source FROM entitlements WHERE garden = ? AND (until IS NULL OR until > ?)").bind(g, now).first();
  const [mine, theirs] = [await inForce(a), await inForce(b)];
  // A plan paid in the garden that stays is not touched, unless this one is better (for life). Then each keeps its own, and nothing is lost.
  const better = mine && (!theirs || (theirs.source === "invite" && mine.source !== "invite") || (mine.plan === "lifetime" && theirs.plan !== "lifetime"));
  if (better && mine.source !== "apple") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM entitlements WHERE garden = ?").bind(b),
      env.DB.prepare("UPDATE entitlements SET garden = ? WHERE garden = ?").bind(b, a),
    ]);
    // Polar keeps sending its notices with the first garden: from now on they count for the new one.
    if (mine.source === "polar") await env.DB.batch([
      env.DB.prepare("DELETE FROM garden_moves WHERE old = ?").bind(b),
      env.DB.prepare("UPDATE garden_moves SET new = ? WHERE new = ?").bind(b, a),
      env.DB.prepare("INSERT OR REPLACE INTO garden_moves (old, new, ts) VALUES (?, ?, ?)").bind(a, b, now),
    ]);
  }
  await moveApple(env, a, b);
  return { status: 200, body: { ok: true } };
}
export async function movedGarden(env, garden) {
  try { return (await env.DB.prepare("SELECT new FROM garden_moves WHERE old = ?").bind(garden).first())?.new ?? garden; } catch { return garden; } // no table yet: nothing moved
}
export async function unlinkMove(env, garden) {
  try { await env.DB.prepare("DELETE FROM garden_moves WHERE old = ?").bind(garden).run(); } catch { /* no table yet: nothing moved */ }
}
// The gardens whose Polar customer may be this one's: those that moved here, newest first, and itself.
export async function polarGardens(env, garden) {
  try { return [...((await env.DB.prepare("SELECT old FROM garden_moves WHERE new = ? ORDER BY ts DESC").bind(garden).all()).results ?? []).map((r) => r.old), garden]; } catch { return [garden]; }
}

// ---- Small uses from worker.js
export async function hasEmail(env, garden) {
  try { return Boolean(garden && (await env.DB.prepare("SELECT 1 AS x FROM emails WHERE garden = ? LIMIT 1").bind(garden).first())); } catch { return false; }
}
// { garden: "a@b.com, c@d.com" }, for «Uso de la app» (only with the access code).
export async function emailsByGarden(env) {
  const out = {};
  try { for (const r of (await env.DB.prepare("SELECT garden, email FROM emails ORDER BY created").all()).results ?? []) out[r.garden] = out[r.garden] ? `${out[r.garden]}, ${r.email}` : r.email; } catch { /* no table yet */ }
  return out;
}
export async function forgetEmails(env, key) {
  if (!env.DB) return;
  await ensureTables(env);
  const garden = await gardenOf(key);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM email_codes WHERE email IN (SELECT email FROM emails WHERE garden = ?)").bind(garden),
    env.DB.prepare("DELETE FROM emails WHERE garden = ?").bind(garden),
  ]);
}
export async function cleanEmails(env) {
  await ensureTables(env);
  await env.DB.batch([env.DB.prepare("DELETE FROM email_codes WHERE expires < ?").bind(Date.now()), env.DB.prepare("DELETE FROM email_sends WHERE ts < ?").bind(Date.now() - 48 * HOUR)]);
}
