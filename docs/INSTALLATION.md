# Installation

## Voraussetzungen

Ein Rechner, der durchläuft: Raspberry Pi 4/5, NAS oder PC. Ein Ordner mit Musik (MP3, FLAC, M4A, OGG, OPUS, WAV, AAC, WMA).

## Variante A: Docker (empfohlen)

1. Docker mit Compose installieren.
2. Repository holen und Einstellungen anlegen:
   ```bash
   git clone https://github.com/ZweiFunkel/auralis.git
   cd auralis
   cp .env.example .env
   ```
3. In `.env` bei `MUSIC_PATH` deinen Musikordner eintragen.
4. Starten:
   ```bash
   docker compose up -d --build
   ```
5. `http://<adresse>:4533` öffnen und das Admin-Konto anlegen.

Der Musikordner wird **nur lesend** eingebunden. Hochgeladene Songs liegen im Docker-Volume `auralis-data`. Soll Auralis auch Songs im Musikordner löschen oder ändern dürfen, entferne `:ro` in `docker-compose.yml`. Der Ordner muss für die Benutzer-ID 1000 lesbar sein (zum Ändern auch beschreibbar).

## Variante B: ohne Docker (Debian, Raspberry Pi OS)

Vom eigenen PC aus (braucht Node 20+, SSH und sudo auf dem Server):

```bash
./deploy/deploy.sh benutzer@dein-server
```

Danach auf dem Server `/etc/auralis.env` anpassen (`MUSIC_DIR`, `PUBLIC_URL`) und `sudo systemctl restart auralis`. Darf der Dienst den Musikordner nicht lesen, gib ihm die passende Gruppe: `AURALIS_GROUPS=deine-gruppe ./deploy/deploy.sh …`

## HTTPS

Für App-Installation, Offline-Modus und Spotify-Import braucht der Browser HTTPS.

**Mit Domain und Docker:** Domain auf deinen Anschluss zeigen lassen, Ports 80 und 443 weiterleiten, in `.env` setzen:

```
DOMAIN=music.example.com
PUBLIC_URL=https://music.example.com
TRUST_PROXY=172.16.0.0/12
```

```bash
docker compose --profile https up -d --build
```

**Ohne Docker:** siehe `deploy/Caddyfile`.

**Ohne eigene öffentliche IP** (CGNAT): ein Tunnel oder VPN wie WireGuard oder Tailscale.

Bevor der Server aus dem Internet erreichbar ist, muss das Admin-Konto angelegt sein.

## Aktualisieren

```bash
git pull
docker compose up -d --build
```

## Sichern

Alles Wichtige liegt im Datenordner (Docker: Volume `auralis-data`, sonst `/var/lib/auralis`): Datenbank, Konten, Cover, Uploads. Zum Sichern den Dienst kurz anhalten und den Ordner kopieren:

```bash
docker compose stop
docker run --rm -v auralis_auralis-data:/d -v "$PWD":/out alpine tar czf /out/auralis-backup.tar.gz -C /d .
docker compose start
```

Ohne Docker sichert der mitgelieferte Timer `auralis-backup` die Datenbank jede Nacht.
