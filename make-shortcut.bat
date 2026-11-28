@echo off
title Sherlot - desktop shortcut
cd /d "%~dp0"

rem ASCII only: see the note in start.bat (cmd splits UTF-8 batch lines).
rem All the Chinese (result / what it points to / the fallback) is printed by
rem scripts/shortcut.js.
rem
rem The file name stays ASCII on purpose: a portable zip unpacked on an
rem English-locale machine tends to mangle non-ASCII names.

set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)

if not defined NODE (
  echo.
  echo   [!] No Node.js found, and there is no bundled runtime\node.exe.
  echo       Option 1: install Node 18 or newer   https://nodejs.org/
  echo       Option 2: drop node.exe into the runtime\ folder next to this file.
  echo.
  pause
  exit /b 1
)

"%NODE%" scripts\shortcut.js %*
echo.
pause
