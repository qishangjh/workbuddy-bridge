@echo off
chcp 65001 >nul
cd /d "%~dp0"
set DSH_WORKBUDDY_DATA_DIR=%~dp0data
echo 保持本窗口开着。Ctrl+C 停止。
node shim-runner.mjs global
pause
