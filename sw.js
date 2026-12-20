// App-shell cache only. Audio streams and any cross-origin or Range request
// must go straight to the network - intercepting a live stream (and trying
// to cache it) breaks radio playback.
const CACHE = "obd-smart-v12";
const FILES = [
  "./", "./index.html", "./manifest.json", "./css/app.css",
  "./js/app.js", "./js/bluetooth.js", "./js/elm327.js", "./js/obd-parser.js", "./js/voice-commands.js", "./js/trip-recorder.js", "./js/radio-stations.js",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png", "./icons/favicon-32.png"
];
const SHELL = new Set(FILES.map(file => new URL(file, self.registration.scope).pathname));

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  // Never touch radio streams, cross-origin requests or Range requests.
  if (!sameOrigin || request.headers.has("range") || request.destination === "audio") return;

  const isNavigation = request.mode === "navigate";
  if (!isNavigation && !SHELL.has(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Network first so a new deploy is picked up immediately;
      // fall back to the cached shell when offline.
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    } catch {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (isNavigation) return cache.match("./index.html");
      throw new Error("Offline and not cached: " + url.pathname);
    }
  })());
});
