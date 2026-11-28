@echo off
title Sherlot - LAN
cd /d "%~dp0"

rem ASCII only: see the note in start.bat (cmd splits UTF-8 batch lines).
rem Phones / other machines on the same Wi-Fi can open this machine's address.
rem The passphrase is printed by server.js (Chinese), and it stays the same
rem across restarts. Variants:
rem   start.bat --lan --key-all      also ask on this machine
rem   start.bat --lan --key ABCD-2345  pin a passphrase for the demo
rem   start.bat --lan --no-key       no passphrase at all (demo only)
rem The passphrase only stops people who poke at it; do not leave this open
rem on public Wi-Fi, and close the window when you are done.

call "%~dp0start.bat" --lan
