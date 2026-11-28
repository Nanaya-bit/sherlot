@echo off
title Sherlot
cd /d "%~dp0"

rem ASCII only, and no "chcp 65001" here on purpose.
rem cmd parses .bat in the console codepage; UTF-8 Chinese in a batch file
rem gets split mid-character and the leftover half runs as a command
rem ("'...' is not recognized as an internal or external command").
rem So every line here is ASCII, and the Chinese guidance is printed by
rem server.js instead - Node writes UTF-16 to the console, which is correct
rem on every Windows locale.

rem Prefer the bundled runtime (the portable build ships runtime\node.exe),
rem then a Node installed on the system.
set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)

if not defined NODE (
  rem Nothing to run with. The steps a person can actually follow live in
  rem no-node.txt, and PowerShell prints them correctly: Write-Host goes
  rem through UTF-16, so Chinese survives regardless of the console codepage.
  rem Two ASCII lines stay as a fallback for locked-down machines where
  rem PowerShell is missing or blocked.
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

rem Tells server.js this console is the "stop it by closing me" window,
rem so it prints the shutdown hint. Double-clicking Sherlot.vbs has no console.
set "SHERLOT_FROM_BAT=1"

"%NODE%" server.js %*
pause
