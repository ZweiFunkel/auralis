# Apps und Discord

Die Web-App reicht für alles Wichtige: im Browser öffnen und „App installieren“. Die eigenen Apps sind optional.

## Windows-App

```bash
cd desktop
npm ci
npm run build
```

Ergebnis: `desktop/dist/AuralisDesktop-Setup.exe`. Beim ersten Start fragt die App nach der Adresse deines Servers; wechseln kannst du sie über das Symbol im Infobereich.

Soll die App in der Web-App zum Herunterladen erscheinen, lege die Setup-Datei nach `DATA_DIR/downloads/`. Für automatische Updates lege `latest.yml` und die Setup-Datei nach `DATA_DIR/downloads/update/`.

## Android-App

1. In `android-app/capacitor.config.json` bei `server.url` die HTTPS-Adresse deines Servers eintragen.
2. Bauen (Android SDK und Java 21 nötig):
   ```bash
   cd android-app
   npm ci
   npx cap sync android
   cd android
   ./gradlew assembleDebug
   ```
3. Die APK liegt unter `android-app/android/app/build/outputs/apk/debug/`. Zum Herunterladen über die Web-App als `DATA_DIR/downloads/Auralis.apk` ablegen.

## Discord

Status „Hört Auralis“ am PC und am Android-Handy, inklusive Einbau des Discord Social SDK: siehe [DISCORD.md](DISCORD.md).
