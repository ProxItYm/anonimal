@echo off
cd /d "%~dp0"
echo Starting panel...
start "" /min node server.js
timeout /t 2 >nul
echo Starting public tunnel (localhost.run)...
start "" /min ssh -T -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -R 80:127.0.0.1:3000 nokey@localhost.run > "%TEMP%\opencode\tunnel.out" 2> "%TEMP%\opencode\tunnel.err"
timeout /t 16 >nul
node tools/tunnel-url.js
node tools/build-static.js
git add docs panel-url.txt
git commit -m "Publish site" >nul 2>&1
git push
echo.
echo Site: https://proxitym.github.io/anonimal/
type panel-url.txt
pause
