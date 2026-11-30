@echo off
title Saba
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Saba needs Node.js 22.13 or newer. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
echo Keep this window open while you use Saba. Open the address shown below.
node server/main.js
pause
