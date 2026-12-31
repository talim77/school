@echo off
title VidyaOS Sandbox Server (Port 3001)
cd /d "%~dp0"

set PORT=3001
set BASE_PATH=/school-test

echo ================================================
echo   Starting VidyaOS Sandbox Server (feat/sandbox-test)
echo   URL: http://localhost:3001/school-test
echo   Press Ctrl + C to stop the server.
echo ================================================
echo.

node server.js

echo.
echo Server stopped.
pause
