// Service worker: pozwala zainstalować stronę jak aplikację i otworzyć ją bez sieci (ostatnia zapisana wersja).
// Zawsze najpierw sieć, więc zmiany na GitHub Pages widać od razu; kopia tylko na wypadek braku internetu.
// Dane z Firebase i czcionki (inne domeny) idą zawsze prosto do sieci.
const CACHE = "mieszkania-v1";
const SHELL = ["./", "index.html", "styles.css", "app.js", "logic.js", "store.js", "settings.js", "firebase-config.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))));
});
