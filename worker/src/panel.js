// What the private panel shows besides the general report (/stats2): one person's history (GET /person), what is new since the last visit
// (GET /news) and which AI answered or failed, and why (table ai_tries). Everything is read with the access code; worker.js checks it.

// ---------- Which AI answered ----------
// One row per attempt with a model: result = "ok" or the reason it didn't answer. Nothing about who asked. Kept 90 days.
const CREATE = "CREATE TABLE IF NOT EXISTS ai_tries (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, result TEXT NOT NULL)";
const ready = new WeakSet();
async function ensureTries(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare(CREATE).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_ai_tries_day ON ai_tries(day)").run();
  ready.add(env.DB);
}
// Never throws: the count must not spoil an answer.
export async function noteTry(env, spec, result) {
  if (!env.DB || !result) return;
  try {
    await ensureTries(env);
    await env.DB.prepare("INSERT INTO ai_tries (ts, day, model, result) VALUES (?, ?, ?, ?)").bind(Date.now(), new Date().toISOString().slice(0, 10), spec, result).run();
  } catch (err) { console.error("ai tries", err?.message); }
}
export const cleanTries = (env) => env.DB.prepare("DELETE FROM ai_tries WHERE day < date('now', '-90 days')").run();
export async function aiHealth(env, since, today) {
  try {
    await ensureTries(env);
    const all = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
    const [rows, first, claude] = await Promise.all([
      all("SELECT model, result, COUNT(*) AS n, MAX(ts) AS last, SUM(day = ?) AS today FROM ai_tries WHERE day >= ? GROUP BY model, result", today, since),
      env.DB.prepare("SELECT MIN(ts) AS ts FROM ai_tries").first(),
      env.DB.prepare("SELECT n FROM claude_calls WHERE day = ?").bind(today).first().catch(() => null), // the table appears with the first call
    ]);
    const order = String(env.PROVIDER ?? "").split(",").map((p) => p.trim());
    const place = (m) => (order.includes(m) ? order.indexOf(m) : order.length);
    const models = {};
    for (const r of rows) {
      const m = (models[r.model] ??= { model: r.model, ok: 0, fails: [] });
      if (r.result === "ok") m.ok = r.n; else m.fails.push({ why: r.result, n: r.n, last: r.last, today: r.today });
    }
    for (const m of Object.values(models)) m.fails.sort((a, b) => b.n - a.n);
    return { since: first?.ts ?? null, models: Object.values(models).sort((a, b) => place(a.model) - place(b.model)), claude: { used: claude?.n ?? 0, limit: Number(env.CLAUDE_DAILY_LIMIT) || 0 } };
  } catch (err) { console.error("ai health", err?.message); return null; }
}

// ---------- People ----------
// The same rule as the report: a person is a synced garden or, if it isn't synced, a phone (whose earlier rows join the garden once it syncs).
const PEOPLE = `WITH dg AS (SELECT device, MAX(garden) AS garden FROM events WHERE garden <> '' AND device <> '' GROUP BY device),
  ev AS (SELECT e.ts, e.day, e.kind, e.name, e.device, CASE WHEN e.garden <> '' THEN e.garden WHEN dg.garden IS NOT NULL THEN dg.garden ELSE e.device END AS person
    FROM events e LEFT JOIN dg ON dg.device = e.device WHERE e.src IN ('prod', 'old') AND e.day >= ?)`;
const NOT_MINE = "NOT IN (SELECT person FROM ev WHERE person IN (SELECT id FROM internal) OR device IN (SELECT id FROM internal))";
// Things that happen by just opening the app. Someone with nothing else did nothing in it.
const PASSIVE = /^(app_open|open_(installed|browser)_\w+|install_view|keep_view|email_view|paywall_view)$/;
export const isPassive = (kind, name) => kind === "event" && PASSIVE.test(name);
const cleanStart = async (env) => (await env.DB.prepare("SELECT v FROM meta WHERE k = 'clean_start'").first())?.v ?? new Date().toISOString().slice(0, 10);

