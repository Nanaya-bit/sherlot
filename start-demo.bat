@echo off
chcp 65001 >nul
title Sherlot 演示
cd /d "%~dp0"

rem 优先用随包的运行时，其次是系统里装过的 Node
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
echo   Sherlot 演示模式
echo     档案  data-demo（虚构人物「林沐」，与你的真实档案完全隔离）
echo     引擎  本地推理（强制离线：不联网、不用 Key）
echo     地址  http://localhost:7790
echo     重来  加 --reset 参数会清空演示档案再铺一遍
echo   关闭这个窗口就停止服务。
echo.

"%NODE%" scripts\demo.js %*
pause
