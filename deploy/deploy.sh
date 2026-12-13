#!/usr/bin/env bash
# From the PC: ./deploy/deploy.sh user@pi-host [ssh-key]
set -euo pipefail
HOST="${1:?usage: deploy.sh user@pi-host [ssh-key]}"
KEY=(); [ -n "${2:-}" ] && KEY=(-i "$2")
cd "$(dirname "$0")/.."
(cd web && npm ci && npm run build)
TMP="$(mktemp -d)"
mkdir -p "$TMP/release/web"
tar --exclude=node_modules --exclude=data -cf - server | tar -xf - -C "$TMP/release"
cp -r web/dist "$TMP/release/web/dist"
cp -r deploy "$TMP/release/deploy"
tar -czf "$TMP/auralis.tgz" -C "$TMP" release
scp "${KEY[@]}" "$TMP/auralis.tgz" "$HOST:/tmp/auralis.tgz"
ssh "${KEY[@]}" "$HOST" 'set -e; rm -rf /tmp/auralis-rel && mkdir /tmp/auralis-rel && tar -xzf /tmp/auralis.tgz -C /tmp/auralis-rel && sudo env AURALIS_GROUPS="'"${AURALIS_GROUPS:-}"'" bash /tmp/auralis-rel/release/deploy/install.sh && rm -rf /tmp/auralis-rel /tmp/auralis.tgz'
rm -rf "$TMP"
