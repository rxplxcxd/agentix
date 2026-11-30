@echo off
setlocal
powershell.exe -NoLogo -NoExit -ExecutionPolicy Bypass -File "%~dp0start-worker.ps1"
