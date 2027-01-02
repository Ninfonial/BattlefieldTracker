// Keeps the app itself available offline. Newest version is used whenever online.
const CACHE = 'battlefield-v1';
const FILES = ['./', 'index.html', 'style.css', 'cards.js', 'extras.js', 'strip.js', 'preview.js', 'keywords.js', 'combat.js', 'motion.js', 'aura.js', 'app.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'aura-veil1.webp', 'aura-veil2.webp', 'aura-dust1.webp', 'aura-dust2.webp'];
// Card images that were shown once stay here, so they also show offline. Its own cache: an app update does not touch it.
const IMAGES = 'battlefield-images-v1', MAX_IMAGES = 800;
let added = 0;
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
async function cardImage(request) {
  const cache = await caches.open(IMAGES).catch(() => null);
  const saved = await cache?.match(request.url);
  if (saved) return saved;
  let answer;
  // Asked for openly (cors): a closed answer would count as several megabytes of storage for each image.
  try { answer = await fetch(request.url, { mode: 'cors', credentials: 'omit' }); } catch {}
  if (answer?.ok) {
    const copy = answer.clone();
    cache?.put(request.url, copy).then(() => { if (++added % 25 === 1) return trim(cache); }).catch(() => {});
    return answer;
  }
  try { return await fetch(request); }
  // Offline: an older picture of the same card will do. Otherwise the app shows the card's name.
  catch { return await cache?.match(request.url, { ignoreSearch: true }) || Response.error(); }
}
async function trim(cache) {
  const keys = await cache.keys();   // oldest first
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_IMAGES)).map(k => cache.delete(k)));
}
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (e.request.destination === 'image' && url.hostname.endsWith('.scryfall.io')) return e.respondWith(cardImage(e.request));
  if (url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
