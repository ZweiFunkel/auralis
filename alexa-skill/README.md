# Auralis Alexa skill

A private "custom skill" (development stage): it works on Alexa devices registered to your own Amazon account, no Amazon certification needed.

Needs: a public **https** address with a trusted certificate (e.g. `https://music.example.com`) and `ffmpeg` on the server
(non-MP3 files are converted to MP3 on the fly, Alexa cannot play FLAC).

1. https://developer.amazon.com/alexa/console/ask > Create skill > name `Auralis`, locale German (DE), type **Custom**, hosting **Provision your own**.
2. Build > Interfaces: turn on **Audio Player**. Build > Endpoint: HTTPS, default region = `https://<your-domain>/api/alexa`,
   certificate type: "My development endpoint has a certificate from a trusted certificate authority".
3. Build > Interaction Model > JSON Editor: paste `interactionModels/custom/de-DE.json` (and en-US.json for an English locale), Save, Build.
4. Copy the **Skill ID** (Skills list > "View Skill ID") into `/etc/auralis.env` as `ALEXA_SKILL_ID=amzn1.ask.skill...` and `systemctl restart auralis`.
5. Test tab: set testing to "Development". Say "Alexa, öffne Auralis": Alexa reads a 6-digit code. Enter it in Auralis > Settings > Integrations > Alexa.
6. Then: "Alexa, bitte Auralis, spiele meine Lieblingssongs" / "...spiele Linkin Park" / "...spiele die Playlist Sport" / "...spiele das Album Meteora".
   Next, previous, pause, resume, shuffle and stop work by voice.

Every request is checked against Amazon's signature, certificate chain, timestamp and your Skill ID.
