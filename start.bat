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
echo   Sherlot 启动中…… 浏览器会自动打开 http://127.0.0.1:7788
echo   关闭这个窗口就停止服务。
echo   7788 被占着（上一次的窗口没关）会自动换成 7789、7790…… 以本窗口打印的地址为准。
echo   万一没弹出来（浏览器没装好 / 被拦了），手动粘那个地址也一样。
echo.

"%NODE%" server.js %*
pause
