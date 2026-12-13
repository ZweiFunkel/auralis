// Builds AuralisCompanion.exe: bundle with esbuild, wrap into a Node single-executable (SEA), inject with postject.
// The exe is a copy of node.exe (~90 MB) plus the bundle. It is NOT code-signed, so Windows SmartScreen shows a warning on first run.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve('dist');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

await build({ entryPoints: ['companion.js'], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: path.join(out, 'bundle.cjs'), logLevel: 'warning',
  define: { 'import.meta.url': '"file:///companion"', ICON_B64: JSON.stringify(fs.readFileSync('icon/tray.ico').toString('base64')) } });

fs.writeFileSync(path.join(out, 'sea-config.json'), JSON.stringify({ main: path.join(out, 'bundle.cjs'), output: path.join(out, 'sea.blob'), disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--experimental-sea-config', path.join(out, 'sea-config.json')], { stdio: 'inherit' });

const exe = path.join(out, 'AuralisCompanion.exe');
fs.copyFileSync(process.execPath, exe);
execFileSync(process.execPath, [path.resolve('node_modules/postject/dist/cli.js'), exe, 'NODE_SEA_BLOB', path.join(out, 'sea.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--overwrite'], { stdio: 'inherit' });
console.log(`built ${exe} (${(fs.statSync(exe).size / 1048576).toFixed(0)} MB)`);
