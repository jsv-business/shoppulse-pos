@echo off
title ShopPulse POS Launcher
cd /d "%~dp0"

echo Starting ShopPulse POS server...
start "ShopPulse Server" cmd /k "npm.cmd start"

timeout /t 3 /nobreak >nul

set "CF=C:\Program Files (x86)\cloudflared\cloudflared.exe"
if not exist "%CF%" set "CF=C:\Program Files\cloudflared\cloudflared.exe"
if not exist "%CF%" set "CF=cloudflared"

echo Starting Cloudflare HTTPS Tunnel...
start "ShopPulse HTTPS Tunnel" cmd /k ""%CF%" tunnel --url http://localhost:3000"

echo.
echo Both windows are running!
echo Copy the https://...trycloudflare.com link from the "ShopPulse HTTPS Tunnel" window.
timeout /t 4 >nul
