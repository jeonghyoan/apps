const CACHE = 'audio-note-v19';
// ffmpeg (~32 MB) lives in its own cache that is NOT tied to the app version, so an app
// update no longer throws it away. Bump this only when the files in ./ffmpeg/ change.
const FF_CACHE = 'audio-note-ffmpeg-v1';
const isFF = (url) => url.pathname.indexOf('/ffmpeg/') !== -1;
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.all(ASSETS.map((u) => c.add(new Request(u, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE && k !== FF_CACHE)
            .map((k) => moveFFmpeg(k).then(() => caches.delete(k)))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Old app-version caches may still hold ffmpeg: move it over before deleting them,
// so this update does not trigger one more 32 MB download.
function moveFFmpeg(name) {
  if (name.indexOf('audio-note-') !== 0 || name.indexOf('audio-note-ffmpeg-') === 0) return Promise.resolve();
  return Promise.all([caches.open(name), caches.open(FF_CACHE)])
    .then(([from, to]) =>
      from.keys().then((reqs) =>
        Promise.all(
          reqs
            .filter((r) => isFF(new URL(r.url)))
            .map((r) =>
              to.match(r).then((have) => (have ? null : from.match(r).then((res) => res && to.put(r, res))))
            )
        )
      )
    )
    .catch(() => {});
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);

  // Groq API (transcription / chat) must always hit the network: never cache it.
  if (url.hostname === 'api.groq.com' || url.hostname.endsWith('.groq.com')) return;

  // Anything else off-origin (audio blobs, downloads) passes straight through.
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // ffmpeg (./ffmpeg/, ~32 MB wasm) is deliberately NOT precached on install: it is
  // fetched on first use and then kept in FF_CACHE (cache-first).
  if (isFF(url)) {
    e.respondWith(
      caches.open(FF_CACHE).then((c) =>
        c.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (res && res.ok && res.type === 'basic') c.put(req, res.clone()).catch(() => {});
              return res;
            })
        )
      )
    );
    return;
  }

  // The app shell is network-first, so a new deploy shows up on the next open while
  // an offline copy stays available.
  const isShell =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/audio-note/');

  if (isShell) {
    e.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => {
          if (req.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        });
    })
  );
});
