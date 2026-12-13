# Entwicklung und Aufbau

## Überblick

| Ordner | Inhalt | Technik |
| --- | --- | --- |
| `server/` | API, Bibliotheks-Scan, Konten | Node.js (ESM), Fastify, SQLite (better-sqlite3) |
| `web/` | Oberfläche (PWA) | React, Vite, zustand, React Router |
| `desktop/` | Windows-App | Electron |
| `android-app/` | Android-App | Capacitor, lädt die Web-App vom Server |
| `companion/`, `discord-bridge/` | Discord-Status am PC | Node.js |
| `alexa-skill/` | Alexa | Skill-Beschreibung |
| `deploy/` | Installation ohne Docker | systemd, Caddy |

Im Betrieb liefert der Server auch die gebaute Web-App aus (`web/dist`). Alles Dauerhafte liegt in `DATA_DIR`; der Musikordner wird gelesen.

Manche Module im Server sind absichtlich leere Platzhalter (zum Beispiel `youtube.js`, `finder.js`): dieses Repository enthält keine Downloader.

## Lokal starten

Node 20 oder neuer und `ffmpeg` im Pfad.

```bash
# Terminal 1: Server auf Port 4533
cd server
npm ci
npm run dev

# Terminal 2: Web-App mit Live-Neuladen (leitet /api an den Server weiter)
cd web
npm ci
npm run dev
```

Benutze zum Entwickeln einen eigenen, leeren `DATA_DIR`, nie den deines laufenden Servers.

## Bauen

```bash
cd web && npm run build      # Web-App nach web/dist
docker build -t auralis .    # komplettes Image
```

Windows- und Android-App: siehe [APPS.md](APPS.md).

## Wo was steht

| Thema | Datei |
| --- | --- |
| Routen der API | `server/src/index.js` |
| Datenbank-Schema | `server/src/db.js` |
| Anmeldung, Sitzungen | `server/src/auth.js`, `server/src/account.js` |
| Player und Wiedergabe | `web/src/player.jsx`, `web/src/store.js`, `web/src/engine.js` |
| Seiten | `web/src/pages.jsx` |
| Texte (Deutsch, Englisch) | `web/src/i18n.js` |
| Zurück-Taste schließt Fenster | `web/src/back.js` |

## Mitmachen

- Kleine, abgeschlossene Änderungen als Pull Request.
- Neue Texte immer auf Deutsch **und** Englisch in `i18n.js`.
- Keine echten Daten, Adressen, Schlüssel oder Musikdateien einchecken.
- Keine Funktionen, die geschützte Inhalte herunterladen.
