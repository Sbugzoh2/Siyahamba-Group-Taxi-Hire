// Siyahamba service worker: lets the app open fast and show its screens with no signal.
// Files are always fetched fresh when online, so new versions arrive straight away.
const CACHE = "siyahamba-v37";
const SHELL = ["./", "index.html", "privacy.html", "terms.html", "driver-agreement.html", "config.js", "translations.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Only handle this site's own files. Firebase, Google Maps and fonts go straight to the network.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    // Always check for a newer copy (so changes to config.js reach phones straight away).
    (req.mode === "navigate" ? fetch(req) : fetch(req, { cache: "no-cache" })).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match("index.html") : undefined)))
  );
});

// ---------- New trip alerts for drivers (push notifications sent by the server) ----------
// If the driver has Siyahamba open, the app itself rings full screen. Otherwise the phone shows an
// alert that vibrates and stays until the driver taps "View & accept" or "Ignore".
self.addEventListener("push", (e) => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch (err) { return; }
  const d = msg.data || msg;
  if (!d || d.kind !== "trip" || !d.tripId) return;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.visibilityState === "visible");
    if (open) { open.postMessage({ type: "ring", tripId: d.tripId }); return; }
    const scheduled = d.when && d.when !== "Now";
    const title = (scheduled ? "New scheduled trip · " : "New trip · ") + (d.fare || "");
    const body = [d.km ? "Pick-up " + d.km + " km away" : "", (d.pickup || "") + " → " + (d.dropoff || ""),
      scheduled ? d.when.replace(/^Scheduled /, "") : "Pick up now", d.pax ? d.pax + " people" : "", d.tripKm ? d.tripKm + " km trip" : ""].filter(Boolean).join(" · ");
    return self.registration.showNotification(title, {
      body, tag: "trip-" + d.tripId, renotify: true, requireInteraction: true,
      vibrate: [800, 300, 800, 300, 800, 300, 1200],
      icon: "icons/icon-192.png", badge: "icons/favicon-32.png",
      timestamp: Number(d.sentAt) || Date.now(),
      data: { tripId: d.tripId },
      actions: [{ action: "view", title: "View & accept" }, { action: "ignore", title: "Ignore" }]
    });
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  if (e.action === "ignore") return;
  const id = e.notification.data && e.notification.data.tripId;
  if (!id) return;
  const url = new URL("./?app=driver&ring=" + encodeURIComponent(id) + "#driver", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const c = list[0];
    if (c) { c.postMessage({ type: "ring", tripId: id }); return c.focus().catch(() => self.clients.openWindow(url)); }
    return self.clients.openWindow(url);
  }));
});
