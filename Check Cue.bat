@echo off
rem Checks that everything Cue needs is in place (add --online to also test your Claude account).
cd /d "%~dp0"
node scripts\selfcheck.js --online
echo.
pause
