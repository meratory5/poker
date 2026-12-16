@echo off
cd /d "%~dp0"
start "" http://localhost:8820
node server.js
