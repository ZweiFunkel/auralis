# Discord-Status („Hört Auralis“)

Auralis kann in deinem Discord-Profil zeigen, was du hörst: Titel, Künstler, Cover, Fortschrittsbalken und auf Wunsch den Knopf zum Mithören.

## 1. Einmal für den Server: Discord-Anwendung anlegen

1. https://discord.com/developers/applications öffnen und mit deinem Discord-Konto anmelden.
2. **New Application** wählen und sie **Auralis** nennen. Dieser Name erscheint als „Hört Auralis“.
3. Die **Application ID** kopieren (Seite „General Information“).
4. In Auralis als Admin unter **Einstellungen > Verwaltung** bei **Discord Application ID** eintragen. Alternativ die Umgebungsvariable `DISCORD_CLIENT_ID` setzen.
5. `PUBLIC_URL` auf die öffentliche HTTPS-Adresse deines Servers setzen. Ohne sie kann Discord die Cover nicht laden.

Die Application ID ist kein Geheimnis. Ein Client Secret oder Bot-Token braucht Auralis nicht: trage keines ein.

## 2. Einen Weg wählen

| Du hörst auf | Nimm | Voraussetzung |
| --- | --- | --- |
| Windows-PC mit der Auralis-App | nichts weiter | Discord läuft am PC |
| Browser am PC | Companion | Discord läuft am PC |
| Irgendwo, ein PC läuft mit | Bridge | der PC läuft mit Discord |
| Android-Handy | Android-App mit Social SDK | Discord-App am Handy angemeldet |

Danach in Auralis in den Einstellungen den **Discord-Status einschalten**.

### Companion (Windows, für den Browser)

```bash
cd companion
npm ci
npm run build
```

Die fertige `AuralisCompanion.exe` nach `DATA_DIR/downloads/` legen. In den Einstellungen erscheint dann „Helfer herunterladen“; einmal starten und „Jetzt verbinden“ wählen. Die Datei ist nicht signiert, deshalb warnt Windows SmartScreen beim ersten Start.

### Bridge (Node-Skript)

Siehe [discord-bridge/README.md](../discord-bridge/README.md).

## 3. Android: Discord Social SDK einbauen

Das Handy setzt den Status selbst, ohne PC. Dafür braucht die App Discords **Social SDK**. Es ist Discords eigene Software und liegt deshalb nicht in diesem Repository; jeder lädt es selbst herunter und stimmt dabei Discords Bedingungen zu. Ohne SDK baut die App ganz normal, nur ohne Discord am Handy.

Du brauchst: Discord ab Android 7, SDK-Version **1.10 oder neuer**, ein arm64-Handy (praktisch alle aktuellen), Android Studio bzw. Android SDK mit NDK und CMake, Java 21.

### 3.1 SDK freischalten

1. Im [Entwicklerportal](https://discord.com/developers/applications) deine Anwendung öffnen. Discord verlangt für das SDK ein Entwicklerteam: falls noch keines da ist, unter https://discord.com/developers/teams anlegen und die Anwendung dem Team zuordnen.
2. Links unter **Discord Social SDK** auf **Getting Started** klicken, das Formular ausfüllen und absenden.

### 3.2 Herunterladen

1. Links unter **Discord Social SDK** auf **Downloads**.
2. Neueste Version wählen und das **SDK for C++** herunterladen.
3. Entpacken. Es entsteht ein Ordner `discord_social_sdk`.

### 3.3 Dateien kopieren

Ausgangspunkt ist der Ordner des Repositorys; `SDK` steht für den entpackten Ordner `discord_social_sdk`.

| Datei aus dem SDK | Ziel im Repository |
| --- | --- |
| `SDK/lib/release/discord_partner_sdk.aar` | `android-app/android/app/libs/` |
| `SDK/include/discordpp.h` und `cdiscord.h` | `android-app/android/app/src/main/cpp/include/` |
| `libdiscord_partner_sdk.so` **aus der `.aar`** | `android-app/android/app/src/main/cpp/lib/arm64-v8a/` |

Die `.aar` ist eine ZIP-Datei. Die richtige Bibliothek liegt darin unter `jni/arm64-v8a/`. Nimm **nicht** die lose `libdiscord_partner_sdk.so` aus `SDK/lib/release/`: sie ist für Linux-PCs, nicht für Android.

Linux/macOS:

```bash
cd android-app/android/app
mkdir -p libs src/main/cpp/include src/main/cpp/lib/arm64-v8a
cp SDK/lib/release/discord_partner_sdk.aar libs/
cp SDK/include/discordpp.h SDK/include/cdiscord.h src/main/cpp/include/
unzip -j -o libs/discord_partner_sdk.aar jni/arm64-v8a/libdiscord_partner_sdk.so -d src/main/cpp/lib/arm64-v8a
```

Windows (PowerShell), `SDK` durch den vollen Pfad ersetzen:

```powershell
cd android-app\android\app
mkdir libs, src\main\cpp\include, src\main\cpp\lib\arm64-v8a -Force
copy SDK\lib\release\discord_partner_sdk.aar libs\
copy SDK\include\*.h src\main\cpp\include\
tar -xf libs\discord_partner_sdk.aar -C src\main\cpp jni/arm64-v8a/libdiscord_partner_sdk.so
move -Force src\main\cpp\jni\arm64-v8a\libdiscord_partner_sdk.so src\main\cpp\lib\arm64-v8a\
rmdir src\main\cpp\jni -Recurse
```

Diese Dateien stehen in `.gitignore` bzw. gehören nicht in einen Fork: bitte nicht mit hochladen.

### 3.4 Bauen und installieren

1. In `android-app/capacitor.config.json` bei `server.url` deine HTTPS-Adresse eintragen.
2. Bauen:
   ```bash
   cd android-app
   npm ci
   npx cap sync android
   cd android
   ./gradlew assembleDebug
   ```
3. `app/build/outputs/apk/debug/app-debug.apk` auf dem Handy installieren.

Die App erkennt das SDK selbst an der Datei `libs/discord_partner_sdk.aar`.

### 3.5 Am Handy

1. Die Discord-App installieren und anmelden.
2. In Auralis den Discord-Status einschalten und einen Song abspielen.
3. Die Einstellungen zeigen darunter, ob Discord den Status angenommen hat oder woran es hängt.

Eine Anmeldung bei Discord aus Auralis heraus, Redirect-URIs oder OAuth-Einstellungen sind dafür nicht nötig.

## Wenn nichts erscheint

| Problem | Prüfen |
| --- | --- |
| „keine Discord-Application-ID“ | Schritt 1.4 |
| Status ohne Cover | `PUBLIC_URL` gesetzt, mit `https://`, von außen erreichbar |
| Am Handy passiert nichts | Discord-App angemeldet, App **mit** SDK gebaut, Android hat Auralis nicht im Akkusparen beendet |
| Am PC passiert nichts | Desktop-Discord läuft (die Browser-Version reicht nicht) |
| Andere sehen nichts | In Discord unter den Einstellungen zur Aktivität das Teilen des Status erlauben |

Offizielle Unterlagen: https://docs.discord.com/developers/discord-social-sdk/getting-started
