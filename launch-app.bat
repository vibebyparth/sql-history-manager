@echo off
cd /d "%~dp0"
title SQL HawkEye
echo Starting SQL HawkEye backend...
start /b npm start
timeout /t 2 /nobreak >nul
start http://localhost:4000
