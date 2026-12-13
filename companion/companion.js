// Auralis Companion (Windows): shows what you listen to in Auralis as "Listening to Auralis" in Discord.
// Set up from the web app: Settings > Discord > on. The browser opens auralis://pair?..., this program asks for consent,
// pairs with a restricted token (read-only listening status), starts with Windows and runs hidden in the background.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { Client } from '@xhayper/discord-rpc';

const TEST = process.env.AURALIS_COMPANION_TEST === '1'; // no dialogs, no registry, no Discord (used by tests)
const HOME = process.env.AURALIS_COMPANION_HOME || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Auralis');
const CFG = path.join(HOME, 'companion.json');
const EXE = path.join(HOME, 'AuralisCompanion.exe');
const VBS = path.join(HOME, 'start.vbs');
const APP_VBS = path.join(HOME, 'open-app.vbs');
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const LOCK_PORT = 47631;
const START_MENU = path.join(process.env.APPDATA || os.homedir(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Auralis Discord-Helfer.lnk');
const ICO = path.join(HOME, 'auralis.ico');
const TRAY_PS = path.join(HOME, 'tray.ps1');
const TRAY_STATUS = path.join(HOME, 'tray-status.txt');
const TRAY_NOTIFY = path.join(HOME, 'tray-notify.txt');
const VERSION = 8; // 8: autostart + auto update switches in the tray menu, balloon notices; 7: Start menu entry + "Nach Updates suchen" in the tray menu; 6: shows "Jam mit <host>" and the party size; 5: "Mitspielen" button while you host a jam; 4: tray icon; 3: can open the Auralis app when Windows starts (auralis://autostart); 2: member-list line selectable
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { if (process.stdout.isTTY || TEST) console.log(...a); };

const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return null; } };
const writeCfg = (c) => { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(CFG, JSON.stringify(c, null, 2), { mode: 0o600 }); };

// ---------- native dialogs / registry (Windows) ----------
function box(text, { title = 'Auralis', buttons = 'OK', icon = 'Information' } = {}) {
  if (TEST) { log(`[dialog] ${text}`); return 'Yes'; }
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      'Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show($env:AU_MSG, $env:AU_TITLE, $env:AU_BTN, $env:AU_ICON)'],
    { env: { ...process.env, AU_MSG: text, AU_TITLE: title, AU_BTN: buttons, AU_ICON: icon }, encoding: 'utf8', windowsHide: true }).trim();
  } catch { return 'No'; }
}
const reg = (...args) => { if (!TEST) execFileSync('reg', args, { windowsHide: true, stdio: 'ignore' }); };
const regTry = (...args) => { try { reg(...args); } catch { /* key not there */ } };

