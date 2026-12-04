@echo off
rem Gives Cue the call list you copied (select the text, Ctrl+C, then double-click this).
cd /d "%~dp0"
tasklist /fi "imagename eq electron.exe" 2>nul | find /i "electron.exe" >nul && (echo Close Cue first, then run this again. & pause & exit /b 1)
powershell -NoProfile -Command "Get-Clipboard -Raw | node scripts\set-call-list.js -"
echo.
pause
