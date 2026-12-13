# Auralis Discord bridge

Shows "Listening to Auralis" with title, artist, cover, progress bar and quality in your Discord profile.

1. https://discord.com/developers/applications > New Application, name it **Auralis** (this name appears as "Listening to Auralis"). Copy the *Application ID*.
2. `cp config.example.json config.json` and fill in your Auralis URL, login and the Application ID.
3. In Auralis: Settings > Discord status > on. Set `PUBLIC_URL` on the server so covers are reachable by Discord.
4. `npm i && npm start` on the PC with the Discord desktop app open. Autostart: add `node index.js` to Windows startup (e.g. Task Scheduler).

Discord only accepts activities from a local client, so this cannot run on the server, and Discord mobile cannot show it
when you listen on your phone: the bridge shows what the web app reports, as long as the bridge PC is on. The status is only sent when
the toggle in Auralis is on.
