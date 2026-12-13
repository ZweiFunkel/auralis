# Fehlerbehebung

## Protokoll ansehen

```bash
docker compose logs -f auralis        # Docker
journalctl -u auralis -f              # ohne Docker
```

Läuft der Server? `http://<adresse>:4533/api/health` muss `"ok":true` zeigen.

## Häufige Probleme

**Die Bibliothek ist leer.** Zeigt `MUSIC_PATH` (Docker) bzw. `MUSIC_DIR` auf den richtigen Ordner? Darf der Dienst ihn lesen (Docker: Benutzer-ID 1000)? Unterstützt werden MP3, FLAC, M4A, OGG, OPUS, WAV, AAC, WMA.

**Neue Dateien erscheinen nicht.** In den Einstellungen die Bibliothek neu scannen. Auf manchen Netzlaufwerken kommen Änderungen nicht von selbst an; dann unter Verwaltung ein Scan-Intervall in Minuten setzen.

**Die App lässt sich nicht installieren, Offline geht nicht.** Der Browser verlangt dafür HTTPS. Siehe [INSTALLATION.md](INSTALLATION.md#https).

**Nach einem Update sieht alles noch alt aus.** Die Seite zweimal neu laden. Die App aktualisiert sich sonst selbst, sobald keine Musik läuft.

**Alle Zugriffe scheinen von derselben Adresse zu kommen.** Hinter einem Reverse Proxy muss `TRUST_PROXY` auf dessen Adresse stehen.

**Spotify-Import: „redirect URI“-Fehler.** Die Redirect-URI in deiner Spotify-App muss genau `https://<host>/api/import/spotify/callback` sein und `PUBLIC_URL` dazu passen.

**Songs bleiben ausgegraut.** Sie sind nicht in deiner Bibliothek. Lege die Dateien in den Musikordner oder richte Lidarr ein.

**Passwort vergessen.** Ein Admin kann in den Einstellungen ein temporäres Passwort setzen. Mit `SMTP_URL` geht auch „Passwort vergessen“ per E-Mail. Richte für das Admin-Konto E-Mail ein oder lege ein zweites Admin-Konto an.

**Discord zeigt nichts.** Siehe [DISCORD.md](DISCORD.md#wenn-nichts-erscheint).

## Fehler melden

Unter https://github.com/ZweiFunkel/auralis/issues mit: was du getan hast, was passiert ist, Installationsart, Browser oder App, passende Zeilen aus dem Protokoll. **Vorher Adressen, E-Mails, Schlüssel und Tokens entfernen.**
