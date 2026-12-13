#!/usr/bin/env bash
# Run ON the Pi as root, from the unpacked release dir (contains server/, web/dist/, deploy/).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
apt-get install -y ffmpeg build-essential python3 >/dev/null   # ffmpeg: low-data streaming; build tools: fallback if no prebuilt sqlite binary

id auralis >/dev/null 2>&1 || useradd --system --home /var/lib/auralis --shell /usr/sbin/nologin auralis
for g in ${AURALIS_GROUPS:-}; do usermod -aG "$g" auralis; done   # e.g. AURALIS_GROUPS=media-users so the service can read the music folder
install -d -o auralis -g auralis /var/lib/auralis
install -d /opt/auralis
# build the new release next to the running one; the running one is only replaced when the new one is complete (npm failing no longer leaves nothing behind)
rm -rf /opt/auralis/.new && mkdir -p /opt/auralis/.new/web
cp -r "$SRC/server" /opt/auralis/.new/server
cp -r "$SRC/web/dist" /opt/auralis/.new/web/dist
(cd /opt/auralis/.new/server && { npm ci --omit=dev 2>/dev/null || npm install --omit=dev; })
[ -f /opt/auralis/.new/server/src/index.js ] && [ -d /opt/auralis/.new/server/node_modules/better-sqlite3 ] || { echo "new release incomplete, nothing changed"; exit 1; }
chown -R root:root /opt/auralis/.new
# a copy of the database from right before the update (WAL-safe)
if command -v sqlite3 >/dev/null && [ -f /var/lib/auralis/auralis.db ]; then
  install -d -o auralis -g auralis /var/lib/auralis/backups
  sqlite3 /var/lib/auralis/auralis.db ".timeout 60000" ".backup /var/lib/auralis/backups/pre-deploy.db" && chown auralis:auralis /var/lib/auralis/backups/pre-deploy.db || echo "pre-deploy backup skipped"
fi
rm -rf /opt/auralis/server.prev /opt/auralis/web.prev
[ -d /opt/auralis/server ] && mv /opt/auralis/server /opt/auralis/server.prev
[ -d /opt/auralis/web ] && mv /opt/auralis/web /opt/auralis/web.prev
mv /opt/auralis/.new/server /opt/auralis/server
mv /opt/auralis/.new/web /opt/auralis/web
rmdir /opt/auralis/.new

if [ ! -f /etc/auralis.env ]; then
  install -m 600 "$SRC/deploy/auralis.env.example" /etc/auralis.env
  echo ">> edit /etc/auralis.env (MUSIC_DIR, PUBLIC_URL, Lidarr), then: systemctl restart auralis"
fi
install -m 644 "$SRC/deploy/auralis.service" /etc/systemd/system/auralis.service
install -m 644 "$SRC/deploy/auralis-backup.service" /etc/systemd/system/auralis-backup.service
install -m 644 "$SRC/deploy/auralis-backup.timer" /etc/systemd/system/auralis-backup.timer
systemctl daemon-reload
systemctl enable auralis
systemctl enable --now auralis-backup.timer
systemctl restart auralis
PORT_NOW="$(grep -E '^PORT=' /etc/auralis.env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '\r')"; PORT_NOW="${PORT_NOW:-4533}"
ok=0
for i in $(seq 1 40); do
  sleep 2
  if curl -fs -m 5 "http://127.0.0.1:$PORT_NOW/api/health" >/dev/null; then ok=1; break; fi
done
if [ "$ok" != 1 ] && [ -d /opt/auralis/server.prev ]; then
  echo "!! the new release does not answer: going back to the previous one"
  rm -rf /opt/auralis/server.failed /opt/auralis/web.failed
  mv /opt/auralis/server /opt/auralis/server.failed; mv /opt/auralis/web /opt/auralis/web.failed
  mv /opt/auralis/server.prev /opt/auralis/server; [ -d /opt/auralis/web.prev ] && mv /opt/auralis/web.prev /opt/auralis/web
  systemctl restart auralis
  sleep 5
  systemctl --no-pager --lines=15 status auralis || true
  exit 1
fi
systemctl --no-pager --lines=5 status auralis || true
echo "health: $(curl -s http://127.0.0.1:$PORT_NOW/api/auth/status)"
