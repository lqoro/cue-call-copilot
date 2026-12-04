@echo off
rem Speed check: speech to first reply on this PC (about 1 to 2 minutes). Copy the result and send it to the owner.
cd /d "%~dp0"
node scripts\bench.js --gpu --apply
echo.
pause
