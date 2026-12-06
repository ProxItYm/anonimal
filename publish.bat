@echo off
cd /d "%~dp0"
echo Refreshing panel URL...
node tools/tunnel-url.js
echo Building static site...
node tools/build-static.js
git add docs panel-url.txt
git commit -m "Publish site" >nul 2>&1
git push
echo.
echo Live: https://proxitym.github.io/anonimal/
pause
