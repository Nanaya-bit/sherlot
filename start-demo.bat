@echo off
title Sherlot - demo
cd /d "%~dp0"

rem ASCII only: see the note in start.bat (cmd splits UTF-8 batch lines).
rem The Chinese details (fictional profile, offline engine) are printed by
rem scripts/demo.js and server.js.

set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)

if not defined NODE (
  rem Chinese steps from no-node.txt via PowerShell; ASCII lines as fallback.
  echo.
  echo   [!] Node.js not found, and there is no bundled runtime\node.exe.
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath '%~dp0no-node.txt' -Encoding UTF8 | Write-Host" 2>nul
  if errorlevel 1 (
    echo.
    echo       Option 1: install Node 18 or newer   https://nodejs.org/
    echo       Option 2: drop node.exe into the runtime\ folder next to this file.
  )
  echo.
  pause
  exit /b 1
)

echo.
echo   Sherlot - demo mode
echo     data    data-demo (fictional profile, kept apart from your real data)
echo     engine  local, offline (no network, no API key)
echo     again   add --reset to wipe the demo data and re-seed it
echo.

set "SHERLOT_FROM_BAT=1"

"%NODE%" scripts\demo.js %*
pause
