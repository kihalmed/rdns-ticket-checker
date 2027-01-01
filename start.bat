@echo off
setlocal
cd /d "%~dp0"
set "PATH=%~dp0node-v22.14.0-win-x64;%PATH%"
"%~dp0node-v22.14.0-win-x64\node.exe" server.js