function installFiles() {
  fs.mkdirSync(HOME, { recursive: true });
  try { if (typeof ICON_B64 === 'string') fs.writeFileSync(ICO, Buffer.from(ICON_B64, 'base64')); } catch { /* ignore */ }
  if (!TEST && path.resolve(process.execPath).toLowerCase() !== path.resolve(EXE).toLowerCase()) fs.copyFileSync(process.execPath, EXE);
  registerStartMenu();
}
function registerProtocol() {
  reg('add', 'HKCU\\Software\\Classes\\auralis', '/ve', '/d', 'URL:Auralis', '/f');
  reg('add', 'HKCU\\Software\\Classes\\auralis', '/v', 'URL Protocol', '/d', '', '/f');
  reg('add', 'HKCU\\Software\\Classes\\auralis\\shell\\open\\command', '/ve', '/d', `"${EXE}" "%1"`, '/f');
}
// a Start menu entry, so the helper can be found and started again when it is off (a second start just reloads the running one)
function registerStartMenu() {
  if (TEST) return;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AU_LNK); $s.TargetPath=$env:AU_EXE; $s.Arguments="--daemon"; $s.IconLocation=$env:AU_ICO; $s.Description="Zeigt Auralis als Discord-Status"; $s.Save()'],
    { env: { ...process.env, AU_LNK: START_MENU, AU_EXE: EXE, AU_ICO: ICO }, windowsHide: true, stdio: 'ignore' });
  } catch { /* the shortcut is a convenience */ }
}
function registerAutostart() {
  // wscript runs the program without a console window flashing up at login
  fs.writeFileSync(VBS, `CreateObject("WScript.Shell").Run """${EXE}"" --daemon", 0, False\r\n`);
  reg('add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'AuralisCompanion', '/t', 'REG_SZ', '/d', `wscript.exe //B "${VBS}"`, '/f');
}
// open the Auralis web app in its own window when the user signs in (after a pause so the network is up)
function registerAppAutostart(url) {
  fs.writeFileSync(APP_VBS, [
    'On Error Resume Next',
    'WScript.Sleep 15000',
    'Set sh = CreateObject("WScript.Shell")',
    'url = "' + url + '"',
    'opened = False',
    'For Each b In Array("chrome.exe", "msedge.exe")',
    '  Err.Clear',
    '  sh.Run """" & b & """ --app=" & url, 1, False',
    '  If Err.Number = 0 Then opened = True : Exit For',
    'Next',
    'If Not opened Then sh.Run url',
    '',
  ].join('\r\n'));
  reg('add', RUN_KEY, '/v', 'AuralisApp', '/t', 'REG_SZ', '/d', `wscript.exe //B "${APP_VBS}"`, '/f');
}
function unregisterAppAutostart() {
  regTry('delete', RUN_KEY, '/v', 'AuralisApp', '/f');
  fs.rmSync(APP_VBS, { force: true });
}
function startDaemon() {
  if (TEST) return;
  spawn(EXE, ['--daemon'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
}
function sendToDaemon(msg) {
  return new Promise((resolve) => {
    const s = net.connect(LOCK_PORT, '127.0.0.1', () => { s.end(msg); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

async function uninstall(silent = false) {
  await sendToDaemon('quit');
  regTry('delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'AuralisCompanion', '/f');
  if (!fs.existsSync(APP_VBS)) regTry('delete', 'HKCU\\Software\\Classes\\auralis', '/f'); // the link handler stays while the app autostart needs it
  for (const f of [CFG, VBS, START_MENU]) fs.rmSync(f, { force: true });
  if (!silent) box('Auralis Companion wurde entfernt: kein Discord-Status und kein Autostart mehr.');
}

// ---------- pairing (auralis://pair?server=...&code=...) ----------
async function handleUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return; }
  const action = u.hostname || u.pathname.replace(/\//g, '');
  if (action === 'disable') return uninstall();
  if (action === 'autostart') {
    if (u.searchParams.get('on') !== '1') { unregisterAppAutostart(); if (!readCfg()) regTry('delete', 'HKCU\\Software\\Classes\\auralis', '/f'); return; }
    const target = (u.searchParams.get('url') || '').replace(/\/$/, '');
    if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(target)) return box('Abgelehnt: Die Adresse muss mit https beginnen.', { icon: 'Error' });
    const ok = box(`Auralis auf ${new URL(target).hostname} möchte beim Start von Windows geöffnet werden.\n\nDas Fenster öffnet sich kurz nach dem Anmelden. Du kannst es in Auralis unter Einstellungen jederzeit wieder ausschalten.\n\nErlauben?`, { title: 'Auralis', buttons: 'YesNo', icon: 'Question' });
    if (ok !== 'Yes') return;
    installFiles(); registerProtocol(); registerAppAutostart(target);
    return box('Fertig. Auralis öffnet sich ab jetzt beim Start von Windows.');
  }
  if (action !== 'pair') return;

  const server = (u.searchParams.get('server') || '').replace(/\/$/, '');
  const code = u.searchParams.get('code') || '';
  const host = (() => { try { return new URL(server).hostname; } catch { return ''; } })();
  const local = host === 'localhost' || host === '127.0.0.1';
  if (!/^https:\/\//.test(server) && !(TEST && local)) return box('Verbindung abgelehnt: Der Server muss https verwenden.', { icon: 'Error' });

  const yes = box(
    `Auralis auf ${host} möchte auf diesem PC:\n\n` +
    '• deinen Hörstatus (Titel, Künstler, Cover) in Discord anzeigen\n' +
    '• mit Windows starten und unsichtbar im Hintergrund laufen\n\n' +
    'Der Zugang kann nur den Hörstatus lesen, nichts anderes. Du kannst ihn jederzeit in Auralis unter Einstellungen > Discord wieder entfernen.\n\nErlauben?',
    { title: 'Auralis Companion', buttons: 'YesNo', icon: 'Question' });
  if (yes !== 'Yes') return;

  let r;
  try {
    r = await fetch(`${server}/api/companion/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, device: os.hostname() }), signal: AbortSignal.timeout(15000) });
  } catch (e) { return box(`Server nicht erreichbar: ${e.message}`, { icon: 'Error' }); }
  if (!r.ok) return box('Der Kopplungs-Code ist abgelaufen. Aktiviere Discord in Auralis noch einmal.', { icon: 'Warning' });
  const { token, discordClientId } = await r.json();
  if (!discordClientId) return box('In Auralis ist noch keine Discord-Application-ID hinterlegt (Admin: Einstellungen > Bibliothek).', { icon: 'Warning' });

  writeCfg({ server, token, discordClientId });
  installFiles(); registerProtocol(); registerAutostart();
  if (!(await sendToDaemon('reload'))) startDaemon();
  box('Fertig. Dein Hörstatus erscheint jetzt in Discord (Discord muss geöffnet sein).');
}

// ---------- tray icon (small app in the notification area) ----------
// A tiny hidden PowerShell process owns the icon (Windows.Forms NotifyIcon); it prints "open" / "remove" / "quit" when a menu entry is clicked
// and reads its status line from a file. It ends by itself when this program is gone.
const TRAY_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$ni = New-Object System.Windows.Forms.NotifyIcon',
  'try { $ni.Icon = New-Object System.Drawing.Icon($env:AU_ICO) } catch { $ni.Icon = [System.Drawing.SystemIcons]::Application }',
  '$ni.Text = "Auralis Discord-Helfer"',
  '$ni.Visible = $true',
  '$menu = New-Object System.Windows.Forms.ContextMenuStrip',
  '$st = $menu.Items.Add("Auralis Discord-Helfer"); $st.Enabled = $false',
  '$null = $menu.Items.Add("-")',
  '$open = $menu.Items.Add("Auralis öffnen")',
  '$upd = $menu.Items.Add("Nach Updates suchen")',
  '$auto = New-Object System.Windows.Forms.ToolStripMenuItem("Mit Windows starten"); $auto.CheckOnClick = $true; $auto.Checked = ($env:AU_AUTOSTART -eq "1"); $null = $menu.Items.Add($auto)',
  '$aup = New-Object System.Windows.Forms.ToolStripMenuItem("Automatisch aktualisieren"); $aup.CheckOnClick = $true; $aup.Checked = ($env:AU_AUTOUPDATE -eq "1"); $null = $menu.Items.Add($aup)',
  '$rm = $menu.Items.Add("Discord-Status entfernen")',
  '$quit = $menu.Items.Add("Beenden")',
  '$ni.ContextMenuStrip = $menu',
  '$say = { param($w) [Console]::Out.WriteLine($w); [Console]::Out.Flush() }',
  '$open.Add_Click({ & $say "open" })',
  '$ni.Add_MouseClick({ if ($_.Button -eq "Left") { & $say "open" } })',
  '$upd.Add_Click({ & $say "update" })',
  '$auto.Add_Click({ & $say ("autostart:" + [int]$auto.Checked) })',
  '$aup.Add_Click({ & $say ("autoupdate:" + [int]$aup.Checked) })',
  '$rm.Add_Click({ & $say "remove" })',
  '$quit.Add_Click({ & $say "quit"; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() })',
  '$timer = New-Object System.Windows.Forms.Timer',
  '$timer.Interval = 2000',
  '$timer.Add_Tick({',
  '  if (-not (Get-Process -Id $env:AU_PARENT -ErrorAction SilentlyContinue)) { $ni.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }',
  '  if (Test-Path -LiteralPath $env:AU_NOTIFY) { try { $n = (Get-Content -LiteralPath $env:AU_NOTIFY -Raw -Encoding UTF8).Trim(); Remove-Item -LiteralPath $env:AU_NOTIFY -Force; if ($n) { $ni.ShowBalloonTip(8000, "Auralis Discord-Helfer", $n, [System.Windows.Forms.ToolTipIcon]::Info) } } catch {} }',
  '  try { $t = (Get-Content -LiteralPath $env:AU_STATUS -Raw -Encoding UTF8 -ErrorAction Stop).Trim(); if ($t) { $st.Text = $t; $ni.Text = ("Auralis: " + $t).Substring(0, [Math]::Min(63, ("Auralis: " + $t).Length)) } } catch {}',
  '})',
  '$timer.Start()',
  '[System.Windows.Forms.Application]::Run()',
  '',
].join('\r\n');
function startTray(onClick) {
  if (TEST) return { status() {}, notify() {}, stop() {} };
  try {
    fs.mkdirSync(HOME, { recursive: true });
    if (typeof ICON_B64 === 'string') fs.writeFileSync(ICO, Buffer.from(ICON_B64, 'base64'));
    fs.writeFileSync(TRAY_PS, '﻿' + TRAY_SCRIPT);
    const p = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', TRAY_PS],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, AU_ICO: ICO, AU_STATUS: TRAY_STATUS, AU_NOTIFY: TRAY_NOTIFY, AU_PARENT: String(process.pid), AU_AUTOSTART: (readCfg()?.autostart ?? true) ? '1' : '0', AU_AUTOUPDATE: (readCfg()?.autoUpdate ?? true) ? '1' : '0' } });
    let buf = '';
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const w = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (w) onClick(w); } });
    p.on('exit', () => {});
    return { status(t) { try { fs.writeFileSync(TRAY_STATUS, t); } catch { /* ignore */ } }, notify(t) { try { fs.writeFileSync(TRAY_NOTIFY, t); } catch { /* ignore */ } }, stop() { try { p.kill(); } catch { /* ignore */ } } };
  } catch (e) { log('tray failed:', e.message); return { status() {}, notify() {}, stop() {} }; }
}

// ---------- background process ----------
async function daemon() {
  const lock = net.createServer((s) => {
    let d = '';
    s.on('data', (c) => { d += c; });
    s.on('end', () => { if (d.startsWith('quit')) process.exit(0); if (d.startsWith('reload')) restart(); });
  });
  const ok = await new Promise((res) => { lock.once('error', () => res(false)); lock.listen(LOCK_PORT, '127.0.0.1', () => res(true)); });
  if (!ok) { await sendToDaemon('reload'); return; } // already running: just tell it to re-read the config

  let gen = 0, last = null, rpc = null, auralisOk = false;
  const tray = startTray(async (what) => {
    if (what === 'open') { const c = readCfg(); if (c?.server) spawn('cmd.exe', ['/c', 'start', '', c.server], { detached: true, windowsHide: true, stdio: 'ignore' }).unref(); }
    else if (what === 'remove') { tray.stop(); await uninstall(true); process.exit(0); }
    else if (what === 'quit') process.exit(0);
    else if (what === 'update') checkUpdate(true);
    else if (what.startsWith('autostart:')) { const on = what.endsWith('1'); const c = readCfg(); if (c) writeCfg({ ...c, autostart: on }); if (on) registerAutostart(); else regTry('delete', RUN_KEY, '/v', 'AuralisCompanion', '/f'); tray.notify(on ? 'Startet ab jetzt mit Windows.' : 'Startet nicht mehr mit Windows (du findest ihn im Startmenü).'); }
    else if (what.startsWith('autoupdate:')) { const on = what.endsWith('1'); const c = readCfg(); if (c) writeCfg({ ...c, autoUpdate: on }); tray.notify(on ? 'Updates werden automatisch installiert.' : 'Updates nur noch auf Wunsch.'); }
  });
  let note = '', notified = 0;
  const checkUpdate = async (manual) => {
    const c = readCfg();
    if (!c?.server) return;
    if (manual) { note = 'Suche nach Updates …'; showStatus(); }
    try {
      const v = (await (await fetch(c.server + '/api/companion/latest', { signal: AbortSignal.timeout(15000) })).json()).version;
      if (!(v > VERSION)) { if (manual) { note = 'Du hast die neueste Version (' + VERSION + ')'; showStatus(); tray.notify('Du hast die neueste Version.'); setTimeout(() => { note = ''; showStatus(); }, 20000); } return; }
      if (!manual && !(readCfg()?.autoUpdate ?? true)) { note = 'Update verfügbar (Version ' + v + '): Rechtsklick, Nach Updates suchen'; showStatus(); if (notified !== v) { notified = v; tray.notify('Neue Version ' + v + ' verfügbar. Rechtsklick auf das Symbol, Nach Updates suchen.'); } return; }
      note = 'Lade Version ' + v + ' …'; showStatus(); tray.notify('Neue Version ' + v + ' wird installiert …');
      const r = await fetch(c.server + '/api/companion/update/AuralisCompanion.exe', { signal: AbortSignal.timeout(300000) });
      if (!r.ok) throw new Error(String(r.status));
      const file = path.join(HOME, 'AuralisCompanion.new.exe');
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      note = 'Installiere …'; showStatus();
      spawn(file, ['--auto'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref(); // the new program replaces this one in place
    } catch (e) { note = 'Update fehlgeschlagen: ' + e.message; showStatus(); }
  };
  const showStatus = () => note ? tray.status(note) : tray.status(!auralisOk ? 'Auralis nicht erreichbar' : !rpc ? 'Discord nicht geöffnet' : last?.playing ? `Zeigt: ${last.artist} – ${last.title}` : 'Verbunden, nichts läuft');
  setInterval(showStatus, 3000); showStatus();
  setTimeout(() => checkUpdate(false), 20000); // at every start
  setInterval(() => checkUpdate(false), 6 * 3600e3); // and now and then, with a notice when something new is there
  const apply = async (s) => {
    if (!rpc?.user) return;
    try {
      if (!s || !s.playing) { await rpc.user.clearActivity(); return; }
      const start = Math.round(s.at - s.position * 1000);
      await rpc.user.setActivity({
        type: 2, statusDisplayType: { app: 0, artist: 1, title: 2 }[s.display] ?? 1, details: s.title, state: s.jam ? `${s.artist ? s.artist + ' · ' : ''}Jam mit ${s.jam.hostName}` : s.artist || undefined,
        partyId: s.jam ? s.jam.code : undefined, partySize: s.jam ? Math.max(1, s.jam.size) : undefined, partyMax: s.jam ? Math.max(2, s.jam.size) : undefined, largeImageKey: s.cover || undefined,
        largeImageText: [s.album, s.quality].filter(Boolean).join(' · ') || 'Auralis',
        startTimestamp: start, endTimestamp: s.duration ? start + Math.round(s.duration * 1000) : undefined, instance: false,
        buttons: s.jam && readCfg()?.server ? [{ label: 'Mitspielen', url: `${readCfg().server}/jam/${s.jam.code}` }] : undefined,
      });
    } catch (e) { log('setActivity failed:', e.message); }
  };

  async function connectDiscord(my, clientId) {
    while (my === gen) {
      if (TEST) return;
      try {
        const c = new Client({ clientId });
        c.on('disconnected', () => { if (my === gen) { rpc = null; connectDiscord(my, clientId); } });
        await c.login();
        if (my !== gen) { await c.destroy(); return; }
        rpc = c; log('Discord connected'); if (last) apply(last);
        return;
      } catch { await sleep(15000); } // Discord not running yet
    }
  }

  async function follow(my, cfg) {
    while (my === gen) {
      try {
        const res = await fetch(`${cfg.server}/api/now-playing/stream?cv=${VERSION}`, { headers: { Authorization: `Bearer ${cfg.token}` } });
        if (res.status === 401 || res.status === 403) { log('token revoked: removing the companion'); await uninstall(true); process.exit(0); }
        if (!res.ok) throw new Error(`stream ${res.status}`);
        log('Connected to Auralis'); auralisOk = true; showStatus();
        let buf = '';
        for await (const chunk of res.body) {
          if (my !== gen) return;
          buf += Buffer.from(chunk).toString('utf8');
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: '));
            buf = buf.slice(i + 2);
            if (line) { last = JSON.parse(line.slice(6)); apply(last); }
          }
        }
      } catch (e) { log('Auralis connection lost:', e.message); }
      auralisOk = false;
      await sleep(5000);
    }
  }

  function restart() {
    gen++;
    const cfg = readCfg();
    if (!cfg) { log('no config'); return; }
    rpc?.destroy?.().catch(() => {}); rpc = null;
    connectDiscord(gen, cfg.discordClientId);
    follow(gen, cfg);
  }
  restart();
  log('Companion running');
}

// ---------- entry ----------
async function main() {
  const args = process.argv.slice(1).filter((a) => a !== process.execPath && !/AuralisCompanion.exe$/i.test(a));
  const first = args[0] || "";
  if (first.startsWith("auralis:")) await handleUrl(first);
  else if (first === "--daemon") await daemon();
  else if (first === "--uninstall") await uninstall();
  else if (readCfg()) {
    // started from somewhere else than the installed copy (e.g. a freshly downloaded exe): update the installed program in place
    if (!TEST && path.resolve(process.execPath).toLowerCase() !== path.resolve(EXE).toLowerCase()) {
      await sendToDaemon('quit'); await sleep(800);
      installFiles(); registerProtocol(); if (readCfg().autostart !== false) registerAutostart(); startDaemon();
      if (first === '--auto') { try { fs.writeFileSync(TRAY_NOTIFY, 'Auralis-Helfer wurde auf Version ' + VERSION + ' aktualisiert.'); } catch { /* ignore */ } } else box('Auralis Companion wurde aktualisiert und läuft wieder im Hintergrund.');
    } else { startDaemon(); if (TEST) await daemon(); }
  }
  else {
    // first run by hand: make the web app's "connect" button work from now on
    installFiles(); registerProtocol();
    box('Auralis Companion ist eingerichtet.\n\nÖffne Auralis > Einstellungen > Discord und schalte den Discord-Status ein.');
  }
}
main().catch((e) => { log("fatal:", e.message); process.exit(1); });
