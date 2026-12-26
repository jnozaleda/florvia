// Capa nativa (iOS con Capacitor). En la web este archivo no hace nada.
//
// app.js lo importa y llama a bootNative() antes de leer el jardín:
// - si WKWebView ha vaciado localStorage (el sistema puede hacerlo), recupera la copia guardada
//   en el almacén propio de la app (Preferences) y, a partir de ahí, replica cada escritura allí.
// - las fotos se hacen con la cámara del sistema, los enlaces externos se abren en el navegador
//   integrado y compartir usa la hoja de iOS.

const cap = () => (window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" ? window.Capacitor : null);
export const isNative = Boolean(cap()?.isNativePlatform());
const plugin = (name) => cap()?.Plugins?.[name];
// tools/build-ios.mjs lo sustituye por "sandbox" con --sandbox (builds de desarrollo).
export const apnsEnv = "__APNS_ENV__";

const MIRROR_DELAY = 1200;
const pending = new Map(); // clave -> valor (null = borrar)
let timer = null;
let flushing = false;

function queue(key, value) {
  pending.set(key, value);
  clearTimeout(timer);
  timer = setTimeout(flush, MIRROR_DELAY);
}

async function flush() {
  if (flushing) return;
  const P = plugin("Preferences");
  if (!P || !pending.size) return;
  flushing = true;
  const batch = [...pending];
  pending.clear();
  for (const [key, value] of batch) {
    try {
      if (value === null) await P.remove({ key });
      else await P.set({ key, value });
    } catch {}
  }
  flushing = false;
  if (pending.size) queue(...[...pending].pop());
}

// La web sigue siendo la fuente de verdad síncrona; Preferences es la copia que sobrevive.
export async function bootNative() {
  if (!isNative) return;
  const P = plugin("Preferences");
  if (P) {
    try {
      const { keys = [] } = await P.keys();
      for (const key of keys) {
        if (localStorage.getItem(key) !== null) continue;
        const { value } = await P.get({ key });
        if (typeof value === "string") localStorage.setItem(key, value);
      }
    } catch {}
  }
  const proto = Object.getPrototypeOf(localStorage);
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  proto.setItem = function (key, value) {
    setItem.call(this, key, value);
    if (this === localStorage && P) queue(String(key), String(value));
  };
  proto.removeItem = function (key) {
    removeItem.call(this, key);
    if (this === localStorage && P) queue(String(key), null);
  };
  addEventListener("pagehide", () => flush());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  patchLinks();
  patchCamera();
}

// Los enlaces a florvia.app, al blog o a la privacidad se abren dentro de la app (SFSafariViewController),
// no saltan a Safari: desde Safari no se puede volver a la app con un toque.
function patchLinks() {
  document.addEventListener("click", (e) => {
    const a = e.target?.closest?.("a[href]");
    if (!a) return;
    const href = a.getAttribute("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    const url = new URL(href, location.href);
    if (url.origin === location.origin) return;
    e.preventDefault();
    const B = plugin("Browser");
    if (B) B.open({ url: url.href }).catch(() => {});
    else location.href = url.href;
  }, true);
}

// Cámara del sistema en lugar del selector de archivos del navegador. Se hace aquí para no tocar
// los seis sitios de app.js que piden una foto: se rellena el mismo <input type="file"> y se avisa.
function patchCamera() {
  const C = plugin("Camera");
  if (!C) return;
  document.addEventListener("click", async (e) => {
    const direct = e.target?.closest?.("input[type=file]");
    const label = direct ? null : e.target?.closest?.("label");
    const input = direct ?? label?.querySelector?.("input[type=file]");
    if (!input || !(input.accept || "").includes("image")) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      const photo = await C.getPhoto({
        quality: 82,
        width: 1600,
        correctOrientation: true,
        resultType: "base64",
        source: "PROMPT",
        promptLabelHeader: "Añadir una foto",
        promptLabelPhoto: "Elegir de la fototeca",
        promptLabelPicture: "Hacer una foto",
        promptLabelCancel: "Cancelar",
      });
      if (!photo?.base64String) return;
      // Sin fetch("data:…"): la CSP de index.html (connect-src) lo bloquea.
      const bytes = Uint8Array.from(atob(photo.base64String), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "image/jpeg" });
      const ext = (photo.format || "jpeg").replace("jpg", "jpeg");
      const dt = new DataTransfer();
      dt.items.add(new File([blob], `foto.${ext === "jpeg" ? "jpg" : ext}`, { type: blob.type || "image/jpeg" }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {}
  }, true);
}

// Hoja de compartir del sistema (navigator.share no existe en WKWebView).
export async function shareAny({ title = "Florvia", text = "", url = "" } = {}) {
  if (isNative) {
    const S = plugin("Share");
    if (S) {
      try { await S.share({ title, text, url, dialogTitle: "Compartir" }); } catch {}
      return;
    }
  }
  if (navigator.share) { await navigator.share({ title, text, url }).catch(() => {}); return; }
  await navigator.clipboard?.writeText(url || text).catch(() => {});
}

// Dirección pública de la app: dentro de iOS la página vive en capacitor://localhost, que no sirve para compartir.
export const appUrl = () => (isNative ? "https://florvia.app/app/" : `${location.origin}${location.pathname}`);

// Guardar un archivo: WKWebView ignora <a download>, así que se escribe en la caché y se abre la hoja de
// iOS (Guardar en Archivos, Calendario, enviar…). Devuelve false si no es la app nativa.
export async function saveFileNative(name, text) {
  if (!isNative) return false;
  const F = plugin("Filesystem");
  const S = plugin("Share");
  if (!F || !S) throw new Error("plugin");
  const { uri } = await F.writeFile({ path: name, data: text, directory: "CACHE", encoding: "utf8" });
  try { await S.share({ title: name, files: [uri] }); }
  catch (err) { if (!/cancel/i.test(err?.message ?? "")) throw err; }
  return true;
}

// ---------- Compras de la App Store (RevenueCat) ----------
// Clave pública de RevenueCat para iOS (empieza por «appl_»). No es un secreto. Sin ella no se puede comprar (docs/APPSTORE-PAGOS.md).
const STORE_KEY = "";
// Los mismos identificadores que en App Store Connect, RevenueCat y worker/src/apple.js.
const PRODUCTS = { monthly: "florvia_premium_monthly", yearly: "florvia_premium_yearly", lifetime: "florvia_premium_lifetime" };
let storeUser = null; // null = sin configurar · "" = sin jardín todavía · hash del jardín
async function storeReady(garden = "") {
  const P = plugin("Purchases");
  if (!isNative || !P || !STORE_KEY) throw new Error("store");
  if (storeUser === null) {
    await P.configure({ apiKey: STORE_KEY, ...(garden ? { appUserID: garden } : {}) });
    storeUser = garden;
  } else if (garden && garden !== storeUser) {
    await P.logIn({ appUserID: garden });
    storeUser = garden;
  }
  return P;
}
const hasPremium = (info) => Boolean(info?.entitlements?.active?.premium);
export async function storePrices() {
  const P = await storeReady();
  const { products = [] } = await P.getProducts({ productIdentifiers: Object.values(PRODUCTS) });
  const out = {};
  for (const [key, id] of Object.entries(PRODUCTS)) { const p = products.find((x) => x.identifier === id); if (p) out[key] = p.priceString; }
  if (!Object.keys(out).length) throw new Error("products");
  return out;
}
// «ok», «cancelled» (la persona ha cerrado la hoja de Apple) o «pending» (falta que la apruebe la familia o el banco).
export async function storeBuy(key, garden) {
  const P = await storeReady(garden);
  try { await P.purchaseStoreProduct({ product: { identifier: PRODUCTS[key] } }); return "ok"; }
  catch (err) {
    if (String(err?.code) === "1" || err?.data?.userCancelled) return "cancelled";
    if (String(err?.code) === "20") return "pending";
    throw err;
  }
}
export async function storeRestore(garden) { return hasPremium((await (await storeReady(garden)).restorePurchases()).customerInfo); }
export async function storeActive(garden) { return hasPremium((await (await storeReady(garden)).getCustomerInfo()).customerInfo); }

// ---------- Aviso diario en iOS (APNs) ----------
// En la web se usa Web Push y el service worker; aquí no hay service worker, así que el token del
// dispositivo se guarda en el servidor y el Worker envía el mismo mensaje de las 08:00 por APNs.
let pushListener = null;
let onNewToken = null;
let pushError = "";

export const nativeToken = () => localStorage.getItem("mj_apns_token") || "";
export const nativePushError = () => pushError;

async function listenToken() {
  const P = plugin("PushNotifications");
  if (!P || pushListener) return;
  pushListener = true;
  await P.addListener("registration", ({ value }) => {
    if (!value) return;
    const changed = value !== nativeToken();
    localStorage.setItem("mj_apns_token", value);
    pushError = "";
    if (changed) onNewToken?.();
    P.removeAllDeliveredNotifications().catch(() => {}); // también pone a cero el número del icono
  });
  await P.addListener("registrationError", (err) => { pushError = err?.message ?? "registro"; });
  await P.addListener("notificationActionPerformed", ({ notification }) => {
    if (notification?.data?.url) location.hash = String(notification.data.url).replace(/^\.\//, "");
  });
}

// Al abrir la app con el aviso ya activado: Apple puede cambiar el token, así que se vuelve a pedir y, si es
// otro, se avisa al servidor (onChange). También quita el número del icono al volver a la app.
export async function nativePushResume(onChange) {
  const P = plugin("PushNotifications");
  if (!isNative || !P || !nativeToken()) return;
  onNewToken = onChange;
  try {
    await listenToken();
    if ((await P.checkPermissions()).receive === "granted") await P.register();
  } catch {}
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") P.removeAllDeliveredNotifications().catch(() => {});
  });
}

// Devuelve null si se ha pedido el permiso y el token, o un mensaje de error para mostrar.
export async function nativePushOn() {
  const P = plugin("PushNotifications");
  if (!P) return "Esta versión no puede recibir avisos.";
  pushError = "";
  await listenToken();
  try {
    const perm = await P.checkPermissions();
    if (perm.receive !== "granted" && (await P.requestPermissions()).receive !== "granted") return "Sin permiso no se pueden enviar avisos. Puedes darlo en los ajustes del iPhone, en Notificaciones.";
    await P.register();
    for (let i = 0; i < 32 && !nativeToken() && !pushError; i++) await new Promise((resolve) => setTimeout(resolve, 250));
    if (nativeToken()) return null;
    return pushError ? `No se ha podido activar (${pushError}).` : "El iPhone aún no ha devuelto el permiso. Vuelve a pulsar en un momento.";
  } catch (err) { return `No se ha podido activar (${err.message}).`; }
}

export async function nativePushOff() {
  const token = nativeToken();
  localStorage.removeItem("mj_apns_token");
  return token;
}
