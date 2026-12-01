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
        resultType: "dataurl",
        source: "PROMPT",
        promptLabelHeader: "Añadir una foto",
        promptLabelPhoto: "Elegir de la fototeca",
        promptLabelPicture: "Hacer una foto",
        promptLabelCancel: "Cancelar",
      });
      if (!photo?.dataUrl) return;
      const blob = await (await fetch(photo.dataUrl)).blob();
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

// ---------- Aviso diario en iOS (APNs) ----------
// En la web se usa Web Push y el service worker; aquí no hay service worker, así que el token del
// dispositivo se guarda en el servidor y el Worker envía el mismo mensaje de las 08:00 por APNs.
let pushListener = null;
let pushError = "";

export const nativeToken = () => localStorage.getItem("mj_apns_token") || "";
export const nativePushError = () => pushError;

async function listenToken() {
  const P = plugin("PushNotifications");
  if (!P || pushListener) return;
  pushListener = true;
  await P.addListener("registration", ({ value }) => {
    if (!value) return;
    localStorage.setItem("mj_apns_token", value);
    pushError = "";
  });
  await P.addListener("registrationError", (err) => { pushError = err?.message ?? "registro"; });
  await P.addListener("notificationActionPerformed", ({ notification }) => {
    if (notification?.data?.url) location.hash = String(notification.data.url).replace(/^\.\//, "");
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
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (nativeToken()) return null;
    return pushError ? `No se ha podido activar (${pushError}).` : "El iPhone aún no ha devuelto el permiso. Vuelve a pulsar en un momento.";
  } catch (err) { return `No se ha podido activar (${err.message}).`; }
}

export async function nativePushOff() {
  const P = plugin("PushNotifications");
  const token = nativeToken();
  localStorage.removeItem("mj_apns_token");
  return token;
}
