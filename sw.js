// Service worker mínimo: deixa o painel instalável e abre a tela sem internet.
// NUNCA guarda respostas do GitHub (dados e token): só os arquivos da própria tela, sempre buscando a versão nova primeiro.
const CACHE = 'tempus-painel-v3'
const ARQUIVOS = ['./', 'index.html', 'icone.svg', 'manifest.webmanifest']

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()))
})

// Rede primeiro; sem internet, usa a cópia guardada (os arquivos da tela têm nome com hash, então nunca misturam versões).
self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url)
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin) return
  ev.respondWith(
    fetch(ev.request)
      .then((r) => {
        if (r.ok) {
          const copia = r.clone()
          caches.open(CACHE).then((c) => c.put(ev.request, copia))
        }
        return r
      })
      .catch(() => caches.match(ev.request)),
  )
})
