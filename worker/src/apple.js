// Premium bought in the iPhone app, straight with Apple (no company in between, no secrets to keep).
// Apple signs every purchase (a JWS with its certificates inside). This file checks that signature down to Apple's root certificate, keeps the
// purchase in `apple_purchases` and turns it into a row of `entitlements` (source = 'apple'), the same table Polar uses: so a plan bought on the
// iPhone also works on the web and the other way round. Signed purchases arrive two ways: from the app (/apple/sync) and from Apple, when
// something changes (/apple/webhook: renewed, cancelled, refunded).
import { X509Certificate } from "node:crypto";
import { appleSale } from "./purchase.js";
const DAY = 86400000;
export const APPLE_PRODUCTS = { florvia_premium_monthly: "monthly", florvia_premium_yearly: "yearly", florvia_premium_lifetime: "lifetime" };
// SHA-256 of «Apple Root CA - G3». The tests add their own.
export const APPLE_ROOTS = new Set(["63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79"]);

export const appleOpen = (env) => Boolean(env.APPLE_BUNDLE_ID);
// A subscription that renews has an end date in the table (the end of the paid period), but the person must not see it as «ends on».
export const appleRenews = (row) => row?.source === "apple" && String(row.note ?? "").endsWith("· renueva");

// ---- Apple's signature
const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const parse = (b64) => JSON.parse(new TextDecoder().decode(bytes(b64)));
const hex = (u8) => [...new Uint8Array(u8)].map((b) => b.toString(16).padStart(2, "0")).join("");
// Marks that Apple puts in the certificates used only for the App Store (1.2.840.113635.100.6.11.1 and .6.2.1). Without them, another
// certificate given out by Apple for something else would do.
const LEAF_MARK = "060a2a864886f76364060b01";
const INTER_MARK = "060a2a864886f76364060201";
// The signed content, or an error («jws: …») if Apple didn't sign it.
export async function appleVerify(jws) {
  try { return await verify(String(jws ?? "")); }
  catch (err) { throw new Error(String(err?.message).startsWith("jws:") ? err.message : `jws: ${err?.message}`); }
}
async function verify(jws) {
  const parts = jws.split(".");
  if (parts.length !== 3) throw new Error("jws: format");
  const head = parse(parts[0]);
  if (head.alg !== "ES256" || !Array.isArray(head.x5c) || head.x5c.length !== 3) throw new Error("jws: header");
  const [leaf, inter, root] = head.x5c.map((c) => new X509Certificate(bytes(c)));
  if (!APPLE_ROOTS.has(root.fingerprint256)) throw new Error("jws: root");
  if (!inter.ca || !inter.checkIssued(root) || !inter.verify(root.publicKey) || !leaf.checkIssued(inter) || !leaf.verify(inter.publicKey)) throw new Error("jws: chain");
  if (!hex(leaf.raw).includes(LEAF_MARK) || !hex(inter.raw).includes(INTER_MARK)) throw new Error("jws: use");
  const key = await crypto.subtle.importKey("spki", leaf.publicKey.export({ type: "spki", format: "der" }), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)))) throw new Error("jws: signature");
  const data = parse(parts[1]);
  // The certificates had to be valid the day Apple signed (an old purchase kept on the phone is still good).
  const day = Number(data.signedDate);
  if (!day || [leaf, inter, root].some((c) => !(Date.parse(c.validFrom) <= day && Date.parse(c.validTo) >= day))) throw new Error("jws: dates");
  return data;
}

// The garden travels inside the purchase as a UUID (appAccountToken). app/native.js builds it the same way.
export const gardenOfToken = (uuid) => {
  const m = /^([a-f0-9]{12})4([a-f0-9]{3})8([a-f0-9])0{14}$/.exec(String(uuid ?? "").toLowerCase().replace(/-/g, ""));
  return m ? m[1] + m[2] + m[3] : "";
};

