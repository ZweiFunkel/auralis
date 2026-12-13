# Auralis

Your own music server with a web app: your music anywhere, looking like a streaming service. Runs on a Raspberry Pi, NAS or PC.

## Features

- Web app (installable on PC and phone), Windows app, Android app, German and English
- Albums, artists, playlists, liked songs, search, lyrics, mixes and radio
- Several accounts, friend activity, listening together (Jam)
- Offline listening with encrypted songs
- Import from Spotify, Tidal, CSV/JSON, links or screenshots of playlists
- Podcasts and audiobooks
- Artist accounts that upload their own songs
- Discord status, Alexa skill
- Optional with Lidarr: search for and fetch missing albums

Auralis ships **no music** and no downloaders. You play what you own.

## Quick start with Docker

```bash
git clone https://github.com/ZweiFunkel/auralis.git
cd auralis
cp .env.example .env        # point MUSIC_PATH at your music folder
docker compose up -d --build
```

Open `http://<computer>:4533` and **create the admin account right away**: whoever opens the page first becomes admin.

The detailed documentation in [docs/](docs/) is in German: [installation](docs/INSTALLATION.md), [configuration](docs/KONFIGURATION.md), [apps](docs/APPS.md), [Discord and the Social SDK](docs/DISCORD.md), [troubleshooting](docs/FEHLERBEHEBUNG.md), [development](docs/ENTWICKLUNG.md). License: [MIT](LICENSE). You are responsible for having the right to use and share the music on your server.
