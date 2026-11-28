@echo off
chcp 65001 >nul
title Sherlot
cd /d "%~dp0"

rem 优先用随包的运行时（dist 里的便携版就是这个结构），
rem 其次是系统里装过的 Node。两样都没有才提示去装。
set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)

if not defined NODE (
  echo.
  echo   [!] 没找到 Node.js，也没有随包的 runtime。
  echo       办法一：装一个 Node 18 或以上版本  https://nodejs.org/
  echo       办法二：把 node.exe 放进本目录的 runtime\ 文件夹，就是免安装版。
  echo.
  pause
  exit /b 1
)

echo.
echo   Sherlot 启动中…… 会自动打开应用窗口 http://127.0.0.1:7788
echo   这个窗口是「看得见日志」的启动方式，排错时用；
echo   平时双击 Sherlot.vbs 就行——没有黑窗口，只出应用窗口。
echo   关闭这个窗口就停止服务（应用窗口里 设置 → 退出程序 也一样）。
echo   7788 被占着（上一次还没关干净）会自动换成 7789、7790…… 以本窗口打印的地址为准。
echo   已经在跑的话，这次不会再起一份，只会把那个窗口叫出来。
echo.

"%NODE%" server.js %*
pause
