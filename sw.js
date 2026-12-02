// Siyahamba service worker: lets the app open fast and show its screens with no signal.
// Files are always fetched fresh when online, so new versions arrive straight away.
const CACHE = "siyahamba-v35";
const SHELL = ["./", "index.html", "privacy.html", "config.js", "translations.js", "manifest.webmanifest",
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