// One person: how they open the app, what they did each day and what the AI answered them. null = nobody with that id.
export async function personHistory(env, id) {
  const all = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
  const start = await cleanStart(env);
  const [rows, devices] = await Promise.all([
    all(`${PEOPLE} SELECT day, kind, name, COUNT(*) AS n, MIN(ts) AS first FROM ev WHERE person = ? GROUP BY day, kind, name ORDER BY first`, start, id),
    all(`${PEOPLE} SELECT DISTINCT device FROM ev WHERE person = ? AND device <> ''`, start, id),
  ]);
  if (!rows.length) return null;
  const days = {};
  for (const r of rows) (days[r.day] ??= { day: r.day, first: r.first, did: [] }).did.push({ kind: r.kind, name: r.name, n: r.n });
  const opened = (how) => rows.find((r) => r.name.startsWith(`open_${how}_`));
  const os = (r) => r.name.split("_").pop();
  const installed = opened("installed"), browser = opened("browser");
  // A case is saved under the garden, or under the phone if it wasn't synced yet.
  const ids = [id, ...devices.map((d) => d.device)].slice(0, 40);
  const cases = await all(`SELECT id, ts, kind, rating, name, has_photo FROM ai_cases WHERE garden = ? OR (garden = '' AND device IN (${ids.map(() => "?").join(",")})) ORDER BY ts DESC LIMIT 40`, id, ...ids)
    .catch(() => []); // the table appears with the first case
  return {
    id, first: rows[0].first, devices: devices.length,
    installed: installed ? { ts: installed.first, os: os(installed) } : null, browser: browser ? { os: os(browser) } : null,
    days: Object.values(days).sort((a, b) => (a.day < b.day ? 1 : -1)),
    cases: cases.map((c) => ({ id: c.id, ts: c.ts, kind: c.kind, rating: c.rating, name: c.name, photo: Boolean(c.has_photo) })),
  };
}

// What happened after `since` (ms), real use only.
export async function newsSince(env, since) {
  const all = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
  const count = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).first())?.n ?? 0;
  const start = await cleanStart(env);
  const mine = "garden NOT IN (SELECT id FROM internal) AND device NOT IN (SELECT id FROM internal)";
  await ensureTries(env);
  const [people, active, plants, comments, down, errors, sales, tries] = await Promise.all([
    all(`${PEOPLE} SELECT person AS id, MIN(ts) AS ts FROM ev WHERE person <> '' AND person ${NOT_MINE} GROUP BY person HAVING MIN(ts) > ? ORDER BY MIN(ts) DESC LIMIT 50`, start, since),
    count(`${PEOPLE} SELECT COUNT(DISTINCT person) AS n FROM ev WHERE person <> '' AND ts > ? AND person ${NOT_MINE}`, start, since),
    count(`${PEOPLE} SELECT COUNT(*) AS n FROM ev WHERE ts > ? AND name IN ('plant_add_ai', 'plant_add_manual') AND person ${NOT_MINE}`, start, since),
    count(`SELECT COUNT(*) AS n FROM feedback WHERE ts > ? AND src IN ('prod', 'old') AND ${mine}`, since),
    count("SELECT COUNT(*) AS n FROM ai_cases WHERE ts > ? AND rating = 0 AND internal = 0", since).catch(() => 0), // the table appears with the first case
    count(`SELECT COUNT(*) AS n FROM errors WHERE ts > ? AND src IN ('prod', 'old') AND ${mine}`, since),
    count("SELECT COUNT(*) AS n FROM entitlements WHERE since > ? AND source IN ('polar', 'apple') AND garden NOT IN (SELECT id FROM internal)", since),
    all("SELECT model, result, COUNT(*) AS n FROM ai_tries WHERE ts > ? AND result NOT IN ('ok', 'cap') GROUP BY model, result ORDER BY n DESC", since),
  ]);
  return { since, people, active, plants, comments, down, errors, sales, aiFails: tries.map((t) => ({ model: t.model, why: t.result, n: t.n })) };
}
