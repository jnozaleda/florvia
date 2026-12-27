// Avisos de comentarios nuevos en el panel privado. Sin caché: los datos se piden siempre al Worker.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { data = { body: event.data?.text() }; }
  // Only the #caso=… part of the address matters here: the rest may point to the app.
  const hash = new URL(data.url || "./", self.registration.scope).hash;
  event.waitUntil(self.registration.showNotification(data.title || "Florvia", {
    body: data.body || "", icon: "/app/icon-192.png", badge: "/app/icon-192.png", tag: "florvia-panel", renotify: true, data: { hash },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = self.registration.scope + (event.notification.data?.hash || "");
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((w) => w.url.startsWith(self.registration.scope));
    if (open) { await open.navigate(url); return open.focus(); }
    return self.clients.openWindow(url);
  })());
});
