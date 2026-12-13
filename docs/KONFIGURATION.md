# Konfiguration

## Umgebungsvariablen

Docker: in `.env`. Ohne Docker: in `/etc/auralis.env`.

| Variable | Bedeutung | Standard |
| --- | --- | --- |
| `MUSIC_DIR` | Musikordner (Docker: `MUSIC_PATH`) | `./music` |
| `DATA_DIR` | Datenbank, Cover, Schlüssel | `./data` |
| `UPLOAD_DIR` | Ziel für Uploads | `DATA_DIR/uploads` |
| `PORT`, `HOST` | Adresse, auf der der Server lauscht | `4533`, `0.0.0.0` |
| `PUBLIC_URL` | öffentliche HTTPS-Adresse | leer |
| `TRUST_PROXY` | Adresse(n) des Reverse Proxy, dem die echte IP geglaubt wird | leer |
| `LIDARR_URL`, `LIDARR_API_KEY` | Anbindung an Lidarr | leer |
| `LIDARR_ROOT`, `LIDARR_QUALITY_PROFILE`, `LIDARR_METADATA_PROFILE` | nur falls nicht der erste Eintrag aus Lidarr gelten soll | erster Eintrag |
| `LIDARR_HOOK_TOKEN` | Webhook in Lidarr: `https://<host>/api/hooks/lidarr?token=…` | leer |
| `DISCORD_CLIENT_ID` | eigene Discord Application ID | leer |
| `SMTP_URL`, `MAIL_FROM` | E-Mails („Passwort vergessen“) | leer |
| `ADMIN_WEBHOOK_URL` | Discord-Webhook für Warnungen (Speicher wird knapp) | leer |
| `ALEXA_SKILL_ID` | siehe `alexa-skill/README.md` | leer |

Die Variablen `MUSIC_DIR` bis `HOST` sind im Docker-Image schon gesetzt.

## Lidarr (optional)

Mit Lidarr kann Auralis nach Alben suchen und fehlende Songs anfordern. Ohne Lidarr bleiben importierte Songs, die nicht in deiner Bibliothek sind, ausgegraut, bis du die Dateien hinzufügst. Lidarr und die Quellen dahinter richtest du selbst ein und verantwortest sie selbst.

## Import von Spotify und Tidal

Für den direkten Import brauchst du eine eigene, kostenlose Entwickler-App beim jeweiligen Dienst. Bei Spotify als Redirect-URI `https://<host>/api/import/spotify/callback` eintragen. Die Client-ID kommt in die Einstellungen von Auralis. Ohne App geht der Import über Dateien (CSV/JSON, z. B. aus Exportify, TuneMyMusic, Soundiiz), Links oder Bilder.

Der Tidal-Import ist als Beta markiert.
