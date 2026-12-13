@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js fehlt: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (call npm install)
if not exist config.json (node setup.js)
node index.js
pause
