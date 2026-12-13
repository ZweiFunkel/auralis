// Auralis Desktop: the web app in its own window, with the controls Windows only gives real programs:
// previous / play-pause / next under the taskbar thumbnail, media keys, tray icon, optional start with Windows.
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { autoUpdater } = require('electron-updater');
const discord = require('./discord.js');

const DEFAULTS = { url: '', closeToTray: true, bounds: null, maximized: false, startHidden: false };
const cfgFile = () => path.join(app.getPath('userData'), 'desktop.json');
let cfg = { ...DEFAULTS };
const loadCfg = () => { try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; } catch { /* first start */ } };
const saveCfg = () => { try { fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch { /* read-only profile */ } };

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('de.novexlabs.auralis');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null, tray = null, quitting = false, lastPlaying = null, lastLabel = '';
const icon = (n) => nativeImage.createFromPath(path.join(__dirname, 'icons', `${n}.png`));
const startHidden = process.argv.includes('--hidden');
// start with Windows: the window opens (or only the tray icon, when chosen in the tray menu)
const setAutostart = (on) => app.setLoginItemSettings({ openAtLogin: on, args: cfg.startHidden ? ['--hidden'] : [] });

// the page exposes its player store as window.auralisPlayer
const player = (expr) => (win && !win.isDestroyed() ? win.webContents.executeJavaScript(`(()=>{const p=window.auralisPlayer;if(!p)return null;const s=p.getState();${expr}})()`).catch(() => null) : Promise.resolve(null));
const act = (name) => player(`s.${name}();return 1`);

let lastLiked = false;
let thumbArmed = 0; // 0 = not yet, 1 = waiting, 2 = on; // Windows loses buttons set before the taskbar button exists (and then refuses updates), so the first set waits
function thumbarNow() {
  if (thumbArmed !== 2 || !win || win.isDestroyed()) return;
  const playing = !!lastPlaying;
  // clear first: Windows only accepts the button set via "add" once per taskbar button, so start from nothing every time
  const ok = win.setThumbarButtons([
    { tooltip: 'Zurück', icon: icon('prev'), click: () => act('prev') },
    { tooltip: playing ? 'Pause' : 'Wiedergabe', icon: icon(playing ? 'pause' : 'play'), click: () => act('toggle') },
    { tooltip: 'Weiter', icon: icon('next'), click: () => act('next') },
    { tooltip: lastLiked ? 'Aus Lieblingssongs entfernen' : 'Zu Lieblingssongs hinzufügen', icon: icon(lastLiked ? 'heartfill' : 'heart'), click: () => player('const c=s.current();if(c)s.setLiked(c.id,!c.liked);return 1') },
  ]);
  log(`thumbar playing=${playing} ok=${ok} visible=${win.isVisible()}`);
  if (!ok) setTimeout(thumbarNow, 1500);
}
// the taskbar button of a freshly shown window appears a moment after "show"; the first calls can fall into the void, so repeat a few times
// Windows drops thumbnail buttons that were set before its taskbar button existed; hiding and showing the window once makes it build the button again
let recreated = false;
function recreateTaskbarButton() {
  if (recreated || !win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
  recreated = true;
  win.hide();
  setTimeout(() => { if (win && !win.isDestroyed()) { win.show(); thumbarBurst(); } }, 150);
}
function thumbarBurst() {
  if (thumbArmed === 0) { if (!win || !win.isVisible()) return; thumbArmed = 1; setTimeout(() => { thumbArmed = 2; thumbarNow(); }, 2500); return; }
  if (thumbArmed === 1) return;
  thumbarNow();
  for (const ms of [400, 1200, 3000, 7000]) setTimeout(thumbarNow, ms);
}

let updateReady = false, updatesOn = false;
const log = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'debug.log'), `${new Date().toISOString()} ${m}
`); } catch { /* ignore */ } };

// silent updates from our own server; installed when nothing is playing, otherwise when the app is quit
function startUpdates() {
  if (!app.isPackaged || !cfg.url || updatesOn) return;
  updatesOn = true;
  autoUpdater.setFeedURL({ provider: 'generic', url: `${cfg.url}/api/desktop/update` }); // updates come from your own server
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.on('error', (e) => log(`update error: ${e && e.message}`));
  autoUpdater.on('update-downloaded', (i) => {
    updateReady = true; log(`update ${i.version} ready`); tray?.setContextMenu(menu());
    const t = setInterval(() => { if (!lastPlaying) { clearInterval(t); quitting = true; autoUpdater.quitAndInstall(true, true); } }, 5000); // installs 5 s after the download, as soon as nothing plays
  });
  const check = () => autoUpdater.checkForUpdates().catch((e) => log(`update check failed: ${e && e.message}`));
  setTimeout(check, 8000);
  setInterval(check, 20 * 60e3);
  win?.on('show', () => setTimeout(check, 3000));
}

function menu() {
  return Menu.buildFromTemplate([
    { label: 'Auralis öffnen', click: showWin },
    ...(updateReady ? [{ label: 'Update installieren und neu starten', click: () => { quitting = true; autoUpdater.quitAndInstall(true, true); } }] : []),
    { type: 'separator' },
    { label: 'Zurück', click: () => act('prev') },
    { label: lastPlaying ? 'Pause' : 'Wiedergabe', click: () => act('toggle') },
    { label: 'Weiter', click: () => act('next') },
    { type: 'separator' },
    { type: 'separator' },
    { label: 'Server wechseln …', click: () => { showWin(); win?.loadFile(path.join(__dirname, 'setup.html')); } },
    { label: 'Mit Windows starten', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => setAutostart(i.checked) },
    { label: 'Beim Windows-Start nur im Tray bleiben', type: 'checkbox', checked: cfg.startHidden, click: (i) => { cfg.startHidden = i.checked; saveCfg(); if (app.getLoginItemSettings().openAtLogin) setAutostart(true); } },
    { label: 'Beim Schließen im Hintergrund weiterspielen', type: 'checkbox', checked: cfg.closeToTray, click: (i) => { cfg.closeToTray = i.checked; saveCfg(); } },
    { type: 'separator' },
    { label: 'Beenden', click: () => { quitting = true; app.quit(); } },
  ]);
}

