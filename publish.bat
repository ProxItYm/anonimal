@echo off
cd /d "%~dp0"
echo Building static site from the local panel...
node tools/build-static.js
git add docs
git commit -m "Publish site" >nul 2>&1
git push
echo.
echo Live: https://proxitym.github.io/anonimal/
pause
