// Service worker mínimo: permite instalar la app en el celular.
// No guarda datos en caché: los saldos siempre vienen del servidor.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // API y archivos: directo a la red
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin conexión</title>' +
    '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111827;color:#e6ebf5;font-family:system-ui;text-align:center;padding:24px">' +
    '<div><h1 style="font-size:1.3rem">Sin conexión</h1><p>No hay internet. Los cobros necesitan conexión con el servidor.</p>' +
    '<button onclick="location.reload()" style="font:inherit;padding:10px 18px;border:0;border-radius:8px;background:#2457d6;color:#fff">Reintentar</button></div></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