// ---- What is kept
const ready = new WeakSet();
async function ensureTable(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS apple_purchases (
    id TEXT PRIMARY KEY, garden TEXT NOT NULL, product TEXT NOT NULL, bought INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0, grace INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0, renews INTEGER NOT NULL DEFAULT 1, sandbox INTEGER NOT NULL DEFAULT 0, signed INTEGER NOT NULL, renew_signed INTEGER NOT NULL DEFAULT 0)`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_apple_garden ON apple_purchases(garden)").run();
  ready.add(env.DB);
}
const ours = (env, t) => t?.bundleId === env.APPLE_BUNDLE_ID && ["Production", "Sandbox"].includes(t.environment);

// Saves one purchase and returns the gardens it touches. `garden` = who sends it; `move` = they asked for it (bought or restored), so a purchase
// that was on another garden comes to this one. It is never on two at once.
async function savePurchase(env, t, { garden = "", move = false } = {}) {
  if (!APPLE_PRODUCTS[t.productId] || !t.originalTransactionId || t.isUpgraded) return [];
  const id = String(t.originalTransactionId);
  const old = await env.DB.prepare("SELECT garden FROM apple_purchases WHERE id = ?").bind(id).first();
  const owner = (old && !move ? old.garden : garden) || gardenOfToken(t.appAccountToken);
  if (!owner) return [];
  // An older signature never wins over a newer one: re-sending a purchase from before a refund does nothing. Nor does the refund of a past
  // period end the current one. After a refund the new purchase counts even if it ends sooner: Apple gives it the same id (a year returned,
  // then a month).
  await env.DB.prepare(`INSERT INTO apple_purchases (id, garden, product, bought, expires, revoked, sandbox, signed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET product = excluded.product, expires = excluded.expires, revoked = excluded.revoked, signed = excluded.signed
    WHERE excluded.signed >= apple_purchases.signed AND (excluded.expires >= apple_purchases.expires OR apple_purchases.revoked = 1)`)
    .bind(id, owner, t.productId, Number(t.originalPurchaseDate ?? t.purchaseDate) || Date.now(), Number(t.expiresDate) || 0, t.revocationDate ? 1 : 0, t.environment === "Sandbox" ? 1 : 0, Number(t.signedDate)).run();
  if (old && old.garden !== owner) await env.DB.prepare("UPDATE apple_purchases SET garden = ? WHERE id = ?").bind(owner, id).run();
  return [...new Set([owner, old?.garden].filter(Boolean))];
}
const saveRenewal = (env, r) => env.DB.prepare("UPDATE apple_purchases SET renews = ?, grace = ?, renew_signed = ? WHERE id = ? AND renew_signed <= ?")
  .bind(Number(r.autoRenewStatus) === 1 ? 1 : 0, Number(r.gracePeriodExpiresDate) || 0, Number(r.signedDate), String(r.originalTransactionId), Number(r.signedDate)).run();

// One purchase → { plan, until, kind, renews }, or null if it is no longer in force.
export function purchaseState(p, now = Date.now()) {
  const kind = APPLE_PRODUCTS[p.product];
  if (!kind || p.revoked) return null;
  if (kind === "lifetime") {
    if (!p.sandbox) return { plan: "lifetime", until: null, kind, renews: false };
    // Test purchases (TestFlight, Apple's reviewers) work, but as a week of Premium: they must not use up one of the 25 lifetime places.
    const until = p.bought + 7 * DAY;
    return until > now ? { plan: "premium", until, kind, renews: false } : null;
  }
  // One more day for the ones that renew, so a late notice doesn't cut anyone off (not in tests, where a month lasts minutes).
  const until = Math.max(p.expires, p.grace) + (p.renews && !p.sandbox ? DAY : 0);
  return until > now ? { plan: "premium", until, kind, renews: Boolean(p.renews) } : null;
}
// Garden's purchases → its plan. Never touches a plan paid with Polar that is still in force, except to raise it to lifetime.
async function applyGarden(env, garden) {
  const now = Date.now();
  const rows = (await env.DB.prepare("SELECT * FROM apple_purchases WHERE garden = ?").bind(garden).all()).results ?? [];
  const best = (s) => s.until ?? Number.MAX_SAFE_INTEGER;
  const s = rows.map((p) => purchaseState(p, now)).filter(Boolean).sort((a, b) => best(b) - best(a))[0];
  if (!s) {
    await env.DB.prepare("DELETE FROM entitlements WHERE garden = ? AND source = 'apple'").bind(garden).run();
    return false;
  }
  await env.DB.prepare(`INSERT INTO entitlements (garden, plan, source, since, until, note) VALUES (?, ?, 'apple', ?, ?, ?)
    ON CONFLICT (garden) DO UPDATE SET plan = excluded.plan, source = 'apple', until = excluded.until, note = excluded.note
    WHERE entitlements.source IN ('apple', 'invite') OR (entitlements.plan <> 'lifetime' AND (excluded.plan = 'lifetime' OR entitlements.until <= ?))`)
    .bind(garden, s.plan, now, s.until, `${s.kind}${s.renews ? " · renueva" : ""}`, now).run();
  return true;
}

// From the app: signed purchases of the phone and, for the subscriptions, whether they will renew (also signed by Apple; it only counts for
// the purchases sent with it). True = this garden has Premium from Apple. `onSale` gets each new purchase (purchase.js), here and in the notices.
export async function appleSync(env, garden, signed, move, renewals = [], onSale = () => {}) {
  await ensureTable(env);
  const gardens = new Set([garden]);
  const sent = new Set();
  for (const jws of signed.slice(0, 10)) {
    let t;
    try { t = await appleVerify(jws); } catch (err) { console.error("apple sync", err?.message); continue; }
    if (!ours(env, t)) continue;
    const touched = await savePurchase(env, t, { garden, move });
    for (const g of touched) gardens.add(g);
    if (touched.length) onSale(appleSale(t, APPLE_PRODUCTS[t.productId], touched[0]));
    sent.add(String(t.originalTransactionId));
  }
  for (const jws of renewals.slice(0, 10)) {
    try { const r = await appleVerify(jws); if (sent.has(String(r.originalTransactionId))) await saveRenewal(env, r); }
    catch (err) { console.error("apple renewal", err?.message); }
  }
  let active = false;
  for (const g of gardens) { const on = await applyGarden(env, g); if (g === garden) active = on; }
  return active;
}
// From Apple (App Store Server Notifications, version 2). Throws «jws: …» if the signature is not Apple's.
export async function appleNotice(env, signedPayload, onSale = () => {}) {
  const { data } = await appleVerify(signedPayload);
  if (!ours(env, data) || !data.signedTransactionInfo) return; // e.g. the test notice
  await ensureTable(env);
  const t = await appleVerify(data.signedTransactionInfo);
  if (!ours(env, t)) return;
  const gardens = await savePurchase(env, t);
  if (gardens.length) onSale(appleSale(t, APPLE_PRODUCTS[t.productId], gardens[0]));
  if (data.signedRenewalInfo) await saveRenewal(env, await appleVerify(data.signedRenewalInfo));
  for (const g of gardens) await applyGarden(env, g);
}
// Two gardens become one (email.js): the purchases of the first go to the second.
export async function appleMove(env, from, to) {
  await ensureTable(env);
  const moved = await env.DB.prepare("UPDATE apple_purchases SET garden = ? WHERE garden = ?").bind(to, from).run();
  if (moved.meta?.changes) for (const g of [from, to]) await applyGarden(env, g);
}
