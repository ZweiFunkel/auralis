// After a deploy every open page (browser, installed app, desktop app) reloads itself: it asks the server for the build id and compares.
let known = null;
let busy = false;

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    for (const r of regs) await r.unregister();
    for (const k of await caches.keys()) if (/workbox|precache/i.test(k)) await caches.delete(k);
  } catch { /* no service worker: plain reload */ }
  try { window.dispatchEvent(new Event('pagehide')); } catch { /* ignore */ } // saves queue and position, the page picks them up again
  location.reload();
}

async function check() {
  if (busy) return;
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    if (!r.ok) return;
    const { build } = await r.json();
    if (known === null) known = build;
    else if (build !== known) refresh();
  } catch { /* offline or server restarting: next try */ }
}

// a new service worker taking over an already controlled page means this page runs the old bundle: reload (not on the very first install)
try {
  let had = !!navigator.serviceWorker?.controller;
  navigator.serviceWorker?.addEventListener('controllerchange', () => { if (had && !busy) { busy = true; try { window.dispatchEvent(new Event('pagehide')); } catch { /* ignore */ } location.reload(); } had = true; });
} catch { /* no service worker */ }

check();
setInterval(check, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
window.addEventListener('online', check);
