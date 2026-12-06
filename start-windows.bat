@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Download it from https://nodejs.org ^(v22+^) & pause & exit /b 1)
start "" http://localhost:3000
node server\index.js
pause
