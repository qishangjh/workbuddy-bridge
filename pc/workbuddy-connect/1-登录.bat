@echo off
chcp 65001 >nul
cd /d "%~dp0"
set DSH_WORKBUDDY_DATA_DIR=%~dp0data
echo 浏览器里打开下面这条链接并登录你的 WorkBuddy 账号:
node login-driver.mjs cn
pause
