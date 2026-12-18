const CACHE_NAME = "prachat-prompt-v7-onboarding";
const CORE_ASSETS = ["/", "/index.html", "/manifest.json", "/icon.svg", "/vendor/marked.umd.js", "/vendor/purify.min.js", "/conversation.js", "/conversation.css", "/plans.js", "/onboarding.js", "/theme.js", "/xr.js", "/xr-webxr.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/index.html")));
    return;
  }

  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).catch(() => cached)));
});
