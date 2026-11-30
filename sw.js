// แคชเปลือกแอป + ไลบรารี + โมเดล ให้เปิดเร็วและใช้ออฟไลน์ได้ (ยกเว้นแผนที่ย่อย OSM)
const CACHE = 'potholescan-v1';
const SHELL = ['./', 'index.html', 'style.css', 'lib.js', 'app.js', 'manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('tile.openstreetmap.org')) return;       // ไม่แคชแผนที่ย่อย
  const cacheable = url.origin === location.origin ||
    url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'unpkg.com';
  if (!cacheable) return;
  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;                                              // cache-first, อัปเดตเงียบๆ
    })
  );
});
