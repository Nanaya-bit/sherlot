@echo off
chcp 65001 >nul
title Sherlot（局域网）
cd /d "%~dp0"

rem 同一个 Wi-Fi 下的手机 / 别的电脑，用浏览器打开本机地址就能用。
rem 别人第一次打开要输一句口令——口令就打在下面这个窗口里，重启不变。
rem   这台机器自己打开不用输
rem   想连本机也输一遍：        start.bat --lan --key-all
rem   演示时想固定一个口令：    start.bat --lan --key ABCD-2345
rem   完全不要口令（谁都能看）：start.bat --lan --no-key
rem
rem 口令只挡得住"随手点开看看"的人，挡不住真动手的。
rem 所以别在公共 Wi-Fi 上一直开着；用完把这个窗口关掉。
echo.
echo   [!] 局域网模式：同一网络下的人都能打开这个地址。
echo       已经加了口令（下面会打印一行「口令」），但别在公共 Wi-Fi 上久开。
echo.
call "%~dp0start.bat" --lan
