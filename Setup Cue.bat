@echo off
rem Double-click to set up Cue (installs what it needs; about 2.5 GB). Options: Setup Cue.bat -WithOllama   (adds the optional local backup model)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1" %*
echo.
pause
