// asks four questions and writes config.json
import fs from 'node:fs';
import readline from 'node:readline/promises';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const url = (await rl.question('Auralis-Adresse (z. B. http://192.168.1.10:4533): ')).trim();
const user = (await rl.question('Auralis-Benutzername: ')).trim();
const password = (await rl.question('Auralis-Passwort: ')).trim();
const discordClientId = (await rl.question('Discord Application ID (discord.com/developers, App "Auralis"): ')).trim();
rl.close();
fs.writeFileSync(new URL('./config.json', import.meta.url), JSON.stringify({ url, user, password, discordClientId }, null, 2));
console.log('config.json gespeichert.');
