// Discord status straight from the desktop app (no separate helper): talks to the Discord client on this PC over its local IPC.
const { Client } = require('@xhayper/discord-rpc');

let client = null, clientId = '', connecting = false, status = 'Discord nicht geöffnet', pending = null, retry = null;

async function connect(id) {
  if (connecting) return;
  connecting = true;
  try {
    const c = new Client({ clientId: id });
    c.on('disconnected', () => { if (client === c) { client = null; status = 'Discord nicht geöffnet'; schedule(); } });
    await c.login();
    if (id !== clientId) { c.destroy().catch(() => {}); return; }
    client = c; status = 'ok';
    if (pending) apply(pending);
  } catch { status = 'Discord ist nicht geöffnet (am PC starten und anmelden)'; schedule(); }
  finally { connecting = false; }
}
function schedule() { clearTimeout(retry); if (pending && clientId) retry = setTimeout(() => connect(clientId), 15000); }

async function apply(o) {
  if (!client?.user) return;
  const party = o.jam ? { partyId: o.jam, partySize: Math.max(1, o.jamSize || 1), partyMax: Math.max(2, o.jamSize || 2) } : {};
  try {
    await client.user.setActivity({
      type: 2, statusDisplayType: o.display, details: o.title, state: o.artist ? (o.jam ? `${o.artist} · Jam` : o.artist) : (o.jam ? 'Jam' : undefined), ...party,
      largeImageKey: o.cover || undefined, largeImageText: o.album || 'Auralis',
      startTimestamp: o.start * 1000, endTimestamp: o.end ? o.end * 1000 : undefined, instance: false,
      buttons: o.jam && o.baseUrl ? [{ label: 'Mitspielen', url: `${o.baseUrl}/jam/${o.jam}` }] : undefined,
    });
    status = 'ok';
  } catch (e) { status = String(e.message || e); }
}

exports.set = async (o) => {
  pending = o;
  if (!o.appIdText) throw new Error('keine Application-ID');
  if (clientId !== o.appIdText) { clientId = o.appIdText; const old = client; client = null; old?.destroy().catch(() => {}); }
  if (!client) { await connect(clientId); return; }
  await apply(o);
};
exports.clear = async () => { pending = null; clearTimeout(retry); try { await client?.user?.clearActivity(); } catch { /* gone */ } };
exports.available = () => ({ status, app: true, initError: '' });
exports.shutdown = async () => { pending = null; clearTimeout(retry); try { await client?.user?.clearActivity(); await client?.destroy(); } catch { /* ignore */ } client = null; };
