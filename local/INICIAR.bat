@echo off
chcp 65001 >nul
title Servidor cashless del local
cd /d "%~dp0"
where node >nul 2>nul || (echo Falta instalar Node.js 20 o superior: https://nodejs.org & pause & exit /b 1)
if not exist ..\node_modules (pushd .. & call npm ci & popd)
if not exist node_modules call npm install
if not exist ..\dist\index.html (pushd .. & call npm run build & popd)
node iniciar.mjs
pause
