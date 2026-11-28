@echo off
chcp 65001 >nul
title Sherlot（局域网）
cd /d "%~dp0"

rem 同一个 Wi-Fi 下的手机 / 别的电脑，用浏览器打开本机地址就能用。
rem 注意：这时候同网段的人能看到这台机器上的档案。
call "%~dp0start.bat" --lan
