@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo This app needs Node.js. Get it from https://nodejs.org and start the app again.
  echo.
) else (
  call npm start --silent
)
pause
