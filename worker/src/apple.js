// Premium bought in the iPhone app. Apple charges, RevenueCat checks the receipt and keeps the state, and this file turns that state into a
// row of `entitlements` (source = 'apple'), the same table Polar uses: so a plan bought on the iPhone also works on the web and the other way round.
// The customer id in RevenueCat is the garden hash (16 hex, the same one Polar gets), sent by the app when it buys.
// Secrets: REVENUECAT_SECRET_KEY (sk_…, reads the customers) and REVENUECAT_WEBHOOK_AUTH (the Authorization value typed in RevenueCat's webhook).
const DAY = 86400000;
export const APPLE_PRODUCTS = { florvia_premium_monthly: "monthly", florvia_premium_yearly: "yearly", florvia_premium_lifetime: "lifetime" };
export const APPLE_ENTITLEMENT = "premium";

export const appleOpen = (env) => Boolean(env.REVENUECAT_SECRET_KEY && env.REVENUECAT_WEBHOOK_AUTH);
// A subscription that renews has an end date in the table (the end of the paid period), but the person must not see it as «ends on».
export const appleRenews = (row) => row?.source === "apple" && String(row.note ?? "").endsWith("· renueva");

// RevenueCat's customer → { plan, until, kind, renews }, or null when there is nothing in force.
export function appleState(subscriber, now = Date.now()) {
  const e = subscriber?.entitlements?.[APPLE_ENTITLEMENT];
  const kind = APPLE_PRODUCTS[e?.product_identifier];
  if (!kind) return null;
  if (kind === "lifetime") {
    // Test purchases (TestFlight, Apple's reviewers) work, but as a week of Premium: they must not use up one of the 25 lifetime places.
    const buys = subscriber.non_subscriptions?.[e.product_identifier] ?? [];
    if (buys.length && buys.every((b) => b.is_sandbox)) return { plan: "premium", until: now + 7 * DAY, kind, renews: false };
    return { plan: "lifetime", until: null, kind, renews: false };
  }
  const sub = subscriber.subscriptions?.[e.product_identifier] ?? {};
  if (sub.refunded_at) return null;
  const end = Math.max(Date.parse(e.expires_date ?? "") || 0, Date.parse(e.grace_period_expires_date ?? "") || 0);
  if (end <= now) return null;
  const renews = !sub.unsubscribe_detected_at;
  return { plan: "premium", until: end + (renews ? DAY : 0), kind, renews }; // one more day so a late renewal notice doesn't cut anyone off
}

// Asks RevenueCat for the garden's state and saves it. Never touches a plan paid with Polar that is still in force, except to raise it to lifetime.
export async function appleRefresh(env, garden) {
  const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${garden}`, { headers: { Authorization: `Bearer ${env.REVENUECAT_SECRET_KEY.trim()}` }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`revenuecat ${res.status}`);
  const { subscriber } = await res.json();
  if (!subscriber) throw new Error("revenuecat: empty answer");
  const now = Date.now();
  const s = appleState(subscriber, now);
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

// Gardens named in an event. In a TRANSFER (purchases restored on another garden) both sides change.
export function appleGardens(event) {
  const ids = [event?.app_user_id, event?.original_app_user_id, ...(event?.aliases ?? []), ...(event?.transferred_from ?? []), ...(event?.transferred_to ?? [])];
  return [...new Set(ids.filter((x) => /^[a-f0-9]{16}$/.test(String(x ?? ""))))].slice(0, 10);
}

// Compares hashes, so the time it takes says nothing about the secret.
export async function appleWebhookOk(request, env) {
  if (!env.REVENUECAT_WEBHOOK_AUTH) return false;
  const h = async (t) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
  const [a, b] = await Promise.all([h(request.headers.get("Authorization") ?? ""), h(env.REVENUECAT_WEBHOOK_AUTH.trim())]);
  return a.reduce((acc, x, i) => acc | (x ^ b[i]), 0) === 0;
}
