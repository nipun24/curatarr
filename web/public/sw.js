/*
 * Keeps a copy of the app's own files, so that it opens at once on a slow connection. Everything under /api is left alone:
 * no list, viewing or poster is ever stored here.
 */
const CACHE = 'curatarr-shell', PAGE = '/', EXTRA = ['/theme.js', '/icon.svg'];
const tell = async (message) => { for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(message); };

/** Fetches the page again. A new one only takes over once the files it needs are here too, so the two always belong together. */
async function refresh() {
  const cache = await caches.open(CACHE), old = await cache.match(PAGE);
  let res;
  try { res = await fetch(PAGE, { redirect: 'manual', cache: 'no-cache', credentials: 'same-origin' }); } catch { return; } // offline: keep what there is
  if (res.status >= 500) return; // the server is restarting
  const html = res.ok ? await res.clone().text() : '';
  if (!html.includes('id="root"')) {
    // A sign-in page in front of the server has to be seen, so the copy must not hide it.
    if (old) { await cache.delete(PAGE); await tell('blocked'); }
    return;
  }
  if (old && html === (await old.text())) return;
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  try { await cache.addAll([...files, ...EXTRA]); } catch { return; } // half an update is worse than none
  await cache.put(PAGE, res);
  for (const r of await cache.keys()) { const p = new URL(r.url).pathname; if (/\.(js|css)$/.test(p) && p.startsWith('/assets/') && !files.includes(p)) await cache.delete(r); }
  if (old) await tell('updated');
}

self.addEventListener('install', (e) => { e.waitUntil(refresh().then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('message', (e) => { if (e.data === 'check') e.waitUntil(refresh()); });
self.addEventListener('fetch', (e) => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || /^\/(api|feeds|healthz)(\/|$)/.test(url.pathname)) return;
  if (request.mode === 'navigate') {
    if (/\.\w+$/.test(url.pathname)) return; // a file opened by itself
    const kept = caches.open(CACHE).then((c) => c.match(PAGE));
    e.respondWith(kept.then((r) => r ?? fetch(request)));
    e.waitUntil(kept.then(refresh));
  } else if (url.pathname.startsWith('/assets/')) {
    // The name of these files changes with their contents.
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      if (res.ok) await c.put(request, res.clone());
      return res;
    }));
  } else if (EXTRA.includes(url.pathname)) e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(request)) ?? fetch(request)));
});
