@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
if not exist "node_modules\@mediapipe\tasks-vision" (
  echo First run: installing libraries...
  call npm.cmd ci
  if errorlevel 1 (
    echo Install failed. Check the internet connection and try again.
    pause
    exit /b 1
  )
)
if not exist "node_modules\qrcode\package.json" (
  call npm.cmd install --no-save --package-lock=false qrcode@1.5.4
  if errorlevel 1 echo QR library unavailable. Manual pairing remains available.
)
node server.js --open --phone
if errorlevel 1 pause
