# Auralis

Dein eigener Musikserver mit Web-App: deine Musik, überall, im Look eines Streamingdienstes. Läuft auf einem Raspberry Pi, NAS oder PC.

*English version: [README.en.md](README.en.md)*

## Was Auralis kann

- Web-App (installierbar auf PC und Handy), Windows-App, Android-App, Deutsch und Englisch
- Alben, Künstler, Playlists, Lieblingssongs, Suche, Liedtexte, Mixe und Radio
- Mehrere Konten, Freunde-Aktivität, gemeinsam hören (Jam)
- Offline hören mit verschlüsselt gespeicherten Songs
- Import aus Spotify, Tidal, CSV/JSON, Links oder Bildern von Playlists
- Podcasts und Hörbücher
- Künstler-Konten: eigene Songs hochladen
- Status in Discord („Hört Auralis“), Alexa-Skill
- Optional mit Lidarr: fehlende Alben suchen und laden

Auralis bringt **keine Musik** mit und enthält keine Downloader. Du spielst, was du selbst hast.

## Schnellstart mit Docker

```bash
git clone https://github.com/ZweiFunkel/auralis.git
cd auralis
cp .env.example .env        # MUSIC_PATH auf deinen Musikordner setzen
docker compose up -d --build
```

Dann `http://<adresse-des-rechners>:4533` öffnen und **sofort das Admin-Konto anlegen**: Wer die Seite zuerst öffnet, wird Admin.

## Doku

| Thema | Datei |
| --- | --- |
| Installation (Docker, ohne Docker, HTTPS, Updates, Sicherung) | [docs/INSTALLATION.md](docs/INSTALLATION.md) |
| Einstellungen und Umgebungsvariablen | [docs/KONFIGURATION.md](docs/KONFIGURATION.md) |
| Bedienung | [docs/BEDIENUNG.md](docs/BEDIENUNG.md) |
| Windows-App und Android-App | [docs/APPS.md](docs/APPS.md) |
| Discord-Status und Discord Social SDK | [docs/DISCORD.md](docs/DISCORD.md) |
| Fehlerbehebung | [docs/FEHLERBEHEBUNG.md](docs/FEHLERBEHEBUNG.md) |
| Aufbau, Entwicklung, Mitmachen | [docs/ENTWICKLUNG.md](docs/ENTWICKLUNG.md) |
| Alexa | [alexa-skill/README.md](alexa-skill/README.md) |

## Rechtliches

Lizenz: [MIT](LICENSE). Du bist selbst dafür verantwortlich, dass du die Musik auf deinem Server nutzen und weitergeben darfst. Auralis ist ein privates Projekt und gehört weder zu Spotify, Tidal, Deezer, Discord noch Amazon.
