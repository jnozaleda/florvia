// «Alguien ha comprado Premium»: tells Noza once per new purchase, from the iPhone (Apple) or the web (Polar). Renewals don't count.
// The same purchase is announced more than once (the app and Apple's notice; Polar's order and its subscription), so each one is written down
// in `purchase_alerts` before telling: whoever writes it first is the one that tells.
const RECENT = 3 * 86400000; // an older purchase that shows up now (restored, or from before these alerts) is not news
const PLAN_ES = { monthly: "mensual", yearly: "anual", lifetime: "de por vida" };

const ready = new WeakSet();
async function ensureTable(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS purchase_alerts (id TEXT PRIMARY KEY, ts INTEGER NOT NULL)").run();
  ready.add(env.DB);
}
function money(amount, currency) {
  if (!Number.isFinite(amount) || !/^[a-z]{3}$/i.test(currency ?? "")) return "";
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: currency.toUpperCase() }).format(amount);
}

// Apple: a signed purchase → the sale, or null if it is a renewal or was returned. Without a reason, a renewal is known by its own number.
export function appleSale(t, kind, garden) {
  const isNew = t.transactionReason ? t.transactionReason === "PURCHASE" : t.transactionId === t.originalTransactionId;
  if (!isNew || t.revocationDate || !t.transactionId) return null;
  return { id: `apple:${t.transactionId}`, from: "iPhone (Apple)", kind, garden, at: Number(t.purchaseDate), price: money(t.price / 1000, t.currency), test: t.environment === "Sandbox" };
}
// Polar: a webhook → the sale, or null. A subscription is announced by its first paid order or by becoming active, whichever comes first.
export function polarSale(type, d, kind, garden, test) {
  const base = { from: "web (Polar)", kind, garden, test };
  if (type === "order.paid" && ["purchase", "subscription_create"].includes(d.billing_reason)) {
    return { ...base, id: `polar:${d.subscription_id ?? d.id}`, at: Date.parse(d.created_at), price: money(d.total_amount / 100, d.currency) };
  }
  if (type === "subscription.active" && d.status === "active") {
    return { ...base, id: `polar:${d.id}`, at: Date.parse(d.started_at ?? d.created_at), price: money(d.amount / 100, d.currency) };
  }
  return null;
}

// `who(garden)` = how to name that person; `email(subject, text)` and `push(title, text)` reach Noza.
export async function tellSale(env, sale, { who, email, push }) {
  if (!sale || !(Date.now() - sale.at < RECENT)) return;
  await ensureTable(env);
  const first = await env.DB.prepare("INSERT OR IGNORE INTO purchase_alerts (id, ts) VALUES (?, ?)").bind(sale.id, Date.now()).run();
  if (!first.meta?.changes) return;
  const title = `${sale.test ? "Compra de prueba" : "¡Nueva compra!"} Premium ${PLAN_ES[sale.kind]}`;
  const when = new Date(sale.at).toLocaleString("es-ES", { timeZone: "Europe/Madrid", dateStyle: "medium", timeStyle: "short" });
  const text = [
    sale.test ? "Es una compra de prueba: nadie ha pagado." : "Alguien ha comprado Florvia Premium.", "",
    `Plan: ${PLAN_ES[sale.kind]}`, ...(sale.price ? [`Precio: ${sale.price} (antes de la comisión)`] : []), `Dónde: ${sale.from}`, `Quién: ${await who(sale.garden)}`, `Cuándo: ${when} (Madrid)`, "",
    "Las renovaciones no avisan.",
  ].join("\n");
  const [mail, pushed] = await Promise.allSettled([email(`Florvia · ${title}`, text), push(title, `${sale.price ? `${sale.price} · ` : ""}${sale.from}`)]);
  if (pushed.status === "rejected") console.error("sale push", pushed.reason?.message);
  if (mail.status === "rejected") {
    // Not told: the next notice of the same purchase, if there is one, tries again.
    await env.DB.prepare("DELETE FROM purchase_alerts WHERE id = ?").bind(sale.id).run();
    throw mail.reason;
  }
}