function showWin() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

async function poll() {
  const s = await player('const c=s.current();return {playing:!!s.playing,liked:!!(c&&c.liked),title:c?c.title:"",artist:c?c.artist:""}');
  if (!s) return;
  const label = s.title ? `${s.artist} – ${s.title}` : 'Auralis';
  if (s.playing !== lastPlaying || s.liked !== lastLiked) { const pc = s.playing !== lastPlaying; lastPlaying = s.playing; lastLiked = s.liked; thumbarNow(); if (pc) tray?.setContextMenu(menu()); }
  if (label !== lastLabel) { lastLabel = label; tray?.setToolTip(label.slice(0, 120)); }
}

const openStart = () => (cfg.url ? win.loadURL(cfg.url) : win.loadFile(path.join(__dirname, 'setup.html')));
// only our own local setup page may change the server address
ipcMain.handle('server:set', async (e, input) => {
  if (!win || e.sender !== win.webContents || !e.senderFrame.url.startsWith('file:')) return 'not allowed';
  let url;
  try { url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`); } catch { return 'Das ist keine Adresse.'; }
  try { if (!(await fetch(`${url.origin}/api/health`, { signal: AbortSignal.timeout(8000) })).ok) throw new Error(); } catch { return 'Unter dieser Adresse antwortet kein Auralis-Server.'; }
  cfg.url = url.origin; saveCfg(); win.loadURL(cfg.url); startUpdates();
  return '';
});

function createWindow() {
  const b = cfg.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1280, height: b.height || 820, x: b.x, y: b.y, minWidth: 420, minHeight: 600,
    backgroundColor: '#0b0b0b', autoHideMenuBar: true, show: false, icon: path.join(__dirname, 'icons', 'app.png'), title: 'Auralis',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.setMenuBarVisibility(false);
  // some pages treat "Electron" as an unknown browser
  win.webContents.setUserAgent(win.webContents.getUserAgent().replace(/\s?Electron\/\S+/i, ' AuralisDesktop/1').replace(/\sauralis-desktop\/\S+/i, ''));
  win.once('ready-to-show', () => { if (cfg.maximized) win.maximize(); if (!startHidden) win.show(); thumbarBurst(); });
  for (const ev of ['show', 'restore']) win.on(ev, thumbarBurst);
  win.on('focus', thumbarNow);
  win.webContents.on('did-finish-load', thumbarBurst);
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { if (new URL(url).origin === new URL(cfg.url).origin) { win.loadURL(url); return { action: 'deny' }; } } catch { /* fall through */ }
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); // never hand file:, ms-msdt: or other schemes to the OS
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    try { if (new URL(url).origin !== new URL(cfg.url).origin) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); } } catch { e.preventDefault(); }
  });
  win.webContents.on('did-fail-load', (_e, code, _d, _u, main) => {
    if (!main || code === -3) return;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="background:#0b0b0b;color:#ddd;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Auralis ist gerade nicht erreichbar</h2><p>Neuer Versuch in wenigen Sekunden …</p></div></body>'));
    setTimeout(() => { if (win && !win.isDestroyed()) openStart(); }, 5000);
  });
  const keep = () => { if (!win.isMaximized() && !win.isMinimized()) cfg.bounds = win.getBounds(); cfg.maximized = win.isMaximized(); saveCfg(); };
  win.on('close', (e) => {
    keep();
    if (!quitting && cfg.closeToTray) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { win = null; });
  // a crashed page renderer comes back by itself instead of leaving a blank window
  win.webContents.on('render-process-gone', (_e, d) => { log(`renderer gone: ${d.reason}`); setTimeout(() => { if (win && !win.isDestroyed()) openStart(); }, 1000); });
  win.on('unresponsive', () => log('window unresponsive'));
  openStart();
}

ipcMain.handle('discord:set', (e, o) => { if (!win || e.sender !== win.webContents) return; return discord.set({ ...o, baseUrl: cfg.url }); });
ipcMain.handle('discord:clear', () => discord.clear());
ipcMain.handle('discord:available', () => discord.available());
app.on('second-instance', showWin);
app.whenReady().then(() => {
  loadCfg();
    // first start: begin with Windows (hidden in the tray); the tray menu switches it off, and a choice made there is kept
  if (app.isPackaged && !cfg.autostartInit) {
    setAutostart(true);
    cfg.autostartInit = true; saveCfg();
  }
  // older versions registered the autostart as tray-only: from now on the window opens, unless that is chosen in the tray menu
  if (app.isPackaged && !cfg.autostartV2) {
    if (app.getLoginItemSettings().openAtLogin) setAutostart(true);
    cfg.autostartV2 = true; saveCfg();
  }
  createWindow();
  tray = new Tray(icon('app').resize({ width: 32, height: 32 }));
  tray.setToolTip('Auralis');
  tray.setContextMenu(menu());
  tray.on('click', showWin);
  setInterval(poll, 1000);
  startUpdates();
});
app.on('before-quit', () => { quitting = true; discord.shutdown(); });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
