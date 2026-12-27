// «Cuentas» in the private panel: who is on the free plan, in the free month, paying or with a gifted plan, and what each one's plan costs.
// The price is the list price of the plan, not what was charged: taxes, commissions, discounts and refunds are in Polar and in App Store Connect.
export const PLAN_PRICES = { monthly: 1, yearly: 9.99, lifetime: 20 }; // euros, the same on the web and on the iPhone

// One row of `entitlements` still in force → what the panel shows of it. The note starts with the kind of plan («yearly · subscription.active»).
function describe(e, { sandboxApple, polarTest }) {
  const word = String(e.note ?? "").split(" · ")[0];
  const period = e.plan === "lifetime" ? "lifetime" : word in PLAN_PRICES ? word : "";
  if (!["polar", "apple"].includes(e.source)) return { plan: "gift", period, from: "", price: 0, until: e.until ?? null, renews: false };
  const test = e.source === "apple" ? sandboxApple.has(e.garden) : polarTest;
  // Apple keeps the end of the paid period even when it renews; Polar only has an end date once it is cancelled.
  const renews = period !== "lifetime" && (e.source === "apple" ? String(e.note ?? "").endsWith("· renueva") : e.until == null);
  return { plan: test ? "test" : "paid", period, from: e.source, price: PLAN_PRICES[period] ?? null, until: renews ? null : e.until ?? null, renews };
}

// `people`: ids of the real people of the report. `firstDay`: first day each one was ever seen. `isInternal(id)`: Noza's own devices and gardens.
// `trialEnd(day)`: last day of the free month of someone first seen that day.
export async function accountsReport(env, { people, firstDay, isInternal, trialEnd, today, now = Date.now() }) {
  const all = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
  const [rows, pairs, apple] = await Promise.all([
    all("SELECT garden, plan, source, until, note FROM entitlements WHERE until IS NULL OR until > ?", now),
    all("SELECT device, MAX(garden) AS garden FROM events WHERE garden <> '' AND device <> '' GROUP BY device"),
    all("SELECT garden, MIN(sandbox) AS sandbox FROM apple_purchases WHERE revoked = 0 GROUP BY garden").catch(() => []), // the table appears with the first purchase
  ]);
  const gardenOf = Object.fromEntries(pairs.map((p) => [p.device, p.garden]));
  const how = { sandboxApple: new Set(apple.filter((a) => a.sandbox).map((a) => a.garden)), polarTest: env.POLAR_ENV !== "production" };
  const plans = {};
  // An old gift is kept under the phone, not the garden. A bought plan goes before a gifted one, as in planOf.
  for (const e of rows) {
    const id = gardenOf[e.garden] ?? e.garden;
    if (isInternal(id) || isInternal(e.garden)) continue;
    const a = describe(e, how);
    if (!plans[id] || plans[id].plan === "gift") plans[id] = a;
  }
  const counts = { free: 0, trial: 0, paid: 0, gift: 0, test: 0 };
  // Someone with a plan counts even if there is no recent use of theirs.
  for (const id of new Set([...people.filter((p) => p !== "anon"), ...Object.keys(plans)])) {
    if (!plans[id]) {
      const ends = trialEnd(firstDay[id] ?? today);
      plans[id] = today <= ends ? { plan: "trial", ends } : { plan: "free" };
    }
    counts[plans[id].plan] += 1;
  }
  const paid = Object.values(plans).filter((a) => a.plan === "paid");
  const kinds = { monthly: 0, yearly: 0, lifetime: 0 };
  for (const a of paid) if (a.period) kinds[a.period] += 1;
  // What the subscriptions that will renew bring in per month (a yearly one, a twelfth). Lifetime plans were paid once.
  const perMonth = paid.filter((a) => a.renews).reduce((sum, a) => sum + (a.period === "yearly" ? a.price / 12 : a.price ?? 0), 0);
  return { counts, kinds, perMonth: Math.round(perMonth * 100) / 100, plans };
}
