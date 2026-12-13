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

1. Auf https://discord.com/developers/applications eine Anwendung namens **Auralis** anlegen (der Name erscheint als „Hört Auralis“) und die *Application ID* kopieren.
2. In Auralis als Admin unter Einstellungen > Verwaltung bei **Discord Application ID** eintragen.
3. `PUBLIC_URL` setzen, damit Discord die Cover laden kann.

Dann in den Einstellungen den Discord-Status einschalten. Es gibt drei Wege:

- **Windows-App:** funktioniert direkt, Discord muss am PC laufen.
- **Companion** (ohne Windows-App): `cd companion && npm ci && npm run build`, die `AuralisCompanion.exe` nach `DATA_DIR/downloads/` legen.
- **Bridge:** siehe `discord-bridge/README.md`.

### Discord direkt vom Android-Handy

Discords „Social SDK“ darf nicht weitergegeben werden und liegt deshalb nicht in diesem Repository. Ohne SDK baut die App ganz normal, nur ohne Discord am Handy. Mit SDK:

1. Im Discord-Entwicklerportal bei deiner Anwendung das **Social SDK** herunterladen (Bedingungen von Discord beachten).
2. Kopieren:
   - `discord_partner_sdk.aar` nach `android-app/android/app/libs/`
   - `discordpp.h` und `cdiscord.h` nach `android-app/android/app/src/main/cpp/include/`
   - `libdiscord_partner_sdk.so` (arm64-v8a) nach `android-app/android/app/src/main/cpp/lib/arm64-v8a/`
3. Neu bauen. Die App erkennt das SDK von selbst.
