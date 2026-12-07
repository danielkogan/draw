// Caches the app so it works offline once installed to the home screen.
const CACHE = 'dino-v3';
const DINOS = ['trex', 'brachio', 'trike', 'stego', 'ankylo', 'parasaur', 'spino', 'raptor'];
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'dinos.js', 'grid.js', 'meshfile.js', 'paint.js', 'skin.js', 'worker.js', 'icon.png',
  'manifest.json', 'vendor/three.module.js', 'vendor/controls/OrbitControls.js',
  ...DINOS.map((id) => `meshes/${id}.bin`),
  // old meshes, for carrying paintings made on them over (see tools/bake.mjs)
  'meshes/old/trex-24231.bin',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())
));

// Network first so updates show up when online; cache as fallback offline.
self.addEventListener('fetch', (e) => {
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
